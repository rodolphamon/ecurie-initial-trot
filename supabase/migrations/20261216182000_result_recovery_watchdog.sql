-- Independent official results recovery, no changes to the push delivery cron.
create schema if not exists ei_result_watchdog;
revoke all on schema ei_result_watchdog from public, anon, authenticated;
create table if not exists ei_result_watchdog.state (
 singleton boolean primary key default true check(singleton),
 last_attempt timestamptz not null default '-infinity'
);
alter table ei_result_watchdog.state enable row level security;
revoke all on ei_result_watchdog.state from public, anon, authenticated;
insert into ei_result_watchdog.state(singleton) values(true) on conflict do nothing;
select cron.schedule('ei_result_recovery_h15','* * * * *',$job$
 with overdue as (
  select 1 from public.ei_push_races r
  where r.statut='partant' and r.depart between now()-interval '12 hours' and now()-interval '15 minutes'
  and not exists (
   select 1 from public.ei_push_alerts a
   where a.categorie='results' and a.cheval_slug=r.cheval_slug
   and a.payload->>'official'='true' and a.payload->>'date'=r.date_course::text
   and (a.id='results:'||r.event_key or lower(trim(a.payload->>'hippodrome'))=lower(trim(r.hippodrome)))
  )
  limit 1
 ), reserved as (
  update ei_result_watchdog.state set last_attempt=now()
  where singleton and last_attempt<=now()-interval '5 minutes'
  and exists(select 1 from overdue) returning singleton
 )
 select net.http_post(
  url:='https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/result-recovery',
  headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||
   (select decrypted_secret from vault.decrypted_secrets where name='ei_initial_push_job_secret' limit 1)),
  body:='{}'::jsonb,timeout_milliseconds:=20000
 ) as request_id from reserved;
$job$);