import { App, Component, MarkdownRenderer } from "obsidian";
import { getMermaid } from "./libs";
import { promises as fs } from "fs";
import * as path from "path";

/** Collects all CSS currently loaded in Obsidian (app, theme, snippets, plugins). */
function collectCss(): string {
	const parts: string[] = [];
	for (const sheet of Array.from(activeDocument.styleSheets)) {
		try {
			// Skip Obsidian's own print rules – they hide everything except its export container
			const rules = Array.from(sheet.cssRules).filter((r) => !(r instanceof CSSMediaRule && /print/i.test(r.conditionText)));
			parts.push(rules.map((r) => r.cssText).join("\n"));
		} catch {
			/* cross-origin sheet – skip */
		}
	}
	return parts.join("\n");
}

const PRINT_CSS = `
html, body { background: #fff !important; color: #1f2328; margin: 0; overflow: visible !important; height: auto !important; position: static !important; contain: none !important; }
body > * { display: block !important; visibility: visible !important; }
body {
	--sd-accent: #D97757; --sd-accent-dark: #B5532F; --sd-accent-soft: #FBEDE6;
	--font-text-size: 10.5pt; font-size: 10.5pt; line-height: 1.45;
	font-family: "Inter", "Segoe UI", "Noto Sans", "Helvetica Neue", Arial, sans-serif, "Noto Color Emoji";
}
.markdown-preview-view { padding: 0 !important; overflow: visible !important; height: auto !important; font-size: 10.5pt !important; }
.markdown-preview-sizer { max-width: none !important; min-height: 0 !important; padding: 0 !important; }
.markdown-preview-sizer > div { margin: 0; }

/* Title banner */
h1 .sd-sub { display: block !important; font-size: 10pt; font-weight: 500; opacity: 0.92; margin-top: 6px; letter-spacing: 0.02em; }
h1 {
	background: linear-gradient(135deg, var(--sd-accent) 0%, var(--sd-accent-dark) 100%);
	color: #fff !important; padding: 16px 20px; border-radius: 12px;
	font-size: 20pt !important; line-height: 1.2; margin: 0 0 14px !important; letter-spacing: -0.01em;
}
h2 {
	color: var(--sd-accent-dark) !important; font-size: 13.5pt !important; margin: 18px 0 8px !important;
	padding: 4px 0 4px 10px; border-left: 5px solid var(--sd-accent); background: linear-gradient(90deg, var(--sd-accent-soft), transparent 70%);
	border-radius: 0 6px 6px 0;
}
h3 { color: #3d3d3d !important; font-size: 11.5pt !important; margin: 12px 0 6px !important; }
p, li { margin: 3px 0; }
ul, ol { padding-left: 20px; }
strong { color: #2b2b2b; }
mark { background: #FFE8A3; padding: 0 2px; border-radius: 3px; }

/* Tables as cards */
table { width: 100%; border-collapse: separate !important; border-spacing: 0; border: 1px solid #E8D5CC; border-radius: 10px; overflow: hidden; font-size: 9.5pt; margin: 8px 0 !important; }
th { background: var(--sd-accent-soft) !important; color: var(--sd-accent-dark) !important; text-align: left; padding: 6px 9px !important; font-weight: 700; border: none !important; }
td { padding: 5px 9px !important; border: none !important; border-top: 1px solid #F1E4DD !important; vertical-align: top; }
tr:nth-child(even) td { background: #FCF8F6; }

/* Callouts as coloured boxes */
.callout { border-radius: 10px !important; padding: 9px 13px !important; margin: 10px 0 !important; border: 1px solid color-mix(in srgb, var(--callout-color) 35%, transparent) !important; border-left: 5px solid var(--callout-color) !important; background: color-mix(in srgb, var(--callout-color) 9%, white) !important; mix-blend-mode: normal !important; }
.callout-title { font-weight: 700; margin-bottom: 2px; }
.callout-content { padding: 0 !important; }
.callout-content > :first-child { margin-top: 2px; }

/* Diagrams */
.sd-diagram { margin: 10px 0; padding: 10px; border: 1px solid #EEE2DC; border-radius: 12px; background: #FFFCFA; text-align: center; }
.sd-diagram svg { max-width: 100% !important; height: auto; max-height: 420px; }
.sd-diagram-error { text-align: left; font-size: 8.5pt; color: #8a3d22; white-space: pre-wrap; }

code { background: #F6EFEB; border-radius: 4px; padding: 0 4px; }
hr { border: none; border-top: 2px dashed #EAD9D0; margin: 14px 0; }
pre, table, .callout, .sd-diagram, img, svg, tr { break-inside: avoid; }
h1, h2, h3, h4 { break-after: avoid; }
.copy-code-button, .collapse-indicator, .edit-block-button, .heading-collapse-indicator { display: none !important; }
`;

