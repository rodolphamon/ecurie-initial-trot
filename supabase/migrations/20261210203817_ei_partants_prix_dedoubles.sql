-- Un prix dédoublé peut porter un suffixe « (GR A) » au PMU et aucun
-- suffixe dans une fiche. Exiger aussi le code de course et le numéro connu.
create or replace function ei_partants_internal.same_race(a jsonb, b jsonb)
returns boolean language sql immutable set search_path = '' as $$
  with title as (
    select ei_partants_internal.norm(a->>'prix') as previous,
           ei_partants_internal.norm(b->>'prix') as incoming
  )
  select coalesce(a->>'date' = b->>'date'
    and ei_partants_internal.venue_key(a->>'hippodrome') = ei_partants_internal.venue_key(b->>'hippodrome')
    and (
      (a->>'id_course_pmu' is not null and a->>'id_course_pmu' = b->>'id_course_pmu')
      or (previous <> '' and previous = incoming)
      or (nullif(btrim(a->>'prix'),'') is null and upper(a->>'course') ~ '^R[0-9]+C[0-9]+$'
          and upper(a->>'course') = upper(b->>'course'))
      or (
        previous <> '' and incoming ~ ' (gr|groupe) [a-z]$'
        and (
          previous = regexp_replace(incoming, ' (gr|groupe) [a-z]$', '')
          or regexp_replace(previous, ' groupe ([a-z])$', ' gr \1') =
             regexp_replace(incoming, ' groupe ([a-z])$', ' gr \1')
        )
        and upper(b->>'course') ~ '^R[0-9]+C[0-9]+$'
        and upper(a->>'course') in (upper(b->>'course'),substring(upper(b->>'course') from 'C[0-9]+$'))
        and (nullif(btrim(a->>'numero'),'') is null or a->>'numero' = b->>'numero')
      )
    ), false)
  from title;
$$;
