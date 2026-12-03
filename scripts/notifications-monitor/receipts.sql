-- Fenêtre fixe de la correction anti-renvoi ; exclure les tests historiques.
with r as (
 select r.*,case when s.client_info->>'user_agent' ~* 'Android' then 'Android' when s.client_info->>'user_agent' ~* 'iPhone' then 'iPhone' when s.id is null then 'indetermine' else 'ordinateur_autre' end platform
 from public.ei_push_receipts r left join public.ei_push_subscriptions s on s.id=r.subscription_id
 where r.created_at>='2026-12-02T10:00:00Z' and r.alert_id not like 'admin-test:%'
), pairs as (
 select platform,alert_id,subscription_id,bool_or(received_at is not null) received,
 bool_or(shown_at is not null or original_shown_at is not null) shown,
 max(accepted_at) accepted_at,count(*) attempts
 from r where subscription_id is not null group by 1,2,3
)
select jsonb_build_object('observed_at',now(),
 'by_platform',(select jsonb_agg(x) from (select platform,count(*) attempts,count(*) filter(where accepted_at is not null) accepted,count(*) filter(where received_at is not null) received,count(*) filter(where shown_at is not null) shown,
 count(*) filter(where accepted_at<now()-interval '10 minutes' and received_at is null) missing_attempts,
 count(*) filter(where received_at>accepted_at+interval '60 seconds') late_worker,
 count(*) filter(where received_reported_at>received_at+interval '60 seconds') late_ack,
 count(*) filter(where duplicate_at is not null) duplicates from r group by platform)x),
 'by_worker',(select jsonb_agg(x) from (select worker_version,platform,count(*) n,count(*) filter(where shown_at is not null) shown,count(*) filter(where received_at>accepted_at+interval '60 seconds') late_worker,count(*) filter(where received_reported_at>received_at+interval '60 seconds') late_ack from r where received_at is not null group by 1,2)x),
 'by_category',(select jsonb_agg(x) from (select category,worker_version,count(*) attempts,count(*) filter(where received_at is not null) received,count(*) filter(where shown_at is not null) shown from r group by 1,2)x),
 'missing_pairs',(select jsonb_agg(x) from (select platform,count(*) pairs,count(distinct subscription_id) subscriptions from pairs where not received and accepted_at<now()-interval '10 minutes' group by platform)x),
 'missing_keys',(select coalesce(jsonb_agg(md5(alert_id||'|'||subscription_id::text)),'[]') from pairs where not received and accepted_at<now()-interval '10 minutes'),
 'missing_attempt_keys',(select coalesce(jsonb_agg(md5(id::text)),'[]') from r where accepted_at<now()-interval '10 minutes' and received_at is null),
 'late_keys',(select coalesce(jsonb_agg(md5(id::text)),'[]') from r where received_at>accepted_at+interval '60 seconds'),
 'ack_late_keys',(select coalesce(jsonb_agg(md5(id::text)),'[]') from r where received_reported_at>received_at+interval '60 seconds'),
 'shown_keys',(select coalesce(jsonb_agg(md5(id::text)),'[]') from r where shown_at is not null),
 'errors',(select jsonb_agg(x) from (select platform,display_error,count(*) n,count(*) filter(where shown_at is not null) also_shown from r where display_error is not null group by 1,2)x),
 'last_attempt',(select max(created_at) from r),
 'last_ack',(select max(greatest(received_reported_at,shown_reported_at)) from r)
) as snapshot;