/** Light, friendly Mermaid theme for print (Obsidian would render dark diagrams in dark mode). */
const MERMAID_CONFIG = {
	startOnLoad: false,
	theme: "base",
	securityLevel: "strict",
	fontFamily: "Inter, Segoe UI, Noto Sans, Arial, sans-serif",
	themeVariables: {
		background: "#ffffff",
		primaryColor: "#FBE3D8",
		primaryBorderColor: "#D97757",
		primaryTextColor: "#3B2A23",
		secondaryColor: "#DDEBF7",
		secondaryBorderColor: "#5B8DB8",
		tertiaryColor: "#E3F2E1",
		tertiaryBorderColor: "#6AA56A",
		lineColor: "#B5532F",
		textColor: "#2B2B2B",
		fontSize: "14px",
		cScale0: "#F4B8A1", cScale1: "#A9CBEA", cScale2: "#B9DDB2", cScale3: "#F7D98B",
		cScale4: "#D4B8E6", cScale5: "#9ED9D3", cScale6: "#F2B6C9", cScale7: "#C9C9C9",
		pie1: "#D97757", pie2: "#5B8DB8", pie3: "#6AA56A", pie4: "#E3B341", pie5: "#9B72CF", pie6: "#3FB0A6",
	},
};

/** Takes ```mermaid blocks out of the markdown (replaced by a marker paragraph). */
function takeMermaid(markdown: string): { md: string; diagrams: string[] } {
	const diagrams: string[] = [];
	const md = markdown.replace(/^(`{3,}|~{3,})[ \t]*mermaid[ \t]*\n([\s\S]*?)\n\1[ \t]*$/gim, (_m, _f, code: string) => {
		diagrams.push(code);
		return `SDDIAGRAM${diagrams.length - 1}`;
	});
	return { md, diagrams };
}

async function renderDiagrams(el: HTMLElement, diagrams: string[]) {
	if (!diagrams.length) return;
	const mermaid = await getMermaid();
	mermaid.initialize(MERMAID_CONFIG);
	try {
		for (const [i, code] of diagrams.entries()) {
			const marker = Array.from(el.querySelectorAll("p")).find((p) => p.textContent?.trim() === `SDDIAGRAM${i}`);
			if (!marker) continue;
			const box = createDiv({ cls: "sd-diagram" });
			try {
				const { svg } = await mermaid.render(`sd-mermaid-${Date.now()}-${i}`, code);
				// Parse instead of innerHTML (Obsidian review guideline); the HTML parser also copes with Mermaid's HTML labels
				const node = new DOMParser().parseFromString(svg, "text/html").body.querySelector("svg");
				if (!node) throw new Error("Kein SVG");
				box.appendChild(activeDocument.importNode(node, true));
			} catch {
				box.createDiv({ cls: "sd-diagram-error", text: `Diagramm konnte nicht gezeichnet werden:\n${code}` });
			}
			marker.replaceWith(box);
		}
	} finally {
		// Back to Obsidian's look for diagrams in the app
		mermaid.initialize({ startOnLoad: false, theme: activeDocument.body.hasClass("theme-dark") ? "dark" : "default" });
	}
}

/** Extra CSS for the handout (subtitle inside the title banner). */
const HANDOUT_CSS = ``;

/** Short summary: compact one-pager. */
const SUMMARY_CSS = `
body { --font-text-size: 9.5pt; font-size: 9.5pt !important; line-height: 1.38; }
.markdown-preview-view { font-size: 9.5pt !important; }
h1 { font-size: 16pt !important; padding: 11px 16px; border-radius: 10px; margin-bottom: 10px !important; }
h1 .sd-sub { font-size: 8.5pt; margin-top: 4px; }
h2 { font-size: 11.5pt !important; margin: 11px 0 5px !important; padding: 2px 0 2px 8px; border-left-width: 4px; }
p, li { margin: 2px 0; }
ul, ol { padding-left: 18px; margin: 2px 0; }
.callout { padding: 6px 10px !important; margin: 7px 0 !important; }
table { font-size: 8.5pt; margin: 6px 0 !important; }
th, td { padding: 3px 7px !important; }
.sd-diagram { margin: 6px 0; padding: 6px; }
.sd-diagram svg { max-height: 260px; }
`;

/**
 * Fits the short summary onto one A4 page: if it is a bit too long, scales it down
 * (CSS zoom, not below 72 %). Printable area = A4 minus the margins in pdfOptions().
 */
const FIT_ONE_PAGE_SCRIPT = `
<script>
window.addEventListener("load", () => {
	const W = Math.floor((8.27 - 1.1) * 96), H = Math.floor((11.69 - 1.1) * 96) - 12;
	const b = document.body;
	const measure = (z) => { b.style.zoom = String(z); b.style.width = (W / z) + "px"; return b.scrollHeight * z; };
	if (measure(1) <= H) { b.style.zoom = ""; b.style.width = W + "px"; return; }
	for (let z = 0.96; z >= 0.72; z -= 0.02) if (measure(z) <= H) { window.__sdZoom = z; return; }
	measure(1); // too long even when smaller → keep normal size (2 pages)
});
</script>`;

/** Slides: landscape pages, one "##" per page, big type. */
const SLIDES_CSS = `
body { --font-text-size: 15pt; font-size: 15pt !important; }
.markdown-preview-view { font-size: 15pt !important; }
.sd-slide { break-after: page; page-break-after: always; min-height: 6.6in; box-sizing: border-box; padding: 0.1in 0.15in; position: relative; }
.sd-slide p, .sd-slide li, .sd-slide td, .sd-slide th, .sd-slide .callout-content, .sd-slide .callout-title { font-size: 19pt !important; }
.sd-slide table td, .sd-slide table th { font-size: 16pt !important; padding: 8px 12px !important; }
.sd-slide .sd-diagram svg { width: 100% !important; max-width: 100% !important; max-height: 4.6in; }
.sd-slide:last-child { break-after: auto; page-break-after: auto; }
.sd-slide h2 { font-size: 30pt !important; margin: 0 0 16px !important; padding: 8px 0 8px 16px; border-left-width: 8px; }
.sd-slide li, .sd-slide p { margin: 10px 0; line-height: 1.35; }
.sd-title-slide { display: flex !important; flex-direction: column !important; justify-content: center !important; min-height: 6.6in !important; }
.sd-title-slide h1 { font-size: 42pt !important; padding: 40px 44px; border-radius: 18px; }
.sd-title-slide h1 .sd-sub { font-size: 18pt; margin-top: 14px; }
`;

export interface PdfOptions {
	kind: "handout" | "slides" | "summary";
	/** "Name · Datum" shown under the title */
	meta: string;
}

const LABEL = { handout: "Handout", slides: "Präsentation", summary: "Zusammenfassung" } as const;

/** Title banner subtitle: replaces the "*Handout*" (etc.) line by "Handout · Name · Datum". */
function addSubtitle(el: HTMLElement, opts: PdfOptions) {
	const h1 = el.querySelector("h1");
	if (!h1) return;
	const label = LABEL[opts.kind];
	const subLine = Array.from(el.querySelectorAll("p")).find((p) => /^(Handout|Präsentation|Zusammenfassung|Kurzzusammenfassung)$/i.test(p.textContent?.trim() ?? ""));
	subLine?.remove();
	h1.createSpan({ cls: "sd-sub", text: [label, opts.meta].filter(Boolean).join(" · ") });
}

/** Groups the rendered blocks into slides: title slide, then one slide per "##". */
function buildSlides(el: HTMLElement) {
	const blocks = Array.from(el.childNodes);
	el.empty();
	let slide = el.createDiv({ cls: "sd-slide sd-title-slide" });
	for (const b of blocks) {
		const isH2 = b.instanceOf(HTMLElement) && (b.tagName === "H2" || b.querySelector(":scope > h2") !== null);
		if (isH2 && slide.childNodes.length) slide = el.createDiv({ cls: "sd-slide" });
		slide.appendChild(b);
	}
	if (!slide.childNodes.length) slide.remove();
}

/** Renders Markdown with Obsidian's renderer (callouts, LaTeX, Mermaid …) to standalone HTML. */
export async function markdownToHtml(app: App, markdown: string, sourcePath: string, title: string, opts: PdfOptions): Promise<string> {
	const slides = opts.kind === "slides";
	const host = activeDocument.body.createDiv();
	host.setAttr("style", `position: fixed; left: -10000px; top: 0; width: ${slides ? 1123 : 794}px;`);
	const el = host.createDiv({ cls: "markdown-preview-view markdown-rendered" });
	const comp = new Component();
	comp.load();
	try {
		const { md, diagrams } = takeMermaid(markdown);
		await MarkdownRenderer.render(app, md, el, sourcePath, comp);
		await renderDiagrams(el, diagrams);
		addSubtitle(el, opts);
		if (slides) buildSlides(el);
		await new Promise((r) => window.setTimeout(r, 300));
		const bodyCls = Array.from(activeDocument.body.classList).filter((c) => c !== "theme-dark").concat("theme-light").join(" ");
		return [
			"<!doctype html><html><head><meta charset='utf-8'>",
			`<title>${title.replace(/[<&]/g, "")}</title>`,
			`<style>${collectCss()}</style><style>${PRINT_CSS}${slides ? SLIDES_CSS : opts.kind === "summary" ? SUMMARY_CSS : HANDOUT_CSS}</style>`,
			opts.kind === "summary" ? FIT_ONE_PAGE_SCRIPT : "",
			`</head><body class="${bodyCls}"><div class="markdown-preview-view markdown-rendered"><div class="markdown-preview-sizer">`,
			el.innerHTML,
			"</div></div></body></html>",
		].join("\n");
	} finally {
		comp.unload();
		host.remove();
	}
}

const FOOTER =
	'<div style="width:100%;font-size:7.5pt;color:#9a8a82;padding:0 0.55in;display:flex;justify-content:space-between;font-family:sans-serif">' +
	'<span class="title"></span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>';

type Webview = HTMLElement & {
	printToPDF(o: object): Promise<Uint8Array>;
	executeJavaScript(code: string): Promise<unknown>;
};

/** Loads an HTML file in a hidden Electron <webview>, waits until it is drawn and runs `fn` on it. */
async function inWebview<T>(htmlFile: string, landscape: boolean, fn: (wv: Webview) => Promise<T>): Promise<T> {
	const wv = createEl("webview" as keyof HTMLElementTagNameMap) as unknown as Webview;
	wv.setAttribute("src", "file://" + htmlFile);
	wv.setAttribute("style", `position: fixed; left: -10000px; top: 0; width: ${landscape ? 1123 : 794}px; height: ${landscape ? 794 : 1123}px;`);
	activeDocument.body.appendChild(wv);
	try {
		await new Promise<void>((resolve, reject) => {
			const t = window.setTimeout(() => reject(new Error("PDF-Ansicht lädt nicht (Timeout).")), 30000);
			wv.addEventListener("did-finish-load", () => {
				window.clearTimeout(t);
				resolve();
			});
			wv.addEventListener("did-fail-load", (e: Event & { errorDescription?: string }) => {
				window.clearTimeout(t);
				reject(new Error(`PDF-Ansicht konnte nicht geladen werden: ${e?.errorDescription ?? ""}`));
			});
		});
		// Wait for web fonts and for scripts that draw asynchronously (window.SD_WAIT, see the prompt)
		await wv
			.executeJavaScript(
				`(async () => { try { await document.fonts.ready; } catch {} const t = Date.now(); while (window.SD_WAIT && Date.now() - t < 15000) await new Promise((r) => setTimeout(r, 100)); })()`
			)
			.catch(() => undefined);
		await new Promise((r) => window.setTimeout(r, 500));
		return await fn(wv);
	} finally {
		wv.remove();
	}
}

/** Prints an HTML file to PDF with an Electron <webview> (A4, with backgrounds). */
function printWithWebview(htmlFile: string, landscape: boolean, options: object = pdfOptions(landscape)): Promise<Uint8Array> {
	return inWebview(htmlFile, landscape, (wv) => wv.printToPDF(options));
}

/** Shared printToPDF options (exported for testing). */
export function pdfOptions(landscape: boolean): object {
	return {
		pageSize: "A4",
		landscape,
		printBackground: true,
		margins: landscape
			? { marginType: "custom", top: 0.4, bottom: 0.5, left: 0.5, right: 0.5 }
			: { marginType: "custom", top: 0.5, bottom: 0.6, left: 0.55, right: 0.55 },
		displayHeaderFooter: true,
		headerTemplate: "<div></div>",
		footerTemplate: FOOTER,
	};
}

/** Takes Claude's HTML page out of its answer (drops a ```html fence); null if it isn't HTML. */
export function extractHtml(text: string): string | null {
	const t = text.trim().replace(/^(`{3,}|~{3,})[ \t]*html?[ \t]*\n([\s\S]*?)\n\1[ \t]*$/i, "$2").trim();
	const start = t.search(/<!doctype html|<html[\s>]/i);
	if (start < 0) return null;
	const end = t.toLowerCase().lastIndexOf("</html>");
	return end > start ? t.slice(start, end + 7) : t.slice(start);
}

/** Title of an HTML page (<title>, else the first <h1>), as plain text. */
export function htmlTitle(html: string): string | undefined {
	const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) ?? html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
	const text = new DOMParser().parseFromString(m?.[1] ?? "", "text/html").body.textContent;
	return text?.replace(/\s+/g, " ").trim() || undefined;
}

/** How one fixed page (.sd-page) of Claude's HTML fits onto its sheet. */
export interface PageFit {
	/** available height / content height at normal size (1 = fits exactly, 0.8 = 25 % too much) */
	need: number;
	/** scale the page was printed at */
	scale: number;
	/** false if it didn't fit even at the smallest scale */
	fits: boolean;
}

/** Smallest scale the plugin shrinks an overflowing page to. */
const MIN_SCALE = 0.6;

/** CSS the plugin adds to Claude's page: exact A4 sheets, one per .sd-page, no blank pages. */
function baseCss(landscape: boolean): string {
	return `<style id="sd-base">
@page { size: A4${landscape ? " landscape" : ""}; margin: 0 !important; }
html, body { margin: 0 !important; padding: 0 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sd-page { box-sizing: border-box !important; position: relative; break-after: page; page-break-after: always; break-inside: avoid; margin: 0 !important; }
.sd-page:last-of-type { break-after: auto; page-break-after: auto; }
</style>`;
}

function withBaseCss(html: string, landscape: boolean): string {
	const i = html.search(/<\/head>/i);
	return i >= 0 ? html.slice(0, i) + baseCss(landscape) + html.slice(i) : baseCss(landscape) + html;
}

/**
 * Script run in the page: measures every .sd-page (and boxes in it that clip their content)
 * and – if `apply` – shrinks overflowing pages with CSS zoom until they fit their A4 sheet.
 */
function fitScript(landscape: boolean, apply: boolean): string {
	return `(() => {
	const W = ${landscape ? 1122.52 : 793.7}, H = ${landscape ? 793.7 : 1122.52}, MIN = ${MIN_SCALE};
	const pages = Array.from(document.querySelectorAll(".sd-page"));
	const set = (p, s) => {
		const st = p.style;
		st.setProperty("zoom", String(s), "important");
		st.setProperty("width", W / s + "px", "important");
		st.setProperty("height", H / s + "px", "important");
		st.setProperty("min-height", "0", "important");
		st.setProperty("max-height", "none", "important");
	};
	const ratio = (p) => {
		let r = p.clientHeight / Math.max(p.scrollHeight, 1);
		for (const el of p.querySelectorAll("*")) {
			if (el.clientHeight < 40) continue;
			const o = getComputedStyle(el).overflowY;
			if (o === "hidden" || o === "clip") r = Math.min(r, el.clientHeight / Math.max(el.scrollHeight, 1));
		}
		return Math.min(1, r);
	};
	return pages.map((p) => {
		set(p, 1);
		const need = ratio(p);
		let s = 1;
		if (need < 0.995) {
			for (s = 0.98; s > MIN; s -= 0.01) { set(p, s); if (ratio(p) >= 0.995) break; }
			if (s < MIN) { s = MIN; set(p, s); }
		}
		const fits = ratio(p) >= 0.995;
		if (!${apply}) set(p, 1);
		p.style.setProperty("overflow", "hidden", "important");
		return { need: Math.round(need * 100) / 100, scale: Math.round(s * 100) / 100, fits };
	});
})()`;
}

async function writeHtml(html: string, workDir: string): Promise<string> {
	const htmlFile = path.join(workDir, "abgabe.html");
	await fs.writeFile(htmlFile, html, "utf8");
	// Keep a copy of the last one for troubleshooting
	fs.writeFile(path.join(path.dirname(workDir), "..", "letztes-pdf.html"), html, "utf8").catch(() => undefined);
	return htmlFile;
}

/** Measures how well each .sd-page of Claude's HTML fits (without printing). Empty if it has none. */
export async function measureHtml(html: string, workDir: string, landscape: boolean): Promise<PageFit[]> {
	const file = await writeHtml(withBaseCss(html, landscape), workDir);
	return inWebview(file, landscape, async (wv) => (await wv.executeJavaScript(fitScript(landscape, false))) as PageFit[]);
}

/**
 * Claude's own HTML page → PDF, printed as designed: page size and margins come from the
 * page's CSS, no header/footer from the plugin. Pages (.sd-page) that are too full are shrunk to fit.
 */
export async function htmlToPdf(
	html: string,
	workDir: string,
	landscape: boolean,
	libreOffice: (htmlFile: string, outDir: string) => Promise<string>
): Promise<{ pdf: Uint8Array; pages: PageFit[] }> {
	const file = await writeHtml(withBaseCss(html, landscape), workDir);
	try {
		return await inWebview(file, landscape, async (wv) => {
			const pages = ((await wv.executeJavaScript(fitScript(landscape, true))) as PageFit[]) ?? [];
			await new Promise((r) => window.setTimeout(r, 200));
			const pdf = await wv.printToPDF({
				pageSize: "A4",
				landscape,
				printBackground: true,
				preferCSSPageSize: true,
				margins: { marginType: "none" },
				displayHeaderFooter: false,
			});
			return { pdf, pages };
		});
	} catch (e) {
		console.warn("Study Desk: webview-PDF fehlgeschlagen, versuche LibreOffice", e);
		return { pdf: new Uint8Array(await fs.readFile(await libreOffice(file, workDir))), pages: [] };
	}
}

/**
 * Markdown → PDF. Uses Electron's print engine; falls back to LibreOffice (HTML → PDF)
 * if <webview> isn't available.
 */
export async function markdownToPdf(
	app: App,
	markdown: string,
	sourcePath: string,
	title: string,
	workDir: string,
	libreOffice: (htmlFile: string, outDir: string) => Promise<string>,
	opts: PdfOptions
): Promise<Uint8Array> {
	const html = await markdownToHtml(app, markdown, sourcePath, title, opts);
	const htmlFile = path.join(workDir, "abgabe.html");
	await fs.writeFile(htmlFile, html, "utf8");
	// Keep a copy of the last one for troubleshooting
	fs.writeFile(path.join(path.dirname(workDir), "..", "letztes-pdf.html"), html, "utf8").catch(() => undefined);
	try {
		return await printWithWebview(htmlFile, opts.kind === "slides");
	} catch (e) {
		console.warn("Study Desk: webview-PDF fehlgeschlagen, versuche LibreOffice", e);
		return new Uint8Array(await fs.readFile(await libreOffice(htmlFile, workDir)));
	}
}
