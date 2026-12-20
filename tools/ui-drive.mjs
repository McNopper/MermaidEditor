// UI test driver: launches nothing itself — connect to the running app's
// WebView2 remote-debugging endpoint and drive the real UI over CDP:
// genuine mouse events for palette drag/drop and selection, DOM-level
// typing for the text pane, screenshots as evidence.
//
// Usage: node tools/ui-drive.mjs <phase>
//   phase1  boot checks, palette click+drag, collapse, props, delete,
//           text-error path; leaves the document DIRTY and the app open
//   phase2  expects the dirty-close confirm dialog (shell blocked WM_CLOSE):
//           clicks "Don't save" and verifies the page goes away

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(root, "gate-logs", "ui");
const phase = process.argv[2] ?? "phase1";
const PORT = process.env.ME_CDP_PORT ?? "9223";

const results = [];
const fail = (name, detail) => {
  results.push(["FAIL", name, detail]);
  console.log(`FAIL  ${name}${detail ? " — " + detail : ""}`);
};
const pass = (name, detail) => {
  results.push(["PASS", name, detail]);
  console.log(`PASS  ${name}${detail ? " — " + detail : ""}`);
};
const assert = (cond, name, detail) => (cond ? pass(name) : fail(name, detail));

// ---------------------------------------------------------------- CDP

const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) =>
  r.json(),
);
const page = targets.find(
  (t) => t.type === "page" && /tauri|localhost|index/.test(t.url),
);
if (!page) {
  console.log("FAIL  no page target on CDP", JSON.stringify(targets));
  process.exit(2);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});

let msgId = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  }
};
function send(method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description ?? "eval error");
  }
  return r.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function screenshot(name) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(outDir, name), Buffer.from(r.data, "base64"));
}

