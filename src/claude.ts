import { execFile, spawn, ChildProcess } from "child_process";
import { existsSync, promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { getPdfJs } from "./libs";

/** Finds and runs the Claude Code CLI in headless (-p) mode, read-only. */
export class ClaudeRunner {
	private detected: Promise<string | null> | null = null;
	private running = new Set<ChildProcess>();

	constructor(private getConfiguredPath: () => string) {}

	resetDetection() {
		this.detected = null;
	}

	detect(): Promise<string | null> {
		if (!this.detected) this.detected = this.doDetect();
		return this.detected;
	}

	private async doDetect(): Promise<string | null> {
		const home = os.homedir();
		const user = path.basename(home); // NixOS: /etc/profiles/per-user/<name>, Name = Home-Ordner
		const candidates = [
			this.getConfiguredPath(),
			`/etc/profiles/per-user/${user}/bin/claude`,
			path.join(home, ".nix-profile/bin/claude"),
			path.join(home, ".local/state/nix/profile/bin/claude"),
			"/run/current-system/sw/bin/claude",
			path.join(home, ".local/bin/claude"),
			path.join(home, ".claude/local/claude"),
			path.join(home, ".npm-global/bin/claude"),
			"/usr/local/bin/claude",
			"/usr/bin/claude",
		].filter(Boolean);
		for (const c of candidates) if (existsSync(c)) return c;
		return new Promise((resolve) =>
			execFile("claude", ["--version"], { timeout: 15000 }, (err) => resolve(err ? null : "claude"))
		);
	}

	/**
	 * Runs `claude -p` in `cwd` with only the Read tool available, limited to files in `cwd`.
	 * The prompt is passed via stdin; returns Claude's final answer as text.
	 */
	async run(prompt: string, cwd: string, model: string, effort: string, onProgress?: (s: string) => void): Promise<string> {
		const bin = await this.detect();
		if (!bin) {
			throw new Error("Claude Code (claude) wurde nicht gefunden. Pfad in den Plugin-Einstellungen angeben.");
		}
		const args = [
			"-p",
			"--output-format",
			"text",
			"--tools",
			"Read",
			"--allowedTools",
			"Read(./**)", // nur der Job-Ordner (cwd) …
			"--permission-mode",
			"dontAsk", // … alles andere wird verweigert
			"--no-session-persistence",
			"--strict-mcp-config",
		];
		if (model.trim()) args.push("--model", model.trim());
		if (effort.trim()) args.push("--effort", effort.trim());

		return new Promise((resolve, reject) => {
			const child = spawn(bin, args, { cwd, env: process.env, stdio: ["pipe", "pipe", "pipe"] });
			this.running.add(child);
			let out = "";
			let err = "";
			const started = Date.now();
			const tick = window.setInterval(() => {
				onProgress?.(`${Math.round((Date.now() - started) / 1000)} s`);
			}, 1000);
			const timeout = window.setTimeout(() => child.kill("SIGTERM"), 15 * 60 * 1000);
			child.stdout.on("data", (d: Buffer) => (out += d.toString()));
			child.stderr.on("data", (d: Buffer) => (err += d.toString()));
			child.on("error", (e) => {
				window.clearInterval(tick);
				window.clearTimeout(timeout);
				this.running.delete(child);
				reject(e);
			});
			child.on("close", (code) => {
				window.clearInterval(tick);
				window.clearTimeout(timeout);
				this.running.delete(child);
				if (code === 0 && out.trim()) resolve(out.trim());
				else reject(new Error(`Claude ist mit Fehler beendet (Code ${code}).\n${err || out}`.trim()));
			});
			child.stdin.end(prompt);
		});
	}

	cancelAll() {
		for (const c of this.running) c.kill("SIGTERM");
		this.running.clear();
	}
}

export const MODELS: Record<string, string> = {
	"": "Standard (Claude Code: wie dort eingestellt, API: Opus)",
	fable: "Fable – am stärksten",
	opus: "Opus – sehr stark",
	sonnet: "Sonnet – schnell & gut",
	haiku: "Haiku – am schnellsten",
};

export const EFFORTS: Record<string, string> = {
	"": "Standard",
	low: "Niedrig – schnell, einfache Aufgaben",
	medium: "Mittel",
	high: "Hoch – gründlich",
	xhigh: "Sehr hoch",
	max: "Maximum – für schwierige Aufgaben (langsam)",
};

/** Extracts plain text from a PDF, page by page. */
/** `labels`: page numbers to print for each page (e.g. original numbers of a page subset). */
export async function extractPdfText(data: Uint8Array, labels?: number[]): Promise<string> {
	const pdfjs = await getPdfJs();
	const doc = await pdfjs.getDocument({ data: data.slice() }).promise; // Kopie: pdf.js übernimmt den Puffer (detached)
	try {
		const parts: string[] = [];
		for (let i = 1; i <= doc.numPages; i++) {
			const page = await doc.getPage(i);
			const tc = await page.getTextContent();
			let line = "";
			const lines: string[] = [];
			for (const item of tc.items) {
				if (item.str === undefined) continue;
				line += item.str;
				if (item.hasEOL) {
					lines.push(line);
					line = "";
				}
			}
			if (line) lines.push(line);
			parts.push(`--- Seite ${labels?.[i - 1] ?? i} ---\n${lines.join("\n").trim()}`);
		}
		return parts.join("\n\n");
	} finally {
		void doc.destroy();
	}
}

export async function makeJobDir(base: string): Promise<string> {
	await fs.mkdir(base, { recursive: true });
	return fs.mkdtemp(path.join(base, "claude-"));
}

/** `attached` (all prompts): files are part of the request (API) instead of lying in the working folder (Claude Code). */
export function buildSnipPrompt(opts: { docName: string; page: number; pageText: string; instruction: string; style: string; attached: boolean }): string {
	return [
		...(opts.attached
			? [`Das angehängte Bild ist ein Ausschnitt aus Seite ${opts.page} des Dokuments "${opts.docName}".`]
			: [
					`Im aktuellen Ordner liegt ./ausschnitt.png – ein Bildausschnitt aus Seite ${opts.page} des Dokuments "${opts.docName}".`,
					`Lies das Bild ZUERST mit dem Read-Werkzeug.`,
			  ]),
		``,
		`Auftrag des Nutzers: ${opts.instruction.trim() || "Löse die Aufgabe in diesem Ausschnitt."}`,
		``,
		`Regeln für die Antwort:`,
		`- Antworte in der Sprache des Dokuments (normalerweise Deutsch).`,
		`- Gib NUR den Markdown-Inhalt für eine Obsidian-Notiz aus – keine Einleitung, keine Rückfragen.`,
		`- Beziehe dich auf den Inhalt des Ausschnitts. Bei Rechenaufgaben den Lösungsweg Schritt für Schritt, Formeln in LaTeX ($...$ / $$...$$).`,
		`- Wenn du dir unsicher bist oder etwas im Bild nicht lesbar ist, schreib es ehrlich dazu.`,
		opts.style.trim() ? `- Zusätzliche Wünsche des Nutzers (immer beachten): ${opts.style.trim()}` : ``,
		...(opts.pageText.trim()
			? [
					``,
					`Zum Kontext der automatisch extrahierte Text der ganzen Seite ${opts.page} (nur Hintergrund – der Auftrag bezieht sich auf den Ausschnitt):`,
					`=== SEITENTEXT ===`,
					opts.pageText.trim(),
					`=== ENDE ===`,
			  ]
			: []),
	]
		.filter((l, i, a) => !(l === "" && a[i - 1] === ""))
		.join("\n");
}

export function buildPrompt(opts: { docName: string; text: string; hasPdf: boolean; extra: string; style: string; pagesInfo?: string; attached: boolean }): string {
	return [
		`Du bekommst ein Schul-/Lerndokument namens "${opts.docName}". Darin stehen Aufgaben, Fragen bzw. Übungen.`,
		`Deine Aufgabe: Finde ALLE Aufgaben im Dokument und beantworte/löse jede davon vollständig und korrekt.`,
		``,
		`Regeln für die Antwort:`,
		`- Antworte in der Sprache des Dokuments (normalerweise Deutsch).`,
		`- Gib NUR den Markdown-Inhalt für eine Obsidian-Notiz aus – keine Einleitung wie "Hier sind die Lösungen", keine Rückfragen.`,
		`- Für jede Aufgabe eine Überschrift "### Aufgabe <Nummer/Titel wie im Dokument>", darunter kurz in einem Zitatblock (>) die Aufgabenstellung, dann die Lösung.`,
		`- Bei Rechenaufgaben den Lösungsweg Schritt für Schritt zeigen. Formeln in LaTeX mit $...$ bzw. $$...$$.`,
		`- Tabellen als Markdown-Tabellen.`,
		`- Wenn eine Aufgabe Informationen braucht, die nicht im Dokument stehen (z.B. eine Fallstudie, die fehlt), löse sie so gut wie möglich mit Allgemeinwissen und markiere das mit "> [!note] Annahme".`,
		`- Wenn du dir bei etwas unsicher bist, schreib es ehrlich dazu statt zu raten.`,
		opts.style.trim() ? `- Zusätzliche Wünsche des Nutzers (immer beachten): ${opts.style.trim()}` : ``,
		opts.extra.trim() ? `\nBesonderer Auftrag für dieses Mal: ${opts.extra.trim()}` : ``,
		``,
		opts.pagesInfo ? `WICHTIG: ${opts.pagesInfo}` : ``,
		opts.hasPdf && opts.attached
			? `Das Dokument ist als PDF angehängt. Unten steht zusätzlich der automatisch extrahierte Text. Bei Bildern, Diagrammen, Tabellen und Layout ist das PDF massgebend.`
			: opts.hasPdf
			? `Das Dokument liegt als PDF unter ./dokument.pdf im aktuellen Ordner. Unten steht der automatisch extrahierte Text. Wenn Bilder, Diagramme, Tabellen oder das Layout für die Aufgaben wichtig sind oder der Text unvollständig wirkt, lies ./dokument.pdf mit dem Read-Werkzeug.`
			: ``,
		``,
		`=== EXTRAHIERTER TEXT ===`,
		opts.text,
		`=== ENDE ===`,
	]
		.filter((l, i, a) => !(l === "" && a[i - 1] === ""))
		.join("\n");
}

export const SUMMARY_START = "<<<ZUSAMMENFASSUNG>>>";
export const SUMMARY_END = "<<<ENDE ZUSAMMENFASSUNG>>>";

/**
 * Takes the PDF summary out of Claude's answer: between the markers (also tolerates
 * variants like `**<<ZUSAMMENFASSUNG>>**`), or – if Claude left the markers out – from
 * the heading "# … – Zusammenfassung" to the end.
 */
export function extractSummary(raw: string): { rest: string; summary: string } {
	const start = /^[ \t>*_`]*<{2,}\s*ZUSAMMENFASSUNG\s*>{2,}[ \t*_`]*$/im;
	const end = /^[ \t>*_`]*<{2,}\s*ENDE ZUSAMMENFASSUNG\s*>{2,}[ \t*_`]*$/im;
	const stripEnd = (s: string) => s.replace(end, "").trim();
	const m = start.exec(raw);
	if (m) {
		const after = raw.slice(m.index + m[0].length);
		const e = end.exec(after);
		const summary = (e ? after.slice(0, e.index) : after).trim();
		const rest = (raw.slice(0, m.index) + (e ? after.slice(e.index + e[0].length) : "")).trim();
		return { rest, summary };
	}
	// Fallback: heading "# <Titel> – Zusammenfassung" (the last one, so a normal "## Zusammenfassung" section isn't hit)
	const heads = [...raw.matchAll(/^# [^\n]*(?:[–—-]\s*Zusammenfassung\s*$|\n+\*(?:Handout|Präsentation|Zusammenfassung)\*\s*$)/gim)];
	const h = heads[heads.length - 1];
	if (h && h.index !== undefined && h.index > 0) {
		return { rest: stripEnd(raw.slice(0, h.index)), summary: stripEnd(raw.slice(h.index)) };
	}
	return { rest: stripEnd(raw), summary: "" };
}

export type PdfKind = "" | "handout" | "slides" | "summary";

/** Name of each PDF kind – used in the title banner, file name and note link. */
export const PDF_LABEL: Record<Exclude<PdfKind, "">, string> = {
	handout: "Handout",
	slides: "Präsentation",
	summary: "Zusammenfassung",
};

/** Instructions for the separate PDF (summary, handout or slides) Claude writes after the note – as a freely designed HTML page. */
function pdfInstructions(kind: PdfKind, meta: string): string[] {
	if (!kind) return [];
	const landscape = kind === "slides";
	const scope =
		kind === "summary"
			? `Umfang: eine KURZZUSAMMENFASSUNG auf GENAU EINER A4-Seite (hoch) – das Wesentliche auf einen Blick.`
			: kind === "slides"
				? `Umfang: PRÄSENTATIONSFOLIEN, 8–12 Folien, jede Folie genau eine A4-Seite quer (297 × 210 mm, jede Folie ein eigenes Element mit festem Format und break-after: page). Titelfolie, Agenda, Inhaltsfolien, Fazit, Quellen. Wenig Text pro Folie, viel Grafik.`
				: `Umfang: ein HANDOUT, 2–3 A4-Seiten (hoch), zum Abgeben – Einleitung, Hauptteile, Praxisbeispiel, Fazit, Quellen.`;
	return [
		`- ZUSÄTZLICH: Schreibe ganz am Ende, nach dem Notizinhalt, ein eigenständiges Dokument zum Abgeben und Präsentieren vor Klasse und Lehrperson. Setze es zwischen zwei eigene Zeilen: ${SUMMARY_START} davor und ${SUMMARY_END} danach – diese Markierungen sind Pflicht (auch wenn die Notiz in einem Codeblock steht, dann NACH dem Codeblock). Das Plugin druckt es 1:1 als PDF.`,
		`  FORMAT: eine vollständige, eigenständige HTML-Seite (<!doctype html> … </html>), KEIN Markdown, kein Codeblock drumherum. Gestalte sie so frei und hochwertig, wie du es auch im Browser als Artifact tun würdest – z. B. wie eine professionelle Infografik bzw. ein Factsheet: eigenes Farbschema, Titelband, nummerierte Abschnitte, Karten/Raster, Ampel- oder Bewertungstabellen, Hervorhebungsboxen, Diagramme und Icons als Inline-SVG. Das Layout darfst du komplett selbst bestimmen.`,
		`  ${scope}`,
		`  SEITEN (Pflicht): Jede PDF-Seite ist genau ein Element <section class="sd-page"> mit fester Grösse width: ${landscape ? "297mm; height: 210mm" : "210mm; height: 297mm"}; box-sizing: border-box; Innenabstand (Rand) setzt du selbst per padding. Alles Sichtbare steht in einer .sd-page, nichts dazwischen. Den Seitenumbruch nach jeder .sd-page macht das Plugin. Kein Inhalt darf über eine Seite hinausragen – plane mit Reserve (ca. 10 % Luft unten), lieber etwas weniger Text. Eine Fusszeile setzt du mit position: absolute; bottom: … in die .sd-page. Gedruckt wird mit Chromium (Hintergründe an), das Plugin setzt keine Ränder, Kopf- oder Fusszeilen. Das Plugin misst jede Seite: läuft eine über, bekommst du sie zum Kürzen zurück, und leichter Überlauf wird automatisch verkleinert. CSS gehört in <style>. Erlaubt sind Google Fonts und Bibliotheken von cdnjs.cloudflare.com oder cdn.jsdelivr.net (z. B. Chart.js, Mermaid) – nur wenn nötig, Inline-SVG ist meist besser. Zeichnet ein Skript asynchron, setze zu Beginn window.SD_WAIT = true und danach window.SD_WAIT = false; das Plugin wartet darauf.`,
		`  Setze <title> auf das Thema (daraus wird der Dateiname).${meta ? ` Nenne irgendwo dezent (z. B. Fusszeile oder Titelband): ${meta}.` : ""}`,
		`  INHALT: Das ist KEINE Kopie der Notiz. Die Notiz ist die Lernunterlage des Nutzers; das PDF ist ein eigenständiges, für Aussenstehende verständliches Produkt zum Thema – sachlich, in korrekter Fachsprache, ohne Du-Anrede, ohne Lernhilfen (keine Felder zum Ausfüllen, keine Checkboxen, kein Selbsttest, keine Eselsbrücken, keine Hinweise an den Nutzer), ohne Wiki-Links [[…]]. Gibt der Auftrag des Nutzers etwas zu Form oder Inhalt des PDFs vor, hat das Vorrang.`,
	];
}

/** Asks Claude to fix the PDF page(s) of its HTML that are too full (measured by the plugin). */
export function buildPdfFixPrompt(html: string, problems: string[], kind: PdfKind): string {
	return [
		`Du hast für ein PDF diese HTML-Seite gestaltet. Das Plugin hat sie in Chromium gemessen: Der Inhalt passt nicht auf die festen A4-Seiten (<section class="sd-page">${kind === "slides" ? ", quer" : ""}).`,
		``,
		...problems.map((p) => `- ${p}`),
		``,
		`Passe die Seite so an, dass jede .sd-page mit etwas Reserve (ca. 5–10 %) in ihre feste Höhe passt. Behalte Design, Farben und Aussage bei. Mittel: Text straffen, weniger wichtige Punkte weglassen, Abstände und Innenabstände verringern, Raster/Spalten nutzen, Schrift leicht verkleinern (Fliesstext nicht unter 8.5pt${kind === "slides" ? ", auf Folien nicht unter 14pt" : ""}).${kind === "summary" ? " Es muss bei GENAU EINER Seite bleiben." : " Wenn es nicht anders geht, darfst du Inhalt auf eine zusätzliche .sd-page verteilen."}`,
		`Gib NUR die vollständige, korrigierte HTML-Seite aus (<!doctype html> … </html>) – kein Kommentar, kein Codeblock.`,
		``,
		`=== HTML ===`,
		html,
		`=== ENDE ===`,
	].join("\n");
}

export function buildNotePrompt(opts: {
	noteName: string;
	notePath: string;
	today: string;
	instruction: string;
	selection: string;
	noteText: string;
	headingLevel: number;
	style: string;
	noteInstructions?: string;
	/** Documents in the vault (paths), for links like [[Fach/Unterlagen/Datei.pdf]] */
	documents: string[];
	/** Existing notes in the vault (link names), for [[Notiz]] links */
	notes?: string[];
	/** Image files in the working folder (e.g. "bild-1.png") */
	images?: string[];
	attached: boolean;
	/** Also write a separate handout / slides for a PDF */
	pdfKind?: PdfKind;
	/** "Name · Datum" for the PDF */
	pdfMeta?: string;
}): string {
	const h = opts.headingLevel;
	const standing = [opts.noteInstructions?.trim(), opts.style.trim()].filter(Boolean).join("\n\n");
	return [
		`Du schreibst Inhalt für die Obsidian-Notiz "${opts.notePath}". Heute ist ${opts.today}.`,
		`Deine Antwort wird vom Plugin AUTOMATISCH in die Notiz eingefügt – der Nutzer kopiert nichts selbst.`,
		``,
		...(standing
			? [
					`=== STÄNDIGE ANWEISUNGEN DES NUTZERS (haben VORRANG vor den Standardregeln unten) ===`,
					standing,
					`=== ENDE STÄNDIGE ANWEISUNGEN ===`,
					``,
			  ]
			: []),
		...(opts.images?.length && opts.attached
			? [`Der Nutzer hat ${opts.images.length === 1 ? "ein Bild" : `${opts.images.length} Bilder`} angehängt – der Auftrag bezieht sich darauf.`, ``]
			: []),
		...(opts.images?.length && !opts.attached
			? [
					`Der Nutzer hat ${opts.images.length === 1 ? "ein Bild" : `${opts.images.length} Bilder`} mitgeschickt: ${opts.images.map((n) => `./${n}`).join(", ")} im aktuellen Ordner. Lies ${opts.images.length === 1 ? "es" : "sie"} ZUERST mit dem Read-Werkzeug – der Auftrag bezieht sich darauf.`,
					``,
			  ]
			: []),
		`Auftrag des Nutzers für dieses Mal: ${opts.instruction.trim() || "Erstelle eine Notiz zum Inhalt des Bildes."}`,
		``,
		`Technische Regeln (gelten immer, weil das Plugin die Antwort direkt einfügt):`,
		`- Gib NUR den Notizinhalt aus – keine Einleitung wie "Hier ist …", keine Rückfragen.`,
		`- Verlangen die Anweisungen einen Codeblock zum Kopieren: lass ihn weg und gib den Inhalt direkt aus. Hinweise, die "unter dem Codeblock" stehen sollen, schreibst du stattdessen ganz am Ende als Callout "> [!info] Hinweise von Claude".`,
		`- Wiki-Links [[…]] NUR auf Notizen und Dokumente aus den Listen unten, genau so geschrieben. Erfinde KEINE Links auf Notizen, die es nicht gibt – verwandte Themen ohne eigene Notiz schreibst du als normalen Text. (Das Plugin entfernt Links, die ins Leere zeigen.)`,
		`- YAML-Frontmatter (---) nur, wenn die Anweisungen es verlangen, dann ganz am Anfang der Antwort. Das Plugin übernimmt es in die Eigenschaften der Notiz.`,
		...pdfInstructions(opts.pdfKind ?? "", opts.pdfMeta ?? ""),
		``,
		`Standardregeln (nur soweit die ständigen Anweisungen nichts anderes sagen):`,
		`- Obsidian-Markdown: Überschriften, Listen, Aufgaben (- [ ]), Tabellen, Callouts (> [!note], > [!tip], > [!warning], > [!example] …), ==Hervorhebungen==, LaTeX ($...$ / $$...$$), Mermaid (\`\`\`mermaid).`,
		h > 0
			? `- Die Einfügestelle liegt unter einer Überschrift der Ebene ${h}; verwende Überschriften ab Ebene ${Math.min(h + 1, 6)}.`
			: `- Die Einfügestelle liegt unter keiner Überschrift.`,
		`- Antworte in der Sprache des Nutzers bzw. der Notiz. Wenn du dir unsicher bist, schreib es ehrlich dazu.`,
		...(opts.notes?.length
			? [``, `Vorhandene Notizen im Vault (für Links wie [[Name]]):`, ...opts.notes.map((n) => `- [[${n}]]`)]
			: []),
		...(opts.documents.length
			? [``, `Dokumente im Vault (für Links wie [[Pfad/Datei.pdf]]):`, ...opts.documents.map((d) => `- ${d}`)]
			: []),
		...(opts.selection.trim()
			? [``, `Der Nutzer hat diesen Text in der Notiz markiert – der Auftrag bezieht sich darauf:`, `=== MARKIERUNG ===`, opts.selection.trim(), `=== ENDE ===`]
			: []),
		...(opts.noteText.trim()
			? [
					``,
					`Zum Kontext der aktuelle Inhalt der Notiz. Die Einfügestelle ist mit <<<HIER EINFÜGEN>>> markiert. Wiederhole nichts, was schon dasteht:`,
					`=== NOTIZ ===`,
					opts.noteText.trim(),
					`=== ENDE ===`,
			  ]
			: []),
	]
		.filter((l, i, a) => !(l === "" && a[i - 1] === ""))
		.join("\n");
}

/**
 * Cleans Claude's answer for direct insertion:
 * - if the content is wrapped in a ```markdown / ````markdown block, takes the content
 *   and turns text after the block into an info callout,
 * - splits off a leading YAML frontmatter.
 */
export function splitNoteAnswer(raw: string): { frontmatter: string; body: string } {
	let s = raw.trim();
	const fence = s.match(/^([\s\S]*?)^(`{3,}|~{3,})(?:markdown|md)?[ \t]*\n([\s\S]*?)\n\2[ \t]*$([\s\S]*)/im);
	// Only unwrap if the block is the main part of the answer (not a small code example)
	if (fence && fence[3].length > 2 * (fence[1].length + fence[4].length)) {
		const before = fence[1].trim().replace(/^[^\n]*:$/, "").trim(); // drop "Hier ist die Notiz:"
		const after = fence[4].trim();
		s = fence[3].trim();
		const notes = [before, after].filter(Boolean).join("\n\n");
		if (notes) s += `\n\n> [!info] Hinweise von Claude\n${notes.split("\n").map((l) => `> ${l}`).join("\n")}`;
	}
	const fm = s.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
	if (fm) return { frontmatter: fm[1], body: s.slice(fm[0].length).trim() };
	return { frontmatter: "", body: s };
}
