-- L'éligibilité est celle d'aujourd'hui, pas une preuve des choix historiques.
with s as (select s.*,a.actif,a.type_compte from public.ei_push_subscriptions s left join public.associes a on a.user_id=s.user_id),
 p as(select r.alert_id,r.subscription_id,bool_or(r.received_at is not null) received,max(r.accepted_at) accepted_at from public.ei_push_receipts r where r.created_at>='2026-12-02T10:00:00Z' and r.alert_id not like 'admin-test:%' and r.subscription_id is not null group by 1,2),
 missing as(select p.*,a.categorie,a.cheval_slug,s.last_error,s.client_info,s.actif,s.audience,s.type_compte,
 case when s.last_error='push-endpoint-gone' then 'expired'
 when s.client_info->>'permission' in ('denied','default') then 'permission'
 when s.user_id is not null and s.actif is distinct from true then 'inactive_account'
 when s.audience='associate' and (s.user_id is null or s.type_compte='exterieur') then 'audience'
 when a.categorie in ('private_news','withdrawn') and not exists(select 1 from public.participations_chevaux h where h.user_id=s.user_id and h.cheval_slug=a.cheval_slug) then 'ownership'
 when a.categorie in ('confirmed','daily','before15','results','withdrawn','public_news','private_news','general_news') and coalesce((to_jsonb(s)->>a.categorie)::boolean,false) is not true then 'preference'
 when s.scope='mine' and s.audience='associate' and a.cheval_slug is not null and a.categorie not in ('general_news','private_comment','preflight_warning') and not exists(select 1 from public.participations_chevaux h where h.user_id=s.user_id and h.cheval_slug=a.cheval_slug) then 'scope'
 else 'apparently_eligible_now' end eligibility_now
 from p join public.ei_push_alerts a on a.id=p.alert_id join s on s.id=p.subscription_id where not p.received and p.accepted_at<now()-interval '10 minutes')
select jsonb_build_object('observed_at',now(),
 'total',(select count(*) from s),'expired',(select count(*) from s where last_error='push-endpoint-gone'),
 'keys',(select coalesce(jsonb_agg(md5(id::text)),'[]') from s),
 'expired_keys',(select coalesce(jsonb_agg(md5(id::text)),'[]') from s where last_error='push-endpoint-gone'),
 'current_eligibility_missing',(select jsonb_agg(x) from (select eligibility_now,count(*) pairs from missing group by 1)x),
 'rls',(select jsonb_agg(jsonb_build_object('table',relname,'enabled',relrowsecurity)) from pg_class where relnamespace='public'::regnamespace and relname in ('ei_push_subscriptions','ei_push_receipts','ei_push_alerts','ei_push_deliveries','ei_push_races','ei_tribune_notifications')),
 'public_grants',(select coalesce(jsonb_agg(jsonb_build_object('table',table_name,'role',grantee,'privilege',privilege_type)),'[]') from information_schema.table_privileges where table_schema='public' and table_name in ('ei_push_receipts','ei_push_deliveries','ei_push_subscriptions') and grantee in ('anon','authenticated'))
) as snapshot;
