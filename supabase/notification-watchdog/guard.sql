
create table if not exists ei_notification_watchdog.notice (
 singleton boolean primary key default true check(singleton),
 signature text, ticket uuid, manager uuid, reason text,
 reserved_at timestamptz, claimed_at timestamptz, request_id bigint,
 http_status integer, delivery_state text
);
alter table ei_notification_watchdog.notice enable row level security;
revoke all on ei_notification_watchdog.notice from public,anon,authenticated;
insert into ei_notification_watchdog.notice(singleton) values(true) on conflict do nothing;
grant usage on schema ei_notification_watchdog to service_role;
grant select,update on ei_notification_watchdog.notice to service_role;
create or replace function public.ei_notification_watchdog_claim(p_ticket text)
returns jsonb language sql security invoker set search_path='' as $$
 update ei_notification_watchdog.notice set claimed_at=clock_timestamp()
 where singleton and ticket::text=p_ticket and claimed_at is null and signature is not null
 and reserved_at>clock_timestamp()-interval '2 minutes'
 and not ei_notification_watchdog.quiet(clock_timestamp())
 returning jsonb_build_object('manager',manager,'reason',reason)
$$;
revoke all on function public.ei_notification_watchdog_claim(text) from public,anon,authenticated;
grant execute on function public.ei_notification_watchdog_claim(text) to service_role;
grant execute on function ei_notification_watchdog.quiet(timestamptz) to service_role;
create or replace function ei_notification_watchdog.can_close(accepted boolean,received boolean,shown boolean,explicit_failure boolean)
returns boolean language sql immutable set search_path='' as $$
 select (accepted or received or shown) and not explicit_failure
$$;
create or replace function ei_notification_watchdog.reconcile()
returns jsonb language plpgsql set search_path='' as $$
declare w int; n int;
begin
 -- A closed reservation is never reset, deleted or retried. A stale sending
 -- row is closed only with positive transport/receipt evidence and no display failure.
 with candidates as (
 select d.alert_id,d.subscription_id from public.ei_push_alerts a
 join public.ei_push_deliveries d on d.alert_id=a.id
 where a.expires_at>now() and d.state='sending' and d.updated_at<now()-interval '10 minutes'
 and exists(select 1 from public.ei_push_receipts r where r.alert_id=d.alert_id and r.subscription_id=d.subscription_id and (r.accepted_at is not null or r.received_at is not null or r.shown_at is not null))
 and not exists(select 1 from public.ei_push_receipts r where r.alert_id=d.alert_id and r.subscription_id=d.subscription_id and r.display_error='display-failed' and r.shown_at is null and r.duplicate_at is null)
 limit 100 for update of d skip locked
 ) update public.ei_push_deliveries d set state='sent' from candidates c where d.alert_id=c.alert_id and d.subscription_id=c.subscription_id and d.state='sending';
 get diagnostics w=row_count;
 with candidates as (
 select d.alert_id,d.device_id from public.ei_push_alerts a
 join public.ei_native_push_deliveries d on d.alert_id=a.id
 join public.ei_push_receipts r on r.id=d.receipt_id and r.alert_id=d.alert_id and r.native_device_id=d.device_id
 where a.expires_at>now() and d.state in ('sending','uncertain') and d.updated_at<now()-interval '10 minutes'
 and (r.accepted_at is not null or r.received_at is not null or r.shown_at is not null)
 and not exists(select 1 from public.ei_push_receipts x where x.alert_id=d.alert_id and x.native_device_id=d.device_id and x.display_error='display-failed' and x.shown_at is null and x.duplicate_at is null)
 limit 100 for update of d skip locked
 ) update public.ei_native_push_deliveries d set state='sent' from candidates c where d.alert_id=c.alert_id and d.device_id=c.device_id and d.state in ('sending','uncertain');
 get diagnostics n=row_count;
 return jsonb_build_object('closed_web',w,'closed_native',n,'transport_calls',0);
end $$;
create or replace function ei_notification_watchdog.run_cycle()
returns void language plpgsql set search_path='' as $$
declare repairs jsonb; s jsonb;
begin
 if not pg_try_advisory_xact_lock(194855671,122026) then return; end if;
 repairs:=ei_notification_watchdog.reconcile();
 s:=ei_notification_watchdog.tick();
 perform ei_internal.record_runtime_health('notification_watchdog_reconciliation','ok',repairs);
end $$;
create or replace function ei_notification_watchdog.guard()
returns jsonb language plpgsql set search_path='' as $$
declare t timestamptz:=clock_timestamp(); h record; n ei_notification_watchdog.notice%rowtype;
 reasons text[]:='{}'; sig text; owner_id uuid; new_ticket uuid; req bigint; high_missing int; support_fails int;
