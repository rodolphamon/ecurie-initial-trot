-- Contrôle négatif sur une liste PMU complète de partants numérotés.
-- Réutilise les réponses du moteur existant, sans requête réseau supplémentaire.
CREATE OR REPLACE FUNCTION ei_partants_internal.final_numbered_field(race jsonb, participants jsonb, day date, checked_at timestamptz)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
DECLARE
  local_checked timestamp := checked_at AT TIME ZONE 'Europe/Paris';
  expected integer := ei_partants_internal.nr(race->>'nombreDeclaresPartants');
BEGIN
  IF checked_at IS NULL OR day IS NULL OR day < local_checked::date OR day > local_checked::date+2
     OR (day=local_checked::date+2 AND local_checked::time < time '14:00')
     OR race->>'statut' IS DISTINCT FROM 'PROGRAMMEE'
     OR race->>'categorieStatut' IS DISTINCT FROM 'A_PARTIR'
     OR jsonb_typeof(participants) IS DISTINCT FROM 'array'
     OR expected IS NULL OR expected < 2 THEN RETURN false; END IF;
  IF jsonb_array_length(participants) <> expected
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(participants) p
       WHERE ei_partants_internal.nr(p->>'numPmu') IS NULL
          OR ei_partants_internal.nr(p->>'numPmu') <= 0
          OR coalesce(ei_partants_internal.norm(p->>'nom'),'')=''
          OR coalesce(p->>'statut','') NOT IN ('PARTANT','NON_PARTANT'))
     OR (SELECT count(DISTINCT ei_partants_internal.nr(p->>'numPmu')) FROM jsonb_array_elements(participants) p) <> expected
     OR (SELECT count(DISTINCT ei_partants_internal.norm(p->>'nom')) FROM jsonb_array_elements(participants) p) <> expected
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(participants) p WHERE p->>'statut'='PARTANT')
     THEN RETURN false; END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION ei_partants_internal.absent_candidates(run_id uuid, people jsonb, race jsonb, participants jsonb, day date, source text, checked_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE
  reference jsonb;
  departure timestamptz;
  found jsonb;
BEGIN
  IF NOT ei_partants_internal.final_numbered_field(race,participants,day,checked_at)
     OR jsonb_typeof(people) IS DISTINCT FROM 'array'
     OR coalesce(race->>'heureDepart','') !~ '^[0-9]{13}$'
     OR coalesce(race->>'venue','')=''
     OR coalesce(race->>'libelle','')=''
     OR coalesce(race->>'r','') !~ '^[0-9]+$'
     OR coalesce(race->>'c','') !~ '^[0-9]+$'
     OR coalesce(race->>'numCourseDedoublee','0') <> '0'
     OR race->>'discipline' NOT IN ('ATTELE','MONTE','PLAT','HAIE','STEEPLECHASE','CROSS','CROSS_COUNTRY')
     THEN RETURN '[]'::jsonb; END IF;
  departure := to_timestamp((race->>'heureDepart')::numeric/1000);
  IF departure <= checked_at OR departure <= clock_timestamp()
     OR (departure AT TIME ZONE 'Europe/Paris')::date <> day THEN RETURN '[]'::jsonb; END IF;
  reference := jsonb_strip_nulls(jsonb_build_object(
    'date',day,'hippodrome',race->>'venue','prix',race->>'libelle',
    'type',race->>'discipline','course','R'||(race->>'r')||'C'||(race->>'c'),
    'id_course_pmu',case when ei_partants_internal.nr(race->>'numSocieteMere') is not null
      and nullif(race->>'venue_code','') is not null
      then day::text||'|'||(race->>'venue_code')||'|'||(race->>'numSocieteMere') end));
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'slug',c.cheval_slug,'name',h->>'name','departure',departure,
    'event',e||jsonb_build_object('statut','forfait','source_pmu',source,
      'motif_statut','Absent de la liste PMU complète des partants numérotés',
      'absence_pmu_confirmee_le',checked_at,'partants','[]'::jsonb)
  )), '[]'::jsonb) INTO found
  FROM public.ei_contributions_engagements c
  JOIN jsonb_array_elements(people) h ON h->>'slug'=c.cheval_slug
  CROSS JOIN LATERAL jsonb_array_elements(c.engagements) e
  WHERE e->>'date'=day::text
    AND ei_partants_internal.state(e) IN ('engage','declare','partant-probable')
    AND NOT ei_partants_internal.protected(e)
    AND ei_partants_internal.same_race(e,reference)
    AND ei_partants_internal.norm(e->>'prix')=ei_partants_internal.norm(reference->>'prix')
    AND nullif(ei_partants_internal.norm(e->>'prix'),'') IS NOT NULL
    AND (NOT (e ? 'partants') OR e->'partants'='[]'::jsonb)
    AND nullif(ei_partants_internal.norm(h->>'name'),'') IS NOT NULL
    AND (SELECT count(*) FROM jsonb_array_elements(people) other
         WHERE ei_partants_internal.norm(other->>'name')=ei_partants_internal.norm(h->>'name'))=1
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(participants) p
         WHERE ei_partants_internal.norm(p->>'nom')=ei_partants_internal.norm(h->>'name'))
    AND (SELECT count(*) FROM jsonb_array_elements(c.engagements) other
         WHERE other->>'date'=day::text
           AND ei_partants_internal.venue_key(other->>'hippodrome')=ei_partants_internal.venue_key(e->>'hippodrome'))=1
    AND (SELECT count(*) FROM ei_partants_internal.requests q
         WHERE q.run_id=absent_candidates.run_id AND q.kind='participants' AND q.day=day
           AND ei_partants_internal.venue_key(q.race->>'venue')=ei_partants_internal.venue_key(e->>'hippodrome')
           AND ei_partants_internal.norm(q.race->>'libelle')=ei_partants_internal.norm(e->>'prix'))=1;
  RETURN found;
