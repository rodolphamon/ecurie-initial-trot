-- Tester le moteur dans Supabase SQL Editor. Les écritures sont annulées.
begin;
set local role ei_partants_worker;

do $$
declare
  race jsonb := jsonb_build_object(
    'date', (now() at time zone 'Europe/Paris')::date + 1,
    'heure', '16:00', 'hippodrome', 'Cagnes-sur-Mer', 'prix', 'Prix Exemple Audit',
    'course','R5C8', 'numero', 7, 'statut', 'partant', 'type', 'Attelé', 'ferrure','D4',
    'driver','B. MARIE', 'partants','[{"cheval":"CHEVAL AUDIT","numero":7}]'::jsonb);
  candidate jsonb := jsonb_build_object(
    'slug','audit-partants-pmu-rollback','event',race,'departure',now()+interval '1 day');
  editorial jsonb := '{"engagements":{},"performances":{}}';
  old jsonb;
  actual jsonb;
  merge record;
  state text;
begin
  assert not has_table_privilege(current_user,'public.ei_push_races','UPDATE');
  assert not has_table_privilege(current_user,'public.ei_contributions_engagements','DELETE');
  assert not has_schema_privilege('anon','ei_partants_internal','USAGE');

  assert ei_partants_internal.apply_candidate(candidate,editorial,now(),true)='created', 'Création en base';
  assert ei_partants_internal.apply_candidate(candidate,editorial,now(),true)='unchanged', 'Deuxième passage';
  select engagements into actual from public.ei_contributions_engagements
  where cheval_slug='audit-partants-pmu-rollback';
  assert jsonb_array_length(actual)=1, 'Une seule course enregistrée';

  old := jsonb_build_array(race - array['partants','ferrure','numero'] ||
    '{"statut":"engage","course":"C8","driver":"Bruno MARIE","surface":"Sable","allocation":26000}');
  update public.ei_contributions_engagements set engagements=old where cheval_slug='audit-partants-pmu-rollback';
  assert ei_partants_internal.apply_candidate(candidate,editorial,now(),true)='updated', 'Engagement mis à jour';
  select engagements->0 into actual from public.ei_contributions_engagements
  where cheval_slug='audit-partants-pmu-rollback';
  assert actual @> '{"statut":"partant","course":"R5C8","driver":"Bruno MARIE","surface":"Sable","allocation":26000,"ferrure":"D4"}',
    'Conserver les détails saisis, compléter la course';
  assert ei_partants_internal.apply_candidate(candidate,editorial,now(),true)='unchanged', 'Mise à jour idempotente';

  foreach state in array array['forfait','elimine','non-partant','resultat'] loop
    old := jsonb_build_array(race || jsonb_build_object(
      'statut',state,'rang','1','allocation',16000,'chrono','1’13’’5','replay','vidéo'));
    select * into merge from ei_partants_internal.merge_events(old,race,now());
    assert merge.outcome='protected' and merge.engagements=old, state || ' doit rester intact';
  end loop;
  foreach state in array array['forfait','elimine','non-partant'] loop
    old := jsonb_build_array(race || jsonb_build_object('statut',state));
    select * into merge from ei_partants_internal.merge_events(old,race,now());
    assert merge.outcome='protected' and merge.engagements=old, state || ' sans résultat doit rester intact';
  end loop;

  old := jsonb_build_array(race || '{"course":"C8","statut":"engage"}');
  select * into merge from ei_partants_internal.merge_events(old,race || '{"prix":"Prix Exemple Audit (GR A)"}',now());
  assert merge.outcome='updated' and jsonb_array_length(merge.engagements)=1, 'Prix dédoublé et même code';
  select * into merge from ei_partants_internal.merge_events(old,race || '{"prix":"Prix Exemple Audit (GR B)","course":"R5C9"}',now());
  assert merge.outcome='conflict' and merge.engagements=old, 'Un autre groupe ne doit pas créer de doublon';

  old := jsonb_build_array(race);
  select * into merge from ei_partants_internal.merge_events(old,race || '{"statut":"declare"}',now());
  assert merge.outcome='protected' and merge.engagements=old, 'Aucun retour de partant à déclaré';
  select * into merge from ei_partants_internal.merge_events(old,race || '{"partants":[]}',now());
  assert merge.outcome='incomplete' and merge.engagements=old, 'Conserver la dernière liste complète';
  select * into merge from ei_partants_internal.merge_events('[]',race || '{"statut":"non-partant"}',now());
  assert merge.outcome='protected', 'Aucun retrait déduit sans déclaration connue';
  select * into merge from ei_partants_internal.merge_events(old,race || '{"statut":"non-partant"}',now());
  assert merge.outcome='updated' and merge.engagements#>>'{0,statut}'='non-partant',
    'Retrait explicite dans une liste PMU';
end;
$$;
reset role;

-- Simuler un HTTP 503 dans la file réseau. Le robot planifie une reprise sans écrire de course.
select pg_advisory_xact_lock(110412,71226);
update ei_partants_internal.runs set status='failed' where status='running';
insert into ei_partants_internal.runs(id,first_day,days) values
  ('20000000-0000-4000-8000-000000000001',(now() at time zone 'Europe/Paris')::date,1);
insert into ei_partants_internal.requests(run_id,kind,path,request_id,attempts,sent_at)
values ('20000000-0000-4000-8000-000000000001','programme','audit',-12,1,now());
insert into net._http_response(id,status_code,content)
values (-12,503,'Temporary upstream outage');
set local role ei_partants_worker;
select ei_partants_internal.tick();
do $$
begin
  assert exists (select 1 from ei_partants_internal.requests
    where path='audit' and state='pending' and request_id is null and attempts=1 and next_attempt_at>now()),
    'Un échec temporaire doit revenir dans la file avec un délai';
end;
$$;
rollback;

select 'OK: insertion, promotion, idempotence, protections, reprise HTTP, permissions limitées et rollback' as verdict,
  not exists (select 1 from public.ei_contributions_engagements
    where cheval_slug='audit-partants-pmu-rollback') as no_fixture_persisted;
