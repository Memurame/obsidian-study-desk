import { App, FileSystemAdapter, normalizePath, Notice, Plugin, PluginSettingTab, Setting, TFile, WorkspaceLeaf } from "obsidian";
import { promises as fs } from "fs";
import * as path from "path";
import * as XLSX from "xlsx";
import { OfficeView, VIEW_TYPE_OFFICE } from "./view";
import { Converter } from "./converter";
import { buildPrompt, buildSnipPrompt, ClaudeRunner, EFFORTS, extractPdfText, makeJobDir, MODELS } from "./claude";
import { renderRegion, selectRegion } from "./snip";
import { NoteWriter, plainLink, Target, TargetKind } from "./notes";
import { ModalContext, SnipModal, SnipOptions, SolveModal, SolveOptions, withCurrent } from "./modals";
import { formatPages, parsePages, pdfPageCount, subsetPdf, visiblePage } from "./pages";

export interface OfficeViewerSettings {
	sofficePath: string;
	docxMode: "html" | "pdf";
	defaultZoom: number;
	enabledExtensions: string;
	claudePath: string;
	claudeModel: string;
	claudeEffort: string;
	claudeStyle: string;
	noteSuffix: string;
	snipFolder: string;
	snipWithContext: boolean;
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
	claudePath: "",
	claudeModel: "",
	claudeEffort: "",
	claudeStyle: "",
	noteSuffix: " – Lösungen",
	snipFolder: "",
	snipWithContext: true,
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
	notes!: NoteWriter;
	registered: string[] = [];
	skipped: string[] = [];
	private busy = new Set<string>();
	private pdfButtons = new Set<HTMLElement>();

	async onload() {
		await this.loadSettings();
		this.converter = new Converter(() => this.settings.sofficePath);
		this.claude = new ClaudeRunner(() => this.settings.claudePath);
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
					const page = office?.file === f ? office.visiblePage() : leaf?.view.getViewType() === "pdf" ? this.pdfVisiblePage(leaf.view) : null;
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
				const pdf = leaf?.view.getViewType() === "pdf" ? leaf.view : null;
				if (!office?.file && !pdf) return false;
				if (!checking) {
					if (office?.file) void office.startSnip();
					else this.snipInPdfView(pdf);
				}
				return true;
			},
		});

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
			} catch (e) {
				this.skipped.push(ext);
			}
		}
		if (this.skipped.length) {
			new Notice(
				`Office Viewer: ".${this.skipped.join(", .")}" wird schon von einem anderen Plugin geöffnet und wurde übersprungen.`,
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
				new Notice("Office Viewer: Cache geleert.");
			},
		});

		this.addSettingTab(new OfficeViewerSettingTab(this.app, this));
	}

	onunload() {
		this.converter.dispose();
		this.claude.cancelAll();
		this.pdfButtons.forEach((el) => el.remove());
		this.pdfButtons.clear();
	}

	// ------------------------------------------------------------ Obsidian PDF viewer integration

	private pdfRoot(view: any): HTMLElement | null {
		return view?.containerEl?.querySelector(".pdf-viewer-container") ?? view?.contentEl ?? null;
	}

	private pdfPages(root: HTMLElement): HTMLElement[] {
		return Array.from(root.querySelectorAll<HTMLElement>(".page[data-page-number]"));
	}

	pdfVisiblePage(view: any): number | null {
		const root = this.pdfRoot(view);
		return root ? visiblePage(root, this.pdfPages(root), (el) => Number(el.dataset.pageNumber)) : null;
	}

	private addClaudeButtonToPdfViews() {
		for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
			const view = leaf.view as any;
			const actions: HTMLElement | undefined = view?.containerEl?.querySelector(".view-actions");
			if (!actions || actions.querySelector(".office-viewer-claude")) continue;
			const btn = view.addAction("bot", "Aufgaben mit Claude lösen", () => {
				const f = view.file as TFile | null;
				if (f) void this.askAndSolve(f, this.pdfVisiblePage(view) ?? undefined);
			}) as HTMLElement;
			btn.addClass("office-viewer-claude", "office-viewer-claude-action");
			btn.createSpan({ text: "Aufgaben lösen" });
			this.pdfButtons.add(btn);

			const snip = view.addAction("scissors", "Bildausschnitt an Claude schicken", () => this.snipInPdfView(view)) as HTMLElement;
			snip.addClass("office-viewer-claude", "office-viewer-claude-action");
			snip.createSpan({ text: "Ausschnitt" });
			this.pdfButtons.add(snip);
		}
	}

	/** Snip inside Obsidian's own PDF viewer. */
	snipInPdfView(view: any) {
		const file = view?.file as TFile | undefined;
		const root = this.pdfRoot(view);
		if (!file || !root) {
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
			const prompt = buildPrompt({ docName: file.name, text, hasPdf, extra: o.extra, style: this.settings.claudeStyle, pagesInfo });
			const answer = await this.claude.run(prompt, job, o.model, o.effort, status);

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
			console.error("Office Viewer / Claude:", e);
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
			const prompt = buildSnipPrompt({
				docName: file.name,
				page,
				pageText: o.withContext ? r.pageText : "",
				instruction: o.instruction,
				style: this.settings.claudeStyle,
			});
			const answer = await this.claude.run(prompt, job, o.model, o.effort, status);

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
			console.error("Office Viewer / Claude snippet:", e);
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
		for (let i = 1; this.app.vault.getAbstractFileByPath(p); i++) p = normalizePath(`${folder}/${name.replace(/\.png$/, ` ${i}.png`)}`);
		return p;
	}

	// ------------------------------------------------------------ misc

	extensionList(): string[] {
		return this.settings.enabledExtensions
			.split(/[\s,;]+/)
			.map((s) => s.trim().replace(/^\./, "").toLowerCase())
			.filter((s) => s && s !== "pdf" && s !== "md");
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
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
		this.plugin.converter.detect().then((p) => {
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
					.setDynamicTooltip()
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
		const cStatus = containerEl.createDiv({ cls: "office-viewer-setting-status", text: "Suche Claude Code …" });
		this.plugin.claude.detect().then((p) =>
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
			.setDesc("Wie gründlich Claude nachdenkt. Höher = bessere Lösungen bei schweren Aufgaben, aber langsamer und mehr Verbrauch deines Abos.")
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
					new Notice("Office Viewer: Cache geleert.");
				})
			);
	}
}

export type { Target, TFile };
