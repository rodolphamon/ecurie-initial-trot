-- Keep denied roles explicit even if the private schema gains additional grants later.
create policy no_clients on ei_github_watchdog.control as restrictive for all to anon,authenticated using(false) with check(false);
create policy no_clients on ei_github_watchdog.checks as restrictive for all to anon,authenticated using(false) with check(false);
create policy no_clients on ei_github_watchdog.attempts as restrictive for all to anon,authenticated using(false) with check(false);

-- Prune only this job's own cron records once per day; leave all other schedules alone.
create or replace function ei_github_watchdog.tick(p_source text default 'cron') returns bigint
language plpgsql security invoker set search_path='' as $$
declare ticket text:=gen_random_uuid()::text || gen_random_uuid()::text; rid bigint;
begin
  if p_source not in ('manual','cron','probe') then raise exception 'invalid source'; end if;
  if p_source='cron' and (now() at time zone 'UTC')::time >= time '03:00'
      and (now() at time zone 'UTC')::time < time '03:15' then
    delete from cron.job_run_details
      where jobid=(select jobid from cron.job where jobname='ei_github_sync_watchdog')
        and end_time<now()-interval '7 days';
  end if;
  delete from ei_github_watchdog.checks where issued_at < now()-interval '7 days';
  delete from ei_github_watchdog.attempts where updated_at < now()-interval '21 days';
  select net.http_post(
    url:='https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/github-sync-watchdog',
    headers:=jsonb_build_object('content-type','application/json','x-ei-tick',ticket),
    body:='{}'::jsonb, timeout_milliseconds:=110000) into rid;
  insert into ei_github_watchdog.checks(request_id,source,ticket_hash)
  values(rid,p_source,encode(sha256(convert_to(ticket,'UTF8')),'hex'));
  return rid;
end $$;
