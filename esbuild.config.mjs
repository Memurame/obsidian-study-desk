import esbuild from "esbuild";
import { builtinModules } from "node:module";

await esbuild.build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
  // Alte Polyfills aus jszip durch kleine Ersatzmodule tauschen (siehe shims/)
  alias: {
    setimmediate: "./shims/setimmediate.js",
    lie: "./shims/lie.js",
  },
  format: "cjs",
  target: "es2020",
  platform: "node",
  minify: true,
  outfile: "main.js",
});
