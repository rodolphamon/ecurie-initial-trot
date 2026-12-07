-- Public GETs only: no key, cookie, account, token or private response.
-- Observe the preceding asynchronous batch, then enqueue the next one.
create or replace function ei_internal.check_public_application()
returns void language plpgsql set search_path='' as $$
declare
 previous jsonb; home record; live record; source record;
 live_version jsonb; source_version jsonb; next_requests jsonb;
 status text := 'degraded'; report jsonb := '{"pending_first_probe":true}'::jsonb;
begin
 if not pg_try_advisory_xact_lock(hashtext('ei_internal.application_http')) then return; end if;
 select h.details->'next_requests' into previous from ei_internal.runtime_health h where h.check_name='application_http';
 if previous is not null then
  select status_code,timed_out,error_msg,created,content into home from net._http_response where id=(previous->>'home')::bigint;
  select status_code,timed_out,error_msg,created,content into live from net._http_response where id=(previous->>'live')::bigint;
  select status_code,timed_out,error_msg,created,content into source from net._http_response where id=(previous->>'source')::bigint;
  report=jsonb_build_object('home_http',home.status_code,'live_version_http',live.status_code,'source_version_http',source.status_code,
   'observed_at',greatest(home.created,live.created,source.created),'no_private_data',true);
  if home.status_code=200 and live.status_code=200 and source.status_code=200
   and home.error_msg is null and live.error_msg is null and source.error_msg is null
   and not coalesce(home.timed_out,true) and not coalesce(live.timed_out,true) and not coalesce(source.timed_out,true)
   and least(home.created,live.created,source.created)>now()-interval '12 minutes'
   and position('id="appContent"' in home.content)>0 then
   begin
    live_version=live.content::jsonb; source_version=source.content::jsonb;
    if jsonb_typeof(live_version)='object' and live_version->>'release' is not null
     and live_version=source_version then status='ok';
    else status='degraded'; end if;
    report=report||jsonb_build_object('deployed_release',live_version->>'release','expected_release',source_version->>'release',
     'version_matches',live_version=source_version);
   exception when invalid_text_representation then
    status='error';report=report||'{"invalid_version_json":true}'::jsonb;
   end;
  else status='error'; end if;
 end if;
 next_requests=jsonb_build_object(
  'home',net.http_get(url:='https://fiches.ecurie-initial.com/application/',headers:='{"Cache-Control":"no-cache","User-Agent":"EcurieInitial-AvailabilityCheck/1.0"}'::jsonb,timeout_milliseconds:=10000),
  'live',net.http_get(url:='https://fiches.ecurie-initial.com/application/version.json',headers:='{"Cache-Control":"no-cache"}'::jsonb,timeout_milliseconds:=10000),
  'source',net.http_get(url:='https://raw.githubusercontent.com/rodolphamon/ecurie-initial-trot/main/docs/application/version.json',headers:='{"Cache-Control":"no-cache"}'::jsonb,timeout_milliseconds:=10000));
 perform ei_internal.record_runtime_health('application_http',status,report||jsonb_build_object('next_requests',next_requests));
end;
$$;
revoke all on function ei_internal.check_public_application() from public,anon,authenticated;
select cron.schedule('ei_public_application_health','2-59/5 * * * *',$cron$select ei_internal.check_public_application();$cron$);
select ei_internal.check_public_application();
