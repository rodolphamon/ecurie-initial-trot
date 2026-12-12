-- One tick every 15 minutes. Offset also checks the normal :53 synchronization at :55.
-- Each pg_net request has a single-use ticket. Only the cron owner may mint one.
select cron.schedule('ei_github_sync_watchdog','10,25,40,55 * * * *',
  $job$select ei_github_watchdog.tick('cron');$job$);
