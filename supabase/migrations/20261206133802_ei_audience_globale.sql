create table ei_internal.audience_pages (
 jour date not null, rubrique text not null check(rubrique in ('accueil','avent','bd','chevaux','partants','podiums','actualites','histoire','contact','autres')),
 connecte boolean not null, vues bigint not null default 0 check(vues>=0),
 primary key(jour,rubrique,connecte)
);
create table ei_internal.audience_visites (
 jour date not null, visiteur uuid not null, visite uuid not null, connecte boolean not null,
 primary key(jour,visiteur,visite,connecte)
);
alter table ei_internal.audience_pages enable row level security;
alter table ei_internal.audience_visites enable row level security;
revoke all on ei_internal.audience_pages,ei_internal.audience_visites from public,anon,authenticated;
create function ei_internal.audience_record(p_rubrique text,p_connecte boolean,p_visiteur uuid,p_visite uuid,p_vue boolean) returns void language plpgsql security definer set search_path='' as $fn$
declare j date := (now() at time zone 'Europe/Paris')::date;
begin
 if p_rubrique is null or p_rubrique not in ('accueil','avent','bd','chevaux','partants','podiums','actualites','histoire','contact','autres') or p_connecte is null or p_vue is null or (p_visiteur is null)<>(p_visite is null) then raise exception 'invalid audience event'; end if;
 if p_vue then insert into ei_internal.audience_pages(jour,rubrique,connecte,vues) values(j,p_rubrique,p_connecte,1)
 on conflict(jour,rubrique,connecte) do update set vues=ei_internal.audience_pages.vues+1; end if;
 if p_visiteur is not null then insert into ei_internal.audience_visites values(j,p_visiteur,p_visite,p_connecte) on conflict do nothing; end if;
end $fn$;
revoke all on function ei_internal.audience_record(text,boolean,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function ei_internal.audience_record(text,boolean,uuid,uuid,boolean) to anon,authenticated;
create function public.ei_audience_record(p_rubrique text,p_connecte boolean,p_visiteur uuid default null,p_visite uuid default null,p_vue boolean default true) returns void language sql security invoker set search_path='' begin atomic select ei_internal.audience_record(p_rubrique,p_connecte,p_visiteur,p_visite,p_vue); end;
revoke all on function public.ei_audience_record(text,boolean,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.ei_audience_record(text,boolean,uuid,uuid,boolean) to anon,authenticated;
create function ei_internal.audience_stats(p_periode text) returns jsonb language plpgsql stable security definer set search_path='' as $fn$
declare j date := (now() at time zone 'Europe/Paris')::date; debut date; fin date; resultat jsonb;
begin
 if auth.uid() is null or not public.est_administrateur() or not exists(select 1 from public.associes a where a.user_id=auth.uid() and a.actif and a.administrateur) then raise exception 'forbidden' using errcode='42501';end if;
 fin:=j; debut:=case p_periode when 'today' then j when 'yesterday' then j-1 when '7d' then j-6 when '30d' then j-29 when 'all' then date '2026-12-06' else null end;
 if debut is null then raise exception 'invalid period'; end if;
 if p_periode='yesterday' then fin:=j-1;end if;
 select jsonb_build_object(
 'vues',coalesce(sum(vues),0),'vues_non_connectees',coalesce(sum(vues) filter(where not connecte),0),
 'rubriques',coalesce((select jsonb_object_agg(rubrique,n) from (select rubrique,sum(vues) n from ei_internal.audience_pages where jour between debut and fin group by rubrique) z),'{}'::jsonb),
 'uniques',(select count(distinct visiteur) from ei_internal.audience_visites where jour between greatest(debut,j-89) and fin),
 'uniques_non_connectes',(select count(distinct visiteur) from ei_internal.audience_visites where jour between greatest(debut,j-89) and fin and not connecte),
 'visites',(select count(distinct visite) from ei_internal.audience_visites where jour between greatest(debut,j-89) and fin),
 'debut_uniques',greatest(debut,j-89),'debut',debut,'fin',fin) into resultat
 from ei_internal.audience_pages where jour between debut and fin;
 return resultat;
end $fn$;
revoke all on function ei_internal.audience_stats(text) from public,anon,authenticated;
grant execute on function ei_internal.audience_stats(text) to authenticated;
create function public.ei_admin_audience_stats(p_periode text default 'today') returns jsonb language sql stable security invoker set search_path='' begin atomic select ei_internal.audience_stats(p_periode); end;
revoke all on function public.ei_admin_audience_stats(text) from public,anon,authenticated;
grant execute on function public.ei_admin_audience_stats(text) to authenticated;
select cron.schedule('ei_audience_retention_90d','45 3 * * *',$cron$delete from ei_internal.audience_visites where jour < (now() at time zone 'Europe/Paris')::date-89;$cron$);
