# Office Viewer für Obsidian

Word-, Excel- und PowerPoint-Dateien **direkt in Obsidian** anzeigen – ohne externes Programm. Dazu: Bearbeiten mit LibreOffice (Ansicht aktualisiert sich automatisch) und **Aufgaben im Dokument mit Claude Code lösen** lassen.

## Funktionen

| Format | Anzeige |
|---|---|
| Word (`.docx`, `.doc`, `.odt`, `.rtf`) | Originalgetreue Seitenansicht (oder schneller Fließtext-Modus), Text markierbar |
| Excel (`.xlsx`, `.xlsm`, `.xls`, `.ods`) | Tabelle mit Spalten-/Zeilenköpfen, Blatt-Tabs, verbundenen Zellen, Formeln als Tooltip |
| PowerPoint (`.pptx`, `.ppt`, `.odp`) | Folien als Seiten, Zoom, Text markierbar |
| PDF | Obsidians eingebauter Viewer (bzw. PDF++) – mit zusätzlichem Claude-Knopf |

- **✏️ Bearbeiten** öffnet die Datei in LibreOffice; nach dem Speichern lädt die Ansicht in Obsidian automatisch neu.
- **✂️ Ausschnitt**: Bereich auf einer Seite (PDF, Word, PowerPoint, Excel) mit der Maus markieren – nur dieser Bildausschnitt geht an Claude, die Antwort kommt samt Bild in die Lösungs-Notiz.
- **🤖 Aufgaben lösen**: Claude Code liest das Dokument (nur lesend), löst alle Aufgaben und schreibt die Lösungen in `<Dokument> – Lösungen.md` im selben Ordner, mit Link aufs Dokument. Modell (Fable/Opus/Sonnet/Haiku) und Komplexität (Effort) sind einstellbar – als Standard und pro Anfrage.
- **📅 Tagesnotizen für Lehrmittel**: Bei großen PDFs (z.B. einem ganzen Lehrmittel) landen Lösungen in einer Notiz pro Unterrichtstag: `<Lehrmittel> – Notizen/2026-11-28 <Lehrmittel>.md`, mit Seitenzahlen in den Eigenschaften, einer `Übersicht.base` (Bases-Tabelle aller Tage) und einem Eintrag in Obsidians Tagesnotiz unter „## Unterricht“. Ziel, Datum und Seitenbereich sind pro Anfrage wählbar; die Wahl wird pro Dokument gemerkt.
- Konvertierte Dateien werden in `~/.cache/obsidian-office-viewer` gecacht – **nicht im Vault**, damit Sync-Dienste (z.B. Proton Drive) keinen Ballast synchronisieren.

## Voraussetzungen

- Obsidian Desktop (Linux, macOS, Windows)
- [LibreOffice](https://www.libreoffice.org/) – für Seitenansicht, PowerPoint und Bearbeiten
- [Claude Code](https://claude.com/claude-code) (`claude` CLI, angemeldet) – für „Aufgaben lösen“

NixOS:
```nix
environment.systemPackages = [ pkgs.libreoffice ];
```
Pfade unter `/run/current-system/sw/bin`, `~/.nix-profile/bin` und `/etc/profiles/per-user/$USER/bin` werden automatisch erkannt.

## Bauen & Installieren

```sh
nix develop          # oder: Node.js anders bereitstellen
npm install
npm run build
./install.sh ~/Pfad/zum/Vault
```

Danach in Obsidian: Einstellungen → Community-Plugins → **Office Viewer** aktivieren (bzw. `Strg+R` nach einem Update).

## Datenschutz

„Aufgaben lösen“ schickt den Inhalt des Dokuments über Claude Code an Anthropic. Claude erhält nur das Read-Werkzeug in einem temporären Ordner außerhalb des Vaults und kann keine Dateien verändern; die Lösungs-Notiz schreibt das Plugin selbst.

## Lizenz

MIT
