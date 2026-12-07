# Passage du test Firebase à la version de production

Le 7 décembre, Rodolphe a confirmé la réception du message de test FCM sur son Samsung. Ce test ne prouve pas encore la réception automatique des courses.

La branche de test prépare un canal de communication WebView natif limité à l'origine HTTPS exacte et à la frame principale, avec lecture du statut et récupération du jeton après autorisation. Le marqueur EcurieInitialNative/2 doit permettre au site de masquer les invites d'installation et de notifications Web Push dans l'APK uniquement. Le bouton de test est conservé jusqu'à validation de la nouvelle activation.

Avant tout envoi de courses : implémenter l'inscription par session Supabase vérifiée côté serveur dans une table séparée, RLS sans accès direct client aux jetons, consentement et préférences par utilisateur, rotation et désactivation du jeton à la déconnexion/changement de compte, retrait des jetons invalides, respect du silence 22h30–08h, déduplication et coexistence Web Push sur iOS/ordinateur. Un jeton FCM n'est jamais une preuve d'identité.

Ne pas envoyer de données privées dans les notifications avant d'avoir vérifié les changements de compte et la révocation. Tester d'abord sur l'administrateur, puis un petit groupe volontaire. Le système de production actuel reste inchangé. Le nouvel APK doit être compilé et testé sur un téléphone, y compris écran verrouillé et Chrome désactivé.
