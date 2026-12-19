-- Revalidate runtime recovery immediately before reserving or claiming an administrative alert.
-- The existing one-minute dispatch schedule is the bounded automatic retry.
-- Do not reset delivery reservations or resend accepted/uncertain deliveries.
create or replace function ei_notification_watchdog.http_fault_persists(p_now timestamptz)
returns boolean language sql stable set search_path to '' as $fn$
 select exists (
   select 1 from ei_internal.runtime_health h
   where h.check_name in ('ei_initial_push_dispatch','ei_tribune_dispatch')
     and h.state='error' and h.consecutive_failures>=3
     and h.checked_at>p_now-interval '12 minutes'
     and not exists (
       select 1 from net._http_response r
       where r.created>=p_now-interval '4 minutes' and r.created<=p_now
         and r.status_code=200 and not coalesce(r.timed_out,false)
         and r.content ~ '"ok"[[:space:]]*:[[:space:]]*true'
         and (case when h.check_name='ei_initial_push_dispatch'
           then r.content ~ '"races"[[:space:]]*:' and r.content ~ '"cycle_id"[[:space:]]*:'
           else r.content ~ '"claimed"[[:space:]]*:' or r.content ~ '"quiet"[[:space:]]*:[[:space:]]*true' end)
     )
 );
$fn$;
revoke all on function ei_notification_watchdog.http_fault_persists(timestamptz) from public, anon, authenticated;
grant execute on function ei_notification_watchdog.http_fault_persists(timestamptz) to service_role;

do $patch$
declare src text; old_http text; new_http text; old_cron text; new_cron text;
begin
 select pg_get_functiondef('ei_notification_watchdog.guard()'::regprocedure) into src;
 old_http := $old$if exists(select 1 from ei_internal.runtime_health where check_name in ('ei_initial_push_dispatch','ei_tribune_dispatch') and state='error' and consecutive_failures>=3 and checked_at>t-interval '12 minutes') then$old$;
 new_http := $new$if ei_notification_watchdog.http_fault_persists(t) then$new$;
 old_cron := $old$if coalesce((h.details->>'unhealthy_cron_jobs')::int,0)>0 then$old$;
 new_cron := $new$if coalesce((h.details->>'unhealthy_cron_jobs')::int,0)>0
   and exists (
     select 1 from unnest(array['ei_initial_push_dispatch','ei_tribune_dispatch','ei_team_notification_dispatch']) names(name)
     left join cron.job j on j.jobname=names.name
     where j.active is distinct from true or not exists (
       select 1 from cron.job_run_details d where d.jobid=j.jobid and d.status='succeeded'
       and d.start_time>=t-interval '5 minutes'
     )
   ) then$new$;
 if position(old_http in src)=0 and position(new_http in src)=0 then raise exception 'Unexpected guard HTTP predicate'; end if;
 if position(old_cron in src)=0 and position(new_cron in src)=0 then raise exception 'Unexpected guard cron predicate'; end if;
 src:=replace(replace(src,old_http,new_http),old_cron,new_cron);
 execute src;
end $patch$;

-- Recheck HTTP recovery at claim time, not just at the prior watchdog tick.
-- Retain every unrelated reason and the original quiet hours and ticket limits.
create or replace function public.ei_notification_watchdog_claim(p_ticket text)
returns jsonb language plpgsql set search_path to '' as $fn$
declare n ei_notification_watchdog.notice%rowtype;
        t timestamptz:=clock_timestamp(); reasons text[];
begin
 select * into n from ei_notification_watchdog.notice
 where singleton and ticket::text=p_ticket and claimed_at is null and signature is not null
   and reserved_at>t-interval '2 minutes' and not ei_notification_watchdog.quiet(t)
 for update;
 if not found then return null; end if;
 reasons:=string_to_array(n.reason,' ; ');
 if 'Moteur principal ou tribune sans réponse HTTP confirmée'=any(reasons)
   and not ei_notification_watchdog.http_fault_persists(t) then
   reasons:=array_remove(reasons,'Moteur principal ou tribune sans réponse HTTP confirmée');
 end if;
 if coalesce(cardinality(reasons),0)=0 then
   update ei_notification_watchdog.notice set claimed_at=t,signature=null,reserved_at=null,
     delivery_state='recovered_before_send' where singleton;
   return null;
 end if;
 update ei_notification_watchdog.notice set claimed_at=t,reason=array_to_string(reasons,' ; '),
   signature=md5(array_to_string(reasons,'|')) where singleton;
 return jsonb_build_object('manager',n.manager,'reason',array_to_string(reasons,' ; '));
end $fn$;
