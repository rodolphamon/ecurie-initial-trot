-- L'appel de pg_net peut échouer avant que l'Edge Function démarre.
-- Une seule reprise du déclenchement courant, sans réessayer les refus d'accès.
select cron.schedule('ei_github_sync_watchdog_retry','13,28,43,58 * * * *',$retry$
  with latest as materialized (
    select c.request_id,c.issued_at,c.finished_at
    from ei_github_watchdog.checks c
    where c.source='cron' and c.issued_at>now()-interval '6 minutes'
    order by c.issued_at desc limit 1
  )
  select ei_github_watchdog.tick('cron')
  from latest c left join net._http_response r on r.id=c.request_id
  where c.finished_at is null and c.issued_at<now()-interval '2 minutes 15 seconds'
    and (r.status_code between 500 and 599 or r.timed_out or r.id is null)
    and pg_try_advisory_xact_lock(110412,71227);
$retry$);
