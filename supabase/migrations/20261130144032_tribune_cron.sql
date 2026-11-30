-- Réutilise l'authentification Vault sans lire ni exposer le secret.
-- Le cron hippique et sa commande restent intégralement inchangés.
do $$
declare template text;
begin
 select command into template from cron.job where jobname='ei_initial_push_dispatch';
 if template is null or position('/functions/v1/push-dispatch' in template)=0 then
  raise exception 'Modèle du cron sécurisé introuvable';
 end if;
 perform cron.schedule('ei_tribune_dispatch','* * * * *',replace(template,'/functions/v1/push-dispatch','/functions/v1/tribune-dispatch'));
end;
$$;
