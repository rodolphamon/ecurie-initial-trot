-- Exécuter avec psql dans une base de test après installation des migrations.
begin;
do $$
declare
  race jsonb := jsonb_build_object(
    'date', current_date::text, 'hippodrome','Chantilly','prix','Prix de contrôle',
    'statut','partant','course','R1C9','numero',15,'corde',11,
    'verification_pmu_le', '2026-12-10T18:00:00+00:00',
    'source_pmu', 'https://offline.turfinfo.api.pmu.fr/rest/client/7/programme/10122026/R1/C9/participants',
    'partants', '[{"cheval":"CHEVAL DE CONTRÔLE","numero":15}]'::jsonb);
  engagement_ecurie jsonb := jsonb_build_object(
    'date','2027-01-10','hippodrome','Agen-La Garenne','prix','Prix de contrôle',
    'statut','engage','source_description','Engagement transmis par l’écurie',
    'saisi_ecurie_le','2026-12-11T21:00:00Z');
  verification timestamptz := '2026-12-11T21:10:00Z';
  valid timestamptz;
  change record;
begin
  if not ei_partants_internal.engagement_ecurie_ajoutable(
       engagement_ecurie,'2026-12-11T20:00:00Z',verification)
    or ei_partants_internal.engagement_ecurie_ajoutable(
       engagement_ecurie,'2026-12-11T21:05:00Z',verification)
    or ei_partants_internal.engagement_ecurie_ajoutable(
       engagement_ecurie - 'saisi_ecurie_le','2026-12-11T20:00:00Z',verification)
    or ei_partants_internal.engagement_ecurie_ajoutable(
       engagement_ecurie || '{"statut":"partant"}','2026-12-11T20:00:00Z',verification)
    or ei_partants_internal.engagement_ecurie_ajoutable(
       engagement_ecurie || '{"date":"2026-12-01"}','2026-12-11T20:00:00Z',verification) then
    raise exception 'engagement fourni sans source officielle mal protégé';
  end if;
  valid := ei_partants_internal.github_pmu_verification(race, 'Cheval de contrôle');
  if valid is distinct from '2026-12-10T18:00:00+00:00'::timestamptz then
    raise exception 'source PMU vérifiée refusée';
  end if;
  if ei_partants_internal.github_pmu_verification(race,'Autre cheval') is not null
    or ei_partants_internal.github_pmu_verification(race- 'partants','Cheval de contrôle') is not null
    or ei_partants_internal.github_pmu_verification(race || '{"verification_pmu_le":"2026-99-99T12:00:00Z"}',
       'Cheval de contrôle') is not null then
    raise exception 'source incomplète ou identité ambiguë acceptée';
  end if;
  select * into change from ei_partants_internal.merge_events('[]'::jsonb,race,valid);
  if change.outcome <> 'created' or jsonb_array_length(change.engagements) <> 1 then
    raise exception 'nouveau partant non enregistré';
  end if;
  select * into change from ei_partants_internal.merge_events(change.engagements,race,valid);
  if change.outcome <> 'unchanged' then
    raise exception 'seconde exécution non idempotente';
  end if;
  select * into change from ei_partants_internal.merge_events(
    jsonb_build_array(race || '{"statut":"partant-probable"}'),race,valid);
  if change.outcome <> 'updated' or change.engagements#>>'{0,statut}' <> 'partant' then
    raise exception 'partant probable non promu après confirmation';
  end if;
  select * into change from ei_partants_internal.merge_events(
    jsonb_build_array(race || '{"statut":"partant","rang":"1er"}'),race,valid);
  if change.outcome <> 'protected' then
    raise exception 'résultat définitif non protégé';
  end if;
end;
$$;
rollback;
