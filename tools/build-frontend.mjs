// Bundles the frontend into dist/ (self-contained, offline assets only).
// The bundle gets a content-hashed name and index.html is rewritten to
// match: WebView2 caches app.js per user-data dir, so a rebuilt exe would
// otherwise keep serving a stale bundle under the same URL.

import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });

const result = await build({
  entryPoints: [join(root, "frontend/entry.ts")],
  outdir: dist,
  entryNames: "app-[hash]",
  bundle: true,
  format: "esm",
  target: "es2022",
  sourcemap: false,
  logLevel: "info",
  write: false,
  // mermaid's optional plugins (icons, math, html labels) are not
  // registered - v13 warns at render time instead of failing.
  external: [],
});

const html = readFileSync(join(root, "frontend/index.html"), "utf8");
const jsFile = result.outputFiles.find((f) => f.path.endsWith(".js"));
const jsName = jsFile ? basename(jsFile.path) : "app.js";
if (jsFile) {
  writeFileSync(join(dist, jsName), jsFile.contents);
}
writeFileSync(
  join(dist, "index.html"),
  html.replace('src="./app.js"', `src="./${jsName}"`),
);
// Remove bundles from previous builds (only the current one is referenced).
for (const f of readdirSync(dist)) {
  if (f.endsWith(".js") && f !== jsName) {
    unlinkSync(join(dist, f));
  }
}
console.log(`frontend -> dist/ (bundle: ${jsName})`);
