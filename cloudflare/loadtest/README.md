# Test de charge de la bêta

Étape 1 de l'audit technique : mesurer ce que l'API et sa base D1 supportent avant de ralentir ou d'échouer. **Jamais contre la production** : le script refuse `api.viewzo.app`.

| Fichier | Rôle |
| --- | --- |
| `seed.mjs` | SQL de 100 000 comptes simulés (`charge-N@loadtest.invalid`, un domaine qui ne reçoit pas de courrier), même mot de passe pour tous |
| `cleanup.sql` | Retire tous ces comptes de la bêta |
| `viewzo.js` | Script k6 : `journee` (heure de pointe, ~100 puis 250 requêtes/s) et `montee` (de 20 à 1 200 requêtes/s, jusqu'à la rupture) |
| `../../.github/workflows/loadtest.yml` | Lance le tout à la main depuis GitHub Actions |

## Lancer

1. Mettre une copie de la production dans la bêta : Actions › « Cloudflare beta » › Run workflow, case `import_production` (script `api/scripts/import-beta-copy.sh`).
2. Actions › « Load test (beta) » › Run workflow : scénario `journee`, case `seed` cochée la première fois.
3. Puis le scénario `montee`. Cocher `cleanup` à la dernière exécution.

Pendant k6, les limites par visiteur sont coupées sur la bêta (toutes les requêtes viennent d'une seule machine), puis remises, même en cas d'échec.

## Lire le résultat

Le résumé de l'exécution donne pour chaque scénario : temps de réponse (médiane, p95, p99), taux d'échec, nombre de 429 et de 5xx, et la taille de la base. Les métriques de D1 (durée des requêtes, lignes lues et écrites, erreurs « overloaded ») sont dans le tableau de bord Cloudflare, base `viewzo-beta`, sur la plage horaire du test.

Ce que le test ne couvre pas encore : envoi de preuves avec fichiers, lives TikTok, relevé automatique des vues (limité par le code à 200 publications par passage du cron, voir l'audit).
