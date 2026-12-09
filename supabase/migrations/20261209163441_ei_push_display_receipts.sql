alter table public.ei_native_push_deliveries add column attempts integer not null default 1;
alter table public.ei_push_receipts add column native_device_id uuid
  references public.ei_native_push_devices(id) on delete set null;
create index ei_push_receipts_native_attempt_idx
  on public.ei_push_receipts (native_device_id, alert_id, created_at desc) where native_device_id is not null;
create index ei_push_receipts_display_failure_idx
  on public.ei_push_receipts (created_at desc) where display_error = 'display-failed' and shown_at is null and duplicate_at is null;

-- Un état final peut arriver avant l'ACK de réception, ou après une coupure réseau.
-- Une seule transaction conserve les heures et empêche un timeout tardif d'annuler un succès.
create function public.ei_record_push_receipt(
  p_id uuid, p_status text, p_at timestamptz, p_received_at timestamptz,
  p_error text, p_worker_version text, p_original_shown_at timestamptz
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  receipt public.ei_push_receipts;
  current_at timestamptz := now();
  measured_at timestamptz;
  actual_received_at timestamptz;
begin
  if coalesce(p_status, '') not in ('received', 'shown', 'error', 'duplicate') then return false; end if;
  select * into receipt from public.ei_push_receipts r
    where r.id = p_id and r.created_at >= current_at - interval '7 days' for update;
  if not found then return false; end if;

  measured_at := case when p_at between receipt.created_at - interval '2 minutes' and current_at + interval '2 minutes'
    then greatest(receipt.created_at, least(p_at, current_at)) else current_at end;
  actual_received_at := case when p_status <> 'received'
    and p_received_at between receipt.created_at - interval '2 minutes' and measured_at
    then greatest(receipt.created_at, p_received_at) else measured_at end;

  update public.ei_push_receipts as r set
    received_at = least(r.received_at, actual_received_at),
    received_reported_at = coalesce(r.received_reported_at, current_at),
    shown_at = case when p_status = 'shown' then least(r.shown_at, measured_at) else r.shown_at end,
    shown_reported_at = case when p_status = 'shown' then coalesce(r.shown_reported_at, current_at) else r.shown_reported_at end,
    duplicate_at = case when p_status = 'duplicate' then least(r.duplicate_at, measured_at) else r.duplicate_at end,
    original_shown_at = case when p_status = 'duplicate' and p_original_shown_at between current_at - interval '7 days' and current_at
      then least(r.original_shown_at, p_original_shown_at) else r.original_shown_at end,
    worker_version = coalesce(r.worker_version, case when p_worker_version <> 'unknown'
      and p_worker_version ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$' then p_worker_version end),
    display_error = case
      when p_status in ('shown', 'duplicate') then null
      when p_status = 'error' and r.shown_at is null and r.duplicate_at is null
        and (r.display_error is null or (r.display_error = 'display-timeout' and p_error = 'display-failed'))
        then left(coalesce(nullif(p_error, ''), 'Erreur affichage'), 90)
      else r.display_error end
  where r.id = p_id;
  return true;
end;
$$;

-- Une relance possible après deux minutes, sur le seul appareil ayant signalé
-- un échec certain. Une preuve d'affichage ou de doublon clôt la livraison.
create function public.ei_claim_push_display_retry(p_alert_id text, p_channel text, p_recipient_id uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  alert public.ei_push_alerts;
  receipt public.ei_push_receipts;
  attempt_count integer;
  delivery_state text;
  last_attempt_at timestamptz;
  local_time time := (now() at time zone 'Europe/Paris')::time;
begin
  if coalesce(p_channel, '') not in ('web', 'native') or p_recipient_id is null
    or p_alert_id like 'admin-test:%' or local_time < time '08:00' or local_time >= time '22:30' then return false; end if;
  select * into alert from public.ei_push_alerts a where a.id = p_alert_id;
  if not found or alert.categorie not in ('confirmed', 'daily', 'before15', 'results', 'withdrawn')
    or alert.created_at < now() - interval '30 minutes' or alert.expires_at <= now() + interval '30 seconds' then return false; end if;

  if p_channel = 'web' then
    select d.attempts, d.state, d.updated_at into attempt_count, delivery_state, last_attempt_at
      from public.ei_push_deliveries d where d.alert_id = p_alert_id and d.subscription_id = p_recipient_id for update;
  else
    select d.attempts, d.state, d.updated_at into attempt_count, delivery_state, last_attempt_at
      from public.ei_native_push_deliveries d where d.alert_id = p_alert_id and d.device_id = p_recipient_id for update;
  end if;
  if not found or attempt_count <> 1 or delivery_state not in ('sent', 'sending', 'uncertain', 'failed')
    or last_attempt_at > now() - interval '2 minutes' then return false; end if;

  if alert.categorie = 'results' and not exists (
    select 1 from ei_internal.result_delivery_claims c where c.alert_id = p_alert_id and c.channel = p_channel
      and c.recipient_id = p_recipient_id and c.event_key = ei_internal.result_event_key(to_jsonb(alert))
      and c.result_rank = ei_internal.result_rank(to_jsonb(alert))
  ) then return false; end if;

  select r.* into receipt from public.ei_push_receipts r where r.alert_id = p_alert_id and (
    (p_channel = 'web' and r.subscription_id = p_recipient_id) or
    (p_channel = 'native' and r.native_device_id = p_recipient_id)
  ) order by r.created_at desc limit 1 for update;
  if not found or receipt.received_at is null or receipt.display_error is distinct from 'display-failed'
    or receipt.shown_at is not null or receipt.duplicate_at is not null or receipt.retry_safe is not true
    or receipt.worker_version is distinct from (case p_channel when 'web' then '20261209-push-v26' else 'native-1.0.9' end)
    then return false; end if;

  if p_channel = 'web' then
    update public.ei_push_deliveries set state = 'sending', attempts = 2, updated_at = now()
      where alert_id = p_alert_id and subscription_id = p_recipient_id;
  else
    update public.ei_native_push_deliveries set state = 'sending', attempts = 2, updated_at = now()
      where alert_id = p_alert_id and device_id = p_recipient_id;
  end if;
  return true;
end;
$$;

revoke all on function public.ei_record_push_receipt(uuid,text,timestamptz,timestamptz,text,text,timestamptz)
  from public, anon, authenticated;
grant execute on function public.ei_record_push_receipt(uuid,text,timestamptz,timestamptz,text,text,timestamptz)
  to service_role;
revoke all on function public.ei_claim_push_display_retry(text,text,uuid) from public, anon, authenticated;
grant execute on function public.ei_claim_push_display_retry(text,text,uuid) to service_role;
notify pgrst, 'reload schema';
