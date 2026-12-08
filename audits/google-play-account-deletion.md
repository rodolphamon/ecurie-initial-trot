# Traitement d'une demande de suppression de compte

Le parcours Contact reçoit les demandes par e-mail. Identifier le titulaire par le canal du compte ou par un moyen proportionné si celui-ci est inaccessible. Ne jamais demander le mot de passe. Conserver le suivi du dossier dans l'espace administratif prévu, sans recopier les données de l'associé dans GitHub ou Play Console.

## Avant toute suppression

- Identifier le compte par son identifiant Auth, puis vérifier son rôle et ses rattachements. Les données applicatives de compte et les pièces de copropriété sont à examiner séparément. La fermeture du compte ne résilie pas un contrat de copropriété.
- Inventorier publications et commentaires de Tribune par auteur, leurs pièces jointes dans Storage, les invitations par adresse, les notifications par acteur ou destinataire, les abonnements web, les appareils natifs, les journaux liés et les éventuelles copies de l'adresse dans la messagerie d'équipe.
- Documenter pour chaque éventuelle conservation la finalité, le fondement et la durée applicables. Isoler les données conservées au titre d'une obligation et limiter leurs accès.

## Ordre et contrôles

1. Révoquer les sessions et arrêter les notifications pour le compte. Retirer les abonnements web liés et traiter les accusés associés avant la suppression Auth. La clé étrangère des abonnements web met seulement l'utilisateur à NULL lors d'une suppression Auth. Les accusés peuvent aussi survivre à la suppression de l'abonnement. Les appareils natifs et leurs livraisons sont en cascade.
2. Traiter les publications, les commentaires et leurs pièces jointes. Les tables principales de la Tribune ne dépendent pas directement d'Auth. La suppression d'une publication peut effacer les commentaires d'autres membres par cascade. Vérifier ce périmètre avant d'appliquer la décision de traitement.
3. Vérifier les références spéciales. Le propriétaire de la configuration des actualités publiques bloque la suppression Auth tant que sa référence n'est pas réaffectée. Les copies d'adresses e-mail et les métadonnées des contributions peuvent subsister après la dissociation d'un identifiant.
4. Supprimer le compte via l'administration Auth une fois les données associées traitées. Vérifier ensuite que la connexion et les notifications sont coupées, que les données à supprimer ne ressortent plus et que les autres comptes restent inchangés. Confirmer le résultat au titulaire par le canal convenu.

## Validation avant de déclarer le parcours fonctionnel dans Play Console

Utiliser un environnement de test avec deux utilisateurs et des données fictives. Couvrir un abonnement web, un appareil natif, une publication commentée par le second utilisateur, une pièce jointe et un compte associé. Vérifier l'accès au formulaire Contact depuis Android et depuis un navigateur sans connexion. Comparer les enregistrements avant et après le traitement. Ne déclencher aucune suppression réelle pour valider la fiche Google Play.
