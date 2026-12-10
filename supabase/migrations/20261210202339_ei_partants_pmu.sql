-- Découverte PMU horaire. Les écritures passent par la contribution déjà
-- consommée par les fiches, le calendrier, le moteur push et le miroir GitHub.
create schema ei_partants_internal;
revoke all on schema ei_partants_internal from public;

create role ei_partants_worker nologin noinherit;
grant ei_partants_worker to postgres;
grant usage on schema ei_partants_internal, public, net to ei_partants_worker;
grant execute on function net.http_get(text, jsonb, jsonb, integer) to ei_partants_worker;
grant select (cheval_slug, nom, discipline, actif, annee_naissance, pere, mere, sexe)
  on public.ei_effectif_gestion to ei_partants_worker;
grant select (cheval_slug, date_course, hippodrome, statut)
  on public.ei_push_races to ei_partants_worker;
grant select (cheval_slug, engagements), insert (cheval_slug, engagements), update (engagements)
  on public.ei_contributions_engagements to ei_partants_worker;
create policy ei_partants_effectif on public.ei_effectif_gestion
  for select to ei_partants_worker using (true);
create policy ei_partants_etats_push on public.ei_push_races
  for select to ei_partants_worker using (true);
create policy ei_partants_lire_engagements on public.ei_contributions_engagements
  for select to ei_partants_worker using (true);
create policy ei_partants_creer_engagements on public.ei_contributions_engagements
  for insert to ei_partants_worker with check (true);
create policy ei_partants_maj_engagements on public.ei_contributions_engagements
  for update to ei_partants_worker using (true) with check (true);

create table ei_partants_internal.runs (
  id uuid primary key default gen_random_uuid(),
  hourly_slot timestamptz unique,
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  first_day date not null,
  days integer not null check (days between 1 and 4),
  status text not null default 'running'
    check (status in ('running', 'ok', 'partial', 'failed')),
  roster jsonb,
  editorial jsonb,
  report jsonb not null default '{}'
);

create table ei_partants_internal.requests (
  run_id uuid not null references ei_partants_internal.runs on delete cascade,
  path text not null,
  kind text not null check (kind in ('catalogue', 'editorial', 'programme', 'participants')),
  request_id bigint,
  attempts integer not null default 0,
  sent_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  day date,
  race jsonb,
  state text not null default 'pending' check (state in ('pending', 'ok', 'unpublished', 'error')),
  detail text,
  candidates jsonb,
  primary key (run_id, path)
);
create index ei_partants_response_ids on ei_partants_internal.requests (request_id);

-- Le rôle du robot voit uniquement les réponses à ses propres requêtes.
create view ei_partants_internal.responses as
select q.run_id, n.id, n.status_code, n.timed_out, n.error_msg, n.content
from ei_partants_internal.requests q join net._http_response n on n.id = q.request_id;
grant select, insert, update on ei_partants_internal.runs, ei_partants_internal.requests to ei_partants_worker;
grant delete on ei_partants_internal.runs to ei_partants_worker;
grant select on ei_partants_internal.responses to ei_partants_worker;

create function ei_partants_internal.norm(value text)
returns text language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(
    translate(lower(coalesce(value, '')), 'àâäáãçéèêëíìîïñóòôöõúùûüýÿ', 'aaaaaceeeeiiiinooooouuuuyy'),
    '[^a-z0-9]+', ' ', 'g'));
$$;

create function ei_partants_internal.venue_key(value text)
returns text language sql immutable set search_path = '' as $$
  select case ei_partants_internal.norm(value)
    when 'cagnes mer' then 'cagnes sur mer'
    when 'cagnes' then 'cagnes sur mer'
    when 'paris vincennes' then 'vincennes'
    when 'bordeaux le bouscat' then 'bordeaux'
    when 'le bouscat' then 'bordeaux'
    when 'parislongchamp' then 'longchamp'
    when 'paris longchamp' then 'longchamp'
    else ei_partants_internal.norm(value) end;
$$;

