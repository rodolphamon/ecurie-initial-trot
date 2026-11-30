-- Tribune unique : réponses, réactions et file Push indépendante.
begin;
alter table public.commentaires add column parent_id uuid;
alter table public.commentaires add constraint commentaires_id_publication_unique unique(id,publication_id);
alter table public.commentaires add constraint commentaires_parent_same_post
  foreign key(parent_id,publication_id) references public.commentaires(id,publication_id) on delete cascade;
create index commentaires_publication_created on public.commentaires(publication_id,created_at,id);
create index commentaires_parent on public.commentaires(parent_id,publication_id);
create index publications_created_id on public.publications(created_at desc,id);

create function ei_internal.tribune_post_access(p uuid, writing boolean default false)
returns boolean language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and exists(select 1 from public.publications x where x.id=p)
 and (public.est_membre_tribune() or (not writing and public.ei_est_observateur() and public.ei_lancement_autorise()));
$$;
revoke all on function ei_internal.tribune_post_access(uuid,boolean) from public,anon;
grant execute on function ei_internal.tribune_post_access(uuid,boolean) to authenticated;

-- Les photos partagées restent réservées aux membres ayant accès à la Tribune.
drop policy "tribune photos lecture membres" on storage.objects;
create policy "tribune photos lecture membres" on storage.objects for select to authenticated using(
 bucket_id='ei-tribune-photos' and (
  (public.est_membre_tribune() and split_part(name,'/',1)=(select auth.uid())::text)
  or exists(select 1 from public.publications p where p.photo_path=name)
 ));

alter table public.ei_private_news_reactions add column tribune_post_id uuid references public.publications(id) on delete cascade;
alter table public.ei_private_news_reactions add column tribune_comment_id uuid references public.commentaires(id) on delete cascade;
alter table public.ei_private_news_reactions drop constraint ei_private_news_reactions_check;
alter table public.ei_private_news_reactions add constraint ei_private_news_reactions_check check(num_nonnulls(trainer_post_id,horse_post_id,general_post_id,tribune_post_id,tribune_comment_id)=1);
alter table public.ei_private_news_reactions add constraint tribune_reaction_like_only check((tribune_post_id is null and tribune_comment_id is null) or type='heart');
grant select,insert,delete on public.ei_private_news_reactions to authenticated;
create unique index ei_tribune_like_post on public.ei_private_news_reactions(tribune_post_id,auteur_id) where tribune_post_id is not null;
create unique index ei_tribune_like_comment on public.ei_private_news_reactions(tribune_comment_id,auteur_id) where tribune_comment_id is not null;
create function ei_internal.tribune_reaction_access(p uuid,c uuid,writing boolean default false)
returns boolean language sql stable security definer set search_path='' as $$
 select (p is not null and ei_internal.tribune_post_access(p,writing)) or
 (c is not null and exists(select 1 from public.commentaires x where x.id=c and ei_internal.tribune_post_access(x.publication_id,writing)));
$$;
revoke all on function ei_internal.tribune_reaction_access(uuid,uuid,boolean) from public,anon;
grant execute on function ei_internal.tribune_reaction_access(uuid,uuid,boolean) to authenticated;
drop policy ei_news_reactions_read on public.ei_private_news_reactions;
drop policy ei_news_reactions_insert on public.ei_private_news_reactions;
drop policy ei_news_reactions_delete on public.ei_private_news_reactions;
create policy ei_news_reactions_read on public.ei_private_news_reactions for select to authenticated using(
 ei_internal.news_reaction_access(trainer_post_id,horse_post_id,general_post_id) or ei_internal.tribune_reaction_access(tribune_post_id,tribune_comment_id));
create policy ei_news_reactions_insert on public.ei_private_news_reactions for insert to authenticated with check(
 auteur_id=(select auth.uid()) and (ei_internal.news_reaction_access(trainer_post_id,horse_post_id,general_post_id) or ei_internal.tribune_reaction_access(tribune_post_id,tribune_comment_id,true)));
create policy ei_news_reactions_delete on public.ei_private_news_reactions for delete to authenticated using(
 (auteur_id=(select auth.uid()) or public.est_administrateur()) and
 (ei_internal.news_reaction_access(trainer_post_id,horse_post_id,general_post_id) or ei_internal.tribune_reaction_access(tribune_post_id,tribune_comment_id,true)));

