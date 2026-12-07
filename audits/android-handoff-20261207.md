# Android — état consolidé du 7 décembre 2026

Lire ce point de reprise avant les documents de phase 1/2, dont les mentions de pages non déployées et de version 1.0.7 sont historiques.

## Code validé

- Branche `android-fcm-test`, commit `1669a58be4ef0966f30f5642304d6f660c93e558`.
- Version unique préparée : `1.0.8-test`, code 9 ; minSdk 24, targetSdk 36.
- Run [47925064831](https://github.com/rodolphamon/ecurie-initial-trot/actions/runs/47925064831) réussi : APK, lint, sept tests instrumentés API 35, AAB de prévisualisation.
- Choix de fichiers système, lecture des URI content, annulation/réouverture, MIME par champ, confirmations, copie limitée à la frame et à l'origine, e-mail, Retour, suspension locale après déconnexion et recréation : cas couverts par les tests.
- Accusés natifs réception/affichage/erreur via WorkManager ; aucune réception physique de cette version encore vérifiée.
- Les modifications web de suspension/reprise et le dispatcher compatible sont maintenant en production après PR #1. Les correctifs web suivants sont suivis dans `main:audits/mission-2026-12-07.md`.

## Signature : blocage réel de mise à jour

Certificats SHA-256 des fichiers effectivement inspectés :

| APK | Empreinte |
|---|---|
| 1.0.6-test / code 7 | `741acfa6ab1d89107629fc5166f6aa4b22cecadb7b33d20021628e79e08bc77b` |
| 1.0.7-test / code 8 | `760254ced59276a015dd861e0fba0ebda091013cc679f4abd697fe888df2489a` |
| 1.0.8-test / code 9, run 47925064831 | `77257bcef98d5e0c1502956f935e1b42ba25b07ee0de01523398708e855fef7b` |

La CI utilise actuellement la signature debug propre au runner. Augmenter le versionCode ne répare pas une différence de certificat. L'APK produit prouve la compilation et les tests ; il ne doit pas être proposé comme mise à jour finale. L'AAB produit est non signé. L'association assetlinks.json correspond à une quatrième empreinte : attendre la signature de production avant de l'aligner.

Le propriétaire doit retrouver la clé privée d'origine dans son environnement sûr, sans la joindre à une conversation. Ne jamais réutiliser une clé déjà exposée. Si la clé du premier APK n'est pas récupérable, une transition d'installation sera à organiser et à expliquer ; ne pas désinstaller spontanément ni réinitialiser les comptes.

## Canaux et publication

Le transport natif reste limité au pilote administrateur autorisé et aux cinq catégories de courses. Le verrou local ne suffit pas à autoriser les contenus privés ou Tribune : poursuivre la liaison serveur/session/destinataire et la révocation avant toute activation, puis tests de confidentialité ciblés. Aucun élargissement des destinataires ni test collectif.

Play Console réellement consultée : compte d'organisation ECURIE INITIAL, identité en cours de validation Google, vérification du téléphone ensuite, bouton de création d'application désactivé. Aucun dépôt Play réalisé. La règle des douze testeurs pendant quatorze jours concerne les nouveaux comptes personnels ; elle n'est pas démontrée applicable à ce compte d'organisation.

Après résolution de la signature : un test physique groupé Samsung, puis iPhone/Safari/PWA. Les sept tests d'émulateur et les trois configurations Chromium/WebKit ne doivent pas être présentés comme des tests physiques.
