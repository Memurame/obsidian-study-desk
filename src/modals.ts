import { App, Modal, TFile } from "obsidian";
import type { OfficeViewerSettings } from "./main";
import { EFFORTS, MODELS, PdfKind } from "./claude";
import type { Target, TargetKind } from "./notes";
import { parsePages } from "./pages";

/** Keeps a previously saved custom model name selectable in the dropdown. */
export function withCurrent(opts: Record<string, string>, current: string): Record<string, string> {
	return current && !(current in opts) ? { ...opts, [current]: current } : opts;
}

export interface CommonOptions {
	model: string;
	effort: string;
	target: Target;
}

export interface SolveOptions extends CommonOptions {
	extra: string;
	/** "" = whole document */
	pages: string;
}

export interface SnipOptions extends CommonOptions {
	instruction: string;
	withContext: boolean;
}

export interface ModalContext {
	settings: OfficeViewerSettings;
	defaultTarget: TargetKind;
	/** Number of pages, if known */
	pageCount?: number;
	/** Page currently visible in the viewer, if known */
	currentPage?: number;
}

function today(): string {
	return window.moment().format("YYYY-MM-DD");
}

// ---------------------------------------------------------------- compact form helpers

/** Small labelled field inside a 2-column grid. */
function field(grid: HTMLElement, label: string, wide = false): HTMLElement {
	const f = grid.createDiv({ cls: "office-viewer-field" + (wide ? " is-wide" : "") });
	f.createEl("label", { text: label });
	return f;
}

function select(parent: HTMLElement, options: Record<string, string>, value: string, onChange: (v: string) => void): HTMLSelectElement {
	const s = parent.createEl("select", { cls: "dropdown" });
	for (const [k, v] of Object.entries(options)) s.createEl("option", { value: k, text: v });
	s.value = value;
	s.addEventListener("change", () => onChange(s.value));
	return s;
}

const MODEL_SHORT: Record<string, string> = {
	"": "Standard",
	fable: "Fable",
	opus: "Opus",
	sonnet: "Sonnet",
	haiku: "Haiku",
};
const EFFORT_SHORT: Record<string, string> = {
	"": "Standard",
	low: "Niedrig",
	medium: "Mittel",
	high: "Hoch",
	xhigh: "Sehr hoch",
	max: "Maximum",
};

/** Target, date, model, effort – 2 rows à 2 columns. */
function addCommonFields(grid: HTMLElement, o: CommonOptions, onTargetChange?: () => void) {
	select(
		field(grid, "Speichern in"),
		{ day: "Tagesnotiz", doc: "Eine Notiz fürs Dokument" },
		o.target.kind,
		(v) => {
			o.target.kind = v as TargetKind;
			dateField.toggleClass("is-disabled", o.target.kind !== "day");
			dateInput.disabled = o.target.kind !== "day";
			onTargetChange?.();
		}
	);
	const dateField = field(grid, "Datum");
	const dateInput = dateField.createEl("input", { type: "date", value: o.target.date });
	dateInput.addEventListener("change", () => (o.target.date = dateInput.value || o.target.date));
	dateField.toggleClass("is-disabled", o.target.kind !== "day");
	dateInput.disabled = o.target.kind !== "day";

	const models = withCurrent(MODEL_SHORT, o.model);
	const m = select(field(grid, "Modell"), models, o.model, (v) => (o.model = v));
	m.title = MODELS[o.model] ?? "";
	m.addEventListener("change", () => (m.title = MODELS[m.value] ?? ""));
	const e = select(field(grid, "Komplexität"), EFFORT_SHORT, o.effort, (v) => (o.effort = v));
	e.title = EFFORTS[o.effort] ?? "";
	e.addEventListener("change", () => (e.title = EFFORTS[e.value] ?? ""));
}

/** Sticky footer with the orange send button – always visible without scrolling. */
function addFooter(contentEl: HTMLElement, label: string, hint: string, onClick: () => void): HTMLElement {
	const footer = contentEl.createDiv({ cls: "office-viewer-modal-footer" });
	const err = footer.createDiv({ cls: "office-viewer-modal-error" });
	footer.createSpan({ cls: "office-viewer-modal-hint", text: hint });
	const b = footer.createEl("button", { cls: "mod-cta office-viewer-claude", text: label });
	b.onclick = onClick;
	return err;
}

// ---------------------------------------------------------------- Solve (whole doc / page range)

