// The verification gate: runs every check in order, captures full output to
// gate-logs/, prints a summary and exits non-zero if any step fails.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const logDir = join(root, "gate-logs");
mkdirSync(logDir, { recursive: true });

const steps = [
  ["1-frontend-build", "npm", ["run", "build"]],
  ["2-typecheck", "npx", ["tsc", "--noEmit"]],
  ["3-lint", "npx", ["eslint", ".", "--max-warnings=0"]],
  ["4-engine-tests", "node", ["tools/build-engine.mjs"]],
  ["4-engine-tests", "node", ["--test", "tests/engine.test.mjs", "tests/templates.test.mjs", "tests/fixtures.test.mjs"]],
  ["5-rust-fmt", "cargo", ["fmt", "--all", "--", "--check"]],
  ["6-rust-clippy", "cargo", ["clippy", "--all-targets", "--", "-D", "warnings"]],
  ["7-rust-build", "cargo", ["build", "--release"]],
  ["8-rust-tests", "cargo", ["test"]],
];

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

console.log("\n===== GATE SUMMARY =====");
for (const r of results) console.log(`${r.ok ? "pass" : "FAIL"}  ${r.name}`);
console.log(`\nGate verdict: ${failed ? "FAIL" : "PASS"}`);
process.exit(failed ? 1 : 0);
