-- Réparer les surcharges Supabase à partir du relevé GitHub du cycle PMU.
-- Le journal préserve les images exactes avant et après chaque écriture.
create table ei_partants_internal.reconciliation (
  run_id uuid not null references ei_partants_internal.runs on delete cascade,
  cheval_slug text not null,
  checked_at timestamptz not null default clock_timestamp(),
  anomalies jsonb not null,
  before_events jsonb,
  after_events jsonb,
  primary key (run_id, cheval_slug)
);
revoke all on ei_partants_internal.reconciliation from public, anon, authenticated;
grant select, insert on ei_partants_internal.reconciliation to ei_partants_worker;
grant select (updated_at) on public.ei_contributions_engagements to ei_partants_worker;

create function ei_partants_internal.github_pmu_verification(event jsonb, horse_name text)
returns timestamptz language plpgsql immutable set search_path = '' as $$
declare
  checked text := event->>'verification_pmu_le';
begin
  if coalesce(event->>'source_pmu', '') !~
    '^https://(offline|online)\.turfinfo\.api\.pmu\.fr/rest/client/[0-9]+/programme/[0-9]{8}/R[0-9]+/C[0-9]+/participants$'
    or coalesce(event->>'course', '') !~ '^R[0-9]+C[0-9]+$'
    or coalesce(checked, '') !~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}(:?\d{2})?)$'
    or not pg_input_is_valid(checked, 'timestamp with time zone')
    or jsonb_typeof(event->'partants') is distinct from 'array' then
    return null;
  end if;
  if (select count(*) from jsonb_array_elements(event->'partants') p
      where ei_partants_internal.norm(p->>'cheval') = ei_partants_internal.norm(horse_name)
        and p->>'numero' = event->>'numero') <> 1 then
    return null;
  end if;
  return checked::timestamptz;
end;
$$;

create function ei_partants_internal.reconcile_github_run()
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
    if original is null or jsonb_typeof(source) is distinct from 'array' then
      continue;
    end if;
    working := original;
    comments := '[]'::jsonb;
    for event in select value from jsonb_array_elements(source) where value->>'date' >= new.first_day::text loop
      verified := ei_partants_internal.github_pmu_verification(event, horse->>'name');
      new_state := ei_partants_internal.state(event);
      can_write := coalesce(verified > publication and verified <= clock_timestamp()
        and new_state in ('declare', 'partant', 'non-partant'), false);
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
          and not (old_state='partant' and new_state='declare')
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
              'verification_pmu_le','non_partant_source','non_partant_verifie_le'
            ) and v not in ('null'::jsonb,'""'::jsonb)) || jsonb_strip_nulls(jsonb_build_object(
            'driver', ei_partants_internal.person(event->>'driver',old_event->>'driver'),
            'jockey', ei_partants_internal.person(event->>'jockey',old_event->>'jockey'),
            'entraineur', ei_partants_internal.person(event->>'entraineur',old_event->>'entraineur'),
            'partants', ei_partants_internal.merge_field(old_event->'partants',event->'partants')
          ));
          if new_state='non-partant' then
            event := event - 'ferrure';
          end if;
          working := jsonb_set(working,array[idx::text],event);
        elsif new_state <> old_state then
          comments := comments || jsonb_build_array(jsonb_build_object(
            'date',event->>'date','prix',event->>'prix','github',new_state,'supabase',old_state,
            'motif','statut à recouper'));
        end if;
      elsif matches=0 and can_write and new_state='partant' and jsonb_array_length(working)<80
        and not exists (select 1 from jsonb_array_elements(working) e where e->>'date'=event->>'date'
          and ei_partants_internal.venue_key(e->>'hippodrome')=ei_partants_internal.venue_key(event->>'hippodrome'))
        and not exists (select 1 from jsonb_array_elements(coalesce(new.editorial->'performances'->lookup,'[]')) e
          where e->>'date'=event->>'date' and ei_partants_internal.venue_key(e->>'hippodrome')=
            ei_partants_internal.venue_key(event->>'hippodrome')) then
        working := working || jsonb_build_array(event);
      else
        comments := comments || jsonb_build_array(jsonb_build_object(
          'date',event->>'date','prix',event->>'prix',
          'motif',case when matches>1 then 'identité ambiguë' else 'course GitHub masquée' end));
      end if;
    end loop;
    if working is distinct from original then
      update public.ei_contributions_engagements set engagements=working where cheval_slug=lookup;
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

revoke all on function ei_partants_internal.github_pmu_verification(jsonb,text) from public, anon, authenticated;
revoke all on function ei_partants_internal.reconcile_github_run() from public, anon, authenticated;
grant execute on function ei_partants_internal.github_pmu_verification(jsonb,text) to ei_partants_worker;
grant execute on function ei_partants_internal.reconcile_github_run() to ei_partants_worker;
create trigger ei_partants_reconcile_github
after update of editorial, roster on ei_partants_internal.runs
for each row execute function ei_partants_internal.reconcile_github_run();

CREATE OR REPLACE FUNCTION ei_partants_internal.start(first_day date DEFAULT NULL::date, days integer DEFAULT 4)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
 SET lock_timeout TO '45s'
AS $function$
declare
  created uuid;
  slot timestamptz := case when first_day is null then date_trunc('hour',clock_timestamp()) end;
  paris_time timestamp := clock_timestamp() at time zone 'Europe/Paris';
  day date := coalesce(first_day,paris_time::date);
begin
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
$function$
