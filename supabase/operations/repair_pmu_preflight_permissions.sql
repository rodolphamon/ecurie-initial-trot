-- Le précontrôle PMU de push-dispatch utilise le rôle serveur service_role.
-- SELECT était autorisé, mais ses INSERT/PATCH recevaient HTTP 403.
-- Autoriser uniquement les colonnes utilisées par ce code, sans DELETE,
-- modification du cheval/auteur, droit client ou changement de politique RLS.
-- Comme le robot SQL, le précontrôle serveur conserve l'auteur de la saisie.
create or replace function public.ei_horodater_contribution()
returns trigger language plpgsql set search_path to '' as $$
begin
  new.updated_at := now();
  if current_user not in ('ei_partants_worker', 'service_role') then
    new.auteur_id := (select auth.uid());
  end if;
  return new;
end;
$$;

grant insert (cheval_slug, engagements)
  on public.ei_contributions_engagements to service_role;
grant update (engagements, updated_at)
  on public.ei_contributions_engagements to service_role;
