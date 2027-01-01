# Study Desk für Obsidian

Study Desk macht Obsidian zum Lernplatz: **Word-, Excel- und PowerPoint-Dateien direkt in Obsidian ansehen**, mit LibreOffice bearbeiten und **Aufgaben mit Claude lösen lassen**, ganze Dokumente oder nur einen markierten Ausschnitt. Die Lösungen landen als Notizen in deinem Vault.

![Knöpfe in der Dokumentansicht](https://raw.githubusercontent.com/Memurame/obsidian-study-desk/main/docs/images/office-knoepfe.png)

## Inhalt

- [Funktionen](#funktionen)
- [Voraussetzungen](#voraussetzungen)
- [Installation](#installation)
- [Erste Schritte](#erste-schritte)
- [Datenschutz](#datenschutz)
- [Disclosures (English)](#disclosures-english)

## Funktionen

### Office-Dateien direkt in Obsidian ansehen

Einfach die Datei im Vault anklicken, ein externes Programm ist nicht nötig.

| Format | Darstellung |
|---|---|
| Word (`.docx`, `.doc`, `.odt`, `.rtf`) | Originalgetreue Seitenansicht oder schneller Fliesstext-Modus, Text markierbar |
| Excel (`.xlsx`, `.xlsm`, `.xls`, `.ods`) | Tabelle mit Spalten- und Zeilenköpfen, Blatt-Tabs, verbundenen Zellen, Formeln als Tooltip |
| PowerPoint (`.pptx`, `.ppt`, `.odp`) | Folien als Seiten, mit Zoom, Text markierbar |
| PDF | Obsidians eigener PDF-Viewer (oder PDF++), ergänzt um die Claude-Knöpfe |

### Knöpfe in der Dokumentansicht

- **Bearbeiten** öffnet die Datei in LibreOffice. Sobald du dort speicherst, lädt die Ansicht in Obsidian automatisch neu.
- **Aufgaben lösen** schickt das Dokument an Claude. Claude löst alle Aufgaben und schreibt die Lösungen in eine Notiz `<Dokument> – Lösungen.md` im selben Ordner, mit Link zurück aufs Dokument.
- **Ausschnitt**: Du ziehst mit der Maus einen Rahmen um eine Aufgabe, und nur dieser Bildausschnitt geht an Claude. Die Antwort kommt zusammen mit dem Bild in die Lösungs-Notiz.

In PDFs erscheinen die Knöpfe **Aufgaben lösen** und **Ausschnitt** oben in der Titelleiste:

![Knöpfe im PDF-Viewer](https://raw.githubusercontent.com/Memurame/obsidian-study-desk/main/docs/images/pdf-knoepfe.png)

Vor dem Senden fragt ein Fenster, was Claude tun soll. Dort wählst du auch, wo die Antwort gespeichert wird, und welches Modell und welche Komplexität Claude verwendet:

![Dialog „Ausschnitt an Claude“](https://raw.githubusercontent.com/Memurame/obsidian-study-desk/main/docs/images/ausschnitt-dialog.png)

- **Modell** (Fable, Opus, Sonnet, Haiku) und **Komplexität** (Effort) stellst du in den Einstellungen als Standard ein und kannst sie pro Anfrage ändern.
- **Seitentext als Kontext mitschicken** gibt Claude zusätzlich den Text der ganzen Seite, damit es den Ausschnitt besser einordnen kann.
- Mit `Strg+Enter` wird direkt gesendet.

### Claude in Notizen schreiben lassen

In jeder Notiz kannst du Claude einen Auftrag geben: über den Knopf **Claude** oben, mit Rechtsklick im Editor oder über die Befehlspalette.

- Die Antwort kommt im Obsidian-Format (Callouts, LaTeX, Tabellen, Mermaid-Diagramme …). Sie wird an der Cursorposition eingefügt, unter oder anstelle einer Markierung, oder am Ende der Notiz.
- Die Überschriften passen sich der Stelle an, an der die Antwort eingefügt wird.
- **Bilder** schickst du mit `Strg+V`, per Drag & Drop oder über „🖼 Bild…“ mit.
- Beginnt die Antwort mit „# Titel“, wird eine Notiz „Unbenannt“ automatisch so umbenannt. Eigenschaften (Frontmatter) aus der Antwort landen in den Eigenschaften der Notiz.
- **PDF zum Abgeben oder Präsentieren:** Auf Wunsch erstellt Claude zusätzlich ein gestaltetes PDF, wahlweise als
  - **Kurzzusammenfassung** (1 A4-Seite),
  - **Handout** (2–3 A4-Seiten) oder
  - **Präsentation** (Folien im Querformat).

  Es wird neben der Notiz gespeichert, z.B. als „<Thema> – Handout.pdf“, mit deinem Namen und dem Datum.
- In den Einstellungen kannst du eigene Anweisungen hinterlegen, die Claude jedes Mal mitbekommt.

### Tagesnotizen für Lehrmittel

Bei grossen PDFs wie einem ganzen Lehrmittel landen die Lösungen in **einer Notiz pro Unterrichtstag** statt in einer riesigen Lösungs-Notiz:

- Die Notizen liegen in `<Lehrmittel> – Notizen/2026-11-28 <Lehrmittel>.md`, mit den bearbeiteten Seitenzahlen in den Eigenschaften.
- Eine `Übersicht.base` listet alle Tage als Tabelle auf.
- In Obsidians Tagesnotiz erscheint unter „## Unterricht“ ein Link auf den Eintrag.
- Ziel, Datum und Seitenbereich wählst du pro Anfrage. Die Wahl wird pro Dokument gemerkt.

### Kein Ballast im Vault

Die Vorschauen werden in `~/.cache/obsidian-study-desk` zwischengespeichert, **nicht im Vault**. Sync-Dienste wie Proton Drive müssen also keine Zusatzdateien synchronisieren.

## Voraussetzungen

| Was | Wofür |
|---|---|
| Obsidian Desktop (Linux, macOS, Windows), ab Version 1.11.4 | – |
| [LibreOffice](https://www.libreoffice.org/) | Seitenansicht von Word, PowerPoint und Bearbeiten |
| [Claude Code](https://claude.com/claude-code) (`claude`, angemeldet) **oder** ein [API-Key](https://platform.claude.com/) von Anthropic | alle Claude-Funktionen |

Ohne LibreOffice funktionieren Excel und die Fliesstext-Ansicht für `.docx` trotzdem. Ohne Claude Code und ohne API-Key fehlen nur die Claude-Funktionen.

**NixOS:**

```nix
environment.systemPackages = [ pkgs.libreoffice ];
```

Programme unter `/run/current-system/sw/bin`, `~/.nix-profile/bin` und `/etc/profiles/per-user/<benutzer>/bin` werden automatisch gefunden.

## Installation

### Aus dem Community-Verzeichnis (empfohlen)

Study Desk ist im [offiziellen Community-Plugin-Verzeichnis](https://community.obsidian.md/plugins/study-desk-claude).

1. In Obsidian **Einstellungen** → **Community-Plugins** öffnen.
2. Falls nötig, den **eingeschränkten Modus ausschalten**.
3. **Durchsuchen** → nach **Study Desk** suchen → **Installieren** → **Aktivieren**.

Oder direkt über die [Plugin-Seite](https://community.obsidian.md/plugins/study-desk-claude) → **Add to Obsidian**.

Updates kommen ganz normal über Einstellungen → Community-Plugins → **Nach Updates suchen**.

<details>
<summary><b>Andere Wege: BRAT, manuell oder aus dem Quellcode</b></summary>

#### Über BRAT (Vorabversionen direkt von GitHub)

1. Im Community-Verzeichnis das Plugin **BRAT** installieren und aktivieren.
2. Befehlspalette (`Strg+P`) → **BRAT: Add a beta plugin for testing**.
3. Repository `https://github.com/Memurame/obsidian-study-desk` eintragen → **Add plugin**.
4. Einstellungen → Community-Plugins → **Study Desk** einschalten.

#### Manuell aus einem Release

1. Von der [Release-Seite](https://github.com/Memurame/obsidian-study-desk/releases/latest) **`main.js`**, **`manifest.json`** und **`styles.css`** herunterladen.
2. Die drei Dateien in den Ordner `<Vault>/.obsidian/plugins/study-desk-claude/` kopieren (Ordner anlegen, falls nötig).
   Tipp: Der Ordner `.obsidian` ist versteckt. Unter Einstellungen → Community-Plugins öffnet das Ordner-Symbol neben „Installierte Plugins“ direkt den `plugins`-Ordner.
3. Einstellungen → Community-Plugins → **Neu laden** (↻) → **Study Desk** einschalten.

#### Aus dem Quellcode bauen

```sh
git clone https://github.com/Memurame/obsidian-study-desk.git
cd obsidian-study-desk
nix develop          # oder Node.js ≥ 20 anders bereitstellen
npm install
npm run build
./install.sh ~/Pfad/zum/Vault
```

Danach in Obsidian **Study Desk** aktivieren bzw. nach einem Update `Strg+R` drücken.

</details>

## Erste Schritte

1. **Claude verbinden**, auf einem von zwei Wegen:
   - **Claude Code (lokal):** einmal im Terminal `claude` starten und anmelden, falls noch nicht geschehen.
   - **API-Key:** in der [Anthropic Console](https://platform.claude.com/) einen Key erstellen. Dann in Obsidian unter Einstellungen → **Study Desk** → **Claude-Verbindung** „API-Key“ wählen, den Key hinterlegen und auf **Testen** klicken. Abgerechnet wird pro Anfrage, getrennt vom Claude-Abo. Setze in der Console am besten ein Ausgabenlimit. Pro Anfrage dürfen die Dateien zusammen höchstens ca. 23 MB gross sein, bei grösseren Dokumenten wählst du einzelne Seiten.
2. **Einstellungen prüfen:** Einstellungen → **Study Desk**. Dort steht, ob LibreOffice und Claude Code gefunden wurden. Sonst trägst du den Pfad von Hand ein. Hier wählst du auch Standard-Modell, Komplexität und deinen Namen für die PDFs.
3. **Ausprobieren:** eine `.docx`- oder `.xlsx`-Datei in den Vault legen und anklicken. Sie öffnet sich direkt in Obsidian. Dann auf **Aufgaben lösen** oder **Ausschnitt** klicken.

**Deinstallieren:** Einstellungen → Community-Plugins → bei **Study Desk** auf das Papierkorb-Symbol. Den Zwischenspeicher `~/.cache/obsidian-study-desk` kannst du danach von Hand löschen.

## Datenschutz

- Inhalte gehen **nur an Anthropic, und nur wenn du selbst eine Claude-Funktion auslöst**: das Dokument (bzw. die gewählten Seiten), der Ausschnitt oder der Notiztext, den du mitschickst, dazu deine Anweisungen.
- Beim **Schreiben in eine Notiz** gehen zusätzlich die Namen anderer Notizen und die Pfade von Dokumenten im Vault mit, damit Claude passende Links setzen kann. Ihr Inhalt wird nicht mitgeschickt.
- **Mit API-Key** hat Claude keinen Zugriff auf deinen Computer. Es sieht nur, was in der Anfrage steht.
- **Mit Claude Code** arbeitet Claude in einem temporären Ordner ausserhalb des Vaults und darf nur dort lesen. Hast du in deinen eigenen Claude-Code-Einstellungen weitere Leserechte erlaubt, gelten diese auch hier.
- Die Notizen und PDFs schreibt immer das Plugin selbst.
- Der API-Key liegt in Obsidians Schlüsselspeicher auf dem Gerät, nicht im Vault.
- Keine Telemetrie, keine Werbung.

## Disclosures (English)

Study Desk is **desktop only** and, in line with Obsidian's developer policies, discloses the following:

- **External programs:** The plugin launches locally installed programs: [LibreOffice](https://www.libreoffice.org/) (`soffice`) to convert and edit Office files, and [Claude Code](https://claude.com/claude-code) (`claude` CLI) for the AI features, unless you use an API key instead. Both are optional; without them only the basic viewers are available.
- **Network use:** When you use an AI feature ("solve exercises", "write into note", snippets, PDF handouts), the selected document, note text or image is sent to **Anthropic**, either via Claude Code or, if you choose the API key option, directly to `api.anthropic.com`. "Write into note" also sends the names of other notes and the paths of documents in the vault, so that Claude can link to them. Nothing is sent unless you trigger one of these actions or test the API key in the settings.
- **Account / payment:** The AI features require a Claude account set up in Claude Code, or an Anthropic API key (billed per use). The key is kept in Obsidian's secret storage, not in the vault.
- **Files outside the vault:** Converted previews are cached in `~/.cache/obsidian-study-desk` (or `$XDG_CACHE_HOME`). Claude Code runs in a temporary folder outside the vault and may only read files there, unless your own Claude Code settings allow more; all notes and PDFs are written by the plugin itself.
- **No telemetry, no ads.**

## Lizenz

MIT
