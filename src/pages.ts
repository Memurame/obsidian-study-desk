import { getPdfJs } from "./libs";
import { PDFDocument } from "pdf-lib";

/** Parses "42-45, 47" → [42,43,44,45,47] (sorted, unique, clamped to 1..max). Empty → []. */
export function parsePages(input: string, max = Infinity): number[] {
	const out = new Set<number>();
	for (const part of input.split(/[,;\s]+/).filter(Boolean)) {
		const m = part.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
		if (!m) throw new Error(`Ungültige Seitenangabe: „${part}“ (Beispiel: 42-45, 47)`);
		let a = Number(m[1]);
		let b = m[2] ? Number(m[2]) : a;
		if (a > b) [a, b] = [b, a];
		for (let p = Math.max(1, a); p <= Math.min(b, max); p++) out.add(p);
	}
	return [...out].sort((x, y) => x - y);
}

/** [42,43,44,47] → "42–44, 47" */
export function formatPages(pages: number[]): string {
	const sorted = [...new Set(pages)].sort((a, b) => a - b);
	const parts: string[] = [];
	for (let i = 0; i < sorted.length; i++) {
		let j = i;
		while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
		parts.push(j > i ? `${sorted[i]}–${sorted[j]}` : `${sorted[i]}`);
		i = j;
	}
	return parts.join(", ");
}

export async function pdfPageCount(data: Uint8Array): Promise<number> {
	const pdfjs = await getPdfJs();
	const doc = await pdfjs.getDocument({ data: data.slice() }).promise; // Kopie: pdf.js übernimmt den Puffer (detached)
	try {
		return doc.numPages;
	} finally {
		void doc.destroy();
	}
}

/** New PDF that contains only the given pages (1-based) of the source. */
export async function subsetPdf(data: Uint8Array, pages: number[]): Promise<Uint8Array> {
	const src = await PDFDocument.load(data, { ignoreEncryption: true });
	const out = await PDFDocument.create();
	const copied = await out.copyPages(src, pages.map((p) => p - 1));
	copied.forEach((p) => out.addPage(p));
	return out.save();
}

/** Page number (1-based) that currently takes up most of the visible area of `root`. */
export function visiblePage(root: HTMLElement, pageEls: HTMLElement[], num: (el: HTMLElement) => number): number | null {
	const area = root.getBoundingClientRect();
	let best: { n: number; h: number } | null = null;
	for (const el of pageEls) {
		const b = el.getBoundingClientRect();
		const h = Math.min(b.bottom, area.bottom) - Math.max(b.top, area.top);
		if (h > 0 && h > (best?.h ?? 0)) best = { n: num(el), h };
	}
	return best?.n ?? null;
}
