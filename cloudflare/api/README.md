# Viewzo-API auf Cloudflare Workers

Die API von viewzo.app (seit dem 13.12.2026): Hono, Prisma und D1 (SQLite), Dateien in R2, TikTok-Lives in einem Durable Object, Hintergrundjobs per Cron. **Neuerungen kommen nur hierher.** Das alte Backend (`backend/`) wurde nach Commit `599af22` entfernt.

| Ordner | Inhalt |
| --- | --- |
| `src/index.ts` | alle Routen |
| `src/jobs.ts` | Jobs alle 10 Minuten (Views, Kampagnen abschließen, Sicherung …) und jede Minute (Live-Erinnerungen) |
| `src/backup.ts`, `src/alerts.ts` | tägliche Sicherung und Meldungen ans Team, siehe [`../SAUVEGARDES.md`](../SAUVEGARDES.md) |
| `prisma/schema.prisma` | die Tabellen |
| `migrations/` | die SQL-Änderungen, in der Reihenfolge ihrer Nummern |
| `test/` | Tests im Workers-Runtime mit lokaler D1 und R2 |

Wie der Umzug vom Server ablief, steht auf Französisch in [`../PLAN-MIGRATION.md`](../PLAN-MIGRATION.md).

## Lokal ausführen

```bash
cd cloudflare/api
npm install          # erzeugt auch den Prisma-Client
npm test
npx wrangler d1 migrations apply viewzo-probe --local
echo 'JWT_SECRET=lokal-mindestens-32-zeichen-langes-geheimnis' > .dev.vars
npm run dev          # http://localhost:8787
```

## Datenbank ändern

1. Tabelle oder Spalte in `prisma/schema.prisma` ändern.
2. `npm run db:new -- kurzer_name` schreibt die nächste Migration, zum Beispiel `migrations/0004_kurzer_name.sql`.
3. Das SQL lesen. Prisma kennt die Trigger aus `0002_wallet_guards.sql` nicht: Baut eine Migration `Transaction` oder `Payment` neu auf (`DROP TABLE`), müssen die Trigger darin neu angelegt werden. Alte Zeilen brauchen für neue Pflichtspalten einen Wert.
4. `npx prisma generate`, dann `npm test`.

Das CI prüft, dass Schema und Migrationen übereinstimmen (`npm run db:check`), dass keine Migration aus `main` nachträglich geändert wurde und dass eine Sicherung sich in eine leere Datenbank zurückspielen lässt (`npm run restore:rehearse`).

## Push-Benachrichtigungen

`src/push.ts` schickt Benachrichtigungen, deren Kanal „App“ an ist, per Firebase Cloud Messaging (HTTP v1) an die Android-App. `notify()` markiert sie nur (`pushDue`), der Minuten-Cron schickt bis zu 100 pro Kontobasis und Minute; älter als eine Stunde fallen sie weg (die Glocke hat sie trotzdem). Das Token des Geräts steht an der Sitzung (`Session.pushToken`), Firebase-Ablehnungen 400/404 löschen es. Eingeschaltet mit dem Secret `FCM_SERVICE_ACCOUNT` (JSON-Schlüssel eines Dienstkontos des Firebase-Projekts), zuerst auf der Beta: `npx wrangler secret put FCM_SERVICE_ACCOUNT --env beta`. Ohne das Secret wird nichts markiert und nichts geschickt.

Dieselben Nachrichten gehen an Browser (Web-Push über Firebase): Die Seite „Notifications“ hat den Knopf „Activer les notifications“ (`frontend/web/src/lib/push.ts`), der Service Worker `frontend/web/public/push-sw.js` zeigt sie an und öffnet ihren Link. Das Token des Browsers steht ebenso an der Sitzung, die Web-App und der öffentliche VAPID-Schlüssel des Firebase-Projekts `viewzo-313bc` stehen in `push.ts`.

## Online stellen

Ein Merge auf `main` geht auf die Beta (beta.viewzo.app). Auf viewzo.app kommt er erst mit dem Workflow „Cloudflare production“, Aktion `deploy`.
