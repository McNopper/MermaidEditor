// The verification gate: runs every check in order, captures full output to
// gate-logs/, prints a summary and exits non-zero if any step fails.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { creditsFresh, generateCredits } from "./gen-credits.mjs";
import { packageMetadataCheck, versions } from "./version.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const logDir = join(root, "gate-logs");
mkdirSync(logDir, { recursive: true });

const steps = [
  ["1-frontend-build", "npm", ["run", "build"]],
  ["2-typecheck", "npx", ["tsc", "--noEmit"]],
  ["3-lint", "npx", ["eslint", ".", "--max-warnings=0"]],
  ["4-engine-tests", "node", ["tools/build-engine.mjs"]],
  ["4-engine-tests", "node", ["--test", "tests/engine.test.mjs", "tests/templates.test.mjs", "tests/fixtures.test.mjs", "tests/pinlayout.test.mjs", "tests/parity.test.mjs", "tests/links.test.mjs", "tests/quadrant.test.mjs", "tests/timeline.test.mjs", "tests/gantt.test.mjs", "tests/block.test.mjs", "tests/edgeattach.test.mjs", "tests/elements.test.mjs", "tests/uigate.test.mjs"]],
  ["5-rust-fmt", "cargo", ["fmt", "--all", "--", "--check"]],
  ["6-rust-clippy", "cargo", ["clippy", "--all-targets", "--", "-D", "warnings"]],
  ["7-cargo-deny", "cargo", ["deny", "check", "licenses", "bans", "sources"]],
  ["8-rust-build", "cargo", ["build", "--release"]],
  ["9-rust-tests", "cargo", ["test"]],
];

/** The About credits: regenerate in memory and compare with the committed
 *  file; an input newer than the file is the staleness tell (the build
 *  chain regenerates it, so only a hand-edited or forgotten file fails). */
function creditsCheck() {
  const committed = readFileSync(join(root, "src-tauri", "credits.txt"), "utf8");
  const fresh = generateCredits();
  if (!creditsFresh()) {
    return "stale: an input (manifest/lock) is newer than credits.txt - run: node tools/gen-credits.mjs";
  }
  if (committed !== fresh) {
    return "mismatch: credits.txt differs from a fresh regeneration - run: node tools/gen-credits.mjs";
  }
  return null;
}

const results = [];
let failed = false;

for (const [name, cmd, args] of steps) {
  const res = spawnSync(cmd, args, {
    cwd: /rust|cargo/.test(name) ? join(root, "src-tauri") : root,
    shell: process.platform === "win32",
    encoding: "utf8",
    env: { ...process.env, RUSTFLAGS: process.env.RUSTFLAGS ?? "" },
  });
  const output = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  const logName = `${name.replace(/^[0-9]+-/, "")}.log`;
  writeFileSync(join(logDir, logName), output);
  const ok = res.status === 0;
  if (!ok) failed = true;
  results.push({ name, ok, code: res.status ?? -1, log: logName });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  (exit ${res.status})  -> gate-logs/${logName}`);
}

// Step 9: the About credits freshness (in-memory regeneration vs the
// committed file). The build step (1) regenerates credits.txt, so a failure
// here means a hand-edited or forgotten file.
const creditsError = creditsCheck();
writeFileSync(
  join(logDir, "credits-freshness.log"),
  creditsError ?? "credits.txt fresh and matches a regeneration",
);
if (creditsError) failed = true;
results.push({
  name: "10-credits-freshness",
  ok: !creditsError,
  code: creditsError ? 1 : 0,
  log: "credits-freshness.log",
});
console.log(
  `${creditsError ? "FAIL" : "PASS"}  10-credits-freshness${creditsError ? `  (${creditsError})` : ""}  -> gate-logs/credits-freshness.log`,
);

// Step 11: package metadata - one version in every manifest, and (Windows)
// the executable that step 8 built carries it: its version resource is what
// Explorer and the OS report, and it had silently stayed at the first
// release's version.
const exeName = process.platform === "win32" ? "MermaidEditor.exe" : "MermaidEditor";
const metaError = packageMetadataCheck(join(root, "src-tauri", "target", "release", exeName));
const metaNote = [
  ...Object.entries(versions()).map(([where, v]) => `${where.padEnd(30)} ${v}`),
  metaError ?? "package metadata in sync",
].join("\n");
writeFileSync(join(logDir, "package-metadata.log"), `${metaNote}\n`);
if (metaError) failed = true;
results.push({
  name: "11-package-metadata",
  ok: !metaError,
  code: metaError ? 1 : 0,
  log: "package-metadata.log",
});
console.log(
  `${metaError ? "FAIL" : "PASS"}  11-package-metadata${metaError ? `  (${metaError})` : ""}  -> gate-logs/package-metadata.log`,
);

console.log("\n===== GATE SUMMARY =====");
for (const r of results) console.log(`${r.ok ? "pass" : "FAIL"}  ${r.name}`);
console.log(`\nGate verdict: ${failed ? "FAIL" : "PASS"}`);
process.exit(failed ? 1 : 0);