async function centerOf(selector, index = 0) {
  return evalJs(`(() => {
    const els = document.querySelectorAll(${JSON.stringify(selector)});
    const el = els[${index}];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
}

async function clickAt(x, y) {
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }
}

async function clickElement(selector, index = 0) {
  const pos = await centerOf(selector, index);
  if (!pos) throw new Error(`element not found: ${selector}`);
  await clickAt(pos.x, pos.y);
  await sleep(350);
  return pos;
}

// ------------------------------------------------------------ driver

await send("Page.enable");

if (phase === "phase1") {
  // Wait for the app to finish booting.
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  await screenshot("01-boot.png");

  // T2 palette click adds a pinned node.
  const before = await evalJs(
    `({ nodes: document.querySelectorAll('#me-canvas svg g.node').length,
        text: document.getElementById('me-text').value })`,
  );
  await clickElement(".pal-chip", 0);
  await sleep(500);
  const after = await evalJs(
    `({ nodes: document.querySelectorAll('#me-canvas svg g.node').length,
        text: document.getElementById('me-text').value,
        dirty: document.getElementById('tb-dirty').hidden === false })`,
  );
  assert(
    after.nodes === before.nodes + 1,
    "palette click adds a node",
    `${before.nodes} -> ${after.nodes}`,
  );
  assert(/n\d+\[@\{|\{\{\}|@{/.test(after.text) || /n\d+\[/.test(after.text), "text regenerated after palette add");
  assert(after.dirty === true, "dirty marker set after palette add");
  await screenshot("02-palette-add.png");

  // T3 palette DRAG: diamond chip onto the canvas centre.
  const drop = await evalJs(`(() => {
    const r = document.getElementById('me-canvas-scroll').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2,
             left: r.left + 60, top: r.top + 60 };
  })()`);
  const chip = await centerOf(".pal-chip", 3);
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed", x: chip.x, y: chip.y, button: "left", clickCount: 1,
  });
  // Walk the pointer so the pointermove/drop-target logic engages.
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: chip.x + ((drop.x - chip.x) * i) / steps,
      y: chip.y + ((drop.y - chip.y) * i) / steps,
      button: "left",
    });
    await sleep(16);
  }
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased", x: drop.x, y: drop.y, button: "left", clickCount: 1,
  });
  await sleep(500);
  const afterDrag = await evalJs(
    `({ nodes: document.querySelectorAll('#me-canvas svg g.node').length,
        text: document.getElementById('me-text').value })`,
  );
  assert(
    afterDrag.nodes === after.nodes + 1,
    "palette drag drops a node",
    `${after.nodes} -> ${afterDrag.nodes}`,
  );
  const dragText = afterDrag.text ?? "";
  assert(
    /@\{\s*x:\s*\d+/.test(dragText),
    "dropped node carries an official pin",
  );
  await screenshot("03-drag-drop.png");

  // T4 collapsible categories.
  const catsBefore = await evalJs(
    "document.querySelectorAll('#me-palette .pal-body').length",
  );
  await clickElement("#me-palette .pal-cat", 0);
  const catsCollapsed = await evalJs(
    "document.querySelectorAll('#me-palette .pal-body').length",
  );
  await clickElement("#me-palette .pal-cat", 0);
  const catsRestored = await evalJs(
    "document.querySelectorAll('#me-palette .pal-body').length",
  );
  assert(
    catsBefore === catsRestored && catsCollapsed === catsBefore - 1,
    "palette categories collapse and expand",
    `${catsBefore} -> ${catsCollapsed} -> ${catsRestored}`,
  );

  // T5 selection opens the properties panel; rename regenerates text.
  const nodeCenter = await evalJs(`(() => {
    const el = document.querySelector('#me-canvas svg g.node');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await clickAt(nodeCenter.x, nodeCenter.y);
  await sleep(400);
  const propsShown = await evalJs(
    "document.getElementById('me-props').hidden === false",
  );
  assert(propsShown, "selection opens the properties panel");
  await screenshot("04-props.png");
  await evalJs(`(() => {
    const inp = document.getElementById('p-label');
    inp.value = 'Renamed';
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(500);
  const renamed = await evalJs(
    "document.getElementById('me-text').value.includes('Renamed')",
  );
  assert(renamed, "rename regenerates the mermaid text");

  // T6 delete removes the selected node.
  const nodesBeforeDelete = await evalJs(
    "document.querySelectorAll('#me-canvas svg g.node').length",
  );
  await clickElement("#tb-delete");
  await sleep(500);
  const nodesAfterDelete = await evalJs(
    "document.querySelectorAll('#me-canvas svg g.node').length",
  );
  const renamedGone = await evalJs(
    "!document.getElementById('me-text').value.includes('Renamed')",
  );
  assert(
    nodesAfterDelete === nodesBeforeDelete - 1 && renamedGone,
    "delete removes the node from canvas and text",
    `${nodesBeforeDelete} -> ${nodesAfterDelete}`,
  );

  // T7 text edit -> invalid -> both panels stay; recovery -> re-render.
  await evalJs(`(() => {
    const ta = document.getElementById('me-text');
    ta.focus();
    ta.setSelectionRange(0, 0);
    ta.setRangeText('zz', 0, 0, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(800);
  const errVisible = await evalJs(
    "document.getElementById('me-canvas-error').hidden === false",
  );
  const dirtyNow = await evalJs(
    "document.getElementById('tb-dirty').hidden === false",
  );
  assert(errVisible, "invalid text shows the error overlay");
  assert(dirtyNow, "text edit marks the document dirty");
  await screenshot("05-invalid-text.png");
  await evalJs(`(() => {
    const ta = document.getElementById('me-text');
    ta.setSelectionRange(0, 2);
    ta.setRangeText('', 0, 2, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(800);
  const errGone = await evalJs(
    "document.getElementById('me-canvas-error').hidden === true",
  );
  assert(errGone, "valid text again clears the error and re-renders");
  await screenshot("06-recovered.png");

  // Leave the document DIRTY for the phase2 close test.
  console.log("PHASE1 DONE — app left open with a dirty document");
  process.exit(0);
}

if (phase === "phase2") {
  // The shell should have blocked WM_CLOSE and the page should now show
  // the unsaved-changes confirm dialog.
  let dialog = false;
  for (let i = 0; i < 20; i++) {
    dialog = await evalJs(
      "document.getElementById('me-modal-layer').classList.contains('open')",
    );
    if (dialog) break;
    await sleep(250);
  }
  assert(dialog, "dirty close: confirm dialog is shown");
  await screenshot("07-close-confirm.png");
  await evalJs("document.getElementById('modal-discard').click()");
  await sleep(1200);
  const probe = evalJs("1");
  const timeout = sleep(2000).then(() => "timeout");
  const outcome = await Promise.race([probe.then(() => "alive"), timeout]);
  assert(
    outcome === "timeout",
    "discard closes the window (execution context gone)",
  );
  console.log("PHASE2 DONE");
  process.exit(0);
}
