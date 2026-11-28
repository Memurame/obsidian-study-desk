import { App, Modal, TFile } from "obsidian";
import type { OfficeViewerSettings } from "./main";
import { EFFORTS, MODELS } from "./claude";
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
