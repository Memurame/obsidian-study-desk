import { App, Editor, FileSystemAdapter, FileView, MarkdownView, normalizePath, parseYaml, stringifyYaml, Notice, Plugin, PluginSettingTab, SecretComponent, Setting, TFile, WorkspaceLeaf } from "obsidian";
import { promises as fs } from "fs";
import * as path from "path";
import * as XLSX from "xlsx";
import { OfficeView, VIEW_TYPE_OFFICE } from "./view";
import { Converter } from "./converter";
import { buildNotePrompt, buildPdfFixPrompt, buildPrompt, buildSnipPrompt, ClaudeRunner, EFFORTS, extractPdfText, makeJobDir, MODELS, PDF_LABEL, PdfKind, extractSummary, splitNoteAnswer } from "./claude";
import { ApiRunner } from "./api";
import { extractHtml, htmlTitle, htmlToPdf, markdownToPdf, measureHtml, PageFit } from "./pdf";
import { renderRegion, selectRegion } from "./snip";
import { NoteWriter, plainLink, Target, TargetKind } from "./notes";
import { InsertMode, ModalContext, NoteModal, NoteOptions, SnipModal, SnipOptions, SolveModal, SolveOptions, withCurrent } from "./modals";
import { formatPages, parsePages, pdfPageCount, subsetPdf, visiblePage } from "./pages";

export interface OfficeViewerSettings {
	sofficePath: string;
	docxMode: "html" | "pdf";
	defaultZoom: number;
	enabledExtensions: string;
	/** Local Claude Code or the Anthropic API */
	claudeBackend: "cli" | "api";
	/** Name of the API key in Obsidian's secret storage – never the key itself */
	apiKeySecret: string;
	claudePath: string;
	claudeModel: string;
	claudeEffort: string;
	claudeStyle: string;
	noteSuffix: string;
	snipFolder: string;
	snipWithContext: boolean;
	/** Send the whole note as context when writing into a note */
	noteWithContext: boolean;
	/** Instructions always sent when writing into a note */
	noteInstructions: string;
	/** Rename the note after Claude's H1 title */
	renameFromTitle: "untitled" | "always" | "never";
	/** Default PDF to create along with a note */
	notePdfKind: PdfKind;
	/** Name shown on handouts / slides */
	authorName: string;
	/** Day notes */
	dayFolderSuffix: string;
	dayThreshold: number;
	linkInDailyNote: boolean;
	/** Remembered target per document path */
	docTargets: Record<string, TargetKind>;
}

export const DEFAULT_SETTINGS: OfficeViewerSettings = {
	sofficePath: "",
	docxMode: "pdf",
	defaultZoom: 1,
	enabledExtensions: "docx, doc, odt, rtf, xlsx, xlsm, xls, ods, pptx, ppt, odp",
	claudeBackend: "cli",
	apiKeySecret: "",
	claudePath: "",
	claudeModel: "",
	claudeEffort: "",
	claudeStyle: "",
	noteSuffix: " – Lösungen",
	snipFolder: "",
	snipWithContext: true,
	noteWithContext: true,
	noteInstructions: "",
	renameFromTitle: "untitled",
	notePdfKind: "",
	authorName: "",
	dayFolderSuffix: " – Notizen",
	dayThreshold: 20,
	linkInDailyNote: true,
	docTargets: {},
};

