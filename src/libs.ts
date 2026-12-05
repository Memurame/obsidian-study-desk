import { loadMermaid, loadPdfJs } from "obsidian";

// Obsidian liefert pdf.js und Mermaid mit, typisiert sie aber nur als `any`.
// Hier stehen die wenigen Teile, die das Plugin wirklich nutzt.

export interface PdfTextItem {
	str?: string;
	hasEOL?: boolean;
}
export interface PdfTextContent {
	items: PdfTextItem[];
}
export interface PdfViewport {
	width: number;
	height: number;
}
export interface PdfPage {
	getViewport(o: { scale: number; offsetX?: number; offsetY?: number }): PdfViewport;
	getTextContent(): Promise<PdfTextContent>;
	render(o: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport; transform?: number[] }): { promise: Promise<void> };
}
export interface PdfDocument {
	numPages: number;
	getPage(n: number): Promise<PdfPage>;
	destroy(): Promise<void>;
}
interface TextLayerOptions {
	textContentSource: PdfTextContent;
	container: HTMLElement;
	viewport: PdfViewport;
}
export interface PdfJs {
	getDocument(src: { data: Uint8Array }): { promise: Promise<PdfDocument> };
	/** pdf.js ≥ 4 */
	TextLayer?: new (o: TextLayerOptions) => { render(): Promise<void> };
	/** pdf.js < 4 */
	renderTextLayer?: (o: TextLayerOptions & { textDivs: HTMLElement[] }) => { promise: Promise<void> };
}

export async function getPdfJs(): Promise<PdfJs> {
	return (await loadPdfJs()) as PdfJs;
}

export interface Mermaid {
	initialize(config: object): void;
	render(id: string, code: string): Promise<{ svg: string }>;
}

export async function getMermaid(): Promise<Mermaid> {
	return (await loadMermaid()) as Mermaid;
}
