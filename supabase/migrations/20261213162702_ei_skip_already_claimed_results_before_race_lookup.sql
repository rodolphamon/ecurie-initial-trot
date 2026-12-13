CREATE OR REPLACE FUNCTION public.ei_claim_result_delivery(p_alert_id text, p_channel text, p_recipient_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare a public.ei_push_alerts; k text; rank text; departure timestamptz; deadline timestamptz;
begin
 if p_channel not in ('web','native') or p_recipient_id is null then return false; end if;
 select * into a from public.ei_push_alerts where id=p_alert_id;
 if not found or a.categorie<>'results' or a.id like 'admin-test:%' or coalesce((a.payload->>'official')::boolean,false) is not true then return false; end if;
 k:=ei_internal.result_event_key(to_jsonb(a)); rank:=ei_internal.result_rank(to_jsonb(a));
 if k is null or rank='' then return false; end if;
 -- Une réservation existante est définitive pour cette identité et ce classement.
 if exists (select 1 from ei_internal.result_delivery_claims c where c.event_key=k and c.channel=p_channel and c.recipient_id=p_recipient_id and c.result_rank=rank) then return false; end if;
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
$function$
;
