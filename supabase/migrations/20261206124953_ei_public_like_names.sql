-- Expose uniquement les noms affichés, aux membres actifs autorisés.
create function ei_internal.ei_public_like_names(p_annonce_id bigint) returns table(nom_affiche text) language sql stable security definer set search_path='' as $fn$
select coalesce(nullif(btrim(a.nom_affiche),''),'Membre') from public.ei_public_news_likes l left join public.associes a on a.user_id=l.auteur_id where l.annonce_id=p_annonce_id and auth.uid() is not null and exists(select 1 from public.associes me where me.user_id=auth.uid() and me.actif and (me.administrateur or me.type_compte in ('associe','exterieur'))) order by a.nom_affiche nulls last,l.auteur_id
$fn$;
revoke all on function ei_internal.ei_public_like_names(bigint) from public,anon,authenticated;
grant execute on function ei_internal.ei_public_like_names(bigint) to authenticated;
create function public.ei_public_like_names(p_annonce_id bigint) returns table(nom_affiche text) language sql stable security invoker set search_path='' begin atomic select * from ei_internal.ei_public_like_names(p_annonce_id); end;
revoke all on function public.ei_public_like_names(bigint) from public,anon,authenticated;
grant execute on function public.ei_public_like_names(bigint) to authenticated;
