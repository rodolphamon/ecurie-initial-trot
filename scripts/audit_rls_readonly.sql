-- Real RLS checks with current representative accounts. No user data output,
-- account mutation, login, notification or auth session is created.
begin transaction read only;
do $audit$
declare sample record; checked integer:=0;
begin
 for sample in
  (select distinct on(type_compte) user_id,type_compte,actif from public.associes
   where actif and not administrateur and type_compte in ('exterieur','presse','associe') order by type_compte,user_id)
  union all
  (select user_id,type_compte,actif from public.associes where not actif and not administrateur order by user_id limit 1)
 loop
  perform set_config('request.jwt.claims',jsonb_build_object('sub',sample.user_id,'role','authenticated')::text,true);
  perform set_config('role','authenticated',true);
  if sample.type_compte in ('exterieur','presse') or not sample.actif then
   if exists(select 1 from public.actualites_chevaux_privees) then raise exception 'Private horse news visible to disallowed role';end if;
   if exists(select 1 from public.actualites_generales_privees) then raise exception 'Private general news visible to disallowed role';end if;
   if exists(select 1 from public.associes where user_id<>sample.user_id) then raise exception 'Another account visible to disallowed role';end if;
  elsif sample.type_compte='associe' then
   if exists(select 1 from public.actualites_chevaux_privees a where not exists(
    select 1 from public.participations_chevaux p where p.user_id=sample.user_id and p.cheval_slug=a.cheval_slug
   )) then raise exception 'Another horse private news visible';end if;
  end if;
  perform set_config('role','postgres',true);
  checked:=checked+1;
 end loop;
 if checked<3 then raise exception 'Insufficient representative RLS coverage';end if;
end;
$audit$;
select 'PASS: current associate, external, press and inactive-account policies; read-only transaction' as result;
rollback;
