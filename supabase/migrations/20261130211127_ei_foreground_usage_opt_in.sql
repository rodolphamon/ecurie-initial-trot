CREATE TABLE public.ei_usage_segments (
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 session_id uuid NOT NULL,
 segment_id uuid NOT NULL,
 seconds integer NOT NULL CHECK (seconds BETWEEN 1 AND 43200),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,segment_id)
);
CREATE INDEX ei_usage_segments_created_idx ON public.ei_usage_segments(created_at);
ALTER TABLE public.ei_usage_segments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ei_usage_segments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ei_usage_segments TO authenticated;
CREATE POLICY usage_read_own_or_admin ON public.ei_usage_segments FOR SELECT TO authenticated
 USING (user_id=(select auth.uid()) OR (select public.est_administrateur()));
CREATE POLICY usage_insert_own ON public.ei_usage_segments FOR INSERT TO authenticated
 WITH CHECK (user_id=(select auth.uid()) AND (select public.ei_lancement_autorise()));
CREATE POLICY usage_update_own ON public.ei_usage_segments FOR UPDATE TO authenticated
 USING (user_id=(select auth.uid())) WITH CHECK (user_id=(select auth.uid()) AND (select public.ei_lancement_autorise()));
CREATE POLICY usage_delete_own ON public.ei_usage_segments FOR DELETE TO authenticated USING(user_id=(select auth.uid()));

CREATE FUNCTION public.ei_record_usage(p_session uuid,p_segment uuid,p_seconds integer)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.ei_lancement_autorise() OR p_seconds IS NULL OR p_seconds<1 OR p_seconds>43200 THEN RETURN; END IF;
 INSERT INTO public.ei_usage_segments(user_id,session_id,segment_id,seconds)
 VALUES(auth.uid(),p_session,p_segment,least(p_seconds,30))
 ON CONFLICT(user_id,segment_id) DO UPDATE SET
 seconds=greatest(ei_usage_segments.seconds,least(p_seconds,43200,30+floor(extract(epoch from (now()-ei_usage_segments.created_at)))::integer)),
 updated_at=now()
 WHERE ei_usage_segments.session_id=p_session;
END; $$;
REVOKE ALL ON FUNCTION public.ei_record_usage(uuid,uuid,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ei_record_usage(uuid,uuid,integer) TO authenticated;

CREATE FUNCTION public.ei_admin_usage_summary()
RETURNS TABLE(user_id uuid,total_seconds bigint,average_seconds bigint,last_seconds bigint,session_count bigint)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF NOT public.est_administrateur() THEN RAISE EXCEPTION 'Accès interdit' USING ERRCODE='42501'; END IF;
 RETURN QUERY WITH sessions AS (
  SELECT x.user_id,x.session_id,sum(x.seconds)::bigint secs,max(x.updated_at) last_at
  FROM public.ei_usage_segments x WHERE x.created_at>=now()-interval '90 days'
  GROUP BY x.user_id,x.session_id
 ), ranked AS (
  SELECT s.*,row_number() over(partition by s.user_id order by s.last_at desc,s.session_id) rn FROM sessions s
 )
 SELECT r.user_id,sum(r.secs)::bigint,round(avg(r.secs))::bigint,max(r.secs) filter(where r.rn=1),count(*) FROM ranked r GROUP BY r.user_id;
END; $$;
REVOKE ALL ON FUNCTION public.ei_admin_usage_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ei_admin_usage_summary() TO authenticated;
SELECT cron.schedule('ei_usage_retention_90d','35 3 * * *',$job$DELETE FROM public.ei_usage_segments WHERE created_at<now()-interval '90 days'$job$);
