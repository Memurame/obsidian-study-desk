# Study Desk für Obsidian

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
- **✍️ In Notiz schreiben**: In jeder Notiz (Knopf „Claude“ oben, Rechtsklick im Editor oder Befehlspalette) Claude einen Auftrag geben – die Antwort wird im Obsidian-Format (Callouts, LaTeX, Tabellen, Mermaid …) an der Cursorposition, unter bzw. anstelle der Markierung oder am Ende eingefügt. Die Überschriftenebene passt sich der Stelle an. Screenshots lassen sich mit Strg+V, per Drag & Drop oder über „🖼 Bild…“ mitschicken. Beginnt die Antwort mit „# Titel“, wird eine „Unbenannt“-Notiz danach benannt; Eigenschaften (Frontmatter) aus der Antwort landen in den Eigenschaften der Notiz. Auf Wunsch erstellt Claude zusätzlich ein eigenständiges PDF zum Abgeben und Präsentieren – als **Kurzzusammenfassung** (1 A4-Seite), als **Handout** (2–3 A4-Seiten) oder als **Präsentation** (Folien quer). Claude gestaltet es frei als HTML-Seite (eigenes Layout, Karten, Infografiken, SVG-Diagramme – wie ein Artifact im Browser), das Plugin druckt sie 1:1 als PDF – gespeichert als „<Thema> – Zusammenfassung.pdf“, „<Thema> – Handout.pdf“ bzw. „<Thema> – Präsentation.pdf“ neben der Notiz, mit Name und Datum. In den Einstellungen lassen sich Anweisungen hinterlegen, die immer mitgeschickt werden.
- **📅 Tagesnotizen für Lehrmittel**: Bei großen PDFs (z.B. einem ganzen Lehrmittel) landen Lösungen in einer Notiz pro Unterrichtstag: `<Lehrmittel> – Notizen/2026-11-28 <Lehrmittel>.md`, mit Seitenzahlen in den Eigenschaften, einer `Übersicht.base` (Bases-Tabelle aller Tage) und einem Eintrag in Obsidians Tagesnotiz unter „## Unterricht“. Ziel, Datum und Seitenbereich sind pro Anfrage wählbar; die Wahl wird pro Dokument gemerkt.
- Konvertierte Dateien werden in `~/.cache/obsidian-study-desk` gecacht – **nicht im Vault**, damit Sync-Dienste (z.B. Proton Drive) keinen Ballast synchronisieren.

## Voraussetzungen

