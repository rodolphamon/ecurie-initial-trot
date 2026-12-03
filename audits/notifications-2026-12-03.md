# Notifications — intervention du 3 décembre 2026

Corrections déployées à 18 h 49 Paris. La validation sur de nouvelles notifications
métier Android et iPhone reste ouverte : aucune tentative normale n'a eu lieu entre
le déploiement et le contrôle de 18 h 51. Aucun test Push utilisateur n'a été envoyé.

## État vérifié indépendamment

Fenêtre des tentatives : depuis le 2 décembre à 11 h Paris. Tests historiques exclus.

| Réceptions identifiées sous v22 | Reçues | Affichage confirmé | Délai avant worker >60 s | ACK remonté >60 s après réception |
|---|---:|---:|---:|---:|
| Android | 80 | 73 | 29 | 7 |
| iPhone | 42 | 41 | 0 | 0 |
| Ordinateur/autre/identité supprimée | 3 | 3 | 0 | 0 |
| Total | 125 | 117 | 29 | 7 |

Six des sept ACK différés appartiennent aussi au groupe des réceptions tardives.
Ces délais sont distincts et ne s'additionnent pas comme des notifications perdues.
Les heures de réception proviennent du téléphone : un décalage d'horloge reste possible.

Sur l'ensemble des workers de la fenêtre, 71 tentatives acceptées depuis plus de dix
minutes restent sans ACK : 52 couples notification/abonnement Android (17 abonnements),
13 couples iPhone (4 abonnements) et 6 couples ordinateur/autre (2 abonnements).
Leur version de worker n'est pas connue en l'absence de reçu. Ce stock n'est donc pas
une mesure de pertes sous v22. Une réception sans confirmation reste indéterminée.

58 abonnements enregistrés, dont deux expirés et exclus des envois. Aucun deuxième
essai d'un même couple dans la fenêtre contrôlée. Les 36 résultats reçus sous v22
ont tous un affichage technique confirmé.

## Causes établies et limites

Les 29 retards mesurés sous v22 précèdent le traitement du Push sur Android. Sept
remontées d'ACK sont différées après réception. Les journaux n'identifient pas la cause
interne précise entre fournisseur, réseau, veille et restrictions du système ; aucune
cause liée à un appareil particulier n'est affirmée. Aucun réglage individuel n'a été
modifié. Les fournisseurs ont retourné 174 statuts 201 et un 410 le 3 décembre avant
le contrôle. Un statut 201 signifie acceptation par le fournisseur, pas affichage.

Parmi les huit réceptions v22 sans affichage confirmé : quatre expirations, un refus
lié au silence nocturne, deux délais d'affichage dépassés et un reçu sans résultat
d'affichage. Un timeout n'établit pas à lui seul un échec d'affichage.

## Corrections effectives

- `push-dispatch v81` : une réponse réseau perdue conserve une livraison incertaine
  sans renvoi ; une acceptation connue prime sur une écriture ultérieure échouée.
  Les refus explicites gardent les reprises bornées existantes. Toute reprise est
  indiquée au worker. Aucun Push ne part si son reçu n'a pu être créé.
- `tribune-dispatch v4` : mêmes protections ; abonnements expirés conservés et marqués,
  refus explicites limités à trois tentatives. Une réservation interrompue après la
  création du reçu est isolée sans renvoi automatique ; un ACK tardif la clôture.
- Worker `20261203-push-v23` : une même transmission d'ACK en cours est partagée entre
  les demandes simultanées ; les ACK définitivement invalides ne restent pas bloqués
  dans la file. Le vrai travail d'affichage reste attaché à l'événement après le
  délai de diagnostic, au lieu de libérer le worker après trente secondes.
- Surveillance existante : trois requêtes SQL indépendantes, reprises ciblées des
  lectures échouées, références séparées par source et persistées avant le reste
  du contrôle, comparaison des empreintes techniques. Cadence horaire conservée.

Les plages 22 h 30–08 h, le report Tribune à 09 h, les préférences et les droits
de propriété et de compte sont conservés. Aucun rattrapage des anciens Push.

## Preuves de déploiement et de vérification

- Commit : `7784488ed61f84c9e3c0b33ee4af8deff9aadfbb`.
- GitHub Actions : runs `47166731169` (notifications), `47166730996` (Tribune),
  `47166731075` (non-régression), tous réussis.
- Sources Supabase récupérées après déploiement : identiques au code versionné.
- GET public `/application/sw.js` : HTTP 200 et contenu identique au v23 testé.
  SHA-256 : `de50f6de504d818777d5e81a2abb744bd50586d6597ddb6c4ae7bdd8ec6c73a0`.
- Deux cron actifs chaque minute. Après déploiement, quatre réponses HTTP 200 avec
  `ok:true` vérifiées sur les deux premières minutes ; aucun nouvel envoi déclenché.
- À 18 h 55, les trois requêtes de surveillance ont été relues depuis `main`, puis
  exécutées avec succès. Les trois références ont été persistées dans la tâche
  existante ; cadence horaire et état actif vérifiés. La sauvegarde du prompt initial
  est conservée séparément dans un fichier privé du titulaire.
- DNS HTTPS application et Supabase : statut 0. GET public application : HTTP 200.
  L'échec du résolveur système de l'environnement de travail n'est pas une panne du site.
- Six tables de notification sous RLS. Aucun droit direct anon/authenticated sur les
  trois tables sensibles contrôlées. RPC Tribune exécutable par service_role seulement.
  Aucun nouvel avertissement de sécurité par rapport à l'état avant intervention.
- Tests sans réseau utilisateur : vrai worker et IndexedDB simulée, vrai chiffrement
  et transport simulé, droits, comptes désactivés, préférences, reprises, silence été/hiver,
  péremption, doublons, erreurs après acceptation et réponse réseau perdue.
- La fonction SQL est exécutée sur PostgreSQL embarqué avec des données factices :
  interruption incertaine isolée, reprise avant transport, acceptation et ACK tardif.
- Vérifications applicatives et Deno réussies ; la vérification Deno utilise les
  dépendances locales et la configuration non stricte compatible avec le code existant.

## Sauvegarde et retour arrière

La branche `rollback/push-before-20261203-audit` pointe sur
`7cb54417b970af8ca81f9e133ae0948fbe591acb`, vérifiée avant intervention identique aux
fonctions de production v80/v6/v3. La fonction SQL précédente est conservée dans
`supabase/rollback/20261203_tribune_claim.sql`. La migration appliquée porte la version
`20261203174909`. Restaurer uniquement les fichiers concernés et redéployer les fonctions
choisies ; ne pas réinitialiser main et ne pas supprimer les reçus récents.

La surveillance reste active. La présence du code et les HTTP 200 valident le déploiement
serveur, pas encore l'effet des corrections sur de nouvelles notifications réelles.
