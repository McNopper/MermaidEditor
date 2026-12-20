// UI test runner: wipes the WebView2 cache dir, launches the app with the
// remote-debugging endpoint, waits for CDP, then runs the requested driver
// phase. Solves the stale-cache phantom: WebView2 caches tauri.localhost
// responses per user-data folder, so a rebuilt exe would otherwise serve
// the previous session's bundle.
//
// Usage: node tools/ui-run.mjs <phase> [exePath]

import { spawn } from "node:child_process";
import { rmSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const phase = process.argv[2] ?? "phase1";
const exe =
  process.argv[3] ??
  join(root, "src-tauri", "target", "release", "MermaidEditor.exe");

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

if (!existsSync(exe)) {
  console.log(`FAIL  exe not found: ${exe}`);
  process.exit(3);
}

const userDataDir = join(root, ".webview2-data");
rmSync(userDataDir, { recursive: true, force: true });

// Close any running instances first (stale instances hold the CDP port and
// pollute the test state).
try {
  const { execSync } = await import("node:child_process");
  execSync("taskkill /IM MermaidEditor.exe /F 2>nul", { stdio: "ignore", shell: "cmd.exe" });
  await new Promise((r) => setTimeout(r, 800));
} catch {
  /* none running */
}

const child = spawn(exe, [], {
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9223",
    WEBVIEW2_USER_DATA_FOLDER: userDataDir,
  },
  stdio: "ignore",
  detached: false,
});

// Wait for the CDP endpoint to answer.
let ready = false;
for (let i = 0; i < 60; i++) {
  await sleep(500);
  try {
    const t = await fetch("http://127.0.0.1:9223/json/list").then((r) => r.json());
    if (t.some((x) => x.type === "page")) {
      ready = true;
      break;
    }
  } catch {
    /* not up yet */
  }
}
if (!ready) {
  console.log("FAIL  CDP endpoint never came up");
  child.kill();
  process.exit(3);
}
await sleep(2000); // first render

const driver = spawn(process.execPath, [join(root, "tools", "ui-drive.mjs"), phase], {
  stdio: "inherit",
  cwd: root,
});
driver.on("exit", (code) => {
  // Leave the app RUNNING for interactive inspection unless the phase is
  // a quick one; tests that need a closed app handle it themselves.
  console.log(`driver exit: ${code}`);
  if (phase !== "phase1") child.kill();
  process.exit(code ?? 0);
});
