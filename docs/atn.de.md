# Listing auf addons.thunderbird.net

English: [atn.md](atn.md)

UniBird kann nicht auf addons.thunderbird.net (ATN) gelistet werden. Am 4. Dezember 2026 hat das Thunderbird-Team seine Pause bei der Prüfung von Add-ons mit Experiment-APIs dauerhaft gemacht: „New add-ons that use Experiment APIs will no longer be accepted on ATN. Existing add-ons may not add new Experiment APIs.“ (Mailingliste für Thunderbird-Add-ons, Thread „Temporary Pause on New Experiment API Add-on Reviews“ auf thunderbird.topicbox.com). UniBird braucht sein Experiment; ein Test von Thunderbirds `proxy`-API ohne Experiment ist in der README unter „Thunderbirds Sperre für Experiments“ zusammengefasst.

UniBird bleibt deshalb auf der GitHub-Release-Seite, und Thunderbird aktualisiert es von dort über `update_url` im Manifest. `npm run lint` lässt den Linter von ATN laufen und genau einen Befund durch, die Regel `update-url` für diese Adresse.
