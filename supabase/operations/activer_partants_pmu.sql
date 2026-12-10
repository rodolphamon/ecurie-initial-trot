-- Exécuter après la migration ei_partants_pmu et les tests à blanc.
select cron.schedule(
  'ei_partants_pmu_traitement', '* * * * *',
  'set role ei_partants_worker; select ei_partants_internal.tick()'
);
select cron.schedule(
  'ei_partants_pmu_horaire', '29 * * * *',
  'set role ei_partants_worker; select ei_partants_internal.start()'
);

select jobid, jobname, schedule, active
from cron.job where jobname in ('ei_partants_pmu_traitement', 'ei_partants_pmu_horaire')
order by jobid;
select * from ei_partants_internal.health;
select id, started_at, finished_at, status, report
from ei_partants_internal.runs order by started_at desc limit 10;