create function ei_partants_internal.label(value jsonb)
returns text language sql immutable set search_path = '' as $$
  select nullif(btrim(case jsonb_typeof(value)
    when 'string' then value #>> '{}'
    when 'object' then coalesce(value->>'libelleCourt', value->>'libelleLong', value->>'libelle', value->>'nom')
  end), '');
$$;

create function ei_partants_internal.nr(value text)
returns integer language sql immutable set search_path = '' as $$
  select case when value ~ '^[0-9]{1,5}$' then nullif(value::integer, 0) end;
$$;

create function ei_partants_internal.state(value jsonb)
returns text language sql immutable set search_path = '' as $$
  select case regexp_replace(ei_partants_internal.norm(coalesce(value->>'statut', value->>'status')), ' ', '', 'g')
    when '' then 'engage'
    when 'engagee' then 'engage'
    when 'declaree' then 'declare'
    when 'partante' then 'partant'
    when 'eliminee' then 'elimine'
    when 'np' then 'non-partant'
    when 'nonpartant' then 'non-partant'
    when 'nonpartante' then 'non-partant'
    when 'resultatdefinitif' then 'resultat'
    else ei_partants_internal.norm(coalesce(value->>'statut', value->>'status'))
  end;
$$;

create function ei_partants_internal.protected(value jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select ei_partants_internal.state(value) not in ('engage','declare','partant')
    or jsonb_strip_nulls(value) ?| array[
      'rang','classement','resultat','arrivee','allocation_place','gains','chrono',
      'reduction_km','reductionKilometrique','replay','replay_url','lien_replay','video_url'
    ]
    or coalesce(value->>'officiel' = 'true', false);
$$;

create function ei_partants_internal.same_race(a jsonb, b jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(a->>'date' = b->>'date'
    and ei_partants_internal.venue_key(a->>'hippodrome') = ei_partants_internal.venue_key(b->>'hippodrome')
    and (
      (a->>'id_course_pmu' is not null and a->>'id_course_pmu' = b->>'id_course_pmu')
      or (nullif(ei_partants_internal.norm(a->>'prix'),'') is not null
          and ei_partants_internal.norm(a->>'prix') = ei_partants_internal.norm(b->>'prix'))
      or (nullif(btrim(a->>'prix'),'') is null and upper(a->>'course') ~ '^R[0-9]+C[0-9]+$'
          and upper(a->>'course') = upper(b->>'course'))
    ), false);
$$;

create function ei_partants_internal.person(new_name text, old_name text)
returns text language sql immutable set search_path = '' as $$
  select case
    when new_name is null then old_name
    when ei_partants_internal.norm(new_name) = ei_partants_internal.norm(old_name) then old_name
    when ei_partants_internal.norm(new_name) ~ '^[a-z] .+'
      and left(ei_partants_internal.norm(new_name),1) = left(ei_partants_internal.norm(old_name),1)
      and regexp_replace(ei_partants_internal.norm(new_name),'^[^ ]+ ','') =
          regexp_replace(ei_partants_internal.norm(old_name),'^[^ ]+ ','') then old_name
    else new_name end;
$$;

create function ei_partants_internal.merge_field(previous jsonb, incoming jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(
    coalesce(m.row, '{}'::jsonb) || n.row || jsonb_strip_nulls(jsonb_build_object(
      'driver', ei_partants_internal.person(n.row->>'driver', m.row->>'driver'),
      'jockey', ei_partants_internal.person(n.row->>'jockey', m.row->>'jockey')
    )) order by n.ord
  ), '[]'::jsonb)
  from jsonb_array_elements(incoming) with ordinality n(row,ord)
  left join lateral (
    select o.row from jsonb_array_elements(case when jsonb_typeof(previous)='array'
      then previous else '[]'::jsonb end) o(row)
    where o.row->>'numero' = n.row->>'numero'
      and ei_partants_internal.norm(o.row->>'cheval') = ei_partants_internal.norm(n.row->>'cheval')
    limit 1
  ) m on true;
$$;

create function ei_partants_internal.merge_events(events jsonb, candidate jsonb, verified_at timestamptz)
returns table(outcome text, engagements jsonb)
language plpgsql set search_path = '' as $$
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
    if ei_partants_internal.protected(old)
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
$$;

create function ei_partants_internal.roster(catalogue jsonb)
returns jsonb language sql stable set search_path = '' as $$
  with git as (
    select h->>'id' as slug, h from jsonb_array_elements(catalogue->'horses') h
    where h->>'id' ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'slug', coalesce(o.cheval_slug, g.slug),
    'name', coalesce(o.nom, g.h->>'name'),
    'discipline', coalesce(o.discipline, g.h->>'discipline'),
    'birth_year', coalesce(o.annee_naissance, ei_partants_internal.nr(g.h->>'birth_year')),
    'sex', coalesce(o.sexe, g.h->>'sex'),
    'sire', coalesce(o.pere, g.h#>>'{origines,pere}'),
    'dam', coalesce(o.mere, g.h#>>'{origines,mere}')
  )) order by coalesce(o.cheval_slug, g.slug)), '[]'::jsonb)
  from git g full join public.ei_effectif_gestion o on o.cheval_slug = g.slug
  where coalesce(o.actif, g.h->>'active' is distinct from 'false');
$$;

create function ei_partants_internal.ferrure(value text)
returns text language sql immutable set search_path = '' as $$
  select case value
    when 'FERRE' then 'F4'
    when 'DEFERRE_ANTERIEURS' then 'DA'
    when 'DEFERRE_POSTERIEURS' then 'DP'
    when 'DEFERRE_ANTERIEURS_POSTERIEURS' then 'D4'
    when 'PROTEGE_ANTERIEURS' then 'PA'
    when 'PROTEGE_POSTERIEURS' then 'PP'
    when 'PROTEGE_ANTERIEURS_POSTERIEURS' then 'P4'
    when 'PROTEGE_ANTERIEURS_DEFERRRE_POSTERIEURS' then 'PADP'
    when 'PROTEGE_ANTERIEURS_DEFERRE_POSTERIEURS' then 'PADP'
    when 'DEFERRE_ANTERIEURS_PROTEGE_POSTERIEURS' then 'DAPP'
  end;
$$;

create function ei_partants_internal.candidates(
  people jsonb, race jsonb, participants jsonb, day date, source text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  discipline text := race->>'discipline';
  trot boolean := discipline in ('ATTELE','MONTE');
  person_key text := case when discipline = 'ATTELE' then 'driver' else 'jockey' end;
  field jsonb;
  result jsonb;
  official_count integer := ei_partants_internal.nr(race->>'nombreDeclaresPartants');
  category text;
  surface text;
  location_name text := race->>'venue';
  departure timestamptz;
begin
  if jsonb_typeof(participants) is distinct from 'array' or official_count is null then
    return null;
  end if;
  if jsonb_array_length(participants) < official_count or exists (
    select 1 from jsonb_array_elements(participants) p
    where ei_partants_internal.nr(p->>'numPmu') is null
      or ei_partants_internal.norm(p->>'nom') = ''
      or p->>'statut' is null
  ) or (select count(distinct ei_partants_internal.nr(p->>'numPmu')) from jsonb_array_elements(participants) p)
       <> jsonb_array_length(participants) then
    return null;
  end if;

  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'cheval', p->>'nom', 'numero', ei_partants_internal.nr(p->>'numPmu'),
    person_key, ei_partants_internal.label(coalesce(p->'driver',p->'jockey')),
    'corde', case when not trot then ei_partants_internal.nr(p->>'placeCorde') end,
    'poids', case when not trot and ei_partants_internal.nr(p->>'handicapPoids') between 100 and 1000
      then ei_partants_internal.nr(p->>'handicapPoids')::numeric / 10 end,
    'ferrure', case when trot and p->>'statut' in ('PARTANT','DECLARE') then ei_partants_internal.ferrure(p->>'deferre') end,
    'non_partant', p->>'statut' = 'NON_PARTANT'
  )) order by ei_partants_internal.nr(p->>'numPmu')) into field
  from jsonb_array_elements(participants) p;

  category := case
    when (race->>'conditions') ~* '\mCourse[[:space:]]+[A-G]\M'
      then 'Course ' || upper(substring(race->>'conditions' from '(?i)\mCourse[[:space:]]+([A-G])\M'))
    when (race->>'conditions') ~* '\mGroupe[[:space:]]+(III|II|I|[1-3])\M'
      then 'Groupe ' || (case upper(substring(race->>'conditions' from '(?i)\mGroupe[[:space:]]+(III|II|I|[1-3])\M'))
             when '1' then 'I' when '2' then 'II' when '3' then 'III'
             else upper(substring(race->>'conditions' from '(?i)\mGroupe[[:space:]]+(III|II|I|[1-3])\M')) end)
    when race->>'categorieParticularite' in ('A_RECLAMER','A_RECLAMER_AUTOSTART') then 'À réclamer'
    when race->>'categorieParticularite' = 'HANDICAP_DIVISE' then 'Handicap divisé'
    when race->>'categorieParticularite' = 'HANDICAP' then 'Handicap'
  end;
  surface := case
    when (race#>>'{penetrometre,intitule}') = 'PSF' or (race->>'parcours') ~* 'sable fibr[ée]' then 'PSF'
    when (race->>'parcours') ~* '\m(gazon|herbe)\M' then 'Herbe'
    when (race->>'parcours') ~* '\msable\M' then 'Sable'
    when (race->>'parcours') ~* '\mcendr[ée]e\M' then 'Cendrée'
  end;
  if ei_partants_internal.venue_key(location_name) = 'cagnes sur mer' then
    location_name := 'Cagnes-sur-Mer';
  end if;
  if (race->>'heureDepart') ~ '^[0-9]{13}$' then
    departure := to_timestamp((race->>'heureDepart')::numeric / 1000);
  end if;
  if departure is null or (departure at time zone 'Europe/Paris')::date <> day then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('slug', h->>'slug', 'event', jsonb_strip_nulls(jsonb_build_object(
    'date', day, 'hippodrome', location_name, 'prix', race->>'libelle',
    'course', 'R' || (race->>'r') || 'C' || (race->>'c'),
    'reunion', ei_partants_internal.nr(race->>'r'), 'numero_course', ei_partants_internal.nr(race->>'c'),
    'id_course_pmu', case when ei_partants_internal.nr(race->>'numSocieteMere') is not null
      and nullif(race->>'venue_code','') is not null
      then day::text || '|' || (race->>'venue_code') || '|' || (race->>'numSocieteMere') end,
    'heure', to_char(departure at time zone 'Europe/Paris', 'HH24:MI'),
    'type', case discipline when 'ATTELE' then 'Attelé' when 'MONTE' then 'Monté'
      when 'PLAT' then 'Plat' when 'HAIE' then 'Haies' when 'STEEPLECHASE' then 'Steeple-chase'
      when 'CROSS' then 'Cross' when 'CROSS_COUNTRY' then 'Cross' end,
    'type_course', category, 'surface', surface,
    'distance', case when race->>'distanceUnit' = 'METRE'
      then ei_partants_internal.nr(race->>'distance')::text || 'm' ||
           case when (race->>'categorieParticularite') like '%AUTOSTART%' then ' Autostart' else '' end end,
    'statut', case p->>'statut' when 'NON_PARTANT' then 'non-partant' when 'DECLARE' then 'declare' else 'partant' end,
    'numero', ei_partants_internal.nr(p->>'numPmu'), person_key,
    ei_partants_internal.label(coalesce(p->'driver',p->'jockey')),
    'entraineur', ei_partants_internal.label(p->'entraineur'),
    'corde', case when not trot then ei_partants_internal.nr(p->>'placeCorde') end,
    'ferrure', case when trot and p->>'statut' in ('PARTANT','DECLARE') then ei_partants_internal.ferrure(p->>'deferre') end,
    'partants', field, 'partants_source', source, 'source_pmu', source
  )), 'name', h->>'name', 'departure', departure)), '[]'::jsonb) into result
  from jsonb_array_elements(participants) p join jsonb_array_elements(people) h
    on ei_partants_internal.norm(h->>'name') = ei_partants_internal.norm(p->>'nom')
  where p->>'statut' in ('PARTANT','DECLARE','NON_PARTANT')
    and trot = (ei_partants_internal.norm(h->>'discipline') in ('trot','attele','monte'))
    and (select count(*) from jsonb_array_elements(people) other
      where ei_partants_internal.norm(other->>'name') = ei_partants_internal.norm(h->>'name')) = 1
    and (select count(*) from jsonb_array_elements(participants) other
      where ei_partants_internal.norm(other->>'nom') = ei_partants_internal.norm(p->>'nom')) = 1
    and not (h ? 'birth_year' and ei_partants_internal.nr(p->>'age') is not null
      and extract(year from day) - (h->>'birth_year')::integer <> ei_partants_internal.nr(p->>'age'))
    and not (h ? 'sex' and coalesce(p->>'sexe', '') in ('FEMELLES','MALES','HONGRES')
      and coalesce(h->>'sex' in ('F','M','H'), false) and left(p->>'sexe',1) <> h->>'sex')
    and not (nullif(ei_partants_internal.norm(h->>'sire'),'') is not null
      and nullif(ei_partants_internal.norm(p->>'nomPere'),'') is not null
      and ei_partants_internal.norm(h->>'sire') <> ei_partants_internal.norm(p->>'nomPere'))
    and not (nullif(ei_partants_internal.norm(h->>'dam'),'') is not null
      and nullif(ei_partants_internal.norm(p->>'nomMere'),'') is not null
      and ei_partants_internal.norm(h->>'dam') <> ei_partants_internal.norm(p->>'nomMere'))
    and (
      (h ? 'birth_year' and ei_partants_internal.nr(p->>'age') is not null and
        (left(p->>'sexe',1) = h->>'sex' or nullif(ei_partants_internal.norm(h->>'sire'),'') = ei_partants_internal.norm(p->>'nomPere')
          or nullif(ei_partants_internal.norm(h->>'dam'),'') = ei_partants_internal.norm(p->>'nomMere')))
      or (nullif(ei_partants_internal.norm(h->>'sire'),'') = ei_partants_internal.norm(p->>'nomPere')
        and nullif(ei_partants_internal.norm(h->>'dam'),'') = ei_partants_internal.norm(p->>'nomMere'))
    );
  return result;
