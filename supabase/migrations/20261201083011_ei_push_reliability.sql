-- Mesures privées; aucune modification des préférences ou des abonnements.
ALTER TABLE public.ei_push_receipts
 ADD COLUMN IF NOT EXISTS worker_version text,
 ADD COLUMN IF NOT EXISTS received_reported_at timestamptz,
 ADD COLUMN IF NOT EXISTS shown_reported_at timestamptz,
 ADD COLUMN IF NOT EXISTS duplicate_at timestamptz,
 ADD COLUMN IF NOT EXISTS original_shown_at timestamptz,
 ADD COLUMN IF NOT EXISTS retry_safe boolean NOT NULL DEFAULT false;
-- Les droits existants sur cette table privée restent inchangés.
COMMENT ON COLUMN public.ei_push_receipts.shown_at IS 'Résolution de showNotification ou constat navigateur; aucune confirmation physique implicite.';
COMMENT ON COLUMN public.ei_push_receipts.duplicate_at IS 'Réception d une reprise supprimée localement; aucun nouvel affichage.';
-- L'appel HTTP doit pouvoir dépasser une résolution DNS transitoire de 15 s.
-- Même secret Vault, même fréquence, une seule requête par minute.
DO $$ DECLARE j record; BEGIN
 SELECT jobid,command INTO j FROM cron.job WHERE jobname='ei_initial_push_dispatch';
 IF j.jobid IS NOT NULL THEN
  PERFORM cron.alter_job(j.jobid,command:=replace(j.command,'timeout_milliseconds := 15000','timeout_milliseconds := 55000'));
 END IF;
END $$;
