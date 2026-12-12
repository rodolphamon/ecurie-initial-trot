
alter table public.ei_team_messages add column if not exists notification_managed boolean not null default false;
alter table public.ei_team_message_replies add column if not exists notification_managed boolean not null default false;
alter table public.ei_team_notification_outbox add column if not exists lease_token uuid;
alter table public.ei_team_notification_outbox add column if not exists lease_until timestamptz;
create or replace function public.ei_team_enqueue_night()
returns trigger language plpgsql set search_path='' as $$
declare local_time timestamp; target uuid; k text; due timestamptz;
begin
 local_time:=new.created_at at time zone 'Europe/Paris';
 if local_time::time>=time '08:00' and local_time::time<time '22:30' then
  if not new.notification_managed then return new; end if;
  due:=new.created_at;
 else
  due:=((local_time::date+case when local_time::time>=time '22:30' then 1 else 0 end)+time '08:00') at time zone 'Europe/Paris';
 end if;
 if TG_TABLE_NAME='ei_team_messages' then target:=new.recipient_user_id; k:='message';
 else select case when t.sender_user_id=new.author_user_id then t.recipient_user_id when t.recipient_user_id=new.author_user_id then t.sender_user_id end into target from public.ei_team_messages t where t.id=new.message_id; k:='reply'; end if;
 if target is not null then
  insert into public.ei_team_notification_outbox(event_id,kind,recipient_id,not_before) values(new.id,k,target,due) on conflict do nothing;
 end if;
 return new;
end $$;
create or replace function public.ei_team_claim_notification()
returns setof public.ei_team_notification_outbox language sql security invoker set search_path='' as $$
 with candidate as (
  select kind,event_id from public.ei_team_notification_outbox
  where state='pending' and not_before<=now()
  and (lease_until is null or lease_until<now())
  and (now() at time zone 'Europe/Paris')::time>=time '08:00'
  and (now() at time zone 'Europe/Paris')::time<time '22:30'
  order by not_before,created_at limit 1 for update skip locked
 )
 update public.ei_team_notification_outbox o set lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes'
 from candidate c where o.kind=c.kind and o.event_id=c.event_id returning o.*
$$;
revoke all on function public.ei_team_claim_notification() from public,anon,authenticated;
grant execute on function public.ei_team_claim_notification() to service_role;
