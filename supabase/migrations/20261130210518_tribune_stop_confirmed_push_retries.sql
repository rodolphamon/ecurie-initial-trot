-- Tribune: la confirmation du transport ou du terminal clôture la livraison.
CREATE OR REPLACE FUNCTION ei_internal.tribune_close_confirmed_delivery()
RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
 IF NEW.category='tribune' AND (NEW.accepted_at IS NOT NULL OR NEW.received_at IS NOT NULL OR NEW.shown_at IS NOT NULL) THEN
  UPDATE public.ei_tribune_notifications n SET state='sent',last_error=NULL,updated_at=now()
  WHERE n.event_id=NEW.alert_id AND n.subscription_id=NEW.subscription_id
    AND n.state IN ('pending','awaiting','sending');
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION ei_internal.tribune_close_confirmed_delivery() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER ei_tribune_close_confirmed_delivery
AFTER INSERT OR UPDATE OF accepted_at, received_at, shown_at ON public.ei_push_receipts
FOR EACH ROW WHEN (NEW.category='tribune')
EXECUTE FUNCTION ei_internal.tribune_close_confirmed_delivery();

CREATE OR REPLACE FUNCTION public.ei_claim_tribune_notifications(batch_size integer DEFAULT 30)
 RETURNS SETOF public.ei_tribune_notifications
 LANGUAGE plpgsql SET search_path TO ''
AS $function$
begin
 update public.ei_tribune_notifications n set state='sent',last_error=NULL,updated_at=now()
 where n.state in ('pending','awaiting','sending') and exists(
 select 1 from public.ei_push_receipts r where r.alert_id=n.event_id and r.subscription_id=n.subscription_id and r.category='tribune'
 and (r.accepted_at is not null or r.received_at is not null or r.shown_at is not null));
 if ei_internal.tribune_not_before(now())>now() then return; end if;
 update public.ei_tribune_notifications n set state='cancelled',updated_at=now()
 where n.state in ('pending','awaiting') and not exists(
  select 1 from public.publications p join public.associes a on a.user_id=n.target_user_id
  join public.ei_push_subscriptions s on s.id=n.subscription_id and s.user_id=a.user_id
  where p.id=n.post_id and a.actif and a.user_id<>n.actor_id and
   a.type_compte in ('associe','exterieur','observateur')
 );
 return query with due as (
  select n.id from public.ei_tribune_notifications n
  where n.not_before<=now() and n.next_attempt<=now()
  and (n.state in ('pending','awaiting') or (n.state='sending' and n.updated_at<now()-interval '5 minutes'))
  and not exists(select 1 from public.ei_push_receipts r where r.alert_id=n.event_id and r.subscription_id=n.subscription_id and r.category='tribune'
   and (r.accepted_at is not null or r.received_at is not null or r.shown_at is not null))
  order by n.created_at,n.id for update skip locked limit greatest(1,least(batch_size,100))
 ) update public.ei_tribune_notifications n set state='sending',lease_token=gen_random_uuid(),attempts=n.attempts+1,updated_at=now()
 from due where n.id=due.id returning n.*;
end;
$function$;
UPDATE public.ei_tribune_notifications n SET state='sent',last_error=NULL,updated_at=now()
WHERE n.state IN ('pending','awaiting','sending') AND EXISTS (
 SELECT 1 FROM public.ei_push_receipts r WHERE r.alert_id=n.event_id AND r.subscription_id=n.subscription_id AND r.category='tribune'
 AND (r.accepted_at IS NOT NULL OR r.received_at IS NOT NULL OR r.shown_at IS NOT NULL));
