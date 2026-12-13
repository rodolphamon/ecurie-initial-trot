-- Écriture limitée aux cumuls absolus et aux records officiels récents,
-- exclusivement pendant un cycle réservé du superviseur.
create function ei_github_watchdog.replicate_trot_metrics(p_lease uuid, p_horses jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  horse record;
  verified timestamptz;
  amount bigint;
  mark text;
  link text;
  affected int;
  gains_count int := 0;
  records_count int := 0;
  reference constant text := '^https://(www\.)?letrot\.com/(index\.php/)?stats/chevaux/[A-Za-z0-9._%~-]+/[A-Za-z0-9._~-]+/courses/?$';
begin
  if not exists (
    select 1 from ei_github_watchdog.control
    where singleton and lease=p_lease and lease_until>clock_timestamp()
  ) then raise exception 'Cycle superviseur expiré'; end if;
  if jsonb_typeof(p_horses) is distinct from 'object' or octet_length(p_horses::text)>150000
    or (select count(*) from jsonb_object_keys(p_horses))>120
  then raise exception 'Catalogue trot invalide'; end if;

  for horse in select key as slug,value as info from jsonb_each(p_horses) order by key loop
    if horse.slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(horse.slug)>100
      or exists (select 1 from public.ei_effectif_gestion e where e.cheval_slug=horse.slug
                 and (not e.actif or lower(e.discipline)<>'trot')) then
      continue;
    end if;
    link := horse.info->>'gains_source_url';
    mark := horse.info->>'gains_verified_at';
    if horse.info->>'gains_source'='LeTROT - Gains Totaux' and length(link)<=500 and link~reference
      and horse.info->>'gains' ~ '^[0-9]{1,8}$'
      and mark ~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$'
      and pg_input_is_valid(mark,'timestamp with time zone') then
      verified := mark::timestamptz;
      amount := (horse.info->>'gains')::bigint;
      if verified between now()-interval '3 days' and now()+interval '30 seconds' and amount<=20000000 then
        insert into public.ei_contributions_gains as existing(cheval_slug,gains,source_url,updated_at)
        values(horse.slug,amount,link,verified)
        on conflict(cheval_slug) do update set gains=excluded.gains,source_url=excluded.source_url,updated_at=excluded.updated_at
        where excluded.updated_at>existing.updated_at and excluded.gains>existing.gains;
        get diagnostics affected=row_count;
        gains_count := gains_count+affected;
      end if;
    end if;

    link := horse.info->>'record_source_url';
    mark := horse.info->>'record_verified_at';
    if length(link)<=500 and link~reference and horse.info->>'record' ~ '^[12]''[0-5]\d"\d$'
      and mark ~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$'
      and pg_input_is_valid(mark,'timestamp with time zone') then
      verified := mark::timestamptz;
      if verified between now()-interval '3 days' and now()+interval '30 seconds' then
        insert into public.ei_contributions_records as existing(cheval_slug,chrono,source_url,updated_at)
        values(horse.slug,horse.info->>'record',link,verified)
        on conflict(cheval_slug) do update set chrono=excluded.chrono,source_url=excluded.source_url,updated_at=excluded.updated_at
        where excluded.updated_at>existing.updated_at
          and regexp_replace(excluded.chrono,'[^0-9]','','g')::integer
            < case when existing.chrono ~ '^\d{1,2}''[0-5]\d"\d$'
              then regexp_replace(existing.chrono,'[^0-9]','','g')::integer else 0 end;
        get diagnostics affected=row_count;
        records_count := records_count+affected;
      end if;
    end if;
  end loop;
  return jsonb_build_object('gains',gains_count,'records',records_count);
end;
$$;

create function public.ei_watchdog_publish_trot_metrics(p_lease uuid, p_horses jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select ei_github_watchdog.replicate_trot_metrics(p_lease,p_horses);
$$;

revoke all on function ei_github_watchdog.replicate_trot_metrics(uuid,jsonb),
  public.ei_watchdog_publish_trot_metrics(uuid,jsonb) from public,anon,authenticated;
grant usage on schema ei_github_watchdog to service_role;
grant execute on function ei_github_watchdog.replicate_trot_metrics(uuid,jsonb),
  public.ei_watchdog_publish_trot_metrics(uuid,jsonb) to service_role;
