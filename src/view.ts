import { FileSystemAdapter, FileView, loadPdfJs, Notice, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import { promises as fs } from "fs";
import * as path from "path";
import * as XLSX from "xlsx";
import type OfficeViewerPlugin from "./main";
import { visiblePage } from "./pages";

export const VIEW_TYPE_OFFICE = "office-viewer";

const SHEET_EXT = new Set(["xlsx", "xlsm", "xls", "xlsb", "ods", "csv", "tsv"]);
const MAX_ROWS = 5000;
const MAX_COLS = 200;

type Mode = "html" | "pdf" | "sheet";

export class OfficeView extends FileView {
	private toolbar!: HTMLElement;
	private body!: HTMLElement;
	private zoom = 1;
	private mode: Mode = "html";
	private renderToken = 0;
	private cleanup: (() => void)[] = [];
	private modeBtn?: HTMLElement;

	constructor(leaf: WorkspaceLeaf, private plugin: OfficeViewerPlugin) {
		super(leaf);
		this.zoom = plugin.settings.defaultZoom;
		this.navigation = true;
	}

	getViewType() {
		return VIEW_TYPE_OFFICE;
	}
	getDisplayText() {
		return this.file?.basename ?? "Office";
	}
	getIcon() {
		const ext = this.file?.extension ?? "";
		if (SHEET_EXT.has(ext)) return "sheet";
		if (["pptx", "ppt", "odp"].includes(ext)) return "presentation";
		return "file-text";
	}
	canAcceptExtension(ext: string) {
		return this.plugin.registered.includes(ext);
	}

	async onOpen() {
		this.contentEl.empty();
		this.contentEl.addClass("office-viewer");
		this.toolbar = this.contentEl.createDiv({ cls: "office-viewer-toolbar" });
		this.body = this.contentEl.createDiv({ cls: "office-viewer-body" });

		// Live-reload when the file changes (saved in LibreOffice, or Proton sync pulled a new version)
		this.registerEvent(
			this.app.vault.on("modify", (f) => {
				if (this.file && f.path === this.file.path) this.scheduleReload();
			})
		);
	}

	async onLoadFile(file: TFile) {
		const ext = file.extension.toLowerCase();
		this.mode = SHEET_EXT.has(ext) ? "sheet" : ext === "docx" ? this.plugin.settings.docxMode : "pdf";
		this.buildToolbar();
		this.watchOnDisk(file);
		await this.render();
	}

	async onUnloadFile(_file: TFile) {
		this.unwatch?.();
		this.unwatch = undefined;
		this.disposeRender();
		this.body.empty();
	}

	async onClose() {
		this.unwatch?.();
		window.clearTimeout(this.reloadTimer);
	}

	private unwatch?: () => void;
	private reloadTimer = 0;
	private lastMtime = 0;

	/** Debounced reload: LibreOffice writes in several steps, wait until it's done. */
	private scheduleReload() {
		window.clearTimeout(this.reloadTimer);
		this.reloadTimer = window.setTimeout(() => this.reload(), 800);
	}

	/**
	 * Extra watcher directly on disk. LibreOffice may save via temp file + rename,
	 * which Obsidian doesn't always report as "modify" — this catches it reliably.
	 */
	private watchOnDisk(file: TFile) {
		this.unwatch?.();
		let abs: string;
		try {
			abs = this.absPath(file);
		} catch {
			return;
		}
		const dir = path.dirname(abs);
		const name = path.basename(abs);
		this.lastMtime = 0;
		fs.stat(abs).then((s) => (this.lastMtime = s.mtimeMs)).catch(() => undefined);
		try {
			// eslint-disable-next-line @typescript-eslint/no-var-requires
			const watcher = require("fs").watch(dir, (_ev: string, changed: string | null) => {
				if (changed && changed !== name) return;
				fs.stat(abs)
					.then((s) => {
						if (s.mtimeMs !== this.lastMtime && s.size > 0) {
							this.lastMtime = s.mtimeMs;
							this.scheduleReload();
						}
					})
					.catch(() => undefined);
			});
			this.unwatch = () => watcher.close();
		} catch (e) {
			console.debug("Office Viewer: fs.watch unavailable", e);
		}
	}

	async editInLibreOffice() {
		if (!this.file) return;
		try {
			await this.plugin.converter.openForEditing(this.absPath(this.file));
			new Notice("Wird in LibreOffice geöffnet … Nach dem Speichern aktualisiert sich die Ansicht hier automatisch.", 6000);
		} catch (e) {
			new Notice(`Office Viewer: ${e instanceof Error ? e.message : e}`);
		}
	}

	reload() {
		void this.render();
	}

	private disposeRender() {
		this.cleanup.forEach((fn) => fn());
		this.cleanup = [];
	}

	// ---------------------------------------------------------------- toolbar

	private buildToolbar() {
		this.toolbar.empty();
		const btn = (icon: string, label: string, onClick: () => void) => {
			const b = this.toolbar.createEl("button", { cls: "clickable-icon office-viewer-btn", attr: { "aria-label": label } });
			setIcon(b, icon);
			b.onclick = onClick;
			return b;
		};

		if (this.mode !== "sheet") {
			btn("zoom-out", "Verkleinern", () => this.setZoom(this.zoom - 0.1));
			btn("zoom-in", "Vergrößern", () => this.setZoom(this.zoom + 0.1));
			btn("maximize-2", "Fensterbreite", () => this.setZoom(1));
		}
		if (this.file?.extension === "docx") {
			this.modeBtn = this.toolbar.createEl("button", { cls: "office-viewer-textbtn" });
			this.updateModeBtn();
			this.modeBtn.onclick = () => {
				this.mode = this.mode === "html" ? "pdf" : "html";
				this.updateModeBtn();
				this.reload();
			};
		}
		this.toolbar.createDiv({ cls: "office-viewer-spacer" });
		const edit = this.toolbar.createEl("button", { cls: "office-viewer-textbtn mod-cta", attr: { "aria-label": "In LibreOffice bearbeiten" } });
		setIcon(edit.createSpan({ cls: "office-viewer-btnicon" }), "pencil");
		edit.createSpan({ text: "Bearbeiten" });
		edit.onclick = () => this.editInLibreOffice();
		const ai = this.toolbar.createEl("button", { cls: "office-viewer-textbtn office-viewer-claude", attr: { "aria-label": "Aufgaben mit Claude lösen" } });
		setIcon(ai.createSpan({ cls: "office-viewer-btnicon" }), "bot");
		ai.createSpan({ text: "Aufgaben lösen" });
		ai.onclick = () => this.file && void this.plugin.askAndSolve(this.file, this.visiblePage() ?? undefined);
		const snip = this.toolbar.createEl("button", { cls: "office-viewer-textbtn office-viewer-claude", attr: { "aria-label": "Bildausschnitt an Claude schicken" } });
		setIcon(snip.createSpan({ cls: "office-viewer-btnicon" }), "scissors");
		snip.createSpan({ text: "Ausschnitt" });
		snip.onclick = () => void this.startSnip();
		btn("refresh-cw", "Neu laden", () => this.reload());
		btn("external-link", "In externer App öffnen", () => this.openExternally());
	}

	private updateModeBtn() {
		if (!this.modeBtn) return;
		this.modeBtn.setText(this.mode === "html" ? "Ansicht: Fließtext" : "Ansicht: Seiten");
		this.modeBtn.setAttr("aria-label", "Zwischen schneller HTML-Ansicht und originalgetreuer Seitenansicht wechseln");
	}

	private setZoom(z: number) {
		this.zoom = Math.min(4, Math.max(0.3, Math.round(z * 10) / 10));
		this.reload();
	}

	openExternally() {
		if (!this.file) return;
		const abs = this.absPath(this.file);
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		require("electron").shell.openPath(abs);
	}

	private currentPdfPath: string | null = null;

	/** Page currently in view (page view only). */
	visiblePage(): number | null {
		if (this.mode !== "pdf") return null;
		return visiblePage(this.body, Array.from(this.body.querySelectorAll<HTMLElement>(".office-viewer-page")), (el) => Number(el.dataset.page));
	}

	/**
	 * Select a region and send it to Claude. Needs the page view; Excel and the
	 * flow-text view switch to it temporarily and switch back afterwards.
	 */
	async startSnip() {
		const file = this.file;
		if (!file) return;
		const prevMode = this.mode;
		if (this.mode !== "pdf" || !this.currentPdfPath) {
			new Notice("Für Ausschnitte wird kurz in die Seitenansicht gewechselt …", 3000);
			this.mode = "pdf";
			this.updateModeBtn();
			await this.render();
		}
		const pdfPath = this.currentPdfPath;
		if (!pdfPath || this.file !== file) return;
		try {
			await this.plugin.snipAndAsk(
				file,
				this.body,
				() => Array.from(this.body.querySelectorAll<HTMLElement>(".office-viewer-page")),
				(el) => Number(el.dataset.page),
				async () => new Uint8Array(await fs.readFile(pdfPath))
			);
		} finally {
			if (prevMode !== "pdf" && this.file === file) {
				this.mode = prevMode;
				this.updateModeBtn();
				this.reload();
			}
		}
	}

	private absPath(file: TFile): string {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) throw new Error("Nur auf dem Desktop verfügbar.");
		return path.join(adapter.getBasePath(), file.path);
	}

	// ---------------------------------------------------------------- render

	private async render() {
		const file = this.file;
		if (!file) return;
		const token = ++this.renderToken;
		const stale = () => token !== this.renderToken || this.file !== file;

		this.disposeRender();
		this.currentPdfPath = null;
		const scrollTop = this.body.scrollTop;
		this.body.empty();
		const loading = this.body.createDiv({ cls: "office-viewer-loading", text: "Lade …" });

		try {
			if (this.mode === "sheet") {
				const data = await this.app.vault.readBinary(file);
				if (stale()) return;
				loading.remove();
				this.renderSheet(data);
			} else if (this.mode === "html") {
				const data = await this.app.vault.readBinary(file);
				if (stale()) return;
				const { renderAsync } = await import("docx-preview");
				const styleEl = this.body.createDiv();
				const docEl = this.body.createDiv({ cls: "office-viewer-docx" });
				await renderAsync(data, docEl, styleEl, {
					inWrapper: true,
					breakPages: true,
					ignoreLastRenderedPageBreak: false, // use the page breaks Word stored in the file
					renderHeaders: true,
					renderFooters: true,
					renderFootnotes: true,
					renderEndnotes: true,
					renderComments: false,
					useBase64URL: true,
				});
				if (stale()) return;
				loading.remove();
				docEl.style.setProperty("zoom", String(this.zoom));
			} else {
				loading.setText("Wird umgewandelt … (beim ersten Öffnen kann das ein paar Sekunden dauern)");
				const stat = file.stat;
				const pdfPath = await this.plugin.converter.toPdf(this.absPath(file), stat.mtime, stat.size);
				if (stale()) return;
				const buf = await fs.readFile(pdfPath);
				if (stale()) return;
				loading.remove();
				this.currentPdfPath = pdfPath;
				await this.renderPdf(new Uint8Array(buf), stale);
			}
			this.body.scrollTop = scrollTop;
		} catch (e) {
			if (stale()) return;
			console.error("Office Viewer:", e);
			this.body.empty();
			const err = this.body.createDiv({ cls: "office-viewer-error" });
			err.createEl("h3", { text: "Datei konnte nicht angezeigt werden" });
			err.createEl("pre", { text: e instanceof Error ? e.message : String(e) });
			if (this.mode === "html") {
				const b = err.createEl("button", { text: "Stattdessen Seitenansicht (PDF) versuchen" });
				b.onclick = () => {
					this.mode = "pdf";
					this.updateModeBtn();
					this.reload();
				};
			}
		}
	}

	// ---------------------------------------------------------------- PDF (pptx, doc, odt, …)

	private async renderPdf(data: Uint8Array, stale: () => boolean) {
		const pdfjs = await loadPdfJs();
		const doc = await pdfjs.getDocument({ data }).promise;
		if (stale()) {
			doc.destroy();
			return;
		}
		this.cleanup.push(() => doc.destroy());

		const container = this.body.createDiv({ cls: "office-viewer-pages" });
		const availWidth = Math.max(300, this.body.clientWidth - 48);
		const dpr = window.devicePixelRatio || 1;

		// Create page placeholders with correct size, render lazily on scroll.
		const pages: { el: HTMLElement; num: number; rendered: boolean }[] = [];
		for (let i = 1; i <= doc.numPages; i++) {
			const page = await doc.getPage(i);
			if (stale()) return;
			const base = page.getViewport({ scale: 1 });
			const scale = (availWidth / base.width) * this.zoom;
			const vp = page.getViewport({ scale });
			const el = container.createDiv({ cls: "office-viewer-page" });
			el.style.width = `${vp.width}px`;
			el.style.height = `${vp.height}px`;
			el.dataset.page = String(i);
			pages.push({ el, num: i, rendered: false });
		}
		const counter = this.body.createDiv({ cls: "office-viewer-pagecount", text: `${doc.numPages} Seite(n)` });
		counter.toggle(doc.numPages > 1);

		const renderPage = async (p: (typeof pages)[number]) => {
			if (p.rendered) return;
			p.rendered = true;
			const page = await doc.getPage(p.num);
			const base = page.getViewport({ scale: 1 });
			const scale = (availWidth / base.width) * this.zoom;
			const vp = page.getViewport({ scale });

			const canvas = p.el.createEl("canvas");
			canvas.width = Math.floor(vp.width * dpr);
			canvas.height = Math.floor(vp.height * dpr);
			canvas.style.width = `${vp.width}px`;
			canvas.style.height = `${vp.height}px`;
			const ctx = canvas.getContext("2d")!;
			await page.render({ canvasContext: ctx, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined }).promise;

			// Selectable text layer (so you can copy text from slides)
			try {
				const textDiv = p.el.createDiv({ cls: "textLayer office-viewer-textlayer" });
				textDiv.style.setProperty("--scale-factor", String(scale));
				const textContent = await page.getTextContent();
				if (pdfjs.TextLayer) {
					await new pdfjs.TextLayer({ textContentSource: textContent, container: textDiv, viewport: vp }).render();
				} else if (pdfjs.renderTextLayer) {
					await pdfjs.renderTextLayer({ textContentSource: textContent, container: textDiv, viewport: vp, textDivs: [] }).promise;
				}
			} catch (e) {
				console.debug("Office Viewer: text layer unavailable", e);
			}
		};

		const io = new IntersectionObserver(
			(entries) => {
				for (const en of entries) {
					if (!en.isIntersecting) continue;
					const p = pages[Number((en.target as HTMLElement).dataset.page) - 1];
					if (p) void renderPage(p);
				}
			},
			{ root: this.body, rootMargin: "800px 0px" }
		);
		pages.forEach((p) => io.observe(p.el));
		this.cleanup.push(() => io.disconnect());
	}

	// ---------------------------------------------------------------- Spreadsheets

	private renderSheet(data: ArrayBuffer) {
		const wb = XLSX.read(data, { type: "array", cellDates: true, dense: false });
		const tabs = this.body.createDiv({ cls: "office-viewer-sheettabs" });
		const holder = this.body.createDiv({ cls: "office-viewer-sheet" });

		const show = (name: string, tabEl: HTMLElement) => {
			tabs.querySelectorAll(".is-active").forEach((t) => t.removeClass("is-active"));
			tabEl.addClass("is-active");
			holder.empty();
			this.renderTable(holder, wb.Sheets[name]);
		};

		wb.SheetNames.forEach((name, i) => {
			const t = tabs.createDiv({ cls: "office-viewer-sheettab", text: name });
			t.onclick = () => show(name, t);
			if (i === 0) show(name, t);
		});
		tabs.toggle(wb.SheetNames.length > 1);
	}

	private renderTable(holder: HTMLElement, ws: XLSX.WorkSheet | undefined) {
		if (!ws || !ws["!ref"]) {
			holder.createDiv({ cls: "office-viewer-loading", text: "Leeres Tabellenblatt" });
			return;
		}
		const range = XLSX.utils.decode_range(ws["!ref"]);
		const lastRow = Math.min(range.e.r, range.s.r + MAX_ROWS - 1);
		const lastCol = Math.min(range.e.c, range.s.c + MAX_COLS - 1);

		// Merged cells
		const skip = new Set<string>();
		const span = new Map<string, { r: number; c: number }>();
		for (const m of ws["!merges"] ?? []) {
			span.set(`${m.s.r},${m.s.c}`, { r: m.e.r - m.s.r + 1, c: m.e.c - m.s.c + 1 });
			for (let r = m.s.r; r <= m.e.r; r++)
				for (let c = m.s.c; c <= m.e.c; c++) if (r !== m.s.r || c !== m.s.c) skip.add(`${r},${c}`);
		}

		const table = holder.createEl("table");
		const head = table.createEl("thead").createEl("tr");
		head.createEl("th", { cls: "office-viewer-corner" });
		for (let c = range.s.c; c <= lastCol; c++) {
			const th = head.createEl("th", { text: XLSX.utils.encode_col(c) });
			const w = ws["!cols"]?.[c]?.wpx;
			if (w) th.style.minWidth = `${w}px`;
		}
		const tbody = table.createEl("tbody");
		for (let r = range.s.r; r <= lastRow; r++) {
			const tr = tbody.createEl("tr");
			tr.createEl("th", { text: String(r + 1) });
			for (let c = range.s.c; c <= lastCol; c++) {
				const key = `${r},${c}`;
				if (skip.has(key)) continue;
				const cell = ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
				const td = tr.createEl("td");
				const sp = span.get(key);
				if (sp) {
					if (sp.r > 1) td.rowSpan = sp.r;
					if (sp.c > 1) td.colSpan = sp.c;
				}
				if (!cell) continue;
				let text = cell.w ?? (cell.v instanceof Date ? cell.v.toLocaleDateString() : cell.v != null ? String(cell.v) : "");
				td.setText(text);
				if (cell.t === "n" || cell.t === "d") td.addClass("is-number");
				if (cell.f) td.setAttr("title", `=${cell.f}`);
			}
		}
		if (range.e.r > lastRow || range.e.c > lastCol) {
			holder.createDiv({
				cls: "office-viewer-loading",
				text: `Nur die ersten ${MAX_ROWS} Zeilen / ${MAX_COLS} Spalten werden angezeigt.`,
			});
		}
	}
}

export { Notice };
