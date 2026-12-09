-- Ajout uniquement : aucune alerte, preuve, préférence ou donnée métier supprimée.
create or replace function ei_internal.result_venue(value text) returns text
language sql immutable set search_path = '' as $$
 with n as (select regexp_replace(translate(lower(coalesce(value,'')), 'àâäéèêëîïôöùûüç', 'aaaeeeeiioouuuc'), '[^a-z0-9]', '', 'g') as v)
 select case when v in ('bordeaux','bordeauxlebouscat','lebouscat') then 'bordeaux' else v end from n;
$$;
create or replace function ei_internal.result_event_key(a jsonb) returns text
language sql immutable set search_path = '' as $$
 select case when coalesce(a->>'cheval_slug','') <> '' and coalesce(a->'payload'->>'date','') ~ '^\d{4}-\d{2}-\d{2}$'
 and ei_internal.result_venue(a->'payload'->>'hippodrome') <> '' then
 (a->>'cheval_slug') || '|' || (a->'payload'->>'date') || '|' || ei_internal.result_venue(a->'payload'->>'hippodrome') end;
$$;
-- Une correction de classement officiel reste distincte d'un enrichissement
-- (gain, chrono, source, prix ou nouveau libellé d'hippodrome).
create or replace function ei_internal.result_rank(a jsonb) returns text
language sql immutable set search_path = '' as $$
 select case when coalesce(a->'payload'->>'rang','') ~ '^\d+$' then
 case when (a->'payload'->>'rang')::numeric > 9 then '0' else (a->'payload'->>'rang')::numeric::text end
 else upper(trim(coalesce(a->'payload'->>'rang',''))) end;
$$;
create table if not exists ei_internal.result_delivery_claims (
 event_key text not null,
 channel text not null check (channel in ('web','native')),
 recipient_id uuid not null,
 result_rank text not null,
 alert_id text not null,
 claimed_at timestamptz not null default now(),
 primary key (event_key, channel, recipient_id, result_rank)
);
alter table ei_internal.result_delivery_claims enable row level security;
revoke all on ei_internal.result_delivery_claims from public,anon,authenticated;
grant usage on schema ei_internal to service_role;
grant select,insert on ei_internal.result_delivery_claims to service_role;
create policy result_claims_service on ei_internal.result_delivery_claims for all to service_role using (true) with check (true);
-- Importer les preuves existantes, y compris les réponses incertaines : un ACK
-- absent ne justifie jamais un renvoi. Les canaux restent indépendants.
insert into ei_internal.result_delivery_claims(event_key,channel,recipient_id,result_rank,alert_id,claimed_at)
select ei_internal.result_event_key(to_jsonb(a)), 'web',d.subscription_id,ei_internal.result_rank(to_jsonb(a)),a.id,d.updated_at
from public.ei_push_alerts a join public.ei_push_deliveries d on d.alert_id=a.id
where a.categorie='results' and a.id not like 'admin-test:%' and ei_internal.result_event_key(to_jsonb(a)) is not null
on conflict do nothing;
insert into ei_internal.result_delivery_claims(event_key,channel,recipient_id,result_rank,alert_id,claimed_at)
select ei_internal.result_event_key(to_jsonb(a)), 'native',d.device_id,ei_internal.result_rank(to_jsonb(a)),a.id,d.updated_at
from public.ei_push_alerts a join public.ei_native_push_deliveries d on d.alert_id=a.id
where a.categorie='results' and a.id not like 'admin-test:%' and ei_internal.result_event_key(to_jsonb(a)) is not null
on conflict do nothing;
create or replace function public.ei_claim_result_delivery(p_alert_id text,p_channel text,p_recipient_id uuid) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare a public.ei_push_alerts; k text; rank text; departure timestamptz; deadline timestamptz;
begin
 if p_channel not in ('web','native') or p_recipient_id is null then return false; end if;
 select * into a from public.ei_push_alerts where id=p_alert_id;
 if not found or a.categorie<>'results' or a.id like 'admin-test:%' or coalesce((a.payload->>'official')::boolean,false) is not true then return false; end if;
 k:=ei_internal.result_event_key(to_jsonb(a)); rank:=ei_internal.result_rank(to_jsonb(a));
 if k is null or rank='' then return false; end if;
 -- Le délai est lié au départ, jamais à created_at ni à une nouvelle relance.
 select min(r.depart) into departure from public.ei_push_races r
 where r.cheval_slug=a.cheval_slug and r.date_course=(a.payload->>'date')::date
 and ei_internal.result_venue(r.hippodrome)=ei_internal.result_venue(a.payload->>'hippodrome');
 if departure is null and a.payload->>'race_departure' is not null then
  departure:=(a.payload->>'race_departure')::timestamptz;
  if (departure at time zone 'Europe/Paris')::date <> (a.payload->>'date')::date then return false; end if;
 end if;
 deadline:=case when departure is not null then departure+interval '12 hours'
 else (((a.payload->>'date')::date+1)::timestamp at time zone 'Europe/Paris') end;
 if now()>=least(a.expires_at,deadline) or (now() at time zone 'Europe/Paris')::time < time '08:00'
 or (now() at time zone 'Europe/Paris')::time >= time '22:30' then return false; end if;
 insert into ei_internal.result_delivery_claims(event_key,channel,recipient_id,result_rank,alert_id)
 values(k,p_channel,p_recipient_id,rank,a.id) on conflict do nothing;
 if not found then return false; end if;
 -- Réservation et trace d'envoi atomiques. Une relance manuelle ou deux cron
 -- simultanés ne peuvent créer une seconde réservation pour la même identité.
 if p_channel='web' then
  insert into public.ei_push_deliveries(alert_id,subscription_id,state,attempts,updated_at)
  values(a.id,p_recipient_id,'sending',1,now()) on conflict(alert_id,subscription_id)
  do update set state='sending',attempts=public.ei_push_deliveries.attempts+1,updated_at=now();
 else
  insert into public.ei_native_push_deliveries(alert_id,device_id,state,updated_at)
  values(a.id,p_recipient_id,'sending',now()) on conflict(alert_id,device_id)
  do update set state='sending',updated_at=now();
 end if;
 return true;
end;
$$;
revoke all on function ei_internal.result_venue(text),ei_internal.result_event_key(jsonb),ei_internal.result_rank(jsonb) from public,anon,authenticated;
grant execute on function ei_internal.result_venue(text),ei_internal.result_event_key(jsonb),ei_internal.result_rank(jsonb) to service_role;
revoke all on function public.ei_claim_result_delivery(text,text,uuid) from public,anon,authenticated;
grant execute on function public.ei_claim_result_delivery(text,text,uuid) to service_role;
notify pgrst, 'reload schema';
