-- Réactions aux annonces publiques ; les réponses ne sont pas diffusées à tous.
begin;
create table ei_internal.public_news_settings (
 singleton boolean primary key default true check(singleton),
 owner_user_id uuid not null references auth.users(id)
);
revoke all on ei_internal.public_news_settings from public,anon,authenticated;
grant select on ei_internal.public_news_settings to service_role;
do $$ declare owner_id uuid; begin
 select user_id into strict owner_id from public.associes
 where nom_affiche='Rodolphe HAMON' and actif and administrateur;
 insert into ei_internal.public_news_settings(owner_user_id) values(owner_id);
end $$;

create table public.ei_public_news_comments (
 id uuid primary key default gen_random_uuid(),
 annonce_id bigint not null references public.actualites_generales_publiques(id) on delete cascade,
 auteur_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
 nom_affiche text not null,
 contenu text not null check(char_length(btrim(contenu)) between 1 and 2000),
 created_at timestamptz not null default clock_timestamp(),
 unique(id,annonce_id)
);
create index ei_public_comments_post_date on public.ei_public_news_comments(annonce_id,created_at,id);
create index ei_public_comments_author on public.ei_public_news_comments(auteur_id,annonce_id);
create table public.ei_public_news_likes (
 annonce_id bigint not null references public.actualites_generales_publiques(id) on delete cascade,
 auteur_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
 created_at timestamptz not null default now(),
 primary key(annonce_id,auteur_id)
);
create index ei_public_likes_author on public.ei_public_news_likes(auteur_id);
alter table public.ei_public_news_comments enable row level security;
alter table public.ei_public_news_likes enable row level security;
revoke all on public.ei_public_news_comments,public.ei_public_news_likes from public,anon,authenticated;
grant select(id,annonce_id,nom_affiche,contenu,created_at) on public.ei_public_news_comments to anon;
grant select(annonce_id) on public.ei_public_news_likes to anon;
grant select,delete on public.ei_public_news_comments,public.ei_public_news_likes to authenticated;
grant insert(annonce_id,contenu) on public.ei_public_news_comments to authenticated;
grant insert(annonce_id) on public.ei_public_news_likes to authenticated;
grant all on public.ei_public_news_comments,public.ei_public_news_likes to service_role;
create policy ei_public_comments_read on public.ei_public_news_comments for select to anon,authenticated using(true);
create policy ei_public_comments_write on public.ei_public_news_comments for insert to authenticated
 with check(auteur_id=(select auth.uid()) and public.est_membre_tribune());
create policy ei_public_comments_delete on public.ei_public_news_comments for delete to authenticated
 using((auteur_id=(select auth.uid()) and public.est_membre_tribune()) or public.est_administrateur());
create policy ei_public_likes_read on public.ei_public_news_likes for select to anon,authenticated using(true);
create policy ei_public_likes_write on public.ei_public_news_likes for insert to authenticated
 with check(auteur_id=(select auth.uid()) and public.est_membre_tribune());
create policy ei_public_likes_delete on public.ei_public_news_likes for delete to authenticated
 using(auteur_id=(select auth.uid()) and public.est_membre_tribune());

-- Nom public issu du compte, jamais d'adresse e-mail ni d'identité fournie par le navigateur.
create function ei_internal.prepare_public_news_comment()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 select case when nullif(btrim(a.nom_affiche),'') is null or position('@' in a.nom_affiche)>0
 then 'Membre de l’Écurie' else left(btrim(a.nom_affiche),120) end into new.nom_affiche
 from public.associes a where a.user_id=new.auteur_id and a.actif;
 if new.nom_affiche is null then raise insufficient_privilege using message='Compte actif requis'; end if;
 new.contenu:=btrim(new.contenu);
 return new;
end $$;
revoke all on function ei_internal.prepare_public_news_comment() from public,anon,authenticated;
create trigger ei_public_comment_prepare before insert on public.ei_public_news_comments
 for each row execute function ei_internal.prepare_public_news_comment();

-- La file existante conserve le silence nocturne, les accusés et l'anti-doublon.
alter table public.ei_tribune_notifications alter column post_id drop not null;
alter table public.ei_tribune_notifications add column annonce_id bigint
 references public.actualites_generales_publiques(id) on delete cascade;
