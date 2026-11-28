import { App, FileSystemAdapter, Modal, normalizePath, Notice, Plugin, PluginSettingTab, Setting, TFile, WorkspaceLeaf } from "obsidian";
import { promises as fs } from "fs";
import * as path from "path";
import * as XLSX from "xlsx";
import { OfficeView, VIEW_TYPE_OFFICE } from "./view";
import { Converter } from "./converter";
import { buildPrompt, buildSnipPrompt, ClaudeRunner, EFFORTS, extractPdfText, makeJobDir, MODELS } from "./claude";
import { renderRegion, selectRegion } from "./snip";

/** generateMarkdownLink may return an embed ("![[…]]") for attachments – we want a normal link. */
function plainLink(link: string): string {
	return link.startsWith("!") ? link.slice(1) : link;
}

function metaLine(model: string, effort: string): string {
	return [model || "Standardmodell", effort ? `Effort: ${effort}` : ""].filter(Boolean).join(", ");
}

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
};

const SOLVABLE = new Set(["pdf", "docx", "doc", "odt", "rtf", "xlsx", "xlsm", "xls", "ods", "csv", "pptx", "ppt", "odp", "txt", "md"]);
const SHEETS = new Set(["xlsx", "xlsm", "xls", "ods", "csv"]);

export default class OfficeViewerPlugin extends Plugin {
	settings!: OfficeViewerSettings;
	converter!: Converter;
	claude!: ClaudeRunner;
	registered: string[] = [];
	skipped: string[] = [];
	private busy = new Set<string>();

