# Plan: Robuster DB-Dump-Import

Stand: 2026-12-16

## Ziel

Ein einziger Importweg. Formatfehler werden beim Upload erkannt und klar gemeldet.
Die SQL-Aufbereitung bleibt bei ddev, Knecht baut keinen ddev-Code nach.

## Erledigt

- Fehlgeschlagene Imports zeigen den Fehler des DB-Clients statt "exit status 1"
  (`server/utils/ddev-error.ts`, Commit auf `claude/affectionate-mayer-mnkiz8`).

## Schritte

1. **Issue/PR bei ddev**: `ImportDB` entfernt die MariaDB-Sandbox-Zeile
   (`/*M!999999\- enable the sandbox mode */`) nur beim Import aus einer Datei (`--file`),
   nicht über stdin. Knecht streamt über stdin. Belegt in v1.25.6 und `main`,
   `pkg/ddevapp/ddevapp.go`, `ImportDB`. Kein Test in ddev deckt stdin + Sandbox-Zeile ab.
2. **Nur noch ein Importweg**:
   - Notfall-Import beim Session-Start entfernen (`server/workflows/actions/ddev-start.ts`
     `dumpFile`, `server/daemon/envs.ts` `dbSource` und `import-db --file`).
   - Import alter Session-Archive mit `db.sql.gz` entfernen (vorher prüfen, ob es sie noch gibt).
   - Base fehlgeschlagen: Session bricht mit dem Fehler der Base ab.
   - Base unterbrochen oder Volume weg: Base automatisch neu bauen, Session wartet.
   - Branch mit anderer DB-Version als die Base: vorläufig mit klarer Meldung abbrechen
     (Empfehlung, noch nicht endgültig entschieden).
3. **Nur `.sql`, `.sql.gz`, `.zip` annehmen, mit schlankem Sniff beim Upload**:
   - Format an den ersten Bytes erkennen statt am Dateinamen, alles andere mit 422 ablehnen.
   - Erste KB des Inhalts prüfen: UTF-16/BOM, Postgres-Binärdump (`PGDMP`),
     MySQL-Dump bei Postgres-Projekt und umgekehrt.
   - Danach gibt es kein `ddev import-db --file` mehr, nur noch stdin.
   - Nicht: Prüfung auf abgeschnittene Dateien (meldet der Build schon), Sandbox-Erkennung (ddev-Fix).
4. **Echter Import-Test** in der bestehenden e2e-Suite (`.github/workflows/e2e.yml`,
   `test/e2e/boot.test.ts`): Beispiel-Dumps (mysqldump 8, mariadb-dump 11 mit Sandbox-Zeile,
   Craft-Backup mit `--no-autocommit`, Zip mit `__MACOSX`, Postgres-Klartext) gegen echte Datenbanken.
   Läuft auch bei jedem Anheben von `DDEV_VERSION`.
5. **Nach dem ddev-Release**: `DDEV_VERSION` im `Dockerfile` anheben, Test aus 4 prüft es.

## Bewusst nicht

- `ddev import-db` durch einen eigenen Befehl ersetzen.
- Kaputte Statements überspringen (`--force`): still fehlende Daten.
- Eigene SQL-Umschreibungen ohne konkreten Fall und Test.
