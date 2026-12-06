-- Transaction annulée : aucun commentaire, J’aime ou appareil de test conservé.
begin;
do $$
declare owner_id uuid; member_id uuid; exterior_id uuid; stranger_id uuid; observer_id uuid;
 news bigint; other_news bigint; c1 uuid; c2 uuid; c3 uuid; n integer; claimed integer;
begin
 select owner_user_id into strict owner_id from ei_internal.public_news_settings;
 select user_id into strict member_id from public.associes where actif and type_compte='associe' and not administrateur order by user_id limit 1;
 select user_id into strict exterior_id from public.associes where actif and type_compte='exterieur' order by user_id limit 1;
 select user_id into strict stranger_id from public.associes where actif and type_compte in('associe','exterieur') and user_id not in(owner_id,member_id,exterior_id) order by administrateur desc,user_id limit 1;
 select user_id into strict observer_id from public.associes where actif and type_compte='observateur' limit 1;
 insert into public.ei_push_subscriptions(endpoint,p256dh,auth_secret,token_hash,user_id,audience,public_news)
 select 'https://fcm.googleapis.com/public-news-rollback-'||u,repeat('a',87),repeat('a',24),repeat('a',64),u,'associate',true
 from unnest(array[owner_id,member_id,exterior_id,stranger_id]) u;
 insert into public.actualites_generales_publiques(titre,contenu,notifier_tous) values('TEST ANNULÉ','TEST ANNULÉ',false) returning id into news;
 insert into public.actualites_generales_publiques(titre,contenu,notifier_tous) values('AUTRE TEST ANNULÉ','TEST ANNULÉ',false) returning id into other_news;

 perform set_config('request.jwt.claim.sub',member_id::text,true);
 set local role authenticated;
 insert into public.ei_public_news_comments(annonce_id,contenu) values(news,'  Premier commentaire  ') returning id into c1;
 reset role;
 assert (select contenu from public.ei_public_news_comments where id=c1)='Premier commentaire','Texte non normalisé';
 assert exists(select 1 from public.ei_tribune_notifications where annonce_comment_id=c1 and target_user_id=owner_id),'Rodolphe doit être notifié du premier commentaire';
 assert not exists(select 1 from public.ei_tribune_notifications where annonce_comment_id=c1 and target_user_id<>owner_id),'Premier commentaire diffusé à un autre compte';

 perform set_config('request.jwt.claim.sub',exterior_id::text,true);
 set local role authenticated;
 insert into public.ei_public_news_comments(annonce_id,contenu) values(other_news,'Autre discussion');
 insert into public.ei_public_news_comments(annonce_id,contenu) values(news,'Deuxième commentaire') returning id into c2;
 reset role;
 assert exists(select 1 from public.ei_tribune_notifications where annonce_comment_id=c2 and target_user_id=owner_id),'Rodolphe absent des réponses';
 assert exists(select 1 from public.ei_tribune_notifications where annonce_comment_id=c2 and target_user_id=member_id),'Premier participant absent des réponses';
 assert not exists(select 1 from public.ei_tribune_notifications where annonce_comment_id=c2 and target_user_id not in(owner_id,member_id)),'Notification à un non-participant ou à soi-même';
 assert not public.ei_public_news_notification_allowed(news,c1,exterior_id),'Un futur participant reçoit un ancien commentaire';

 perform set_config('request.jwt.claim.sub',owner_id::text,true);
 set local role authenticated;
 insert into public.ei_public_news_comments(annonce_id,contenu) values(news,'Réponse de l’Écurie') returning id into c3;
 reset role;
 assert exists(select 1 from public.ei_tribune_notifications where annonce_comment_id=c3 and target_user_id=member_id);
 assert exists(select 1 from public.ei_tribune_notifications where annonce_comment_id=c3 and target_user_id=exterior_id);
 assert not exists(select 1 from public.ei_tribune_notifications where annonce_comment_id=c3 and target_user_id not in(member_id,exterior_id));
 assert not exists(select 1 from public.ei_tribune_notifications where annonce_id=news group by event_id,subscription_id having count(*)>1),'Doublon événement/appareil';

 select count(*) into n from public.ei_tribune_notifications;
 perform set_config('request.jwt.claim.sub',stranger_id::text,true);
 set local role authenticated;
 insert into public.ei_public_news_likes(annonce_id) values(news);
 begin
  insert into public.ei_public_news_likes(annonce_id) values(news);
  raise exception 'Deux J’aime acceptés pour un compte';
 exception when unique_violation then null;end;
 begin
  insert into public.ei_public_news_comments(annonce_id,contenu,auteur_id) values(news,'Identité usurpée',member_id);
  raise exception 'Usurpation auteur acceptée';
 exception when insufficient_privilege then null;end;
 begin
  insert into public.ei_public_news_comments(annonce_id,contenu) values(news,'   ');
  raise exception 'Commentaire vide accepté';
 exception when check_violation then null;end;
 delete from public.ei_public_news_comments where id=c1;
 reset role;
 assert exists(select 1 from public.ei_public_news_comments where id=c1),'Suppression du commentaire d’un tiers';
 assert (select count(*) from public.ei_tribune_notifications)=n,'Un J’aime a envoyé une notification';
 assert not public.ei_public_news_notification_allowed(news,c3,stranger_id),'Un simple J’aime abonne aux réponses';

 perform set_config('request.jwt.claim.sub',member_id::text,true);
 set local role authenticated;
 delete from public.ei_public_news_likes where annonce_id=news;
 reset role;
 assert exists(select 1 from public.ei_public_news_likes where annonce_id=news and auteur_id=stranger_id),'Suppression du J’aime d’un tiers';
 perform set_config('request.jwt.claim.sub',stranger_id::text,true);
 set local role authenticated;
 delete from public.ei_public_news_likes where annonce_id=news;
 reset role;
 assert not exists(select 1 from public.ei_public_news_likes where annonce_id=news),'Impossible de retirer son J’aime';

 perform set_config('request.jwt.claim.sub',observer_id::text,true);
 set local role authenticated;
 begin
  insert into public.ei_public_news_comments(annonce_id,contenu) values(news,'Interdit');
  raise exception 'Compte lecture seule peut commenter';
 exception when insufficient_privilege then null;end;
 reset role;
 set local role anon;
 assert exists(select id,nom_affiche,contenu from public.ei_public_news_comments where annonce_id=news),'Lecture publique indisponible';
 perform annonce_id from public.ei_public_news_likes where annonce_id=news;
 begin
  perform auteur_id from public.ei_public_news_comments where annonce_id=news;
  raise exception 'Identifiant privé exposé aux visiteurs';
 exception when insufficient_privilege then null;end;
 begin
  insert into public.ei_public_news_likes(annonce_id) values(news);
  raise exception 'Visiteur anonyme peut aimer';
 exception when insufficient_privilege then null;end;
 reset role;

 -- Les préférences sont vérifiées de nouveau au moment de l’envoi.
 update public.ei_push_subscriptions set public_news=false where user_id=member_id;
 update public.ei_tribune_notifications set not_before=now()-interval '1 second' where annonce_id=news;
 set local role service_role;
 perform * from public.ei_claim_tribune_notifications(100);
 reset role;
 if ei_internal.tribune_not_before(now())<=now() then
  assert not exists(select 1 from public.ei_tribune_notifications where annonce_id=news and target_user_id=member_id and state<>'cancelled'),'Préférence désactivée ignorée';
 end if;
 -- Auteur autorisé à retirer son commentaire ; les alertes associées disparaissent.
 perform set_config('request.jwt.claim.sub',member_id::text,true);
 set local role authenticated;
 delete from public.ei_public_news_comments where id=c1;
 reset role;
 assert not exists(select 1 from public.ei_public_news_comments where id=c1);
 assert not exists(select 1 from public.ei_tribune_notifications where annonce_comment_id=c1);
 delete from public.actualites_generales_publiques where id in(news,other_news);
 assert not exists(select 1 from public.ei_public_news_comments where annonce_id in(news,other_news));
 assert not exists(select 1 from public.ei_tribune_notifications where annonce_id in(news,other_news));
end $$;
rollback;
