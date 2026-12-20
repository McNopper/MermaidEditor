// Bundles the frontend into dist/ (self-contained, offline assets only).

import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });

await build({
  entryPoints: [join(root, "frontend/entry.ts")],
  outfile: join(dist, "app.js"),
  bundle: true,
  format: "esm",
  target: "es2022",
  sourcemap: false,
  logLevel: "info",
  // mermaid's optional plugins (icons, math, html labels) are not
  // registered - v13 warns at render time instead of failing.
  external: [],
});

copyFileSync(join(root, "frontend/index.html"), join(dist, "index.html"));
console.log("frontend -> dist/");
