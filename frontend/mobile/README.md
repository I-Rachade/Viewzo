# Viewzo mobile

Flutter-App für Android und iOS (Créateur, Annonceur, Prestataire in einer App).

```bash
flutter pub get
flutter run --dart-define=API_URL=http://10.0.2.2:3001   # Android-Emulator
flutter run --dart-define=API_URL=http://localhost:3001  # iOS-Simulator / Web
flutter test
```

## Test-APK

Die Action „Android APK“ baut bei jedem Merge in `main` eine installierbare APK, die mit `https://api.viewzo.app` spricht (von Hand startbar unter *Actions → Android APK → Run workflow*, dort auch mit anderer API-Adresse). Die Dateien liegen im Lauf unter *Artifacts* als `viewzo-apk`: `viewzo-arm64.apk` für die meisten Telefone, `viewzo-32bit.apk` für Android Go und Einsteigergeräte, `viewzo-universel.apk` wenn unklar. Die Größen stehen in der Zusammenfassung des Laufs. Sie ist mit dem Debug-Schlüssel signiert und nur zum Testen gedacht, nicht für den Play Store.

## Bildschirme

- Login per SMS-Code, Rang und Badge Fondateur, Profile aktivieren.
- Mit aktivem Profil Créateur: „Mes comptes“ (Netzwerke hinzufügen, Status und Prüfanleitung, WhatsApp-Nachricht direkt öffnen, erneut prüfen lassen, entfernen) und „Mes compétences“ (Kompetenzformular).
- Mit aktivem Profil Créateur: „Tâches“ (passende Aufgaben mit Briefing und Vergütung pro 1 000 Views annehmen, unter „Mes tâches“ den Link zur Veröffentlichung einreichen).
- „Mon portefeuille“ für alle Profile: verfügbares Guthaben, gesperrte Gewinne, Treuhand, Verlauf, Aufladen per Mobile Money, Auszahlung beantragen (ab Niveau 2).

## Schwaches Netz

- Jede Lesung gibt nach 20 Sekunden auf und wird einmal wiederholt (auch bei 502, 503, 504 der API).
- Die letzte Antwort der Hauptlisten (`ApiClient.keptPaths`: Konto, Aufgaben, Publikationen, Kampagnen, Wallet, Benachrichtigungen, Module) bleibt im App-Speicher des Telefons. Ohne Netz zeigt die App sie mit dem Band „Hors ligne · mis à jour il y a …“; ein Tipp darauf liest alles neu. Die App öffnet so auch ohne Netz.
- Eine Ablehnung der API (401, 403, 404 …) wird nie durch die Kopie ersetzt. Beim Abmelden oder wenn die Sitzung endet, wird die Kopie gelöscht.

## Push-Benachrichtigungen (Android)

Die App holt beim Start ein Firebase-Token und gibt es der API (`PUT /me/notifications/push-token`); es hängt an der Sitzung und endet mit dem Abmelden. Ein Tipp auf die Benachrichtigung öffnet die passende Seite. Eingeschaltet wird das mit vier Repository-Variablen (*Settings → Secrets and variables → Actions → Variables*), die die Action „Android APK“ als `--dart-define` weitergibt: `FIREBASE_API_KEY`, `FIREBASE_APP_ID`, `FIREBASE_SENDER_ID`, `FIREBASE_PROJECT_ID` (aus der Firebase-Konsole, App `com.viewzo.viewzo`). Diese Werte sind nicht geheim. Ohne sie bleibt alles wie vorher. iOS braucht zusätzlich einen APNs-Schlüssel von Apple und kommt später.

