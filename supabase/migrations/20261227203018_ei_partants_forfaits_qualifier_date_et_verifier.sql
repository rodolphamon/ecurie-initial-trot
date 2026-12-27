DO $fix$
DECLARE definition text;
BEGIN
  SELECT pg_get_functiondef('ei_partants_internal.absent_candidates(uuid,jsonb,jsonb,jsonb,date,text,timestamptz)'::regprocedure) INTO definition;
  IF position('q.day=day' in definition)>0 THEN
    EXECUTE replace(definition,'q.day=day','q.day=absent_candidates.day');
  END IF;
END;
$fix$;
DO $test$
DECLARE preview jsonb;
BEGIN
  preview := ei_partants_internal.absent_candidates('00000000-0000-0000-0000-000000000000'::uuid,'[{"slug":"moondance-okina","name":"MOONDANCE OKINA"}]'::jsonb,jsonb_build_object('statut','PROGRAMMEE','categorieStatut','A_PARTIR','nombreDeclaresPartants',2,'heureDepart',(extract(epoch from (now()+interval '1 day'))*1000)::bigint,'venue','Cabourg','libelle','Prix Test','r',1,'c',1,'discipline','ATTELE'), '[{"nom":"ALPHA","numPmu":1,"statut":"PARTANT"},{"nom":"BETA","numPmu":2,"statut":"NON_PARTANT"}]'::jsonb,(now() at time zone 'Europe/Paris')::date+1,'https://example.invalid',now());
  IF preview <> '[]'::jsonb THEN RAISE EXCEPTION 'Course fictive non protégée'; END IF;
END;
$test$;