const SOLVABLE = new Set(["pdf", "docx", "doc", "odt", "rtf", "xlsx", "xlsm", "xls", "ods", "csv", "pptx", "ppt", "odp", "txt", "md"]);
const SHEETS = new Set(["xlsx", "xlsm", "xls", "ods", "csv"]);
const BAD_CHARS = /[\\/:*?"<>|#^[\]]/g;

function metaLine(model: string, effort: string): string {
	return [model || "Standardmodell", effort ? `Effort: ${effort}` : ""].filter(Boolean).join(", ");
}

function errMsg(e: unknown): string {
	return e instanceof Error ? e.message.slice(0, 400) : String(e);
}

export default class OfficeViewerPlugin extends Plugin {
	settings!: OfficeViewerSettings;
	converter!: Converter;
	claude!: ClaudeRunner;
	api!: ApiRunner;
	notes!: NoteWriter;
	registered: string[] = [];
	skipped: string[] = [];
	private busy = new Set<string>();
	private pdfButtons = new Set<HTMLElement>();

	async onload() {
		await this.loadSettings();
		this.converter = new Converter(() => this.settings.sofficePath);
		this.claude = new ClaudeRunner(() => this.settings.claudePath);
		this.api = new ApiRunner(
			() => (this.settings.apiKeySecret ? this.app.secretStorage.getSecret(this.settings.apiKeySecret) : null),
			() => new Notice("⚠️ Claudes Antwort war zu lang und wurde abgeschnitten. Wähle weniger Seiten oder Aufgaben.", 0)
		);
		this.notes = new NoteWriter(this.app, () => this.settings);

		this.registerView(VIEW_TYPE_OFFICE, (leaf: WorkspaceLeaf) => new OfficeView(leaf, this));

		// "Aufgaben mit Claude lösen": command, right-click in file explorer, ⋮ menu of any open file (incl. PDFs)
		this.addCommand({
			id: "solve-with-claude",
			name: "Aufgaben im Dokument mit Claude lösen",
			checkCallback: (checking) => {
				const f = this.app.workspace.getActiveFile();
				if (!f || !SOLVABLE.has(f.extension.toLowerCase())) return false;
				if (!checking) {
					const office = this.app.workspace.getActiveViewOfType(OfficeView);
					const leaf = this.app.workspace.getMostRecentLeaf();
					const page = office?.file === f ? office.visiblePage() : leaf?.view instanceof FileView && leaf.view.getViewType() === "pdf" ? this.pdfVisiblePage(leaf.view) : null;
					void this.askAndSolve(f, page ?? undefined);
				}
				return true;
			},
		});
		this.addCommand({
			id: "snip-to-claude",
			name: "Bildausschnitt an Claude schicken",
			checkCallback: (checking) => {
				const office = this.app.workspace.getActiveViewOfType(OfficeView);
				const leaf = this.app.workspace.getMostRecentLeaf();
				const pdf = leaf?.view instanceof FileView && leaf.view.getViewType() === "pdf" ? leaf.view : null;
				if (!office?.file && !pdf) return false;
				if (!checking) {
					if (office?.file) void office.startSnip();
					else if (pdf) this.snipInPdfView(pdf);
				}
				return true;
			},
		});

		// "Mit Claude in Notiz schreiben": command, editor right-click, header button of every note
		this.addCommand({
			id: "write-in-note",
			name: "Mit Claude in Notiz schreiben",
			editorCheckCallback: (checking, editor, ctx) => {
				if (!(ctx instanceof MarkdownView) || !ctx.file) return false;
				if (!checking) this.askWriteInNote(ctx, editor);
				return true;
			},
		});
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor, ctx) => {
				if (!(ctx instanceof MarkdownView) || !ctx.file) return;
				menu.addItem((i) =>
					i
						.setTitle(editor.somethingSelected() ? "Markierung mit Claude bearbeiten" : "Mit Claude hier schreiben")
						.setIcon("bot")
						.onClick(() => this.askWriteInNote(ctx, editor))
				);
			})
		);

		// Orange Claude buttons in Obsidian's own PDF viewer (also works with PDF++)
		const addPdfButtons = () => this.addClaudeButtonToPdfViews();
		this.app.workspace.onLayoutReady(addPdfButtons);
		this.registerEvent(this.app.workspace.on("layout-change", addPdfButtons));
		this.registerEvent(this.app.workspace.on("active-leaf-change", addPdfButtons));
		this.registerEvent(this.app.workspace.on("file-open", addPdfButtons));

		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFile) || !SOLVABLE.has(file.extension.toLowerCase())) return;
				menu.addItem((i) =>
					i
						.setTitle("Aufgaben mit Claude lösen")
						.setIcon("bot")
						.onClick(() => void this.askAndSolve(file))
				);
			})
		);

		// Keep remembered targets when documents are renamed/moved
		this.registerEvent(
			this.app.vault.on("rename", async (f, oldPath) => {
				const t = this.settings.docTargets[oldPath];
				if (!t) return;
				delete this.settings.docTargets[oldPath];
				this.settings.docTargets[f.path] = t;
				await this.saveSettings();
			})
		);

		// Register each extension separately so a conflict with another plugin
		// (e.g. a different Word viewer) doesn't break the others.
		for (const ext of this.extensionList()) {
			try {
				this.registerExtensions([ext], VIEW_TYPE_OFFICE);
				this.registered.push(ext);
			} catch {
				this.skipped.push(ext);
			}
		}
		if (this.skipped.length) {
			new Notice(
				`Study Desk: ".${this.skipped.join(", .")}" wird schon von einem anderen Plugin geöffnet und wurde übersprungen.`,
				8000
			);
		}

		this.addCommand({
			id: "open-externally",
			name: "Aktuelle Datei in externer App öffnen",
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(OfficeView);
				if (!view?.file) return false;
				if (!checking) view.openExternally();
				return true;
			},
		});
		this.addCommand({
			id: "edit-in-libreoffice",
			name: "Aktuelle Datei in LibreOffice bearbeiten",
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(OfficeView);
				if (!view?.file) return false;
				if (!checking) void view.editInLibreOffice();
				return true;
			},
		});
		this.addCommand({
			id: "clear-cache",
			name: "Konvertierungs-Cache leeren",
			callback: async () => {
				await this.converter.clearCache();
				new Notice("Study Desk: Cache geleert.");
			},
		});

		this.addSettingTab(new OfficeViewerSettingTab(this.app, this));
	}

	onunload() {
		this.converter.dispose();
		this.claude.cancelAll();
		this.api.cancelAll();
		this.pdfButtons.forEach((el) => el.remove());
		this.pdfButtons.clear();
	}

	// ------------------------------------------------------------ Obsidian PDF viewer integration

	private pdfRoot(view: FileView): HTMLElement | null {
		return view.containerEl.querySelector<HTMLElement>(".pdf-viewer-container") ?? view.contentEl;
	}

	private pdfPages(root: HTMLElement): HTMLElement[] {
		return Array.from(root.querySelectorAll<HTMLElement>(".page[data-page-number]"));
	}

	pdfVisiblePage(view: FileView): number | null {
		const root = this.pdfRoot(view);
		return root ? visiblePage(root, this.pdfPages(root), (el) => Number(el.dataset.pageNumber)) : null;
	}

	private addClaudeButtonToNotes() {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) continue;
			const actions = view.containerEl.querySelector(".view-actions");
			if (!actions || actions.querySelector(".office-viewer-claude")) continue;
			const btn = view.addAction("bot", "Mit Claude in Notiz schreiben", () => {
				if (view.file) this.askWriteInNote(view, view.editor);
			});
			btn.addClass("office-viewer-claude", "office-viewer-claude-action");
			btn.createSpan({ text: "Claude" });
			this.pdfButtons.add(btn);
		}
	}

	private addClaudeButtonToPdfViews() {
		this.addClaudeButtonToNotes();
		for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
			const view = leaf.view;
			if (!(view instanceof FileView)) continue;
			const actions = view.containerEl.querySelector(".view-actions");
			if (!actions || actions.querySelector(".office-viewer-claude")) continue;
			const btn = view.addAction("bot", "Aufgaben mit Claude lösen", () => {
				const f = view.file;
				if (f instanceof TFile) void this.askAndSolve(f, this.pdfVisiblePage(view) ?? undefined);
			});
			btn.addClass("office-viewer-claude", "office-viewer-claude-action");
			btn.createSpan({ text: "Aufgaben lösen" });
			this.pdfButtons.add(btn);

			const snip = view.addAction("scissors", "Bildausschnitt an Claude schicken", () => this.snipInPdfView(view));
			snip.addClass("office-viewer-claude", "office-viewer-claude-action");
			snip.createSpan({ text: "Ausschnitt" });
			this.pdfButtons.add(snip);
		}
	}

	/** Snip inside Obsidian's own PDF viewer. */
	snipInPdfView(view: FileView) {
		const file = view.file;
		const root = this.pdfRoot(view);
		if (!(file instanceof TFile) || !root) {
			new Notice("Kein PDF geöffnet.");
			return;
		}
		void this.snipAndAsk(
			file,
			root,
			() => this.pdfPages(root),
			(el) => Number(el.dataset.pageNumber),
			async () => new Uint8Array(await this.app.vault.readBinary(file)),
			// The canvas wrapper is the exact page area (without the page border)
			(el) => (el.querySelector(".canvasWrapper") ?? el).getBoundingClientRect()
		);
	}

	// ------------------------------------------------------------ Target (day note vs. one note)

	private defaultTarget(file: TFile, pageCount?: number): TargetKind {
		const remembered = this.settings.docTargets[file.path];
		if (remembered) return remembered;
		return pageCount && pageCount > this.settings.dayThreshold ? "day" : "doc";
	}

	private async rememberTarget(file: TFile, kind: TargetKind) {
		if (this.settings.docTargets[file.path] === kind) return;
		this.settings.docTargets[file.path] = kind;
		await this.saveSettings();
	}

	private absPath(file: TFile): string {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) throw new Error("Nur auf dem Desktop verfügbar.");
		return path.join(adapter.getBasePath(), file.path);
	}

	/** Path of the document as PDF (original for PDFs, cached conversion otherwise). */
	private async pdfPathFor(file: TFile): Promise<string> {
		const abs = this.absPath(file);
		if (file.extension.toLowerCase() === "pdf") return abs;
		return this.converter.toPdf(abs, file.stat.mtime, file.stat.size);
	}

	/** Page count without converting: only for PDFs or already cached conversions. */
	private async quickPageCount(file: TFile): Promise<number | undefined> {
		try {
			if (file.extension.toLowerCase() === "pdf") return await pdfPageCount(new Uint8Array(await this.app.vault.readBinary(file)));
		} catch {
			/* ignore */
		}
		return undefined;
	}

	/** Sends the prompt to Claude Code or the API. `files`: names of the files in `job` that belong to it. */
	private ask(useApi: boolean, prompt: string, job: string, files: string[], o: { model: string; effort: string }, status: (s: string) => void): Promise<string> {
		return useApi
			? this.api.run(prompt, files.map((f) => path.join(job, f)), o.model, o.effort, status)
			: this.claude.run(prompt, job, o.model, o.effort, status);
	}

	// ------------------------------------------------------------ Solve whole document / page range

	async askAndSolve(file: TFile, currentPage?: number) {
		const pageCount = await this.quickPageCount(file);
		const ctx: ModalContext = { settings: this.settings, defaultTarget: this.defaultTarget(file, pageCount), pageCount, currentPage };
		new SolveModal(this.app, file, ctx, (o) => void this.solveWithClaude(file, o)).open();
	}

	async solveWithClaude(file: TFile, o: SolveOptions) {
		if (this.busy.has(file.path)) {
			new Notice("Claude arbeitet bereits an diesem Dokument …");
			return;
		}
		await this.rememberTarget(file, o.target.kind);
		const ext = file.extension.toLowerCase();

		this.busy.add(file.path);
		const notice = new Notice("🤖 Claude: Dokument wird vorbereitet …", 0);
		const status = (s: string) => notice.setMessage(`🤖 Claude löst die Aufgaben in „${file.basename}" … ${s}`);
		const job = await makeJobDir(path.join(this.converter.cacheDir, "jobs"));
		try {
			// 1. Get the document (or the selected pages) as PDF + text
			let text = "";
			let hasPdf = false;
			let pages: number[] = [];
			let pagesInfo = "";
			if (ext === "txt" || ext === "md") {
				text = await this.app.vault.read(file);
			} else {
				if (SHEETS.has(ext)) {
					const wb = XLSX.read(await this.app.vault.readBinary(file), { type: "array" });
					text = wb.SheetNames.map((n) => `--- Tabellenblatt: ${n} ---\n${XLSX.utils.sheet_to_csv(wb.Sheets[n])}`).join("\n\n");
				}
				let pdfPath: string | null = null;
				try {
					pdfPath = await this.pdfPathFor(file);
				} catch (e) {
					if (!text) throw e; // sheets still work with CSV only
				}
				if (pdfPath) {
					let data: Uint8Array = new Uint8Array(await fs.readFile(pdfPath));
					if (o.pages.trim()) {
						pages = parsePages(o.pages, await pdfPageCount(data));
						if (!pages.length) throw new Error("Die angegebenen Seiten gibt es in diesem Dokument nicht.");
						data = await subsetPdf(data, pages);
						pagesInfo =
							`Bearbeite NUR die Seiten ${formatPages(pages)} des Dokuments. ./dokument.pdf enthält nur diese Seiten ` +
							`(PDF-Seite 1 = Originalseite ${pages[0]}). Verwende in Überschriften immer die Originalseitenzahlen.`;
						text = await extractPdfText(data, pages);
					} else if (!text) {
						text = await extractPdfText(data);
					}
					await fs.writeFile(path.join(job, "dokument.pdf"), data);
					hasPdf = true;
				}
			}
			if (!text.trim()) text = "(Kein Text extrahierbar – vermutlich ein Scan. Bitte ./dokument.pdf mit dem Read-Werkzeug lesen.)";

			// 2. Ask Claude
			status("");
			const useApi = this.settings.claudeBackend === "api";
			const prompt = buildPrompt({ docName: file.name, text, hasPdf, extra: o.extra, style: this.settings.claudeStyle, pagesInfo, attached: useApi });
			const answer = await this.ask(useApi, prompt, job, hasPdf ? ["dokument.pdf"] : [], o, status);

			// 3. Write into the target note
			const notePath = this.notes.notePathFor(file, o.target);
			const time = window.moment().format("HH:mm");
			const pageLink = pages.length ? this.pageLink(file, notePath, pages[0], `Seite${pages.length > 1 ? "n" : ""} ${formatPages(pages)}`) : "";
			const extra = o.extra.trim() ? ` – ${o.extra.trim()}` : "";
			const title =
				o.target.kind === "day"
					? `${pageLink || "Ganzes Dokument"}${extra} · ${time}`
					: `Lösungen vom ${window.moment().format("DD.MM.YYYY HH:mm")}${pageLink ? ` – ${pageLink}` : ""}${extra}`;
			notice.hide();
			await this.notes.write(file, o.target, { title, pages, body: `*Claude: ${metaLine(o.model, o.effort)}*\n\n${answer}` });
		} catch (e) {
			notice.hide();
			console.error("Study Desk / Claude:", e);
			new Notice(`❌ Claude-Fehler: ${errMsg(e)}`, 15000);
		} finally {
			this.busy.delete(file.path);
			fs.rm(job, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private pageLink(file: TFile, notePath: string, page: number, alias: string): string {
		const sub = file.extension.toLowerCase() === "pdf" ? `#page=${page}` : "";
		return plainLink(this.app.fileManager.generateMarkdownLink(file, notePath, sub, alias));
	}

	// ------------------------------------------------------------ Snippet → Claude

	/**
	 * Lets the user select a region on the pages in `root`, renders it sharply from
	 * the PDF, asks for instructions and sends the image to Claude.
	 */
	async snipAndAsk(
		file: TFile,
		root: HTMLElement,
		pageEls: () => HTMLElement[],
		pageNum: (el: HTMLElement) => number,
		getPdf: () => Promise<Uint8Array>,
		boundsOf?: (el: HTMLElement) => DOMRect
	) {
		const region = await selectRegion(root, pageEls, pageNum, boundsOf);
		if (!region) return;
		let rendered: { png: ArrayBuffer; pageText: string; numPages: number };
		try {
			rendered = await renderRegion(await getPdf(), region);
		} catch (e) {
			new Notice(`❌ Ausschnitt konnte nicht erstellt werden: ${errMsg(e)}`);
			return;
		}
		const ctx: ModalContext = {
			settings: this.settings,
			defaultTarget: this.defaultTarget(file, rendered.numPages),
			pageCount: rendered.numPages,
			currentPage: region.page,
		};
		new SnipModal(this.app, rendered.png, region.page, ctx, (o) => void this.solveSnippet(file, region.page, rendered, o)).open();
	}

	private async solveSnippet(file: TFile, page: number, r: { png: ArrayBuffer; pageText: string }, o: SnipOptions) {
		await this.rememberTarget(file, o.target.kind);
		const notice = new Notice("🤖 Claude schaut sich den Ausschnitt an …", 0);
		const status = (s: string) => notice.setMessage(`🤖 Claude schaut sich den Ausschnitt an (Seite ${page}) … ${s}`);
		const job = await makeJobDir(path.join(this.converter.cacheDir, "jobs"));
		try {
			await fs.writeFile(path.join(job, "ausschnitt.png"), Buffer.from(r.png));
			const useApi = this.settings.claudeBackend === "api";
			const prompt = buildSnipPrompt({
				attached: useApi,
				docName: file.name,
				page,
				pageText: o.withContext ? r.pageText : "",
				instruction: o.instruction,
				style: this.settings.claudeStyle,
			});
			const answer = await this.ask(useApi, prompt, job, ["ausschnitt.png"], o, status);

			// Save the snippet image into the vault so the note shows what was asked
			const notePath = this.notes.notePathFor(file, o.target);
			const imgName = `${file.basename} S${page} Ausschnitt ${window.moment().format("YYYYMMDD-HHmmss")}.png`.replace(BAD_CHARS, "-");
			const img = await this.app.vault.createBinary(await this.snipImagePath(imgName, notePath), r.png);
			const embed = plainLink(this.app.fileManager.generateMarkdownLink(img, notePath));

			const pageLink = this.pageLink(file, notePath, page, `Seite ${page}`);
			const title =
				o.target.kind === "day"
					? `${pageLink} · Ausschnitt · ${window.moment().format("HH:mm")}`
					: `Ausschnitt ${pageLink} – ${window.moment().format("DD.MM.YYYY HH:mm")}`;
			const body = [
				`*Claude: ${metaLine(o.model, o.effort)}*`,
				"",
				`!${embed}`,
				"",
				`> **Auftrag:** ${(o.instruction.trim() || "Löse die Aufgabe in diesem Ausschnitt.").replace(/\n/g, " ")}`,
				"",
				answer,
			].join("\n");
			notice.hide();
			await this.notes.write(file, o.target, { title, pages: [page], body });
		} catch (e) {
			notice.hide();
			console.error("Study Desk / Claude snippet:", e);
			new Notice(`❌ Claude-Fehler: ${errMsg(e)}`, 15000);
		} finally {
			fs.rm(job, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private async snipImagePath(name: string, notePath: string): Promise<string> {
		const folder = this.settings.snipFolder.trim().replace(/^\/+|\/+$/g, "");
		if (!folder) return this.app.fileManager.getAvailablePathForAttachment(name, notePath);
		if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
		let p = normalizePath(`${folder}/${name}`);
		for (let i = 1; this.app.vault.getAbstractFileByPath(p); i++) p = normalizePath(`${folder}/${name.replace(/(\.\w+)$/, ` ${i}$1`)}`);
		return p;
	}

	// ------------------------------------------------------------ Write into a note

	askWriteInNote(view: MarkdownView, editor: Editor) {
		const file = view.file;
		if (!file) return;
		const preview = view.getMode() === "preview";
		const selection = preview ? "" : editor.getSelection();
		const sel = { from: editor.posToOffset(editor.getCursor("from")), to: editor.posToOffset(editor.getCursor("to")) };
		const modal = new NoteModal(this.app, file.basename, selection, this.settings, preview ? "end" : undefined, (o) =>
			void this.writeInNote(file, editor, sel, selection, o)
		);
		// Let Obsidian finish handling the click (it focuses the editor) before opening
		window.setTimeout(() => modal.open(), 50);
	}

	/**
	 * Puts a placeholder at the chosen place, asks Claude and replaces the placeholder
	 * with the answer. The placeholder keeps the place even if the note is edited
	 * meanwhile (or closed – then the file is changed directly).
	 */
	private async writeInNote(file: TFile, editor: Editor, sel: { from: number; to: number }, selection: string, o: NoteOptions) {
		const text = editor.getValue();
		const id = Math.random().toString(36).slice(2, 10);
		const placeholder = `> [!info] 🤖 Claude schreibt … %%study-desk-${id}%%`;

		// Where to insert (as its own block, separated by blank lines)
		let start: number;
		let end: number;
		let inserted = placeholder;
		if (o.insert === "replace") {
			start = sel.from;
			end = sel.to;
		} else {
			start = end = blockInsertOffset(text, o.insert, sel);
			const before = text.slice(0, start);
			const after = text.slice(end);
			const prefix = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
			const suffix = !after || after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
			inserted = prefix + placeholder + suffix;
		}
		const contextText = o.withContext ? text.slice(0, start) + "<<<HIER EINFÜGEN>>>" + text.slice(end) : "";
		const headingLevel = headingLevelAt(text, start);
		editor.replaceRange(inserted, editor.offsetToPos(start), editor.offsetToPos(end));

		const notice = new Notice("🤖 Claude schreibt …", 0);
		const status = (s: string) => notice.setMessage(`🤖 Claude schreibt in „${file.basename}" … ${s}`);
		const job = await makeJobDir(path.join(this.converter.cacheDir, "jobs"));
		try {
			const imageNames = o.images.map((img, i) => `bild-${i + 1}.${img.ext}`);
			for (const [i, img] of o.images.entries()) await fs.writeFile(path.join(job, imageNames[i]), Buffer.from(img.data));
			const useApi = this.settings.claudeBackend === "api";
			const prompt = buildNotePrompt({
				attached: useApi,
				images: imageNames,
				noteName: file.basename,
				notePath: file.path,
				today: window.moment().format("YYYY-MM-DD"),
				documents: this.vaultDocuments(file),
				notes: this.vaultNotes(file),
				instruction: o.instruction,
				selection,
				noteText: contextText,
				headingLevel,
				style: this.settings.claudeStyle,
				noteInstructions: this.settings.noteInstructions,
				pdfKind: o.pdfKind,
				pdfMeta: this.pdfMeta(),
			});
			const { rest: raw, summary } = extractSummary(await this.ask(useApi, prompt, job, imageNames, o, status));
			const { frontmatter, body: claudeText } = splitNoteAnswer(raw);
			const checked = this.removeDeadLinks(claudeText, file.path);
			if (checked.removed.length) console.debug("Study Desk: tote Links entfernt", checked.removed);
			let answer = checked.text;
			if (o.embedImages && o.images.length) {
				const stamp = window.moment().format("YYYYMMDD-HHmmss");
				const embeds: string[] = [];
				for (const [i, img] of o.images.entries()) {
					const name = `${file.basename} Bild ${stamp}${o.images.length > 1 ? `-${i + 1}` : ""}.${img.ext}`.replace(BAD_CHARS, "-");
					const f = await this.app.vault.createBinary(await this.snipImagePath(name, file.path), img.data);
					embeds.push(`!${plainLink(this.app.fileManager.generateMarkdownLink(f, file.path))}`);
				}
				// Keep a leading H1 title first, images right below it
				const h1 = answer.match(/^# .*(?:\n|$)/);
				answer = h1
					? `${h1[0].trimEnd()}\n\n${embeds.join("\n")}\n\n${answer.slice(h1[0].length).trimStart()}`
					: `${embeds.join("\n")}\n\n${answer}`;
			}
			notice.hide();
			if (frontmatter) {
				try {
					await this.mergeFrontmatter(file, frontmatter);
				} catch (e) {
					console.warn("Study Desk: Frontmatter konnte nicht übernommen werden", e);
					new Notice("Die Eigenschaften von Claude konnten nicht übernommen werden (ungültiges YAML).", 8000);
				}
			}
			if (o.pdfKind) {
				const label = PDF_LABEL[o.pdfKind];
				if (!summary) new Notice(`Claude hat kein ${label} fürs PDF geliefert.`, 8000);
				else {
					const pn = new Notice(`📄 ${label} wird als PDF erstellt …`, 0);
					try {
						const fix = async (html: string, problems: string[]) => {
							pn.setMessage(`📄 ${label}: Inhalt passt nicht auf die Seite – Claude kürzt …`);
							return this.ask(useApi, buildPdfFixPrompt(html, problems, o.pdfKind), job, [], o, (s) => pn.setMessage(`📄 ${label}: Claude kürzt … ${s}`));
						};
						const pdf = await this.saveDeliverablePdf(file, answer, summary, o.pdfKind, job, fix);
						answer += `\n\n> [!abstract] ${label} als PDF\n> ${plainLink(this.app.fileManager.generateMarkdownLink(pdf, file.path))}`;
						pn.hide();
					} catch (e) {
						pn.hide();
						console.error("Study Desk: PDF", e);
						new Notice(`❌ PDF fehlgeschlagen: ${errMsg(e)}`, 12000);
					}
				}
			}
			if (await this.replaceInNote(file, placeholder, answer)) {
				new Notice(`✅ Claude hat in „${file.basename}" geschrieben.`);
			} else {
				await this.app.vault.process(file, (d) => `${d.replace(/\s*$/, "")}\n\n${answer}\n`);
				new Notice("Der Platzhalter wurde gelöscht – Claudes Antwort steht am Ende der Notiz.", 8000);
			}
			await this.renameFromTitle(file, answer);
		} catch (e) {
			notice.hide();
			console.error("Study Desk / Claude note:", e);
			// Restore what was there before
			await this.replaceInNote(file, inserted, o.insert === "replace" ? selection : "");
			new Notice(`❌ Claude-Fehler: ${errMsg(e)}`, 15000);
		} finally {
			fs.rm(job, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	/** "Name · Datum" for the PDFs. */
	private pdfMeta(): string {
		return [this.settings.authorName.trim(), window.moment().format("DD.MM.YYYY")].filter(Boolean).join(" · ");
	}

	/**
	 * Saves Claude's summary / handout / slides as PDF next to the note: "<Thema> – Handout.pdf".
	 * Normally Claude delivers a freely designed HTML page that is printed as is;
	 * if it wrote Markdown instead, the plugin's own layout is used.
	 */
	private async saveDeliverablePdf(
		note: TFile,
		answer: string,
		summary: string,
		kind: PdfKind,
		workDir: string,
		fix?: (html: string, problems: string[]) => Promise<string>
	): Promise<TFile> {
		let html = extractHtml(summary);
		const content = html ? "" : splitNoteAnswer(summary).body;
		const label = kind ? PDF_LABEL[kind] : "Handout";
		const h1 = (s: string) => s.match(/^# (.+)/m)?.[1].replace(/[*_`=~]|\[\[|\]\]/g, "").replace(/\s*[–-]\s*(Zusammenfassung|Handout|Präsentation)$/i, "").trim();
		const clean = (s: string) => s.replace(BAD_CHARS, "-").replace(/\s+/g, " ").trim().slice(0, 100);
		const title = (html ? htmlTitle(html) : h1(content))?.replace(/\s*[–-]\s*(Zusammenfassung|Handout|Präsentation)$/i, "") ?? h1(answer) ?? note.basename;
		const base = clean(title);
		const dir = note.parent && note.parent.path !== "/" ? `${note.parent.path}/` : "";
		let target = normalizePath(`${dir}${base} – ${label}.pdf`);
		for (let i = 2; this.app.vault.getAbstractFileByPath(target); i++) target = normalizePath(`${dir}${base} – ${label} ${i}.pdf`);
		const libreOffice = (file: string, out: string) => this.converter.htmlToPdf(file, out);
		const data = html
			? await this.printClaudeHtml(html, workDir, kind, libreOffice, fix)
			: await markdownToPdf(this.app, content, note.path, title, workDir, libreOffice, { kind: kind || "handout", meta: this.pdfMeta() });
		return this.app.vault.createBinary(target, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
	}

	/**
	 * Prints Claude's HTML page. Before that it measures the pages: if one is clearly too full,
	 * Claude gets it back once to shorten it; small overflows are shrunk to fit when printing.
	 */
	private async printClaudeHtml(
		html: string,
		workDir: string,
		kind: PdfKind,
		libreOffice: (file: string, out: string) => Promise<string>,
		fix?: (html: string, problems: string[]) => Promise<string>
	): Promise<Uint8Array> {
		const landscape = kind === "slides";
		const problems = (fits: PageFit[]) =>
			fits.flatMap((f, i) =>
				f.need < 0.9 ? [`Seite ${i + 1} von ${fits.length}: Der Inhalt ist ca. ${Math.round(100 / f.need)} % so hoch wie der Platz – also rund ${Math.round(100 - f.need * 100)} % zu viel.`] : []
			);
		if (fix) {
			try {
				const fits = await measureHtml(html, workDir, landscape);
				const p = fits.length ? problems(fits) : [`Die Seite enthält keine <section class="sd-page">. Baue jede PDF-Seite als <section class="sd-page"> mit fester A4-Grösse.`];
				if (p.length) {
					const fixed = extractHtml(await fix(html, p));
					if (fixed) html = fixed;
				}
			} catch (e) {
				console.warn("Study Desk: PDF-Seiten konnten nicht geprüft/gekürzt werden", e);
			}
		}
		const { pdf, pages } = await htmlToPdf(html, workDir, landscape, libreOffice);
		const shrunk = pages.filter((p) => p.scale < 1);
		if (pages.some((p) => !p.fits)) new Notice("⚠️ Das PDF ist zu voll – auch verkleinert passt nicht alles auf die Seite. Erstelle es am besten mit weniger Inhalt neu.", 12000);
		else if (shrunk.length) console.debug("Study Desk: PDF-Seiten verkleinert", pages);
		return pdf;
	}

	/** Renames the note after a leading "# Titel" in Claude's answer (depending on the setting). */
	private async renameFromTitle(file: TFile, answer: string) {
		const mode = this.settings.renameFromTitle;
		if (mode === "never") return;
		if (mode === "untitled" && !/^(Unbenannt|Untitled)( \d+)?$/i.test(file.basename)) return;
		const title = answer.match(/^# (.+)/)?.[1]
			?.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1") // [[link|alias]] → alias
			.replace(/[*_`=~]/g, "")
			.replace(BAD_CHARS, "-")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 120);
		if (!title || title === file.basename) return;
		const dir = file.parent && file.parent.path !== "/" ? `${file.parent.path}/` : "";
		let target = normalizePath(`${dir}${title}.md`);
		for (let i = 2; this.app.vault.getAbstractFileByPath(target); i++) target = normalizePath(`${dir}${title} ${i}.md`);
		try {
			await this.app.fileManager.renameFile(file, target);
		} catch (e) {
			console.warn("Study Desk: Umbenennen fehlgeschlagen", e);
		}
	}

	/** Documents in the vault Claude may link to (PDFs, Office files) – same top folder first. */
	private vaultDocuments(note: TFile): string[] {
		const top = note.path.split("/")[0];
		const docs = this.app.vault
			.getFiles()
			.filter((f) => f.extension !== "md" && SOLVABLE.has(f.extension.toLowerCase()))
			.map((f) => f.path);
		docs.sort((a, b) => Number(b.startsWith(top + "/")) - Number(a.startsWith(top + "/")) || a.localeCompare(b));
		return docs.slice(0, 300);
	}

	/** Existing notes Claude may link to (shortest unique link text) – same subject folder and recent first. */
	private vaultNotes(note: TFile): string[] {
		const top = note.path.split("/")[0];
		const notes = this.app.vault.getMarkdownFiles().filter((f) => f !== note);
		notes.sort(
			(a, b) => Number(b.path.startsWith(top + "/")) - Number(a.path.startsWith(top + "/")) || b.stat.mtime - a.stat.mtime
		);
		return notes.slice(0, 400).map((f) => this.app.metadataCache.fileToLinktext(f, note.path, true));
	}

	/**
	 * Turns wiki links that point nowhere into plain text ([[Foo|Bar]] → Bar, [[Foo]] → Foo).
	 * Embeds (![[…]]) and links inside code blocks are left alone.
	 */
	private removeDeadLinks(markdown: string, sourcePath: string): { text: string; removed: string[] } {
		const removed: string[] = [];
		const parts = markdown.split(/(^(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?^(?:`{3,}|~{3,})[ \t]*$)/m);
		const text = parts
			.map((part, i) =>
				i % 2 === 1
					? part // code block
					: part.replace(/(!?)\[\[([^\]|#^]*)([#^][^\]|]*)?(?:\|([^\]]*))?\]\]/g, (all, bang: string, target: string, sub: string | undefined, alias: string | undefined) => {
							if (bang) return all;
							const t = target.trim();
							if (t && this.app.metadataCache.getFirstLinkpathDest(t, sourcePath)) return all;
							if (!t && sub) return all; // [[#Heading]] in the same note
							removed.push(all);
							return (alias ?? t).trim();
					  })
			)
			.join("");
		return { text, removed };
	}

	/**
	 * Merges Claude's YAML into the note's properties (creates them if missing).
	 * Empty values from Claude don't overwrite filled ones; tag lists are combined.
	 */
	private async mergeFrontmatter(file: TFile, yaml: string) {
		const incoming = (parseYaml(yaml) ?? {}) as Record<string, unknown>;
		if (typeof incoming !== "object" || Array.isArray(incoming)) throw new Error("Kein YAML-Objekt");
		// No dead links in properties either: "[[]]" or links to missing notes → empty
		const live = (v: unknown): unknown => {
			if (typeof v === "string" && /\[\[.*\]\]/.test(v)) {
				const t = v.match(/\[\[([^\]|#^]*)/)?.[1].trim() ?? "";
				return t && this.app.metadataCache.getFirstLinkpathDest(t, file.path) ? v : null;
			}
			if (Array.isArray(v)) return v.map(live).filter((x) => x !== null);
			return v;
		};
		for (const k of Object.keys(incoming)) incoming[k] = live(incoming[k]);
		const empty = (v: unknown) =>
			v === null || v === undefined || v === "" || v === "[[]]" || (Array.isArray(v) && v.length === 0);

		const apply = (text: string): string => {
			const m = text.match(/^---[ \t]*\n([\s\S]*?)\n?---[ \t]*(?:\n|$)/);
			const existing = (m ? parseYaml(m[1]) ?? {} : {}) as Record<string, unknown>;
			const merged: Record<string, unknown> = m ? { ...existing } : {};
			for (const [k, v] of Object.entries(incoming)) {
				const old = existing[k];
				if (empty(v) && !empty(old)) merged[k] = old;
				else if (k === "tags" && Array.isArray(v) && Array.isArray(old)) merged[k] = [...new Set([...(old as unknown[]), ...(v as unknown[])])];
				else merged[k] = v;
			}
			const out = stringifyYaml(merged).replace(/^([^\s:#][^:\n]*):\s*null$/gm, "$1:");
			const rest = m ? text.slice(m[0].length) : text;
			return `---\n${out.endsWith("\n") ? out : out + "\n"}---\n${rest}`;
		};

		// Prefer an open editor so unsaved typing isn't lost
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const v = leaf.view;
			if (!(v instanceof MarkdownView) || v.file !== file) continue;
			const ed = v.editor;
			const text = ed.getValue();
			const updated = apply(text);
			// Only replace the changed head (frontmatter) to keep cursor/undo sane
			const oldHead = text.match(/^---[ \t]*\n[\s\S]*?\n?---[ \t]*(?:\n|$)/)?.[0] ?? "";
			const newHead = updated.slice(0, updated.length - (text.length - oldHead.length));
			ed.replaceRange(newHead, ed.offsetToPos(0), ed.offsetToPos(oldHead.length));
			return;
		}
		await this.app.vault.process(file, apply);
	}

	/** Replaces `search` in the note – via an open editor if there is one, else in the file. */
	private async replaceInNote(file: TFile, search: string, replacement: string): Promise<boolean> {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const v = leaf.view;
			if (!(v instanceof MarkdownView) || v.file !== file) continue;
			const i = v.editor.getValue().indexOf(search);
			if (i < 0) continue;
			v.editor.replaceRange(replacement, v.editor.offsetToPos(i), v.editor.offsetToPos(i + search.length));
			return true;
		}
		let found = false;
		await this.app.vault.process(file, (d) => {
			const i = d.indexOf(search);
			if (i < 0) return d;
			found = true;
			return d.slice(0, i) + replacement + d.slice(i + search.length);
		});
		return found;
	}

	// ------------------------------------------------------------ misc

	extensionList(): string[] {
		return this.settings.enabledExtensions
			.split(/[\s,;]+/)
			.map((s) => s.trim().replace(/^\./, "").toLowerCase())
			.filter((s) => s && s !== "pdf" && s !== "md");
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<OfficeViewerSettings> | null);
		this.settings.docTargets = { ...(this.settings.docTargets ?? {}) };
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	/** Re-render all open office views (after a settings change). */
	refreshViews() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_OFFICE)) {
			const v = leaf.view;
			if (v instanceof OfficeView && v.file) v.reload();
		}
	}
}

class OfficeViewerSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: OfficeViewerPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.plugin.settings;
		const save = () => this.plugin.saveSettings();
		containerEl.empty();

		// ---------------------------------------------------------------- Anzeige
		const status = containerEl.createDiv({ cls: "office-viewer-setting-status" });
		status.setText("Suche LibreOffice …");
		void this.plugin.converter.detect().then((p) => {
			status.setText(
				p
					? `✅ LibreOffice gefunden: ${p}`
					: "⚠️ LibreOffice nicht gefunden – PowerPoint, .doc und .odt können nicht angezeigt werden. Unter NixOS z.B. `environment.systemPackages = [ pkgs.libreoffice ];`"
			);
		});

		new Setting(containerEl)
			.setName("Pfad zu soffice")
			.setDesc("Leer lassen für automatische Erkennung (PATH, /run/current-system/sw/bin, ~/.nix-profile/bin …).")
			.addText((t) =>
				t
					.setPlaceholder("/run/current-system/sw/bin/soffice")
					.setValue(s.sofficePath)
					.onChange(async (v) => {
						s.sofficePath = v.trim();
						this.plugin.converter.resetDetection();
						await save();
					})
			);

		new Setting(containerEl)
			.setName("Word-Dokumente (.docx) anzeigen als")
			.setDesc("Seiten: originalgetreues Layout mit echten Seitenumbrüchen. Fließtext: schneller, aber Seitenumbrüche nur ungefähr. Im Viewer jederzeit umschaltbar.")
			.addDropdown((d) =>
				d
					.addOption("pdf", "Seiten wie in Word (empfohlen)")
					.addOption("html", "Fließtext / HTML (schnell, Seiten nur ungefähr)")
					.setValue(s.docxMode)
					.onChange(async (v) => {
						s.docxMode = v as "html" | "pdf";
						await save();
						this.plugin.refreshViews();
					})
			);

		new Setting(containerEl)
			.setName("Standard-Zoom")
			.setDesc("Zoom für PDF-/Folienansicht (1 = Fensterbreite).")
			.addSlider((sl) =>
				sl
					.setLimits(0.5, 2, 0.1)
					.setValue(s.defaultZoom)
					.onChange(async (v) => {
						s.defaultZoom = v;
						await save();
					})
			);

		new Setting(containerEl)
			.setName("Dateiendungen")
			.setDesc("Kommagetrennt. PDF übernimmt Obsidians eingebauter Viewer (bzw. PDF++). Änderung braucht Neustart des Plugins.")
			.addTextArea((t) =>
				t.setValue(s.enabledExtensions).onChange(async (v) => {
					s.enabledExtensions = v;
					await save();
				})
			);

		if (this.plugin.skipped.length) {
			containerEl.createEl("p", {
				cls: "mod-warning",
				text: `Übersprungen (anderes Plugin zuständig): .${this.plugin.skipped.join(", .")} – das andere Plugin deaktivieren und Obsidian neu laden.`,
			});
		}

		// ---------------------------------------------------------------- Claude
		new Setting(containerEl).setName("Claude").setHeading();
		new Setting(containerEl)
			.setName("Claude-Verbindung")
			.setDesc("Claude Code nutzt das lokal installierte und angemeldete Programm. Mit einem API-Key braucht es keine Installation; abgerechnet wird pro Anfrage über die Anthropic Console, getrennt vom Claude-Abo.")
			.addDropdown((d) =>
				d
					.addOptions({ cli: "Claude Code (lokal)", api: "API-Key" })
					.setValue(s.claudeBackend)
					.onChange(async (v) => {
						s.claudeBackend = v as OfficeViewerSettings["claudeBackend"];
						await save();
						this.display();
					})
			);
		if (s.claudeBackend === "api") {
			new Setting(containerEl)
				.setName("API-Key")
				.setDesc("Schlüssel aus der Anthropic Console (platform.claude.com). Er liegt in Obsidians Schlüsselspeicher auf diesem Gerät, nicht im Vault.")
				.addComponent((el) =>
					new SecretComponent(this.app, el).setValue(s.apiKeySecret).onChange(async (v) => {
						s.apiKeySecret = v ?? "";
						await save();
					})
				);
			const test = new Setting(containerEl).setName("Verbindung testen").setDesc("Prüft den API-Key. Kostet nichts.");
			test.addButton((b) =>
				b.setButtonText("Testen").onClick(async () => {
					b.setDisabled(true);
					test.setDesc("Teste …");
					try {
						await this.plugin.api.test();
						test.setDesc("✅ Der API-Key funktioniert.");
					} catch (e) {
						test.setDesc(`⚠️ ${errMsg(e)}`);
					} finally {
						b.setDisabled(false);
					}
				})
			);
		} else {
			const cStatus = containerEl.createDiv({ cls: "office-viewer-setting-status", text: "Suche Claude Code …" });
			void this.plugin.claude.detect().then((p) =>
				cStatus.setText(p ? `✅ Claude Code gefunden: ${p}` : "⚠️ Claude Code nicht gefunden – Pfad unten angeben.")
			);

			new Setting(containerEl)
				.setName("Pfad zu claude")
				.setDesc("Leer lassen für automatische Erkennung.")
				.addText((t) =>
					t
						.setPlaceholder("/etc/profiles/per-user/…/bin/claude")
						.setValue(s.claudePath)
						.onChange(async (v) => {
							s.claudePath = v.trim();
							this.plugin.claude.resetDetection();
							await save();
						})
				);
		}
		new Setting(containerEl)
			.setName("Standard-Modell")
			.setDesc("Kann bei jeder Anfrage im Fenster geändert werden.")
			.addDropdown((d) =>
				d
					.addOptions(withCurrent(MODELS, s.claudeModel))
					.setValue(s.claudeModel)
					.onChange(async (v) => {
						s.claudeModel = v;
						await save();
					})
			);
		new Setting(containerEl)
			.setName("Standard-Komplexität (Effort)")
			.setDesc("Wie gründlich Claude nachdenkt. Höher = bessere Lösungen bei schweren Aufgaben, aber langsamer und mehr Verbrauch (Abo bzw. API-Kosten).")
			.addDropdown((d) =>
				d
					.addOptions(EFFORTS)
					.setValue(s.claudeEffort)
					.onChange(async (v) => {
						s.claudeEffort = v;
						await save();
					})
			);
		new Setting(containerEl)
			.setName("Eigene Wünsche für die Lösungen")
			.setDesc("Wird bei jeder Anfrage mitgeschickt, z.B. „kurz und stichpunktartig“ oder „wie für eine Prüfung, mit Fachbegriffen“.")
			.addTextArea((t) =>
				t.setValue(s.claudeStyle).onChange(async (v) => {
					s.claudeStyle = v;
					await save();
				})
			);

		new Setting(containerEl)
			.setName("Anweisungen für „In Notiz schreiben“")
			.setDesc("Wird bei jedem Schreiben in eine Notiz mitgeschickt (zusätzlich zu den Wünschen oben), z.B. „immer mit Merksatz-Callout am Ende“, „Fachbegriffe fett“, „Tags #lernen hinzufügen“.")
			.addTextArea((t) => {
				t.inputEl.rows = 4;
				t.setValue(s.noteInstructions).onChange(async (v) => {
					s.noteInstructions = v;
					await save();
				});
			});
		new Setting(containerEl)
			.setName("Notiz nach Titel umbenennen")
			.setDesc("Beginnt Claudes Antwort mit „# Titel“, bekommt die Notiz diesen Namen.")
			.addDropdown((d) =>
				d
					.addOptions({ untitled: "Nur „Unbenannt“-Notizen", always: "Immer", never: "Nie" })
					.setValue(s.renameFromTitle)
					.onChange(async (v) => {
						s.renameFromTitle = v as OfficeViewerSettings["renameFromTitle"];
						await save();
					})
			);
		new Setting(containerEl)
			.setName("PDF zum Abgeben – Standard")
			.setDesc("Vorauswahl im Claude-Fenster. Claude schreibt dafür eine eigenständige Kurzzusammenfassung, ein Handout bzw. Folien (keine Kopie der Notiz); das PDF wird neben der Notiz gespeichert und darin verlinkt.")
			.addDropdown((d) =>
				d
					.addOptions({ "": "Kein PDF", summary: "Kurzzusammenfassung (1 A4-Seite)", handout: "Handout (A4, 2–3 Seiten)", slides: "Präsentation (Folien quer)" })
					.setValue(s.notePdfKind)
					.onChange(async (v) => {
						s.notePdfKind = v as PdfKind;
						await save();
					})
			);
		new Setting(containerEl)
			.setName("Dein Name (für die PDFs)")
			.setDesc("Steht zusammen mit dem Datum unter dem Titel. Leer = nur Datum.")
			.addText((t) =>
				t
					.setPlaceholder("Vorname Nachname")
					.setValue(s.authorName)
					.onChange(async (v) => {
						s.authorName = v;
						await save();
					})
			);
		new Setting(containerEl)
			.setName("Ganze Notiz als Kontext mitschicken")
			.setDesc("Beim Schreiben in eine Notiz den Notizinhalt mitschicken, damit Claude passend ergänzt. Pro Anfrage änderbar.")
			.addToggle((t) =>
				t.setValue(s.noteWithContext).onChange(async (v) => {
					s.noteWithContext = v;
					await save();
				})
			);
		new Setting(containerEl)
			.setName("Ordner für Ausschnitt-Bilder")
			.setDesc("Leer = Obsidians Einstellung für Anhänge (Dateien & Links → Speicherort für Anhänge). Z.B. „00_Images“.")
			.addText((t) =>
				t
					.setPlaceholder("00_Images")
					.setValue(s.snipFolder)
					.onChange(async (v) => {
						s.snipFolder = v.trim();
						await save();
					})
			);
		new Setting(containerEl)
			.setName("Seitentext als Kontext mitschicken")
			.setDesc("Bei Ausschnitten zusätzlich den Text der ganzen Seite an Claude geben (hilft beim Verständnis). Pro Anfrage änderbar.")
			.addToggle((t) =>
				t.setValue(s.snipWithContext).onChange(async (v) => {
					s.snipWithContext = v;
					await save();
				})
			);

		// ---------------------------------------------------------------- Notizen
		new Setting(containerEl).setName("Notizen").setHeading();
		new Setting(containerEl)
			.setName("Tagesnotiz automatisch ab … Seiten")
			.setDesc("PDFs mit mehr Seiten (z.B. Lehrmittel) speichern standardmäßig in Tagesnotizen. Pro Dokument wird deine letzte Wahl gemerkt.")
			.addText((t) => {
				t.inputEl.type = "number";
				t.setValue(String(s.dayThreshold)).onChange(async (v) => {
					s.dayThreshold = Math.max(1, Number(v) || DEFAULT_SETTINGS.dayThreshold);
					await save();
				});
			});
		new Setting(containerEl)
			.setName("Ordner für Tagesnotizen")
			.setDesc("Wird an den Dokumentnamen angehängt: „Lehrmittel – Notizen/2026-11-28 Lehrmittel.md“.")
			.addText((t) =>
				t.setValue(s.dayFolderSuffix).onChange(async (v) => {
					s.dayFolderSuffix = v || DEFAULT_SETTINGS.dayFolderSuffix;
					await save();
				})
			);
		new Setting(containerEl)
			.setName("In Obsidians Tagesnotiz verlinken")
			.setDesc("Fügt in der normalen Tagesnotiz unter „## Unterricht“ eine Zeile mit Fach, Lehrmittel und Seiten ein.")
			.addToggle((t) =>
				t.setValue(s.linkInDailyNote).onChange(async (v) => {
					s.linkInDailyNote = v;
					await save();
				})
			);
		new Setting(containerEl)
			.setName("Name der Lösungs-Notiz (ganzes Dokument)")
			.setDesc("Wird an den Dokumentnamen angehängt.")
			.addText((t) =>
				t.setValue(s.noteSuffix).onChange(async (v) => {
					s.noteSuffix = v || DEFAULT_SETTINGS.noteSuffix;
					await save();
				})
			);
		const remembered = Object.keys(s.docTargets).length;
		new Setting(containerEl)
			.setName("Gemerkte Ziele zurücksetzen")
			.setDesc(`Für ${remembered} Dokument(e) ist gespeichert, ob Tagesnotiz oder eine Notiz.`)
			.addButton((b) =>
				b.setButtonText("Zurücksetzen").onClick(async () => {
					s.docTargets = {};
					await save();
					this.display();
				})
			);

		// ---------------------------------------------------------------- Sonstiges
		new Setting(containerEl).setName("Sonstiges").setHeading();
		new Setting(containerEl)
			.setName("Cache")
			.setDesc(`Konvertierte PDFs liegen außerhalb des Vaults (werden nicht mit Proton synchronisiert): ${this.plugin.converter.cacheDir}`)
			.addButton((b) =>
				b.setButtonText("Cache leeren").onClick(async () => {
					await this.plugin.converter.clearCache();
					new Notice("Study Desk: Cache geleert.");
				})
			);
	}
}

export type { Target, TFile };

/** Offset where a new block is inserted: end of the cursor/selection line, an empty line itself, or the end. */
function blockInsertOffset(text: string, mode: InsertMode, sel: { from: number; to: number }): number {
	if (mode === "end") return text.replace(/\s*$/, "").length;
	const at = mode === "below" ? sel.to : sel.from;
	const lineStart = text.lastIndexOf("\n", at - 1) + 1;
	let lineEnd = text.indexOf("\n", at);
	if (lineEnd < 0) lineEnd = text.length;
	return text.slice(lineStart, lineEnd).trim() ? lineEnd : lineStart;
}

/** Level of the last heading before `offset` (0 = none), ignoring frontmatter and code blocks. */
function headingLevelAt(text: string, offset: number): number {
	const lines = text.slice(0, offset).split("\n");
	let i = 0;
	if (lines[0] === "---") i = lines.indexOf("---", 1) + 1 || lines.length;
	let level = 0;
	let fence = false;
	for (; i < lines.length; i++) {
		if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
		else if (!fence) {
			const m = lines[i].match(/^(#{1,6})\s/);
			if (m) level = m[1].length;
		}
	}
	return level;
}
