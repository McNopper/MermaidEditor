// UI test runner: wipes the WebView2 cache dir, launches the app with the
// remote-debugging endpoint, waits for CDP, then runs the requested driver
// phase. Solves the stale-cache phantom: WebView2 caches tauri.localhost
// responses per user-data folder, so a rebuilt exe would otherwise serve
// the previous session's bundle.
//
// Usage: node tools/ui-run.mjs <phase> [exePath]
//   ME_UI_LAUNCH_FILE=<path>   starts the app with that file as its
//                              command-line argument (launchtest)

import { execFileSync, spawn } from "node:child_process";
import { rmSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { uiPhaseFailed } from "./ui-verdict.mjs";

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

// A previous test instance holds the CDP port and pollutes the test state.
// Only THAT one is stopped, and only when it is provably ours (AGENTS.md:
// never kill by name - the user's own editor may be running): the process
// listening on the test's debugging port must be a WebView2 host whose
// parent is this exact gate executable. Anything else on the port is left
// alone and fails the run instead.
const portOwnerScript = `
$ErrorActionPreference = 'SilentlyContinue'
$gate = '${exe.replace(/'/g, "''")}'
$stopped = 0
$foreign = 0
$seen = @{}
foreach ($c in (Get-NetTCPConnection -LocalPort 9223 -State Listen)) {
  $listener = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"
  if (-not $listener) { continue }
  $owner = if ($listener.Name -ieq 'MermaidEditor.exe') { $listener } else { Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.ParentProcessId)" }
  if (-not $owner) { $foreign = 1; continue }
  if ($seen.ContainsKey($owner.ProcessId)) { continue }
  $seen[$owner.ProcessId] = $true
  if ($owner.ExecutablePath -and ($owner.ExecutablePath -ieq $gate)) {
    Stop-Process -Id $owner.ProcessId -Force
    $stopped = $stopped + 1
  } else {
    $foreign = $foreign + 1
    Write-Output ("port 9223 is held by another process: " + $owner.ExecutablePath + " (pid " + $owner.ProcessId + ") - left running")
  }
}
Write-Output ("stopped=" + $stopped + " foreign=" + $foreign)
`;
try {
  const out = execFileSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", portOwnerScript],
    { encoding: "utf8" },
  );
  const summary = /stopped=(\d+) foreign=(\d+)/.exec(out);
  if (!summary) {
    console.log(`FAIL  could not inspect port 9223:\n${out.trim()}`);
    process.exit(3);
  }
  if (Number(summary[2]) > 0) {
    console.log(out.trim());
    console.log("FAIL  the test port is held by a process that is not this gate build - not touching it; free the port or close that app");
    process.exit(3);
  }
  if (Number(summary[1]) > 0) {
    console.log(`stopped ${summary[1]} previous test instance(s) of the gate build`);
    await sleep(800);
  }
} catch (e) {
  console.log(`FAIL  port check failed: ${String(e.message).split("\n")[0]}`);
  process.exit(3);
}

// Wipe AFTER stale port-9223 test instances were stopped, and retry EPERM/
// EBUSY/ENOTEMPTY while WebView2's own child processes finish closing their
// handles. Retries never kill anything - they only wait out handle release.
const userDataDir = join(root, ".webview2-data");
try {
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 });
} catch (e) {
  console.log(`FAIL  could not clear test WebView2 cache: ${String(e.message).split("\n")[0]}`);
  process.exit(3);
}

const launchFile = process.env.ME_UI_LAUNCH_FILE ?? "";
// A test instance runs under its own identity (MERMAID_EDITOR_INSTANCE):
// its own single-instance key and its own settings directory. It can so
// neither hand a file to an editor the user has open nor touch its settings,
// and the user's instance cannot keep the test instance from starting.
const instanceKey = "uitest";
const child = spawn(exe, launchFile ? [launchFile] : [], {
  env: {
    ...process.env,
    MERMAID_EDITOR_INSTANCE: instanceKey,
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
/** Terminate only the child handle THIS runner spawned and wait for it to
 *  close (so its WebView2 processes release .webview2-data before the next
 *  run starts). Never signals by name, title or unrelated PID. */
async function stopOwnChild() {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((resolve) => {
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });
  child.kill();
  await Promise.race([closed, sleep(5000)]);
}

if (!ready) {
  console.log("FAIL  CDP endpoint never came up");
  await stopOwnChild();
  process.exit(3);
}
await sleep(2000); // first render

// The driver inherits the instance key: a phase that starts a second
// launch (launchtest) must target the test identity, never the user's.
// Output is tee'd to the console AND captured so `FAIL  ` lines gate the
// run alongside the driver's exit code ("close" waits for stdio flush).
const driver = spawn(process.execPath, [join(root, "tools", "ui-drive.mjs"), phase], {
  stdio: ["ignore", "pipe", "pipe"],
  cwd: root,
  env: { ...process.env, MERMAID_EDITOR_INSTANCE: instanceKey },
});
let driverOutput = "";
driver.stdout.on("data", (chunk) => {
  const s = chunk.toString();
  driverOutput += s;
  process.stdout.write(s);
});
driver.stderr.on("data", (chunk) => {
  const s = chunk.toString();
  driverOutput += s;
  process.stderr.write(s);
});
driver.on("close", (code) => {
  // Leave the app RUNNING for interactive inspection on phase1; every
  // other phase stops our own spawned child and awaits its close.
  void (async () => {
    const failed = uiPhaseFailed(code, driverOutput);
    console.log(`driver exit: ${code}${failed && code === 0 ? " (FAIL lines present)" : ""}`);
    if (phase !== "phase1") await stopOwnChild();
    process.exit(failed ? code || 1 : 0);
  })();
});
