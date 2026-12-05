// Minimale Typen für den Teil von Electron, den das Plugin nutzt (Electron wird von Obsidian bereitgestellt).
declare module "electron" {
	export const shell: { openPath(path: string): Promise<string> };
}
