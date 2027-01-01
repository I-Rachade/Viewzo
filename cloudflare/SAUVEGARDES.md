# Sauvegardes, restauration et alertes

## Ce qui est copié

Chaque jour après 2 h UTC, l'API (`api/src/backup.ts`) écrit dans un second stockage privé en Europe, `viewzo-copies` (bêta : `viewzo-beta-copies`). Rien ne passe par GitHub.

| Quoi | Où | Gardé |
| --- | --- | --- |
| Toute la base, en un seul instant | `db/AAAA-MM-JJ.sql.gz`, avec le nombre de lignes par table dans `db/AAAA-MM-JJ.json` | 35 jours. Pendant 30 jours, personne ne peut l'effacer ni la modifier |
| Avec plusieurs bases (`SHARDS=on`) : chaque base de comptes et la base du flux | `db/AAAA-MM-JJ.accounts-0.sql.gz` … `accounts-7`, `db/AAAA-MM-JJ.flux.sql.gz`, chacune avec son `.json` | comme la base commune |
| Tous les fichiers (captures, vidéos de campagne, photos des boutiques) | `files/…` | tant que le fichier existe, puis 30 jours après sa suppression |
| Le journal d'audit de plus de 6 mois, qui quitte alors la base (`api/src/audit-archive.ts`) | `audit/AAAA-MM/….jsonl.gz`, une ligne par action telle qu'elle était dans la base ; page Journal › Archives pour télécharger un mois | 10 ans. Personne ne peut l'effacer ni le modifier pendant ce temps |

Une copie manquée est refaite toute seule 10 minutes plus tard. L'archive du journal ne commence qu'une fois la copie du jour faite, et n'efface une ligne de la base qu'après avoir relu et vérifié son fichier.

**Grande base : passer à l'export de Cloudflare.** Sans réglage, l'API construit la copie dans sa propre mémoire (128 Mo), ce qui ne convient qu'à une petite base : une alerte « backup.size » prévient quand il est temps. Avec le secret `D1_EXPORT_TOKEN`, elle demande l'export officiel de D1 et l'envoie par morceaux, compressé, dans le même stockage, au même format (`db/AAAA-MM-JJ.sql.gz` et `.json`). Pour l'activer, une fois :

1. Cloudflare › My Profile › API Tokens › Create Token › Custom : permission **Account › D1 › Edit** sur le compte de Viewzo, rien d'autre. (« Edit » est exigé par Cloudflare : un export verrouille la base pendant qu'il tourne, d'où l'heure creuse de 2 h UTC.)
2. GitHub › Settings › Secrets and variables › Actions : nouveau secret `D1_EXPORT_TOKEN` avec ce jeton.
3. Lancer « Cloudflare production », action `deploy`. Le workflow pose le secret sur le Worker ; l'identifiant de la base (`D1_DATABASE_ID`) est rempli tout seul.

Le lendemain, `db/AAAA-MM-JJ.json` porte `"source": "d1-export"`. L'action `restore-test` se lance comme avant. En plus, Cloudflare permet de ramener la base à n'importe quelle minute des 30 derniers jours (« Time Travel »).

**Limite** : les copies sont dans le même compte Cloudflare que le site. Elles protègent d'une erreur, d'un bug ou d'une suppression, pas de la perte du compte lui-même. Active la double authentification sur ce compte.

## Vérifier qu'une copie se restaure

GitHub, Actions, « Cloudflare production », action `restore-test`. La copie la plus récente est mise dans une base vide, comparée table par table, puis cette base de test est effacée. viewzo.app n'est pas touché. À faire une fois par mois et avant un gros changement.

## Restaurer

À faire avec un accès au compte Cloudflare (`npx wrangler login`), depuis un dossier vide. Remplace la date et l'heure.

**Une erreur récente dans la base** (mauvaise suppression, mise à jour ratée). C'est le chemin le plus sûr et le plus rapide. Tout ce qui a été écrit après cette heure est perdu, paiements compris :

```bash
npx wrangler d1 time-travel restore viewzo --timestamp=2026-12-24T18:00:00Z
```

La commande affiche un repère (« bookmark ») de l'état d'avant, qui permet de revenir en arrière. Avant chaque mise en ligne, le workflow note aussi ce repère dans son résumé.

**La base est perdue ou Time Travel ne suffit pas** : la copie du jour va dans une base neuve, qui remplace ensuite l'ancienne.

