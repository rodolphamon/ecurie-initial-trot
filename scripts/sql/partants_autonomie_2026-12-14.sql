-- Sauvegarde des trois migrations effectivement déployées dans Supabase le 14/12/2026.
-- À utiliser comme référence de restauration ; ne pas rejouer sans contrôler les migrations déjà appliquées.

-- 20261214152643 : ei_partants_match_official_parenthetical_alias
CREATE OR REPLACE FUNCTION ei_partants_internal.same_race(a jsonb, b jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  with refs as (
    select ei_partants_internal.course_number(a) as c1,
           ei_partants_internal.course_number(b) as c2,
           ei_partants_internal.norm(a->>'prix') as p1,
           ei_partants_internal.norm(b->>'prix') as p2,
           ei_partants_internal.course_discipline(coalesce(a->>'type',a->>'discipline')) as d1,
           ei_partants_internal.course_discipline(coalesce(b->>'type',b->>'discipline')) as d2
  ), ids as (
    select coalesce(bool_or(a->>field = b->>field),false) as match,
           coalesce(bool_or(a->>field <> b->>field),false) as conflict
      from unnest(array['id_course_pmu','id_course_letrot','id_course_france_galop']) as field
      where nullif(a->>field,'') is not null and nullif(b->>field,'') is not null
  ), title as (
    select refs.*, regexp_replace(p1,' (gr|groupe) [a-z]$','') as base1,
      regexp_replace(p2,' (gr|groupe) [a-z]$','') as base2,
      coalesce(substring(p1 from ' (?:gr|groupe) ([a-z])$'),'') as g1,
      coalesce(substring(p2 from ' (?:gr|groupe) ([a-z])$'),'') as g2
    from refs
  )
  select coalesce(nullif(a->>'date','') = b->>'date'
    and nullif(ei_partants_internal.venue_key(a->>'hippodrome'),'') = ei_partants_internal.venue_key(b->>'hippodrome')
    and (c1 is null or c2 is null or c1=c2)
    and (d1='' or d2='' or d1=d2
      or ('trot' in(d1,d2) and ('attele' in (d1,d2) or 'monte' in(d1,d2)))
      or ('galop' in(d1,d2) and ('plat' in (d1,d2) or 'obstacle' in(d1,d2))))
    and not conflict
    and case when p1<>'' and p2<>'' then
      (base1=base2 and (g1=g2 or ((g1='' or g2='') and (c1 is not null and c2 is not null or match))))
      or (g1='' and g2='' and (
        ei_partants_internal.norm((regexp_match(b->>'prix', '[(]([^()]+)[)][[:space:]]*$'))[1]) = p1
        or ei_partants_internal.norm((regexp_match(a->>'prix', '[(]([^()]+)[)][[:space:]]*$'))[1]) = p2
      )) or match
      else c1 is not null and c2 is not null or match end,false)
  from title cross join ids;
$function$;

-- 20261214152953 : ei_partants_early_apply_and_jplus2_recheck
CREATE OR REPLACE FUNCTION ei_partants_internal.start(first_day date DEFAULT NULL::date, days integer DEFAULT 4)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
 SET lock_timeout TO '45s'
AS $function$
declare
  created uuid;
  slot timestamptz := case when first_day is null then date_trunc('minute',clock_timestamp()) end;
  paris_time timestamp := clock_timestamp() at time zone 'Europe/Paris';
  day date := coalesce(first_day,paris_time::date);
begin
  -- Les créneaux supplémentaires ne balayent que J+2, après publication galop.
  if first_day is null and extract(minute from paris_time)::integer <> 29 then
    if paris_time::time < time '14:00' or paris_time::time >= time '22:30' then return null; end if;
    day := paris_time::date + 2;
    days := 1;
  end if;
  -- Le tick conserve parfois ce verrou au démarrage horaire. Attendre sa fin
  -- au lieu de perdre silencieusement le créneau. Un blocage durable échoue
  -- explicitement après 45 secondes dans les journaux cron.
  perform pg_advisory_xact_lock(110412,71226);
  if exists (
    select 1 from ei_partants_internal.runs where status='running'
  ) then return null; end if;
  if slot is not null then
    delete from ei_partants_internal.runs where started_at < now() - interval '45 days';
  end if;
  insert into ei_partants_internal.runs(first_day,days,hourly_slot) values (day,days,slot)
  on conflict (hourly_slot) do nothing returning id into created;
  if created is null then return null; end if;

  insert into ei_partants_internal.requests(run_id,kind,path,day)
  select created,'programme',to_char(day+offset_day,'DDMMYYYY'),day+offset_day
  from generate_series(0,days-1) offset_day
  where day + offset_day <> paris_time::date + 2 or paris_time::time >= time '14:00'
  union all values (created,'catalogue','chevaux.json',null::date), (created,'editorial','editorial.json',null::date);
  return created;
end;
$function$;

CREATE OR REPLACE FUNCTION ei_partants_internal.merge_events(events jsonb, candidate jsonb, verified_at timestamp with time zone)
 RETURNS TABLE(outcome text, engagements jsonb)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  race jsonb := jsonb_strip_nulls(candidate);
  old jsonb;
  idx integer;
  matches integer;
  old_state text;
  new_state text := ei_partants_internal.state(candidate);
begin
  engagements := events;
  select count(*), min(ord)::integer - 1 into matches, idx
  from jsonb_array_elements(events) with ordinality e(row,ord)
  where ei_partants_internal.same_race(e.row, race);

  if matches > 1 then
    outcome := 'conflict';
  elsif matches = 0 then
    if exists (select 1 from jsonb_array_elements(events) e
      where e->>'date' = race->>'date'
        and ei_partants_internal.venue_key(e->>'hippodrome') = ei_partants_internal.venue_key(race->>'hippodrome')) then
      outcome := 'conflict';
    elsif new_state not in ('declare','partant') then
      outcome := 'protected';
    elsif jsonb_array_length(events) >= 80 then
      outcome := 'full';
    else
      outcome := 'created';
      engagements := events || jsonb_build_array(race || jsonb_build_object('verification_pmu_le', verified_at));
    end if;
  else
    old := events->idx;
    old_state := ei_partants_internal.state(old);
    if (case when pg_input_is_valid(old->>'verification_pmu_le','timestamp with time zone') then (old->>'verification_pmu_le')::timestamptz > verified_at else false end)
      or ei_partants_internal.protected(old)
      or (old_state = 'partant' and new_state = 'declare')
      or (new_state = 'non-partant' and old_state not in ('declare','partant')) then
      outcome := 'protected';
    elsif jsonb_typeof(old->'partants')='array'
      and exists (select 1 from jsonb_array_elements(old->'partants') p
        where not exists (select 1 from jsonb_array_elements(race->'partants') n
          where n->>'numero'=p->>'numero'
            and ei_partants_internal.norm(n->>'cheval')=ei_partants_internal.norm(p->>'cheval'))) then
      -- Un environnement de publication peut renvoyer une liste tronquée.
      outcome := 'incomplete';
    else
      race := old || race || jsonb_strip_nulls(jsonb_build_object(
        'hippodrome', old->>'hippodrome',
        'prix', nullif(old->>'prix',''),
        'driver', ei_partants_internal.person(race->>'driver', old->>'driver'),
        'jockey', ei_partants_internal.person(race->>'jockey', old->>'jockey'),
        'entraineur', ei_partants_internal.person(race->>'entraineur', old->>'entraineur'),
        'partants', ei_partants_internal.merge_field(old->'partants', race->'partants')
      ));
      if new_state = 'non-partant' then
        race := race - 'ferrure';
      end if;
      if race = old then
        outcome := 'unchanged';
      else
        outcome := 'updated';
        engagements := jsonb_set(events, array[idx::text],
          race || jsonb_build_object('verification_pmu_le', verified_at));
      end if;
    end if;
  end if;
  return next;
end;
$function$;

CREATE OR REPLACE FUNCTION ei_partants_internal.apply_candidate(candidate jsonb, editorial jsonb, verified_at timestamp with time zone, persist boolean)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  slug text := candidate->>'slug';
  event jsonb := candidate->'event';
  events jsonb;
  fallback jsonb := coalesce(editorial->'engagements'->slug, '[]'::jsonb);
  change record;
  saved integer;
begin
  if (slug='grand-chelem' and (event->>'date')::date < date '2026-12-15')
    or (candidate->>'departure')::timestamptz <= clock_timestamp()
    or exists (select 1 from public.ei_effectif_gestion h where h.cheval_slug=slug and not h.actif) then
    return 'protected';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(editorial->'performances'->slug, '[]'::jsonb)) p
    where p->>'date'=event->>'date'
      and ei_partants_internal.venue_key(p->>'hippodrome')=ei_partants_internal.venue_key(event->>'hippodrome'))
    or exists (select 1 from public.ei_push_races p
      where p.cheval_slug=slug and p.date_course=(event->>'date')::date
        and ei_partants_internal.venue_key(p.hippodrome)=ei_partants_internal.venue_key(event->>'hippodrome')
        and ei_partants_internal.state(jsonb_build_object('statut',p.statut)) not in ('engage','declare','partant')) then
    return 'protected';
  end if;

  select c.engagements into events from public.ei_contributions_engagements c
  where c.cheval_slug=slug for update;
  if events is not null then
    -- Une saisie réservée à GitHub ne doit ni être oubliée ni réactivée.
    if exists (select 1 from jsonb_array_elements(fallback) f
      where ei_partants_internal.same_race(f,event) and ei_partants_internal.protected(f)) then
      return 'protected';
    end if;
    if not exists (select 1 from jsonb_array_elements(events) e
      where ei_partants_internal.same_race(e,event))
      and exists (select 1 from jsonb_array_elements(fallback) f
        where f->>'date'=event->>'date' and ei_partants_internal.venue_key(f->>'hippodrome')=
          ei_partants_internal.venue_key(event->>'hippodrome')) then
      return 'conflict';
    end if;
  end if;
  select * into change from ei_partants_internal.merge_events(coalesce(events, fallback),event,verified_at);
  if persist and change.outcome in ('created','updated') then
    if events is null then
      insert into public.ei_contributions_engagements(cheval_slug,engagements)
      values (slug,change.engagements) on conflict (cheval_slug) do nothing;
      get diagnostics saved = row_count;
      if saved=0 then return 'conflict'; end if;
    else
      update public.ei_contributions_engagements set engagements=change.engagements where cheval_slug=slug;
    end if;
  end if;
  return change.outcome;