export class SolveModal extends Modal {
	constructor(app: App, private file: TFile, private ctx: ModalContext, private onSubmit: (o: SolveOptions) => void) {
		super(app);
	}

	onOpen() {
		const { contentEl, ctx } = this;
		this.modalEl.addClass("office-viewer-modal");
		this.setTitle("Aufgaben mit Claude lösen");
		contentEl.createDiv({
			cls: "office-viewer-modal-sub",
			text: `${this.file.name}${ctx.pageCount ? ` · ${ctx.pageCount} Seiten` : ""}`,
		});

		const o: SolveOptions = {
			extra: "",
			pages: "",
			model: ctx.settings.claudeModel,
			effort: ctx.settings.claudeEffort,
			target: { kind: ctx.defaultTarget, date: today() },
		};

		const grid = contentEl.createDiv({ cls: "office-viewer-form" });
		const pagesField = field(grid, "Seiten (leer = ganzes Dokument)", true);
		const pagesInput = pagesField.createEl("input", {
			type: "text",
			attr: { placeholder: ctx.pageCount ? `z.B. 42-45, 47 (1–${ctx.pageCount})` : "z.B. 42-45, 47" },
		});
		pagesInput.addEventListener("input", () => (o.pages = pagesInput.value));

		// For a Lehrmittel (day note), whole-book solving makes no sense → prefill current page
		const prefill = () => {
			if (o.target.kind === "day" && !pagesInput.value && ctx.currentPage) {
				pagesInput.value = String(ctx.currentPage);
				o.pages = pagesInput.value;
			}
		};
		addCommonFields(grid, o, prefill);
		prefill();

		const extraField = field(grid, "Zusatz (optional)", true);
		const extraInput = extraField.createEl("input", { type: "text", attr: { placeholder: "z.B. „nur Aufgabe 3“ oder „ausführlicher erklären“" } });
		extraInput.addEventListener("input", () => (o.extra = extraInput.value));

		const submit = () => {
			try {
				const pages = parsePages(o.pages, ctx.pageCount);
				if (o.pages.trim() && !pages.length) throw new Error("Keine gültigen Seiten.");
			} catch (e) {
				errorEl.setText(e instanceof Error ? e.message : String(e));
				return;
			}
			this.close();
			this.onSubmit(o);
		};
		for (const i of [pagesInput, extraInput]) i.addEventListener("keydown", (e) => e.key === "Enter" && submit());
		const errorEl = addFooter(contentEl, "Lösen", "Enter zum Senden", submit);
		window.setTimeout(() => (o.target.kind === "day" ? pagesInput : extraInput).focus(), 10);
	}

	onClose() {
		this.contentEl.empty();
	}
}

// ---------------------------------------------------------------- Snippet

export class SnipModal extends Modal {
	private url = "";
	constructor(app: App, private png: ArrayBuffer, private page: number, private ctx: ModalContext, private onSubmit: (o: SnipOptions) => void) {
		super(app);
	}

	onOpen() {
		const { contentEl, ctx } = this;
		this.modalEl.addClass("office-viewer-modal");
		this.setTitle(`Ausschnitt von Seite ${this.page} an Claude`);
		this.url = URL.createObjectURL(new Blob([this.png], { type: "image/png" }));
		const img = contentEl.createEl("img", { cls: "office-viewer-snip-preview", attr: { src: this.url, title: "Klicken zum Vergrößern" } });
		img.onclick = () => img.toggleClass("is-large", !img.hasClass("is-large"));

		const o: SnipOptions = {
			instruction: "",
			withContext: ctx.settings.snipWithContext,
			model: ctx.settings.claudeModel,
			effort: ctx.settings.claudeEffort,
			target: { kind: ctx.defaultTarget, date: today() },
		};
		const submit = () => {
			this.close();
			this.onSubmit(o);
		};

		const ta = contentEl.createEl("textarea", {
			cls: "office-viewer-snip-question",
			attr: { placeholder: "Was soll Claude damit machen? (leer = „Löse die Aufgabe in diesem Ausschnitt.“)", rows: "2" },
		});
		ta.addEventListener("input", () => (o.instruction = ta.value));
		ta.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				submit();
			}
		});
		window.setTimeout(() => ta.focus(), 10);

		const grid = contentEl.createDiv({ cls: "office-viewer-form" });
		addCommonFields(grid, o);

		const ctxRow = grid.createEl("label", { cls: "office-viewer-check is-wide" });
		const cb = ctxRow.createEl("input", { type: "checkbox" });
		cb.checked = o.withContext;
		cb.addEventListener("change", () => (o.withContext = cb.checked));
		ctxRow.appendText(" Seitentext als Kontext mitschicken");

		addFooter(contentEl, "An Claude schicken", "Strg + Enter zum Senden", submit);
	}

	onClose() {
		URL.revokeObjectURL(this.url);
		this.contentEl.empty();
	}
}

