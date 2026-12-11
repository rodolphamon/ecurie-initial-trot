-- Un engagement simple fourni par l'écurie peut compléter une surcharge
-- antérieure. La décision vaut uniquement pour cette course et cette date de publication.
create function ei_partants_internal.engagement_ecurie_ajoutable(
  event jsonb, publication timestamptz, checked_at timestamptz
) returns boolean language plpgsql stable set search_path = '' as $$
declare
  supplied text := event->>'saisi_ecurie_le';
  race_date text := event->>'date';
begin
  if publication is null or checked_at is null
    or ei_partants_internal.state(event) <> 'engage'
    or ei_partants_internal.venue_key(event->>'hippodrome') = ''
    or ei_partants_internal.norm(event->>'prix') = ''
    or nullif(btrim(event->>'source_description'),'') is null
    or coalesce(race_date,'') !~ '^\d{4}-\d{2}-\d{2}$'
    or not pg_input_is_valid(race_date,'date')
    or coalesce(supplied,'') !~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}(:?\d{2})?)$'
    or not pg_input_is_valid(supplied,'timestamp with time zone')
    or ei_partants_internal.protected(event) then
    return false;
  end if;
  return race_date::date >= (checked_at at time zone 'Europe/Paris')::date
    and supplied::timestamptz > publication
    and supplied::timestamptz <= checked_at;
end;
$$;

revoke all on function ei_partants_internal.engagement_ecurie_ajoutable(jsonb,timestamptz,timestamptz)
  from public, anon, authenticated;
grant execute on function ei_partants_internal.engagement_ecurie_ajoutable(jsonb,timestamptz,timestamptz)
  to ei_partants_worker;

create or replace function ei_partants_internal.reconcile_github_run()
returns trigger language plpgsql set search_path = '' as $$
declare
  horse jsonb;
  source jsonb;
  event jsonb;
  old_event jsonb;
  original jsonb;
  working jsonb;
  written jsonb;
  comments jsonb;
  lookup text;
  publication timestamptz;
  verified timestamptz;
  matches integer;
  idx integer;
  is_final boolean;
  can_write boolean;
  new_state text;
  old_state text;
  rows_written integer;
