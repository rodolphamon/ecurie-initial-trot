alter table public.ei_tribune_notifications alter column subscription_id drop not null;
alter table public.ei_tribune_notifications add column native_device_id uuid references public.ei_native_push_devices(id) on delete cascade;
alter table public.ei_tribune_notifications add constraint ei_tribune_one_channel check (num_nonnulls(subscription_id,native_device_id)=1);
alter table public.ei_tribune_notifications add constraint ei_tribune_event_native_unique unique(event_id,native_device_id);
CREATE OR REPLACE FUNCTION public.ei_claim_tribune_notifications(batch_size integer DEFAULT 30)
 RETURNS SETOF ei_tribune_notifications
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 update public.ei_tribune_notifications n set state='sent',last_error=NULL,updated_at=now()
 where n.state in ('pending','awaiting','sending') and exists(
 select 1 from public.ei_push_receipts r where r.alert_id=n.event_id and ((n.native_device_id is null and r.subscription_id=n.subscription_id) or (n.native_device_id is not null and r.native_device_id=n.native_device_id)) and r.category='tribune'
 and (r.accepted_at is not null or r.received_at is not null or r.shown_at is not null));
 update public.ei_tribune_notifications n
 set state='awaiting',next_attempt='infinity',last_error='push-outcome-unknown',updated_at=now()
 where n.state='sending' and n.updated_at<now()-interval '5 minutes'
 and exists(select 1 from public.ei_push_receipts r where r.alert_id=n.event_id
 and ((n.native_device_id is null and r.subscription_id=n.subscription_id) or (n.native_device_id is not null and r.native_device_id=n.native_device_id)) and r.category='tribune');
 if ei_internal.tribune_not_before(now())>now() then return; end if;
 update public.ei_tribune_notifications n set state='cancelled',updated_at=now()
 where n.native_device_id is null and n.state in ('pending','awaiting') and not exists(
  select 1 from public.associes a
  join public.ei_push_subscriptions s on s.id=n.subscription_id and s.user_id=a.user_id
  where a.user_id=n.target_user_id and a.actif and a.user_id<>n.actor_id
  and a.type_compte in ('associe','exterieur','observateur')
  and ((n.post_id is not null and exists(select 1 from public.publications p where p.id=n.post_id))
   or (n.annonce_id is not null and s.public_news
    and public.ei_public_news_notification_allowed(n.annonce_id,n.annonce_comment_id,n.target_user_id)))
 );
 update public.ei_tribune_notifications n set state='cancelled',updated_at=now()
 where n.native_device_id is not null and n.state in ('pending','awaiting') and not exists(
 select 1 from public.ei_native_push_devices d where d.id=n.native_device_id and d.user_id=n.target_user_id
 and d.enabled and d.public_news and d.pilot_authorized_at is not null and d.last_error is null and d.expires_at>now()
 and n.annonce_id is not null and public.ei_public_news_notification_allowed(n.annonce_id,n.annonce_comment_id,n.target_user_id)
 );
 return query with due as (
  select n.id from public.ei_tribune_notifications n
  where n.not_before<=now() and n.next_attempt<=now()
  and (n.state in ('pending','awaiting') or (n.state='sending' and n.updated_at<now()-interval '5 minutes'))
  and not exists(select 1 from public.ei_push_receipts r where r.alert_id=n.event_id and ((n.native_device_id is null and r.subscription_id=n.subscription_id) or (n.native_device_id is not null and r.native_device_id=n.native_device_id)) and r.category='tribune'
   and (r.accepted_at is not null or r.received_at is not null or r.shown_at is not null))
  order by n.created_at,n.id for update skip locked limit greatest(1,least(batch_size,100))
 ) update public.ei_tribune_notifications n set state='sending',lease_token=gen_random_uuid(),attempts=n.attempts+1,updated_at=now()
 from due where n.id=due.id returning n.*;
end;
$function$
;
CREATE OR REPLACE FUNCTION ei_internal.queue_public_news_comment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 insert into public.ei_tribune_notifications(event_id,kind,annonce_id,annonce_comment_id,actor_id,target_user_id,subscription_id,reason,not_before)
 select 'public-news:commentaire:'||new.id,'commentaire',new.annonce_id,new.id,new.auteur_id,a.user_id,s.id,
 case when exists(select 1 from ei_internal.public_news_settings cfg where cfg.owner_user_id=a.user_id) then 'admin' else 'commentaire' end,
 ei_internal.tribune_not_before(now())
 from public.associes a join public.ei_push_subscriptions s on s.user_id=a.user_id
 where public.ei_public_news_notification_allowed(new.annonce_id,new.id,a.user_id) and s.public_news
 and s.last_error is distinct from 'push-endpoint-gone'
 and coalesce(s.client_info->>'permission','granted') not in('denied','default')
 on conflict(event_id,subscription_id) do nothing;
 insert into public.ei_tribune_notifications(event_id,kind,annonce_id,annonce_comment_id,actor_id,target_user_id,native_device_id,reason,not_before)
 select 'public-news:commentaire:'||new.id,'commentaire',new.annonce_id,new.id,new.auteur_id,a.user_id,d.id,
 case when exists(select 1 from ei_internal.public_news_settings cfg where cfg.owner_user_id=a.user_id) then 'admin' else 'commentaire' end,
 ei_internal.tribune_not_before(now())
 from public.associes a join public.ei_native_push_devices d on d.user_id=a.user_id
 where public.ei_public_news_notification_allowed(new.annonce_id,new.id,a.user_id) and d.enabled and d.public_news
 and d.pilot_authorized_at is not null and d.last_error is null and d.expires_at>now()
 on conflict(event_id,native_device_id) do nothing;
 return new;
end $function$
;
CREATE OR REPLACE FUNCTION ei_internal.tribune_not_before(t timestamp with time zone)
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select case when (t at time zone 'Europe/Paris')::time >= time '22:30' then
   (((t at time zone 'Europe/Paris')::date+1)+time '08:00') at time zone 'Europe/Paris'
 when (t at time zone 'Europe/Paris')::time < time '08:00' then
   (((t at time zone 'Europe/Paris')::date)+time '08:00') at time zone 'Europe/Paris'
 else t end;
$function$
;