// ---------------------------------------------------------------- Write into a note

export type InsertMode = "cursor" | "replace" | "below" | "end";

export interface NoteOptions {
	instruction: string;
	withContext: boolean;
	insert: InsertMode;
	model: string;
	effort: string;
	/** Pasted / dropped / chosen images */
	images: NoteImage[];
	/** Also embed the images in the note */
	embedImages: boolean;
	/** Let Claude also write a handout / slides, saved as PDF next to the note */
	pdfKind: PdfKind;
}

export interface NoteImage {
	data: ArrayBuffer;
	/** File extension without dot, e.g. "png" */
	ext: string;
}

const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

export class NoteModal extends Modal {
	private sdUrls: string[] = [];
	constructor(
		app: App,
		private sdNoteName: string,
		private sdSelection: string,
		private sdSettings: OfficeViewerSettings,
		private sdDefaultInsert: InsertMode | undefined,
		private sdOnSubmit: (o: NoteOptions) => void
	) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		const settings = this.sdSettings;
		this.modalEl.addClass("office-viewer-modal");
		this.setTitle("Mit Claude in Notiz schreiben");
		const sel = this.sdSelection.trim();
		contentEl.createDiv({
			cls: "office-viewer-modal-sub",
			text: sel ? `${this.sdNoteName} · Markierung: „${sel.length > 80 ? sel.slice(0, 80) + " …" : sel}“` : this.sdNoteName,
		});

		const o: NoteOptions = {
			instruction: "",
			withContext: settings.noteWithContext,
			insert: this.sdDefaultInsert ?? (sel ? "below" : "cursor"),
			model: settings.claudeModel,
			effort: settings.claudeEffort,
			images: [],
			embedImages: false,
			pdfKind: settings.notePdfKind,
		};

		const ta = contentEl.createEl("textarea", {
			cls: "office-viewer-snip-question",
			attr: {
				placeholder: sel
					? "Was soll Claude mit der Markierung machen? z.B. „ausführlicher erklären“, „als Tabelle“, „Karteikarten daraus“ – Screenshot mit Strg+V einfügen"
					: "Was soll Claude schreiben? z.B. „Zusammenfassung zur Photosynthese mit Formel“ – Screenshot mit Strg+V einfügen",
				rows: "3",
			},
		});

		// ---- Images: paste (Ctrl+V), drag & drop, or file picker
		const imgRow = contentEl.createDiv({ cls: "office-viewer-note-images" });
		const thumbs = imgRow.createDiv({ cls: "office-viewer-note-thumbs" });
		const picker = imgRow.createEl("input", { type: "file", attr: { accept: "image/*", multiple: "" } });
		picker.hide();
		const pickBtn = imgRow.createEl("button", { text: "🖼 Bild…", attr: { title: "Bild hinzufügen (oder Strg+V / hineinziehen)" } });
		pickBtn.onclick = () => picker.click();
		let embedRow: HTMLElement;

