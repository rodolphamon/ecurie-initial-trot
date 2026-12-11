-- Autoriser la progression d'un partant probable du galop après confirmation officielle.
create or replace function ei_partants_internal.state(value jsonb)
returns text language sql immutable set search_path = '' as $$
  select case regexp_replace(ei_partants_internal.norm(coalesce(value->>'statut', value->>'status')), ' ', '', 'g')
    when '' then 'engage'
    when 'engagee' then 'engage'
    when 'partantprobable' then 'partant-probable'
    when 'partanteprobable' then 'partant-probable'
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

create or replace function ei_partants_internal.protected(value jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select ei_partants_internal.state(value) not in ('engage','partant-probable','declare','partant')
    or jsonb_strip_nulls(value) ?| array[
      'rang','classement','resultat','arrivee','allocation_place','gains','chrono',
      'reduction_km','reductionKilometrique','replay','replay_url','lien_replay','video_url'
    ]
    or coalesce(value->>'officiel' = 'true', false);
$$;
