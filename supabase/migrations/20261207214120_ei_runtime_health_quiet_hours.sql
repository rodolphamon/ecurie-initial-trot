-- A deliberate night silence is a successful cron response, not an outage.
create or replace function ei_internal.check_runtime_health()
returns void language plpgsql set search_path='' as $$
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
$$;
select ei_internal.check_runtime_health();
