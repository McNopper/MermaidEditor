// Bundles the pure engine into an ESM file the headless test suite imports.

import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outdir = join(root, ".gate");
mkdirSync(outdir, { recursive: true });

await build({
  entryPoints: [join(root, "frontend/engine/index.ts")],
  outfile: join(outdir, "engine.mjs"),
  bundle: true,
  format: "esm",
  target: "node20",
  logLevel: "silent",
});

console.log("engine bundle -> .gate/engine.mjs");
