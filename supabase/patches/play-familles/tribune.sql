-- Apply after the age and guardian relationships of existing writers have been verified.
-- Trusted staff provision verified adults and family links. No client may create its own link.
create schema if not exists ei_family;
revoke all on schema ei_family from public, anon, authenticated;
create table ei_family.adults (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table ei_family.children (
  user_id uuid primary key references auth.users(id) on delete cascade,
  guardian_id uuid not null references ei_family.adults(user_id) on delete cascade,
  enabled boolean not null default false,
  reminder_seen boolean not null default false,
  check (user_id <> guardian_id)
);
alter table ei_family.adults enable row level security;
alter table ei_family.children enable row level security;
revoke all on ei_family.adults, ei_family.children from public, anon, authenticated;

create function public.ei_tribune_ecriture() returns boolean
language sql stable security definer set search_path='' as $$
 select case when exists(select 1 from ei_family.children where user_id=auth.uid())
 then exists(select 1 from ei_family.children c join public.associes a on a.user_id=c.guardian_id
             where c.user_id=auth.uid() and c.enabled and c.reminder_seen and a.actif)
 else exists(select 1 from ei_family.adults where user_id=auth.uid()) end;
$$;
create function public.ei_tribune_famille() returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('writing',public.ei_tribune_ecriture(),
 'needs_reminder',exists(select 1 from ei_family.children where user_id=auth.uid() and enabled and not reminder_seen),
 'children',coalesce((select jsonb_agg(jsonb_build_object('id',c.user_id,'name',a.nom_affiche,'enabled',c.enabled) order by a.nom_affiche,c.user_id)
  from ei_family.children c join public.associes a on a.user_id=c.user_id
  join public.associes adult on adult.user_id=c.guardian_id and adult.actif
  where c.guardian_id=auth.uid() and not exists(select 1 from ei_family.children where user_id=auth.uid())), '[]'::jsonb));
$$;
create function public.ei_tribune_autoriser(enfant uuid, activer boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
 update ei_family.children set enabled=activer,
 reminder_seen=case when activer and enabled then reminder_seen else false end
 where user_id=enfant and guardian_id=auth.uid()
 and exists(select 1 from public.associes a where a.user_id=auth.uid() and a.actif)
 and not exists(select 1 from ei_family.children where user_id=auth.uid());
 if not found then raise exception 'Autorisation indisponible' using errcode='42501'; end if;
end;
$$;
create function public.ei_tribune_rappel_lu() returns void
language plpgsql security definer set search_path='' as $$
begin
 update ei_family.children set reminder_seen=true where user_id=auth.uid() and enabled;
 if not found then raise exception 'Autorisation requise' using errcode='42501'; end if;
end;
$$;
revoke all on function public.ei_tribune_ecriture(),public.ei_tribune_famille(),public.ei_tribune_autoriser(uuid,boolean),public.ei_tribune_rappel_lu() from public,anon;
grant execute on function public.ei_tribune_ecriture(),public.ei_tribune_famille(),public.ei_tribune_autoriser(uuid,boolean),public.ei_tribune_rappel_lu() to authenticated;

create policy family_post_insert on public.publications as restrictive for insert to authenticated with check((select public.ei_tribune_ecriture()));
create policy family_post_update on public.publications as restrictive for update to authenticated using((select public.ei_tribune_ecriture())) with check((select public.ei_tribune_ecriture()));
create policy family_comment_insert on public.commentaires as restrictive for insert to authenticated with check((select public.ei_tribune_ecriture()));
create policy family_comment_update on public.commentaires as restrictive for update to authenticated using((select public.ei_tribune_ecriture())) with check((select public.ei_tribune_ecriture()));
create policy family_photo_insert on storage.objects as restrictive for insert to authenticated with check(bucket_id<>'ei-tribune-photos' or (select public.ei_tribune_ecriture()));
create policy family_photo_update on storage.objects as restrictive for update to authenticated using(bucket_id<>'ei-tribune-photos' or (select public.ei_tribune_ecriture())) with check(bucket_id<>'ei-tribune-photos' or (select public.ei_tribune_ecriture()));
create policy family_reaction_insert on public.ei_private_news_reactions as restrictive for insert to authenticated with check((tribune_post_id is null and tribune_comment_id is null) or (select public.ei_tribune_ecriture()));
