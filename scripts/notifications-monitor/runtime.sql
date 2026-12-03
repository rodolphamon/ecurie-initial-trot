-- Lecture seule. Aucun secret ni commande cron dans le résultat.
select jsonb_build_object(
 'observed_at',now(),
 'cron',(select jsonb_agg(jsonb_build_object('id',jobid,'name',jobname,'schedule',schedule,'active',active)) from cron.job where jobname in ('ei_initial_push_dispatch','ei_tribune_dispatch')),
 'runs',(select jsonb_agg(x) from (select jobid,status,count(*) n,max(end_time) covered_until from cron.job_run_details where start_time>now()-interval '2 hours' and jobid in(select jobid from cron.job where jobname in ('ei_initial_push_dispatch','ei_tribune_dispatch')) group by 1,2)x),
 'http',(select jsonb_agg(x) from (select status_code,timed_out,count(*) n,max(created) covered_until from net._http_response where created>now()-interval '2 hours' group by 1,2)x),
 'bodies',(select jsonb_agg(x) from (select content,count(*) n,max(created) covered_until from net._http_response where created>now()-interval '10 minutes' group by content)x),
 'delivery_states',(select jsonb_agg(x) from (select state,count(*) n,max(updated_at) last_at from public.ei_push_deliveries group by state)x),
 'uncertain_delivery_keys',(select coalesce(jsonb_agg(md5(d.alert_id||'|'||d.subscription_id::text)),'[]') from public.ei_push_deliveries d where state='sending' and updated_at<now()-interval '5 minutes'),
 'tribune_states',(select jsonb_agg(x) from (select state,last_error,count(*) n,max(updated_at) last_at from public.ei_tribune_notifications group by state,last_error)x)
) as snapshot;