	async onload() {
		await this.loadSettings();
		this.converter = new Converter(() => this.settings.sofficePath);
		this.claude = new ClaudeRunner(() => this.settings.claudePath);

		this.registerView(VIEW_TYPE_OFFICE, (leaf: WorkspaceLeaf) => new OfficeView(leaf, this));

		// "Aufgaben mit Claude lösen": command, right-click in file explorer, ⋮ menu of any open file (incl. PDFs)
		this.addCommand({
			id: "solve-with-claude",
			name: "Aufgaben im Dokument mit Claude lösen",
			checkCallback: (checking) => {
				const f = this.app.workspace.getActiveFile();
				if (!f || !SOLVABLE.has(f.extension.toLowerCase())) return false;
				if (!checking) this.askAndSolve(f);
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
						.onClick(() => this.askAndSolve(file))
				);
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

	private pdfButtons = new Set<HTMLElement>();

	private addClaudeButtonToPdfViews() {
		for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
			const view = leaf.view as any;
			const actions: HTMLElement | undefined = view?.containerEl?.querySelector(".view-actions");
			if (!actions || actions.querySelector(".office-viewer-claude")) continue;
			const btn = view.addAction("bot", "Aufgaben mit Claude lösen", () => {
				const f = view.file as TFile | null;
				if (f) this.askAndSolve(f);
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

	// ------------------------------------------------------------ Claude

	askAndSolve(file: TFile) {
		new SolveModal(this.app, file, this.settings, (o) => void this.solveWithClaude(file, o.extra, o.model, o.effort)).open();
	}

	notePathFor(file: TFile): string {
		const dir = file.parent?.path ?? "";
		const name = `${file.basename}${this.settings.noteSuffix}.md`.replace(/[\\/:*?"<>|#^[\]]/g, "-");
		return normalizePath(dir && dir !== "/" ? `${dir}/${name}` : name);
	}

	async solveWithClaude(file: TFile, extra = "", model = this.settings.claudeModel, effort = this.settings.claudeEffort) {
		if (this.busy.has(file.path)) {
			new Notice("Claude arbeitet bereits an diesem Dokument …");
			return;
		}
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) return;
		const abs = path.join(adapter.getBasePath(), file.path);
		const ext = file.extension.toLowerCase();

		this.busy.add(file.path);
		const notice = new Notice("🤖 Claude: Dokument wird vorbereitet …", 0);
		const status = (s: string) => notice.setMessage(`🤖 Claude löst die Aufgaben in „${file.basename}" … ${s}`);
		const job = await makeJobDir(path.join(this.converter.cacheDir, "jobs"));
		try {
			// 1. Get the document as PDF + text
			let text = "";
			let hasPdf = false;
			if (ext === "txt" || ext === "md") {
				text = await this.app.vault.read(file);
			} else {
				if (SHEETS.has(ext)) {
					const wb = XLSX.read(await this.app.vault.readBinary(file), { type: "array" });
					text = wb.SheetNames.map((n) => `--- Tabellenblatt: ${n} ---\n${XLSX.utils.sheet_to_csv(wb.Sheets[n])}`).join("\n\n");
				}
				let pdf: string | null = ext === "pdf" ? abs : null;
				if (!pdf) {
					try {
						pdf = await this.converter.toPdf(abs, file.stat.mtime, file.stat.size);
					} catch (e) {
						if (!text) throw e; // sheets still work with CSV only
					}
				}
				if (pdf) {
					await fs.copyFile(pdf, path.join(job, "dokument.pdf"));
					hasPdf = true;
					if (!text) text = await extractPdfText(new Uint8Array(await fs.readFile(pdf)));
				}
			}
			if (!text.trim()) text = "(Kein Text extrahierbar – vermutlich ein Scan. Bitte ./dokument.pdf mit dem Read-Werkzeug lesen.)";

			// 2. Ask Claude
			status("");
			const prompt = buildPrompt({ docName: file.name, text, hasPdf, extra, style: this.settings.claudeStyle });
			const answer = await this.claude.run(prompt, job, model, effort, status);

			// 3. Write / append note next to the document
			const stamp = window.moment().format("DD.MM.YYYY HH:mm");
			const section = `## Lösungen vom ${stamp}${extra.trim() ? ` – ${extra.trim()}` : ""}\n\n*Claude: ${metaLine(model, effort)}*\n\n${answer}\n`;
			notice.hide();
			await this.appendToNote(file, section);
		} catch (e) {
			notice.hide();
			console.error("Office Viewer / Claude:", e);
			new Notice(`❌ Claude-Fehler: ${e instanceof Error ? e.message.slice(0, 400) : e}`, 15000);
		} finally {
			this.busy.delete(file.path);
			fs.rm(job, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	/** Appends a section to "<doc> – Lösungen.md" (creates it if needed) and opens it beside the document. */
	async appendToNote(file: TFile, section: string) {
		const notePath = this.notePathFor(file);
		let note = this.app.vault.getAbstractFileByPath(notePath);
		if (note instanceof TFile) {
			await this.app.vault.process(note, (c) => `${c.trimEnd()}\n\n---\n\n${section}`);
		} else {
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
			note = await this.app.vault.create(notePath, content);
		}
		new Notice(`✅ Gespeichert in „${notePath}"`, 6000);

		// Reuse an already open tab of the note, otherwise open it beside the document
		const existing = this.app.workspace.getLeavesOfType("markdown").find((l) => (l.view as any).file?.path === notePath);
		if (existing) {
			this.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf = this.app.workspace.getLeaf("split", "vertical");
		await leaf.openFile(note as TFile);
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
		let rendered: { png: ArrayBuffer; pageText: string };
		try {
			rendered = await renderRegion(await getPdf(), region);
		} catch (e) {
			new Notice(`❌ Ausschnitt konnte nicht erstellt werden: ${e instanceof Error ? e.message : e}`);
			return;
		}
		new SnipModal(this.app, rendered.png, region.page, this.settings, (o) =>
			void this.solveSnippet(file, region.page, rendered, o)
		).open();
	}

	private async solveSnippet(
		file: TFile,
		page: number,
		r: { png: ArrayBuffer; pageText: string },
		o: { instruction: string; model: string; effort: string; withContext: boolean }
	) {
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
			const notePath = this.notePathFor(file);
			const imgName = `${file.basename} S${page} Ausschnitt ${window.moment().format("YYYYMMDD-HHmmss")}.png`.replace(/[\\/:*?"<>|#^[\]]/g, "-");
			const imgPath = await this.snipImagePath(imgName, notePath);
			const img = await this.app.vault.createBinary(imgPath, r.png);
			const embed = this.app.fileManager.generateMarkdownLink(img, notePath);

			const stamp = window.moment().format("DD.MM.YYYY HH:mm");
			const pageLink = plainLink(this.app.fileManager.generateMarkdownLink(file, notePath, file.extension === "pdf" ? `#page=${page}` : "", `Seite ${page}`));
			const section = [
				`## Ausschnitt ${pageLink} – ${stamp}`,
				"",
				`*Claude: ${metaLine(o.model, o.effort)}*`,
				"",
				`!${embed.startsWith("!") ? embed.slice(1) : embed}`,
				"",
				`> **Auftrag:** ${(o.instruction.trim() || "Löse die Aufgabe in diesem Ausschnitt.").replace(/\n/g, " ")}`,
				"",
				answer,
				"",
			].join("\n");
			notice.hide();
			await this.appendToNote(file, section);
		} catch (e) {
			notice.hide();
			console.error("Office Viewer / Claude snippet:", e);
			new Notice(`❌ Claude-Fehler: ${e instanceof Error ? e.message.slice(0, 400) : e}`, 15000);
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

	/** Snip inside Obsidian's own PDF viewer. */
	snipInPdfView(view: any) {
		const file = view?.file as TFile | undefined;
		const root: HTMLElement | null = view?.containerEl?.querySelector(".pdf-viewer-container") ?? view?.contentEl ?? null;
		if (!file || !root) {
			new Notice("Kein PDF geöffnet.");
			return;
		}
		void this.snipAndAsk(
			file,
			root,
			() => Array.from(root.querySelectorAll<HTMLElement>(".page[data-page-number]")),
			(el) => Number(el.dataset.pageNumber),
			async () => new Uint8Array(await this.app.vault.readBinary(file)),
			// The canvas wrapper is the exact page area (without the page border)
			(el) => (el.querySelector(".canvasWrapper") ?? el).getBoundingClientRect()
		);
	}

	extensionList(): string[] {
		return this.settings.enabledExtensions
			.split(/[\s,;]+/)
			.map((s) => s.trim().replace(/^\./, "").toLowerCase())
			.filter((s) => s && s !== "pdf" && s !== "md");
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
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
		containerEl.empty();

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
					.setValue(this.plugin.settings.sofficePath)
					.onChange(async (v) => {
						this.plugin.settings.sofficePath = v.trim();
						this.plugin.converter.resetDetection();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Word-Dokumente (.docx) anzeigen als")
			.setDesc("Seiten: originalgetreues Layout mit echten Seitenumbrüchen. Fließtext: schneller, aber Seitenumbrüche nur ungefähr. Im Viewer jederzeit umschaltbar.")
			.addDropdown((d) =>
				d
					.addOption("pdf", "Seiten wie in Word (empfohlen)")
					.addOption("html", "Fließtext / HTML (schnell, Seiten nur ungefähr)")
					.setValue(this.plugin.settings.docxMode)
					.onChange(async (v) => {
						this.plugin.settings.docxMode = v as "html" | "pdf";
						await this.plugin.saveSettings();
						this.plugin.refreshViews();
					})
			);

		new Setting(containerEl)
			.setName("Standard-Zoom")
			.setDesc("Zoom für PDF-/Folienansicht (1 = Fensterbreite).")
			.addSlider((s) =>
				s
					.setLimits(0.5, 2, 0.1)
					.setValue(this.plugin.settings.defaultZoom)
					.setDynamicTooltip()
					.onChange(async (v) => {
						this.plugin.settings.defaultZoom = v;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Dateiendungen")
			.setDesc("Kommagetrennt. PDF übernimmt Obsidians eingebauter Viewer (bzw. PDF++). Änderung braucht Neustart des Plugins.")
			.addTextArea((t) =>
				t.setValue(this.plugin.settings.enabledExtensions).onChange(async (v) => {
					this.plugin.settings.enabledExtensions = v;
					await this.plugin.saveSettings();
				})
			);

		if (this.plugin.skipped.length) {
			containerEl.createEl("p", {
				cls: "mod-warning",
				text: `Übersprungen (anderes Plugin zuständig): .${this.plugin.skipped.join(", .")} – das andere Plugin deaktivieren und Obsidian neu laden.`,
			});
		}

		containerEl.createEl("h3", { text: "Claude (Aufgaben lösen)" });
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
					.setValue(this.plugin.settings.claudePath)
					.onChange(async (v) => {
						this.plugin.settings.claudePath = v.trim();
						this.plugin.claude.resetDetection();
						await this.plugin.saveSettings();
					})
			);
		new Setting(containerEl)
			.setName("Standard-Modell")
			.setDesc("Kann bei jeder Anfrage im Fenster geändert werden.")
			.addDropdown((d) =>
				d
					.addOptions(withCurrent(MODELS, this.plugin.settings.claudeModel))
					.setValue(this.plugin.settings.claudeModel)
					.onChange(async (v) => {
						this.plugin.settings.claudeModel = v;
						await this.plugin.saveSettings();
					})
			);
		new Setting(containerEl)
			.setName("Standard-Komplexität (Effort)")
			.setDesc("Wie gründlich Claude nachdenkt. Höher = bessere Lösungen bei schweren Aufgaben, aber langsamer und mehr Verbrauch deines Abos.")
			.addDropdown((d) =>
				d
					.addOptions(EFFORTS)
					.setValue(this.plugin.settings.claudeEffort)
					.onChange(async (v) => {
						this.plugin.settings.claudeEffort = v;
						await this.plugin.saveSettings();
					})
			);
		new Setting(containerEl)
			.setName("Eigene Wünsche für die Lösungen")
			.setDesc("Wird bei jeder Anfrage mitgeschickt, z.B. „kurz und stichpunktartig“ oder „wie für eine Prüfung, mit Fachbegriffen“.")
			.addTextArea((t) =>
				t.setValue(this.plugin.settings.claudeStyle).onChange(async (v) => {
					this.plugin.settings.claudeStyle = v;
					await this.plugin.saveSettings();
				})
			);
		new Setting(containerEl)
			.setName("Name der Lösungs-Notiz")
			.setDesc("Wird an den Dokumentnamen angehängt.")
			.addText((t) =>
				t.setValue(this.plugin.settings.noteSuffix).onChange(async (v) => {
					this.plugin.settings.noteSuffix = v || DEFAULT_SETTINGS.noteSuffix;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Ordner für Ausschnitt-Bilder")
			.setDesc("Leer = Obsidians Einstellung für Anhänge (Dateien & Links → Speicherort für Anhänge). Z.B. „00_Images“.")
			.addText((t) =>
				t
					.setPlaceholder("00_Images")
					.setValue(this.plugin.settings.snipFolder)
					.onChange(async (v) => {
						this.plugin.settings.snipFolder = v.trim();
						await this.plugin.saveSettings();
					})
			);
		new Setting(containerEl)
			.setName("Seitentext als Kontext mitschicken")
			.setDesc("Bei Ausschnitten zusätzlich den Text der ganzen Seite an Claude geben (hilft beim Verständnis). Pro Anfrage änderbar.")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.snipWithContext).onChange(async (v) => {
					this.plugin.settings.snipWithContext = v;
					await this.plugin.saveSettings();
				})
			);

		containerEl.createEl("h3", { text: "Sonstiges" });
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

/** Keeps a previously saved custom model name selectable in the dropdown. */
function withCurrent(opts: Record<string, string>, current: string): Record<string, string> {
	return current && !(current in opts) ? { ...opts, [current]: current } : opts;
}

interface SolveOptions {
	extra: string;
	model: string;
	effort: string;
}

class SolveModal extends Modal {
	constructor(
		app: App,
		private file: TFile,
		private settings: OfficeViewerSettings,
		private onSubmit: (o: SolveOptions) => void
	) {
		super(app);
	}
	onOpen() {
		const { contentEl } = this;
		this.setTitle("Aufgaben mit Claude lösen");
		contentEl.createEl("p", {
			text: `Claude liest „${this.file.name}", löst die Aufgaben und speichert die Lösungen als Notiz im selben Ordner.`,
		});
		let extra = "";
		let model = this.settings.claudeModel;
		let effort = this.settings.claudeEffort;
		const submit = () => {
			this.close();
			this.onSubmit({ extra, model, effort });
		};
		new Setting(contentEl).setName("Modell").addDropdown((d) =>
			d
				.addOptions(withCurrent(MODELS, model))
				.setValue(model)
				.onChange((v) => (model = v))
		);
		new Setting(contentEl).setName("Komplexität").addDropdown((d) =>
			d
				.addOptions(EFFORTS)
				.setValue(effort)
				.onChange((v) => (effort = v))
		);
		new Setting(contentEl)
			.setName("Zusatz (optional)")
			.setDesc("Z.B. „nur Aufgabe 3“ oder „ausführlicher erklären“.")
			.addText((t) => {
				t.onChange((v) => (extra = v));
				t.inputEl.addEventListener("keydown", (e) => {
					if (e.key === "Enter") submit();
				});
				window.setTimeout(() => t.inputEl.focus(), 10);
			});
		new Setting(contentEl).addButton((b) => {
			b.setButtonText("Lösen").onClick(submit);
			b.buttonEl.addClass("office-viewer-claude");
		});
	}
	onClose() {
		this.contentEl.empty();
	}
}

interface SnipOptions {
	instruction: string;
	model: string;
	effort: string;
	withContext: boolean;
}

class SnipModal extends Modal {
	private url = "";
	constructor(
		app: App,
		private png: ArrayBuffer,
		private page: number,
		private settings: OfficeViewerSettings,
		private onSubmit: (o: SnipOptions) => void
	) {
		super(app);
	}
	onOpen() {
		const { contentEl } = this;
		this.setTitle(`Ausschnitt von Seite ${this.page} an Claude schicken`);
		this.url = URL.createObjectURL(new Blob([this.png], { type: "image/png" }));
		contentEl.createEl("img", { cls: "office-viewer-snip-preview", attr: { src: this.url } });

		const o: SnipOptions = {
			instruction: "",
			model: this.settings.claudeModel,
			effort: this.settings.claudeEffort,
			withContext: this.settings.snipWithContext,
		};
		const submit = () => {
			this.close();
			this.onSubmit(o);
		};

		const ta = contentEl.createEl("textarea", {
			cls: "office-viewer-snip-question",
			attr: { placeholder: "Was soll Claude damit machen? (leer = „Löse die Aufgabe in diesem Ausschnitt.“)", rows: "3" },
		});
		ta.addEventListener("input", () => (o.instruction = ta.value));
		ta.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				submit();
			}
		});
		window.setTimeout(() => ta.focus(), 10);

		new Setting(contentEl).setName("Modell").addDropdown((d) =>
			d
				.addOptions(withCurrent(MODELS, o.model))
				.setValue(o.model)
				.onChange((v) => (o.model = v))
		);
		new Setting(contentEl).setName("Komplexität").addDropdown((d) =>
			d
				.addOptions(EFFORTS)
				.setValue(o.effort)
				.onChange((v) => (o.effort = v))
		);
		new Setting(contentEl)
			.setName("Seitentext als Kontext mitschicken")
			.addToggle((t) => t.setValue(o.withContext).onChange((v) => (o.withContext = v)));
		new Setting(contentEl)
			.setDesc("Strg + Enter zum Senden")
			.addButton((b) => {
				b.setButtonText("An Claude schicken").onClick(submit);
				b.buttonEl.addClass("office-viewer-claude");
			});
	}
	onClose() {
		URL.revokeObjectURL(this.url);
		this.contentEl.empty();
	}
}

export type { TFile };