alter table public.ei_tribune_notifications add column annonce_comment_id uuid;
alter table public.ei_tribune_notifications add constraint ei_public_notification_comment_fk
 foreign key(annonce_comment_id,annonce_id) references public.ei_public_news_comments(id,annonce_id) on delete cascade;
alter table public.ei_tribune_notifications add constraint ei_discussion_notification_source check (
 (post_id is not null and annonce_id is null and annonce_comment_id is null)
 or (post_id is null and comment_id is null and annonce_id is not null and annonce_comment_id is not null and kind='commentaire')
);
create index ei_public_notification_post on public.ei_tribune_notifications(annonce_id) where annonce_id is not null;
create index ei_public_notification_comment on public.ei_tribune_notifications(annonce_comment_id,annonce_id) where annonce_comment_id is not null;

-- Seul le service peut revalider les destinataires. Aucun élargissement aux autres administrateurs.
create function public.ei_public_news_notification_allowed(news_id bigint,news_comment_id uuid,target_id uuid)
returns boolean language sql volatile security invoker set search_path='' as $$
 select exists(
  select 1 from public.ei_public_news_comments c join public.associes a on a.user_id=target_id
  where c.id=news_comment_id and c.annonce_id=news_id and c.auteur_id<>target_id and a.actif
  and a.type_compte in('associe','exterieur','observateur')
  and (exists(select 1 from ei_internal.public_news_settings s where s.owner_user_id=target_id)
   or exists(select 1 from public.ei_public_news_comments previous
    where previous.annonce_id=news_id and previous.auteur_id=target_id
    and previous.id<>c.id and previous.created_at<=c.created_at))
 );
$$;
revoke all on function public.ei_public_news_notification_allowed(bigint,uuid,uuid) from public,anon,authenticated;
grant execute on function public.ei_public_news_notification_allowed(bigint,uuid,uuid) to service_role;

create function ei_internal.queue_public_news_comment()
returns trigger language plpgsql security definer set search_path='' as $$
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
 return new;
end $$;
revoke all on function ei_internal.queue_public_news_comment() from public,anon,authenticated;
create trigger ei_public_comment_notify after insert on public.ei_public_news_comments
 for each row execute function ei_internal.queue_public_news_comment();

CREATE OR REPLACE FUNCTION public.ei_claim_tribune_notifications(batch_size integer DEFAULT 30)
 RETURNS SETOF public.ei_tribune_notifications
 LANGUAGE plpgsql SECURITY INVOKER SET search_path TO '' AS $function$
begin
 update public.ei_tribune_notifications n set state='sent',last_error=NULL,updated_at=now()
 where n.state in ('pending','awaiting','sending') and exists(
 select 1 from public.ei_push_receipts r where r.alert_id=n.event_id and r.subscription_id=n.subscription_id and r.category='tribune'
 and (r.accepted_at is not null or r.received_at is not null or r.shown_at is not null));
 update public.ei_tribune_notifications n
 set state='awaiting',next_attempt='infinity',last_error='push-outcome-unknown',updated_at=now()
 where n.state='sending' and n.updated_at<now()-interval '5 minutes'
 and exists(select 1 from public.ei_push_receipts r where r.alert_id=n.event_id
 and r.subscription_id=n.subscription_id and r.category='tribune');
 if ei_internal.tribune_not_before(now())>now() then return; end if;
 update public.ei_tribune_notifications n set state='cancelled',updated_at=now()
 where n.state in ('pending','awaiting') and not exists(
  select 1 from public.associes a
  join public.ei_push_subscriptions s on s.id=n.subscription_id and s.user_id=a.user_id
  where a.user_id=n.target_user_id and a.actif and a.user_id<>n.actor_id
  and a.type_compte in ('associe','exterieur','observateur')
  and ((n.post_id is not null and exists(select 1 from public.publications p where p.id=n.post_id))
   or (n.annonce_id is not null and s.public_news
    and public.ei_public_news_notification_allowed(n.annonce_id,n.annonce_comment_id,n.target_user_id)))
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
commit;
