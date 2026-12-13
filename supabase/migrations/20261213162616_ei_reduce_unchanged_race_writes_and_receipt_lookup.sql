CREATE OR REPLACE FUNCTION public.ei_record_push_race_atomic(p_race jsonb, p_bootstrap boolean, p_heure text)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r public.ei_push_races%rowtype; old_status text; t timestamptz:=clock_timestamp(); local_date date:=(t at time zone 'Europe/Paris')::date; detail jsonb; inserted integer:=0;
begin
 r:=jsonb_populate_record(null::public.ei_push_races,p_race);
 if r.event_key is null or r.cheval_slug is null or r.date_course is null or r.statut is null then raise exception 'invalid race'; end if;
 perform pg_advisory_xact_lock(hashtextextended('ei-push-race:'||r.event_key,0));
 select statut into old_status from public.ei_push_races where event_key=r.event_key for update;
 insert into public.ei_push_races(event_key,cheval_slug,cheval_nom,date_course,hippodrome,course,statut,depart)
 values(r.event_key,r.cheval_slug,r.cheval_nom,r.date_course,r.hippodrome,r.course,r.statut,r.depart)
 on conflict(event_key) do update set cheval_slug=excluded.cheval_slug,cheval_nom=excluded.cheval_nom,date_course=excluded.date_course,hippodrome=excluded.hippodrome,course=excluded.course,statut=excluded.statut,depart=excluded.depart,updated_at=case when ei_push_races.statut is distinct from excluded.statut or ei_push_races.depart is distinct from excluded.depart then t else ei_push_races.updated_at end
 where (ei_push_races.cheval_slug,ei_push_races.cheval_nom,ei_push_races.date_course,ei_push_races.hippodrome,ei_push_races.course,ei_push_races.statut,ei_push_races.depart) is distinct from (excluded.cheval_slug,excluded.cheval_nom,excluded.date_course,excluded.hippodrome,excluded.course,excluded.statut,excluded.depart);
 if p_bootstrap or r.date_course<local_date or old_status is not distinct from r.statut then return 0; end if;
 detail:=jsonb_build_object('nom',r.cheval_nom,'hippodrome',r.hippodrome,'date',r.date_course,'heure',coalesce(p_heure,''),'course',r.course);
 if r.statut='partant' and old_status is distinct from 'partant' and (r.depart is null or r.depart>t) then
  insert into public.ei_push_alerts(id,categorie,cheval_slug,payload,expires_at)
  values('confirmed-final:'||r.event_key,'confirmed',r.cheval_slug,detail,least(t+interval '6 hours',coalesce(r.depart,t+interval '6 hours'))) on conflict(id) do nothing;
  get diagnostics inserted=row_count;
 elsif old_status='partant' and r.statut in ('np','non-partant') then
  insert into public.ei_push_alerts(id,categorie,cheval_slug,payload,expires_at)
  values('withdrawn:non-partant:'||r.event_key,'withdrawn',r.cheval_slug,detail||jsonb_build_object('statut',r.statut,'event_key',r.event_key),t+interval '12 hours') on conflict(id) do nothing;
  get diagnostics inserted=row_count;
 end if;
 return inserted;
end $function$
;
create index if not exists ei_push_receipts_alert_subscription_idx on public.ei_push_receipts (alert_id,subscription_id) where subscription_id is not null;
