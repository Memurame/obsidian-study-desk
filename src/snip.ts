import { getPdfJs } from "./libs";

/** A rectangle on a PDF page, as fractions (0..1) of the page size. */
export interface PageRegion {
	page: number;
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/**
 * Lets the user drag a rectangle over the pages inside `root`.
 * `pageEls()` returns the page elements; `pageNum(el)` their 1-based number.
 * Resolves with the region on the page that overlaps the selection most,
 * or null if cancelled (Esc / right click / too small).
 */
export function selectRegion(
	root: HTMLElement,
	pageEls: () => HTMLElement[],
	pageNum: (el: HTMLElement) => number,
	boundsOf: (el: HTMLElement) => DOMRect = (el) => el.getBoundingClientRect()
): Promise<PageRegion | null> {
	return new Promise((resolve) => {
		const area = root.getBoundingClientRect();
		const doc = activeDocument;
		const overlay = doc.body.createDiv({ cls: "office-viewer-snip-overlay" });
		Object.assign(overlay.style, {
			left: `${area.left}px`,
			top: `${area.top}px`,
			width: `${area.width}px`,
			height: `${area.height}px`,
		});
		const hint = overlay.createDiv({
			cls: "office-viewer-snip-hint",
			text: "Bereich mit der Maus aufziehen · Esc zum Abbrechen · Mausrad scrollt",
		});
		const box = overlay.createDiv({ cls: "office-viewer-snip-box" });
		box.hide();

		let start: { x: number; y: number } | null = null;

		const finish = (result: PageRegion | null) => {
			overlay.remove();
			doc.removeEventListener("keydown", onKey, true);
			resolve(result);
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				finish(null);
			}
		};
		doc.addEventListener("keydown", onKey, true);

		// Let the wheel scroll the document underneath
		overlay.addEventListener(
			"wheel",
			(e) => {
				root.scrollBy({ top: e.deltaY, left: e.deltaX });
				e.preventDefault();
			},
			{ passive: false }
		);
		overlay.addEventListener("contextmenu", (e) => {
			e.preventDefault();
			finish(null);
		});
		overlay.addEventListener("mousedown", (e) => {
			if (e.button !== 0) return;
			start = { x: e.clientX, y: e.clientY };
			hint.hide();
			box.show();
			draw(e.clientX, e.clientY);
		});
		overlay.addEventListener("mousemove", (e) => {
			if (start) draw(e.clientX, e.clientY);
		});
		overlay.addEventListener("mouseup", (e) => {
			if (!start) return;
			const sel = rectFrom(start.x, start.y, e.clientX, e.clientY);
			start = null;
			if (sel.width < 8 || sel.height < 8) {
				box.hide();
				hint.show();
				return;
			}
			finish(regionFor(sel));
		});

		const draw = (x: number, y: number) => {
			if (!start) return;
			const r = rectFrom(start.x, start.y, x, y);
			Object.assign(box.style, {
				left: `${r.left - area.left}px`,
				top: `${r.top - area.top}px`,
				width: `${r.width}px`,
				height: `${r.height}px`,
			});
		};

		const regionFor = (sel: DOMRect): PageRegion | null => {
			let best: { el: HTMLElement; b: DOMRect; overlap: number } | null = null;
			for (const el of pageEls()) {
				const b = boundsOf(el);
				const w = Math.min(sel.right, b.right) - Math.max(sel.left, b.left);
				const h = Math.min(sel.bottom, b.bottom) - Math.max(sel.top, b.top);
				const overlap = w > 0 && h > 0 ? w * h : 0;
				if (overlap > (best?.overlap ?? 0)) best = { el, b, overlap };
			}
			if (!best) return null;
			const { b } = best;
			const clamp = (v: number) => Math.min(1, Math.max(0, v));
			return {
				page: pageNum(best.el),
				x0: clamp((sel.left - b.left) / b.width),
				y0: clamp((sel.top - b.top) / b.height),
				x1: clamp((sel.right - b.left) / b.width),
				y1: clamp((sel.bottom - b.top) / b.height),
			};
		};
	});
}

function rectFrom(x0: number, y0: number, x1: number, y1: number): DOMRect {
	return new DOMRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
}

/**
 * Renders the region of a PDF page sharply (independent of the current zoom)
 * and returns it as PNG, plus the text of the whole page for context.
 */
export async function renderRegion(pdfData: Uint8Array, r: PageRegion): Promise<{ png: ArrayBuffer; pageText: string; numPages: number }> {
	const pdfjs = await getPdfJs();
	const doc = await pdfjs.getDocument({ data: pdfData.slice() }).promise; // Kopie: pdf.js übernimmt den Puffer (detached)
	try {
		const page = await doc.getPage(r.page);
		const base = page.getViewport({ scale: 1 });
		const fracW = Math.max(0.01, r.x1 - r.x0);
		const fracH = Math.max(0.01, r.y1 - r.y0);
		// Aim for ~1600px on the long side of the crop, between 2x and 6x
		const longSide = Math.max(fracW * base.width, fracH * base.height);
		const scale = Math.min(6, Math.max(2, 1600 / longSide));
		const full = page.getViewport({ scale });
		const vp = page.getViewport({ scale, offsetX: -r.x0 * full.width, offsetY: -r.y0 * full.height });

		const canvas = createEl("canvas");
		canvas.width = Math.max(1, Math.round(fracW * full.width));
		canvas.height = Math.max(1, Math.round(fracH * full.height));
		const ctx = canvas.getContext("2d")!;
		ctx.fillStyle = "#fff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		await page.render({ canvasContext: ctx, viewport: vp }).promise;

		const blob: Blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("PNG-Export fehlgeschlagen"))), "image/png"));

		const tc = await page.getTextContent();
		const pageText = tc.items
			.map((i) => (i.str ?? "") + (i.hasEOL ? "\n" : ""))
			.join("")
			.trim();

		return { png: await blob.arrayBuffer(), pageText, numPages: doc.numPages };
	} finally {
		void doc.destroy();
	}
}