END;
$$;
REVOKE EXECUTE ON FUNCTION ei_partants_internal.final_numbered_field(jsonb,jsonb,date,timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION ei_partants_internal.absent_candidates(uuid,jsonb,jsonb,jsonb,date,text,timestamptz) FROM PUBLIC, anon, authenticated;

-- Vérifications hors réseau : listes incomplètes, provisoires et avant publication.
DO $test$
DECLARE
  race jsonb := '{"statut":"PROGRAMMEE","categorieStatut":"A_PARTIR","nombreDeclaresPartants":2}'::jsonb;
  field jsonb := '[{"nom":"ALPHA","numPmu":1,"statut":"PARTANT"},{"nom":"BETA","numPmu":2,"statut":"NON_PARTANT"}]'::jsonb;
  day date := date '2027-01-03';
  t timestamptz := '2027-01-01 15:00:00+01';
  merged record;
BEGIN
  IF NOT ei_partants_internal.final_numbered_field(race,field,day,t) THEN RAISE EXCEPTION 'Liste complète refusée'; END IF;
  IF ei_partants_internal.final_numbered_field(race,field-1,day,t)
    OR ei_partants_internal.final_numbered_field(race,jsonb_set(field,'{1,statut}','"DECLARE"'),day,t)
    OR ei_partants_internal.final_numbered_field(race,jsonb_set(field,'{1,numPmu}','1'),day,t)
    OR ei_partants_internal.final_numbered_field(race,field,day,t-interval '2 hours')
    OR ei_partants_internal.final_numbered_field(race,field,day,t-interval '1 day')
    OR ei_partants_internal.final_numbered_field(race,'[]'::jsonb,day,t)
    THEN RAISE EXCEPTION 'Liste non définitive ou incomplète acceptée'; END IF;
  SELECT * INTO merged FROM ei_partants_internal.merge_events(
    '[{"date":"2027-01-03","hippodrome":"Vincennes","prix":"Prix Test","statut":"engage","type":"Attelé"}]'::jsonb,
    '{"date":"2027-01-03","hippodrome":"Vincennes","prix":"Prix Test","statut":"forfait","type":"Attelé","partants":[]}'::jsonb,t);
  IF merged.outcome <> 'updated' OR merged.engagements#>>'{0,statut}' <> 'forfait' THEN RAISE EXCEPTION 'Transition forfait non appliquée'; END IF;
END;
$test$;

-- Modifier uniquement le traitement de la réponse participants validée.
DO $patch$
DECLARE
  definition text;
  anchor text := 'if candidates_found is not null then next_state := ''ok''; end if;';
  replacement text := 'if candidates_found is not null then
            candidates_found := candidates_found || ei_partants_internal.absent_candidates(
              run.id,run.roster,req.race,payload->''participants'',req.day,source,req.sent_at);
            next_state := ''ok'';
          end if;';
BEGIN
  SELECT pg_get_functiondef('ei_partants_internal.tick()'::regprocedure) INTO definition;
  IF position('ei_partants_internal.absent_candidates(' in definition)>0 THEN RETURN; END IF;
  IF (length(definition)-length(replace(definition,anchor,'')))/length(anchor)<>1
    THEN RAISE EXCEPTION 'Point d''insertion tick() non unique'; END IF;
  EXECUTE replace(definition,anchor,replacement);
END;
$patch$;
