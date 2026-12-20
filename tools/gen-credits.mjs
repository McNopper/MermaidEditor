// tools/gen-credits.mjs - the About credits generator (the pattern is the
// reference project's DS-024: the manifests declare WHAT, the locked trees
// resolve WHICH VERSION WITH WHICH LICENSE).
//
// Source of truth:
//   - npm:   package.json's `dependencies` + `devDependencies`, version AND
//            license read from the installed package's package.json (the
//            same tree `npm ci` materializes - offline, no registry calls);
//   - Cargo: the dependency sections of `src-tauri/Cargo.toml`, versions and
//            license expressions from `cargo metadata --offline --locked`
//            (offline keeps the no-network posture; crates without a
//            registry `source` are ours and are excluded).
//
// Output = the committed `src-tauri/credits.txt`, DETERMINISTIC (fixed
// section order, entries sorted by name, license expressions carried
// verbatim) so re-runs are byte-identical and the gate's freshness step can
// regenerate-and-compare meaningfully. Node stdlib only. This module WRITES
// only when it is the invoked script, never when imported.

import { spawnSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(scriptPath), "..");
const CREDITS_PATH = join(repoRoot, "src-tauri", "credits.txt");

/** The freshness inputs: when any is newer than credits.txt, regenerate. */
function freshnessInputs() {
  return [
    join(repoRoot, "package.json"),
    join(repoRoot, "package-lock.json"),
    join(repoRoot, "tools", "gen-credits.mjs"),
    join(repoRoot, "src-tauri", "Cargo.toml"),
    join(repoRoot, "src-tauri", "Cargo.lock"),
  ];
}

/** Direct npm dependencies: name -> { version, license }. */
function npmEntries(section) {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  const names = Object.keys(pkg[section] ?? {}).sort();
  const out = [];
  for (const name of names) {
    const meta = JSON.parse(
      readFileSync(join(repoRoot, "node_modules", name, "package.json"), "utf8"),
    );
    out.push(`${name} ${meta.version} - ${meta.license ?? "UNKNOWN"}`);
  }
  return out;
}

/** Direct Cargo dependencies: name -> { version, license } from metadata. */
function cargoEntries() {
  const toml = readFileSync(join(repoRoot, "src-tauri", "Cargo.toml"), "utf8");
  const names = new Set();
  let section = "";
  for (const line of toml.split(/\r?\n/)) {
    const header = /^\[([^\]]+)\]\s*$/.exec(line.trim());
    if (header) {
      section = header[1] ?? "";
      continue;
    }
    const isDepSection = /^\[(build-)?dev-?dependencies\]$|^dependencies$/.test(section);
    if (!isDepSection || /^\s*#/.test(line) || !line.includes("=")) continue;
    const name = (line.split("=")[0] ?? "").trim();
    if (name) names.add(name);
  }
  const res = spawnSync(
    "cargo",
    ["metadata", "--format-version", "1", "--offline", "--locked"],
    {
      cwd: join(repoRoot, "src-tauri"),
      encoding: "utf8",
      // The metadata JSON for a Tauri tree is multiple megabytes.
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (res.status !== 0) {
    throw new Error(`cargo metadata failed: ${(res.stderr ?? "").slice(0, 400)}`);
  }
  const meta = JSON.parse(res.stdout ?? "{}");
  const byName = new Map();
  for (const p of meta.packages ?? []) {
    if (!byName.has(p.name)) byName.set(p.name, p);
  }
  const out = [];
  for (const name of [...names].sort()) {
    const p = byName.get(name);
    if (!p) throw new Error(`cargo metadata has no package '${name}'`);
    // A package with no registry source is one of ours - skip it.
    if (!p.source) continue;
    out.push(`${p.name} ${p.version} - ${p.license ?? "UNKNOWN"}`);
  }
  return out;
}

/** Build the whole credits text as a string (no I/O besides reads). */
export function generateCredits() {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  const mermaid = JSON.parse(
    readFileSync(join(repoRoot, "node_modules", "mermaid", "package.json"), "utf8"),
  );
  const lines = [
    `MermaidEditor ${pkg.version} - an offline see-what-you-get Mermaid diagram editor.`,
    "Author: Norbert Nopper",
    `Bundled engines: mermaid ${mermaid.version}`,
    "Third-party components and their licenses, from the locked tree.",
    "",
  ];
  const section = (title, entries) => {
    if (entries.length === 0) return;
    lines.push(title);
    for (const e of entries) lines.push(e);
    lines.push("");
  };
  section("npm", npmEntries("dependencies"));
  section("npm dev", npmEntries("devDependencies"));
  section("Cargo", cargoEntries());
  return lines.join("\n");
}

/** True when credits.txt exists and no freshness input is newer. */
export function creditsFresh() {
  let txt;
  try {
    txt = statSync(CREDITS_PATH);
  } catch {
    return false;
  }
  for (const f of freshnessInputs()) {
    try {
      if (statSync(f).mtimeMs > txt.mtimeMs) return false;
    } catch {
      /* a missing input cannot be newer */
    }
  }
  return true;
}

function main() {
  const text = generateCredits();
  writeFileSync(CREDITS_PATH, text);
  console.log(`credits -> src-tauri/credits.txt (${text.split("\n").length} lines)`);
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  main();
}
