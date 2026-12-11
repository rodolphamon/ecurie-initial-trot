-- Rétablir les droits d'écriture service_role observés avant la réparation.
-- Aucun droit de lecture, droit utilisateur ou donnée n'est supprimé.
revoke insert (cheval_slug, engagements)
  on public.ei_contributions_engagements from service_role;
revoke update (engagements, updated_at)
  on public.ei_contributions_engagements from service_role;

create or replace function public.ei_horodater_contribution()
returns trigger language plpgsql set search_path to '' as $$
begin
  new.updated_at := now();
  if current_user <> 'ei_partants_worker' then
    new.auteur_id := (select auth.uid());
  end if;
  return new;
end;
$$;