```bash
npx wrangler r2 object get viewzo-copies/db/2026-12-24.json --remote --jurisdiction eu --pipe      # donne le nom exact (key)
npx wrangler r2 object get viewzo-copies/db/2026-12-24.sql.gz --remote --jurisdiction eu --file copie.sql.gz
gunzip copie.sql.gz
npx wrangler d1 create viewzo-2 --jurisdiction eu
npx wrangler d1 execute viewzo-2 --remote --file copie.sql
```

Mets ensuite `viewzo-2` à la place de `viewzo` dans `.github/workflows/cloudflare-production.yml` (étape « Production D1 » et étapes suivantes) et dans `api/wrangler.jsonc` (`env.production`), puis lance l'action `deploy`. Efface `copie.sql` de ton ordinateur : ce fichier contient des données personnelles.

**Comptes supprimés entre-temps** : une ancienne copie fait réapparaître les comptes supprimés après sa date. Il faut les supprimer de nouveau. Note-les avant de remplacer la base, tant que l'ancienne répond (pour Time Travel : avant de lancer la commande) :

```bash
npx wrangler d1 execute viewzo --remote --command "SELECT id, deletedAt FROM User WHERE deletedAt > '2026-12-24T18:00:00Z'"
```

**Un fichier effacé par erreur** (moins de 30 jours) :

```bash
npx wrangler r2 object get viewzo-copies/files/CHEMIN --remote --jurisdiction eu --file fichier
npx wrangler r2 object put viewzo-files/CHEMIN --remote --jurisdiction eu --file fichier --content-type image/jpeg
```

## Alertes

Quand l'API renvoie une erreur 500 ou quand une tâche automatique échoue (clôture des campagnes, vues, livraisons, sauvegarde…), `api/src/alerts.ts` prévient les super-admins : dans la cloche du site et de l'application, et par e-mail si leur adresse est vérifiée. Un même problème est signalé au plus une fois par heure, et le message ne contient ni numéro ni e-mail.

- **Autre destinataire** : crée le secret GitHub `ALERT_EMAIL` (plusieurs adresses séparées par des virgules), puis lance `deploy`. C'est aussi la seule adresse prévenue si la base elle-même ne répond plus.
- **Première sauvegarde** : elle envoie un message « Première sauvegarde réussie ». S'il n'arrive pas dans les 24 heures, les alertes ne marchent pas.
- **Essai sur la bêta** : ouvre `https://api-beta.viewzo.app/_probe/fail` avec le jeton de la bêta. La bêta n'envoie pas d'e-mail : l'alerte apparaît dans la cloche.
- **Limite** : si Cloudflare arrête de lancer les tâches automatiques, aucune alerte ne part. L'action `restore-test` le montre : elle échoue quand il n'y a pas de copie d'aujourd'hui ou d'hier.

## Ce qui s'efface tout seul

`api/src/jobs.ts` lance ces étapes. La page viewzo.app/confidentialite annonce les mêmes durées : change les deux ensemble.

| Quoi | Quand | Où le changer |
| --- | --- | --- |
| Image d'une capture de vues (les chiffres restent) | 90 jours après la fin de la campagne, jamais pendant une vérification ou un litige | `KEEP_CAPTURES_DAYS` dans `api/src/retention.ts` |
| Fichiers d'un compte supprimé | tout de suite, et de nouveau toutes les 10 minutes si le stockage n'a pas répondu | `api/src/account-deletion.ts` |
| Envoi de vidéo jamais terminé | après 1 jour | `api/src/campaign-uploads.ts` |
| Codes SMS et e-mail | après 7 jours | `api/src/jobs.ts` |
| Photos d'identité | chez Didit seulement : 30 jours (console Didit, « Application settings », « Data and privacy », « Data retention »), et tout de suite quand le compte est supprimé. La clé API Didit doit avoir le droit `delete:sessions` | la même durée va dans `DIDIT_KEEPS` (`frontend/web/src/lib/legal.ts`) |
| Nom, date de naissance et pièce d'une vérification d'identité refusée ou abandonnée (le statut et les dates restent) | 90 jours après la décision, seulement si la variable `IDENTITY_ERASE` vaut `on` | `KEEP_UNVERIFIED_IDENTITY_DAYS` dans `api/src/retention.ts` |
