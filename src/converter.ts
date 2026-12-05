import { execFile, spawn } from "child_process";
import { createHash } from "crypto";
import { existsSync, promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";

/**
 * Converts office documents to PDF with headless LibreOffice.
 * Results are cached outside the vault (XDG cache dir) so nothing extra
 * ends up in the Proton-synced folder.
 */
export class Converter {
	readonly cacheDir: string;
	private profileDir: string;
	private detected: Promise<string | null> | null = null;
	private queue: Promise<unknown> = Promise.resolve();
	private inflight = new Map<string, Promise<string>>();

	constructor(private getConfiguredPath: () => string) {
		const xdg = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
		this.cacheDir = path.join(xdg, "obsidian-study-desk");
		// Separate LibreOffice profile: lets conversion run even while the
		// LibreOffice GUI is open (otherwise soffice just hands off and exits).
		this.profileDir = path.join(this.cacheDir, "lo-profile");
	}

	resetDetection() {
		this.detected = null;
	}

	detect(): Promise<string | null> {
		if (!this.detected) this.detected = this.doDetect();
		return this.detected;
	}

	private async doDetect(): Promise<string | null> {
		const configured = this.getConfiguredPath();
		const home = os.homedir();
		const user = path.basename(home); // NixOS: /etc/profiles/per-user/<name>, Name = Home-Ordner
		const candidates = [
			configured,
			"/run/current-system/sw/bin/soffice",
			path.join(home, ".nix-profile/bin/soffice"),
			`/etc/profiles/per-user/${user}/bin/soffice`,
			path.join(home, ".local/state/nix/profile/bin/soffice"),
			"/usr/bin/soffice",
			"/usr/bin/libreoffice",
			"/usr/local/bin/soffice",
			"/opt/libreoffice/program/soffice",
			"/Applications/LibreOffice.app/Contents/MacOS/soffice",
			"C:\\Program Files\\LibreOffice\\program\\soffice.exe",
		].filter(Boolean);
		for (const c of candidates) if (existsSync(c)) return c;
		// Fall back to PATH lookup
		for (const name of ["soffice", "libreoffice"]) {
			if (await this.runs(name)) return name;
		}
		return null;
	}

	private runs(bin: string): Promise<boolean> {
		return new Promise((resolve) => {
			execFile(bin, ["--version"], { timeout: 15000 }, (err) => resolve(!err));
		});
	}

	/** Returns path to a cached PDF for the given source file. */
	async toPdf(srcPath: string, mtime: number, size: number): Promise<string> {
		const key = createHash("sha1").update(`${srcPath}|${mtime}|${size}`).digest("hex");
		const out = path.join(this.cacheDir, `${key}.pdf`);
		if (existsSync(out)) return out;

		const running = this.inflight.get(key);
		if (running) return running;

		const job = this.enqueue(() => this.convert(srcPath, out)).finally(() => this.inflight.delete(key));
		this.inflight.set(key, job);
		return job;
	}

	private enqueue<T>(fn: () => Promise<T>): Promise<T> {
		const next = this.queue.then(fn, fn);
		this.queue = next.catch(() => undefined);
		return next;
	}

	private async convert(srcPath: string, out: string): Promise<string> {
		const bin = await this.detect();
		if (!bin) {
			throw new Error(
				"LibreOffice (soffice) wurde nicht gefunden. Bitte installieren oder den Pfad in den Plugin-Einstellungen angeben."
			);
		}
		await fs.mkdir(this.cacheDir, { recursive: true });
		const work = await fs.mkdtemp(path.join(this.cacheDir, "job-"));
		try {
			// Copy to a neutral filename: avoids trouble with special characters
			// and with files that the sync client is still touching.
			const ext = path.extname(srcPath).toLowerCase() || ".bin";
			const tmpSrc = path.join(work, `input${ext}`);
			await fs.copyFile(srcPath, tmpSrc);

			await new Promise<void>((resolve, reject) => {
				execFile(
					bin,
					[
						`-env:UserInstallation=${pathToFileURL(this.profileDir).href}`,
						"--headless",
						"--norestore",
						"--nolockcheck",
						"--convert-to",
						"pdf",
						"--outdir",
						work,
						tmpSrc,
					],
					{ timeout: 180000, env: { ...process.env, SAL_USE_VCLPLUGIN: "svp" } },
					(err, _stdout, stderr) => {
						if (err) reject(new Error(`LibreOffice-Konvertierung fehlgeschlagen: ${stderr || err.message}`));
						else resolve();
					}
				);
			});

			const produced = path.join(work, "input.pdf");
			if (!existsSync(produced)) throw new Error("LibreOffice hat keine PDF erzeugt (Datei beschädigt oder passwortgeschützt?).");
			await fs.rename(produced, out);
			return out;
		} finally {
			fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	/** Converts an HTML file to PDF (fallback for the summary PDF). */
	async htmlToPdf(htmlFile: string, outDir: string): Promise<string> {
		const out = path.join(outDir, "zusammenfassung-lo.pdf");
		return this.enqueue(() => this.convert(htmlFile, out));
	}

	/** Opens the file in the normal LibreOffice GUI (user's own profile) for editing. */
	async openForEditing(srcPath: string) {
		const bin = await this.detect();
		if (!bin) throw new Error("LibreOffice (soffice) wurde nicht gefunden.");
		const child = spawn(bin, ["--norestore", srcPath], { detached: true, stdio: "ignore" });
		child.on("error", (e) => console.error("Study Desk: LibreOffice start failed", e));
		child.unref();
	}

	async clearCache() {
		const entries = await fs.readdir(this.cacheDir).catch(() => [] as string[]);
		await Promise.all(
			entries
				.filter((e) => e.endsWith(".pdf") || e.startsWith("job-"))
				.map((e) => fs.rm(path.join(this.cacheDir, e), { recursive: true, force: true }))
		);
	}

	dispose() {
		this.inflight.clear();
	}
}
