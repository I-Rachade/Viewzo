# Viewzo

Plattform, auf der Annonceure Views kaufen und Creator die Inhalte auf ihren Netzwerken veröffentlichen. Grundlage ist das *Cahier des charges technique — Viewzo*.

Das frühere NestJS-Backend (`backend/`, PostgreSQL) ist seit dem 13.12.2026 nicht mehr online und wurde nach Commit `599af22` entfernt; `git checkout 599af22 -- backend` holt es zurück. Das eingefrorene PostgreSQL-Schema liegt für alte Sicherungen in `cloudflare/api/scripts/legacy/`.

Das Repository ist in unabhängige Bereiche getrennt. Jeder hat eigene Abhängigkeiten, eigene Tests und eine eigene CI. Sie sprechen nur über die REST-API miteinander.

| Ordner | Inhalt | Stack |
| --- | --- | --- |
| [`cloudflare/api/`](cloudflare/api/README.md) | REST-API, Geschäftslogik, Datenbank (online) | Cloudflare Workers, Hono, Prisma, D1 |
| [`frontend/web/`](frontend/web/README.md) | Creator-, Annonceur-Bereich und Back-Office | Next.js |
| [`frontend/mobile/`](frontend/mobile/README.md) | App für Creator, Annonceur und Prestataire | Flutter (Android, iOS) |
| [`studio/`](studio/build.sh) | Video-Studio (Modul `VIDEO_STUDIO`) auf studio.viewzo.app | OpenReel Video (MIT), statisch auf Cloudflare |

## Was schon funktioniert

