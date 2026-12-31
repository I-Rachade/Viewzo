# Viewzo sur Cloudflare : plan de migration

Ce plan fait suite à l'étape 0 (l'essai dans `cloudflare/api`, PR #35). Il décrit comment passer viewzo.app du serveur actuel (VPS avec Docker : PostgreSQL, API NestJS, site Next.js, Caddy, sauvegarde vers R2) à Cloudflare (Workers, D1, R2, Durable Objects), sans coupure longue et avec un retour arrière possible à chaque étape.

Rien n'est déployé tant que tu n'as pas donné ton accord, étape par étape.

## 1. Ce que l'essai a prouvé

Tout est vérifié par le CI de GitHub (workflow « Cloudflare probe »), dans le moteur Workers (workerd) avec une D1 et un R2 locaux, sans compte Cloudflare.

| Sujet | Résultat |
| --- | --- |
| Prisma 7 sur D1 | Fonctionne (`@prisma/adapter-d1`). Taille du Worker mesurée à chaque CI : 1,25 Mo compressé (limite 3 Mo en gratuit, 10 Mo en payant). |
| Schéma complet | Les 32 tables du backend passent sur SQLite/D1. Les 16 listes (`String[]`, listes d'enum) deviennent du texte JSON. Le CI recrée ce schéma depuis `backend/prisma/schema.prisma` à chaque changement : un écart est vu tout de suite. |
| Données existantes | Répétition complète : PostgreSQL jetable avec les vraies migrations du backend, export, conversion (`scripts/pg-to-d1.mjs`), import dans D1, contrôle du nombre de lignes et des valeurs (dates, accents, apostrophes, listes, Json, booléens, liens paiement ↔ transaction). |
| Connexion | Mêmes règles que `backend/src/auth` : mêmes empreintes scrypt (aucun mot de passe à refaire), blocage après 5 essais même en parallèle, sessions en base. |
| Argent sans transactions interactives | Retrait en un seul lot D1, solde vérifié par un trigger dans la base (remplace `pg_advisory_xact_lock`). 20 retraits simultanés : jamais de double dépense. Le trigger marche aussi sur l'argent importé de PostgreSQL. |
| Validations du staff | Compare-and-set : 3 clics en même temps, 1 seule validation. Un paiement terminé ne peut pas être rouvert. |
| Fichiers | Captures de preuve dans R2, mêmes règles que le disque du serveur (8 Mo, type lu dans les octets, liens signés 6 h). |
| Tâches de fond | Les `setInterval` du backend sont remplacés par un Cron Trigger (`scheduled()`), testé deux fois en parallèle sans double effet. |
| Requêtes Prisma propres à PostgreSQL | `has`/`hasSome` sur les listes → `json_each` ou `contains`. `createMany` et `distinct` marchent. `mode: 'insensitive'` n'existe pas : la casse A–Z est ignorée, **pas les accents** (voir risques). |
| TikTok Live | `tiktok-live-connector` ne charge pas dans un Worker. Un Durable Object décode les messages TikTok et enregistre les commentaires. |

## 2. Ce qui n'est pas encore prouvé (demande un compte ou une clé)

1. **Connexion à un vrai live TikTok** depuis Cloudflare : il faut `EULER_API_KEY` et un live en cours. C'est le plus gros doute : TikTok peut refuser les adresses de Cloudflare.
2. **Vitesse réelle** : latence D1 depuis le Togo, temps CPU de scrypt en production (le plan gratuit, 10 ms de CPU, ne suffit pas ; le plan Workers Paid à 5 $/mois, oui).
3. **Volume réel** : taille de la base de production et durée de l'import (D1 : 10 Go maximum par base).
4. **Webhooks des paiements** (FedaPay, CinetPay, Flutterwave) reçus par un Worker : rien ne s'y oppose, mais à tester avec leurs comptes de test.
5. **Site web Next.js 16 sur Workers** (OpenNext) : essayé en local à la phase 3 (pages, connexion, Marché, back-office) ; reste à le voir en ligne sur beta.viewzo.app.

## 3. Étapes

| Étape | Contenu | Il faut | Retour arrière |
| --- | --- | --- | --- |
| 0 ✅ | Essai `cloudflare/api` (cette PR) | rien | supprimer le dossier |
| 1 | **Bêta isolée** : D1 `viewzo-beta`, R2 `viewzo-beta-files`, Worker sur une adresse de test (par ex. `api-beta.viewzo.app`). Test du vrai live TikTok et mesure de latence. Aucune donnée réelle. | ton accord, un jeton API Cloudflare (Workers, D1, R2, Durable Objects) mis par toi dans les secrets GitHub, Workers Paid, `EULER_API_KEY` | supprimer le Worker et la base bêta |
| 2 | **Portage de l'API**, module par module, de NestJS vers Hono (environ 17 000 lignes). Ordre : connexion complète (codes Didit, e-mail, rafraîchissement, staff) → utilisateurs et pays → portefeuille et paiements → créateurs, comptes, identité (photos dans R2) → campagnes, preuves, litiges → notifications, journal d'audit → live → connexions aux réseaux. Les 48 transactions interactives sont réécrites en lots D1 + gardes dans la base, chacune avec un test de concurrence. Mêmes réponses JSON que l'API actuelle : l'appli mobile et le site ne changent pas. | rien de nouveau (CI) | le serveur actuel reste en production |
| 3 | **Site web** sur Workers avec OpenNext, sur `beta.viewzo.app` (voir section 9). viewzo.app reste sur le serveur jusqu'à la bascule. | les mêmes secrets que l'étape 1 | supprimer le Worker `viewzo-web-beta` |
| 4 | **Répétition avec une copie réelle** : export de la production, import dans la bêta, contrôle, mesure de la durée (voir section 10). | ton accord pour lire la production (lecture seule) ✅ donné le 13 décembre | rien n'est modifié en production |
| 5 ✅ | **Bascule** (faite le 13 décembre, coupure de 68 s) : site en lecture seule quelques minutes, dernier export, import dans D1, gardes de l'argent posées après l'import, puis `api.viewzo.app` pointé vers le Worker (Cloudflare est déjà devant le serveur, c'est un changement de route). Tests rapides. | ton accord, un créneau calme | remettre la route vers le serveur ; il garde ses données jusqu'à l'import |
| 6 ✅ | **Après** (fait le 13 décembre : dernière copie archivée, services arrêtés, machine supprimée) : le serveur reste allumé 2 à 4 semaines en secours, puis arrêt. Sauvegardes : D1 Time Travel (30 jours) + export régulier vers R2. | ton accord pour l'arrêt | rallumer le serveur |

## 4. Ce qui reste sur le serveur actuel

- **Pendant les étapes 1 à 4 : tout.** viewzo.app, l'API, PostgreSQL et les sauvegardes restent sur le serveur, sans aucune modification.
- **Après la bascule** : rien en principe. Deux exceptions possibles :
  - la lecture des lives TikTok, si TikTok bloque Cloudflare à l'étape 1 (elle resterait sur un petit serveur, ou dans un conteneur Cloudflare) ;
  - le site web, si tu préfères ne pas le migrer à l'étape 3.
- La copie PostgreSQL finale est gardée en archive (R2) après l'arrêt du serveur.

## 5. Risques

| Risque | Gravité | Parade |
| --- | --- | --- |
| Erreur dans la réécriture des 48 transactions (argent compté deux fois) | haute | gardes dans la base (triggers), compare-and-set, un test de concurrence par opération d'argent, comparaison des soldes avant/après la répétition |
| TikTok refuse les connexions venant de Cloudflare | moyenne | test dès l'étape 1 ; sinon la lecture des lives reste hors Workers |
| Recherche par nom avec accents (« éloïse » ne trouve pas « Éloïse ») | basse | colonne de recherche normalisée (sans accents, en minuscules) pour les noms et e-mails |
| Limites de D1 : 10 Go par base, une seule écriture à la fois | moyenne | mesurer la taille réelle à l'étape 4 ; garder les grosses données (captures, photos) dans R2 ; séparer les commentaires de live si besoin |
| Latence depuis l'Afrique de l'Ouest | moyenne | base D1 placée en Europe de l'Ouest, lectures répliquées ; mesure à l'étape 1 |
| Durée du portage (17 000 lignes) | moyenne | module par module, le serveur actuel reste en production tout du long |
| Données sensibles (pièces d'identité) chez Cloudflare | moyenne | bucket R2 en juridiction UE, liens signés courts, même règle qu'aujourd'hui |
| Dépendance à Cloudflare | basse | Prisma et SQL standard ; l'export vers PostgreSQL reste possible |

## 6. Décisions à prendre

1. **Lancer l'étape 1 (bêta isolée)** : créer un jeton API Cloudflare et passer au plan Workers Paid (5 $/mois). C'est toi qui mets le jeton dans les secrets GitHub ; personne d'autre ne le saisit.
2. **Fournir `EULER_API_KEY`** (dans les secrets) pour tester un vrai live TikTok.
3. **Site web** : le migrer aussi (OpenNext) ou le laisser sur le serveur.
4. **Région des données** : D1 et R2 en Europe (recommandé, juridiction UE) ou ailleurs.
5. **Fusion de la PR #35** dans `main` : elle n'ajoute que `cloudflare/` et un workflow de test, ne déploie rien et ne touche ni au backend ni à viewzo.app.
6. **Branche par défaut du dépôt** : c'est `claude/project-thread-bou6pm`, alors que tout le travail est fusionné dans `main`. Passer `main` en branche par défaut éviterait des PR mal ciblées.

## 7. Phase 1 : bêta isolée, mode d'emploi

Le plan détaillé (décembre 2026, avec le Marché, les lives, les réservations et Zedeka) est dans le document « Plan de migration de Viewzo vers Cloudflare ». Les décisions 1 à 4 sont prises : voie D1, bêta lancée, clés de test, juridiction UE.

**Ce que tu fais une fois** (personne d'autre ne saisit ces valeurs) :

1. Cloudflare : plan Workers Paid et limite de dépense.
2. Un jeton API avec : Account › Workers Scripts (Edit), D1 (Edit), Workers R2 Storage (Edit), Account Settings (Read) ; Zone `viewzo.app` › Workers Routes (Edit), DNS (Edit).
3. Secrets du dépôt GitHub : `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `VIEWZO_BETA_PROBE_TOKEN` (une longue chaîne au hasard, `openssl rand -hex 24`), et si possible `EULER_API_KEY`, `ZEDEKA_API_URL`, `ZEDEKA_WEBHOOK_SECRET`, `FLUTTERWAVE_WEBHOOK_HASH`.
4. Lancer le workflow « Cloudflare beta » (Actions › Cloudflare beta › Run workflow). Il crée `viewzo-beta` (D1, UE) et `viewzo-beta-files` (R2, UE), déploie sur `api-beta.viewzo.app` et pose les secrets.

**Les mesures** (`<jeton>` = `VIEWZO_BETA_PROBE_TOKEN`) :

| Question | Comment |
| --- | --- |
| Latence depuis le Togo | ouvrir `https://api-beta.viewzo.app/_probe?token=<jeton>` sur un téléphone à Lomé, en 4G puis en Wi-Fi |
| IP fixe pour CinetPay ? | `GET /_probe/egress` : 5 appels sortants et leurs adresses |
| Fournisseurs joignables depuis un Worker | `GET /_probe/providers` |
| Vrai live TikTok | pendant un live : `POST /_probe/live/<compte>`, puis `GET /_probe/live/<compte>` (étapes, commentaires reçus) |
| Webhooks | URL de test chez le fournisseur : `https://api-beta.viewzo.app/_probe/webhooks/{fedapay,cinetpay,flutterwave,zedeka}`, puis `GET /_probe/webhooks` |
| CPU de scrypt | `GET /_probe/scrypt`, puis le temps CPU dans les journaux du Worker `viewzo-api-beta` |

**Retour arrière** : supprimer le Worker `viewzo-api-beta`, la base `viewzo-beta` et le bucket `viewzo-beta-files`. Rien d'autre n'est touché.

## 8. Phase 2 : règles de portage

- **Écritures liées = un seul `env.DB.batch`.** D1 exécute un lot comme une transaction : tout ou rien. Prisma ne le fait pas : `$transaction(async tx => …)` est refusé sur D1, et `$transaction([a, b])` n'est **pas** atomique (vérifié : la première écriture reste si la seconde échoue). Chaque transaction du backend devient donc un lot SQL, avec le contrôle (solde, statut) dans la base : trigger ou `WHERE` de compare-and-set.
- **Journal d'audit dans le même lot** que le changement qu'il décrit (`auditStatement` dans `src/audit.ts`).
- **Listes** (`countries`, `staffCountries`…) : texte JSON dans D1, toujours renvoyées en liste par l'API ; les filtres « contient un de » passent par `json_each`.
- **Mêmes réponses** que NestJS : codes HTTP, messages, forme des erreurs, messages de validation de class-validator.
- Lots fusionnés : 1 connexion complète (PR 42), 2 pays, modules, équipe et journal (PR 43), 3 portefeuille, paiements, webhooks et notifications (PR 44), 4 comptes créateurs, compétences et identité (PR 45), 5a campagnes, tâches et fichiers de campagne sur R2 (PR 46), 5b-1 liens et captures de preuve (PR 47), 5b-2 modération des publications, gains et litiges (PR 48), 5b-3 rapport de campagne et tâches planifiées (PR 49), 6 connexions des comptes (OAuth) et saisie des vues depuis le portefeuille. Lot 7a : lives de vente (produits, offres, séquestre, invitations, places, retraits, réservations à l'heure, clôture, back-office) . Lot 7b : lecture des lives en direct (TikTok et démo), analyse des commentaires par Claude, démarrage et arrêt, paiement des créateurs et décision de l'équipe. Lot 8a : Marché (boutiques, produits, photos sur R2, commandes WhatsApp, signalements, modération) et livraisons Zedeka (PR 53). Lot 8b : lives du Marché (programme public, « Me rappeler », live de la boutique, réservation d'un créateur à l'heure, vue de l'équipe).
- **Chaîne compare-and-set** : `UPDATE … WHERE status = …` en tête de lot, puis chaque écriture dépendante avec `WHERE changes() = 1` ; un deuxième clic ou un webhook répété ne change rien. Les gains des publications, reprises et clôtures de campagnes viennent avec le lot campagnes.
- **Décomptes D1** : `meta.changes` d'un `DELETE` compte aussi les lignes supprimées en cascade ; tester `=== 0`, pas `!== 1`.
- **Gains d'une publication** (`src/post-money.ts`) : les montants sont calculés sur une lecture, puis tout le lot s'appuie sur un compare-and-set de cette lecture (vues de la publication, vues des autres publications de la tâche, gains du créateur niveau 1, marge de la campagne). Si quelque chose a bougé entre-temps, rien n'est écrit et le calcul recommence (3 essais). Les écritures suivantes repèrent le lot par le `reviewedAt` qu'il a posé.
- **Compteurs de vues** : YouTube, X et Telegram tournent dès maintenant ; TikTok, Instagram, Threads et Facebook passent par les connexions OAuth (lot 6), qui restent fermées tant que `OAUTH_CONNECTIONS_ENABLED` n'est pas à 1, comme sur le serveur actuel. Un passage du cron lit au plus 200 publications, à cause du nombre limité d'appels sortants par exécution.
- **Plafond mensuel** des annonceurs non vérifiés : vérifié par l'`INSERT … SELECT … WHERE` lui-même, donc deux envois simultanés ne passent pas tous les deux.
- **Risque connu** : les vidéos proches de 100 Mo touchent la limite de taille de requête des Workers (100 Mo sur le plan payant). À prévoir : envoi direct vers R2 par URL signée ou envoi en plusieurs morceaux, avant la bascule.
- **Lives de vente** (`src/live-offers.ts`) : chaque changement d'une offre est un lot dont la première ligne revérifie tout ce qui a été lu (statut, sessions en cours ou en vérification, `spent` et `refunded`). Le remboursement, les gains et la pénalité de retrait suivent avec `changes() = 1`, donc l'argent ne bouge qu'une fois même sur un double clic. La dernière place d'une offre est prise par l'`INSERT … SELECT … WHERE` lui-même (offre ouverte et places comptées dans la même instruction). Une réservation à l'heure vérifie dans son `INSERT` que le créateur n'a pas déjà un live à cette heure, et le séquestre passe par le trigger `Transaction_no_overdraft`. Les offres terminées sont closes par le cron toutes les 10 minutes (5 sur le serveur actuel).
- **Lecture des lives** (`src/live.ts`) : un Durable Object par session tient le WebSocket TikTok, enregistre les commentaires dans D1 (numéros masqués) et les fait lire par Claude par lots, avec les mots-clés en secours. La session en cours est gardée dans son stockage : une alarme toutes les minutes reconnecte un lecteur que Cloudflare a déplacé, là où le serveur actuel demandait au vendeur de cliquer sur « Reprendre ». Le paiement à l'arrêt (et la décision de l'équipe) suit le même schéma que les offres : la première ligne fige `spent`, `refunded`, le statut de paiement de la session et, au niveau 1, les gains déjà reçus. Les frais du live du vendeur sont pris dans la même instruction que le démarrage, seulement si le solde les couvre.
- **Marché et Zedeka** (`src/market.ts`, `src/zedeka.ts`) : une commande et le compteur du produit partent dans le même lot. Une livraison change de statut seulement depuis celui qui a été lu, donc un webhook et la synchronisation du cron arrivés ensemble ne préviennent la boutique qu'une fois, et une livraison terminée ne se rouvre jamais. Le prix est crédité une seule fois : `creditedAt IS NULL` en tête de lot, puis le gain avec `changes() = 1`. Les livraisons ouvertes sont relues par le cron toutes les 10 minutes. SQLite ne met en minuscules que les lettres ASCII : la ville d'une boutique est donc comparée dans le Worker (« KPALIMÉ » trouve « Kpalimé »), et la recherche par mot reste insensible à la casse seulement pour les lettres sans accent.
- **Rappels des lives** : un second cron, chaque minute, n'envoie que les « Me rappeler » (le serveur actuel les envoie aussi chaque minute). Chaque rappel est marqué envoyé avant la notification, donc deux passages n'en envoient qu'un.
- **Passerelles de paiement** (FedaPay, CinetPay, Flutterwave) copiées telles quelles du backend, avec une petite couche `nest-shim.ts`. La bêta tourne en `PAYMENT_MODE=local` : aucun argent réel.

## 9. Phase 3 : le site web sur Workers

- **Sans toucher au site actuel.** `cloudflare/web/build.sh` copie `frontend/web` dans `cloudflare/web/.build`, y ajoute la configuration Cloudflare et construit avec OpenNext. `frontend/web` ne change pas : une fusion ne redéploie donc pas viewzo.app.
- **Next.js 16.4.6 pour la copie Cloudflare.** OpenNext 1.21 demande au moins 16.4.5 ; le site est en 16.4.2. Depuis l'étape « protéger », `frontend/web` a la même version.
- **Cache Components coupés.** Avec eux, chaque page reste bloquée dans workerd (OpenNext ne les gère pas encore). Le site n'utilise pas `"use cache"` : les pages perdent seulement leur coque statique et sont rendues à chaque visite. À réactiver quand OpenNext les prendra en charge.
- **Essai en local** : site sur workerd et API Cloudflare (`wrangler dev`, D1 locale). Accueil, connexion par e-mail et mot de passe, tableau de bord, Marché et back-office s'affichent ; les en-têtes de sécurité (CSP, X-Frame-Options) sont bien envoyés.
- **CI** : le job `web` de `cloudflare-probe.yml` construit le site et vérifie que les pages principales répondent. `cloudflare-beta.yml` le déploie sur `beta.viewzo.app` une fois les secrets Cloudflare en place.
- **Pourquoi OpenNext plutôt que vinext** : Cloudflare conseille vinext pour les nouveaux projets, mais vinext réécrit Next.js sur Vite et ne couvre pas tout. OpenNext fait tourner le vrai Next.js du site, sans réécriture.

## 10. Phase 4 : une copie réelle dans la bêta

- **Source** : la sauvegarde quotidienne de la production, déjà dans le bucket R2 `viewzo-backups` (faite chaque nuit à 3 h UTC par `deploy/backup` sur le serveur). Le serveur et sa base ne sont ni contactés ni modifiés.
- **Lancement** : à la main, workflow « Cloudflare beta » (`.github/workflows/cloudflare-beta.yml`) lancé avec la case `import_production`. Il prend la sauvegarde la plus récente des 14 derniers jours, ou celle qu'on lui donne.
- **Étapes** (`cloudflare/api/scripts/import-beta.sh`) : restauration dans un PostgreSQL jetable du runner, export de chaque table, conversion pour D1, essai sur une D1 locale, puis la D1 `viewzo-beta` est vidée et remplie, les gardes de l'argent remises après l'import.
- **Contrôles** (`scripts/verify-beta.mjs`) : même nombre de lignes dans chaque table, même argent par type et statut de transaction, gardes en place. La durée de chaque étape et la taille de la base vont dans le résumé du workflow.
- **Confidentialité** : le dépôt est public, donc ses journaux CI aussi. Les scripts n'affichent ni lignes ni montants, et rien n'est gardé comme artefact.
- **Dans la bêta** : pas de vrais paiements (`PAYMENT_MODE=local`), pas d'e-mails ni de SMS (codes et mails seulement journalisés), donc les vrais utilisateurs ne reçoivent rien. Les photos d'identité et autres fichiers restent sur le serveur ; ils seront copiés vers R2 à la bascule.
- **Relancer** le workflow remplace simplement le contenu de la bêta par une copie plus récente.


## 11. Phase 5 : la bascule

Go de Rachade le 13 décembre (« passe à la phase 5 », coupure « maintenant »). Workflow « Cloudflare production » (`.github/workflows/cloudflare-production.yml`), lancé à la main, une action à la fois :

1. **prepare** (aucune coupure) : D1 `viewzo` et R2 `viewzo-files` en juridiction UE. Les réglages du conteneur API du serveur deviennent des secrets du Worker `viewzo-api`. Ils passent par l'accès SSH déjà utilisé pour les déploiements, et personne ne les voit. Les fichiers envoyés sont copiés dans R2 sous les mêmes clés. Le Worker est déployé sur son adresse workers.dev, sans tâches planifiées, et doit répondre 200 (sinon un réglage de production manque, voir `src/config-check.ts`).
2. **cutover** (environ 10 minutes sans API) : construction du site d'abord, puis arrêt de l'API du serveur, dernier `pg_dump`, import et contrôles (comme la phase 4), fichiers ajoutés entre-temps. Ensuite api.viewzo.app passe sur le Worker avec ses tâches, et viewzo.app et www sur le Worker web. Les enregistrements DNS d'avant sont gardés dans R2 (privé). Si quelque chose échoue avant le changement d'adresses, l'API du serveur redémarre seule.
3. **rollback** : les trois adresses reviennent au serveur et son API redémarre. Ce qui a été écrit sur Cloudflare entre-temps n'y est pas recopié.

Après la bascule, le fichier `deploy/SERVER_RETIRED` empêche le workflow Deploy de relancer l'API du serveur. Sinon, elle tournerait à côté du Worker, avec ses tâches et les vraies clés. Le serveur garde PostgreSQL et ses sauvegardes, en secours, 2 à 4 semaines (phase 6).

**Fait le 13 décembre 2026** : 3ᵉ essai réussi, coupure de 68 secondes. 109 lignes dans 40 tables, l'argent identique et les gardes en place. api.viewzo.app/health et viewzo.app/login répondent 200 depuis les Workers. Les deux premiers essais sont revenus seuls au serveur : le premier à cause d'un enregistrement DNS restant, le deuxième à cause du cache DNS du runner (coupures d'environ 7 et 3 minutes). `deploy/SERVER_RETIRED` est en place.


## 12. Fin du serveur

Le 13 décembre 2026, la base du serveur a été copiée une dernière fois dans R2, ses services arrêtés, puis la machine Hetzner et ses adresses IP supprimées. Le 31 décembre, ses restes ont été retirés : le dossier `deploy/`, les actions prepare, cutover, rollback et retire du workflow « Cloudflare production », l'environnement `prodprep`, `copy-uploads.sh`, les secrets SSH, la clé R2 de l'ancienne sauvegarde et les anciennes sauvegardes PostgreSQL de R2 (bucket `viewzo-backups` supprimé). L'ancien import de la bêta depuis PostgreSQL (`import-beta.sh`, `pg-to-d1.mjs`, le schéma figé `scripts/legacy/`) a suivi après la PR 89. Les sections ci-dessus restent comme historique. Ce qui servait encore dans le guide du serveur est dans [`EXPLOITATION.md`](EXPLOITATION.md).
