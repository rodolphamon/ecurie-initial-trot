-- Reduce IO on the critical paths without changing delivery schedules.
set local lock_timeout = '2s';
set local statement_timeout = '8s';

-- The production cron log is owned by Supabase. Use its run ID index to
-- read the recent suffix without sequentially scanning the entire log.
create or replace function ei_internal.recent_cron_job_health(p_at timestamptz)
returns table(job_id bigint, last_success timestamptz, failures bigint)
language sql stable set search_path to '' as $fn$
 with newest as materialized (
  select d.runid, d.jobid, d.status, d.start_time
  from cron.job_run_details d order by d.runid desc limit 1024
 ), boundary as (
  select min(runid) as runid, count(*) as sampled, min(start_time) as oldest_started
  from newest
 ), relevant as (
  select n.jobid, n.status, n.start_time from newest n
  where n.start_time>p_at-interval '15 minutes'
  union all
  -- With more frequent new jobs, keep the full 15-minute window.
  -- Allow ample margin for runs whose connection took longer to start.
  select d.jobid, d.status, d.start_time from boundary b
  join cron.job_run_details d on d.runid<b.runid
  where b.sampled=1024
    and (b.oldest_started is null or b.oldest_started>p_at-interval '1 hour')
    and d.start_time>p_at-interval '15 minutes'
 )
 select r.jobid::bigint, max(r.start_time) filter(where r.status='succeeded'),
  count(*) filter(where r.status='failed')
 from relevant r group by r.jobid;
$fn$;
revoke all on function ei_internal.recent_cron_job_health(timestamptz) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION ei_internal.check_runtime_health()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 jobs_health jsonb;
 name text; job integer; enabled boolean; latest timestamptz; failed integer;
 missing integer; sent integer; late integer; overdue integer;
begin
 if not pg_try_advisory_xact_lock(194855671,122028) then return; end if;
 select coalesce(jsonb_object_agg(s.job_id, s.failures),'{}') into jobs_health
 from ei_internal.recent_cron_job_health(now()) s;
 foreach name in array array['ei_initial_push_dispatch','ei_tribune_dispatch'] loop
  select j.jobid,j.active into job,enabled from cron.job j where j.jobname=name;
  failed:=coalesce((jobs_health->>job::text)::integer,0);
  select r.created into latest from net._http_response r
   where r.created>=now()-interval '15 minutes' and r.status_code=200 and not r.timed_out
   and (r.content like case when name='ei_initial_push_dispatch' then '%"ok":true%"races":%' else '%"ok":true%"claimed":%' end
        or (name='ei_tribune_dispatch' and r.content like '%"ok":true%"quiet":true%'))
   order by r.created desc limit 1;
  if latest is null then
   select (h.details->>'last_http_success')::timestamptz into latest
   from ei_internal.runtime_health h where h.check_name=name;
  end if;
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

-- Keep existing logic for private queues, quiet hours, delivery claims,
-- and owner alerts. Only source their cron observations from the indexed suffix.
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
 if strpos(src,old_loop)>0 and strpos(src,old_query)>0 then
  execute replace(replace(src,old_loop,new_loop),old_query,new_query);
 elsif strpos(src,new_loop)=0 or strpos(src,new_query)=0 then
  raise exception 'Unexpected notification watchdog check definition';
 end if;
 select pg_get_functiondef('ei_notification_watchdog.guard()'::regprocedure) into src;
 if strpos(src,old_guard)>0 then
  execute replace(src,old_guard,new_guard);
 elsif strpos(src,new_guard)=0 then
  raise exception 'Unexpected notification watchdog guard definition';
 end if;
end $patch$;

CREATE OR REPLACE FUNCTION public.ei_record_push_race_atomic(p_race jsonb, p_bootstrap boolean, p_heure text)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r public.ei_push_races%rowtype; existing public.ei_push_races%rowtype; old_status text; t timestamptz:=clock_timestamp(); local_date date:=(t at time zone 'Europe/Paris')::date; detail jsonb; inserted integer:=0;
begin
 r:=jsonb_populate_record(null::public.ei_push_races,p_race);
 if r.event_key is null or r.cheval_slug is null or r.date_course is null or r.statut is null then raise exception 'invalid race'; end if;
 perform pg_advisory_xact_lock(hashtextextended('ei-push-race:'||r.event_key,0));
 -- The advisory lock serializes calls for this event. Read identical rows without locking the tuple.
 select d.* into existing from public.ei_push_races d where d.event_key=r.event_key;
 if found and (existing.cheval_slug,existing.cheval_nom,existing.date_course,existing.hippodrome,existing.course,existing.statut,existing.depart)
    is not distinct from (r.cheval_slug,r.cheval_nom,r.date_course,r.hippodrome,r.course,r.statut,r.depart) then
  return 0;
 end if;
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
 -- The main watchdog still records a heartbeat on every cycle.
 -- Keep each positive repair and refresh identical idle details every 30 minutes.
 if repairs->>'closed_web' is distinct from '0' or repairs->>'closed_native' is distinct from '0'
   or not exists (
    select 1 from ei_internal.runtime_health h
    where h.check_name='notification_watchdog_reconciliation' and h.state='ok'
      and h.details=repairs and h.checked_at>=now()-interval '30 minutes'
   ) then
  perform ei_internal.record_runtime_health('notification_watchdog_reconciliation','ok',repairs);
 end if;
end $function$;