- Anmeldung per SMS-Code (6 Ziffern, 5 Minuten gültig, max. 5 Versuche, 1 Code pro Minute). Der Versand läuft über Didit (`OTP_PROVIDER=didit`), in der Entwicklung steht der Code stattdessen im Backend-Log.
- Beim ersten Login bekommt jeder Nutzer seinen festen Prioritätsrang pro Land (Land aus der Telefonnummer). Die ersten `FOUNDER_BADGE_LIMIT` (Standard 1000) erhalten das Badge Fondateur.
- Ein Konto, bis zu drei Profile: Créateur, Annonceur, Prestataire créatif (jeweils Niveau 1).
- „Mes comptes“ (Web und Mobile): Creator tragen ihre Konten von Hand ein, mit Plattform, Kontoname oder Profil-Link und optional der Follower-Zahl (TikTok bis WhatsApp Statut, eins pro Netzwerk; dasselbe Konto nur einmal auf ganz Viewzo). Anonyme Konten sind verboten, der Creator bestätigt das beim Speichern. Jedes Konto bekommt einen Code `VZ-123456` für die Bio bzw. für die WhatsApp-Nachricht an die offizielle Prüfnummer des Landes und durchläuft die Status En vérification, Éligible, À corriger, Non éligible (neuer Versuch nach 30 Tagen) und Suspendu. Jede Entscheidung wird mit Begründung protokolliert.
- Automatische Vorprüfung beim Hinzufügen, wo die Plattform es offiziell erlaubt: YouTube (`YOUTUBE_API_KEY`), öffentliche Telegram-Kanäle (`TELEGRAM_BOT_TOKEN`) und Instagram-Business-/Creator-Konten (`INSTAGRAM_DISCOVERY_USER_ID`, `INSTAGRAM_DISCOVERY_TOKEN`). Das System trägt die Follower-Zahl ein und lehnt Konten ab, die es nicht gibt (YouTube) oder die weder Namen noch Profilbild haben. Alle anderen Plattformen prüft das Team im Back-Office; automatisch abgelehnte Konten stehen dort in einem eigenen Filter.
- Aufgaben auf Plattformen ohne geprüftes Konto erscheinen gesperrt und lassen sich nicht annehmen.
- Kompetenzformular (Backend und Mobile): Aufgabentypen, Spezialitäten, Gesicht, Material, 3 bis 5 Beispielvideos (Pflicht für eigene Videos), Sprachen, Länder und Städte, Themen, Verfügbarkeit.
- Kampagnen und Aufgaben (Backend, Web für Annonceure, Mobile für Creator): Annonceure legen Kampagnen an (Ziel, Länder, Zeitraum, Package, Budget, Plattformen mit Inhaltstyp, gelieferte Elemente, Vorgaben). Plattformen außerhalb von Package oder Budget werden mit Grund ausgegraut. Das Team prüft und gibt frei, danach sehen passende Creator die Aufgaben (berechtigtes Konto, Land, Kompetenzen, Niveau, nie eigene Kampagnen), nehmen sie an und reichen den Link ein.
- Wallet und Treuhand (Backend, Web und Mobile): Das Kampagnenbudget liegt im Treuhand, bevor Creator die Aufgaben sehen. Einzahlung und Auszahlung per Mobile Money über FedaPay (Togo, Benin), CinetPay (übrige frankophone Länder) oder Flutterwave (alle anderen). Annonceure bezahlen Kampagnen im Web aus dem Guthaben oder per Mobile Money. Gewinne werden ab dem Folgemonat auszahlbar, Auszahlungen ab Niveau 2 und nach Freigabe durch das Team.
- Back-office (Backend und Web unter `/staff`): Konten prüfen (auch per WhatsApp-Code), Kampagnen moderieren, Auszahlungen freigeben, Team-Mitglieder hinzufügen und entfernen, erlaubte Länder verwalten (Tab „Pays“). Jede Länderauswahl in Web und App bietet nur diese Länder an: geschlossen nur die Flagge, geöffnet Flagge und Name.
- Publikationen im Back-office (`/staff/publications`): jede Publikation mit Risiko-Score, gefiltert nach Status, Netzwerk, Land und Suche. Das Dossier einer Publikation zeigt den Verlauf der Views (Creator-Captures, automatische Abrufe, Freigaben des Teams), alle Captures mit Aufnahmezeit, Gerät, IP und Bild-Fingerabdruck, das Briefing, die Betrugssignale, den Creator und die Chronologie. Entscheidungen: Views validieren, Korrektur verlangen, ablehnen (bereits gutgeschriebene, noch gesperrte Gewinne werden storniert) oder das Konto sperren. Jede Entscheidung mit Begründung, die der Creator sieht.
- Creator-Akte (`/staff/createurs/<id>`): Konten, Profil, alle Publikationen, Auszahlungen, Kontoentscheidungen und Konten, die dasselbe Gerät nutzen.
- Betrugssignale: Sprung der Views, sinkende Zahlen, mehr Views als die Reichweite des Kontos, dieselbe Capture für mehrere Publikationen, Capture älter als die Annahme der Aufgabe, fehlende Aufnahmezeit, Link passt nicht zum Netzwerk, gemeinsames Gerät oder gemeinsame IP, frühere Ablehnungen. Ab Score 50 erscheint die Publikation unter „Alertes fraude“.
- WhatsApp Statut: Der Creator schickt in der App drei Captures (am Anfang, nach 12 Stunden, vor 24 Stunden) mit den sichtbaren Views und wird an fehlende erinnert.
- Automatischer Abruf der Views alle 10 Minuten, wo die Plattformen es erlauben: YouTube und X mit einem Schlüssel von Viewzo, Telegram ohne Schlüssel (öffentliche Kanäle), TikTok, Instagram, Facebook und Threads sobald der Creator sein Konto unter „Comptes connectés“ verbindet (zurzeit ausgeblendet, `OAUTH_CONNECTIONS_ENABLED=1` schaltet es wieder ein). Nicht möglich: Snapchat, LinkedIn-Privatprofile und WhatsApp Statut (dort bleiben die Captures).
- Creator (Web unter `/resultats` und App): validierte Views, Verdienst im Monat und gesamt, Validierungsquote, Status und Begründung jeder Publikation, Captures hochladen.
- Annonceure (Web unter `/campaigns/<id>`): Live-Bericht mit geprüften Views, Kosten pro 1 000 Views, Views pro Netzwerk und Land, Tageskurve, Galerie der validierten Publikationen und CSV-Export. Abgerechnet werden nur geprüfte Views.
- Benachrichtigungen (Web und App): neue Aufgabe, Erinnerung an eine Capture, Publikation validiert, zu korrigieren oder abgelehnt, Konto geprüft, Kampagne geprüft, Auszahlung.
- Modul „Vente en live TikTok“ (Backend, Web, App), standardmäßig aus. Ein Super-admin schaltet es im Back-office unter „Modules“ ein; solange es aus ist, sind Menüs und Seiten verborgen und die API antwortet 404 (`MODULE_OFF`). Annonceure pflegen einen Katalog (Preis, Bestand) und kündigen ein Live-Angebot an, ohne TikTok-Konto: Zeitraum, Anzahl Creator, Budget, Länder und ihre WhatsApp-Nummer. Das Budget geht aus dem Wallet in den Treuhandbetrag, das Team prüft das Angebot wie eine Kampagne. Creator mit der Kompetenz „Faire des lives de vente“ und mindestens 1 000 TikTok-Abonnenten nehmen es an (oder eine Einladung des Annonceurs), wählen ihre Uhrzeit im Zeitraum, ihr verifiziertes TikTok-Konto wird automatisch übernommen; die restlichen Plätze gehen an die Schnellsten. Jeder Creator-Live wird einzeln gelesen und nach den gleichzeitigen Zuschauern auf dem Höhepunkt bezahlt (pro 100 Zuschauer, Tarif pro Land im Back-office, ab 15 Minuten, höchstens Budget ÷ Plätze); ungewöhnliche Zuschauerzahlen (plötzlicher Sprung, mehr Zuschauer als Abonnenten) prüft das Team vor der Zahlung. Wer sich nach der Zusage zurückzieht oder den Live nicht macht, kann 10 Tage keine Lives annehmen, nach drei Rückzügen in Folge gar nicht mehr. Am Ende des Zeitraums kommt der nicht ausgegebene Betrag zurück. Macht der Annonceur seinen Live selbst, zahlt er beim Start eine feste Gebühr für das Lesen der Kommentare. Die Kommentare werden über `tiktok-live-connector` gelesen (inoffiziell, TikTok bietet dafür keine API), Claude erkennt Kaufabsichten und baut pro Käufer einen Warenkorb (ohne `ANTHROPIC_API_KEY`: Stichwortregeln). Telefonnummern in Kommentaren werden maskiert und nie gespeichert; jeder Käufer bekommt einen Code `VZ…` und die Antwort im Live schickt ihn per `wa.me`-Link zum WhatsApp des Annonceurs, der selbst liefert und kassiert. Die Verbindungen laufen im Speicher eines Prozesses; nach einem Neustart klickt man auf „Reprendre“. Ein Demo-Live mit Beispielkommentaren dient zum Ausprobieren und wird nicht bezahlt.
- Rechtliches und Konto (Web und App): Conditions, Confidentialité und Mentions légales; Zustimmung mit „18 Jahre oder älter“ bei der Anmeldung, ältere Konten werden einmal gefragt (neue Fassung: `TERMS_VERSION` in API und Web zusammen ändern). Unter `/profil`: Name, Nummer, E-Mail und Passwort ändern, Geräte abmelden, Daten herunterladen, Konto löschen. Die Angaben zum Betreiber und die Aufbewahrungsdauer bei Didit fehlen noch (`PUBLISHER`, `DIDIT_KEEPS` in `frontend/web/src/lib/legal.ts`); `LEGAL_DRAFT` kennzeichnet einen neuen, noch nicht bestätigten Text.
- Kampagnendateien bis 100 MB gehen in Teilen direkt in den Speicher und werden nach einer Unterbrechung fortgesetzt. Bilder der Captures werden 90 Tage nach Kampagnenende gelöscht, siehe [`cloudflare/SAUVEGARDES.md`](cloudflare/SAUVEGARDES.md).
- Web mit Menüleiste: Seitenmenü mit Wechsel Créateur/Annonceur und Back-office-Bereich für das Team, auf dem Handy Menü und Tab-Leiste unten.
- Web und Mobile: Login, Anzeige von Rang und Badge, Profile aktivieren, Logout.