end;
$$;

create function ei_partants_internal.apply_candidate(
  candidate jsonb, editorial jsonb, verified_at timestamptz, persist boolean
) returns text language plpgsql set search_path = '' as $$
declare
  slug text := candidate->>'slug';
  event jsonb := candidate->'event';
  events jsonb;
  fallback jsonb := coalesce(editorial->'engagements'->slug, '[]'::jsonb);
  change record;
  saved integer;
begin
  if (candidate->>'departure')::timestamptz <= clock_timestamp()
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
$$;

create function ei_partants_internal.source_url(kind text, path text, attempt integer)
returns text language sql immutable set search_path = '' as $$
  select case when kind in ('catalogue','editorial')
    then 'https://raw.githubusercontent.com/rodolphamon/ecurie-initial-trot/main/docs/chevaux/data/' || path
    when attempt=2 then 'https://online.turfinfo.api.pmu.fr/rest/client/1/programme/' || path
    else 'https://offline.turfinfo.api.pmu.fr/rest/client/7/programme/' || path end;
$$;

create function ei_partants_internal.start(first_day date default null, days integer default 4)
returns uuid language plpgsql set search_path = '' as $$
declare
  created uuid;
  slot timestamptz := case when first_day is null then date_trunc('hour',clock_timestamp()) end;
  day date := coalesce(first_day,(clock_timestamp() at time zone 'Europe/Paris')::date);