- Obsidian Desktop (Linux, macOS, Windows)
- [LibreOffice](https://www.libreoffice.org/) – für Seitenansicht, PowerPoint und Bearbeiten
- [Claude Code](https://claude.com/claude-code) (`claude` CLI, angemeldet) – für „Aufgaben lösen“

NixOS:
```nix
environment.systemPackages = [ pkgs.libreoffice ];
```
Pfade unter `/run/current-system/sw/bin`, `~/.nix-profile/bin` und `/etc/profiles/per-user/$USER/bin` werden automatisch erkannt.

## Installation

Study Desk ist im [offiziellen Community-Plugin-Verzeichnis](https://community.obsidian.md/plugins/study-desk-claude). Der einfachste Weg ist **Variante A** – Updates laufen dann ganz normal über Obsidian.

### Vorbereitung (einmalig)

1. Obsidian öffnen → **Einstellungen** (Zahnrad unten links) → **Community-Plugins**.
2. Falls dort „Eingeschränkter Modus“ aktiv ist: **Community-Plugins aktivieren** (bzw. „Eingeschränkten Modus ausschalten“).

### Variante A: Aus dem Community-Verzeichnis (empfohlen)

1. Einstellungen → Community-Plugins → **Durchsuchen**.
2. Nach **Study Desk** suchen → **Installieren** → **Aktivieren**.

Oder direkt über die [Plugin-Seite](https://community.obsidian.md/plugins/study-desk-claude) → „Add to Obsidian“.

Updates: Einstellungen → Community-Plugins → **Nach Updates suchen**.

### Variante B: Über BRAT (Vorabversionen direkt von GitHub)

1. Einstellungen → Community-Plugins → **Durchsuchen** → nach **BRAT** („Obsidian42 - BRAT“) suchen → **Installieren** → **Aktivieren**.
2. Befehlspalette (`Strg+P`) → **BRAT: Plugins and themes: Add a beta plugin for testing**.
3. Als Repository eintragen: `https://github.com/Memurame/obsidian-study-desk` → Version „Latest version“ → **Add plugin**.
4. Einstellungen → Community-Plugins → **Study Desk** einschalten.

Updates: BRAT prüft beim Start von Obsidian auf neue Versionen (oder manuell per Befehl **BRAT: Check for updates to all beta plugins**).

### Variante C: Manuell aus einem Release

1. Auf der [Release-Seite](https://github.com/Memurame/obsidian-study-desk/releases/latest) die drei Dateien **`main.js`**, **`manifest.json`** und **`styles.css`** herunterladen.
2. Im Vault den Ordner `.obsidian/plugins/study-desk-claude/` anlegen. Der Ordner `.obsidian` ist versteckt – im Dateimanager versteckte Dateien einblenden (Linux: `Strg+H`, macOS: `Cmd+Shift+.`, Windows: Ansicht → „Ausgeblendete Elemente“). Am einfachsten: Einstellungen → Community-Plugins → Ordner-Symbol neben „Installierte Plugins“ öffnet direkt den `plugins`-Ordner.
3. Die drei Dateien in diesen Ordner kopieren:
   ```
   <Vault>/.obsidian/plugins/study-desk-claude/
   ├── main.js
   ├── manifest.json
   └── styles.css
   ```
4. In Obsidian: Einstellungen → Community-Plugins → bei „Installierte Plugins“ auf **Neu laden** (↻) klicken → **Study Desk** einschalten.

Update: die drei Dateien durch die neuen ersetzen und Obsidian neu laden (`Strg+R` bzw. Befehl „Ohne Speichern neu laden“).

### Variante D: Aus dem Quellcode bauen

```sh
git clone https://github.com/Memurame/obsidian-study-desk.git
cd obsidian-study-desk
nix develop          # oder: Node.js (≥ 20) anders bereitstellen
npm install
npm run build
./install.sh ~/Pfad/zum/Vault     # kopiert main.js, manifest.json, styles.css
```

Danach in Obsidian: Einstellungen → Community-Plugins → **Study Desk** aktivieren (bzw. `Strg+R` nach einem Update).

### Nach der Installation

- Einstellungen → **Study Desk**: Pfade zu LibreOffice und `claude` prüfen (werden normalerweise automatisch gefunden), Standard-Modell und Effort wählen.
- Test: eine `.docx`- oder `.xlsx`-Datei in den Vault legen und anklicken – sie sollte direkt in Obsidian angezeigt werden.
- Claude Code einmal im Terminal starten (`claude`) und anmelden, falls noch nicht geschehen.

### Deinstallieren

Einstellungen → Community-Plugins → bei **Study Desk** auf das Papierkorb-Symbol. Den Cache kann man zusätzlich löschen: `~/.cache/obsidian-study-desk`.

## Datenschutz

„Aufgaben lösen“ schickt den Inhalt des Dokuments über Claude Code an Anthropic. Claude erhält nur das Read-Werkzeug in einem temporären Ordner außerhalb des Vaults und kann keine Dateien verändern; die Lösungs-Notiz schreibt das Plugin selbst.

## Disclosures (English)

Study Desk is **desktop only** and, in line with Obsidian's developer policies, discloses the following:

- **External programs:** The plugin launches locally installed programs: [LibreOffice](https://www.libreoffice.org/) (`soffice`) to convert and edit Office files, and [Claude Code](https://claude.com/claude-code) (`claude` CLI) for the AI features. Both are optional; without them only the basic viewers are available.
- **Network use:** The plugin itself makes no network requests. When you use an AI feature ("solve exercises", "write into note", snippets, PDF handouts), the selected document, note text or image is sent to **Anthropic** via Claude Code. Nothing is sent unless you trigger one of these actions.
- **Account / payment:** The AI features require a Claude account (subscription or API key) set up in Claude Code.
- **Files outside the vault:** Converted previews are cached in `~/.cache/obsidian-study-desk` (or `$XDG_CACHE_HOME`). Claude Code runs in a temporary folder outside the vault with read-only access; all notes and PDFs are written by the plugin itself.
- **No telemetry, no ads.**

## Lizenz

MIT