## Schnellstart

```bash
# API (Terminal 1)
cd cloudflare/api
npm install
npx wrangler d1 migrations apply viewzo-probe --local
echo 'JWT_SECRET=lokal-mindestens-32-zeichen-langes-geheimnis' > .dev.vars
npm run dev -- --port 3001   # http://localhost:3001

# Web (Terminal 2)
cd frontend/web
npm install && cp .env.example .env.local
npm run dev                  # http://localhost:3000
```

Mobile-App: siehe [`frontend/mobile/README.md`](frontend/mobile/README.md).

## Deployment

Web und API laufen auf Cloudflare Workers. Ein Merge auf `main` geht auf die Beta (beta.viewzo.app); auf viewzo.app kommt er mit dem Workflow „Cloudflare production“, Aktion `deploy`. Tägliche Sicherungen, Wiederherstellung und Meldungen: [`cloudflare/SAUVEGARDES.md`](cloudflare/SAUVEGARDES.md). Der frühere Server wurde am 13.12.2026 gelöscht. Back-Office-Rollen, Schlüssel für den automatischen Abruf und Mobile-Builds: [`cloudflare/EXPLOITATION.md`](cloudflare/EXPLOITATION.md).

## Nächste Schritte

1. Plattform-Apps für den automatischen Abruf anlegen und prüfen lassen (siehe [`cloudflare/EXPLOITATION.md`](cloudflare/EXPLOITATION.md#lecture-automatique-des-vues)).
2. Push-Benachrichtigungen auf dem Handy (Firebase), bisher nur in der App und im Web.
3. Views aus Captures automatisch lesen (Texterkennung), Einstellungen pro Land im Back-Office.
