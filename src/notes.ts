import { App, MarkdownView, moment, normalizePath, Notice, TFile, TFolder } from "obsidian";
import type { OfficeViewerSettings } from "./main";
import { formatPages } from "./pages";

interface DailyNoteOptions {
	folder?: string;
	format?: string;
	template?: string;
}

export type TargetKind = "day" | "doc";

export interface Target {
	kind: TargetKind;
	/** YYYY-MM-DD, used for day notes */
	date: string;
}

export interface ResultEntry {
	/** Heading of the new section (without "## ") */
	title: string;
	/** Pages this entry is about (for the day note's properties + daily note line) */
	pages: number[];
	body: string;
}

const BAD_CHARS = /[\\/:*?"<>|#^[\]]/g;

/** generateMarkdownLink may return an embed ("![[…]]") for attachments – we want a normal link. */
export function plainLink(link: string): string {
	return link.startsWith("!") ? link.slice(1) : link;
}

export class NoteWriter {
	constructor(private app: App, private settings: () => OfficeViewerSettings) {}

	private parentPath(file: TFile): string {
		const dir = file.parent?.path ?? "";
		return dir === "/" ? "" : dir;
	}

	private join(dir: string, name: string): string {
		return normalizePath(dir ? `${dir}/${name}` : name);
	}

	/** Top-level folder of the document = subject (Marketing, Mathematik, …). */
	subject(file: TFile): string {
		const first = file.path.split("/")[0];
		return first && first !== file.name ? first : "";
	}

	docNotePath(file: TFile): string {
		return this.join(this.parentPath(file), `${file.basename}${this.settings().noteSuffix}.md`.replace(BAD_CHARS, "-"));
	}

	dayFolder(file: TFile): string {
		return this.join(this.parentPath(file), `${file.basename}${this.settings().dayFolderSuffix}`.replace(BAD_CHARS, "-"));
	}

	dayNotePath(file: TFile, date: string): string {
		return this.join(this.dayFolder(file), `${date} ${file.basename}.md`.replace(BAD_CHARS, "-"));
	}

	notePathFor(file: TFile, target: Target): string {
		return target.kind === "day" ? this.dayNotePath(file, target.date) : this.docNotePath(file);
	}

	/** Writes the entry into the target note (creating it if needed) and opens the note. */
	async write(file: TFile, target: Target, entry: ResultEntry): Promise<TFile> {
		const note = target.kind === "day" ? await this.writeDay(file, target.date, entry) : await this.writeDoc(file, entry);
		new Notice(`✅ Gespeichert in „${note.path}"`, 6000);
		await this.open(note);
		return note;
	}

	// ---------------------------------------------------------------- one note per document

	private async writeDoc(file: TFile, entry: ResultEntry): Promise<TFile> {
		const notePath = this.docNotePath(file);
		const section = `## ${entry.title}\n\n${entry.body.trim()}\n`;
		const existing = this.app.vault.getAbstractFileByPath(notePath);
		if (existing instanceof TFile) {
			await this.app.vault.process(existing, (c) => `${c.trimEnd()}\n\n---\n\n${section}`);
			return existing;
		}
		const link = plainLink(this.app.fileManager.generateMarkdownLink(file, notePath));
		const content = [
			"---",
			`quelle: "[[${file.path}]]"`,
			"tags: [loesungen]",
			"---",
			"",
			`# Lösungen: ${file.basename}`,
			"",
			`Dokument: ${link}`,
			"",
			`> [!warning] Von Claude erstellt – bitte selbst prüfen.`,
			"",
			section,
		].join("\n");
		return this.app.vault.create(notePath, content);
	}

	// ---------------------------------------------------------------- one note per day (Lehrmittel)

	private async writeDay(file: TFile, date: string, entry: ResultEntry): Promise<TFile> {
		const folder = this.dayFolder(file);
		await this.ensureFolder(folder);
		await this.ensureOverview(file, folder);

		const notePath = this.dayNotePath(file, date);
		const subject = this.subject(file);
		let note = this.app.vault.getFileByPath(notePath);
		if (!note) {
			const m = window.moment(date, "YYYY-MM-DD");
			const link = plainLink(this.app.fileManager.generateMarkdownLink(file, notePath));
			const content = [
				"---",
				`datum: ${date}`,
				...(subject ? [`fach: ${JSON.stringify(subject)}`] : []),
				`lehrmittel: "[[${file.path}]]"`,
				"seiten: []",
				"eintraege: 0",
				"tags: [unterricht]",
				"---",
				"",
				`# ${file.basename} – ${m.format("dddd, DD.MM.YYYY")}`,
				"",
				`Lehrmittel: ${link}`,
				"",
				`> [!warning] Lösungen von Claude erstellt – bitte selbst prüfen.`,
				"",
			].join("\n");
			note = await this.app.vault.create(notePath, content);
		}
		const dayNote = note;

		await this.app.vault.process(dayNote, (c) => `${c.trimEnd()}\n\n## ${entry.title}\n\n${entry.body.trim()}\n`);

		let allPages: number[] = [];
		await this.app.fileManager.processFrontMatter(dayNote, (fm: Record<string, unknown>) => {
			const before: number[] = Array.isArray(fm.seiten) ? fm.seiten.map(Number).filter((n) => !isNaN(n)) : [];
			allPages = [...new Set([...before, ...entry.pages])].sort((a, b) => a - b);
			fm.seiten = allPages;
			fm.eintraege = (Number(fm.eintraege) || 0) + 1;
		});

		if (this.settings().linkInDailyNote) {
			try {
				await this.linkInDailyNote(file, dayNote, date, allPages);
			} catch (e) {
				console.warn("Study Desk: daily note link failed", e);
			}
		}
		return dayNote;
	}

	private async ensureFolder(folder: string) {
		if (this.app.vault.getAbstractFileByPath(folder) instanceof TFolder) return;
		const parts = folder.split("/");
		for (let i = 1; i <= parts.length; i++) {
			const p = parts.slice(0, i).join("/");
			if (!this.app.vault.getAbstractFileByPath(p)) await this.app.vault.createFolder(p);
		}
	}

	/** Bases table of all day notes of this Lehrmittel (created once). */
	private async ensureOverview(file: TFile, folder: string) {
		const basePath = normalizePath(`${folder}/Übersicht.base`);
		if (this.app.vault.getAbstractFileByPath(basePath)) return;
		const yaml = [
			"filters:",
			"  and:",
			`    - file.inFolder(${JSON.stringify(folder)})`,
			'    - file.ext == "md"',
			"properties:",
			"  note.datum:",
			"    displayName: Datum",
			"  note.seiten:",
			"    displayName: Seiten",
			"  note.eintraege:",
			"    displayName: Einträge",
			"views:",
			"  - type: table",
			`    name: ${JSON.stringify(file.basename)}`,
			"    order:",
			"      - file.name",
			"      - note.datum",
			"      - note.seiten",
			"      - note.eintraege",
			"    sort:",
			"      - property: note.datum",
			"        direction: DESC",
			"",
		].join("\n");
		await this.app.vault.create(basePath, yaml);
	}

	// ---------------------------------------------------------------- Obsidian daily note

	private async dailyNoteConfig(): Promise<{ folder: string; format: string; template: string }> {
		// Interne API der Kern-Erweiterung "Tagesnotizen" (nicht öffentlich typisiert)
		const internal = (this.app as App & { internalPlugins?: { getPluginById?(id: string): { instance?: { options?: DailyNoteOptions } } | null } }).internalPlugins?.getPluginById?.("daily-notes");
		let opts: DailyNoteOptions | undefined = internal?.instance?.options;
		if (!opts) {
			try {
				opts = JSON.parse(await this.app.vault.adapter.read(`${this.app.vault.configDir}/daily-notes.json`)) as DailyNoteOptions;
			} catch {
				opts = {};
			}
		}
		return { folder: (opts.folder ?? "").trim(), format: (opts.format || "YYYY-MM-DD").trim(), template: (opts.template ?? "").trim() };
	}

	private async linkInDailyNote(file: TFile, dayNote: TFile, date: string, pages: number[]) {
		const cfg = await this.dailyNoteConfig();
		const m = window.moment(date, "YYYY-MM-DD");
		const dailyPath = normalizePath(`${cfg.folder ? cfg.folder + "/" : ""}${m.format(cfg.format)}.md`);

		let daily = this.app.vault.getFileByPath(dailyPath);
		if (!daily) {
			const dir = dailyPath.includes("/") ? dailyPath.slice(0, dailyPath.lastIndexOf("/")) : "";
			if (dir) await this.ensureFolder(dir);
			daily = await this.app.vault.create(dailyPath, await this.dailyTemplate(cfg.template, m));
		}

		const marker = `%%ov:${dayNote.path}%%`;
		const subject = this.subject(file);
		const link = plainLink(this.app.fileManager.generateMarkdownLink(dayNote, dailyPath, undefined, file.basename));
		const line = `- ${subject ? `**${subject}**: ` : ""}${link}${pages.length ? ` – S. ${formatPages(pages)}` : ""} ${marker}`;
		const heading = "## Unterricht";

		await this.app.vault.process(daily, (c) => {
			const lines = c.split("\n");
			const idx = lines.findIndex((l) => l.includes(marker));
			if (idx >= 0) {
				lines[idx] = line;
				return lines.join("\n");
			}
			const h = lines.findIndex((l) => l.trim() === heading);
			if (h >= 0) {
				// insert after the last list item that directly follows the heading
				let at = h + 1;
				while (at < lines.length && lines[at].startsWith("- ")) at++;
				lines.splice(at, 0, line);
				return lines.join("\n");
			}
			return `${c.trimEnd()}${c.trim() ? "\n\n" : ""}${heading}\n${line}\n`;
		});
	}

	private async dailyTemplate(template: string, m: moment.Moment): Promise<string> {
		if (!template) return "";
		const p = normalizePath(template.endsWith(".md") ? template : `${template}.md`);
		const f = this.app.vault.getAbstractFileByPath(p);
		if (!(f instanceof TFile)) return "";
		const raw = await this.app.vault.read(f);
		return raw
			.replace(/{{\s*date\s*:\s*([^}]+?)\s*}}/g, (_s, fmt: string) => m.format(fmt))
			.replace(/{{\s*time\s*:\s*([^}]+?)\s*}}/g, (_s, fmt: string) => window.moment().format(fmt))
			.replace(/{{\s*date\s*}}/g, m.format("YYYY-MM-DD"))
			.replace(/{{\s*time\s*}}/g, window.moment().format("HH:mm"))
			.replace(/{{\s*title\s*}}/g, m.format("YYYY-MM-DD"));
	}

	// ---------------------------------------------------------------- open

	async open(note: TFile) {
		const existing = this.app.workspace.getLeavesOfType("markdown").find((l) => l.view instanceof MarkdownView && l.view.file?.path === note.path);
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		await this.app.workspace.getLeaf("split", "vertical").openFile(note);
	}
}
