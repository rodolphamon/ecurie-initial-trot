-- Roll back the two migrations for cron and race writes together.
-- Run only against the audited production definitions from 20 December 2026.
-- First revert the push-dispatch source commit and let its deployment workflow finish.
-- Keep the rows written by both versions, notification receipts, and delivery claims.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '8s';

do $restore$
begin
 if exists(select 1 from cron.job where jobname='ei_public_application_health' and schedule='6,36 * * * *') then
  perform cron.alter_job((select jobid from cron.job where jobname='ei_public_application_health'),schedule=>'2-59/5 * * * *');
 end if;
 if exists(select 1 from cron.job where jobname='ei_runtime_health' and schedule='3-59/5 * * * *') then
  perform cron.alter_job((select jobid from cron.job where jobname='ei_runtime_health'),schedule=>'*/5 * * * *');
 end if;
end $restore$;

CREATE OR REPLACE FUNCTION ei_internal.check_public_application()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION ei_partants_internal.tick()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  run ei_partants_internal.runs%rowtype;
  req record;
  payload jsonb;
  candidates_found jsonb;
  source text;
  next_state text;
  note text;
  hits jsonb;
  hit jsonb;
  counts jsonb := '{}';
  errors jsonb;
  outcomes text;
  checked integer;
begin
  if not pg_try_advisory_xact_lock(110412,71226) then return; end if;
  select * into run from ei_partants_internal.runs where status='running' order by started_at limit 1 for update;
  if run.id is null then return; end if;

  for req in
    select q.*, n.status_code, n.timed_out, n.error_msg, n.content
    from ei_partants_internal.requests q
    left join ei_partants_internal.responses n on n.run_id=q.run_id and n.id=q.request_id
    where q.run_id=run.id and q.state='pending' and q.request_id is not null
      and (n.id is not null or q.sent_at < now()-interval '2 minutes')
    order by case q.kind when 'catalogue' then 1 when 'editorial' then 2 when 'programme' then 3 else 4 end, q.path
  loop
    payload := null;
    candidates_found := null;
    next_state := 'error';
    note := case when req.timed_out then 'Délai HTTP dépassé'
      when req.error_msg is not null or req.status_code is null then 'Réponse réseau indisponible'
      else 'HTTP ' || req.status_code end;
    source := ei_partants_internal.source_url(req.kind,req.path,req.attempts);
    if req.status_code=200 then
      begin
        payload := req.content::jsonb;
      exception when invalid_text_representation then
        note := 'Réponse non JSON';
      end;
      if payload is not null then
        if req.kind='catalogue' and jsonb_typeof(payload->'horses')='array'
            and jsonb_array_length(payload->'horses')>0 then
          run.roster := ei_partants_internal.roster(payload);
          if jsonb_array_length(run.roster)>0 then
            update ei_partants_internal.runs set roster=run.roster where id=run.id;
            next_state := 'ok';
          end if;
        elsif req.kind='editorial' and jsonb_typeof(payload->'engagements')='object'
            and jsonb_typeof(payload->'performances')='object'
            and not exists (select 1 from jsonb_each(payload->'engagements') e where jsonb_typeof(e.value)<>'array')
            and not exists (select 1 from jsonb_each(payload->'performances') e where jsonb_typeof(e.value)<>'array') then
          run.editorial := jsonb_build_object('engagements',payload->'engagements',
            'pmu_discovery_hints',case when jsonb_typeof(payload->'pmu_discovery_hints')='array'
              then (select coalesce(jsonb_agg(h),'[]'::jsonb) from (
                select v as h from jsonb_array_elements(payload->'pmu_discovery_hints') v
                where v->>'slug' ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and v->>'course' ~ '^R[0-9]{1,2}C[0-9]{1,2}$'
                  and v->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                  and case when pg_input_is_valid(v->>'date','date') then
                    (v->>'date')::date between (now() at time zone 'Europe/Paris')::date and (now() at time zone 'Europe/Paris')::date+3
                    and ((v->>'date')::date <> (now() at time zone 'Europe/Paris')::date+2
                      or (now() at time zone 'Europe/Paris')::time >= time '14:00')
                  else false end
                limit 100) h) else '[]'::jsonb end,'performances',
            (select coalesce(jsonb_object_agg(f.key,f.rows),'{}') from (
              select e.key,jsonb_agg(p) as rows from jsonb_each(payload->'performances') e
              cross join lateral jsonb_array_elements(e.value) p
              where p->>'date' >= run.first_day::text group by e.key
            ) f));
          update ei_partants_internal.runs set editorial=run.editorial where id=run.id;
          -- Les références GitHub ne sont que des priorités. Le programme PMU
          -- reste la source des courses, puis candidates() vérifie le cheval.
          insert into ei_partants_internal.requests(run_id,kind,path,day)
          select distinct run.id,'programme',to_char((h->>'date')::date,'DDMMYYYY'),(h->>'date')::date
          from jsonb_array_elements(run.editorial->'pmu_discovery_hints') h
          on conflict do nothing;
          next_state := 'ok';
        elsif req.kind='programme' then
          if ei_partants_internal.on_programme(run.id,req.day,payload) then
            next_state := 'ok';
          end if;
        elsif req.kind='participants' and run.roster is not null then
          candidates_found := ei_partants_internal.candidates(run.roster,req.race,payload->'participants',req.day,source);
          if candidates_found is not null then next_state := 'ok'; end if;
        end if;
        if next_state<>'ok' then note := 'Données absentes, incomplètes ou format inattendu'; end if;
      end if;
    end if;

    if next_state<>'ok' and req.attempts < (case when req.kind in ('catalogue','editorial') then 2 else 3 end)
      and (req.status_code is null or req.status_code in (200,404,408,425,429) or req.status_code >= 500) then
      update ei_partants_internal.requests set request_id=null, next_attempt_at=now()+interval '45 seconds', detail=note
      where run_id=run.id and path=req.path;
    else
      if next_state='error' and req.kind='programme' and req.day>run.first_day and req.status_code=404 then
        next_state := 'unpublished';
      end if;
      update ei_partants_internal.requests set state=next_state, detail=case when next_state='ok' then detail else note end,
        candidates=candidates_found where run_id=run.id and path=req.path;
    end if;
  end loop;

  -- Appliquer immédiatement les candidats correspondant sans ambiguïté à un engagement
  -- existant. Les découvertes sans engagement attendent la fin du balayage.
  if run.hourly_slot is not null and run.editorial is not null and run.roster is not null then
    for req in select q.path,q.sent_at,q.candidates from ei_partants_internal.requests q
      where q.run_id=run.id and q.state='ok' and q.kind='participants'
        and exists (select 1 from jsonb_array_elements(q.candidates) v where not (v ? '_early_outcome'))
    loop
      for hit in select value from jsonb_array_elements(req.candidates) where not (value ? '_early_outcome') loop
        if (select count(*) from jsonb_array_elements(coalesce(
          (select c.engagements from public.ei_contributions_engagements c where c.cheval_slug=hit->>'slug'),
          run.editorial->'engagements'->(hit->>'slug'),'[]'::jsonb)) e
          where ei_partants_internal.same_race(e,hit->'event'))=1
          and (select count(*) from ei_partants_internal.requests q cross join lateral jsonb_array_elements(q.candidates) h
            where q.run_id=run.id and h->>'slug'=hit->>'slug'
              and h#>>'{event,date}'=hit#>>'{event,date}'
              and ei_partants_internal.venue_key(h#>>'{event,hippodrome}')=ei_partants_internal.venue_key(hit#>>'{event,hippodrome}'))=1
        then
          outcomes := ei_partants_internal.apply_candidate(hit,run.editorial,req.sent_at,true);
          if outcomes in ('updated','unchanged') then
            update ei_partants_internal.requests q set candidates=(
              select jsonb_agg(case when v=hit then v||jsonb_build_object('_early_outcome',outcomes) else v end order by ord)
              from jsonb_array_elements(q.candidates) with ordinality as x(v,ord))
            where q.run_id=run.id and q.path=req.path;
          end if;
        end if;
      end loop;
    end loop;
  end if;

  if run.started_at < now()-interval '42 minutes'
    or exists (select 1 from ei_partants_internal.requests where run_id=run.id
      and kind in ('catalogue','editorial') and state='error') then
    update ei_partants_internal.requests set state='error',detail=coalesce(detail,'Cycle interrompu')
      where run_id=run.id and state='pending';
  end if;

  -- Limite la pression sur les sources, y compris les reprises après erreur.
  for req in
    select q.* from ei_partants_internal.requests q
    where q.run_id=run.id and q.state='pending' and q.request_id is null and q.next_attempt_at<=now()
      and (q.kind<>'participants' or (run.roster is not null and run.editorial is not null))
    order by case q.kind when 'catalogue' then 1 when 'editorial' then 2 when 'programme' then 3 else 4 end,
      case when q.kind='participants' and exists (
        select 1 from jsonb_array_elements(coalesce(run.editorial->'pmu_discovery_hints','[]'::jsonb)) h
        where q.day::text=h->>'date' and q.path=to_char(q.day,'DDMMYYYY')||'/'||replace(h->>'course','C','/C')||'/participants'
      ) then 0 else 1 end,
      q.path
    limit 30
  loop
    source := ei_partants_internal.source_url(req.kind,req.path,req.attempts+1);
    update ei_partants_internal.requests
    set attempts=attempts+1, sent_at=now(), request_id=net.http_get(source,
      headers := '{"Accept":"application/json","User-Agent":"EcurieInitial-Partants/1.0 (contact@ecurie-initial.com)"}'::jsonb,
      timeout_milliseconds := 12000)
    where run_id=run.id and path=req.path;
  end loop;

  if exists (select 1 from ei_partants_internal.requests where run_id=run.id and state='pending') then return; end if;

  select count(*) filter (where kind='participants' and state='ok'),
    coalesce(jsonb_agg(jsonb_build_object('stage',kind,'date',day,'path',path,'attempts',attempts,'detail',detail)
      order by kind,path) filter (where state='error'),'[]') into checked,errors
  from ei_partants_internal.requests where run_id=run.id;
  select coalesce(jsonb_agg(c || jsonb_build_object('_verified_at',p.sent_at) order by c->>'slug', c#>>'{event,date}', c#>>'{event,course}'),'[]') into hits
  from ei_partants_internal.requests p cross join lateral jsonb_array_elements(p.candidates) c
  where p.run_id=run.id;

  if run.roster is not null and run.editorial is not null and checked>0 then
    for hit in select value from jsonb_array_elements(hits) loop
      if (select count(*) from jsonb_array_elements(hits) h where h->>'slug'=hit->>'slug'
        and h#>>'{event,date}'=hit#>>'{event,date}' and
        ei_partants_internal.venue_key(h#>>'{event,hippodrome}')=ei_partants_internal.venue_key(hit#>>'{event,hippodrome}'))>1 then
        outcomes := 'conflict';
      else
        if hit ? '_early_outcome' then
          outcomes := hit->>'_early_outcome';
        else
          outcomes := ei_partants_internal.apply_candidate(hit,run.editorial,coalesce((hit->>'_verified_at')::timestamptz,clock_timestamp()),run.hourly_slot is not null);
        end if;
      end if;
      counts := counts || jsonb_build_object(outcomes,coalesce((counts->>outcomes)::integer,0)+1);
    end loop;
  end if;

  update ei_partants_internal.runs set finished_at=clock_timestamp(),
    status=case when run.roster is null or run.editorial is null or checked=0 then 'failed'
      when jsonb_array_length(errors)>0 or counts ?| array['conflict','full','incomplete'] then 'partial'
      else 'ok' end,
    roster=null, editorial=null, report=jsonb_build_object(
      'mode',case when run.hourly_slot is null then 'preview' else 'live' end,
      'roster_count',coalesce(jsonb_array_length(run.roster),0),
      'races_checked',checked,
      'races_discovered',(select count(*) from ei_partants_internal.requests where run_id=run.id and kind='participants'),
      'horses_matched',(select count(distinct h->>'slug') from jsonb_array_elements(hits) h),
      'new_races',coalesce((counts->>'created')::integer,0),
      'updates',coalesce((counts->>'updated')::integer,0),
      'duplicates_avoided',coalesce((counts->>'unchanged')::integer,0)+coalesce((counts->>'updated')::integer,0),
      'retries',(select coalesce(sum(greatest(attempts-1,0)),0) from ei_partants_internal.requests where run_id=run.id),
      'pending_programmes',(select coalesce(jsonb_agg(day order by day),'[]') from ei_partants_internal.requests where run_id=run.id and state='unpublished'),
      'outcomes',counts, 'errors',errors,
      'matches',(select coalesce(jsonb_agg(jsonb_build_object(
        'slug',h->>'slug','course',h#>>'{event,course}','date',h#>>'{event,date}',
        'prix',h#>>'{event,prix}','statut',h#>>'{event,statut}','numero',h#>'{event,numero}',
        'field_size',jsonb_array_length(h#>'{event,partants}'))),'[]') from jsonb_array_elements(hits) h)
    ) where id=run.id;
  update ei_partants_internal.requests set candidates=null,race=null where run_id=run.id and kind='participants';
end;
$function$;

CREATE OR REPLACE FUNCTION ei_internal.check_runtime_health()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 name text; job integer; enabled boolean; latest timestamptz; failed integer;
 missing integer; sent integer; late integer; overdue integer;
begin
 foreach name in array array['ei_initial_push_dispatch','ei_tribune_dispatch'] loop
  select j.jobid,j.active into job,enabled from cron.job j where j.jobname=name;
  select count(*) into failed from cron.job_run_details d
   where d.jobid=job and d.start_time>now()-interval '15 minutes' and d.status='failed';
  select max(r.created) into latest from net._http_response r
   where r.status_code=200 and not r.timed_out
   and (r.content like case when name='ei_initial_push_dispatch' then '%"ok":true%"races":%' else '%"ok":true%"claimed":%' end
        or (name='ei_tribune_dispatch' and r.content like '%"ok":true%"quiet":true%'));
  perform ei_internal.record_runtime_health(name,
   case when enabled is distinct from true or latest is null or latest<now()-interval '4 minutes' or failed>0 then 'error' else 'ok' end,
   jsonb_build_object('cron_active',coalesce(enabled,false),'last_http_success',latest,'cron_failures_15m',failed));
 end loop;
 select count(*) filter(where accepted_at is not null),
        count(*) filter(where accepted_at<now()-interval '10 minutes' and received_at is null),
        count(*) filter(where received_at>accepted_at+interval '1 minute')
 into sent,missing,late from public.ei_push_receipts
 where created_at>now()-interval '1 hour' and alert_id not like 'admin-test:%' and category<>'device_test';
 perform ei_internal.record_runtime_health('push_receipts',case when missing>0 or late>0 then 'degraded' else 'ok' end,
  jsonb_build_object('provider_accepted_1h',sent,'unconfirmed_over_10m',missing,'received_over_60s',late,'retransmit_on_missing_ack',false));
 select count(*) into overdue from public.ei_push_races r
 where r.statut='partant' and r.depart<now()-interval '20 minutes' and r.depart>now()-interval '48 hours'
 and not exists(select 1 from public.ei_push_alerts a where a.categorie='results' and a.cheval_slug=r.cheval_slug
  and a.payload->>'date'=r.date_course::text and a.payload->>'official'='true');
 perform ei_internal.record_runtime_health('race_results',case when overdue>0 then 'error' else 'ok' end,
  jsonb_build_object('official_results_missing_after_20m',overdue,'discovery_of_unknown_entries','requires_official_source_check'));
end;
$function$;

CREATE OR REPLACE FUNCTION public.ei_record_push_race_atomic(p_race jsonb, p_bootstrap boolean, p_heure text)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r public.ei_push_races%rowtype; old_status text; t timestamptz:=clock_timestamp(); local_date date:=(t at time zone 'Europe/Paris')::date; detail jsonb; inserted integer:=0;
begin
 r:=jsonb_populate_record(null::public.ei_push_races,p_race);
 if r.event_key is null or r.cheval_slug is null or r.date_course is null or r.statut is null then raise exception 'invalid race'; end if;
 perform pg_advisory_xact_lock(hashtextextended('ei-push-race:'||r.event_key,0));
 select statut into old_status from public.ei_push_races where event_key=r.event_key for update;
 insert into public.ei_push_races(event_key,cheval_slug,cheval_nom,date_course,hippodrome,course,statut,depart)
 values(r.event_key,r.cheval_slug,r.cheval_nom,r.date_course,r.hippodrome,r.course,r.statut,r.depart)
 on conflict(event_key) do update set cheval_slug=excluded.cheval_slug,cheval_nom=excluded.cheval_nom,date_course=excluded.date_course,hippodrome=excluded.hippodrome,course=excluded.course,statut=excluded.statut,depart=excluded.depart,updated_at=case when ei_push_races.statut is distinct from excluded.statut or ei_push_races.depart is distinct from excluded.depart then t else ei_push_races.updated_at end
 where (ei_push_races.cheval_slug,ei_push_races.cheval_nom,ei_push_races.date_course,ei_push_races.hippodrome,ei_push_races.course,ei_push_races.statut,ei_push_races.depart) is distinct from (excluded.cheval_slug,excluded.cheval_nom,excluded.date_course,excluded.hippodrome,excluded.course,excluded.statut,excluded.depart);
 if p_bootstrap or r.date_course<local_date or old_status is not distinct from r.statut then return 0; end if;
 detail:=jsonb_build_object('nom',r.cheval_nom,'hippodrome',r.hippodrome,'date',r.date_course,'heure',coalesce(p_heure,''),'course',r.course);
 if r.statut='partant' and old_status is distinct from 'partant' and (r.depart is null or r.depart>t) then
  insert into public.ei_push_alerts(id,categorie,cheval_slug,payload,expires_at)
  values('confirmed-final:'||r.event_key,'confirmed',r.cheval_slug,detail,least(t+interval '6 hours',coalesce(r.depart,t+interval '6 hours'))) on conflict(id) do nothing;
  get diagnostics inserted=row_count;
 elsif old_status='partant' and r.statut in ('np','non-partant') then
  insert into public.ei_push_alerts(id,categorie,cheval_slug,payload,expires_at)
  values('withdrawn:non-partant:'||r.event_key,'withdrawn',r.cheval_slug,detail||jsonb_build_object('statut',r.statut,'event_key',r.event_key),t+interval '12 hours') on conflict(id) do nothing;
  get diagnostics inserted=row_count;
 end if;
 return inserted;
end $function$;

CREATE OR REPLACE FUNCTION ei_notification_watchdog.run_cycle()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare repairs jsonb; s jsonb;
begin
 if not pg_try_advisory_xact_lock(194855671,122026) then return; end if;
 repairs:=ei_notification_watchdog.reconcile();
 s:=ei_notification_watchdog.tick();
 perform ei_internal.record_runtime_health('notification_watchdog_reconciliation','ok',repairs);
end $function$;

do $patch$
declare
 src text;
 old_loop text := $old$for j in select names.name,c.jobid,c.active from unnest(array['ei_initial_push_dispatch','ei_tribune_dispatch','ei_team_notification_dispatch']) names(name) left join cron.job c on c.jobname=names.name loop$old$;
 new_loop text := $new$for j in
  select names.name,c.jobid,c.active,s.last_success,coalesce(s.failures,0) as failures
  from unnest(array['ei_initial_push_dispatch','ei_tribune_dispatch','ei_team_notification_dispatch']) names(name)
  left join cron.job c on c.jobname=names.name
  left join ei_internal.recent_cron_job_health(t) s on s.job_id=c.jobid
 loop$new$;
 old_query text := $old$select max(start_time) filter(where status='succeeded'),count(*) filter(where status='failed') into last_run,failures from cron.job_run_details where jobid=j.jobid and start_time>t-interval '15 minutes';$old$;
 new_query text := $new$last_run:=j.last_success;
  failures:=j.failures;$new$;
 old_guard text := $old$left join cron.job j on j.jobname=names.name
     where j.active is distinct from true or not exists (
       select 1 from cron.job_run_details d where d.jobid=j.jobid and d.status='succeeded'
       and d.start_time>=t-interval '5 minutes'
     )$old$;
 new_guard text := $new$left join cron.job j on j.jobname=names.name
     left join ei_internal.recent_cron_job_health(t) s on s.job_id=j.jobid
     where j.active is distinct from true or s.last_success is null or s.last_success<t-interval '5 minutes'$new$;
begin
 select pg_get_functiondef('ei_notification_watchdog.tick()'::regprocedure) into src;
 if strpos(src,new_loop)>0 and strpos(src,new_query)>0 then
  execute replace(replace(src,new_loop,old_loop),new_query,old_query);
 elsif strpos(src,old_loop)=0 or strpos(src,old_query)=0 then
  raise exception 'Unexpected notification watchdog check definition';
 end if;
 select pg_get_functiondef('ei_notification_watchdog.guard()'::regprocedure) into src;
 if strpos(src,new_guard)>0 then
  execute replace(src,new_guard,old_guard);
 elsif strpos(src,old_guard)=0 then
  raise exception 'Unexpected notification watchdog guard definition';
 end if;
end $patch$;

drop function if exists ei_internal.recent_cron_job_health(timestamptz);
commit;