		const render = () => {
			this.sdUrls.forEach((u) => URL.revokeObjectURL(u));
			this.sdUrls = [];
			thumbs.empty();
			o.images.forEach((img, i) => {
				const url = URL.createObjectURL(new Blob([img.data]));
				this.sdUrls.push(url);
				const t = thumbs.createDiv({ cls: "office-viewer-note-thumb" });
				t.createEl("img", { attr: { src: url } });
				const x = t.createEl("button", { text: "×", attr: { title: "Entfernen" } });
				x.onclick = () => {
					o.images.splice(i, 1);
					render();
				};
			});
			embedRow.toggle(o.images.length > 0);
		};
		const addFiles = async (files: File[]) => {
			for (const f of files) {
				const ext = IMAGE_EXT[f.type] ?? (f.type.startsWith("image/") ? f.type.slice(6) : "");
				if (ext) o.images.push({ data: await f.arrayBuffer(), ext });
			}
			render();
		};
		ta.addEventListener("paste", (ev) => {
			const files = Array.from(ev.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
			if (!files.length) return;
			ev.preventDefault();
			void addFiles(files);
		});
		this.modalEl.addEventListener("dragover", (ev) => {
			ev.preventDefault();
			this.modalEl.addClass("is-dragover");
		});
		this.modalEl.addEventListener("dragleave", () => this.modalEl.removeClass("is-dragover"));
		this.modalEl.addEventListener("drop", (ev) => {
			ev.preventDefault();
			this.modalEl.removeClass("is-dragover");
			void addFiles(Array.from(ev.dataTransfer?.files ?? []).filter((f) => f.type.startsWith("image/")));
		});
		picker.addEventListener("change", () => {
			void addFiles(Array.from(picker.files ?? []));
			picker.value = "";
		});

		const grid = contentEl.createDiv({ cls: "office-viewer-form" });
		const insertOpts: Record<string, string> = sel
			? { below: "Unter der Markierung", replace: "Markierung ersetzen", end: "Am Ende der Notiz" }
			: { cursor: "An der Cursorposition", end: "Am Ende der Notiz" };
		select(field(grid, "Einfügen", true), insertOpts, o.insert, (v) => (o.insert = v as InsertMode));
		const models = withCurrent(MODEL_SHORT, o.model);
		const m = select(field(grid, "Modell"), models, o.model, (v) => (o.model = v));
		m.title = MODELS[o.model] ?? "";
		m.addEventListener("change", () => (m.title = MODELS[m.value] ?? ""));
		const e = select(field(grid, "Komplexität"), EFFORT_SHORT, o.effort, (v) => (o.effort = v));
		e.title = EFFORTS[o.effort] ?? "";
		e.addEventListener("change", () => (e.title = EFFORTS[e.value] ?? ""));

		const ctxRow = grid.createEl("label", { cls: "office-viewer-check is-wide" });
		const cb = ctxRow.createEl("input", { type: "checkbox" });
		cb.checked = o.withContext;
		cb.addEventListener("change", () => (o.withContext = cb.checked));
		ctxRow.appendText(" Ganze Notiz als Kontext mitschicken");

		embedRow = grid.createEl("label", { cls: "office-viewer-check is-wide" });
		const eb = embedRow.createEl("input", { type: "checkbox" });
		eb.checked = o.embedImages;
		eb.addEventListener("change", () => (o.embedImages = eb.checked));
		embedRow.appendText(" Bilder auch in die Notiz einbetten");

		select(
			field(grid, "Zusätzlich PDF zum Abgeben / Präsentieren", true),
			{ "": "Kein PDF", summary: "📝 Kurzzusammenfassung (1 A4-Seite)", handout: "📄 Handout (A4, 2–3 Seiten)", slides: "🖥️ Präsentation (Folien quer)" },
			o.pdfKind,
			(v) => (o.pdfKind = v as PdfKind)
		);
		render();

		const submit = () => {
			o.instruction = ta.value;
			if (!o.instruction.trim() && !o.images.length) {
				errorEl.setText("Bitte einen Auftrag eingeben.");
				return;
			}
			this.close();
			this.sdOnSubmit(o);
		};
		ta.addEventListener("keydown", (ev) => {
			if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
				ev.preventDefault();
				submit();
			}
		});
		const errorEl = addFooter(contentEl, "An Claude schicken", "Strg + Enter zum Senden", submit);

		// Opened from the note header / editor menu, Obsidian re-focuses the editor right
		// after the click – keystrokes would then go into the note behind the modal.
		// For a short while, pull the focus back into the modal whenever it leaves.
		const guard = (ev: FocusEvent) => {
			if (!this.modalEl.contains(ev.target as Node)) window.setTimeout(() => ta.focus(), 0);
		};
		const doc = activeDocument;
		doc.addEventListener("focusin", guard, true);
		this.sdReleaseGuard = () => doc.removeEventListener("focusin", guard, true);
		window.setTimeout(() => this.sdReleaseGuard(), 800);
		ta.focus();
		window.setTimeout(() => ta.focus(), 10);
		window.setTimeout(() => ta.focus(), 150);
	}

	private sdReleaseGuard = () => {};

	onClose() {
		this.sdReleaseGuard();
		this.sdUrls.forEach((u) => URL.revokeObjectURL(u));
		this.sdUrls = [];
		this.contentEl.empty();
	}
}