begin
  if not pg_try_advisory_xact_lock(110412,71226) or exists (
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
  union all values (created,'catalogue','chevaux.json',null::date), (created,'editorial','editorial.json',null::date);
  return created;
end;
$$;

create function ei_partants_internal.on_programme(run_id uuid, day date, payload jsonb)
returns boolean language plpgsql set search_path = '' as $$
declare
  meetings jsonb := coalesce(payload#>'{programme,reunions}',payload->'reunions');
begin
  if jsonb_typeof(meetings) is distinct from 'array' or jsonb_array_length(meetings)=0 then
    return false;
  end if;
  insert into ei_partants_internal.requests(run_id,kind,path,day,race)
  select on_programme.run_id,'participants',to_char(day,'DDMMYYYY') || '/R' || r || '/C' || c || '/participants',
    day, jsonb_build_object('r',r,'c',c,'venue',venue,'venue_code',m#>>'{hippodrome,code}') ||
    (e - array['paris','participants','ecuries','cagnottes','ordreArrivee'])
  from jsonb_array_elements(meetings) m
  cross join lateral jsonb_array_elements(case when jsonb_typeof(m->'courses')='array'
    then m->'courses' else '[]'::jsonb end) e
  cross join lateral (select ei_partants_internal.nr(m->>'numOfficiel') as r,
    ei_partants_internal.nr(e->>'numOrdre') as c, ei_partants_internal.label(m->'hippodrome') as venue) ids
  where r is not null and c is not null and venue is not null and nullif(btrim(e->>'libelle'),'') is not null
    and e->>'discipline' in ('ATTELE','MONTE','PLAT','HAIE','STEEPLECHASE','CROSS','CROSS_COUNTRY')
    and coalesce(e->>'statut','') not in ('ANNULEE','REPORTEE')
    and (e->>'heureDepart') ~ '^[0-9]{13}$'
    and to_timestamp((e->>'heureDepart')::numeric/1000) > clock_timestamp()
    and coalesce(ei_partants_internal.nr(e->>'nombreDeclaresPartants'),0) > 0
  on conflict do nothing;
  return true;
end;
$$;

create function ei_partants_internal.tick()
returns void language plpgsql set search_path = '' as $$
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
  select coalesce(jsonb_agg(c order by c->>'slug', c#>>'{event,date}', c#>>'{event,course}'),'[]') into hits
  from ei_partants_internal.requests p cross join lateral jsonb_array_elements(p.candidates) c
  where p.run_id=run.id;

  if run.roster is not null and run.editorial is not null and checked>0 then
    for hit in select value from jsonb_array_elements(hits) loop
      if (select count(*) from jsonb_array_elements(hits) h where h->>'slug'=hit->>'slug'
        and h#>>'{event,date}'=hit#>>'{event,date}' and
        ei_partants_internal.venue_key(h#>>'{event,hippodrome}')=ei_partants_internal.venue_key(hit#>>'{event,hippodrome}'))>1 then
        outcomes := 'conflict';
      else
        outcomes := ei_partants_internal.apply_candidate(hit,run.editorial,clock_timestamp(),run.hourly_slot is not null);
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
$$;

create view ei_partants_internal.health as
select max(finished_at) filter (where status='ok') as last_complete_at,
  max(finished_at) filter (where status in ('ok','partial') and (report->>'races_checked')::integer>0) as last_usable_at,
  (array_agg(status order by started_at desc))[1] as latest_status,
  coalesce(max(finished_at) filter (where status in ('ok','partial') and (report->>'races_checked')::integer>0)
    < now()-interval '2 hours',true) as overdue
from ei_partants_internal.runs where hourly_slot is not null;

revoke execute on all functions in schema ei_partants_internal from public;
grant execute on all functions in schema ei_partants_internal to ei_partants_worker;

-- Le robot ne modifie pas l’auteur d’une contribution existante.
create or replace function public.ei_horodater_contribution()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  if current_user <> 'ei_partants_worker' then
    new.auteur_id := (select auth.uid());
  end if;
  return new;
end;
$$;
