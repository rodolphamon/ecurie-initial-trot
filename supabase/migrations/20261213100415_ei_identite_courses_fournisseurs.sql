-- Même référentiel que supabase/functions/_shared/hippodromes.json.
create or replace function ei_partants_internal.venue_key(value text)
returns text language sql immutable set search_path = '' as $$
  with normalized as (select ei_partants_internal.norm(value) as label),
  aliases(alias, canonical) as (values ('cagnessurmer','cagnes sur mer'),
      ('cagnes','cagnes sur mer'),
      ('cagnesmer','cagnes sur mer'),
      ('hippodromedecagnesmer','cagnes sur mer'),
      ('hippodromedecagnessurmer','cagnes sur mer'),
      ('bordeauxlebouscat','bordeaux'),
      ('bordeaux','bordeaux'),
      ('bordeauxbouscat','bordeaux'),
      ('lebouscat','bordeaux'),
      ('hippodromedubouscat','bordeaux'),
      ('longchamp','longchamp'),
      ('parislongchamp','longchamp'),
      ('clairefontaine','clairefontaine'),
      ('deauvilleclairefontaine','clairefontaine'),
      ('royanlapalmyre','royan la palmyre'),
      ('royanatlantique','royan la palmyre'),
      ('lacepiere','la cepiere'),
      ('toulouse','la cepiere'),
      ('toulouselacepiere','la cepiere'),
      ('vincennes','vincennes'),
      ('parisvincennes','vincennes'))
  select coalesce(a.canonical,n.label) from normalized n
  left join aliases a on a.alias=replace(n.label,' ','');
$$;

create function ei_partants_internal.course_number(e jsonb)
returns integer language sql immutable set search_path = '' as $$
  select coalesce(ei_partants_internal.nr(substring(btrim(e->>'course') from '(?i)^(?:R[0-9]+)?C([0-9]+)$')),
                  ei_partants_internal.nr(e->>'numero_course'));
$$;

create function ei_partants_internal.course_discipline(value text)
returns text language sql immutable set search_path = '' as $$
  with d as (select regexp_replace(ei_partants_internal.norm(value),'^(trot|galop) ','') as value)
  select case when value in ('haie','haies','steeple chase','steeplechase','steeple','cross','cross country')
                then 'obstacle'
              when value in ('attele','monte','plat','obstacle','trot','galop') then value
              else '' end
  from d;
$$;

create or replace function ei_partants_internal.same_race(a jsonb,b jsonb)
returns boolean language sql immutable set search_path = '' as $$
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
      base1=base2 and (g1=g2 or ((g1='' or g2='') and (c1 is not null and c2 is not null or match)))
      else c1 is not null and c2 is not null or match end,false)
  from title cross join ids;
$$;

revoke all on function ei_partants_internal.course_number(jsonb),ei_partants_internal.course_discipline(text) from public;
grant execute on function ei_partants_internal.course_number(jsonb),ei_partants_internal.course_discipline(text) to ei_partants_worker;

do $test$
declare
  entry jsonb := '{"date":"2026-12-13","hippodrome":"Cherbourg","course":"R9C3","type":"Attelé","prix":"Prix Une Tempête Dans Ma Tête","numero":11}';
  pmu jsonb := entry || '{"course":"R10C3","prix":"PRIX UNE TEMPETE DANS MA TETE (GR A)"}';
begin
  if not ei_partants_internal.same_race(entry,pmu)
    or ei_partants_internal.same_race(entry,pmu || '{"course":"R10C4"}')
    or ei_partants_internal.same_race(entry,pmu || '{"type":"Monté"}')
    or ei_partants_internal.same_race(entry,pmu || '{"hippodrome":"Caen"}')
    or ei_partants_internal.same_race(entry || '{"prix":"Prix Une Tempête Dans Ma Tête (GR B)"}',pmu)
    or ei_partants_internal.venue_key('Hippodrome de Cagnes/Mer')<>ei_partants_internal.venue_key('Cagnes-sur-Mer')
    or ei_partants_internal.venue_key('Bordeaux')<>ei_partants_internal.venue_key('Bordeaux-Le Bouscat')
  then raise exception 'Échec des contrôles d’identité des courses'; end if;
end;
$test$;
