-- Éviter la perte silencieuse du départ horaire quand tick détient le verrou.
-- Les droits, les statuts et l'identité des courses restent inchangés.
CREATE OR REPLACE FUNCTION ei_partants_internal.start(first_day date DEFAULT NULL::date, days integer DEFAULT 4)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
 SET lock_timeout TO '45s'
AS $function$
declare
  created uuid;
  slot timestamptz := case when first_day is null then date_trunc('hour',clock_timestamp()) end;
  day date := coalesce(first_day,(clock_timestamp() at time zone 'Europe/Paris')::date);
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
  union all values (created,'catalogue','chevaux.json',null::date), (created,'editorial','editorial.json',null::date);
  return created;
end;
$function$
