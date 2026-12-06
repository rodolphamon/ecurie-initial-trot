# Commentaires et J’aime des annonces publiques

Les annonces de « Messages de l’Écurie » restent publiques. Les associés et membres extérieurs actifs peuvent commenter et aimer après connexion. Les comptes Presse et observateur restent en lecture seule. Les visiteurs peuvent lire les commentaires et les compteurs ; les identifiants des comptes ne sont pas exposés aux visiteurs anonymes.

Un nouveau commentaire notifie uniquement Rodolphe HAMON et les auteurs de commentaires antérieurs de la même annonce, en excluant l’auteur du nouvel envoi. Un J’aime ne produit aucune alerte et n’abonne pas aux réponses. Les autres administrateurs ne sont pas ajoutés aux destinataires. Les préférences d’annonces publiques et l’état du compte sont revérifiés avant envoi.

La file existante conserve le silence 22 h 30–8 h, le report à 9 h des messages nocturnes, les réservations, les accusés et l’interdiction de réémettre un envoi incertain. Les annonces initiales gardent leur diffusion habituelle. Les alertes hippiques ne sont pas modifiées. L’identité de Rodolphe est enregistrée dans une configuration interne à partir de son compte actif administrateur, sans se fier aux noms fournis ensuite par les visiteurs.

Le navigateur affiche les commentaires par pages de 20, permet de retirer son J’aime et de supprimer son commentaire ; les administrateurs peuvent modérer. La connexion renvoie à l’annonce et les notifications ouvrent directement le commentaire.

## Vérification

- `node scripts/valider_tribune.mjs` : scénarios existants et annonces publiques, exclusion de l’auteur, préférences, droits et lien direct.
- `scripts/test_public_news_database.sql` : exécuté dans un point de sauvegarde annulé avant la validation de la migration ; tests de vrais rôles, destinataires exacts, absence d’abonnement par J’aime, unicité, suppression, confidentialité et cascades. Aucun envoi Push ; aucune donnée d’essai conservée.
- Contrôle après migration : 0 annonce, commentaire, J’aime et livraison d’essai restant ; RLS active sur les nouvelles tables, cron actif.
- Analyse de sécurité Supabase : aucune nouvelle alerte par rapport à l’état initial.

Les envois réels ne sont pas testés : les contrôles du transport utilisent des simulations et les destinataires sont vérifiés en transaction annulée.