begin
  if new.hourly_slot is null or new.editorial is null or new.roster is null
    or (old.editorial is not null and old.roster is not null) then
    return new;
  end if;
  for horse in select value from jsonb_array_elements(new.roster) order by value->>'slug' loop
    lookup := horse->>'slug';
    original := null;
    publication := null;
    select c.engagements, c.updated_at into original, publication
      from public.ei_contributions_engagements c where c.cheval_slug=lookup for update;
    source := new.editorial->'engagements'->lookup;
    if jsonb_typeof(source) is distinct from 'array' then
      continue;
    end if;
    working := coalesce(original,'[]'::jsonb);
    comments := '[]'::jsonb;
    for event in select value from jsonb_array_elements(source) where value->>'date' >= new.first_day::text loop
      verified := ei_partants_internal.github_official_verification(event, horse->>'name');
      new_state := ei_partants_internal.state(event);
      can_write := coalesce((publication is null or verified > publication) and verified <= clock_timestamp()
        and new_state in ('engage','partant-probable','declare','partant','non-partant','forfait','elimine'),false);
      select count(*), min(ord)::integer-1 into matches, idx
        from jsonb_array_elements(working) with ordinality as e(row,ord)
        where ei_partants_internal.same_race(e.row,event) or ei_partants_internal.same_race(event,e.row);
      if matches = 1 then
        old_event := working->idx;
        old_state := ei_partants_internal.state(old_event);
        if old_event = event then
          continue;
        end if;
        is_final := jsonb_strip_nulls(old_event) ?| array[
          'rang','classement','resultat','arrivee','allocation_place','gains','chrono',
          'reduction_km','replay','replay_url','video_url'
        ] or coalesce(old_event->>'officiel' = 'true', false);
        if can_write and not is_final and old_state not in ('forfait','elimine','non-partant','resultat','officiel')
          and not (coalesce(array_position(array['engage','partant-probable','declare','partant'],old_state),0)
            > coalesce(array_position(array['engage','partant-probable','declare','partant'],new_state),4))
          and not (new_state='non-partant' and old_state not in ('declare','partant'))
          and not exists (
            select 1 from jsonb_array_elements(case when jsonb_typeof(old_event->'partants')='array'
              then old_event->'partants' else '[]'::jsonb end) p
            where not exists (select 1 from jsonb_array_elements(event->'partants') q
              where q->>'numero'=p->>'numero'
                and ei_partants_internal.norm(q->>'cheval')=ei_partants_internal.norm(p->>'cheval'))
          ) then
          event := old_event || (select coalesce(jsonb_object_agg(k,v),'{}'::jsonb)
            from jsonb_each(event) x(k,v) where k in (
              'statut','heure','heure_source','course','reunion','numero_course','numero','id_course_pmu',
              'corde','driver','jockey','entraineur','ferrure','source_pmu','partants_source',
              'verification_pmu_le','non_partant_source','non_partant_verifie_le',
              'source_officielle','verification_officielle_le','source_cheval'
            ) and v not in ('null'::jsonb,'""'::jsonb)
              and (k <> 'course' or coalesce(old_event->>'course','') !~ '^R[0-9]+C[0-9]+$'
                or event->>'course' ~ '^R[0-9]+C[0-9]+$')) || jsonb_strip_nulls(jsonb_build_object(
            'driver', ei_partants_internal.person(event->>'driver',old_event->>'driver'),
            'jockey', ei_partants_internal.person(event->>'jockey',old_event->>'jockey'),
            'entraineur', ei_partants_internal.person(event->>'entraineur',old_event->>'entraineur'),
            'partants', case when jsonb_typeof(event->'partants')='array' then
              ei_partants_internal.merge_field(old_event->'partants',event->'partants') end
          ));
          if new_state not in ('declare','partant') then
            event := event - 'ferrure';
          end if;
          if new_state in ('forfait','elimine') then
            event := event - array['monte','jockey','driver'];
          end if;
          working := jsonb_set(working,array[idx::text],event);
        elsif new_state <> old_state then
          comments := comments || jsonb_build_array(jsonb_build_object(
            'date',event->>'date','prix',event->>'prix','github',new_state,'supabase',old_state,
            'motif','statut à recouper'));
        end if;
      elsif matches=0 and (
        (can_write and new_state in ('engage','partant-probable','declare','partant'))
        or (verified is null and ei_partants_internal.engagement_ecurie_ajoutable(event,publication,clock_timestamp()))
        )
        and (new_state <> 'partant-probable' or ei_partants_internal.norm(horse->>'discipline') not in ('trot','attele','monte'))
        and jsonb_array_length(working)<80
        and not exists (select 1 from jsonb_array_elements(working) e where e->>'date'=event->>'date'
          and ei_partants_internal.venue_key(e->>'hippodrome')=ei_partants_internal.venue_key(event->>'hippodrome'))
        and not exists (select 1 from jsonb_array_elements(coalesce(new.editorial->'performances'->lookup,'[]')) e
          where e->>'date'=event->>'date' and ei_partants_internal.venue_key(e->>'hippodrome')=
            ei_partants_internal.venue_key(event->>'hippodrome')) then
        if new_state not in ('declare','partant') then
          event := event - 'ferrure';
        end if;
        working := working || jsonb_build_array(event);
      elsif original is not null then
        comments := comments || jsonb_build_array(jsonb_build_object(
          'date',event->>'date','prix',event->>'prix',
          'motif',case when matches>1 then 'identité ambiguë' else 'course GitHub masquée' end));
      end if;
    end loop;
    if working is distinct from coalesce(original,'[]'::jsonb) then
      if original is null then
        -- Le premier relevé doit aussi reprendre les autres courses déjà visibles.
        if jsonb_array_length(source)>80 then
          insert into ei_partants_internal.reconciliation(run_id,cheval_slug,anomalies)
          values(new.id,lookup,'[{"motif":"historique trop long pour créer une surcharge complète"}]');
          continue;
        end if;
        select coalesce(jsonb_agg(case
            when e->>'date'>=(now() at time zone 'Europe/Paris')::date::text then
              (case when coalesce(e->>'statut','engage') in ('declare','partant') then e else e-'ferrure' end)
              - (case when e->>'statut' in ('forfait','elimine')
                then array['monte','jockey','driver'] else array[]::text[] end)
            else e end order by ord),'[]'::jsonb)
          into working from jsonb_array_elements(source) with ordinality as x(e,ord);
        insert into public.ei_contributions_engagements(cheval_slug,engagements)
          values(lookup,working) on conflict (cheval_slug) do nothing;
        get diagnostics rows_written = row_count;
        if rows_written=0 then
          insert into ei_partants_internal.reconciliation(run_id,cheval_slug,anomalies)
          values(new.id,lookup,'[{"motif":"création concurrente, nouvelle comparaison au prochain cycle"}]');
          continue;
        end if;
      else
        update public.ei_contributions_engagements set engagements=working where cheval_slug=lookup;
      end if;
      select c.engagements into strict written from public.ei_contributions_engagements c
        where c.cheval_slug=lookup;
      if written is distinct from working then
        raise exception 'Relecture des engagements différente pour %',lookup;
      end if;
    end if;
    if written is not null or comments <> '[]'::jsonb then
      insert into ei_partants_internal.reconciliation(run_id,cheval_slug,anomalies,before_events,after_events)
      values(new.id,lookup,comments,case when written is not null then original end,written);
    end if;
    written := null;
  end loop;
  return new;
end;
$$;
