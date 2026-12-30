# Cocktails

Web-App zum Finden von Cocktails nach Zutaten, gedacht für den Home-Bildschirm des iPhones.
Hier liegt nur das Programm. Die Cocktails lädt man auf dem Gerät aus einer Datei; sie werden samt
Bewertungen und Änderungen nur dort gespeichert und nie hochgeladen.

## Veröffentlichen (GitHub Pages)

1. Auf GitHub ein öffentliches Repository anlegen, z. B. `cocktails`.
2. `index.html`, `app.js`, `style.css`, `sw.js`, `icon.png` und bei Bedarf diese `README.md` hochladen
   („Add file“ → „Upload files“). **Nicht** die Datei `cocktails.json`.
3. „Settings“ → „Pages“ → „Deploy from a branch“ → `main`, Ordner `/ (root)`.

Nach jeder Änderung an einer Datei in `sw.js` die `VERSION` erhöhen, sonst zeigen die Geräte weiter den alten Stand.

## Auf dem iPhone einrichten

1. `cocktails.json` in iCloud Drive ablegen. Das ist die Master-Datei.
2. Die Seite in Safari öffnen, „Teilen“ → „Zum Home-Bildschirm“.
3. Die App **vom Home-Bildschirm** öffnen und dort „Cocktails laden“ wählen (Safari und Home-Bildschirm
   haben getrennte Speicher).

Die App arbeitet mit einer eigenen Kopie. Damit Änderungen in die Master-Datei kommen: „Daten sichern“ →
„In Dateien sichern“ → denselben iCloud-Ordner wählen und die vorhandene `cocktails.json` ersetzen. Wer die App vom Home-Bildschirm löscht, löscht auch die Daten.

„Einstellungen sichern“ schreibt Ersatzregeln, Bewerter-Auswahl, „Nur alkoholfrei“, Sortierung und angehakte Zutaten in
`cocktails_settings.json`; sie gehört in denselben iCloud-Ordner. Geladen werden beide Dateien über „Datei laden“.

## Dateiformat

`{"cocktails": [{name, alcohol_ml, volume_ml, ratings: [Do, Ju, Ma, Mo], ingredients: {Zutat: Menge}, eigen, notiz, bild, bildquelle}],
"ingredients_meta": [{name, group, alcohol_percent}], "zutatenlisten": [{name, zutaten}]}`

Mengen sind Text: Zahl in cl, `x` für „nach Bedarf“ oder mit eigener Einheit wie `50 g`. `zutatenlisten` ist optional.
`eigen: true` kennzeichnet auf dem Gerät angelegte Cocktails; nur sie lassen sich ganz bearbeiten und löschen.
`bild` ist ein JPEG als `data:`-Adresse, `bildquelle` fehlt bei eigenen Fotos.

Eine Bilddatei `{"cocktailbilder": [{name, bild, quelle}]}` ergänzt Bilder, ohne sonst etwas zu ändern oder eigene Fotos
zu ersetzen. Bilder und Cocktaildaten nicht ins Repository hochladen.
