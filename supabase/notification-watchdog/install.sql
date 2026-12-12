
create schema if not exists ei_notification_watchdog;
revoke all on schema ei_notification_watchdog from public, anon, authenticated;
create or replace function ei_notification_watchdog.quiet(t timestamptz)
returns boolean language sql stable set search_path='' as $$
 select (t at time zone 'Europe/Paris')::time < time '08:00' or (t at time zone 'Europe/Paris')::time >= time '22:30'
$$;
create or replace function ei_notification_watchdog.classify(native boolean, ua text)
returns text language sql immutable set search_path='' as $$
 select case when native then 'android_apk' when ua ~* 'iPhone|iPod' then 'iphone_web' when ua ~* 'Android' and ua ~* 'Chrome/' and ua !~* 'EdgA|OPR/|SamsungBrowser|Firefox|; wv\)' then 'chrome_android' when coalesce(ua,'')='' then 'web_unknown' else 'other_web' end
$$;
create or replace function ei_notification_watchdog.outcome(accepted boolean, received boolean, shown boolean, duplicate boolean, display_failure boolean, delivery_state text)
returns text language sql immutable set search_path='' as $$
 select case when shown or duplicate then 'display_confirmed' when received and display_failure then 'display_failed' when received then 'received_unconfirmed_display' when accepted or delivery_state='sent' then 'accepted_unconfirmed' when delivery_state='gone' then 'invalid_destination' when delivery_state='failed' then 'failed_recorded' else 'uncertain' end
$$;
create or replace function ei_notification_watchdog.tick()
returns jsonb language plpgsql set search_path='' as $$
declare
 t timestamptz:=clock_timestamp(); local_t timestamp:=t at time zone 'Europe/Paris'; q boolean:=ei_notification_watchdog.quiet(t);
 stats jsonb; d jsonb; j record; last_run timestamptz; failed_jobs int; missing_daily int:=0; missing_reminders int:=0;
 overdue_results int:=0; team_due int:=0; tribune_due int:=0; invalid_web int; invalid_native int; stalled int; duplicates int;
 n int; failures int; summary jsonb;
