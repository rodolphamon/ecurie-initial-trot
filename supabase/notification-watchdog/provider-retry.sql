
alter table public.ei_push_deliveries add column if not exists provider_status integer;
alter table public.ei_push_deliveries add column if not exists retry_after timestamptz;
alter table public.ei_native_push_deliveries add column if not exists provider_status integer;
alter table public.ei_native_push_deliveries add column if not exists retry_after timestamptz;
create or replace function public.ei_claim_provider_retry(p_alert_id text,p_channel text,p_recipient_id uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare a public.ei_push_alerts%rowtype; t timestamptz:=clock_timestamp(); local_t time:=(t at time zone 'Europe/Paris')::time; n int;
begin
 if p_channel not in('web','native') or p_recipient_id is null or p_alert_id like 'admin-test:%' or local_t<time '08:00' or local_t>=time '22:30' then return false; end if;
 select * into a from public.ei_push_alerts where id=p_alert_id;
 if not found or a.expires_at<=t+interval '30 seconds' then return false; end if;
 if a.categorie='results' and not exists(select 1 from ei_internal.result_delivery_claims c where c.alert_id=a.id and c.channel=p_channel and c.recipient_id=p_recipient_id and c.event_key=ei_internal.result_event_key(to_jsonb(a)) and c.result_rank=ei_internal.result_rank(to_jsonb(a))) then return false; end if;
 if p_channel='web' then
  perform 1 from public.ei_push_deliveries where alert_id=p_alert_id and subscription_id=p_recipient_id and state='failed' and provider_status=429 and retry_after<=t and attempts=1 for update;
 else
  perform 1 from public.ei_native_push_deliveries where alert_id=p_alert_id and device_id=p_recipient_id and state='failed' and provider_status=429 and retry_after<=t and attempts=1 for update;
 end if;
 if not found then return false; end if;
 if exists(select 1 from public.ei_push_receipts r where r.alert_id=p_alert_id and ((p_channel='web' and r.subscription_id=p_recipient_id) or (p_channel='native' and r.native_device_id=p_recipient_id)) and (r.accepted_at is not null or r.received_at is not null or r.shown_at is not null or r.duplicate_at is not null)) then return false; end if;
 if p_channel='web' then
  update public.ei_push_deliveries set state='sending',attempts=2,updated_at=t,provider_status=null,retry_after=null where alert_id=p_alert_id and subscription_id=p_recipient_id and state='failed' and attempts=1;
 else
  update public.ei_native_push_deliveries set state='sending',attempts=2,updated_at=t,provider_status=null,retry_after=null where alert_id=p_alert_id and device_id=p_recipient_id and state='failed' and attempts=1;
 end if;
 get diagnostics n=row_count;
 return n=1;
end $$;
revoke all on function public.ei_claim_provider_retry(text,text,uuid) from public,anon,authenticated;
grant execute on function public.ei_claim_provider_retry(text,text,uuid) to service_role;
