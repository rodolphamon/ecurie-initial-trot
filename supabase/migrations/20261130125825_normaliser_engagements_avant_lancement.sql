-- Conserver les règles de saisie même avec une ancienne page encore ouverte.
-- Aucune modification des performances ni des engagements passés.
CREATE OR REPLACE FUNCTION public.ei_normaliser_engagements()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  today text := to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD');
BEGIN
  IF jsonb_typeof(NEW.engagements) <> 'array' THEN
    RETURN NEW;
  END IF;
  SELECT coalesce(jsonb_agg(
    CASE
      WHEN jsonb_typeof(e) = 'object' AND e->>'date' >= today THEN
        (CASE WHEN coalesce(e->>'statut','engage') IN ('declare','partant')
          THEN e ELSE e - 'ferrure' END)
        - (CASE WHEN e->>'statut' IN ('forfait','elimine')
          THEN ARRAY['monte','jockey','driver'] ELSE ARRAY[]::text[] END)
      ELSE e
    END ORDER BY ord
  ), '[]'::jsonb)
  INTO NEW.engagements
  FROM jsonb_array_elements(NEW.engagements) WITH ORDINALITY AS items(e,ord);
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.ei_normaliser_engagements() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER ei_engagements_normaliser
BEFORE INSERT OR UPDATE OF engagements ON public.ei_contributions_engagements
FOR EACH ROW EXECUTE FUNCTION public.ei_normaliser_engagements();