begin
 if not pg_try_advisory_xact_lock(194855671,122026) then return jsonb_build_object('status','locked'); end if;
 -- All measurements are aggregates. No token, endpoint, user id or message body is stored.
 with recent as (
 select r.alert_id, coalesce(r.native_device_id,r.subscription_id) destination,
 ei_notification_watchdog.classify(r.native_device_id is not null,s.client_info->>'user_agent') support,
 coalesce(a.categorie,r.category,'unknown') category,
 r.accepted_at,r.received_at,r.shown_at,r.duplicate_at,r.display_error,
 case when r.native_device_id is not null then nd.state else wd.state end delivery_state
 from public.ei_push_receipts r
 left join public.ei_push_alerts a on a.id=r.alert_id
 left join public.ei_push_subscriptions s on s.id=r.subscription_id
 left join public.ei_push_deliveries wd on wd.alert_id=r.alert_id and wd.subscription_id=r.subscription_id
 left join public.ei_native_push_deliveries nd on nd.alert_id=r.alert_id and nd.device_id=r.native_device_id
 where r.created_at>=t-interval '2 hours'
 ), grouped as (
 select support,category,count(*) attempts,
 count(*) filter(where accepted_at is not null) accepted,
 count(*) filter(where received_at is not null) received,
 count(*) filter(where shown_at is not null) shown,
 count(*) filter(where accepted_at<t-interval '10 minutes' and received_at is null and shown_at is null and duplicate_at is null) unconfirmed,
 count(*) filter(where received_at>accepted_at+interval '60 seconds') delayed,
 count(*) filter(where display_error='display-failed' and shown_at is null and duplicate_at is null) explicit_display_failure,
 count(*) filter(where duplicate_at is not null) duplicate_reports
 from recent group by support,category
 ) select coalesce(jsonb_agg(to_jsonb(grouped) order by support,category),'[]'::jsonb) into stats from grouped;
 with accepted as (
 select r.alert_id,coalesce(r.native_device_id,r.subscription_id) destination,
 r.native_device_id is not null native,count(*) filter(where r.shown_at is not null and r.duplicate_at is null) shown
 from public.ei_push_receipts r where r.created_at>=t-interval '2 hours' and coalesce(r.native_device_id,r.subscription_id) is not null
 group by 1,2,3
 ) select count(*) into duplicates from accepted where shown>1;
 with recent_alerts as (select id from public.ei_push_alerts where expires_at>t-interval '2 hours'),
 deliveries as (
 select 'web' support,d.state,d.updated_at from recent_alerts a join public.ei_push_deliveries d on d.alert_id=a.id where d.updated_at>=t-interval '2 hours'
 union all select 'android_apk',d.state,d.updated_at from recent_alerts a join public.ei_native_push_deliveries d on d.alert_id=a.id where d.updated_at>=t-interval '2 hours'
 ), grouped as (select support,state,count(*) total from deliveries group by 1,2)
 select coalesce(jsonb_agg(to_jsonb(grouped)),'[]'::jsonb) into d from grouped;
 select count(*) into invalid_web from public.ei_push_subscriptions where last_error='push-endpoint-gone';
 select count(*) into invalid_native from public.ei_native_push_devices where last_error='fcm-unregistered' or (enabled and expires_at<=t);
 select count(*) into stalled from (
 select d.alert_id from public.ei_push_alerts a join public.ei_push_deliveries d on d.alert_id=a.id where a.expires_at>t and d.state='sending' and d.updated_at<t-interval '10 minutes'
 union all select d.alert_id from public.ei_push_alerts a join public.ei_native_push_deliveries d on d.alert_id=a.id where a.expires_at>t and d.state in ('sending','uncertain') and d.updated_at<t-interval '10 minutes'
 ) x;
 if not q then
  select count(*) into team_due from public.ei_team_notification_outbox o where o.state='pending' and o.not_before<t-interval '15 minutes' and local_t::time>=time '08:15';
  select count(*) into tribune_due from public.ei_tribune_notifications o where o.state in ('pending','awaiting','sending') and o.not_before<t-interval '15 minutes' and o.next_attempt<t-interval '15 minutes' and local_t::time>=time '09:15';
  select count(*) into missing_reminders from public.ei_push_races r where r.statut='partant' and r.date_course=local_t::date and r.depart>t+interval '2 minutes' and r.depart<t+interval '10 minutes' and not exists(select 1 from public.ei_push_alerts a where a.id='before15:'||r.event_key);
  if local_t::time>=time '10:13' and local_t::time<time '11:00' then
   select case when exists(select 1 from public.ei_push_races where date_course=local_t::date and statut='partant') and not exists(select 1 from public.ei_push_alerts where id='daily:'||local_t::date::text) then 1 else 0 end into missing_daily;
  end if;
 end if;
 select count(*) into overdue_results from public.ei_push_races r where r.statut='partant' and r.depart<t-interval '30 minutes' and r.depart>t-interval '24 hours' and not exists(select 1 from public.ei_push_alerts a where a.categorie='results' and a.cheval_slug=r.cheval_slug and a.payload->>'date'=r.date_course::text and a.payload->>'official'='true');
 failed_jobs:=0;
 for j in select names.name,c.jobid,c.active from unnest(array['ei_initial_push_dispatch','ei_tribune_dispatch','ei_team_notification_dispatch']) names(name) left join cron.job c on c.jobname=names.name loop
  select max(start_time) filter(where status='succeeded'),count(*) filter(where status='failed') into last_run,failures from cron.job_run_details where jobid=j.jobid and start_time>t-interval '15 minutes';
  n:=case when j.active is distinct from true or last_run is null or last_run<t-interval '5 minutes' or failures>=3 then 1 else 0 end;
  failed_jobs:=failed_jobs+n;
  perform ei_internal.record_runtime_health('notification_watchdog_job:'||j.name,case when n>0 then 'error' else 'ok' end,jsonb_build_object('active',coalesce(j.active,false),'last_cron_success',last_run,'failed_runs_15m',failures,'http_success_not_implied',true));
 end loop;
 summary:=jsonb_build_object('version','1.0.0','quiet',q,'receipt_window_minutes',120,'by_support_category',stats,'delivery_states',d,'invalid_web',invalid_web,'invalid_native',invalid_native,'stale_or_uncertain',stalled,'possible_multiple_displays',duplicates,'missing_daily',missing_daily,'missing_live_reminders',missing_reminders,'results_to_verify',overdue_results,'team_overdue',team_due,'tribune_overdue',tribune_due,'unhealthy_cron_jobs',failed_jobs,'resend_on_missing_receipt',false,'transport_calls',0);
 perform ei_internal.record_runtime_health('notification_watchdog',case when failed_jobs+missing_daily+missing_reminders+team_due+tribune_due+duplicates+stalled>0 then 'error' when overdue_results>0 then 'degraded' else 'ok' end,summary);
 return summary;
end $$;
revoke all on all functions in schema ei_notification_watchdog from public,anon,authenticated;
-- Isolated tests, no inserts into business tables and no transport.
do $$ begin
 if not ei_notification_watchdog.quiet('2026-12-12 21:30Z') or ei_notification_watchdog.quiet('2026-12-12 07:00Z') or not ei_notification_watchdog.quiet('2027-07-12 20:30Z') or ei_notification_watchdog.quiet('2027-07-12 06:00Z') then raise exception 'timezone test failed'; end if;
 if ei_notification_watchdog.outcome(true,false,false,false,false,'sent')<>'accepted_unconfirmed' or ei_notification_watchdog.outcome(false,false,false,false,false,'gone')<>'invalid_destination' or ei_notification_watchdog.outcome(true,true,false,false,true,'sent')<>'display_failed' or ei_notification_watchdog.outcome(true,true,true,false,false,'sent')<>'display_confirmed' then raise exception 'receipt test failed'; end if;
 if ei_notification_watchdog.classify(true,null)<>'android_apk' or ei_notification_watchdog.classify(false,'iPhone Safari')<>'iphone_web' or ei_notification_watchdog.classify(false,'Android Chrome/120')<>'chrome_android' or ei_notification_watchdog.classify(false,null)<>'web_unknown' then raise exception 'support test failed'; end if;
end $$;
select cron.schedule('notification-watchdog','*/5 * * * *','select ei_notification_watchdog.tick();');
