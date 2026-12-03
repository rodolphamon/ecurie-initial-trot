# Surveillance des notifications

La tâche existante exécute les trois fichiers SQL en lecture seule et indépendamment.
`runtime.sql` vérifie les cron et les réponses réelles ; `receipts.sql` distingue réception,
affichage et retard de remontée ; `subscriptions.sql` contrôle les abonnements, les droits
actuels et les protections. Les résultats ne contiennent ni noms, ni adresses, ni clés Push.
Les clés de comparaison sont des empreintes techniques, pas des téléphones physiques.

Chaque source conserve sa propre couverture réussie dans le prompt de la tâche.
Une lecture échouée ne remet pas les autres compteurs à zéro. Comparer les ensembles
avant de signaler une nouveauté. La date de consultation ne remplace jamais celle des événements.

Les limites du transport restent explicites : acceptation fournisseur ≠ réception du worker,
réception du worker ≠ affichage système, affichage système ≠ lecture par une personne.
Un ACK absent ne permet aucun renvoi. Une réponse réseau perdue reste incertaine.
Les reprises après rejet explicite restent bornées et les reprises d'affichage exigent
un échec explicite, un mobile compatible et les protections existantes.

Retour arrière : branche `rollback/push-before-20261203-audit` pour le code,
`supabase/rollback/20261203_tribune_claim.sql` pour la fonction SQL.
Restaurer seulement les fichiers concernés, sans réinitialiser la branche principale
ni supprimer les événements ou accusés créés depuis le déploiement.
