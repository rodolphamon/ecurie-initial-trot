-- Référentiel généré depuis supabase/functions/_shared/hippodromes.json.
-- Les clés déjà réservées ne sont jamais réécrites ou effacées.
-- Refuser un changement qui modifierait une réservation historique.
do $guard$
begin
 if exists (
   with aliases(alias,canonical) as (values ('cagnessurmer','cagnessurmer'),
      ('cagnes','cagnessurmer'),
      ('cagnesmer','cagnessurmer'),
      ('hippodromedecagnesmer','cagnessurmer'),
      ('hippodromedecagnessurmer','cagnessurmer'),
      ('bordeauxlebouscat','bordeaux'),
      ('bordeaux','bordeaux'),
      ('bordeauxbouscat','bordeaux'),
      ('lebouscat','bordeaux'),
      ('hippodromedubouscat','bordeaux'),
      ('longchamp','longchamp'),
      ('parislongchamp','longchamp'),
      ('clairefontaine','clairefontaine'),
      ('deauvilleclairefontaine','clairefontaine'),
      ('royanlapalmyre','royanlapalmyre'),
      ('royanatlantique','royanlapalmyre'),
      ('lacepiere','toulouse'),
      ('toulouse','toulouse'),
      ('toulouselacepiere','toulouse'),
      ('vincennes','vincennes'),
      ('parisvincennes','vincennes'))
   select 1 from ei_internal.result_delivery_claims c
   join aliases a on a.alias=split_part(c.event_key,'|',3)
   where a.alias<>a.canonical
 ) then raise exception 'Une clé de livraison historique serait modifiée : migration de compatibilité requise'; end if;
end;
$guard$;
create or replace function ei_internal.result_venue(value text) returns text
language sql immutable set search_path = '' as $$
 with n as (
   select regexp_replace(translate(lower(coalesce(value,'')), 'àâäéèêëîïôöùûüç', 'aaaeeeeiioouuuc'), '[^a-z0-9]', '', 'g') as v
 ), aliases(alias,canonical) as (values ('cagnessurmer','cagnessurmer'),
      ('cagnes','cagnessurmer'),
      ('cagnesmer','cagnessurmer'),
      ('hippodromedecagnesmer','cagnessurmer'),
      ('hippodromedecagnessurmer','cagnessurmer'),
      ('bordeauxlebouscat','bordeaux'),
      ('bordeaux','bordeaux'),
      ('bordeauxbouscat','bordeaux'),
      ('lebouscat','bordeaux'),
      ('hippodromedubouscat','bordeaux'),
      ('longchamp','longchamp'),
      ('parislongchamp','longchamp'),
      ('clairefontaine','clairefontaine'),
      ('deauvilleclairefontaine','clairefontaine'),
      ('royanlapalmyre','royanlapalmyre'),
      ('royanatlantique','royanlapalmyre'),
      ('lacepiere','toulouse'),
      ('toulouse','toulouse'),
      ('toulouselacepiere','toulouse'),
      ('vincennes','vincennes'),
      ('parisvincennes','vincennes'))
 select coalesce((select a.canonical from aliases a where a.alias=n.v),n.v) from n;
$$;
-- Permissions existantes conservées ; pas d'élargissement d'accès.
do $test$
begin
 if ei_internal.result_venue('Cagnes/Mer')<>ei_internal.result_venue('Cagnes-sur-Mer')
 or ei_internal.result_venue('Bordeaux-Le Bouscat')<>'bordeaux'
 or ei_internal.result_venue('Lyon La Soie')=ei_internal.result_venue('Lyon Parilly')
 or ei_internal.result_venue('Deauville Clairefontaine')=ei_internal.result_venue('Deauville')
 then raise exception 'Test identité hippodrome échoué'; end if;
end;
$test$;
