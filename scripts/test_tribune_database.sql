-- Vérification réelle des règles, sans conserver de publication ni envoyer de Push.
begin;
do $$
declare author_id uuid; other_id uuid; exterior_id uuid; admin_id uuid; observer_id uuid; press_id uuid;
 p uuid; p2 uuid; c uuid; reply uuid; before_count integer; count_rows integer; sub uuid;
begin
 select user_id into admin_id from public.associes where actif and administrateur limit 1;
 select user_id into author_id from public.associes where actif and type_compte='associe' and not administrateur limit 1;
 select user_id into other_id from public.associes where actif and type_compte='associe' and not administrateur and user_id<>author_id limit 1;
 select user_id into exterior_id from public.associes where actif and type_compte='exterieur' limit 1;
 select user_id into observer_id from public.associes where actif and type_compte='observateur' limit 1;
 select user_id into press_id from public.associes where actif and type_compte='presse' limit 1;
 assert num_nonnulls(author_id,other_id,exterior_id,admin_id,observer_id,press_id)=6,'Comptes de test introuvables';
 -- Appareils fictifs visibles uniquement dans cette transaction, jamais du moteur.
 insert into public.ei_push_subscriptions(endpoint,p256dh,auth_secret,token_hash,user_id,audience)
 select 'https://fcm.googleapis.com/tribune-rollback-'||u,repeat('a',87),repeat('a',24),repeat('a',64),u,case when u=exterior_id then 'visitor' else 'associate' end
 from unnest(array[author_id,other_id,exterior_id,admin_id]) u;
 perform set_config('request.jwt.claim.sub',author_id::text,true);
 set local role authenticated;
 insert into public.publications(auteur_id,contenu) values(author_id,'TEST TRANSACTIONNEL TRIBUNE') returning id into p;
 reset role;
 assert (select count(*) from public.ei_tribune_notifications where post_id=p and target_user_id=author_id)=0,'Notification de sa propre publication';
 assert exists(select 1 from public.ei_tribune_notifications where post_id=p and target_user_id=admin_id),'Administrateur non notifié';
 assert not exists(select 1 from public.ei_tribune_notifications where post_id=p and target_user_id<>admin_id),'Nouvelle publication diffusée aux non-admins';

 perform set_config('request.jwt.claim.sub',other_id::text,true);
 set local role authenticated;
 insert into public.commentaires(publication_id,auteur_id,contenu) values(p,other_id,'Premier commentaire') returning id into c;
 reset role;
 assert exists(select 1 from public.ei_tribune_notifications where comment_id=c and target_user_id=author_id),'Auteur publication non notifié';
 assert exists(select 1 from public.ei_tribune_notifications where comment_id=c and target_user_id=admin_id),'Admin non notifié commentaire';
 assert not exists(select 1 from public.ei_tribune_notifications where comment_id=c and target_user_id=other_id),'Auto-notification commentaire';

 perform set_config('request.jwt.claim.sub',exterior_id::text,true);
 set local role authenticated;
 insert into public.commentaires(publication_id,auteur_id,contenu,parent_id) values(p,exterior_id,'Réponse au commentaire',c) returning id into reply;
 reset role;
 assert exists(select 1 from public.ei_tribune_notifications where comment_id=reply and target_user_id=other_id and reason='commentaire'),'Auteur commentaire non notifié';
 assert exists(select 1 from public.ei_tribune_notifications where comment_id=reply and target_user_id=author_id),'Auteur publication non notifié sur réponse';
 assert not exists(select 1 from public.ei_tribune_notifications group by event_id,subscription_id having count(*)>1),'Notification doublonnée';

 select count(*) into before_count from public.ei_tribune_notifications;
 set local role authenticated;
 insert into public.ei_private_news_reactions(tribune_post_id,type) values(p,'heart');
 insert into public.ei_private_news_reactions(tribune_comment_id,type) values(c,'heart');
 begin
  insert into public.ei_private_news_reactions(tribune_post_id,type) values(p,'heart');
  raise exception 'Un deuxième J’aime a été accepté';
 exception when unique_violation then null; end;
 delete from public.ei_private_news_reactions where tribune_post_id=p and auteur_id=exterior_id;
 reset role;
 assert (select count(*) from public.ei_private_news_reactions where tribune_post_id=p)=0,'J’aime non retirable';
 assert (select count(*) from public.ei_private_news_reactions where tribune_comment_id=c)=1,'J’aime commentaire absent';
 assert (select count(*) from public.ei_tribune_notifications)=before_count,'Un J’aime génère une notification';

 -- Impossible de répondre à un commentaire appartenant à une autre publication.
 set local role authenticated;
 insert into public.publications(auteur_id,contenu) values(exterior_id,'AUTRE TEST') returning id into p2;
 begin
  insert into public.commentaires(publication_id,auteur_id,contenu,parent_id) values(p2,exterior_id,'Parent étranger',c);
  raise exception 'Parent appartenant à une autre publication accepté';
 exception when foreign_key_violation then null; end;
 reset role;

 perform set_config('request.jwt.claim.sub',observer_id::text,true);
 set local role authenticated;
 assert exists(select 1 from public.publications where id=p),'Observateur ne peut plus consulter';
 begin
  insert into public.ei_private_news_reactions(tribune_post_id,type) values(p,'heart');
  raise exception 'Observateur autorisé à réagir';
 exception when insufficient_privilege then null; end;
 begin
  insert into public.commentaires(publication_id,auteur_id,contenu) values(p,observer_id,'Interdit');
  raise exception 'Observateur autorisé à commenter';
 exception when insufficient_privilege then null; end;
 reset role;

 perform set_config('request.jwt.claim.sub',press_id::text,true);
 set local role authenticated;
 assert not exists(select 1 from public.publications where id=p),'Presse a accès à la Tribune';
 assert not exists(select 1 from public.ei_private_news_reactions where tribune_comment_id=c),'Presse lit les réactions';
 reset role;
 set local role anon;
 begin
  assert not exists(select 1 from public.publications where id=p),'Visiteur anonyme a accès';
 exception when insufficient_privilege then null; end;
 reset role;

 -- Limites nocturnes, passage de minuit et changements été/hiver.
 assert ei_internal.tribune_not_before('2026-11-30 21:29:59+00')='2026-11-30 21:29:59+00'::timestamptz;
 assert ei_internal.tribune_not_before('2026-11-30 21:30:00+00')='2026-12-01 08:00:00+00'::timestamptz;
 assert ei_internal.tribune_not_before('2026-12-01 02:00:00+00')='2026-12-01 08:00:00+00'::timestamptz;
 assert ei_internal.tribune_not_before('2026-12-01 07:00:00+00')='2026-12-01 07:00:00+00'::timestamptz;
 assert ei_internal.tribune_not_before('2027-03-27 21:30:00+00')='2027-03-28 07:00:00+00'::timestamptz;
 assert ei_internal.tribune_not_before('2027-10-30 20:30:00+00')='2027-10-31 08:00:00+00'::timestamptz;

 -- Réservation atomique, attente jusqu'à 9h, reprise après panne, accusé final.
 select subscription_id into sub from public.ei_tribune_notifications where post_id=p and target_user_id=admin_id limit 1;
 update public.ei_tribune_notifications set not_before=now()+interval '1 hour' where post_id in(p,p2);
 set local role service_role;
 assert not exists(select 1 from public.ei_claim_tribune_notifications(100) where post_id in(p,p2)),'Envoi avant échéance';
 reset role;
 update public.ei_tribune_notifications set not_before=now()-interval '1 second' where post_id in(p,p2);
 set local role service_role;
 select count(*) into count_rows from public.ei_claim_tribune_notifications(100) where post_id in(p,p2);
 assert count_rows>0,'Aucun événement réservable';
 assert not exists(select 1 from public.ei_claim_tribune_notifications(100) where post_id in(p,p2)),'Deux réservations simultanées';
 reset role;
 update public.ei_tribune_notifications set updated_at=now()-interval '6 minutes' where post_id=p;
 set local role service_role;
 assert exists(select 1 from public.ei_claim_tribune_notifications(100) where post_id=p),'Pas de reprise après panne';
 reset role;
 insert into public.ei_push_receipts(subscription_id,alert_id,category,shown_at)
 select subscription_id,event_id,'tribune',now() from public.ei_tribune_notifications where post_id=p;
 set local role service_role;
 perform public.ei_claim_tribune_notifications(100);
 reset role;
 assert not exists(select 1 from public.ei_tribune_notifications where post_id=p and state<>'sent'),'Accusé non pris en compte';
 delete from public.publications where id=p;
 assert not exists(select 1 from public.ei_tribune_notifications where post_id=p),'Publication supprimée encore en attente';
end;
$$;
rollback;
select 'OK: notifications ciblées, dédoublonnage, réponses, J’aime, RLS, horaires Paris, réservation et reprise. Tous les tests annulés.' as result;