-- Une ligne par événement et appareil, créée dans la transaction de publication.
create table public.ei_tribune_notifications(
 id uuid primary key default gen_random_uuid(), event_id text not null,
 kind text not null check(kind in ('publication','commentaire')),
 post_id uuid not null references public.publications(id) on delete cascade,
 comment_id uuid references public.commentaires(id) on delete cascade,
 actor_id uuid not null, target_user_id uuid not null references auth.users(id) on delete cascade,
 subscription_id uuid not null references public.ei_push_subscriptions(id) on delete cascade,
 reason text not null check(reason in ('admin','publication','commentaire')),
 created_at timestamptz not null default now(), not_before timestamptz not null,
 next_attempt timestamptz not null default now(), attempts integer not null default 0,
 state text not null default 'pending' check(state in ('pending','sending','awaiting','sent','gone','cancelled')),
 lease_token uuid, updated_at timestamptz not null default now(), last_error text,
 unique(event_id,subscription_id), check(actor_id<>target_user_id)
);
alter table public.ei_tribune_notifications enable row level security;
revoke all on public.ei_tribune_notifications from public,anon,authenticated;
grant all on public.ei_tribune_notifications to service_role;
create index ei_tribune_due on public.ei_tribune_notifications(next_attempt,not_before,created_at) where state in ('pending','awaiting','sending');
create index ei_tribune_queue_post on public.ei_tribune_notifications(post_id);
create index ei_tribune_queue_comment on public.ei_tribune_notifications(comment_id);
create index ei_tribune_queue_sub on public.ei_tribune_notifications(subscription_id);
create index ei_tribune_queue_target on public.ei_tribune_notifications(target_user_id);

create function ei_internal.tribune_not_before(t timestamptz)
returns timestamptz language sql immutable set search_path='' as $$
 select case when (t at time zone 'Europe/Paris')::time >= time '22:30' then
   (((t at time zone 'Europe/Paris')::date+1)+time '09:00') at time zone 'Europe/Paris'
 when (t at time zone 'Europe/Paris')::time < time '08:00' then
   (((t at time zone 'Europe/Paris')::date)+time '09:00') at time zone 'Europe/Paris'
 else t end;
$$;
revoke all on function ei_internal.tribune_not_before(timestamptz) from public,anon,authenticated;

create function ei_internal.queue_tribune_event()
returns trigger language plpgsql security definer set search_path='' as $$
declare p public.publications; parent_author uuid; event_key text; k text;
begin
 if tg_table_name='publications' then p:=new; k:='publication';
 else
  select * into p from public.publications where id=new.publication_id;
  if new.parent_id is not null then select auteur_id into parent_author from public.commentaires where id=new.parent_id and publication_id=p.id; end if;
  k:='commentaire';
 end if;
 event_key:='tribune:'||k||':'||new.id;
 insert into public.ei_tribune_notifications(event_id,kind,post_id,comment_id,actor_id,target_user_id,subscription_id,reason,not_before)
 select event_key,k,p.id,case when k='commentaire' then new.id else null end,new.auteur_id,a.user_id,s.id,
  case when a.user_id=parent_author then 'commentaire' when k='commentaire' and a.user_id=p.auteur_id then 'publication' else 'admin' end,
  ei_internal.tribune_not_before(now())
 from public.associes a join public.ei_push_subscriptions s on s.user_id=a.user_id
 where a.actif and a.user_id<>new.auteur_id
  and (a.administrateur or (k='commentaire' and a.user_id in(p.auteur_id,parent_author)))
  and a.type_compte in ('associe','exterieur','observateur')
 on conflict(event_id,subscription_id) do nothing;
 return new;
end;
$$;
revoke all on function ei_internal.queue_tribune_event() from public,anon,authenticated;
create trigger ei_tribune_publication after insert on public.publications for each row execute function ei_internal.queue_tribune_event();
create trigger ei_tribune_commentaire after insert on public.commentaires for each row execute function ei_internal.queue_tribune_event();

-- API interne : seul le moteur de service peut réserver des livraisons.
create function public.ei_claim_tribune_notifications(batch_size integer default 30)
returns setof public.ei_tribune_notifications language plpgsql security invoker set search_path='' as $$
begin
 -- Les accusés tardifs arrêtent les reprises, y compris après une panne du moteur.
 update public.ei_tribune_notifications n set state='sent',updated_at=now()
 where n.state in ('pending','awaiting','sending') and exists(
 select 1 from public.ei_push_receipts r where r.alert_id=n.event_id and r.subscription_id=n.subscription_id and r.shown_at is not null);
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
  order by n.created_at,n.id for update skip locked limit greatest(1,least(batch_size,100))
 ) update public.ei_tribune_notifications n set state='sending',lease_token=gen_random_uuid(),attempts=n.attempts+1,updated_at=now()
 from due where n.id=due.id returning n.*;
end;
$$;
revoke all on function public.ei_claim_tribune_notifications(integer) from public,anon,authenticated;
grant execute on function public.ei_claim_tribune_notifications(integer) to service_role;
grant execute on function ei_internal.tribune_not_before(timestamptz) to service_role;
grant usage on schema ei_internal to service_role;
grant select on public.publications,public.associes,public.ei_push_subscriptions to service_role;
commit;
