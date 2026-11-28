import { execFile, spawn, ChildProcess } from "child_process";
import { existsSync, promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { loadPdfJs } from "obsidian";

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
		const user = process.env.USER || os.userInfo().username;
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
	 * Runs `claude -p` in `cwd` with only the Read tool available.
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
			"Read",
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
			child.stdout.on("data", (d) => (out += d.toString()));
			child.stderr.on("data", (d) => (err += d.toString()));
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
	"": "Standard (wie in Claude Code eingestellt)",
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
	const pdfjs = await loadPdfJs();
	const doc = await pdfjs.getDocument({ data }).promise;
	try {
		const parts: string[] = [];
		for (let i = 1; i <= doc.numPages; i++) {
			const page = await doc.getPage(i);
			const tc = await page.getTextContent();
			let line = "";
			const lines: string[] = [];
			for (const item of tc.items as { str?: string; hasEOL?: boolean }[]) {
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
		doc.destroy();
	}
}

export async function makeJobDir(base: string): Promise<string> {
	await fs.mkdir(base, { recursive: true });
	return fs.mkdtemp(path.join(base, "claude-"));
}

export function buildSnipPrompt(opts: { docName: string; page: number; pageText: string; instruction: string; style: string }): string {
	return [
		`Im aktuellen Ordner liegt ./ausschnitt.png – ein Bildausschnitt aus Seite ${opts.page} des Dokuments "${opts.docName}".`,
		`Lies das Bild ZUERST mit dem Read-Werkzeug.`,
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

export function buildPrompt(opts: { docName: string; text: string; hasPdf: boolean; extra: string; style: string; pagesInfo?: string }): string {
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
		opts.hasPdf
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
