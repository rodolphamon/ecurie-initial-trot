# Surveillance des workflows PMU

La fonction Supabase `github-sync-watchdog` interroge GitHub Actions pour la branche `main` de `rodolphamon/ecurie-initial-trot`. Le programmateur `ei_github_sync_watchdog` lance un contrôle à 10, 25, 40 et 55 minutes de chaque heure, jour et nuit. Le premier passage après plus de 60 minutes sans succès vérifié peut relancer le workflow en retard. Le délai de détection supplémentaire est au maximum de 15 minutes quand le service fonctionne normalement.

| Workflow | Condition de réussite |
| --- | --- |
| `verifier-partants-pmu.yml` | GitHub signale une réussite. Les tests de fusion et la réplication avec relecture ont réussi dans la même tentative. |
| `decouvrir-partants-pmu.yml` | La recherche a tourné et son rapport est complet sur l’effectif actif et les courses PMU publiées. |

Le second workflow accepte une couverture partielle avec avertissement. La fonction vérifie le rapport de découverte une fois par nouvelle tentative réussie et mémorise le bilan. Elle contrôle le nom, l’origine, la taille et l’empreinte SHA-256 de l’archive. Le jeton GitHub reste limité à l’API GitHub. Les journaux et les archives de synchronisation ne sont jamais téléchargés. Une recherche complète reste limitée aux listes publiées par le PMU. Elle ne garantit aucune couverture supplémentaire des PMH ou des engagements France Galop et LeTROT.

## Sécurité et reprise

Le seul secret GitHub nécessaire est `GITHUB_WATCHDOG_TOKEN`, configuré dans les secrets Edge Functions, avec Actions en lecture et écriture sur ce dépôt. La date d’expiration provient de la réponse GitHub, avec une date de secours en base. Après rotation du jeton, la prochaine réponse authentifiée actualise la date.

Le programmateur émet un ticket aléatoire valable 90 secondes. La fonction refuse les appels hors POST et consomme le ticket une seule fois via une procédure réservée au rôle serveur. Un verrou de 150 secondes réserve le contrôle. Chaque écriture vérifie que le même processus détient toujours le verrou. Les paramètres du dépôt, des workflows et du destinataire ne sont jamais fournis par la requête HTTP.

Avant tout envoi, le surveillant vérifie les exécutions actives et en attente et enregistre son intention en base. Il conserve l’identifiant retourné par GitHub et suit cette exécution précise. En cas de réponse perdue, il recherche un départ unique compatible avec l’heure de la demande et attend jusqu’à 30 minutes avant de libérer une demande incertaine. Les groupes de concurrence GitHub existants restent en place.

Les nouvelles tentatives sont espacées de 15 puis 30 minutes avec au plus trois demandes par workflow sur trois heures glissantes. Les erreurs API entraînent une pause progressive de 15 à 120 minutes, prolongée si GitHub le demande. Une réussite vérifiée réinitialise le suivi de la panne. La fonction n’écrit dans aucune table de courses, de résultats ou de diffusion aux associés.

Après 45 minutes de panne constatée, seul le gérant peut recevoir une alerte, au plus une fois par 24 heures pour une panne persistante. Le destinataire est fixé en base à l’installation. Son compte doit toujours être actif, confirmé, administrateur et autorisé. Un appareil Android éligible est prioritaire, avec un abonnement web du même compte en secours. Les rappels d’expiration sont prévus à 30, 7 et 1 jours. Les envois respectent le silence de 22 h 30 à 8 h, heure de Paris. Les contrôles et les relances GitHub continuent pendant la nuit.

## Exploitation

Les contrôles et les traces du programmateur sont conservés sept jours. Les tentatives sont conservées 21 jours. La ligne d’état conserve au maximum six preuves récentes par workflow et le dernier succès. Les requêtes suivantes se lancent avec le rôle propriétaire de la base.

```sql
select jobid, schedule, active from cron.job where jobname = 'ei_github_sync_watchdog';

select source, request_id, issued_at, started_at, finished_at, result
from ei_github_watchdog.checks order by issued_at desc limit 8;

select workflow, run_id, status, conclusion, updated_at
from ei_github_watchdog.attempts order by updated_at desc limit 8;

select last_finished, state->'sync'->'last' as sync,
       state->'discovery'->'last' as discovery,
       to_timestamp((state->>'expires')::bigint / 1000.0) as expiry
from ei_github_watchdog.control;

-- Diagnostic en lecture seule côté GitHub. Aucune relance ni alerte.
select ei_github_watchdog.tick('probe');
```

Le statut de pg_cron confirme la mise en file. Pour confirmer l’exécution, vérifier aussi `finished_at`, le bilan de la fonction et le résultat du run GitHub. Un contrôle normal à la demande utilise `tick('manual')` et applique toutes les protections habituelles.

## Vérification hors production

Exécuter `node --experimental-strip-types --test tests/github-sync-watchdog.test.mjs` avec Node 24. Les essais utilisent des réponses simulées et aucun envoi réseau.

Les sources de la fonction se trouvent dans `supabase/functions/github-sync-watchdog/`. Le déploiement réutilise les modules `native-fcm.ts` et `delivery-policy.ts` de `team-notification-dispatch` sans redéployer cette fonction. Les migrations versionnées créent le schéma privé, le programmateur et la conservation des traces.