begin
 if not pg_try_advisory_xact_lock(194855671,122027) then return '{"status":"locked"}'; end if;
 select * into n from ei_notification_watchdog.notice where singleton for update;
 if n.request_id is not null and n.http_status is null then
  update ei_notification_watchdog.notice a set http_status=r.status_code,
    delivery_state=case when r.timed_out then 'uncertain' when r.status_code=200 then left(coalesce((r.content::jsonb)->>'state','unknown'),32) else 'http_error' end
  from net._http_response r where a.singleton and r.id=n.request_id and r.content is not null and (r.status_code=200 or r.status_code>=400);
 end if;
 select * into h from ei_internal.runtime_health where check_name='notification_watchdog';
 if not exists(select 1 from cron.job where jobname='notification-watchdog' and active)
 or h.checked_at is null or h.checked_at<t-interval '12 minutes' then reasons:=array_append(reasons,'Surveillant arrêté ou sans activité depuis 12 min'); end if;
 if h.checked_at>=t-interval '12 minutes' then
  if h.state='error' and h.consecutive_failures>=3 then
   if coalesce((h.details->>'unhealthy_cron_jobs')::int,0)>0 then reasons:=array_append(reasons,'Programmateur de distribution en défaut'); end if;
   if coalesce((h.details->>'team_overdue')::int,0)>0 then reasons:=array_append(reasons,'File de messagerie privée en retard'); end if;
   if coalesce((h.details->>'tribune_overdue')::int,0)>0 then reasons:=array_append(reasons,'File tribune en retard'); end if;
   if coalesce((h.details->>'stale_or_uncertain')::int,0)>0 then reasons:=array_append(reasons,'Envois bloqués ou incertains à contrôler'); end if;
   if coalesce((h.details->>'possible_multiple_displays')::int,0)>0 then reasons:=array_append(reasons,'Affichages multiples possibles'); end if;
   if coalesce((h.details->>'missing_daily')::int,0)>0 then reasons:=array_append(reasons,'Synthèse quotidienne manquante'); end if;
   if coalesce((h.details->>'missing_live_reminders')::int,0)>0 then reasons:=array_append(reasons,'Rappels attendus manquants'); end if;
  end if;
  if h.consecutive_failures>=3 and coalesce((h.details->>'results_to_verify')::int,0)>0 then reasons:=array_append(reasons,'Résultats officiels à vérifier'); end if;
  select count(*) into high_missing from (
   select x->>'support',sum((x->>'accepted')::int) a,sum((x->>'unconfirmed')::int) u from jsonb_array_elements(coalesce(h.details->'by_support_category','[]')) x group by 1
   having sum((x->>'accepted')::int)>=10 and sum((x->>'unconfirmed')::int)*100>=60*sum((x->>'accepted')::int)
  ) s;
  perform ei_internal.record_runtime_health('notification_watchdog_support',case when high_missing>0 then 'degraded' else 'ok' end,jsonb_build_object('supports_with_high_unconfirmed_ratio',high_missing,'threshold_percent',60,'minimum_accepted',10,'not_proof_of_failure',true));
  select consecutive_failures into support_fails from ei_internal.runtime_health where check_name='notification_watchdog_support';
  if high_missing>0 and support_fails>=3 then reasons:=array_append(reasons,'Taux élevé de réceptions non confirmées sur un support (échec non prouvé)'); end if;
 end if;
 if exists(select 1 from ei_internal.runtime_health where check_name in ('ei_initial_push_dispatch','ei_tribune_dispatch') and state='error' and consecutive_failures>=3 and checked_at>t-interval '12 minutes') then reasons:=array_append(reasons,'Moteur principal ou tribune sans réponse HTTP confirmée'); end if;
 if cardinality(reasons)=0 then
  update ei_notification_watchdog.notice set signature=null where singleton and signature is not null;
  return jsonb_build_object('status','normal','transport_calls',0);
 end if;
 if ei_notification_watchdog.quiet(t) then return jsonb_build_object('status','quiet','transport_calls',0); end if;
 sig:=md5(array_to_string(reasons,'|'));
 if n.signature=sig or n.reserved_at>t-interval '1 hour' then return jsonb_build_object('status','deduplicated','transport_calls',0); end if;
 select c.manager into owner_id from ei_github_watchdog.control c join public.associes a on a.user_id=c.manager where c.singleton and a.actif and a.administrateur;
 if owner_id is null then return jsonb_build_object('status','manager_unavailable','transport_calls',0); end if;
 new_ticket:=gen_random_uuid();
 update ei_notification_watchdog.notice set signature=sig,ticket=new_ticket,manager=owner_id,reason=array_to_string(reasons,' ; '),reserved_at=t,claimed_at=null,http_status=null,delivery_state=null,request_id=null where singleton;
 select net.http_post(url:='https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/notification-watchdog',headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||(select decrypted_secret from vault.decrypted_secrets where name='ei_initial_push_job_secret' limit 1)),body:=jsonb_build_object('ticket',new_ticket),timeout_milliseconds:=45000) into req;
 update ei_notification_watchdog.notice set request_id=req where singleton;
 return jsonb_build_object('status','reserved','transport_calls',1);
end $$;
revoke all on function ei_notification_watchdog.can_close(boolean,boolean,boolean,boolean) from public,anon,authenticated;
revoke all on function ei_notification_watchdog.reconcile() from public,anon,authenticated;
revoke all on function ei_notification_watchdog.run_cycle() from public,anon,authenticated;
revoke all on function ei_notification_watchdog.guard() from public,anon,authenticated;
do $$ begin
 if ei_notification_watchdog.can_close(false,false,false,false) or ei_notification_watchdog.can_close(true,true,false,true) or not ei_notification_watchdog.can_close(true,false,false,false) then raise exception 'safe reconciliation test failed'; end if;
 if has_function_privilege('anon','public.ei_notification_watchdog_claim(text)','EXECUTE') or has_function_privilege('authenticated','public.ei_notification_watchdog_claim(text)','EXECUTE') then raise exception 'privacy test failed'; end if;
end $$;
select cron.schedule('notification-watchdog','*/5 * * * *','select ei_notification_watchdog.run_cycle();');
select cron.schedule('notification-watchdog-guard','2-59/5 * * * *','select ei_notification_watchdog.guard();');
