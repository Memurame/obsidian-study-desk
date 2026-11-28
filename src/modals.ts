import { App, Modal, Setting, TFile } from "obsidian";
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

/** Target (day note vs. one note), date, model and effort controls shared by both modals. */
function addCommonControls(el: HTMLElement, o: CommonOptions, ctx: ModalContext, onTargetChange?: () => void) {
	let dateSetting: Setting;
	new Setting(el)
		.setName("Speichern in")
		.addDropdown((d) =>
			d
				.addOption("day", "Tagesnotiz (z.B. für Lehrmittel)")
				.addOption("doc", "Eine Notiz fürs ganze Dokument")
				.setValue(o.target.kind)
				.onChange((v) => {
					o.target.kind = v as TargetKind;
					dateSetting.settingEl.toggle(o.target.kind === "day");
					onTargetChange?.();
				})
		);
	dateSetting = new Setting(el)
		.setName("Datum")
		.setDesc("Unterrichts- bzw. Übungstag")
		.addText((t) => {
			t.inputEl.type = "date";
			t.setValue(o.target.date).onChange((v) => (o.target.date = v || o.target.date));
		});
	dateSetting.settingEl.toggle(o.target.kind === "day");

	new Setting(el).setName("Modell").addDropdown((d) =>
		d
			.addOptions(withCurrent(MODELS, o.model))
			.setValue(o.model)
			.onChange((v) => (o.model = v))
	);
	new Setting(el).setName("Komplexität").addDropdown((d) =>
		d
			.addOptions(EFFORTS)
			.setValue(o.effort)
			.onChange((v) => (o.effort = v))
	);
}

function today(): string {
	return window.moment().format("YYYY-MM-DD");
}

export class SolveModal extends Modal {
	constructor(app: App, private file: TFile, private ctx: ModalContext, private onSubmit: (o: SolveOptions) => void) {
		super(app);
	}

	onOpen() {
		const { contentEl, ctx } = this;
		this.setTitle("Aufgaben mit Claude lösen");
		contentEl.createEl("p", {
			text: `Claude liest „${this.file.name}"${ctx.pageCount ? ` (${ctx.pageCount} Seiten)` : ""} und löst die Aufgaben.`,
		});

		const o: SolveOptions = {
			extra: "",
			pages: "",
			model: ctx.settings.claudeModel,
			effort: ctx.settings.claudeEffort,
			target: { kind: ctx.defaultTarget, date: today() },
		};
		// For a Lehrmittel (day note), whole-book solving makes no sense → prefill current page
		const prefill = () => {
			if (o.target.kind === "day" && !pagesInput.value && ctx.currentPage) {
				pagesInput.value = String(ctx.currentPage);
				o.pages = pagesInput.value;
			}
		};

		let pagesInput!: HTMLInputElement;
		let errorEl!: HTMLElement;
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

		addCommonControls(contentEl, o, ctx, prefill);

		new Setting(contentEl)
			.setName("Seiten")
			.setDesc("PDF-Seitenzahlen wie im Viewer, z.B. „42-45, 47“. Leer = ganzes Dokument.")
			.addText((t) => {
				pagesInput = t.inputEl;
				t.setPlaceholder(ctx.pageCount ? `1-${ctx.pageCount}` : "alle").onChange((v) => (o.pages = v));
				t.inputEl.addEventListener("keydown", (e) => e.key === "Enter" && submit());
			});
		prefill();

		new Setting(contentEl)
			.setName("Zusatz (optional)")
			.setDesc("Z.B. „nur Aufgabe 3“ oder „ausführlicher erklären“.")
			.addText((t) => {
				t.onChange((v) => (o.extra = v));
				t.inputEl.addEventListener("keydown", (e) => e.key === "Enter" && submit());
				window.setTimeout(() => t.inputEl.focus(), 10);
			});

		errorEl = contentEl.createDiv({ cls: "office-viewer-modal-error" });
		new Setting(contentEl).addButton((b) => {
			b.setButtonText("Lösen").onClick(submit);
			b.buttonEl.addClass("office-viewer-claude");
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

export class SnipModal extends Modal {
	private url = "";
	constructor(app: App, private png: ArrayBuffer, private page: number, private ctx: ModalContext, private onSubmit: (o: SnipOptions) => void) {
		super(app);
	}

	onOpen() {
		const { contentEl, ctx } = this;
		this.setTitle(`Ausschnitt von Seite ${this.page} an Claude schicken`);
		this.url = URL.createObjectURL(new Blob([this.png], { type: "image/png" }));
		contentEl.createEl("img", { cls: "office-viewer-snip-preview", attr: { src: this.url } });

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

		addCommonControls(contentEl, o, ctx);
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
