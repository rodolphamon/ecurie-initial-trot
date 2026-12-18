-- Conservation des preuves Push et validation des références Geny publiées.
CREATE OR REPLACE FUNCTION ei_partants_internal.github_official_verification(event jsonb, horse_name text)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  checked text := event->>'verification_officielle_le';
  url text := event->>'source_officielle';
  pmu_stamp timestamptz := ei_partants_internal.github_pmu_verification(event,horse_name);
begin
  if pmu_stamp is not null then
    return pmu_stamp;
  end if;
  if coalesce(event->>'date','') !~ '^\d{4}-\d{2}-\d{2}$'
    or ei_partants_internal.venue_key(event->>'hippodrome') = ''
    or ei_partants_internal.norm(event->>'prix') = ''
    or ei_partants_internal.norm(horse_name) = ''
    or ei_partants_internal.norm(event->>'source_cheval') <> ei_partants_internal.norm(horse_name)
    or coalesce(checked, '') !~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}(:?\d{2})?)$'
    or not pg_input_is_valid(checked,'timestamp with time zone') then
    return null;
  end if;
  if coalesce(url,'') ~ '^https://www\.letrot\.com/courses/\d{4}-\d{2}-\d{2}/\d+/\d+$' then
    if split_part(url,'/',5) is distinct from event->>'date'
      or split_part(url,'/',7) is distinct from event->>'numero_course' then
      return null;
    end if;
  elsif coalesce(url,'') ~ '^https://www\.geny\.com/course/[1-9][0-9]*-\d{4}-\d{2}-\d{2}-[a-z0-9-]+/partants-pronostics(\?orga=PMH)?$' then
    if substring(url from '/course/([0-9]+)-') is distinct from event->>'id_course_geny'
      or substring(url from '/course/[0-9]+-(\d{4}-\d{2}-\d{2})-') is distinct from event->>'date'
      or coalesce(event->>'numero_course','') !~ '^[1-9][0-9]?$' then
      return null;
    end if;
  elsif coalesce(url,'') !~ '^https://www\.france-galop\.com/fr/course/detail/\d{4}/[PO]/[A-Za-z0-9]+$' then
    return null;
  end if;
  if ei_partants_internal.state(event) in ('partant','non-partant') then
    if jsonb_typeof(event->'partants') is distinct from 'array' then
      return null;
    end if;
    if (select count(*) from jsonb_array_elements(event->'partants') p
        where ei_partants_internal.norm(p->>'cheval')=ei_partants_internal.norm(horse_name)
          and p->>'numero'=event->>'numero') <> 1 then
      return null;
    end if;
  end if;
  return checked::timestamptz;
end;
$function$;

CREATE OR REPLACE FUNCTION ei_partants_internal.reconcile_github_run()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
              'source_officielle','verification_officielle_le','source_cheval',
              'id_course_geny','course_geny','prix_geny','hippodrome_geny'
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
          'motif',case when matches>1 then 'identité ambiguë' else 'course GitHub absente de Supabase' end));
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
$function$;

create table if not exists ei_internal.push_cycles (
  id uuid primary key,
  started_at timestamptz not null,
  finished_at timestamptz not null,
  status text not null check (status in ('success','partial','failure')),
  report jsonb not null
);
alter table ei_internal.push_cycles enable row level security;
revoke all on ei_internal.push_cycles from public, anon, authenticated;
grant usage on schema ei_internal to service_role;
grant insert, select on ei_internal.push_cycles to service_role;
create index if not exists ei_push_cycles_finished on ei_internal.push_cycles(finished_at desc);

create or replace function public.ei_record_push_cycle(
  p_cycle uuid, p_started timestamptz, p_finished timestamptz, p_status text, p_counts jsonb
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  overdue integer;
  created integer;
  delivered jsonb;
  channels jsonb;
  report jsonb;
  status text := p_status;
begin
  if p_cycle is null or p_started is null or p_finished is null or
     p_finished < p_started or p_finished-p_started>interval '5 minutes'
     or p_status not in ('success','partial','failure') or jsonb_typeof(p_counts) is distinct from 'object' then
    raise exception 'Rapport Push invalide';
  end if;
  select count(*) into overdue from public.ei_push_races r
    where r.statut='partant' and r.depart between p_finished-interval '12 hours' and p_finished-interval '15 minutes'
      and not exists (
        select 1 from public.ei_push_alerts a where a.categorie='results' and a.cheval_slug=r.cheval_slug
        and a.payload->>'official'='true' and a.payload->>'date'=r.date_course::text
        and ei_internal.result_venue(a.payload->>'hippodrome')=ei_internal.result_venue(r.hippodrome)
      );
  select count(*) into created from public.ei_push_alerts where created_at between p_started and p_finished;
  select jsonb_build_object(
    'web_accepted', (select count(*) from public.ei_push_deliveries where state='sent' and updated_at between p_started and p_finished),
    'android_accepted', (select count(*) from public.ei_native_push_deliveries where state='sent' and updated_at between p_started and p_finished)
  ) into delivered;
  select coalesce(jsonb_object_agg(channel, counts),'{}'::jsonb) into channels from (
    select channel, jsonb_build_object('accepted',count(*) filter(where accepted_at is not null),
      'received',count(*) filter(where received_at is not null),
      'shown',count(*) filter(where shown_at is not null),'errors',count(*) filter(where display_error is not null)) counts
    from (
      select r.*, case when native_device_id is not null then 'android_apk'
        when s.client_info->>'user_agent' ~* 'iphone|ipad' then 'safari_iphone'
        when s.client_info->>'user_agent' ~* 'android.*chrome|chrome.*android' then 'chrome_android'
        else 'other_web' end channel
      from public.ei_push_receipts r left join public.ei_push_subscriptions s on s.id=r.subscription_id
      where r.created_at between p_started and p_finished
    ) q group by channel
  ) proof;
  if status='success' and overdue>0 then status:='partial'; end if;
  report := p_counts || jsonb_build_object('cycle_id',p_cycle,'started_at',p_started,'finished_at',p_finished,
    'status',status,'missing_results',overdue,'notifications_created',created,
    'notifications_accepted',delivered,'receipts_for_notifications_created',channels);
  insert into ei_internal.push_cycles(id,started_at,finished_at,status,report)
    values(p_cycle,p_started,p_finished,status,report) on conflict (id) do nothing;
  return report;
end;
$$;
revoke all on function public.ei_record_push_cycle(uuid,timestamptz,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.ei_record_push_cycle(uuid,timestamptz,timestamptz,text,jsonb) to service_role;

select cron.schedule('ei_push_cycles_retention','17 4 * * *',
  $job$delete from ei_internal.push_cycles where finished_at<now()-interval '90 days'$job$);
