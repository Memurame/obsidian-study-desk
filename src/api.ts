import Anthropic from "@anthropic-ai/sdk";
import { promises as fs } from "fs";
import * as path from "path";

/** Model per dropdown entry; "" = plugin default. Unknown (custom) names are sent as they are. */
const API_MODELS: Record<string, string> = {
	"": "claude-opus-5-6",
	fable: "claude-fable-5-2",
	opus: "claude-opus-5-6",
	sonnet: "claude-sonnet-5-6",
	haiku: "claude-haiku-5-5",
};

const IMAGE_TYPES: Record<string, "image/png" | "image/jpeg" | "image/gif" | "image/webp"> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
};

const MAX_TOKENS = 64000;
const TIMEOUT = 30 * 60 * 1000;
/** The API accepts 32 MB per request (base64 included); leave some room for the JSON around it. */
const MAX_REQUEST = 31 * 1000 * 1000;

/**
 * Asks Claude directly through the Anthropic API. Claude gets no tools: it only
 * sees the prompt and the attached files, nothing else from the vault or computer.
 */
export class ApiRunner {
	private running = new Set<AbortController>();

	constructor(
		private getKey: () => string | null,
		/** Called when the answer hit the output limit */
		private onTruncated: () => void,
		private baseURL = "https://api.anthropic.com"
	) {}

	private client(): Anthropic {
		const apiKey = this.getKey()?.trim();
		if (!apiKey) throw new Error("Kein API-Key ausgewählt. Einstellungen → Study Desk → „API-Key“.");
		return new Anthropic({
			apiKey,
			authToken: null,
			baseURL: this.baseURL,
			// Obsidian counts as a browser; the key stays on the user's own computer
			dangerouslyAllowBrowser: true,
		});
	}

	/** `files`: absolute paths of PDFs / images sent along with the prompt. */
	async run(prompt: string, files: string[], model: string, effort: string, onProgress?: (s: string) => void): Promise<string> {
		const client = this.client();
		const content: Anthropic.Beta.BetaContentBlockParam[] = [];
		let size = Buffer.byteLength(prompt);
		for (const f of files) {
			const block = await fileBlock(f);
			size += block.size;
			content.push(block.param);
		}
		if (size > MAX_REQUEST) {
			throw new Error("Das Dokument ist zu gross für eine Anfrage (Dateien zusammen höchstens ca. 23 MB). Wähle einzelne Seiten aus.");
		}
		content.push({ type: "text", text: prompt });

		const abort = new AbortController();
		this.running.add(abort);
		const started = Date.now();
		const tick = window.setInterval(() => onProgress?.(`${Math.round((Date.now() - started) / 1000)} s`), 1000);
		let timedOut = false;
		const timeout = window.setTimeout(() => {
			timedOut = true;
			abort.abort();
		}, TIMEOUT);
		try {
			const message = await client.beta.messages
				.stream(
					{
						model: API_MODELS[model.trim()] ?? model.trim(),
						max_tokens: MAX_TOKENS,
						...(effort.trim() ? { output_config: { effort: effort.trim() as Anthropic.Beta.BetaOutputConfig["effort"] } } : {}),
						// If a model declines, the API itself retries with the recommended substitute
						betas: ["server-side-fallback-2026-07-01"],
						fallbacks: "default",
						messages: [{ role: "user", content }],
					},
					{ signal: abort.signal }
				)
				.finalMessage();
			if (message.stop_reason === "refusal") throw new Error("Claude hat diese Anfrage abgelehnt. Formuliere den Auftrag anders oder wähle ein anderes Modell.");
			const text = message.content
				.map((b) => (b.type === "text" ? b.text : ""))
				.join("")
				.trim();
			if (!text) throw new Error("Claude hat keine Antwort geliefert.");
			if (message.stop_reason === "max_tokens") this.onTruncated();
			return text;
		} catch (e) {
			if (timedOut) throw new Error("Zeitüberschreitung: Claude hat nach 30 Minuten nicht fertig geantwortet.");
			throw germanError(e);
		} finally {
			window.clearInterval(tick);
			window.clearTimeout(timeout);
			this.running.delete(abort);
		}
	}

	/** Checks the key without using any tokens. */
	async test(): Promise<void> {
		const client = this.client();
		try {
			await client.models.retrieve(API_MODELS[""]);
		} catch (e) {
			throw germanError(e);
		}
	}

	cancelAll() {
		for (const a of this.running) a.abort();
		this.running.clear();
	}
}

async function fileBlock(file: string): Promise<{ param: Anthropic.Beta.BetaContentBlockParam; size: number }> {
	const ext = path.extname(file).slice(1).toLowerCase();
	const image = IMAGE_TYPES[ext];
	if (!image && ext !== "pdf") throw new Error(`Das Format .${ext} kann nicht an die API geschickt werden. Erlaubt sind PNG, JPG, GIF, WebP und PDF.`);
	const data = (await fs.readFile(file)).toString("base64");
	return {
		size: data.length,
		param: image
			? { type: "image", source: { type: "base64", media_type: image, data } }
			: { type: "document", source: { type: "base64", media_type: "application/pdf", data } },
	};
}

function germanError(e: unknown): Error {
	if (e instanceof Anthropic.APIUserAbortError) return new Error("Anfrage abgebrochen.");
	if (e instanceof Anthropic.APIConnectionError) return new Error("Keine Verbindung zur Anthropic-API. Internetverbindung prüfen.");
	if (!(e instanceof Anthropic.APIError)) return e instanceof Error ? e : new Error(String(e));
	const detail = ` (${e.message})`;
	if (e.status === 413) return new Error("Das Dokument ist zu gross für eine Anfrage. Wähle einzelne Seiten aus.");
	switch (e.type) {
		case "authentication_error":
			return new Error("Der API-Key ist ungültig oder wurde gelöscht.");
		case "billing_error":
			return new Error("Problem mit dem API-Guthaben. Prüfe „Billing“ in der Anthropic Console." + detail);
		case "permission_error":
			return new Error("Der API-Key darf das nicht." + detail);
		case "not_found_error":
			return new Error("Dieses Modell gibt es nicht oder dein Konto hat keinen Zugriff darauf." + detail);
		case "rate_limit_error":
			return new Error("API-Limit oder Ausgabenlimit erreicht. Später nochmals versuchen." + detail);
		case "overloaded_error":
			return new Error("Anthropic ist gerade überlastet. In ein paar Minuten nochmals versuchen.");
		default:
			return new Error("Fehler der Anthropic-API." + detail);
	}
}