end;
$function$;

CREATE OR REPLACE FUNCTION ei_partants_internal.tick()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  run ei_partants_internal.runs%rowtype;
  req record;
  payload jsonb;
  candidates_found jsonb;
  source text;
  next_state text;
  note text;
  hits jsonb;
  hit jsonb;
  counts jsonb := '{}';
  errors jsonb;
  outcomes text;
  checked integer;
begin
  if not pg_try_advisory_xact_lock(110412,71226) then return; end if;
  select * into run from ei_partants_internal.runs where status='running' order by started_at limit 1 for update;
  if run.id is null then return; end if;

  for req in
    select q.*, n.status_code, n.timed_out, n.error_msg, n.content
    from ei_partants_internal.requests q
    left join ei_partants_internal.responses n on n.run_id=q.run_id and n.id=q.request_id
    where q.run_id=run.id and q.state='pending' and q.request_id is not null
      and (n.id is not null or q.sent_at < now()-interval '2 minutes')
    order by case q.kind when 'catalogue' then 1 when 'editorial' then 2 when 'programme' then 3 else 4 end, q.path
  loop
    payload := null;
    candidates_found := null;
    next_state := 'error';
    note := case when req.timed_out then 'Délai HTTP dépassé'
      when req.error_msg is not null or req.status_code is null then 'Réponse réseau indisponible'
      else 'HTTP ' || req.status_code end;
    source := ei_partants_internal.source_url(req.kind,req.path,req.attempts);
    if req.status_code=200 then
      begin
        payload := req.content::jsonb;
      exception when invalid_text_representation then
        note := 'Réponse non JSON';
      end;
      if payload is not null then
        if req.kind='catalogue' and jsonb_typeof(payload->'horses')='array'
            and jsonb_array_length(payload->'horses')>0 then
          run.roster := ei_partants_internal.roster(payload);
          if jsonb_array_length(run.roster)>0 then
            update ei_partants_internal.runs set roster=run.roster where id=run.id;
            next_state := 'ok';
          end if;
        elsif req.kind='editorial' and jsonb_typeof(payload->'engagements')='object'
            and jsonb_typeof(payload->'performances')='object'
            and not exists (select 1 from jsonb_each(payload->'engagements') e where jsonb_typeof(e.value)<>'array')
            and not exists (select 1 from jsonb_each(payload->'performances') e where jsonb_typeof(e.value)<>'array') then
          run.editorial := jsonb_build_object('engagements',payload->'engagements','performances',
            (select coalesce(jsonb_object_agg(f.key,f.rows),'{}') from (
              select e.key,jsonb_agg(p) as rows from jsonb_each(payload->'performances') e
              cross join lateral jsonb_array_elements(e.value) p
              where p->>'date' >= run.first_day::text group by e.key
            ) f));
          update ei_partants_internal.runs set editorial=run.editorial where id=run.id;
          next_state := 'ok';
        elsif req.kind='programme' then
          if ei_partants_internal.on_programme(run.id,req.day,payload) then
            next_state := 'ok';
          end if;
        elsif req.kind='participants' and run.roster is not null then
          candidates_found := ei_partants_internal.candidates(run.roster,req.race,payload->'participants',req.day,source);
          if candidates_found is not null then next_state := 'ok'; end if;
        end if;
        if next_state<>'ok' then note := 'Données absentes, incomplètes ou format inattendu'; end if;
      end if;
    end if;

    if next_state<>'ok' and req.attempts < (case when req.kind in ('catalogue','editorial') then 2 else 3 end)
      and (req.status_code is null or req.status_code in (200,404,408,425,429) or req.status_code >= 500) then
      update ei_partants_internal.requests set request_id=null, next_attempt_at=now()+interval '45 seconds', detail=note
      where run_id=run.id and path=req.path;
    else
      if next_state='error' and req.kind='programme' and req.day>run.first_day and req.status_code=404 then
        next_state := 'unpublished';
      end if;
      update ei_partants_internal.requests set state=next_state, detail=case when next_state='ok' then detail else note end,
        candidates=candidates_found where run_id=run.id and path=req.path;
    end if;
  end loop;

  -- Appliquer immédiatement les candidats correspondant sans ambiguïté à un engagement
  -- existant. Les découvertes sans engagement attendent la fin du balayage.
  if run.hourly_slot is not null and run.editorial is not null and run.roster is not null then
    for req in select q.path,q.sent_at,q.candidates from ei_partants_internal.requests q
      where q.run_id=run.id and q.state='ok' and q.kind='participants'
        and exists (select 1 from jsonb_array_elements(q.candidates) v where not (v ? '_early_outcome'))
    loop
      for hit in select value from jsonb_array_elements(req.candidates) where not (value ? '_early_outcome') loop
        if (select count(*) from jsonb_array_elements(coalesce(
          (select c.engagements from public.ei_contributions_engagements c where c.cheval_slug=hit->>'slug'),
          run.editorial->'engagements'->(hit->>'slug'),'[]'::jsonb)) e
          where ei_partants_internal.same_race(e,hit->'event'))=1
          and (select count(*) from ei_partants_internal.requests q cross join lateral jsonb_array_elements(q.candidates) h
            where q.run_id=run.id and h->>'slug'=hit->>'slug'
              and h#>>'{event,date}'=hit#>>'{event,date}'
              and ei_partants_internal.venue_key(h#>>'{event,hippodrome}')=ei_partants_internal.venue_key(hit#>>'{event,hippodrome}'))=1
        then
          outcomes := ei_partants_internal.apply_candidate(hit,run.editorial,req.sent_at,true);
          if outcomes in ('updated','unchanged') then
            update ei_partants_internal.requests q set candidates=(
              select jsonb_agg(case when v=hit then v||jsonb_build_object('_early_outcome',outcomes) else v end order by ord)
              from jsonb_array_elements(q.candidates) with ordinality as x(v,ord))
            where q.run_id=run.id and q.path=req.path;
          end if;
        end if;
      end loop;
    end loop;
  end if;

  if run.started_at < now()-interval '42 minutes'
    or exists (select 1 from ei_partants_internal.requests where run_id=run.id
      and kind in ('catalogue','editorial') and state='error') then
    update ei_partants_internal.requests set state='error',detail=coalesce(detail,'Cycle interrompu')
      where run_id=run.id and state='pending';
  end if;

  -- Limite la pression sur les sources, y compris les reprises après erreur.
  for req in
    select q.* from ei_partants_internal.requests q
    where q.run_id=run.id and q.state='pending' and q.request_id is null and q.next_attempt_at<=now()
      and (q.kind<>'participants' or (run.roster is not null and run.editorial is not null))
    order by case q.kind when 'catalogue' then 1 when 'editorial' then 2 when 'programme' then 3 else 4 end, q.path
    limit 30
  loop
    source := ei_partants_internal.source_url(req.kind,req.path,req.attempts+1);
    update ei_partants_internal.requests
    set attempts=attempts+1, sent_at=now(), request_id=net.http_get(source,
      headers := '{"Accept":"application/json","User-Agent":"EcurieInitial-Partants/1.0 (contact@ecurie-initial.com)"}'::jsonb,
      timeout_milliseconds := 12000)
    where run_id=run.id and path=req.path;
  end loop;

  if exists (select 1 from ei_partants_internal.requests where run_id=run.id and state='pending') then return; end if;

  select count(*) filter (where kind='participants' and state='ok'),
    coalesce(jsonb_agg(jsonb_build_object('stage',kind,'date',day,'path',path,'attempts',attempts,'detail',detail)
      order by kind,path) filter (where state='error'),'[]') into checked,errors
  from ei_partants_internal.requests where run_id=run.id;
  select coalesce(jsonb_agg(c || jsonb_build_object('_verified_at',p.sent_at) order by c->>'slug', c#>>'{event,date}', c#>>'{event,course}'),'[]') into hits
  from ei_partants_internal.requests p cross join lateral jsonb_array_elements(p.candidates) c
  where p.run_id=run.id;

  if run.roster is not null and run.editorial is not null and checked>0 then
    for hit in select value from jsonb_array_elements(hits) loop
      if (select count(*) from jsonb_array_elements(hits) h where h->>'slug'=hit->>'slug'
        and h#>>'{event,date}'=hit#>>'{event,date}' and
        ei_partants_internal.venue_key(h#>>'{event,hippodrome}')=ei_partants_internal.venue_key(hit#>>'{event,hippodrome}'))>1 then
        outcomes := 'conflict';
      else
        if hit ? '_early_outcome' then
          outcomes := hit->>'_early_outcome';
        else
          outcomes := ei_partants_internal.apply_candidate(hit,run.editorial,coalesce((hit->>'_verified_at')::timestamptz,clock_timestamp()),run.hourly_slot is not null);
        end if;
      end if;
      counts := counts || jsonb_build_object(outcomes,coalesce((counts->>outcomes)::integer,0)+1);
    end loop;
  end if;

  update ei_partants_internal.runs set finished_at=clock_timestamp(),
    status=case when run.roster is null or run.editorial is null or checked=0 then 'failed'
      when jsonb_array_length(errors)>0 or counts ?| array['conflict','full','incomplete'] then 'partial'
      else 'ok' end,
    roster=null, editorial=null, report=jsonb_build_object(
      'mode',case when run.hourly_slot is null then 'preview' else 'live' end,
      'roster_count',coalesce(jsonb_array_length(run.roster),0),
      'races_checked',checked,
      'races_discovered',(select count(*) from ei_partants_internal.requests where run_id=run.id and kind='participants'),
      'horses_matched',(select count(distinct h->>'slug') from jsonb_array_elements(hits) h),
      'new_races',coalesce((counts->>'created')::integer,0),
      'updates',coalesce((counts->>'updated')::integer,0),
      'duplicates_avoided',coalesce((counts->>'unchanged')::integer,0)+coalesce((counts->>'updated')::integer,0),
      'retries',(select coalesce(sum(greatest(attempts-1,0)),0) from ei_partants_internal.requests where run_id=run.id),
      'pending_programmes',(select coalesce(jsonb_agg(day order by day),'[]') from ei_partants_internal.requests where run_id=run.id and state='unpublished'),
      'outcomes',counts, 'errors',errors,
      'matches',(select coalesce(jsonb_agg(jsonb_build_object(
        'slug',h->>'slug','course',h#>>'{event,course}','date',h#>>'{event,date}',
        'prix',h#>>'{event,prix}','statut',h#>>'{event,statut}','numero',h#>'{event,numero}',
        'field_size',jsonb_array_length(h#>'{event,partants}'))),'[]') from jsonb_array_elements(hits) h)
    ) where id=run.id;
  update ei_partants_internal.requests set candidates=null,race=null where run_id=run.id and kind='participants';
end;
$function$;

select cron.alter_job(11,schedule:='14,29,44,59 * * * *');

-- 20261214153233 : ei_partants_consume_github_discovery_hints
CREATE OR REPLACE FUNCTION ei_partants_internal.tick()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  run ei_partants_internal.runs%rowtype;
  req record;
  payload jsonb;
  candidates_found jsonb;
  source text;
  next_state text;
  note text;
  hits jsonb;
  hit jsonb;
  counts jsonb := '{}';
  errors jsonb;
  outcomes text;
  checked integer;
begin
  if not pg_try_advisory_xact_lock(110412,71226) then return; end if;
  select * into run from ei_partants_internal.runs where status='running' order by started_at limit 1 for update;
  if run.id is null then return; end if;

  for req in
    select q.*, n.status_code, n.timed_out, n.error_msg, n.content
    from ei_partants_internal.requests q
    left join ei_partants_internal.responses n on n.run_id=q.run_id and n.id=q.request_id
    where q.run_id=run.id and q.state='pending' and q.request_id is not null
      and (n.id is not null or q.sent_at < now()-interval '2 minutes')
    order by case q.kind when 'catalogue' then 1 when 'editorial' then 2 when 'programme' then 3 else 4 end, q.path
  loop
    payload := null;
    candidates_found := null;
    next_state := 'error';
    note := case when req.timed_out then 'Délai HTTP dépassé'
      when req.error_msg is not null or req.status_code is null then 'Réponse réseau indisponible'
      else 'HTTP ' || req.status_code end;
    source := ei_partants_internal.source_url(req.kind,req.path,req.attempts);
    if req.status_code=200 then
      begin
        payload := req.content::jsonb;
      exception when invalid_text_representation then
        note := 'Réponse non JSON';
      end;
      if payload is not null then
        if req.kind='catalogue' and jsonb_typeof(payload->'horses')='array'
            and jsonb_array_length(payload->'horses')>0 then
          run.roster := ei_partants_internal.roster(payload);
          if jsonb_array_length(run.roster)>0 then
            update ei_partants_internal.runs set roster=run.roster where id=run.id;
            next_state := 'ok';
          end if;
        elsif req.kind='editorial' and jsonb_typeof(payload->'engagements')='object'
            and jsonb_typeof(payload->'performances')='object'
            and not exists (select 1 from jsonb_each(payload->'engagements') e where jsonb_typeof(e.value)<>'array')
            and not exists (select 1 from jsonb_each(payload->'performances') e where jsonb_typeof(e.value)<>'array') then
          run.editorial := jsonb_build_object('engagements',payload->'engagements',
            'pmu_discovery_hints',case when jsonb_typeof(payload->'pmu_discovery_hints')='array'
              then (select coalesce(jsonb_agg(h),'[]'::jsonb) from (
                select v as h from jsonb_array_elements(payload->'pmu_discovery_hints') v
                where v->>'slug' ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and v->>'course' ~ '^R[0-9]{1,2}C[0-9]{1,2}$'
                  and v->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                  and case when pg_input_is_valid(v->>'date','date') then
                    (v->>'date')::date between (now() at time zone 'Europe/Paris')::date and (now() at time zone 'Europe/Paris')::date+3
                    and ((v->>'date')::date <> (now() at time zone 'Europe/Paris')::date+2
                      or (now() at time zone 'Europe/Paris')::time >= time '14:00')
                  else false end
                limit 100) h) else '[]'::jsonb end,'performances',
            (select coalesce(jsonb_object_agg(f.key,f.rows),'{}') from (
              select e.key,jsonb_agg(p) as rows from jsonb_each(payload->'performances') e
              cross join lateral jsonb_array_elements(e.value) p
              where p->>'date' >= run.first_day::text group by e.key
            ) f));
          update ei_partants_internal.runs set editorial=run.editorial where id=run.id;
          -- Les références GitHub ne sont que des priorités. Le programme PMU
          -- reste la source des courses, puis candidates() vérifie le cheval.
          insert into ei_partants_internal.requests(run_id,kind,path,day)
          select distinct run.id,'programme',to_char((h->>'date')::date,'DDMMYYYY'),(h->>'date')::date
          from jsonb_array_elements(run.editorial->'pmu_discovery_hints') h
          on conflict do nothing;
          next_state := 'ok';
        elsif req.kind='programme' then
          if ei_partants_internal.on_programme(run.id,req.day,payload) then
            next_state := 'ok';
          end if;
        elsif req.kind='participants' and run.roster is not null then
          candidates_found := ei_partants_internal.candidates(run.roster,req.race,payload->'participants',req.day,source);
          if candidates_found is not null then next_state := 'ok'; end if;
        end if;
        if next_state<>'ok' then note := 'Données absentes, incomplètes ou format inattendu'; end if;
      end if;
    end if;

    if next_state<>'ok' and req.attempts < (case when req.kind in ('catalogue','editorial') then 2 else 3 end)
      and (req.status_code is null or req.status_code in (200,404,408,425,429) or req.status_code >= 500) then
      update ei_partants_internal.requests set request_id=null, next_attempt_at=now()+interval '45 seconds', detail=note
      where run_id=run.id and path=req.path;
    else
      if next_state='error' and req.kind='programme' and req.day>run.first_day and req.status_code=404 then
        next_state := 'unpublished';
      end if;
      update ei_partants_internal.requests set state=next_state, detail=case when next_state='ok' then detail else note end,
        candidates=candidates_found where run_id=run.id and path=req.path;
    end if;
  end loop;

  -- Appliquer immédiatement les candidats correspondant sans ambiguïté à un engagement
  -- existant. Les découvertes sans engagement attendent la fin du balayage.
  if run.hourly_slot is not null and run.editorial is not null and run.roster is not null then
    for req in select q.path,q.sent_at,q.candidates from ei_partants_internal.requests q
      where q.run_id=run.id and q.state='ok' and q.kind='participants'
        and exists (select 1 from jsonb_array_elements(q.candidates) v where not (v ? '_early_outcome'))
    loop
      for hit in select value from jsonb_array_elements(req.candidates) where not (value ? '_early_outcome') loop
        if (select count(*) from jsonb_array_elements(coalesce(
          (select c.engagements from public.ei_contributions_engagements c where c.cheval_slug=hit->>'slug'),
          run.editorial->'engagements'->(hit->>'slug'),'[]'::jsonb)) e
          where ei_partants_internal.same_race(e,hit->'event'))=1
          and (select count(*) from ei_partants_internal.requests q cross join lateral jsonb_array_elements(q.candidates) h
            where q.run_id=run.id and h->>'slug'=hit->>'slug'
              and h#>>'{event,date}'=hit#>>'{event,date}'
              and ei_partants_internal.venue_key(h#>>'{event,hippodrome}')=ei_partants_internal.venue_key(hit#>>'{event,hippodrome}'))=1
        then
          outcomes := ei_partants_internal.apply_candidate(hit,run.editorial,req.sent_at,true);
          if outcomes in ('updated','unchanged') then
            update ei_partants_internal.requests q set candidates=(
              select jsonb_agg(case when v=hit then v||jsonb_build_object('_early_outcome',outcomes) else v end order by ord)
              from jsonb_array_elements(q.candidates) with ordinality as x(v,ord))
            where q.run_id=run.id and q.path=req.path;
          end if;
        end if;
      end loop;
    end loop;
  end if;

  if run.started_at < now()-interval '42 minutes'
    or exists (select 1 from ei_partants_internal.requests where run_id=run.id
      and kind in ('catalogue','editorial') and state='error') then
    update ei_partants_internal.requests set state='error',detail=coalesce(detail,'Cycle interrompu')
      where run_id=run.id and state='pending';
  end if;

  -- Limite la pression sur les sources, y compris les reprises après erreur.
  for req in
    select q.* from ei_partants_internal.requests q
    where q.run_id=run.id and q.state='pending' and q.request_id is null and q.next_attempt_at<=now()
      and (q.kind<>'participants' or (run.roster is not null and run.editorial is not null))
    order by case q.kind when 'catalogue' then 1 when 'editorial' then 2 when 'programme' then 3 else 4 end,
      case when q.kind='participants' and exists (
        select 1 from jsonb_array_elements(coalesce(run.editorial->'pmu_discovery_hints','[]'::jsonb)) h
        where q.day::text=h->>'date' and q.path=to_char(q.day,'DDMMYYYY')||'/'||replace(h->>'course','C','/C')||'/participants'
      ) then 0 else 1 end,
      q.path
    limit 30
  loop
    source := ei_partants_internal.source_url(req.kind,req.path,req.attempts+1);
    update ei_partants_internal.requests
    set attempts=attempts+1, sent_at=now(), request_id=net.http_get(source,
      headers := '{"Accept":"application/json","User-Agent":"EcurieInitial-Partants/1.0 (contact@ecurie-initial.com)"}'::jsonb,
      timeout_milliseconds := 12000)
    where run_id=run.id and path=req.path;
  end loop;

  if exists (select 1 from ei_partants_internal.requests where run_id=run.id and state='pending') then return; end if;

  select count(*) filter (where kind='participants' and state='ok'),
    coalesce(jsonb_agg(jsonb_build_object('stage',kind,'date',day,'path',path,'attempts',attempts,'detail',detail)
      order by kind,path) filter (where state='error'),'[]') into checked,errors
  from ei_partants_internal.requests where run_id=run.id;
  select coalesce(jsonb_agg(c || jsonb_build_object('_verified_at',p.sent_at) order by c->>'slug', c#>>'{event,date}', c#>>'{event,course}'),'[]') into hits
  from ei_partants_internal.requests p cross join lateral jsonb_array_elements(p.candidates) c
  where p.run_id=run.id;

  if run.roster is not null and run.editorial is not null and checked>0 then
    for hit in select value from jsonb_array_elements(hits) loop
      if (select count(*) from jsonb_array_elements(hits) h where h->>'slug'=hit->>'slug'
        and h#>>'{event,date}'=hit#>>'{event,date}' and
        ei_partants_internal.venue_key(h#>>'{event,hippodrome}')=ei_partants_internal.venue_key(hit#>>'{event,hippodrome}'))>1 then
        outcomes := 'conflict';
      else
        if hit ? '_early_outcome' then
          outcomes := hit->>'_early_outcome';
        else
          outcomes := ei_partants_internal.apply_candidate(hit,run.editorial,coalesce((hit->>'_verified_at')::timestamptz,clock_timestamp()),run.hourly_slot is not null);
        end if;
      end if;
      counts := counts || jsonb_build_object(outcomes,coalesce((counts->>outcomes)::integer,0)+1);
    end loop;
  end if;

  update ei_partants_internal.runs set finished_at=clock_timestamp(),
    status=case when run.roster is null or run.editorial is null or checked=0 then 'failed'
      when jsonb_array_length(errors)>0 or counts ?| array['conflict','full','incomplete'] then 'partial'
      else 'ok' end,
    roster=null, editorial=null, report=jsonb_build_object(
      'mode',case when run.hourly_slot is null then 'preview' else 'live' end,
      'roster_count',coalesce(jsonb_array_length(run.roster),0),
      'races_checked',checked,
      'races_discovered',(select count(*) from ei_partants_internal.requests where run_id=run.id and kind='participants'),
      'horses_matched',(select count(distinct h->>'slug') from jsonb_array_elements(hits) h),
      'new_races',coalesce((counts->>'created')::integer,0),
      'updates',coalesce((counts->>'updated')::integer,0),
      'duplicates_avoided',coalesce((counts->>'unchanged')::integer,0)+coalesce((counts->>'updated')::integer,0),
      'retries',(select coalesce(sum(greatest(attempts-1,0)),0) from ei_partants_internal.requests where run_id=run.id),
      'pending_programmes',(select coalesce(jsonb_agg(day order by day),'[]') from ei_partants_internal.requests where run_id=run.id and state='unpublished'),
      'outcomes',counts, 'errors',errors,
      'matches',(select coalesce(jsonb_agg(jsonb_build_object(
        'slug',h->>'slug','course',h#>>'{event,course}','date',h#>>'{event,date}',
        'prix',h#>>'{event,prix}','statut',h#>>'{event,statut}','numero',h#>'{event,numero}',
        'field_size',jsonb_array_length(h#>'{event,partants}'))),'[]') from jsonb_array_elements(hits) h)
    ) where id=run.id;
  update ei_partants_internal.requests set candidates=null,race=null where run_id=run.id and kind='participants';
end;
$function$;
