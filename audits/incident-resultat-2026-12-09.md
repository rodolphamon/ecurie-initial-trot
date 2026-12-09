# Résultat Mona Lisa rediffusé — préparation du correctif du 9 décembre

## Cause et preuves de production

- Fonction active avant correction : push-dispatch v85, ses cinq fichiers identiques à main `894ed48eedb799a85ce61b6731ad5ec30c79e01d`.
- Sauvegarde : branche `rollback/incident-results-20261209`. Les sauvegardes du 7 décembre sont conservées.
- Lundi : `results:mona-lisa-stardust|2026-12-07|bordeaux`, créé le 7 à 16h42 UTC ; 40 livraisons web marquées sent et une gone.
- Mardi à 22h03 UTC : même cheval/date/classement sous le nouvel identifiant `results:mona-lisa-stardust|2026-12-07|bordeaux-le bouscat`, expiration recréée au 10 décembre à 10h03 UTC.
- Mercredi à 07h00 UTC : 41 nouvelles livraisons web marquées sent. Journaux fournisseur HTTP 201 confirmés à 07h00:12–13 UTC, TTL demandé supérieur à 14 h. L'acceptation fournisseur ne constitue pas une preuve de réception, affichage ou lecture.
- Le worker v24 utilisait `icon` pour un grand logo et `badge` pour le pictogramme de gauche. Aucun champ image n'était nécessaire pour produire cette vignette.

## Modification

- Registre SQL privé et persistant des réservations par événement, canal, appareil et classement affiché. Import des preuves d'envoi antérieures, y compris les résultats dont le libellé d'hippodrome a changé. Pas de modification des abonnements.
- Alias explicites Bordeaux/Le Bouscat/Bordeaux-Le Bouscat ; normalisation de casse, ponctuation et accents. Aucune correspondance floue entre hippodromes différents.
- Réservation atomique SQL avant transport ; une remise en file ne contourne plus les preuves précédentes. Un résultat accepté ou incertain n'est pas réémis faute d'ACK. Les réservations restent conservatrices après une interruption : examen requis avant toute reprise exceptionnelle.
- Péremption liée au départ (12 h maximum) ou, sans heure certaine, à la fin de la journée de course. Les performances et enrichissements continuent d'être mis à jour indépendamment des notifications.
- Un classement officiellement modifié encore frais dispose d'une révision distincte ; gains, chrono, source ou libellé seuls ne rediffusent pas. Les tags d'affichage distinguent ces corrections.
- PWA et Android pilote indépendants, mêmes droits, préférences et périmètre pilote. Aucun message privé natif activé.
- Worker v25 : badge conservé, suppression totale de l'option icon et absence d'image dans showNotification. Rejet local des anciens résultats encore en attente chez un fournisseur.

## Validation hors production

- PostgreSQL embarqué PGlite avec le vrai SQL : import historique, alias, relance manuelle, huit demandes concurrentes, canaux et appareils distincts, modification du classement, enrichissement silencieux, course périmée, nocturne récente et refus des rôles publics.
- Vrai dispatcher exécuté avec base et transports simulés : refus de réservation ou panne SQL => aucun transport ; péremption avant envoi ; les deux canaux fonctionnent séparément.
- Vrai worker avec IndexedDB : ancien message de lundi non affiché mercredi malgré expiration fournisseur récente ; payload contenant icon/image ignoré ; badge présent ; correction de classement distincte.
- Suites existantes : préférences, comptes, confidentialité, non-partants, silence été/hiver, réception/affichage distincts, reprise des ACK, médias et instance d'authentification.

## Déploiement et limites

La migration doit être appliquée avant le dispatcher qui l'appelle. La PR et ses runs fournissent les preuves de livraison ; ce document de préparation ne revendique pas à lui seul un déploiement.

Ne pas renvoyer Mona Lisa pour vérifier. Un message déjà accepté chez Apple/Google ne peut pas être rappelé par ce correctif. Le worker v25 doit être installé par le navigateur ; aucun affichage sur téléphone physique ni suppression rétroactive d'une notification présente n'est revendiqué.

Retour arrière : restaurer uniquement les fichiers concernés depuis la sauvegarde, après analyse de l'erreur. Conserver le registre privé et toutes les preuves. Revenir au moteur v85 réintroduirait la cause du doublon : éviter une restauration aveugle.

## Installation SQL vérifiée

Migration distante `20261209075107` appliquée le 9 décembre à 07h51 UTC. Le nom du fichier du dépôt est aligné sur cet identifiant distant. Les preuves Mona Lisa sont regroupées sous `mona-lisa-stardust|2026-12-07|bordeaux` : 43 réservations web distinctes et une native. Droits EXECUTE refusés aux rôles anon/authenticated et accordés au seul service_role. À 07h51:31 UTC, l’alerte rediffusée a été expirée ; ancienne expiration conservée ci-dessus. Aucun nouveau résultat ni test envoyé.
