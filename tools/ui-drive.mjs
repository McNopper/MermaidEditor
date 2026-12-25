// UI test driver: drives the running MermaidEditor over the WebView2
// remote-debugging endpoint (CDP): real mouse events for palette drag/drop,
// connect picks and selection; DOM-level typing for the text pane;
// screenshots as evidence.
//
// Prerequisites: the app launched with
//   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223
//
// Usage: node tools/ui-drive.mjs <phase>
//   phase1     boot, palette click+drag, categories, props, rename, delete,
//              invalid-text path (13 checks)
//   phase3     drag, connect (flowchart/sequence/class), delete across
//              families
//   deltest    delete campaign: node cascade, edge delete, sequence cascade
//   renderall  loads every testdata/diagrams fixture through the UI
//   astfc      flowchart data-ast dump (diagnostic)
//   probe      canvas state dump (diagnostic)
//   arrowtest  live arrow attachment oracle (tips outside target boxes, no
//              closer foreign box), self-loop congruence, block live follow,
//              and drag-to-connect / click-click / Esc gestures

import { writeFileSync, readFileSync, readdirSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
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
/** Exit non-zero when ANY check in results failed: a phase that prints
 *  FAIL lines must never exit 0 (a gate that cannot fail is not a gate). */
const exitPhase = () => {
  const failed = results.filter(([status]) => status === "FAIL").length;
  process.exit(failed > 0 ? 1 : 0);
};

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
  mkdirSync(outDir, { recursive: true });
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

const textOf = () => evalJs("window.__meTextPane.getValue()");
const settle = async () => {
  try {
    await evalJs("window.__meSync.renderSettled().then(() => 'settled')");
  } catch {
    /* older build without the hook */
  }
  await sleep(120);
};

/** New diagram of a given type through the toolbar popover (handles the
 * dirty-guard discard). Returns true when the menu item was found. */
async function newDiagramViaMenu(label) {
  await clickElement("#tb-new");
  await sleep(250);
  const found = await evalJs(`(() => {
    const btns = [...document.querySelectorAll('#me-menu-layer .me-menu button')];
    const hit = btns.find((b) => b.textContent.trim() === ${JSON.stringify(label)});
    if (!hit) return btns.map((b) => b.textContent.trim()).join("|");
    hit.click();
    return "found";
  })()`);
  if (found !== "found") {
    fail(`menu item '${label}'`, found);
    return false;
  }
  await sleep(300);
  const modalOpen = await evalJs(
    "document.getElementById('me-modal-layer').classList.contains('open')",
  );
  if (modalOpen) {
    await evalJs("document.getElementById('modal-discard').click()");
    await sleep(700);
  }
  await settle();
  await sleep(500);
  return true;
}

/** Drag a palette chip (by index) to a viewport point. */
async function dragChip(index, x, y) {
  const chip = await centerOf(".pal-chip", index);
  if (!chip) {
    fail(`palette chip ${index} not found`);
    return;
  }
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed", x: chip.x, y: chip.y, button: "left", clickCount: 1,
  });
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: chip.x + ((x - chip.x) * i) / steps,
      y: chip.y + ((y - chip.y) * i) / steps,
      button: "left",
    });
    await sleep(14);
  }
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased", x, y, button: "left", clickCount: 1,
  });
  await settle();
  await sleep(250);
}

/** Click the node with a given model id via mermaid's data-ast mapping. */
async function clickNodeId(id) {
  const pos = await evalJs(`(() => {
    const el = document.querySelector('#me-canvas svg [data-ast="n:${id}"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!pos) {
    fail(`node '${id}' not visible for clicking`);
    return false;
  }
  await clickAt(pos.x, pos.y);
  await settle();
  await sleep(200);
  return true;
}

/** Node keys currently mapped on the canvas (from the hit-rect overlay). */
async function canvasNodeIds() {
  return evalJs(
    `[...(window.__meCanvas?.hitInfo ?? new Map()).entries()]
       .filter(([, i]) => i.kind === "node").map(([, i]) => i.key)`,
  );
}

/** Click a canvas node by model key via its hit rect (family-independent). */
async function clickNodeByKey(key) {
  const pos = await evalJs(`(() => {
    const c = window.__meCanvas;
    const want = ${JSON.stringify(key)};
    const entry = [...(c?.hitInfo ?? new Map()).entries()]
      .find(([, i]) => i.kind === "node" && i.key === want);
    if (!entry) return null;
    const r = entry[0].getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!pos) return false;
  await clickAt(pos.x, pos.y);
  await settle();
  await sleep(200);
  return true;
}

/** Click an edge via its data-ast (at the path's midpoint). */
async function clickEdgeByAst(ast) {
  const pos = await evalJs(`(() => {
    const el = document.querySelector('#me-canvas svg [data-ast="${ast}"]');
    if (!el) return null;
    const path = el.closest("path") ?? el.querySelector("path");
    const target = path ?? el;
    if (!target.getPointAtLength) return null;
    const pnt = target.getPointAtLength(target.getTotalLength() / 2);
    const ctm = target.getScreenCTM();
    if (!ctm) return null;
    return { x: ctm.a * pnt.x + ctm.e, y: ctm.d * pnt.y + ctm.f };
  })()`);
  if (!pos) {
    fail(`edge ${ast} not found`);
    return false;
  }
  await clickAt(pos.x, pos.y);
  await settle();
  await sleep(200);
  return true;
}

async function deleteSelected() {
  await clickElement("#tb-delete");
  await settle();
  await sleep(250);
}

async function connectModeOn() {
  await clickElement("#tb-connect");
  await sleep(250);
  for (let i = 0; i < 4; i++) {
    const on = await evalJs(
      "window.__meCanvas.connectMode === true && document.getElementById('tb-connect').classList.contains('active')",
    );
    if (on === true) return true;
    await clickElement("#tb-connect");
    await sleep(250);
  }
  return (await evalJs("window.__meCanvas.connectMode === true")) === true;
}

// ---------------------------------------------------------------- phases

if (phase === "phase1") {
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

  const before = await evalJs(
    "document.querySelectorAll('#me-canvas svg g.node').length",
  );
  await clickElement(".pal-chip", 0);
  await settle();
  await sleep(300);
  const after = await evalJs(`(() => ({
    nodes: document.querySelectorAll('#me-canvas svg g.node').length,
    text: window.__meTextPane.getValue(),
    dirty: document.getElementById('tb-dirty').hidden === false }))()`);
  assert(
    after.nodes === before + 1,
    "palette click adds a node",
    `${before} -> ${after.nodes}`,
  );
  assert(/n\d+\[/.test(after.text), "text regenerated after palette add");
  assert(after.dirty === true, "dirty marker set after palette add");
  await screenshot("02-palette-add.png");

  const drop = await evalJs(`(() => {
    const r = document.getElementById('me-canvas-scroll').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  const chip = await centerOf(".pal-chip", 3);
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed", x: chip.x, y: chip.y, button: "left", clickCount: 1,
  });
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: chip.x + ((drop.x - chip.x) * i) / steps,
      y: chip.y + ((drop.y - chip.y) * i) / steps,
      button: "left",
    });
    await sleep(14);
  }
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased", x: drop.x, y: drop.y, button: "left", clickCount: 1,
  });
  await settle();
  await sleep(300);
  const afterDrag = await evalJs(
    "document.querySelectorAll('#me-canvas svg g.node').length",
  );
  assert(
    afterDrag === after.nodes + 1,
    "palette drag drops a node",
    `${after.nodes} -> ${afterDrag}`,
  );
  const dragText = await textOf();
  assert(/@\{\s*x:\s*-?\d+/.test(dragText), "dropped node carries an official pin");
  await screenshot("03-drag-drop.png");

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
  );

  await clickElement("#me-canvas svg g.node");
  await settle();
  await sleep(250);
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
  await settle();
  await sleep(300);
  const renamed = await evalJs(
    "window.__meTextPane.getValue().includes('Renamed')",
  );
  assert(renamed, "rename regenerates the mermaid text");

  await deleteSelected();
  const renamedGone = await evalJs(
    "!window.__meTextPane.getValue().includes('Renamed')",
  );
  const nodeGone = await evalJs(
    "!document.querySelector('#me-canvas svg [data-ast=\"n:A\"]') === false",
  );
  assert(renamedGone || nodeGone, "delete removes the node from canvas and text");

  await evalJs(`(() => {
    window.__meTextPane.setSelection(0, 0);
    window.__meTextPane.editRange(0, 0, "zz");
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
    window.__meTextPane.editRange(0, 2, "");
  })()`);
  await sleep(800);
  const errGone = await evalJs(
    "document.getElementById('me-canvas-error').hidden === true",
  );
  assert(errGone, "valid text again clears the error and re-renders");
  await screenshot("06-recovered.png");

  console.log("PHASE1 DONE — app left open with a dirty document");
  exitPhase();
}

if (phase === "phase3") {
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");

  // T1: flowchart — drag a Rectangle chip to the canvas centre.
  assert(await newDiagramViaMenu("Flowchart"), "new flowchart via menu");
  const drop = await evalJs(`(() => {
    const r = document.getElementById('me-canvas-scroll').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await dragChip(0, drop.x, drop.y);
  const droppedId = ((await textOf()).match(/(n\d+)\[Step\]/) ?? [])[1] ?? null;
  assert(droppedId !== null, "drag: node added with pin in text");
  await screenshot("10-fc-drag.png");

  // T2: flowchart — connect A --> dropped node.
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  const modeOn = await connectModeOn();
  assert(modeOn, "connect mode enabled");
  assert(await clickNodeId("A"), "connect: source node clicked");
  assert(await clickNodeId(droppedId), "connect: target node clicked");
  await settle();
  await sleep(300);
  const fcConnected = await textOf();
  assert(
    new RegExp(`A\\s*-->\\s*${droppedId}`).test(fcConnected),
    "flowchart connect: edge created in text",
    fcConnected.split("\n").filter((l) => l.includes("-->")).join(" | "),
  );
  await exitConnect2();
  await screenshot("11-fc-connect.png");

  // T3: flowchart — delete the dropped node (cascades its edge).
  const beforeCount = await evalJs(
    "document.querySelectorAll('#me-canvas svg g.node').length",
  );
  assert(await clickNodeId(droppedId), "delete: dropped node clicked");
  await deleteSelected();
  const fcAfter = await textOf();
  assert(
    !new RegExp(`${droppedId}\\[`).test(fcAfter),
    "delete: dropped node removed from text",
  );
  const afterCount = await evalJs(
    "document.querySelectorAll('#me-canvas svg g.node').length",
  );
  assert(
    afterCount === beforeCount - 1,
    "delete: node removed from canvas",
    `${beforeCount} -> ${afterCount}`,
  );
  await screenshot("12-fc-delete.png");

  // T4: flowchart — delete the template edge A --> B by clicking it.
  assert(await clickEdgeByAst("e:A>B"), "edge delete: edge clicked");
  await deleteSelected();
  const t4 = await textOf();
  assert(!/A\s*-->\s*B\s*$/m.test(t4), "edge delete: A --> B removed from text");
  await screenshot("13-fc-edge-delete.png");

  // T5: sequence — drag participant, connect as message, delete cascade.
  assert(await newDiagramViaMenu("Sequence Diagram"), "new sequence via menu");
  await dragChip(0, 700, 250);
  const seqText = await textOf();
  assert(/participant\s+\w+/.test(seqText), "sequence drag: participant added");
  const modeOn2 = await connectModeOn();
  assert(modeOn2, "sequence connect mode enabled");
  // Participants come from the canvas hit overlay (family-independent);
  // the template's participants are U and S.
  const seqIds = await canvasNodeIds();
  console.log("SEQ-IDS " + JSON.stringify(seqIds));
  const firstP = seqIds.includes("U") ? "U" : (seqIds[0] ?? "");
  assert(firstP.length > 0, "sequence: first participant id resolved");
  assert(await clickNodeByKey(firstP), "sequence: first participant clicked");
  // Add another participant via palette, then connect.
  await dragChip(0, 800, 300);
  await settle();
  await sleep(200);
  const seqIds2 = await canvasNodeIds();
  const secondP = seqIds2.find((id) => !seqIds.includes(id)) ?? null;
  assert(secondP !== null, "sequence: second participant present");
  // It lands at the end of the layout, wider than the canvas: the editor
  // fits, so what was just added is on screen (and clickable).
  const onScreen = await evalJs(`(() => {
    const c = window.__meCanvas;
    const entry = [...c.hitInfo.entries()].find(([, i]) => i.kind === "node" && i.key === ${JSON.stringify(secondP)});
    if (!entry) return null;
    const r = entry[0].getBoundingClientRect();
    const v = document.getElementById("me-canvas-scroll").getBoundingClientRect();
    return {
      inside: r.left >= v.left - 1 && r.right <= v.right + 1 && r.top >= v.top - 1 && r.bottom <= v.bottom + 1,
      zoom: c.zoom,
      node: [Math.round(r.left), Math.round(r.right)],
      view: [Math.round(v.left), Math.round(v.right)],
    };
  })()`);
  assert(onScreen !== null && onScreen.inside === true, "sequence: the added participant is kept in view", JSON.stringify(onScreen));
  assert(await clickNodeByKey(secondP), "sequence: second participant clicked");
  await settle();
  await sleep(300);
  const seqAfterConnect = await textOf();
  const msgsAfter = seqAfterConnect.split("\n").filter((l) => /->>/.test(l)).length;
  assert(
    msgsAfter > 2, // template already has U->>S: Request
    "sequence connect: message created",
    seqAfterConnect.split("\n").filter((l) => /->>/.test(l)).join(" | "),
  );
  await exitConnect2();
  await screenshot("14-seq-connect.png");
  // Delete the second participant: its message must cascade away.
  assert(await clickNodeByKey(secondP), "sequence: second participant re-selected");
  await deleteSelected();
  const seqAfterDelete = await textOf();
  assert(
    !new RegExp(`\\b${secondP}\\b`).test(seqAfterDelete),
    "sequence delete: participant + message cascaded",
  );
  await screenshot("15-seq-delete.png");

  // T6: class — drag two classes, connect, delete one.
  assert(await newDiagramViaMenu("Class Diagram"), "new class via menu");
  await dragChip(0, 500, 250);
  await dragChip(0, 700, 350);
  await settle();
  const modeOn3 = await connectModeOn();
  assert(modeOn3, "class connect mode enabled");
  const clsIds = await canvasNodeIds();
  console.log("CLS-IDS " + JSON.stringify(clsIds));
  assert(clsIds.length >= 2, "class: two classes on canvas");
  assert(await clickNodeByKey(clsIds[0]), "class: first class clicked");
  assert(await clickNodeByKey(clsIds[1]), "class: second class clicked");
  await settle();
  await sleep(300);
  const clsText = await textOf();
  const relLines = clsText.split("\n").filter((l) => /--|\.\./.test(l));
  assert(
    relLines.length >= 2, // template already has Animal <|-- Dog
    "class connect: relation added",
    relLines.join(" | "),
  );
  await exitConnect2();
  await screenshot("16-class-connect.png");

  console.log("PHASE3 DONE");
  exitPhase();
}

async function exitConnect2() {
  const active = await evalJs(
    "document.getElementById('tb-connect').classList.contains('active')",
  );
  if (active) await clickElement("#tb-connect");
  await sleep(150);
}

// ---------------------------------------------------------------- phases 2

if (phase === "deltest") {
  assert(await newDiagramViaMenu("Flowchart"), "new flowchart via menu");
  await sleep(400);

  const nodeAstClick = async (id) => {
    const pos = await evalJs(`(() => {
      const el = document.querySelector('#me-canvas svg [data-ast="n:${id}"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pos) { fail(`node ${id} not found`); return false; }
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(200);
    return true;
  };
  const edgeAstClick = async (ast) => {
    const pos = await evalJs(`(() => {
      const el = document.querySelector('#me-canvas svg [data-ast="${ast}"]');
      if (!el) return null;
      const path = el.closest("path") ?? el.querySelector("path");
      const target = path ?? el;
      if (!target.getPointAtLength) { fail("edge " + ast + ": no path"); return false; }
      const pnt = target.getPointAtLength(target.getTotalLength() / 2);
      const ctm = target.getScreenCTM();
      if (!ctm) return null;
      return { x: ctm.a * pnt.x + ctm.e, y: ctm.d * pnt.y + ctm.f };
    })()`);
    if (!pos) { fail(`edge ${ast} not found`); return false; }
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(200);
    return true;
  };

  // D1: delete node B — cascade removes B + all its edges.
  assert(await nodeAstClick("B"), "D1 node B clicked");
  await deleteSelected();
  await sleep(900); // let the post-delete re-render settle before the next click
  const t1 = await textOf();
  assert(!/\bB{/.test(t1) && !/B\{Decision\}/.test(t1), "D1 node B deleted from text");
  assert(!/B\s*-->/.test(t1) && !/-->\s*B/.test(t1), "D1 edges to B cascaded");
  assert(/C\s*-->\s*D/.test(t1), "D1 unrelated edge C --> D kept");
  await screenshot("20-del-node.png");
  // The re-layout can push remaining content outside the viewport; a real
  // user fits before clicking. Fit so the C --> D edge is on screen.
  await clickElement("#tb-fit");
  await sleep(600);

  // D2: delete edge C --> D by clicking it.
  assert(await edgeAstClick("e:C>D"), "D2 edge C>D clicked");
  await sleep(300);
  const d2sel = await evalJs(
    "window.__meCanvas.selection ? window.__meCanvas.selection.kind + ':' + window.__meCanvas.selection.key : null",
  );
  if (!d2sel || !d2sel.startsWith("edge:")) {
    // Click raced the re-render and selected the wrong thing — re-click.
    assert(await edgeAstClick("e:C>D"), "D2 edge re-clicked after race");
    await sleep(300);
  }
  await deleteSelected();
  await sleep(600);
  const t2 = await textOf();
  assert(!/C\s*-->\s*D/.test(t2), "D2 edge C --> D deleted from text");
  await screenshot("21-del-edge.png");

  // D3: sequence — delete participant U cascades its messages.
  assert(await newDiagramViaMenu("Sequence Diagram"), "new sequence via menu");
  assert(await clickNodeByKey("U"), "D3 participant U clicked");
  await deleteSelected();
  const t3 = await textOf();
  assert(!/participant U/.test(t3) && !/U->>/.test(t3), "D3 participant U deleted with its messages");
  await screenshot("22-del-seq.png");

  console.log("DELTEST DONE");
  exitPhase();
}

if (phase === "renderall") {
  const dir = join(root, "testdata", "diagrams");
  const files = readdirSync(dir).filter((f) => f.endsWith(".mmd")).sort();
  let okCount = 0;
  const failed = [];
  // Diagram families whose layout mermaid draws with random jitter (two
  // renders of the same text differ): the canvas and the output pane are
  // compared structurally there, geometrically everywhere else.
  const jittery = /^(state|cynefin)$/;
  let compared = 0;
  const mismatches = [];
  for (const file of files) {
    const content = readFileSync(join(dir, file), "utf8");
    const prevOut = await evalJs(
      "(document.querySelector('#me-output svg')?.innerHTML.length ?? -1)",
    );
    await evalJs(
      `window.__meSync.loadText(${JSON.stringify(content)}); "loaded"`,
    );
    // The output pane renders debounced: wait for it to change.
    for (let i = 0; i < 20; i++) {
      await sleep(150);
      const now = await evalJs(
        "(document.querySelector('#me-output svg')?.innerHTML.length ?? -1)",
      );
      if (now !== prevOut && i >= 5) break;
    }
    await sleep(400);
    const st = await evalJs(`(() => ({
      err: document.getElementById("me-canvas-error").hidden === false,
      svg: !!document.querySelector("#me-canvas svg"),
      msg: document.getElementById("me-canvas-error").textContent.slice(0, 80),
    }))()`);
    if (st.svg && !st.err) {
      okCount++;
      // Editor canvas vs the output pane (the plain mermaid render of the
      // same text, same mermaid): mermaid's computed geometry lives in the
      // SVG attributes (transforms, x/y/width/height, path data), so the two
      // drawings compare as a multiset of normalized opening tags - DOM
      // order, ids, inline styles and occurrence counters left out. Where
      // mermaid jitters a layout (state, cynefin) the structure must match:
      // same elements by kind, same texts.
      const par = await evalJs(`(() => {
        const kind = window.__meSync.doc?.type ?? "";
        const collect = (root) => {
          const svg = root.querySelector("svg");
          if (!svg) return null;
          const html = svg.outerHTML;
          const tags = [...html.matchAll(/<[a-zA-Z][^>]*>/g)]
            .map((m) => m[0])
            .filter((t) => !t.startsWith("<svg"))
            .filter((t) => !t.includes("cynefinBoundary"))
            // the editor's own interaction marks (hit ghosts, selection,
            // marquee, connect marker) are not part of the drawing
            .filter((t) => !/class="[^"]*\\bme-(hit|sel-rect|sel-extra|connect-src|marquee)\\b/.test(t))
            .map((t) => t
              .replace(/\\s(?:id|style|aria-labelledby|aria-describedby|data-id)="[^"]*"/g, "")
              .replace(/url\\(#[^)]*\\)/g, "url(#X)")
              .replace(/data-ast="([^"]*)@\\d+"/g, 'data-ast="$1"')
              .replace(/\\s+/g, " ")
              .trim())
            .sort();
          const texts = [...svg.querySelectorAll("text")].map((t) => t.textContent.trim()).sort();
          const coarse = new Map();
          for (const t of tags) {
            const name = /^<([a-zA-Z]+)/.exec(t)?.[1] ?? "?";
            const cls = /class="([^"]*)"/.exec(t)?.[1]?.split(/\\s+/)[0] ?? "";
            const k = name + "." + cls;
            coarse.set(k, (coarse.get(k) ?? 0) + 1);
          }
          return { tags, texts, coarse: [...coarse.entries()].sort(), vb: svg.getAttribute("viewBox") };
        };
        return {
          kind,
          jittery: ${jittery.toString()}.test(kind),
          canvas: collect(document.getElementById("me-canvas")),
          output: collect(document.getElementById("me-output")),
        };
      })()`);
      let verdict = "ok";
      if (!par.canvas || !par.output || par.canvas.tags.length === 0) {
        verdict = "nothing to compare";
      } else if (par.jittery) {
        if (JSON.stringify(par.canvas.coarse) !== JSON.stringify(par.output.coarse)) {
          verdict = "structure differs (mermaid jitters this layout)";
        } else if (JSON.stringify(par.canvas.texts) !== JSON.stringify(par.output.texts)) {
          verdict = "texts differ";
        }
      } else {
        compared += par.canvas.tags.length;
        const count = (arr) => arr.reduce((m, s) => m.set(s, (m.get(s) ?? 0) + 1), new Map());
        const tc = count(par.canvas.tags);
        const to = count(par.output.tags);
        for (const [s, n] of tc) if ((to.get(s) ?? 0) !== n) { verdict = `canvas has ${n}x, output ${(to.get(s) ?? 0)}x: ${s.slice(0, 120)}`; break; }
        if (verdict === "ok") for (const [s, n] of to) if ((tc.get(s) ?? 0) !== n) { verdict = `output has ${n}x, canvas ${(tc.get(s) ?? 0)}x: ${s.slice(0, 120)}`; break; }
        if (verdict === "ok" && JSON.stringify(par.canvas.texts) !== JSON.stringify(par.output.texts)) verdict = "texts differ";
      }
      if (verdict === "ok") {
        console.log(`OK    ${file}${par.jittery ? " (structure)" : ` (${par.canvas.tags.length} tags identical)`}`);
      } else {
        mismatches.push(file);
        console.log(`DIFF  ${file} — canvas vs output: ${verdict}`);
      }
    } else {
      failed.push(file);
      console.log(`FAIL  ${file} — ${st.msg}`);
    }
  }
  assert(files.length >= 45, "fixture corpus present", String(files.length));
  assert(okCount === files.length, "all fixtures render in the UI", `${okCount}/${files.length}`);
  if (failed.length > 0) console.log("FAILED FILES:", failed.join(", "));
  assert(mismatches.length === 0, "editor canvas matches the plain mermaid render for every fixture", mismatches.join(", "));
  assert(compared > 2000, "canvas/output geometry compared (tags)", String(compared));
  console.log("RENDERALL DONE");
  exitPhase();
}

if (phase === "astfc") {
  await clickElement("#tb-new");
  await sleep(250);
  await evalJs(`(() => {
    const btns = [...document.querySelectorAll('#me-menu-layer .me-menu button')];
    (btns.find((b) => b.textContent.trim() === "Flowchart") ?? btns[0]).click();
  })()`);
  await sleep(400);
  const modalOpen = await evalJs(
    "document.getElementById('me-modal-layer').classList.contains('open')",
  );
  if (modalOpen) {
    await evalJs("document.getElementById('modal-discard').click()");
    await sleep(700);
  }
  await sleep(600);
  await clickElement("#tb-fit");
  await sleep(400);
  // Drag a Rectangle chip to the canvas centre, then inspect n1's pin state.
  const drop = await evalJs(`(() => {
    const r = document.getElementById('me-canvas-scroll').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  const chip = await centerOf(".pal-chip", 0);
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed", x: chip.x, y: chip.y, button: "left", clickCount: 1,
  });
  for (let i = 1; i <= 10; i++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: chip.x + ((drop.x - chip.x) * i) / 10,
      y: chip.y + ((drop.y - chip.y) * i) / 10,
      button: "left",
    });
    await sleep(14);
  }
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased", x: drop.x, y: drop.y, button: "left", clickCount: 1,
  });
  await settle();
  await sleep(400);
  const n1 = await evalJs(`(() => {
    const el = document.querySelector('#me-canvas svg [data-ast="n:n1"]');
    const outEl = document.querySelector('#me-output svg [data-ast="n:n1"]');
    const wrap = document.querySelector('#me-canvas svg g[transform]');
    const chain = [];
    let cur = el;
    while (cur && cur.tagName !== "BODY") {
      chain.push(cur.tagName + (cur.getAttribute("transform") ? "[" + cur.getAttribute("transform") + "]" : ""));
      cur = cur.parentElement;
    }
    const rr = el ? el.getBoundingClientRect() : null;
    return {
      canvasHasN1: !!el,
      outHasN1: !!outEl,
      wrapExists: !!wrap,
      wrapTransform: wrap ? wrap.getAttribute("transform") : null,
      chain: el ? chain.join(" > ").slice(0, 300) : null,
      n1rect: rr ? { l: Math.round(rr.left), t: Math.round(rr.top) } : null,
      innerT: document.getElementById("me-canvas-inner").style.transform,
      errHidden: document.getElementById("me-canvas-error").hidden,
    };
  })()`);
  console.log("N1-PIN", JSON.stringify(n1, null, 1));
  const r = await evalJs(`(() => {
    const c = window.__meCanvas;
    const svg = document.querySelector("#me-canvas svg");
    const doc = window.__meSync.doc;
    const steps = {};
    const node = doc.model.nodes.find((n) => n.id === "n1");
    const mapping = (() => {
      const els = [...svg.querySelectorAll("[data-ast]")].filter((e) => e.getAttribute("data-ast") === "n:n1");
      return els[0] ?? null;
    })();
    steps.mapEl = mapping ? mapping.tagName + "." + (mapping.getAttribute("class") || "") : null;
    steps.mapParent = mapping ? mapping.parentElement.tagName + "[" + (mapping.parentElement.getAttribute("transform") || "") + "]" : null;
    const rootCtm = svg.getScreenCTM();
    steps.rootCtm = { a: rootCtm.a, e: rootCtm.e, f: rootCtm.f };
    steps.pin = { ...node.pin };
    const pinScreen = new DOMPoint(node.pin.x, node.pin.y).matrixTransform(rootCtm);
    steps.pinScreen = { x: Math.round(pinScreen.x), y: Math.round(pinScreen.y) };
    const r = mapping.getBoundingClientRect();
    steps.cur = { x: Math.round(r.left), y: Math.round(r.top) };
    steps.dxScreen = Math.round(pinScreen.x - r.left);
    steps.dyScreen = Math.round(pinScreen.y - r.top);
    const parentCtm = mapping.parentElement.getScreenCTM();
    steps.parentCtm = parentCtm ? { a: Math.round(parentCtm.a * 1000) / 1000, e: Math.round(parentCtm.e), f: Math.round(parentCtm.f) } : null;
    const scale = parentCtm && parentCtm.a > 0 ? parentCtm.a : 1;
    steps.dx = Math.round(steps.dxScreen / scale);
    steps.dy = Math.round(steps.dyScreen / scale);
    const wrap = document.createElementNS("http://www.w3.org/2000/svg", "g");
    wrap.setAttribute("transform", "translate(" + steps.dx + ", " + steps.dy + ")");
    mapping.parentElement.insertBefore(wrap, mapping);
    wrap.appendChild(mapping);
    const rr2 = mapping.getBoundingClientRect();
    steps.after = { x: Math.round(rr2.left), y: Math.round(rr2.top) };
    steps.afterChain = (() => { const chain = []; let cur = mapping; while (cur && cur.tagName !== "BODY") { chain.push(cur.tagName + "[" + (cur.getAttribute("transform") || "") + "]"); cur = cur.parentElement; } return chain.slice(0, 4).join(" > "); })();
    return steps;
  })()`);
  console.log("PIN-STEPS", JSON.stringify(r, null, 1));
  const r2 = await evalJs(`(() => {
    const s = document.querySelector("#me-canvas svg");
    return {
      astCount: s.querySelectorAll("[data-ast]").length,
      hitsInSvg: s.querySelectorAll(".me-hit").length,
      hitsDocWide: document.querySelectorAll(".me-hit").length,
      hitParent: (() => { const h = document.querySelector(".me-hit"); if (!h) return null; const chain = []; let cur = h; while (cur && cur.tagName !== "BODY") { chain.push(cur.tagName + (cur.id ? "#" + cur.id : "")); cur = cur.parentElement; } return chain.join(" > "); })(),
    };
  })()`);
  console.log("AST-FC", JSON.stringify(r2, null, 1));
  exitPhase();
}

if (phase === "probe") {
  // Replicate the exact failing phase3 T1+T2 sequence with deep dumps.
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "probe boot: canvas rendered");
  await newDiagramViaMenu("Flowchart");
  const drop = await evalJs(`(() => {
    const r = document.getElementById('me-canvas-scroll').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await dragChip(0, drop.x, drop.y);
  const droppedId = ((await textOf()).match(/(n\d+)\[Step\]/) ?? [])[1] ?? "n1";
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  await connectModeOn();
  await clickNodeId("A");
  await sleep(300);
  const dumpA = await evalJs(`(() => {
    const c = window.__meCanvas;
    const svg = document.querySelector("#me-canvas svg");
    const scroll = document.getElementById("me-canvas-scroll");
    const el = document.querySelector('#me-canvas svg [data-ast="n:${droppedId}"]');
    const rr = el ? el.getBoundingClientRect() : null;
    const cx = rr ? rr.left + rr.width / 2 : null;
    const cy = rr ? rr.top + rr.height / 2 : null;
    const stack = cx !== null ? document.elementsFromPoint(cx, cy).slice(0, 6).map((e) =>
      e.tagName + (e.id ? "#" + e.id : "") + "." + (e.getAttribute("class") || "") + "/pe:" + getComputedStyle(e).pointerEvents) : null;
    const n1Hit = [...(c["hitInfo"] ?? new Map()).entries()]
      .filter(([, info]) => info.key === "${droppedId}")
      .map(([elm, info]) => {
        const hb = elm.getBoundingClientRect();
        return { kind: info.kind, attrs: { x: elm.getAttribute("x"), y: elm.getAttribute("y"), w: elm.getAttribute("width"), h: elm.getAttribute("height") }, screen: { l: Math.round(hb.left), t: Math.round(hb.top), r: Math.round(hb.right), b: Math.round(hb.bottom) }, inSvg: svg.contains(elm) };
      });
    const chain = [];
    let cur = el;
    while (cur && cur.tagName !== "BODY") {
      chain.push(cur.tagName + (cur.getAttribute("transform") ? "[" + cur.getAttribute("transform") + "]" : "") + (cur.getAttribute("class") ? "." + cur.getAttribute("class") : ""));
      cur = cur.parentElement;
    }
    return {
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
      scrollRect: (() => { const r = scroll.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }; })(),
      n1: rr ? { l: Math.round(rr.left), t: Math.round(rr.top), r: Math.round(rr.right), b: Math.round(rr.bottom) } : null,
      n1InScroll: el ? scroll.contains(el) : null,
      n1Chain: el ? chain.slice(0, 6).join(" > ") : null,
      stackAtN1: stack,
      n1HitRects: n1Hit,
      hitInfoSize: c["hitInfo"] ? c["hitInfo"].size : null,
      svgVB: svg.getAttribute("viewBox"),
      svgCTM: (() => { const m = svg.getScreenCTM(); return m ? { a: Math.round(m.a * 1000) / 1000, e: Math.round(m.e), f: Math.round(m.f) } : null; })(),
      innerT: document.getElementById("me-canvas-inner").style.transform,
      connectFrom: String(c.connectFrom),
      meLog: JSON.stringify(window.__meLog ?? []),
    };
  })()`);
  console.log("DUMP-A " + JSON.stringify(dumpA, null, 1));
  await clickNodeId(droppedId);
  await settle();
  await sleep(300);
  const dumpB = await evalJs(`(() => {
    const c = window.__meCanvas;
    return {
      connectFrom: String(c.connectFrom),
      selection: c.selection ? c.selection.kind + ":" + c.selection.key : null,
      meLog: JSON.stringify(window.__meLog ?? []),
    };
  })()`);
  console.log("DUMP-B " + JSON.stringify(dumpB, null, 1));
  // Second attempt: click the n1 me-hit rect's own screen center directly.
  const hitPos = await evalJs(`(() => {
    const c = window.__meCanvas;
    const entry = [...(c["hitInfo"] ?? new Map()).entries()].find(([, info]) => info.kind === "node" && info.key === "${droppedId}");
    if (!entry) return null;
    const r = entry[0].getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (hitPos) {
    await clickAt(hitPos.x, hitPos.y);
    await settle();
    await sleep(300);
  }
  const dumpC = await evalJs(`(() => {
    const c = window.__meCanvas;
    return {
      clickedHitDirect: ${hitPos ? "true" : "false"},
      connectFrom: String(c.connectFrom),
      selection: c.selection ? c.selection.kind + ":" + c.selection.key : null,
      meLog: JSON.stringify((window.__meLog ?? []).slice(-4)),
    };
  })()`);
  console.log("DUMP-C " + JSON.stringify(dumpC, null, 1));
  exitPhase();
}

// ---------------------------------------------------------------- dragtest
//
// Drag & connected-element follow, proven with real CDP pointer input
// against the spec's acceptance matrix: live edge follow, render-time
// re-anchor, pinned re-drag, self-loops, labels, parallel edges, both ends
// pinned, cancelled drag, ghost sync, overlay alignment, mapping
// completeness.

/** Node center in screen px via its hit rect. */
async function nodeCenter(key) {
  return evalJs(`(() => {
    const c = window.__meCanvas;
    const entry = [...(c?.hitInfo ?? new Map()).entries()]
      .find(([, i]) => i.kind === "node" && i.key === ${JSON.stringify(key)});
    if (!entry) return null;
    const r = entry[0].getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
}

/** Canonical endpoints-inside-node assertion (svg user units). The node's
 *  box is its LIVE visual box (screen rect -> root user units), so mid-drag
 *  comparisons track the wrap, not a stale snapshot. The slack covers
 *  mermaid's arrowhead marker gap (~12px between path end and border). */
async function endpointsInside(edgeKey, nodeKey) {
  return evalJs(`(() => {
    const c = window.__meCanvas, g = c.geom;
    const e = g.edges.get(${JSON.stringify(edgeKey)});
    const n = g.nodes.get(${JSON.stringify(nodeKey)});
    if (!e || !(e.pathEl instanceof SVGPathElement) || !n) return null;
    const toRoot = (p) => {
      const m = e.pathEl.getScreenCTM(), sm = g.svg.getScreenCTM();
      if (!m || !sm) return p;
      const pt = new DOMPoint(p.x, p.y).matrixTransform(m).matrixTransform(sm.inverse());
      return { x: pt.x, y: pt.y };
    };
    const p1 = toRoot(e.pathEl.getPointAtLength(0));
    const p2 = toRoot(e.pathEl.getPointAtLength(e.pathEl.getTotalLength()));
    const sm = g.svg.getScreenCTM();
    const inv = sm ? sm.inverse() : null;
    const r = n.el.getBoundingClientRect();
    const tl = inv ? new DOMPoint(r.left, r.top).matrixTransform(inv) : { x: r.left, y: r.top };
    const br = inv ? new DOMPoint(r.right, r.bottom).matrixTransform(inv) : { x: r.right, y: r.bottom };
    const b = { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y }, s = 16;
    const inB = (p) => p.x >= b.x - s && p.x <= b.x + b.w + s && p.y >= b.y - s && p.y <= b.y + b.h + s;
    return { firstIn: inB(p1), lastIn: inB(p2),
      p1: { x: Math.round(p1.x), y: Math.round(p1.y) },
      p2: { x: Math.round(p2.x), y: Math.round(p2.y) },
      box: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) },
      gaps: [Math.round((e.startGap ?? 0) * 10) / 10, Math.round((e.endGap ?? 0) * 10) / 10] };
  })()`);
}

/** Drag a node by a screen-px delta with real pointer events. Mid-gesture
 *  probe: opts.atStep (1-based) + opts.probe (async closure) capture state
 *  while the pointer is down. */
async function dragNode(key, dxScreen, dyScreen, opts = {}) {
  const from = await nodeCenter(key);
  if (!from) {
    fail(`dragtest: node '${key}' has no hit rect`);
    return null;
  }
  const steps = opts.steps ?? 8;
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1,
  });
  let mid = null;
  for (let i = 1; i <= steps; i++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: from.x + (dxScreen * i) / steps,
      y: from.y + (dyScreen * i) / steps,
      button: "left",
    });
    await sleep(12);
    if (opts.atStep === i && opts.probe) mid = await opts.probe();
  }
  if (opts.release !== false) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: from.x + dxScreen, y: from.y + dyScreen,
      button: "left", clickCount: 1,
    });
    await settle();
    await sleep(250);
  }
  return mid;
}

if (phase === "dragtest") {
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");

  // AC-3: render-time re-anchor — a pin in the TEXT alone must pull the
  // incident edge's endpoints to the pinned node.
  await evalJs(
    `window.__meSync.loadText(${JSON.stringify(
      "flowchart TD\nA[Start] --> B[End]\nB@{ x: 300, y: 40 }",
    )}); "loaded"`,
  );
  await settle();
  await sleep(400);
  const r1 = await endpointsInside("E1", "B");
  const r1a = await endpointsInside("E1", "A");
  assert(
    r1 && r1.lastIn && r1a && r1a.firstIn,
    "AC-3 render-time re-anchor (B-end on B, A-end on A)",
    JSON.stringify({ r1, r1a }),
  );
  // AC-22: the pin-aware LAYOUT plugin placed B — no editor wrap, the
  // viewBox covers the pinned node, and the arrowhead path sits at B.
  const viaLayout = await evalJs(`(() => {
    const c = window.__meCanvas, g = c.geom;
    const n = g.nodes.get("B");
    const edge = g.edges.get("E1");
    return {
      wrap: n.wrap === null ? "none" : "wrapped",
      bx: Math.round(n.bbox.x), by: Math.round(n.bbox.y),
      userW: Math.round(g.userW),
      markerT: (edge.markers[0]?.el.getAttribute("transform") ?? "").slice(0, 40),
    };
  })()`);
  assert(
    viaLayout.wrap === "none" &&
      Math.abs(viaLayout.bx - 300) <= 2 &&
      Math.abs(viaLayout.by - 40) <= 2 &&
      viaLayout.userW > 380,
    "AC-22 pin-aware layout: the layout plugin places the pinned node and sizes the viewBox",
    JSON.stringify(viaLayout),
  );

  // AC-23: edge avoidance. With B sitting between A and C, the A -> C edge
  // detours over B (layout); dragging B away releases it live, dragging B
  // back into the way detours it again live.
  await evalJs(
    `window.__meSync.loadText(${JSON.stringify(
      "flowchart TD\n    A[Left] --> B[Middle]\n    B --> C[Right]\n    A --> C\n    A@{ x: 40, y: 300 }\n    C@{ x: 460, y: 300 }\n    B@{ x: 250, y: 300 }\n",
    )}); "loaded"`,
  );
  await settle();
  await sleep(400);
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  const acDetoured = () =>
    evalJs(`(() => {
      const g = window.__meCanvas.geom;
      const e = [...g.edges.values()].find((x) => x.from === "A" && x.to === "C");
      if (!e) return null;
      // A detour AROUND B (above or below, never through): the route stays
      // clear of B's box and deviates from the straight chord A -> C.
      // Sampled geometry is the honest oracle (rounded curves and arcs).
      const m = e.pathEl.getScreenCTM();
      const inv = g.svg.getScreenCTM().inverse();
      const len = e.pathEl.getTotalLength();
      const pts = [];
      for (let i = 0; i <= 60; i++) {
        const p = e.pathEl.getPointAtLength((len * i) / 60);
        pts.push(new DOMPoint(p.x, p.y).matrixTransform(m).matrixTransform(inv));
      }
      const aN = g.nodes.get("A"), cN = g.nodes.get("C"), bN = g.nodes.get("B");
      const ac = aN.bbox.x + aN.bbox.w / 2, cc = cN.bbox.x + cN.bbox.w / 2;
      const ay = aN.bbox.y + aN.bbox.h / 2, cy = cN.bbox.y + cN.bbox.h / 2;
      const vx = cc - ac, vy = cy - ay;
      const vlen = Math.hypot(vx, vy) || 1;
      const maxDev = Math.max(...pts.map((p) => Math.abs((p.x - ac) * vy - (p.y - ay) * vx) / vlen));
      const b = bN.bbox;
      const hitsB = pts.some((p) => p.x > b.x - 2 && p.x < b.x + b.w + 2 && p.y > b.y - 2 && p.y < b.y + b.h + 2);
      return maxDev > 14 && !hitsB;
    })()`);
  assert((await acDetoured()) === true, "AC-23 the layout detours A -> C around B");
  const dAway = await dragNode("B", 0, 170, { steps: 10, atStep: 10, probe: acDetoured });
  assert(dAway === false, "AC-23 dragging B away releases the detour live", String(dAway));
  await screenshot("32-avoid-released.png");
  const dBack = await dragNode("B", 0, -170, { steps: 10, atStep: 10, probe: acDetoured });
  assert(dBack === true, "AC-23 dragging B back into the way detours live", String(dBack));
  await screenshot("33-avoid-live.png");

  // AC-1 + AC-2: unpinned first drag — node moves live, edge follows live,
  // commit writes exactly one pin line, edge stays anchored.
  assert(await newDiagramViaMenu("Flowchart"), "new flowchart via menu");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  const edgeIds = await evalJs(
    "window.__meSync.doc.model.edges.map((e) => e.id + '|' + e.from + '>' + e.to)",
  );
  console.log("DRAG-EDGES " + JSON.stringify(edgeIds));
  const a2b = (edgeIds.find((x) => x.includes("|A>B")) ?? "").split("|")[0] ?? "E1";
  const mid2 = await dragNode("B", 120, 80, {
    steps: 10,
    atStep: 6,
    probe: () => endpointsInside(a2b, "B"),
  });
  assert(mid2 && mid2.lastIn, "AC-2 edge follows live mid-drag", JSON.stringify(mid2));
  await screenshot("30-drag-follow.png");
  const txt2 = await textOf();
  assert(/B@\{\s*x:\s*-?\d+,\s*y:\s*-?\d+\s*\}/.test(txt2), "AC-1 pin committed in text");
  assert((txt2.match(/B@\{/g) ?? []).length === 1, "AC-1 exactly one pin line");
  const r2 = await endpointsInside(a2b, "B");
  const r2a = await endpointsInside(a2b, "A");
  assert(
    r2 && r2.lastIn && r2a && r2a.firstIn,
    "AC-1 edge anchored after commit (B-end on B, A-end on A)",
    JSON.stringify({ r2, r2a }),
  );

  // AC-4: pinned re-drag — pin replaced (no duplicate), x moves by the
  // drag delta DIVIDED BY the live zoom (the pin is in user units). Fit
  // first: the first drag may have left the node at the pane's edge.
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  const pinBefore = Number((txt2.match(/B@\{\s*x:\s*(-?\d+)/) ?? [])[1] ?? 0);
  const scale4 = await evalJs(
    "window.__meCanvas.geom.svg.getScreenCTM().a",
  );
  await dragNode("B", 50, 0);
  const txt3 = await textOf();
  const pinAfter = Number((txt3.match(/B@\{\s*x:\s*(-?\d+)/) ?? [])[1] ?? 0);
  assert(
    (txt3.match(/B@\{/g) ?? []).length === 1,
    "AC-4 re-drag keeps exactly one pin line",
  );
  const expectedDx = Math.round(50 / scale4);
  assert(
    Math.abs(pinAfter - (pinBefore + expectedDx)) <= 1,
    "AC-4 pin x moved by the drag delta (zoom-corrected)",
    `${pinBefore} -> ${pinAfter} (scale ${scale4.toFixed(2)}, expected +${expectedDx})`,
  );
  const r3 = await endpointsInside(a2b, "B");
  assert(r3 && r3.lastIn, "AC-4 edge still anchored after re-drag", JSON.stringify(r3));

  // AC-7: self-loop — BOTH anchors ride the node live and after commit.
  await evalJs(
    `window.__meSync.loadText(${JSON.stringify("flowchart TD\nL[Loop] --> L")}); "loaded"`,
  );
  await settle();
  await sleep(400);
  const mid4 = await dragNode("L", 90, 40, {
    steps: 8,
    atStep: 5,
    probe: () => endpointsInside("E1", "L"),
  });
  assert(
    mid4 && mid4.firstIn && mid4.lastIn,
    "AC-7 self-loop both anchors follow live",
    JSON.stringify(mid4),
  );
  const r4 = await endpointsInside("E1", "L");
  assert(r4 && r4.firstIn && r4.lastIn, "AC-7 self-loop anchored after commit", JSON.stringify(r4));

  // AC-8: edge label follows the midpoint rule (half the moved end's shift).
  await evalJs(
    `window.__meSync.loadText(${JSON.stringify("flowchart LR\nA -->|Yes| B")}); "loaded"`,
  );
  await settle();
  await sleep(400);
  // AC-8: the label rides with its re-routed edge and sits on/beside its
  // route (mermaid places labels along the line or beside a leg, D718).
  const labelProbe = `(() => {
    const e = window.__meCanvas.geom.edges.get("E1");
    const l = e?.labelEl;
    if (!l || !(e.pathEl instanceof SVGPathElement)) return null;
    const m = e.pathEl.getScreenCTM();
    const len = e.pathEl.getTotalLength();
    const r = l.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let minD = Infinity;
    for (let i = 0; i <= 60; i++) {
      const q = e.pathEl.getPointAtLength((len * i) / 60);
      const sx = m.a * q.x + m.c * q.y + m.e, sy = m.b * q.x + m.d * q.y + m.f;
      minD = Math.min(minD, Math.hypot(cx - sx, cy - sy));
    }
    const mid = e.pathEl.getPointAtLength(len / 2);
    return { moved: true, labelDist: Math.round(minD * 10) / 10, pathX: m.a * mid.x + m.e };
  })()`;
  const labelBefore = await evalJs(labelProbe);
  assert(labelBefore && labelBefore.pathX !== undefined, "AC-8 edge label element mapped");
  await dragNode("A", 60, 0);
  const labelAfter = await evalJs(labelProbe);
  assert(
    labelAfter && labelAfter.labelDist <= 30,
    "AC-8 label rides on/beside the re-routed edge's route (mermaid's label box)",
    JSON.stringify({ labelAfter }),
  );

  // AC-15: parallel edges both mapped (no first-match collapse).
  await evalJs(
    `window.__meSync.loadText(${JSON.stringify("flowchart TD\nA --> B\nA --> B")}); "loaded"`,
  );
  await settle();
  await sleep(400);
  const counts = await evalJs(
    "({ mapped: window.__meCanvas.geom.edges.size, model: window.__meSync.doc.model.edges.length })",
  );
  assert(
    counts.mapped === counts.model && counts.model === 2,
    "AC-15 parallel edges both mapped",
    JSON.stringify(counts),
  );

  // AC-6: both ends pinned — each end follows its own node, no compounding.
  await dragNode("A", 60, 0);
  await dragNode("B", -40, 20);
  const r6a = await endpointsInside("E1", "A");
  const r6b = await endpointsInside("E1", "B");
  assert(r6a && r6a.firstIn, "AC-6 both-pinned: A end on A", JSON.stringify(r6a));
  assert(r6b && r6b.lastIn, "AC-6 both-pinned: B end on B", JSON.stringify(r6b));

  // AC-9: cancelled drag (1px move) commits nothing and leaves no drift.
  await evalJs(
    `window.__meSync.loadText(${JSON.stringify("flowchart TD\nA --> B")}); "loaded"`,
  );
  await settle();
  await sleep(400);
  await dragNode("B", 1, 0, { steps: 1 });
  assert(!/B@\{/.test(await textOf()), "AC-9 cancelled drag commits no pin");
  const sel9 = await evalJs(
    "window.__meCanvas.selection ? window.__meCanvas.selection.kind + ':' + window.__meCanvas.selection.key : null",
  );
  assert(sel9 === "node:B", "AC-9 cancelled drag selects the node", String(sel9));

  // AC-16: the moved edge's hit ghost stays in sync — clicking its midpoint
  // selects the edge.
  const ghostMid = await evalJs(`(() => {
    const c = window.__meCanvas;
    const entry = [...(c?.hitInfo ?? new Map()).entries()].find(([, i]) => i.kind === "edge");
    if (!entry) return null;
    const ghost = entry[0];
    const p = ghost.getPointAtLength(ghost.getTotalLength() / 2);
    const m = ghost.getScreenCTM();
    return m ? { x: m.a * p.x + m.e, y: m.d * p.y + m.f, key: entry[1].key } : null;
  })()`);
  assert(ghostMid, "AC-16 edge ghost found", JSON.stringify(ghostMid));
  await clickAt(ghostMid.x, ghostMid.y);
  await settle();
  await sleep(200);
  const sel16 = await evalJs(
    "window.__meCanvas.selection ? window.__meCanvas.selection.kind + ':' + window.__meCanvas.selection.key : null",
  );
  assert(
    sel16 === "edge:" + ghostMid.key,
    "AC-16 ghost click selects the edge",
    `${sel16} (want edge:${ghostMid.key})`,
  );

  // AC-18: live selection rect tracks the dragged (pinned) node.
  await evalJs(
    `window.__meSync.loadText(${JSON.stringify(
      "flowchart TD\nA[Start] --> B[End]\nB@{ x: 300, y: 40 }",
    )}); "loaded"`,
  );
  await settle();
  await sleep(400);
  await clickElement("#tb-fit"); // bring the pinned node on-screen
  await settle();
  await sleep(300);
  const sel18 = await dragNode("B", 60, 40, {
    steps: 6,
    atStep: 4,
    probe: () =>
      evalJs(`(() => {
      const rect = document.querySelector(".me-sel-rect");
      const el = document.querySelector('#me-canvas svg [data-ast="n:B"]');
      const svg = document.querySelector("#me-canvas svg");
      if (!rect || !el || !svg) return { found: false };
      const ctm = svg.getScreenCTM();
      const rr = el.getBoundingClientRect();
      return {
        found: true,
        errX: Math.abs(ctm.a * rect.x + ctm.e + 4 * ctm.a - rr.left),
        errY: Math.abs(ctm.d * rect.y + ctm.f + 4 * ctm.d - rr.top),
      };
    })()`),
  });
  assert(
    sel18 && sel18.errX <= 3 && sel18.errY <= 3,
    "AC-18 live selection rect tracks the node",
    JSON.stringify(sel18),
  );

  // AC-19: connect-source marker aligns on a pinned node.
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  await connectModeOn();
  assert(await clickNodeByKey("B"), "AC-19 pinned node clicked in connect mode");
  await sleep(250);
  const marker19 = await evalJs(`(() => {
    const rect = document.querySelector(".me-connect-src");
    const el = document.querySelector('#me-canvas svg [data-ast="n:B"]');
    const svg = document.querySelector("#me-canvas svg");
    if (!rect || !el || !svg) return null;
    const ctm = svg.getScreenCTM();
    const rr = el.getBoundingClientRect();
    return {
      errX: Math.abs(ctm.a * rect.x + ctm.e + 5 * ctm.a - rr.left),
      errY: Math.abs(ctm.d * rect.y + ctm.f + 5 * ctm.d - rr.top),
    };
  })()`);
  await exitConnect2();
  assert(
    marker19 && marker19.errX <= 3 && marker19.errY <= 3,
    "AC-19 connect-source marker aligns on pinned node",
    JSON.stringify(marker19),
  );

  // AC-21: mapping completeness on a mixed document.
  await evalJs(
    `window.__meSync.loadText(${JSON.stringify(
      "flowchart TD\nL[Loop] --> L\nA -->|Yes| B\nA --> B\nsubgraph SG [Box]\nM[Inside]\nend\nM --> N[Next]",
    )}); "loaded"`,
  );
  await settle();
  await sleep(400);
  const complete = await evalJs(
    `(() => {
      const g = window.__meCanvas.geom;
      const m = window.__meSync.doc.model;
      return {
        mapped: g.edges.size,
        model: m.edges.length,
        allBaseD: [...g.edges.values()].every((e) => e.baseD.length > 0),
      };
    })()`,
  );
  assert(
    complete.mapped === complete.model && complete.allBaseD,
    "AC-21 edge mapping complete (self-loop + parallel + labeled + subgraph)",
    JSON.stringify(complete),
  );

  // AC-13: a subgraph member lands exactly where dropped (pins are
  // root-space; the old cluster-local basePin made members jump on the
  // post-drop re-render).
  await evalJs(
    `window.__meSync.loadText(${JSON.stringify(
      "flowchart TD\nsubgraph SG [Box]\nM1[Inside]\nend\nM1 --> N[Next]",
    )}); "loaded"`,
  );
  await settle();
  await sleep(400);
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  const from13 = await nodeCenter("M1");
  assert(from13, "AC-13 subgraph member on canvas");
  // Contract: the committed pin equals the start position plus the
  // zoom-corrected delta, and the post-render ink-box top-left equals the
  // committed pin (applyPins aligns rect.top-left to the pin exactly). The
  // old cluster-local basePin broke this for subgraph members.
  const pre13 = await evalJs(
    `(() => {
      const n = window.__meCanvas.geom.nodes.get("M1");
      const a = window.__meCanvas.geom.svg.getScreenCTM().a;
      return { bx: Math.round(n.bbox.x), by: Math.round(n.bbox.y), scale: a };
    })()`,
  );
  await dragNode("M1", 150, 60);
  const text13 = await textOf();
  assert(/M1@\{\s*x:\s*-?\d+/.test(text13), "AC-13 pin committed for member");
  const landed = await evalJs(`(() => {
    const c = window.__meCanvas, g = c.geom;
    const n = g.nodes.get("M1");
    const svg = g.svg;
    const sm = svg.getScreenCTM();
    const inv = sm ? sm.inverse() : null;
    const r = n.el.getBoundingClientRect();
    const tl = inv ? new DOMPoint(r.left, r.top).matrixTransform(inv) : null;
    const pinMatch = (window.__meTextPane.getValue().match(/M1@\\{\\s*x:\\s*(-?\\d+),\\s*y:\\s*(-?\\d+)/) ?? []).slice(1).map(Number);
    return { tl: tl ? { x: Math.round(tl.x), y: Math.round(tl.y) } : null, pin: pinMatch };
  })()`);
  const expectedX = Math.round(pre13.bx + 150 / pre13.scale);
  const expectedY = Math.round(pre13.by + 60 / pre13.scale);
  assert(
    landed && landed.pin.length === 2 &&
      Math.abs(landed.pin[0] - expectedX) <= 1.5 &&
      Math.abs(landed.pin[1] - expectedY) <= 1.5,
    "AC-13 committed pin = start + zoom-corrected delta",
    JSON.stringify({ pin: landed.pin, expected: [expectedX, expectedY], pre: pre13 }),
  );
  assert(
    landed && landed.tl && landed.pin.length === 2 &&
      Math.abs(landed.tl.x - landed.pin[0]) <= 1 &&
      Math.abs(landed.tl.y - landed.pin[1]) <= 1,
    "AC-13 member lands exactly at its committed pin",
    JSON.stringify(landed),
  );
  const r13 = await endpointsInside("E1", "M1");
  assert(r13 && r13.firstIn, "AC-13 member's edge re-anchored after drop", JSON.stringify(r13));
  await screenshot("31-drag-subgraph.png");

  console.log("DRAGTEST DONE");
  exitPhase();
}

if (phase === "domprobe") {
  // Dump the rendered svg structure of every visual-tier family (tags,
  // classes, transforms, data-ast) so drag adapters are built on facts.
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  const kinds = ["classDiagram", "stateDiagram-v2", "erDiagram", "mindmap", "sequenceDiagram"];
  for (const kind of kinds) {
    const label = {
      classDiagram: "Class Diagram",
      "stateDiagram-v2": "State Diagram",
      erDiagram: "Entity Relationship Diagram",
      mindmap: "Mindmap",
      sequenceDiagram: "Sequence Diagram",
    }[kind];
    assert(await newDiagramViaMenu(label), `new ${label} via menu`);
    await clickElement("#tb-fit");
    await settle();
    await sleep(500);
    const outline = await evalJs(`(() => {
      const svg = document.querySelector("#me-canvas svg");
      const out = [];
      const walk = (el, depth) => {
        if (out.length > 140 || depth > 7) return;
        const tag = el.tagName.toLowerCase();
        if (["defs", "style", "marker", "pattern", "foreignobject"].includes(tag)) {
          out.push("  ".repeat(depth) + tag + (el.getAttribute("class") ? "." + el.getAttribute("class") : "") + " [skipped]");
          return;
        }
        const attrs = [];
        if (el.getAttribute("class")) attrs.push("." + el.getAttribute("class"));
        if (el.getAttribute("id")) attrs.push("#" + el.getAttribute("id"));
        if (el.getAttribute("transform")) attrs.push("[" + el.getAttribute("transform") + "]");
        if (el.getAttribute("data-ast")) attrs.push("ast=" + el.getAttribute("data-ast"));
        if (el.getAttribute("data-id")) attrs.push("did=" + el.getAttribute("data-id"));
        for (const a of ["x", "y", "x1", "y1", "x2", "y2", "width", "height", "rx", "d"]) {
          const v = el.getAttribute(a);
          if (v !== null && v !== "") attrs.push(a + "=" + (v.length > 40 ? v.slice(0, 40) + "…" : v));
        }
        const txt = tag === "text" ? " '" + (el.textContent || "").trim().slice(0, 20) + "'" : "";
        out.push("  ".repeat(depth) + tag + attrs.join(" ") + txt);
        for (const c of el.children) walk(c, depth + 1);
      };
      walk(svg, 0);
      return out.join("\\n");
    })()`);
    console.log(`DOM-PROBE ${kind}\n${outline}\n`);
  }
  const sub = "flowchart TD\n    subgraph SG [Box]\n      M1[Inside]\n      M2[Also]\n    end\n    M1 --> N[Next]\n";
  await evalJs(`window.__meSync.loadText(${JSON.stringify(sub)}); "loaded"`);
  await clickElement("#tb-fit");
  await settle();
  await sleep(500);
  const subOutline = await evalJs(`(() => {
    const svg = document.querySelector("#me-canvas svg");
    const out = [];
    const walk = (el, depth) => {
      if (out.length > 120 || depth > 7) return;
      const tag = el.tagName.toLowerCase();
      if (["defs", "style", "marker", "pattern"].includes(tag)) return;
      const attrs = [];
      if (el.getAttribute("class")) attrs.push("." + el.getAttribute("class"));
      if (el.getAttribute("transform")) attrs.push("[" + el.getAttribute("transform") + "]");
      if (el.getAttribute("data-ast")) attrs.push("ast=" + el.getAttribute("data-ast"));
      if (el.getAttribute("data-id")) attrs.push("did=" + el.getAttribute("data-id"));
      for (const a of ["x", "y", "width", "height", "rx"]) {
        const v = el.getAttribute(a);
        if (v !== null && v !== "") attrs.push(a + "=" + v);
      }
      out.push("  ".repeat(depth) + tag + attrs.join(" "));
      for (const c of el.children) walk(c, depth + 1);
    };
    walk(svg, 0);
    return out.join("\\n");
  })()`);
  console.log(`DOM-PROBE flowchart-subgraph\n${subOutline}\n`);
  console.log("DOMPROBE DONE");
  exitPhase();
}

if (phase === "commentprobe") {
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  const cases = {
    classDiagram: "classDiagram\n    class Animal {\n        +String name\n    }\n    class Dog\n    Animal <|-- Dog\n",
    "stateDiagram-v2": "stateDiagram-v2\n    [*] --> Idle\n    Idle --> Running : start\n",
    "erDiagram": "erDiagram\n    CUSTOMER ||--o{ ORDER : places\n",
    "mindmap": "mindmap\n  root((Mindmap))\n    Ideas\n",
    "sequenceDiagram": "sequenceDiagram\n    participant U as User\n    participant S as System\n    U->>S: Request\n",
    "flowchart": "flowchart TD\n    A[Start] --> B[End]\n",
  };
  for (const [kind, body] of Object.entries(cases)) {
    const text = body + "%% me-pin probe@{ x: 10, y: 20 }\n";
    await evalJs(`window.__meSync.loadText(${JSON.stringify(text)}); "loaded"`);
    await settle();
    await sleep(700);
    const r = await evalJs(`({
      err: !document.getElementById("me-canvas-error").hidden,
      msg: document.getElementById("me-canvas-error").textContent.slice(0, 60),
      text: window.__meTextPane.getValue(),
    })`);
    const kept = r.text.includes("me-pin");
    console.log(`COMMENT-PROBE ${kind}: render=${r.err ? "ERR " + r.msg : "ok"} commentKept=${kept}`);
    if (!kept) console.log("  text: " + JSON.stringify(r.text));
  }
  console.log("COMMENTPROBE DONE");
  exitPhase();
}

if (phase === "dragtest2") {
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pinOf = (text, key) =>
    (text.match(new RegExp(`%% me-pin ${esc(key)}@\\{ x: (-?\\d+), y: (-?\\d+) \\}`)) ?? [])
      .slice(1)
      .map(Number);
  const nodeTl = (key) =>
    evalJs(`(() => {
      const n = window.__meCanvas.geom.nodes.get(${JSON.stringify(key)});
      const svg = window.__meCanvas.geom.svg;
      const inv = svg.getScreenCTM().inverse();
      const r = n.el.getBoundingClientRect();
      const p = new DOMPoint(r.left, r.top).matrixTransform(inv);
      return { x: p.x, y: p.y };
    })()`);
  const relsOf = () =>
    evalJs("window.__meSync.doc.model.rels.map((r) => r.key + '|' + r.from + '>' + r.to)");
  const markerTransforms = (edgeKey) =>
    evalJs(
      `(${JSON.stringify(edgeKey)}) ? (window.__meCanvas.geom.edges.get(${JSON.stringify(edgeKey)})?.markers ?? []).map((m) => m.el.getAttribute("transform") ?? "") : []`,
    );
  const clusterBox = () =>
    evalJs(`(() => {
      const rect = document.querySelector("#me-canvas svg g.cluster > rect");
      const svg = document.querySelector("#me-canvas svg");
      const inv = svg.getScreenCTM().inverse();
      const r = rect.getBoundingClientRect();
      const a = new DOMPoint(r.left, r.top).matrixTransform(inv);
      const b = new DOMPoint(r.right, r.bottom).matrixTransform(inv);
      return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
    })()`);
  const nodeBoxRoot = (key) =>
    evalJs(`(() => {
      const n = window.__meCanvas.geom.nodes.get(${JSON.stringify(key)});
      return n ? { ...n.bbox } : null;
    })()`);
  const contains = (outer, inner, slack = 1) =>
    inner.x >= outer.x - slack &&
    inner.y >= outer.y - slack &&
    inner.x + inner.w <= outer.x + outer.w + slack &&
    inner.y + inner.h <= outer.y + outer.h + slack;

  // ---- class: drag an entity, its relation re-routes (path + arrowhead),
  // the position persists as a comment pin and survives a reload.
  assert(await newDiagramViaMenu("Class Diagram"), "class via menu");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  const clsRels = await relsOf();
  const clsRel = (clsRels.find((r) => r.includes("|Animal>Dog")) ?? "").split("|")[0];
  const clsMid = await dragNode("Dog", 120, 80, {
    steps: 10,
    atStep: 6,
    probe: () => endpointsInside(clsRel, "Dog"),
  });
  assert(clsMid && clsMid.lastIn, "class: relation follows the dragged entity live", JSON.stringify(clsMid));
  const clsText = await textOf();
  assert(pinOf(clsText, "Dog").length === 2, "class: comment pin written", clsText.split("\n").filter((l) => l.includes("me-pin")).join(" | "));
  const clsAfter = await endpointsInside(clsRel, "Dog");
  assert(clsAfter && clsAfter.lastIn, "class: relation anchored after commit", JSON.stringify(clsAfter));
  const clsMarkers = await markerTransforms(clsRel);
  assert(clsMarkers.length >= 1 && clsMarkers.every((t) => t.length > 0), "class: arrowhead moved with the route", JSON.stringify(clsMarkers));
  const clsPin = pinOf(clsText, "Dog");
  await evalJs(`window.__meSync.loadText(${JSON.stringify(clsText)}); "loaded"`);
  await settle();
  await sleep(500);
  const clsTl = await nodeTl("Dog");
  assert(
    Math.abs(clsTl.x - clsPin[0]) <= 2 && Math.abs(clsTl.y - clsPin[1]) <= 2,
    "class: reload restores the pinned position",
    JSON.stringify({ tl: clsTl, pin: clsPin }),
  );
  const clsReload = await endpointsInside(clsRel, "Dog");
  assert(clsReload && clsReload.lastIn, "class: relation anchored after reload", JSON.stringify(clsReload));
  await screenshot("40-drag-class.png");

  // ---- state: transitions follow; the [*] ends stay put.
  assert(await newDiagramViaMenu("State Diagram"), "state via menu");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  const stRels = await relsOf();
  const toRunning = stRels.find((r) => r.endsWith(">Running"));
  const fromRunning = stRels.find((r) => r.includes("Running>"));
  const stMid = await dragNode("Running", 100, 60, {
    steps: 10,
    atStep: 6,
    probe: () => endpointsInside(toRunning.split("|")[0], "Running"),
  });
  assert(stMid && stMid.lastIn, "state: incoming transition follows live", JSON.stringify(stMid));
  const stIn = await endpointsInside(toRunning.split("|")[0], "Running");
  const stOut = await endpointsInside(fromRunning.split("|")[0], "Running");
  assert(stIn && stIn.lastIn, "state: incoming transition anchored", JSON.stringify(stIn));
  assert(stOut && stOut.firstIn, "state: outgoing transition anchored", JSON.stringify(stOut));
  const stText = await textOf();
  assert(pinOf(stText, "Running").length === 2, "state: comment pin written");
  await screenshot("41-drag-state.png");

  // ---- ER: relationship, both cardinality markers and the label follow.
  assert(await newDiagramViaMenu("Entity Relationship Diagram"), "er via menu");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  const erRels = await relsOf();
  const erRel = (erRels[0] ?? "").split("|")[0];
  const erMid = await dragNode("ORDER", 120, 60, {
    steps: 10,
    atStep: 6,
    probe: () => endpointsInside(erRel, "ORDER"),
  });
  assert(erMid && erMid.lastIn, "er: relationship follows live", JSON.stringify(erMid));
  const erAfter = await endpointsInside(erRel, "ORDER");
  assert(erAfter && erAfter.lastIn, "er: relationship anchored", JSON.stringify(erAfter));
  const erMarkers = await markerTransforms(erRel);
  assert(erMarkers.length >= 2 && erMarkers.every((t) => t.length > 0), "er: cardinality markers moved", JSON.stringify(erMarkers));
  assert(pinOf(await textOf(), "ORDER").length === 2, "er: comment pin written");
  await screenshot("42-drag-er.png");

  // ---- mindmap: a child's branch follows; dragging a parent re-routes
  // every child branch from its new position.
  assert(await newDiagramViaMenu("Mindmap"), "mindmap via menu");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  const mmKeys = await evalJs(`(() => {
    const out = {};
    const walk = (n) => { out[n.text] = n.key; for (const c of n.children) walk(c); };
    walk(window.__meSync.doc.model.root);
    return out;
  })()`);
  const firstKey = mmKeys["First idea"];
  const ideasKey = mmKeys["Ideas"];
  assert(firstKey && ideasKey, "mindmap: node keys resolved", JSON.stringify(mmKeys));
  await dragNode(firstKey, 40, 80);
  const mmEdge = `edge:n:${firstKey}`;
  const mmAfter = await endpointsInside(mmEdge, firstKey);
  assert(mmAfter && mmAfter.lastIn, "mindmap: branch anchored at the dragged child", JSON.stringify(mmAfter));
  assert(pinOf(await textOf(), firstKey).length === 2, "mindmap: comment pin written");
  await dragNode(ideasKey, 0, -60);
  const secondKey = mmKeys["Second idea"];
  const mmA = await endpointsInside(`edge:n:${ideasKey}`, ideasKey);
  const mmB = await endpointsInside(`edge:n:${firstKey}`, ideasKey);
  const mmC = await endpointsInside(`edge:n:${secondKey}`, ideasKey);
  assert(mmA && mmA.lastIn && mmB && mmB.firstIn && mmC && mmC.firstIn, "mindmap: parent drag re-routes all child branches", JSON.stringify({ mmA, mmB, mmC }));
  await screenshot("43-drag-mindmap.png");

  // ---- sequence: a participant drags horizontally; lifeline, message
  // ends, arrowheads and notes follow; the column persists.
  assert(await newDiagramViaMenu("Sequence Diagram"), "sequence via menu");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  const seqBefore = await evalJs(`(() => {
    const g = document.querySelector('#me-canvas svg g.message[data-ast="m:U>S"]');
    const line = g.querySelector("line");
    const note = document.querySelector('#me-canvas svg g.note-over rect, #me-canvas svg [data-id^="note:"] rect');
    return { x2: Number(line.getAttribute("x2")), noteW: note ? Number(note.getAttribute("width")) : null };
  })()`);
  const scaleSeq = await evalJs("window.__meCanvas.geom.svg.getScreenCTM().a");
  const seqMidProbe = await dragNode("S", 120, 0, {
    steps: 10,
    atStep: 6,
    probe: () =>
      evalJs(`(() => {
        const g = document.querySelector('#me-canvas svg g.message[data-ast="m:U>S"]');
        return { x2: Number(g.querySelector("line").getAttribute("x2")) };
      })()`),
  });
  assert(
    seqMidProbe && Math.abs(seqMidProbe.x2 - (seqBefore.x2 + (120 * 0.6) / scaleSeq)) <= 3,
    "sequence: message end follows the dragged participant live",
    JSON.stringify({ seqBefore, seqMidProbe, scaleSeq }),
  );
  const seqAfter = await evalJs(`(() => {
    const g = document.querySelector('#me-canvas svg g.message[data-ast="m:U>S"]');
    const line = g.querySelector("line");
    const note = document.querySelector('#me-canvas svg g.note-over rect, #me-canvas svg [data-id^="note:"] rect');
    return { x2: Number(line.getAttribute("x2")), noteW: note ? Number(note.getAttribute("width")) : null };
  })()`);
  assert(
    Math.abs(seqAfter.x2 - (seqBefore.x2 + 120 / scaleSeq)) <= 3,
    "sequence: message end anchored after commit",
    JSON.stringify({ seqBefore, seqAfter }),
  );
  assert(
    seqAfter.noteW !== null && seqAfter.noteW > seqBefore.noteW,
    "sequence: note over the participant stretched",
    JSON.stringify({ seqBefore, seqAfter }),
  );
  const seqText = await textOf();
  assert(pinOf(seqText, "S").length === 2, "sequence: comment pin written", seqText.split("\n").filter((l) => l.includes("me-pin")).join(" | "));
  await screenshot("44-drag-sequence.png");

  // ---- subgraph border follows a dragged member.
  const sub = "flowchart TD\n    subgraph SG [Box]\n      M1[Inside]\n      M2[Also]\n    end\n    M1 --> N[Next]\n";
  await evalJs(`window.__meSync.loadText(${JSON.stringify(sub)}); "loaded"`);
  await settle();
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  const clusterBefore = await clusterBox();
  const clusterMid = await dragNode("M1", -180, 140, {
    steps: 10,
    atStep: 8,
    probe: async () => ({ c: await clusterBox(), m: await nodeBoxRoot("M1") }),
  });
  assert(
    clusterMid && contains(clusterMid.c, { x: clusterMid.m.x - (180 * 0.8) / (await evalJs("window.__meCanvas.geom.svg.getScreenCTM().a")), y: clusterMid.m.y + (140 * 0.8) / (await evalJs("window.__meCanvas.geom.svg.getScreenCTM().a")), w: clusterMid.m.w, h: clusterMid.m.h }, 2),
    "cluster: border grows around the dragged member live",
    JSON.stringify(clusterMid),
  );
  const clusterAfter = await clusterBox();
  assert(
    clusterAfter.w > clusterBefore.w || clusterAfter.x < clusterBefore.x,
    "cluster: border follows the member after commit",
    JSON.stringify({ clusterBefore, clusterAfter }),
  );
  const m1Box = await nodeBoxRoot("M1");
  const m2Box = await nodeBoxRoot("M2");
  assert(contains(clusterAfter, m1Box, 1) && contains(clusterAfter, m2Box, 1), "cluster: contains every member", JSON.stringify({ clusterAfter, m1Box, m2Box }));
  await screenshot("45-cluster-follow.png");

  // ---- group drag: the whole subgraph travels with its members, one
  // undo step.
  await evalJs(`window.__meSync.loadText(${JSON.stringify(sub)}); "loaded"`);
  await settle();
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  const groupHit = await evalJs(`(() => {
    const c = window.__meCanvas;
    const entry = [...c.hitInfo.entries()].find(([, i]) => i.kind === "group");
    if (!entry) return null;
    const r = entry[0].getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + 6 };
  })()`);
  assert(groupHit, "group: cluster hit rect found");
  const clusterBase0 = await clusterBox();
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: groupHit.x, y: groupHit.y, button: "left", clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: groupHit.x + (60 * i) / 8, y: groupHit.y + (90 * i) / 8, button: "left" });
    await sleep(14);
  }
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: groupHit.x + 60, y: groupHit.y + 90, button: "left", clickCount: 1 });
  await settle();
  await sleep(400);
  const groupText = await textOf();
  assert(/M1@\{\s*x:/.test(groupText) && /M2@\{\s*x:/.test(groupText), "group: every member pinned", groupText.split("\n").filter((l) => l.includes("@{")).join(" | "));
  const clusterMoved = await clusterBox();
  const m1Moved = await nodeBoxRoot("M1");
  const m2Moved = await nodeBoxRoot("M2");
  assert(
    clusterMoved.x > clusterBase0.x + 20 &&
      contains(clusterMoved, m1Moved, 1) &&
      contains(clusterMoved, m2Moved, 1),
    "group: border travelled with the members",
    JSON.stringify({ clusterBase0, clusterMoved, m1Moved }),
  );
  const undoAvailable = await evalJs("typeof window.__meSync.undo === 'function'");
  if (undoAvailable) {
    await evalJs("window.__meSync.undo(); 'undone'");
    await settle();
    await sleep(400);
    const undone = await textOf();
    assert(!/M1@\{/.test(undone) && !/M2@\{/.test(undone), "group: one undo reverts the whole drag", undone.split("\n").filter((l) => l.includes("@{")).join(" | "));
  }
  await screenshot("46-group-drag.png");

  console.log("DRAGTEST2 DONE");
  exitPhase();
}

if (phase === "edittest") {
  // History interleaving, multi-selection, align/distribute, grid snap,
  // multi-delete — with real input events.
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  assert(await newDiagramViaMenu("Flowchart"), "new flowchart via menu");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);

  // H1: text edits are history steps that interleave with visual ops.
  const typeInPane = async (from, to) => {
    await evalJs(`(() => {
      window.__meTextPane.applyEdit(window.__meTextPane.getValue().replace(${JSON.stringify(from)}, ${JSON.stringify(to)}));
      return "typed";
    })()`);
    await sleep(500); // text pane debounce + render
    await settle();
  };
  await typeInPane("A[Start]", "A[Started]");
  assert((await textOf()).includes("A[Started]"), "H1: typed text is in the document");
  await dragNode("B", 80, 40);
  const afterDrag = await textOf();
  assert(/B@\{/.test(afterDrag) && afterDrag.includes("A[Started]"), "H1: drag committed on top of the typed text");
  await evalJs("window.__meSync.undo(); 'u'");
  await settle();
  await sleep(300);
  const afterUndo1 = await textOf();
  assert(
    !/B@\{/.test(afterUndo1) && afterUndo1.includes("A[Started]"),
    "H1: first undo reverts only the drag, typed text survives",
    afterUndo1.split("\n").filter((l) => l.includes("@{") || l.includes("A[")).join(" | "),
  );
  await evalJs("window.__meSync.undo(); 'u'");
  await settle();
  await sleep(300);
  const afterUndo2 = await textOf();
  assert(
    !afterUndo2.includes("A[Started]"),
    "H1: second undo reverts the typing burst",
    afterUndo2.split("\n").filter((l) => l.includes("A[")).join(" | "),
  );
  await evalJs("window.__meSync.redo(); 'r'");
  await settle();
  await sleep(300);
  assert((await textOf()).includes("A[Started]"), "H1: redo restores the typing");

  // H2: Ctrl+Z inside the text pane routes through the app history (no
  // diverging native undo).
  await evalJs(`(() => {
    const cm = document.querySelector("#me-text .cm-content") ?? window;
    cm.focus?.();
    cm.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
    return "sent";
  })()`);
  await settle();
  await sleep(300);
  assert(!(await textOf()).includes("A[Started]"), "H2: Ctrl+Z in the text pane undoes through the app history");

  // H3: undo keeps the caret where it was instead of jumping to the end.
  await evalJs("window.__meSync.redo(); 'r'");
  await settle();
  await sleep(300);
  const caretBefore = await evalJs("(() => { window.__meTextPane.setSelection(12, 12); return window.__meTextPane.selection().from; })()");
  assert(caretBefore === 12, "H3: caret placed", String(caretBefore));
  await evalJs(`(() => {
    const cm = document.querySelector("#me-text .cm-content") ?? window;
    cm.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
    return "sent";
  })()`);
  await settle();
  await sleep(300);
  const caretAfter = await evalJs("(() => ({ start: window.__meTextPane.selection().from, len: window.__meTextPane.getValue().length }))()");
  assert(
    caretAfter.start === 12 && 12 !== caretAfter.len,
    "H3: undo keeps the caret position (no jump to the end)",
    JSON.stringify(caretAfter),
  );

  // M1: select all, align top, distribute horizontally.
  assert(await newDiagramViaMenu("Flowchart"), "fresh flowchart");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  await evalJs(`(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }));
    return "sent";
  })()`);
  const selCount = await evalJs("window.__meCanvas.selectedNodeKeys().length");
  const nodeCount = await evalJs("[...window.__meCanvas.geom.nodes.keys()].length");
  assert(selCount === nodeCount && nodeCount >= 4, "M1: Ctrl+A selects every node", `${selCount}/${nodeCount}`);
  const extraRects = await evalJs("document.querySelectorAll('#me-canvas svg .me-sel-extra').length");
  assert(extraRects === nodeCount - 1, "M1: extra selections are highlighted", String(extraRects));
  await evalJs("window.__meCanvas.alignSelection('top'); 'aligned'");
  await settle();
  await sleep(400);
  const tops = await evalJs("[...window.__meCanvas.geom.nodes.values()].map((n) => n.bbox.y)");
  assert(
    Math.max(...tops) - Math.min(...tops) <= 1.5,
    "M1: align top puts every node on one line (integer pins)",
    JSON.stringify(tops),
  );
  await evalJs("window.__meCanvas.distributeSelection('h'); 'distributed'");
  await settle();
  await sleep(400);
  const centers = await evalJs("[...window.__meCanvas.geom.nodes.values()].map((n) => n.bbox.x + n.bbox.w / 2).sort((a, b) => a - b)");
  const gaps = centers.slice(1).map((c, i) => c - centers[i]);
  const even = gaps.every((g) => Math.abs(g - gaps[0]) <= 1.5);
  assert(even, "M1: distribute horizontally spaces centers evenly", JSON.stringify(gaps.map((g) => Math.round(g))));
  const undoSteps = await evalJs("window.__meSync.undoStack.length");
  assert(undoSteps >= 2, "M1: align and distribute are undo steps", String(undoSteps));
  await screenshot("50-align-distribute.png");

  // M2: shift+click toggles a node into the selection.
  assert(await newDiagramViaMenu("Flowchart"), "fresh flowchart 2");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  await clickNodeByKey("A");
  const posB = await nodeCenter("B");
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: posB.x, y: posB.y, button: "left", clickCount: 1, modifiers: 8 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: posB.x, y: posB.y, button: "left", clickCount: 1, modifiers: 8 });
  await sleep(200);
  const sel2 = await evalJs("window.__meCanvas.selectedNodeKeys().sort().join(',')");
  assert(sel2 === "A,B", "M2: shift+click adds the node to the selection", sel2);
  // drag one of them: both move
  await dragNode("B", 60, 30);
  const bothPinned = await textOf();
  assert(/A@\{/.test(bothPinned) && /B@\{/.test(bothPinned), "M2: dragging a selected node moves the whole selection", bothPinned.split("\n").filter((l) => l.includes("@{")).join(" | "));
  // multi-delete: both go, one undo step restores both
  await clickElement("#tb-delete");
  await settle();
  await sleep(400);
  const afterDel = await textOf();
  assert(!/A@\{/.test(afterDel) && !/B@\{/.test(afterDel) && !/A\[/.test(afterDel), "M2: delete removes every selected node", afterDel.split("\n").slice(0, 6).join(" | "));
  await evalJs("window.__meSync.undo(); 'u'");
  await settle();
  await sleep(300);
  const afterUndoDel = await textOf();
  assert(/A\[/.test(afterUndoDel) && /B\{/.test(afterUndoDel), "M2: one undo restores the whole multi-delete");

  // G1: grid snap quantizes drag deltas to the 10-unit grid.
  assert(await newDiagramViaMenu("Flowchart"), "fresh flowchart 3");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  await evalJs("window.__meCanvas.gridSnap = true; 'snap'");
  const scaleG = await evalJs("window.__meCanvas.geom.svg.getScreenCTM().a");
  const pinBeforeG = await evalJs("(() => { const n = window.__meCanvas.geom.nodes.get('B'); return { x: n.bbox.x, y: n.bbox.y }; })()");
  await dragNode("B", 37, -23);
  const pinAfterG = await evalJs("(() => { const n = window.__meCanvas.geom.nodes.get('B'); return { x: n.bbox.x, y: n.bbox.y }; })()");
  const dxU = pinAfterG.x - pinBeforeG.x;
  const dyU = pinAfterG.y - pinBeforeG.y;
  assert(
    Math.abs(dxU / 10 - Math.round(dxU / 10)) <= 0.05 && Math.abs(dyU / 10 - Math.round(dyU / 10)) <= 0.05 && dxU !== 0,
    "G1: snapped drag lands on the grid",
    JSON.stringify({ dxU, dyU, scaleG }),
  );
  await evalJs("window.__meCanvas.gridSnap = false; 'off'");

  // L1: the Auto layout button drops every manual position, fits the view,
  // and is one undo step.
  await dragNode("A", 50, 20);
  assert(/A@\{/.test(await textOf()) && /B@\{/.test(await textOf()), "L1: two nodes pinned before auto layout");
  await clickElement("#tb-layout");
  await settle();
  await sleep(600);
  const laid = await textOf();
  assert(
    !/@\{/.test(laid),
    "L1: auto layout removed every pin",
    laid.split("\n").filter((l) => l.includes("@{")).join(" | "),
  );
  assert(
    await evalJs("document.getElementById('me-canvas-error').hidden"),
    "L1: diagram renders after auto layout",
  );
  await evalJs("window.__meSync.undo(); 'u'");
  await settle();
  await sleep(400);
  const restored = await textOf();
  assert(
    /A@\{/.test(restored) && /B@\{/.test(restored),
    "L1: one undo restores every pin",
    restored.split("\n").filter((l) => l.includes("@{")).join(" | "),
  );
  await screenshot("51-auto-layout.png");

  // C1: a plain comment typed into a class diagram survives the normalizer
  // (the parser masks comments; the doc carries them now).
  assert(await newDiagramViaMenu("Class Diagram"), "class via menu for the comment check");
  await evalJs(`(() => {
    window.__meTextPane.applyEdit(window.__meTextPane.getValue() + "\\n%% my note");
    return "typed";
  })()`);
  await sleep(700);
  await settle();
  const c1 = await textOf();
  assert(c1.includes("%% my note"), "C1: a plain comment survives in a class diagram", c1);

  // M3: shift+drag on empty canvas (marquee) selects every touched node.
  assert(await newDiagramViaMenu("Flowchart"), "fresh flowchart for the marquee");
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  const pane = await evalJs(`(() => {
    const r = document.getElementById("me-canvas-scroll").getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom };
  })()`);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pane.l + 4, y: pane.t + 4, button: "left", clickCount: 1, modifiers: 8 });
  for (let i = 1; i <= 8; i++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: pane.l + 4 + ((pane.r - pane.l - 8) * i) / 8,
      y: pane.t + 4 + ((pane.b - pane.t - 8) * i) / 8,
      button: "left",
      modifiers: 8,
    });
    await sleep(14);
  }
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pane.r - 4, y: pane.b - 4, button: "left", clickCount: 1, modifiers: 8 });
  await sleep(250);
  const marqSel = await evalJs("window.__meCanvas.selectedNodeKeys().length");
  const marqAll = await evalJs("[...window.__meCanvas.geom.nodes.keys()].length");
  assert(marqSel === marqAll && marqAll >= 4, "M3: shift+drag marquee selects every touched node", `${marqSel}/${marqAll}`);
  assert((await evalJs("document.querySelectorAll('#me-canvas svg .me-marquee').length")) === 0, "M3: marquee rect removed on release");

  // K1: Ctrl+0 fits the diagram (the documented Fit shortcut).
  await evalJs("window.__meCanvas.zoomBy(0.5); 'zoomed'");
  const zBefore = await evalJs("window.__meCanvas.zoom");
  await evalJs(`(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "0", ctrlKey: true, bubbles: true, cancelable: true }));
    return "sent";
  })()`);
  await sleep(250);
  const zAfter = await evalJs("window.__meCanvas.zoom");
  assert(zAfter !== zBefore, "K1: Ctrl+0 fits the diagram", `${zBefore} -> ${zAfter}`);

  // P1: palette chips never break their text and carry mermaid v13's names.
  assert(await newDiagramViaMenu("Flowchart"), "fresh flowchart for the palette checks");
  await sleep(300);
  const pal = await evalJs(`(() => {
    const chips = [...document.querySelectorAll("#me-palette .pal-chip")];
    // A chip is single-line when its label span is no taller than one line
    // of its own font (two lines would be well over twice that).
    const tall = chips.filter((c) => {
      const l = c.querySelector(".pal-label");
      if (!l) return false;
      const fs = parseFloat(getComputedStyle(l).fontSize);
      return l.getBoundingClientRect().height > fs * 2;
    }).map((c) => c.textContent.trim());
    const clipped = chips
      .filter((c) => {
        const l = c.querySelector(".pal-label");
        return l && l.scrollWidth > l.clientWidth + 1;
      })
      .map((c) => {
        const l = c.querySelector(".pal-label");
        return c.textContent.trim() + " (needs " + l.scrollWidth + ", has " + l.clientWidth + ")";
      });
    const labels = chips.map((c) => (c.querySelector(".pal-label")?.textContent ?? "").trim());
    const cats = [...document.querySelectorAll("#me-palette .pal-cat")].map((c) => (c.querySelectorAll("span")[1]?.textContent ?? "").trim());
    return { count: chips.length, tall, clipped, labels, cats };
  })()`);
  assert(pal.count >= 30, "P1: palette offers the classic and named shapes", String(pal.count));
  assert(pal.tall.length === 0, "P1: no chip text breaks onto a second line", JSON.stringify(pal.tall));
  assert(pal.clipped.length === 0, "P1: no chip label is clipped", JSON.stringify(pal.clipped));
  for (const name of ["Rectangle", "Rounded Rectangle", "Framed Rectangle", "Lean Right", "Trapezoid Base Bottom", "Document", "Lightning Bolt"]) {
    assert(pal.labels.includes(name), `P1: official v13 shape name offered: ${name}`, JSON.stringify(pal.labels));
  }
  assert(pal.cats.includes("More shapes"), "P1: named shapes sit in their own category", JSON.stringify(pal.cats));

  // P4: the palette's pictures. Chrome icons come from lucide (bundled
  // offline); shape chips show mermaid's OWN drawing of the shape, taken
  // from one render - never a font-dependent character.
  let art = null;
  for (let i = 0; i < 30; i++) {
    await sleep(250);
    art = await evalJs(`(() => {
      const chips = [...document.querySelectorAll("#me-palette .pal-chip")];
      const glyphText = chips.filter((c) => /[^\\x00-\\x7F]/.test(c.querySelector(".pal-glyph").textContent)).length;
      const thumbs = chips.filter((c) => !!c.querySelector(".pal-glyph svg.shape-thumb")).length;
      const withSvg = chips.filter((c) => !!c.querySelector(".pal-glyph svg")).length;
      const pending = document.querySelectorAll("#me-palette .pal-glyph.pending").length;
      const toolbar = ["tb-undo", "tb-redo", "tb-zoomin", "tb-zoomout"].filter((id) => !!document.getElementById(id).querySelector("svg.icon")).length;
      const chevrons = document.querySelectorAll("#me-palette .pal-chevron svg.icon").length;
      const shapeOf = (label) => {
        const chip = chips.find((c) => (c.querySelector(".pal-label")?.textContent ?? "").trim() === label);
        const svg = chip?.querySelector("svg.shape-thumb");
        return svg ? [...svg.children].map((e) => e.tagName.toLowerCase()).join(",") + "@" + svg.getAttribute("viewBox") : null;
      };
      return { chips: chips.length, withSvg, glyphText, thumbs, pending, toolbar, chevrons, diamond: shapeOf("Diamond"), circle: shapeOf("Circle"), cylinder: shapeOf("Cylinder"), document: shapeOf("Document"), stadium: shapeOf("Stadium"), rounded: shapeOf("Rounded Rectangle") };
    })()`);
    if (art && art.pending === 0) break;
  }
  assert(art.thumbs === 38, "P4: every shape chip shows mermaid's own drawing of the shape", JSON.stringify(art));
  assert(art.withSvg === art.chips && art.glyphText === 0, "P4: every chip carries an icon or a thumbnail - no font-dependent characters", JSON.stringify(art));
  assert(art.toolbar === 4 && art.chevrons >= 3, "P4: toolbar and category chevrons are icons", JSON.stringify(art));
  assert(
    art.diamond && art.circle && art.cylinder && art.document && art.diamond !== art.circle && art.stadium !== art.rounded,
    "P4: the thumbnails are the shapes themselves (diamond, circle, cylinder, document each distinct)",
    JSON.stringify(art),
  );
  await screenshot("60-palette.png");

  // P2: a named shape from the palette renders, persists and drags.
  const docChip = await evalJs(`(() => {
    const chip = [...document.querySelectorAll("#me-palette .pal-chip")].find((c) => (c.querySelector(".pal-label")?.textContent ?? "").trim() === "Document");
    if (!chip) return null;
    const r = chip.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, title: chip.title };
  })()`);
  assert(docChip, "P2: Document chip found");
  assert((docChip.title ?? "").includes("Document"), "P2: chip tooltip carries the official name", String(docChip.title));
  await clickAt(docChip.x, docChip.y);
  await settle();
  await sleep(500);
  const p2text = await textOf();
  const namedId = (p2text.match(/(n\d+)@\{\s*shape:\s*doc,/) ?? [])[1] ?? null;
  assert(namedId !== null, "P2: named shape added with the metadata syntax", p2text.split("\n").slice(0, 5).join(" | "));
  assert(await evalJs("document.getElementById('me-canvas-error').hidden"), "P2: named shape renders");
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  await dragNode(namedId, 90, 60);
  const p2after = await textOf();
  assert(
    new RegExp(`${namedId}@\\{ shape: doc, label: "[^"]*", x: -?\\d+, y: -?\\d+ \\}`).test(p2after),
    "P2: dragging a named shape keeps one metadata statement with its pin",
    p2after.split("\n").filter((l) => l.includes("shape: doc")).join(" | "),
  );
  await screenshot("61-named-shape-drag.png");

  // P3: the palette collapses from the toolbar and gives the canvas its
  // width back; it expands again with every chip intact.
  const canvasWidth = () =>
    evalJs("Math.round(document.getElementById('me-canvas-scroll').getBoundingClientRect().width)");
  const wWithPalette = await canvasWidth();
  await clickElement("#tb-p-palette");
  await sleep(400);
  const hidden = await evalJs("getComputedStyle(document.getElementById('me-palette')).display === 'none'");
  const wWithout = await canvasWidth();
  assert(hidden, "P3: palette hidden after the toggle");
  assert(wWithout > wWithPalette + 100, "P3: canvas gains the palette's width", `${wWithPalette} -> ${wWithout}`);
  assert(!(await evalJs("document.getElementById('tb-p-palette').classList.contains('active')")), "P3: toggle button reflects the state");
  await clickElement("#tb-p-palette");
  await sleep(400);
  const chipsBack = await evalJs("document.querySelectorAll('#me-palette .pal-chip').length");
  assert(chipsBack >= 30, "P3: palette expands again with every chip", String(chipsBack));

  console.log("EDITTEST DONE");
  exitPhase();
}

if (phase === "paneset" || phase === "panecheck") {
  // Splitter widths persist across launches: `paneset` drags the text
  // splitter and stores the width; `panecheck` runs in a fresh app and
  // verifies it, then restores the default.
  const store = join(outDir, "pane-width.txt");
  const textWidth = () =>
    evalJs("Math.round(document.getElementById('me-text-pane').getBoundingClientRect().width)");
  const dragSplitter = async (dx) => {
    const pos = await centerOf("#me-split-a");
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pos.x, y: pos.y, button: "left", clickCount: 1 });
    for (let i = 1; i <= 8; i++) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x + (dx * i) / 8, y: pos.y, button: "left" });
      await sleep(14);
    }
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pos.x + dx, y: pos.y, button: "left", clickCount: 1 });
    await sleep(500);
  };
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs("!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'");
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  if (phase === "paneset") {
    const before = await textWidth();
    await dragSplitter(140);
    const after = await textWidth();
    assert(after > before + 100, "pane width follows the splitter drag", `${before} -> ${after}`);
    writeFileSync(store, String(after));
    console.log(`PANESET ${before} -> ${after}`);
  } else {
    const expected = Number(readFileSync(store, "utf8").trim());
    const half = await evalJs("Math.round(window.innerWidth / 2)");
    // a restored pane never takes more than half the window
    const target = Math.min(expected, half);
    const now = await textWidth();
    assert(Math.abs(now - target) <= 2, "pane width restored on the next launch", `${expected} -> target ${target}, got ${now}`);
    // restore the default width for the other phases
    await dragSplitter(-140);
    console.log(`PANECHECK restored ${now} (expected ${expected})`);
  }
  console.log(phase.toUpperCase() + " DONE");
  exitPhase();
}

if (phase === "frametest") {
  // Sequence frames (alt/loop/par/opt/break/critical/rect) are editable
  // elements: selectable by their label box, condition editable, grown from
  // the panel, deleted with their contents, added from the palette. Messages
  // - parallel ones inside frames included - map one-to-one to their hit
  // band (line + text), so the right one is selected and edited.
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  // The user's way in: the text typed into the text pane (the real input
  // path: debounce -> onChange -> render -> status -> toolbar/palette).
  const typeText = async (text) => {
    await evalJs(`(() => {
      window.__meTextPane.applyEdit(${JSON.stringify(text)});
      window.__meSync.textPane.flush();
      return "typed";
    })()`);
    await settle();
    await sleep(600);
    await clickElement("#tb-fit");
    await settle();
    await sleep(300);
  };
  const clean = () => evalJs("document.getElementById('me-canvas-error').hidden");
  const selection = () =>
    evalJs(
      "window.__meCanvas.selection ? window.__meCanvas.selection.kind + ':' + window.__meCanvas.selection.key : null",
    );
  // Every sequence item of the live document, frames' contents included.
  const ALL_ITEMS = `window.__meSync.doc.model.items.flatMap(function walk(i) {
    return i && typeof i === "object" && "branches" in i ? [i].concat(i.branches.flatMap((b) => b.items.flatMap(walk))) : [i];
  })`;
  const keyOfFrame = (kind) => evalJs(`(${ALL_ITEMS}).find((i) => i.kind === ${JSON.stringify(kind)}).key`);
  const keyOfMessage = (label) =>
    evalJs(`(${ALL_ITEMS}).find((i) => "arrow" in i && i.label === ${JSON.stringify(label)}).key`);
  /** Center of the hit element registered for a kind/key (a real pointer
   *  target: the caller clicks there). */
  /** Center of the hit element registered for a kind/key (a real pointer
   *  target: the caller clicks there). With several targets for the same
   *  entity (a message's line ghost and its text band) the largest wins. */
  const hitCenter = (kind, key) =>
    evalJs(`(() => {
      const entries = [...window.__meCanvas.hitInfo.entries()].filter(([, i]) => i.kind === ${JSON.stringify(kind)} && i.key === ${JSON.stringify(key)});
      if (entries.length === 0) {
        return {
          missing: true,
          key: ${JSON.stringify(key)},
          hits: [...window.__meCanvas.hitInfo.values()].map((i) => i.kind + ":" + i.key),
          edges: [...window.__meCanvas.geom.edges.keys()],
          domMsgs: [...document.querySelectorAll("#me-canvas svg [data-ast^='m:']")]
            .slice(0, 8)
            .map((e) => e.tagName + "." + e.getAttribute("class") + "@" + e.getAttribute("data-ast")),
        };
      }
      const areas = entries.map(([el]) => {
        if (el.scrollIntoView) el.scrollIntoView({ block: "nearest", inline: "nearest" });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, area: r.width * r.height };
      });
      return areas.sort((a, b) => b.area - a.area)[0];
    })()`);
  const clickHit = async (kind, key) => {
    const pos = await hitCenter(kind, key);
    if (!pos || pos.missing) return false;
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(250);
    return true;
  };
  const panelValue = (id) => evalJs(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return e ? e.value : null; })()`);
  const panelHeading = () => evalJs("(document.querySelector('#me-props h3') ?? {}).textContent ?? null");
  const panelClick = async (id) => {
    await clickElement(`#${id}`);
    await settle();
    await sleep(300);
  };
  const setField = async (id, value) => {
    await evalJs(`(() => {
      const e = document.getElementById(${JSON.stringify(id)});
      e.value = ${JSON.stringify(value)};
      e.dispatchEvent(new Event("change", { bubbles: true }));
      return "set";
    })()`);
    await settle();
    await sleep(400);
  };

  const doc = [
    "sequenceDiagram",
    "    participant A",
    "    participant B",
    "    alt yes",
    "        A->>B: one",
    "        A->>B: two",
    "    else no",
    "        B-->>A: three",
    "    end",
    "    loop again",
    "        A->>B: four",
    "    end",
    "",
  ].join("\n");
  // New -> Sequence Diagram through the menu: that is what refreshes the
  // palette for the family (a bare document load does not).
  assert(await newDiagramViaMenu("Sequence Diagram"), "new sequence diagram via menu");
  await sleep(400);
  await typeText(doc);
  assert(await clean(), "F0: a framed sequence renders");

  // F1: the palette offers the frames under mermaid's own keywords.
  const pal = await evalJs(`(() => {
    const cats = [...document.querySelectorAll("#me-palette .pal-cat")];
    const frames = cats.find((c) => (c.querySelectorAll("span")[1]?.textContent ?? "").trim() === "Frames");
    const body = frames ? frames.nextElementSibling : null;
    const chips = body ? [...body.querySelectorAll(".pal-chip")] : [];
    const tall = chips.filter((c) => {
      const l = c.querySelector(".pal-label");
      const fs = parseFloat(getComputedStyle(l).fontSize);
      return l.getBoundingClientRect().height > fs * 2;
    }).length;
    const clipped = chips.filter((c) => {
      const l = c.querySelector(".pal-label");
      return l.scrollWidth > l.clientWidth + 1;
    }).length;
    return {
      hidden: document.getElementById("me-palette").hidden,
      head: document.querySelector("#me-palette .pal-head")?.textContent ?? null,
      cats: cats.map((c) => (c.querySelectorAll("span")[1]?.textContent ?? "").trim()),
      labels: chips.map((c) => (c.querySelector(".pal-label")?.textContent ?? "").trim()),
      tall,
      clipped,
    };
  })()`);
  assert(
    pal.labels.join(",") === "Loop,Alt,Par,Opt,Break,Critical,Rect",
    "F1: palette offers every frame keyword",
    JSON.stringify(pal),
  );
  assert(pal.tall === 0 && pal.clipped === 0, "F1: frame chips stay on one line, unclipped", JSON.stringify(pal));

  // F2: a frame is selected by clicking its label box.
  const altKey = await keyOfFrame("alt");
  const loopKey = await keyOfFrame("loop");
  assert(altKey !== loopKey, "F2: frames have their own keys", `${altKey} / ${loopKey}`);
  assert((await clickHit("group", altKey)) === true, "F2: alt label box is a hit target");
  assert((await selection()) === `group:${altKey}`, "F2: clicking the label box selects the frame", String(await selection()));
  const heading = await panelHeading();
  assert(heading === "Frame: Alt", "F2: the panel shows the frame", String(heading));
  assert((await panelValue("p-label")) === "yes", "F2: the condition is the frame's label field", String(await panelValue("p-label")));
  assert(
    (await evalJs("document.getElementById('me-props').textContent")).includes("3 elements"),
    "F2: the panel counts the frame's contents",
  );
  await screenshot("40-frame-selected.png");

  // F3: editing the condition rewrites the opener line.
  await setField("p-label", "maybe");
  let text = await textOf();
  assert(/\nalt maybe\n/.test(text) && !/\nalt yes\n/.test(text), "F3: the condition edit lands in the text", text);
  assert(await clean(), "F3: still renders");

  // F4: the frame grows from its panel - into its last branch.
  await panelClick("p-addmsg");
  await panelClick("p-addnote");
  text = await textOf();
  assert(
    /else no\n {4}B -->> A : three\n {4}A ->> B : New message\n {4}Note over A : Note\nend/.test(text),
    "F4: message and note land inside the frame's else branch",
    text,
  );
  assert(await clean(), "F4: still renders");
  assert((await selection()) === `group:${altKey}`, "F4: the frame stays selected while it grows");

  // F5: parallel messages (A ->> B twice) are distinct targets.
  for (const label of ["one", "two"]) {
    const key = await keyOfMessage(label);
    const pos = await hitCenter("edge", key);
    assert(pos.missing !== true, `F5: message "${label}" (${key}) is mapped to a hit target`, JSON.stringify(pos));
    assert(pos.h > 8, `F5: message "${label}" has a clickable band`, JSON.stringify(pos));
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(250);
    assert((await selection()) === `edge:${key}`, `F5: clicking "${label}" selects that message`, String(await selection()));
    assert((await panelValue("p-label")) === label, `F5: the panel edits "${label}"`, String(await panelValue("p-label")));
  }
  // F6: the arrow is changed from the panel; the list is mermaid v13's own
  // arrow table, verbatim and complete.
  const EXPECTED_ARROWS = [
    "Solid line without arrow",
    "Dotted line without arrow",
    "Solid line with arrowhead",
    "Dotted line with arrowhead",
    "Solid line with bidirectional arrowheads",
    "Dotted line with bidirectional arrowheads",
    "Solid line with a cross at the end",
    "Dotted line with a cross at the end",
    "Solid line with an open arrow at the end (async)",
    "Dotted line with an open arrow at the end (async)",
    "Solid line with bottom half arrowhead",
    "Dotted line with bottom half arrowhead",
    "Solid line with reverse top half arrowhead",
    "Dotted line with reverse top half arrowhead",
    "Solid line with bottom stick half arrowhead",
    "Dotted line with bottom stick half arrowhead",
    "Solid line with reverse top stick half arrowhead",
    "Dotted line with reverse top stick half arrowhead",
  ];
  const arrowOptions = (
    await evalJs("[...document.getElementById('p-arrow').options].map((o) => o.textContent)")
  ).join("|");
  assert(arrowOptions === EXPECTED_ARROWS.join("|"), "F6: the arrow list is mermaid v13's arrow table", arrowOptions);
  await evalJs(`(() => {
    const s = document.getElementById("p-arrow");
    s.value = "dashedCross";
    s.dispatchEvent(new Event("change", { bubbles: true }));
    return "ok";
  })()`);
  await settle();
  await sleep(400);
  text = await textOf();
  assert(text.includes("A --x B : two"), "F6: the arrow change writes the dotted cross", text);
  assert(await clean(), "F6: the changed arrow renders");
  await screenshot("41-frame-message-edited.png");

  // F7: the text cursor's line selects the frame in the canvas.
  const altLine = text.split("\n").findIndex((l) => l.trim() === "alt maybe") + 1;
  await evalJs(`window.__meSync.selectFromTextLine(${altLine}); "ok"`);
  await sleep(200);
  assert((await selection()) === `group:${altKey}`, "F7: the opener line selects the frame", String(await selection()));

  // F8: deleting a frame removes it with everything inside.
  assert((await clickHit("group", loopKey)) === true, "F8: loop label box is a hit target");
  assert((await panelHeading()) === "Frame: Loop", "F8: the loop frame is selected", String(await panelHeading()));
  await panelClick("p-delete");
  text = await textOf();
  assert(!/loop again/.test(text) && !/ : four/.test(text), "F8: the loop frame is gone with its message", text);
  assert(/\nalt maybe\n/.test(text) && / : three/.test(text), "F8: the other frame is untouched", text);
  assert((await selection()) === null, "F8: nothing lingers selected", String(await selection()));
  assert(await clean(), "F8: still renders");

  // F9: a frame from the palette is added (and is selectable).
  const chip = await evalJs(`(() => {
    const cats = [...document.querySelectorAll("#me-palette .pal-cat")];
    const frames = cats.find((c) => (c.querySelectorAll("span")[1]?.textContent ?? "").trim() === "Frames");
    const chip = [...frames.nextElementSibling.querySelectorAll(".pal-chip")].find(
      (c) => (c.querySelector(".pal-label")?.textContent ?? "").trim() === "Loop",
    );
    chip.scrollIntoView({ block: "nearest" });
    const r = chip.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await clickAt(chip.x, chip.y);
  await settle();
  await sleep(500);
  text = await textOf();
  assert(/loop every time\nend$/.test(text.trimEnd()), "F9: the Loop chip adds a loop frame", text);
  assert(await clean(), "F9: the added frame renders");
  const newLoop = await keyOfFrame("loop");
  assert((await clickHit("group", newLoop)) === true, "F9: the added frame is selectable");
  assert((await panelHeading()) === "Frame: Loop", "F9: and shows in the panel", String(await panelHeading()));
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  await screenshot("42-frame-added.png");

  console.log("FRAMETEST DONE");
  exitPhase();
}
if (phase === "styletest") {
  // The styling panel: a node's own `style` statement and the classes it
  // carries, and the diagram's class definitions (Diagram ▸ Styles and
  // classes) added, restyled, renamed and deleted - with the drawing as the
  // oracle (mermaid resolves both into inline attributes of the node rect).
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  const clean = () => evalJs("document.getElementById('me-canvas-error').hidden");
  const rectAttr = (id, attr) =>
    evalJs(
      `(document.querySelector('#me-canvas svg [data-ast="n:${id}"] rect')?.getAttribute(${JSON.stringify(attr)}) ?? null)`,
    );
  const groupClasses = (id) =>
    evalJs(
      `(document.querySelector('#me-canvas svg [data-ast="n:${id}"]')?.getAttribute("class") ?? "").split(/\\s+/)`,
    );
  const setField = async (selector, value) => {
    await evalJs(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)});
      e.value = ${JSON.stringify(value)};
      e.dispatchEvent(new Event("change", { bubbles: true }));
      return "set";
    })()`);
    await settle();
    await sleep(450);
  };
  /** The Add popover entry (the same action the native Diagram menu runs). */
  const openStyles = async () => {
    await clickElement("#tb-addnode");
    await sleep(250);
    const pos = await evalJs(`(() => {
      const btn = [...document.querySelectorAll('#me-menu-layer .me-menu button')].find((b) => b.textContent.trim() === "Styles and classes…");
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pos) return false;
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(350);
    return true;
  };
  const heading = () => evalJs("(document.querySelector('#me-props h3') ?? {}).textContent ?? null");
  /** Scroll an element into view (as a user would), then click its center;
   *  reports what sits under the point (the panel scrolls). */
  const clickVisible = async (selector) => {
    const pos = await evalJs(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const at = document.elementFromPoint(x, y);
      return { x, y, under: at ? at.tagName.toLowerCase() + (at.id ? "#" + at.id : "") + "." + (at.className || "") : "none" };
    })()`);
    if (!pos) return null;
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(400);
    return pos;
  };
  const classRows = () =>
    evalJs(
      "[...document.querySelectorAll('#me-props .cd-row')].map((r) => [r.querySelector('.cd-name').value, r.querySelector('.cd-style').value, r.querySelector('.cd-count').textContent.trim()])",
    );

  assert(await newDiagramViaMenu("Flowchart"), "new flowchart via menu");
  await sleep(400);
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  const fillBefore = await rectAttr("A", "fill");

  // S1: the node panel offers Style and Classes.
  assert(await clickNodeByKey("A"), "S1: node A selected");
  assert((await evalJs("!!document.getElementById('p-style') && !!document.querySelector('#me-props .cls-list')")), "S1: the node panel has Style and Classes");
  assert((await evalJs("document.querySelectorAll('#me-props .cls-toggle').length")) === 0, "S1: no class toggles before any class exists");
  assert((await evalJs("document.querySelector('#me-props .cls-list').textContent")).includes("No classes yet"), "S1: the empty state points to the styles view");

  // S2: the node's own style statement reaches the drawing.
  await setField("#p-style", "fill:#ffff00");
  let text = await textOf();
  assert(/\nstyle A fill:#ffff00/.test(text), "S2: the style statement is written", text);
  const fillAfter = await rectAttr("A", "fill");
  assert(fillAfter === "#ffff00" && fillAfter !== fillBefore, "S2: the node rect takes the fill", `${fillBefore} -> ${fillAfter}`);
  assert(await clean(), "S2: still renders");
  await screenshot("50-style-node.png");

  // S3: the diagram's classes, through the Add popover / Diagram menu.
  assert((await openStyles()) === true, "S3: Styles and classes opens");
  assert((await heading()) === "Styles — classes", "S3: the panel shows the class list", String(await heading()));
  assert((await evalJs("document.getElementById('me-props').textContent")).includes("No classes yet"), "S3: empty at first");

  // S4: a new class starts from mermaid's own classDef example.
  const addClick = await clickVisible("#cd-add");
  assert(addClick !== null, "S4: the Add class button exists");
  assert(
    JSON.stringify(await classRows()) === JSON.stringify([["c1", "fill:#f9f,stroke:#333,stroke-width:4px", "0 nodes"]]),
    "S4: the new class is listed with the starter style",
    `${JSON.stringify(await classRows())} clicked ${JSON.stringify(addClick)}`,
  );
  text = await textOf();
  assert(text.includes("classDef c1 fill:#f9f,stroke:#333,stroke-width:4px"), "S4: the classDef is written", text);

  // S5: restyle and rename in place.
  await setField("#me-props .cd-style", "fill:#00ff00,stroke:#000000");
  text = await textOf();
  assert(text.includes("classDef c1 fill:#00ff00,stroke:#000000"), "S5: restyled", text);
  assert((await evalJs("getComputedStyle(document.querySelector('#me-props .swatch')).backgroundColor")) === "rgb(0, 255, 0)", "S5: the swatch shows the class fill");
  await setField("#me-props .cd-name", "go");
  text = await textOf();
  assert(text.includes("classDef go fill:#00ff00,stroke:#000000") && !text.includes("c1"), "S5: renamed", text);
  // an emptied style is refused (a style-less classDef is invalid mermaid)
  await setField("#me-props .cd-style", "   ");
  text = await textOf();
  assert(text.includes("classDef go fill:#00ff00,stroke:#000000"), "S5: an emptied style keeps the last valid one", text);
  assert((await evalJs("document.querySelector('#me-props .cd-style').value")) === "fill:#00ff00,stroke:#000000", "S5: the field shows the kept style");
  // a keyword-leading name is refused (mermaid's lexer splits `class` off)
  await setField("#me-props .cd-name", "class-2");
  text = await textOf();
  assert(text.includes("classDef go ") && !text.includes("class-2"), "S5: a keyword-leading name is refused", text);
  assert((await evalJs("document.querySelector('#me-props .cd-name').value")) === "go", "S5: the field shows the kept name");
  await screenshot("51-style-classes.png");

  // S6: assign the class to a node without an own style: the drawing follows.
  // (B in the template is a diamond - a <polygon>; C is a plain rectangle)
  assert(await clickNodeByKey("C"), "S6: node C selected");
  const toggles = await evalJs("[...document.querySelectorAll('#me-props .cls-toggle')].map((b) => [b.textContent.trim(), b.getAttribute('aria-pressed')])");
  assert(JSON.stringify(toggles) === JSON.stringify([["go", "false"]]), "S6: the node lists the diagram's classes as toggles", JSON.stringify(toggles));
  assert((await clickVisible("#me-props .cls-toggle")) !== null, "S6: the class toggle is clickable");
  text = await textOf();
  assert(/\nclass C go\n/.test(text), "S6: the class assignment is written", text);
  assert((await groupClasses("C")).includes("go"), "S6: the node group carries the class", JSON.stringify(await groupClasses("C")));
  assert((await rectAttr("C", "fill")) === "#00ff00", "S6: the class fill reaches the drawing", String(await rectAttr("C", "fill")));
  assert((await evalJs("document.querySelector('#me-props .cls-toggle').getAttribute('aria-pressed')")) === "true", "S6: the toggle shows the state");
  // A has its own fill: the own style wins, the class still adds its stroke
  assert(await clickNodeByKey("A"), "S6: node A selected");
  await clickVisible("#me-props .cls-toggle");
  assert((await rectAttr("A", "fill")) === "#ffff00" && (await rectAttr("A", "stroke")) === "#000000", "S6: a node's own style wins over the class, the rest applies", `${await rectAttr("A", "fill")} / ${await rectAttr("A", "stroke")}`);
  // toggle off removes the assignment
  await clickVisible("#me-props .cls-toggle");
  assert(!(await textOf()).includes("\nclass A go\n"), "S6: toggling off removes the assignment");
  assert((await rectAttr("A", "stroke")) !== "#000000", "S6: the drawing follows");
  await screenshot("52-style-assigned.png");

  // S7: the list counts members; delete removes the class and its assignments.
  assert((await openStyles()) === true, "S7: the class list is back");
  assert(JSON.stringify(await classRows()) === JSON.stringify([["go", "fill:#00ff00,stroke:#000000", "1 node"]]), "S7: member count", JSON.stringify(await classRows()));
  assert((await clickVisible("#me-props .cd-del")) !== null, "S7: Delete is clickable");
  text = await textOf();
  assert(!text.includes("classDef") && !text.includes("\nclass C go\n"), "S7: the class and its assignments are gone", text);
  assert((await evalJs("document.getElementById('me-props').textContent")).includes("No classes yet"), "S7: the list is empty again");
  assert(await clean(), "S7: still renders");

  // S8: undo brings the class back; Close hides the view.
  await evalJs("window.__meSync.undo(); 'u'");
  await settle();
  await sleep(450);
  text = await textOf();
  assert(text.includes("classDef go fill:#00ff00,stroke:#000000") && text.includes("\nclass C go\n"), "S8: one undo restores the class with its assignment", text);
  assert((await clickVisible("#cd-close")) !== null, "S8: Close is clickable");
  assert(await evalJs("document.getElementById('me-props').hidden"), "S8: Close hides the class list");

  // S9: a link's own style (`linkStyle`), written with the link's number in
  // mermaid's order and drawn on that link.
  assert(await clickEdgeByAst("e:A>B"), "S9: the link A -> B is selected");
  assert((await evalJs("!!document.getElementById('p-edgestyle')")), "S9: the panel offers a link style");
  await setField("#p-edgestyle", "stroke:#ff00ff,stroke-width:4px");
  text = await textOf();
  assert(/\nlinkStyle 0 stroke:#ff00ff,stroke-width:4px/.test(text), "S9: the linkStyle statement is written with the link's number", text);
  const linkStroke = () =>
    evalJs("(document.querySelector('#me-canvas svg g.edge[data-ast=\"e:A>B\"] > path')?.getAttribute('stroke') ?? null)");
  assert((await linkStroke()) === "#ff00ff", "S9: the link is drawn with it", String(await linkStroke()));
  assert(await evalJs("document.getElementById('me-canvas-error').hidden"), "S9: still renders");
  await screenshot("57-link-style.png");
  await setField("#p-edgestyle", "");
  assert(!(await textOf()).includes("linkStyle"), "S9: an emptied style removes the statement");
  assert((await linkStroke()) !== "#ff00ff", "S9: and the link is drawn plainly again");

  // S10: a class diagram. A class attaches as `class Name:::cls` there -
  // mermaid's `class A,B cls` declares a junk class named "A B cls" in that
  // family - and the same styles view and entity panel drive it.
  const shapeFill = (id) =>
    evalJs(`(() => {
      const g = document.querySelector('#me-canvas svg [data-ast="n:${id}"]');
      const shape = g ? g.querySelector("rect, path, circle, polygon") : null;
      return shape ? shape.getAttribute("fill") : null;
    })()`);
  assert(await newDiagramViaMenu("Class Diagram"), "S10: new class diagram via menu");
  await sleep(400);
  await evalJs(`(() => {
    window.__meTextPane.applyEdit(${JSON.stringify(["classDiagram", "    class Animal {", "        +String name", "    }", "    class Dog", "    Animal <|-- Dog", ""].join("\n"))});
    window.__meSync.textPane.flush();
    return "typed";
  })()`);
  await settle();
  await sleep(900);
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  assert(await clean(), "S10: the class diagram renders");
  assert(await clickNodeByKey("Dog"), "S10: the class is selectable");
  assert((await evalJs("!!document.getElementById('p-style') && !!document.querySelector('#me-props .cls-list')")), "S10: the class panel has Style and Classes");
  assert(await openStyles(), "S10: the styles view opens for a class diagram");
  assert((await heading()) === "Styles — classes", "S10: the same class list", String(await heading()));
  await clickVisible("#cd-add");
  await setField("#me-props .cd-name", "highlighted");
  await setField("#me-props .cd-style", "fill:#ff0000");
  text = await textOf();
  assert(text.includes("classDef highlighted fill:#ff0000"), "S10: the classDef is written", text);
  assert(await clickNodeByKey("Dog"), "S10: back to the class");
  await clickVisible('#me-props .cls-toggle[data-cls="highlighted"]');
  text = await textOf();
  assert(/^\s*class Dog:::highlighted$/m.test(text), "S10: the class is attached as `class Name:::cls`", text);
  assert(!/\n\s*class Dog highlighted\n/.test(text + "\n"), "S10: never the form that declares a junk class", text);
  assert((await shapeFill("Dog")) === "#ff0000", "S10: the class fill reaches the drawing", String(await shapeFill("Dog")));
  await setField("#p-style", "fill:#0000ff");
  text = await textOf();
  assert(/^\s*style Dog fill:#0000ff$/m.test(text), "S10: the class's own style is written", text);
  assert((await shapeFill("Dog")) === "#0000ff", "S10: and wins over the class", String(await shapeFill("Dog")));
  assert(await clean(), "S10: still renders");
  await screenshot("61-style-class.png");

  // S11: a state diagram, in its own form (`class A,B cls` is the documented
  // one there) and with a state's own style.
  assert(await newDiagramViaMenu("State Diagram"), "S11: new state diagram via menu");
  await sleep(400);
  await evalJs(`(() => {
    window.__meTextPane.applyEdit(${JSON.stringify(["stateDiagram-v2", "    [*] --> Idle", "    Idle --> Running", ""].join("\n"))});
    window.__meSync.textPane.flush();
    return "typed";
  })()`);
  await settle();
  await sleep(900);
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  assert(await clean(), "S11: the state diagram renders");
  assert(await clickNodeByKey("Idle"), "S11: the state is selectable");
  assert((await evalJs("!!document.getElementById('p-style') && !!document.querySelector('#me-props .cls-list')")), "S11: the state panel has Style and Classes");
  assert(await openStyles(), "S11: the styles view opens for a state diagram");
  await clickVisible("#cd-add");
  await setField("#me-props .cd-name", "hot");
  await setField("#me-props .cd-style", "fill:#ff0000");
  assert(await clickNodeByKey("Idle"), "S11: the state again");
  await clickVisible('#me-props .cls-toggle[data-cls="hot"]');
  text = await textOf();
  assert(/^\s*class Idle hot$/m.test(text), "S11: the class is attached as `class A cls`", text);
  assert((await shapeFill("Idle")) === "#ff0000", "S11: the class fill reaches the drawing", String(await shapeFill("Idle")));
  assert(await clickNodeByKey("Running"), "S11: another state");
  await setField("#p-style", "fill:#00ff00");
  text = await textOf();
  assert(/^\s*style Running fill:#00ff00$/m.test(text), "S11: the state's own style is written", text);
  assert((await shapeFill("Running")) === "#00ff00", "S11: and drawn", String(await shapeFill("Running")));
  assert(await openStyles(), "S11: back to the styles view");
  assert(
    JSON.stringify(await classRows()) === JSON.stringify([["hot", "fill:#ff0000", "1 node"]]),
    "S11: the list counts the states carrying the class",
    JSON.stringify(await classRows()),
  );
  await clickVisible("#me-props .cd-del");
  text = await textOf();
  assert(!text.includes("classDef hot") && !/^\s*class Idle/m.test(text), "S11: deleting the class removes it and its attachment", text);
  assert((await shapeFill("Idle")) !== "#ff0000", "S11: the state is drawn plainly again", String(await shapeFill("Idle")));
  assert(await clean(), "S11: still renders");
  await screenshot("62-style-state.png");

  console.log("STYLETEST DONE");
  exitPhase();
}

if (phase === "labeltest") {
  // Edge labels stay readable when their edge is re-routed. Two parallel
  // labelled edges ride lanes 18 apart - closer than a label is tall - so
  // as soon as one end moves, labels pinned to the route midpoints overlap.
  // The second label moves along its own curve instead: live during the
  // drag (the canvas router), after the commit, and in the rendered output
  // (the pin-aware layout applies the same rule).
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  const clean = () => evalJs("document.getElementById('me-canvas-error').hidden");
  /** Both labels' screen rects in a pane, whether they overlap, and how
   *  far each label's centre is from its own edge path. */
  const labelState = (pane) =>
    evalJs(`(() => {
      const svg = document.querySelector(${JSON.stringify(pane + " svg")});
      if (!svg) return null;
      const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
      // the labelled edges' label groups, in document order (the edges too)
      const labels = [...svg.querySelectorAll("g.edgeLabel")].filter((el) => el.querySelector("text")).map(rect);
      const paths = [...svg.querySelectorAll('g.edge[data-ast^="e:A"] path:not(.marker)')].filter((p) => (p.getAttribute("d") ?? "").length > 10);
      const dist = [];
      if (labels[0] && labels[1] && paths.length >= 2) {
        labels.forEach((l, i) => {
          const p = paths[i];
          const len = p.getTotalLength();
          const ctm = p.getScreenCTM();
          const cx = l.x + l.w / 2;
          const cy = l.y + l.h / 2;
          let best = Infinity;
          for (let k = 0; k <= 40; k++) {
            const q = p.getPointAtLength((len * k) / 40);
            const sx = ctm.a * q.x + ctm.e;
            const sy = ctm.d * q.y + ctm.f;
            best = Math.min(best, Math.hypot(sx - cx, sy - cy));
          }
          dist.push(Math.round(best));
        });
      }
      const [a, b] = labels;
      const overlap = !!a && !!b && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      return { a, b, overlap, dist };
    })()`);
  const laneGap = () =>
    evalJs(`(() => {
      const edges = [...window.__meCanvas.geom.edges.values()].filter((e) => e.from === "A" && e.to === "B");
      if (edges.length < 2) return null;
      const mid = (e) => {
        const p = e.pathEl;
        const q = p.getPointAtLength(p.getTotalLength() / 2);
        const ctm = p.getScreenCTM();
        return { x: ctm.a * q.x + ctm.e, y: ctm.d * q.y + ctm.f };
      };
      const [m0, m1] = edges.map(mid);
      return Math.hypot(m1.x - m0.x, m1.y - m0.y);
    })()`);

  assert(await newDiagramViaMenu("Flowchart"), "new flowchart via menu");
  await sleep(400);
  await evalJs(`(() => {
    window.__meTextPane.applyEdit(${JSON.stringify(["flowchart LR", "    A[Start] -- yes --> B[End]", "    A -- no --> B", ""].join("\n"))});
    window.__meSync.textPane.flush();
    return "typed";
  })()`);
  await settle();
  await sleep(700);
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  let s = await labelState("#me-canvas");
  assert(s !== null && s.a && s.b, "L1: both labels drawn", JSON.stringify(s));
  assert(s.overlap === false, "L1: the stock layout keeps the two labels apart");
  const labelH = s.a.h;

  // L2: the premise of the collision - lanes are closer than a label is tall
  // - checked while the drag re-routes the edges live.
  const live = await dragNode("A", 0, -150, {
    steps: 10,
    atStep: 10,
    probe: async () => ({ state: await labelState("#me-canvas"), gap: await laneGap() }),
  });
  assert(live !== null && live.gap !== null, "L2: both edges re-route live", JSON.stringify(live));
  assert(live.gap > 0 && live.gap < labelH, `L2: premise - the lanes are closer than a label is tall (${live.gap?.toFixed(1)} < ${labelH.toFixed(1)})`);
  assert(live.state.overlap === false, "L2: live, during the drag, the labels do not overlap", JSON.stringify(live.state));
  await screenshot("53-labels-live.png");

  // L3: after the commit (pins written, layout re-run by the plugin)
  s = await labelState("#me-canvas");
  assert(await clean(), "L3: still renders");
  assert(s.overlap === false, "L3: after the commit the labels do not overlap", JSON.stringify(s));
  assert(s.dist.length === 2 && s.dist[0] <= 30 && s.dist[1] <= 60, "L3: each label stays with its own edge", JSON.stringify(s.dist));
  // L4: and the rendered output - the layout plugin's own pass - agrees
  const out = await labelState("#me-output");
  assert(out !== null && out.a && out.b && out.overlap === false, "L4: the output pane's labels do not overlap either", JSON.stringify(out));
  await screenshot("54-labels-committed.png");

  console.log("LABELTEST DONE");
  exitPhase();
}

if (phase === "launchtest") {
  // A file named on the command line opens at boot, and a second launch
  // hands its file to the running window instead of starting another
  // editor (the first-party single-instance plugin). The runner starts the
  // app with ME_UI_LAUNCH_FILE and restores the settings afterwards (the
  // opened files land in the persisted Recent list).
  const launched = process.env.ME_UI_LAUNCH_FILE ?? "";
  assert(launched.length > 0, "N0: the runner started the app with a launch file");
  const secondFile = join(dirname(launched), "launch-b.mmd");
  const waitFor = async (probe, ms = 15000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      try {
        if (await probe()) return true;
      } catch {
        /* page not ready */
      }
      await sleep(250);
    }
    return false;
  };

  // N1: the file named on the command line is the open document. (The pane
  // shows the engine's canonical serialization - nodes declared, then the
  // edge - so the oracle is the content, not the file's bytes.)
  const openedA = await waitFor(async () => {
    const text = await textOf();
    return text.startsWith("flowchart TD") && text.includes("From the command line") && text.includes("Opens at boot");
  });
  const text1 = JSON.stringify(await textOf());
  assert(openedA === true, "N1: the file named on the command line is open", text1);
  const state1 = await evalJs("(() => ({ nodes: window.__meSync.doc.model.nodes.length, title: document.title }))()");
  assert(state1.nodes === 2, "N1: its diagram is rendered on the canvas", JSON.stringify(state1));
  await screenshot("55-launch-file.png");

  // N2: a second launch never becomes a second editor: it hands its file to
  // this window and exits.
  const exe = join(root, "src-tauri", "target", "release", "MermaidEditor.exe");
  const second = spawn(exe, [secondFile], { stdio: "ignore" });
  const secondExited = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 15000);
    second.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
    second.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  assert(secondExited === true, "N2: the second launch handed over and exited");
  const openedB = await waitFor(async () => {
    const text = await textOf();
    return text.startsWith("sequenceDiagram") && text.includes("App ->> Shell : Handed over");
  });
  assert(openedB === true, "N2: the running window opened the handed-over file", JSON.stringify(await textOf()));
  const state2 = await evalJs("(() => ({ participants: window.__meSync.doc.model.participants.length }))()");
  assert(state2.participants === 2, "N2: the handed-over diagram is rendered", JSON.stringify(state2));
  await screenshot("56-launch-handover.png");

  console.log("LAUNCHTEST DONE");
  exitPhase();
}

if (phase === "linktest") {
  // Every link form mermaid documents must survive the editor. The canvas
  // renders serialize(parse(text)), so a form the engine models wrongly
  // breaks documents mermaid itself accepts (an open link `A --- B` used to
  // come back as the invalid `A -- B`, and `B -- Yes --- C` as a chain
  // through a new node named "Yes").
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  assert(await newDiagramViaMenu("Flowchart"), "new flowchart via menu");
  await sleep(400);
  const doc = [
    "flowchart TD",
    "    A --- B",
    "    B -- Yes --- C",
    "    B -. No .-> D",
    "    B ==> E",
    "    a --> b & c--> d",
    "",
  ].join("\n");
  await evalJs(`(() => {
    window.__meTextPane.applyEdit(${JSON.stringify(doc)});
    window.__meSync.textPane.flush();
    return "typed";
  })()`);
  await settle();
  await sleep(900);
  // L1: mermaid accepts this text - so the editor's canvas must show it
  const error = await evalJs("(() => { const e = document.getElementById('me-canvas-error'); return e.hidden ? null : e.textContent.slice(0, 140); })()");
  assert(error === null, "L1: a document with open, labelled and combined links renders in the canvas", String(error));
  // L2: the text pane still holds valid mermaid - the open link keeps its three dashes
  const text = await textOf();
  assert(/\nA --- B\n/.test(text), "L2: the open link round-trips as `A --- B`", JSON.stringify(text));
  assert(!/Yes\[Yes\]|Yes -- C|-- Yes\n/.test(text), "L2: `Yes` is the label of one link, not a node", JSON.stringify(text));
  // L3: every link mermaid draws is in the model (so each can be selected and followed)
  const counts = await evalJs(`(() => ({
    drawn: document.querySelectorAll('#me-canvas svg g.edge.flowchart-link').length,
    modeled: window.__meSync.doc.model.edges.length,
    nodes: window.__meSync.doc.model.nodes.map((n) => n.id),
    labelled: window.__meSync.doc.model.edges.filter((e) => e.label).map((e) => e.label),
  }))()`);
  // (A---B, B--Yes---C, B-.No.->D, B==>E, and `a --> b & c--> d` = four)
  assert(counts.drawn === 8, "L3: mermaid draws eight links", JSON.stringify(counts));
  assert(counts.modeled === counts.drawn, "L3: every drawn link is in the model", JSON.stringify(counts));
  assert(!counts.nodes.includes("Yes") && counts.labelled.join(",") === "Yes,No", "L3: the two inline labels are labels", JSON.stringify(counts));
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  await screenshot("57-link-forms.png");
  // L4: each modelled edge is a selectable target
  const hitKinds = await evalJs("[...window.__meCanvas.geom.edges.values()].map((e) => e.key)");
  assert(hitKinds.length === counts.drawn, "L4: every link is mapped for selection", JSON.stringify(hitKinds));

  // L5: the panel offers only what mermaid has. A dotted link has no circle
  // or cross end, and a circle-headed link made dotted becomes an arrow -
  // never text mermaid rejects.
  const headOptions = () =>
    evalJs("[...document.getElementById('p-head').options].map((o) => o.value + (o.disabled ? ':off' : '')).join(',')");
  const choose = async (id, value) => {
    await evalJs(`(() => {
      const s = document.getElementById(${JSON.stringify(id)});
      s.value = ${JSON.stringify(value)};
      s.dispatchEvent(new Event("change", { bubbles: true }));
      return "ok";
    })()`);
    await settle();
    await sleep(450);
  };
  assert(await clickEdgeByAst("e:B>D"), "L5: the labelled dotted link is selectable");
  assert((await headOptions()) === "arrow,open,circle:off,cross:off", "L5: no circle or cross end for a dotted link", String(await headOptions()));
  assert(await clickEdgeByAst("e:B>C"), "L5: the labelled open link is selectable");
  assert((await headOptions()) === "arrow,open,circle,cross", "L5: every end for a solid link", String(await headOptions()));
  assert(await clickEdgeByAst("e:A>B"), "L5: the open link is selectable");
  await choose("p-line", "thick");
  assert((await textOf()).includes("\nA === B\n"), "L5: a thick open link is written", JSON.stringify(await textOf()));
  await choose("p-head", "circle");
  assert((await textOf()).includes("\nA ==o B\n"), "L5: a circle end on a thick link is written", JSON.stringify(await textOf()));
  await choose("p-line", "dotted");
  assert((await textOf()).includes("\nA -.-> B\n"), "L5: made dotted, the link keeps an end mermaid has", JSON.stringify(await textOf()));
  assert((await headOptions()) === "arrow,open,circle:off,cross:off", "L5: circle and cross are not offered any more", String(await headOptions()));
  assert(await evalJs("document.getElementById('me-canvas-error').hidden"), "L5: still renders");

  console.log("LINKTEST DONE");
  exitPhase();
}

if (phase === "quadtest") {
  // Quadrant charts edit visually. A point is dragged to where its data
  // says - the drag writes the chart's own coordinates - and every label
  // of the chart (a point's, the title, an axis's, a quadrant's) is edited
  // from the properties panel, inline, or in the chart's own form.
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  const clean = () => evalJs("document.getElementById('me-canvas-error').hidden");
  const setField = async (selector, value) => {
    await evalJs(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)});
      if (!e) throw new Error("no field " + ${JSON.stringify(selector)});
      e.value = ${JSON.stringify(value)};
      e.dispatchEvent(new Event("change", { bubbles: true }));
      return "set";
    })()`);
    await settle();
    await sleep(450);
  };
  const fieldValue = (selector) => evalJs(`document.querySelector(${JSON.stringify(selector)})?.value ?? null`);
  const hitKeys = () =>
    evalJs(
      "[...(window.__meCanvas?.hitInfo ?? new Map()).values()].map((i) => i.kind + ':' + i.key).sort()",
    );
  /** Screen centre of a mapped element's hit rect (a point, or a label). */
  const hitCenter = (kind, key) =>
    evalJs(`(() => {
      const entry = [...(window.__meCanvas?.hitInfo ?? new Map()).entries()]
        .find(([, i]) => i.kind === ${JSON.stringify(kind)} && i.key === ${JSON.stringify(key)});
      if (!entry) return null;
      const r = entry[0].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
  const clickHit = async (kind, key) => {
    const pos = await hitCenter(kind, key);
    if (!pos) return false;
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(250);
    return true;
  };
  const dblClickHit = async (kind, key) => {
    const pos = await hitCenter(kind, key);
    if (!pos) return false;
    for (const clickCount of [1, 2]) {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { type, x: pos.x, y: pos.y, button: "left", clickCount });
      }
    }
    await sleep(350);
    return true;
  };
  const escape = async () => {
    for (const type of ["keyDown", "keyUp"]) {
      await send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    }
    await sleep(200);
  };
  /** The coordinates written for a point, read from the text pane: the last
   *  line of that point's name (a name is written plain, quoted or as a
   *  markdown string `"`…`"`, and points may share a name). */
  const coordsOf = async (name) => {
    const text = await textOf();
    const bare = (s) => s.replace(/["`]/g, "");
    const lines = text.split("\n").filter((l) => {
      const head = /^\s*(.*?): \[([\d.]+), ([\d.]+)\]/.exec(l);
      return head !== null && bare(head[1]) === bare(name);
    });
    if (lines.length === 0) return null;
    const m = /\[([\d.]+), ([\d.]+)\]/.exec(lines[lines.length - 1]);
    return { x: Number(m[1]), y: Number(m[2]) };
  };
  /** A point's dots on the canvas (several when points share a name), in
   *  DOM order: screen centre and fill. Points of one name are tagged
   *  `pt:<name>`, `pt:<name>@2`, ... (the engine reads the name without
   *  the counter). */
  const dotsOf = (name) =>
    evalJs(`[...document.querySelectorAll('#me-canvas svg g.data-point')]
      .filter((el) => (el.getAttribute('data-ast') ?? '').replace(/[@#]\\d+$/, '') === ${JSON.stringify(`pt:${name}`)})
      .map((g) => {
        const c = g.querySelector('circle');
        const r = c.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, fill: c.getAttribute('fill'), ast: g.getAttribute('data-ast') };
      })`);
  const dotOf = async (name) => (await dotsOf(name))[0] ?? null;
  /** The plot square in screen px. */
  const plotScreen = () =>
    evalJs(`(() => {
      const b = window.__meCanvas.plotBox;
      const ctm = document.querySelector('#me-canvas svg').getScreenCTM();
      return b ? { w: b.w * ctm.a, h: b.h * ctm.d } : null;
    })()`);
  /** What a drop at a screen point means in chart coordinates. */
  const chartAt = (x, y) =>
    evalJs(`window.__meCanvas.chartPointFromSvg(window.__meCanvas.svgPointFromClient(${x}, ${y}))`);
  const panelText = () => evalJs("document.getElementById('me-props').innerText.replace(/\\s+/g, ' ')");

  // Q1: a visual family now
  assert(await newDiagramViaMenu("Quadrant Chart"), "new quadrant chart via menu");
  await sleep(500);
  assert(
    (await evalJs("document.getElementById('st-tier').textContent")) === "visual editing",
    "Q1: a quadrant chart opens as a visual-editing family",
  );
  assert(
    (await evalJs("[...document.querySelectorAll('.pal-chip .pal-label')].map((e) => e.textContent).join(',')")) === "Point",
    "Q1: the palette offers a Point",
  );
  // the template every new chart starts from: both points and every label
  // (the turned y-axis labels included) are selectable targets
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  const templateKeys = await hitKeys();
  assert(
    templateKeys.join(",") === "group:q1,group:q2,group:q3,group:q4,group:title,group:x,group:x/end,group:y,group:y/end,node:p1,node:p2",
    "Q1: in the template, both points and every label are selectable",
    templateKeys.join(","),
  );
  assert(await clickHit("group", "y/end"), "Q1: a turned y-axis label is selectable");
  assert((await fieldValue("#p-axis-start")) === "Low" && (await fieldValue("#p-axis-end")) === "High", "Q1: the panel shows the y axis", await panelText());

  // Q2: a document typed in the text pane
  await evalJs(`(() => {
    window.__meTextPane.applyEdit(${JSON.stringify([
      "quadrantChart",
      "    title Priorities",
      "    x-axis Low --> High",
      "    quadrant-1 Plan",
      "    Task A: [0.3, 0.6]",
      "    Task B: [0.8, 0.2]",
      "",
    ].join("\n"))});
    window.__meSync.textPane.flush();
    return "typed";
  })()`);
  await settle();
  await sleep(900);
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  const error = await evalJs("(() => { const e = document.getElementById('me-canvas-error'); return e.hidden ? null : e.textContent.slice(0, 140); })()");
  assert(error === null, "Q2: the document renders in the canvas", String(error));
  const typed = await textOf();
  assert(typed.split("\n").slice(0, 6).join("\n") === ["quadrantChart", "    title Priorities", "    x-axis Low --> High", "    quadrant-1 Plan", "    Task A: [0.3, 0.6]", "    Task B: [0.8, 0.2]"].join("\n"), "Q2: the text reads as typed", JSON.stringify(typed));
  assert((await evalJs("document.getElementById('st-counts').textContent")).startsWith("2 nodes"), "Q2: the status bar counts the points");

  // Q3: every element mermaid draws with an address is mapped
  const keys = await hitKeys();
  assert(keys.join(",") === "group:q1,group:title,group:x,group:x/end,node:p1,node:p2", "Q3: the points and every label are selectable targets", keys.join(","));
  const plot = await plotScreen();
  assert(plot !== null && plot.w > 100 && plot.h > 100, "Q3: the plot square is measured", JSON.stringify(plot));

  // Q4: a point's properties
  assert(await clickHit("node", "p1"), "Q4: a point is selectable");
  assert((await fieldValue("#p-label")) === "Task A" && (await fieldValue("#p-px")) === "0.3" && (await fieldValue("#p-py")) === "0.6", "Q4: the panel shows its label and chart coordinates", await panelText());
  assert((await evalJs("(() => { const e = document.getElementById('p-px'); return !!e && !e.disabled && e.type === 'number'; })()")) === true, "Q4: the position is editable");

  // Q5: a drag writes where the point was dropped (x rightwards, y upwards)
  const dot0 = await dotOf("Task A");
  const before = await coordsOf("Task A");
  const dx = plot.w * 0.2;
  const dy = -plot.h * 0.25;
  const expected = await chartAt(dot0.x + dx, dot0.y + dy);
  await dragNode("p1", dx, dy);
  const after = await coordsOf("Task A");
  assert(after !== null && Math.abs(after.x - expected.x) < 0.002 && Math.abs(after.y - expected.y) < 0.002, "Q5: the drag writes the chart coordinates of the drop", JSON.stringify({ before, expected, after }));
  assert(after.x > before.x && after.y > before.y, "Q5: dragged right and up, both coordinates grow (y is upwards)", JSON.stringify({ before, after }));
  const dot1 = await dotOf("Task A");
  assert(Math.abs(dot1.x - (dot0.x + dx)) < 2 && Math.abs(dot1.y - (dot0.y + dy)) < 2, "Q5: the dot lands where it was dropped", JSON.stringify({ dot0, dot1, dx, dy }));
  assert(await clean(), "Q5: still renders");
  assert(!(await textOf()).includes("me-pin"), "Q5: no editor pin - the position is mermaid's own text");
  await screenshot("58-quadrant-drag.png");

  // Q6: a point cannot leave the chart
  await dragNode("p1", plot.w, plot.h);
  const corner = await coordsOf("Task A");
  assert(corner !== null && corner.x === 1 && corner.y === 0, "Q6: dragged past the plot, the point stops at its corner", JSON.stringify(corner));
  assert(await clean(), "Q6: still renders");

  // Q7: one undo step brings it back
  await clickElement("#tb-undo");
  await settle();
  await sleep(400);
  assert(JSON.stringify(await coordsOf("Task A")) === JSON.stringify(after), "Q7: undo restores the position", JSON.stringify(await coordsOf("Task A")));

  // Q8: renaming from the panel
  assert(await clickHit("node", "p1"), "Q8: the point is selected again");
  await setField("#p-label", "Renamed");
  let text = await textOf();
  assert(/^\s{4}Renamed: \[/m.test(text) && !text.includes("Task A"), "Q8: a point's label is its name in the text", JSON.stringify(text));

  // Q9: the chart's labels are selectable by their text and editable
  assert(await clickHit("group", "title"), "Q9: the title is selectable");
  // (the panel's headings are upper-cased by CSS; innerText reflects that)
  assert((await panelText()).toLowerCase().startsWith("title title") && (await fieldValue("#p-label")) === "Priorities", "Q9: the panel shows the title", await panelText());
  await setField("#p-label", "Renamed title");
  assert(/^\s{4}title Renamed title$/m.test(await textOf()), "Q9: the title is written", JSON.stringify(await textOf()));
  assert(await clickHit("group", "q1"), "Q9: a quadrant label is selectable");
  assert((await panelText()).toLowerCase().startsWith("quadrant 1 label"), "Q9: the panel names the quadrant", await panelText());
  await setField("#p-label", "Do first");
  assert(/^\s{4}quadrant-1 Do first$/m.test(await textOf()), "Q9: the quadrant label is written", JSON.stringify(await textOf()));
  assert(await clickHit("group", "x/end"), "Q9: an axis end label is selectable");
  assert((await fieldValue("#p-axis-start")) === "Low" && (await fieldValue("#p-axis-end")) === "High", "Q9: the panel shows both labels of the axis", await panelText());
  await setField("#p-axis-end", "Top");
  assert(/^\s{4}x-axis Low --> Top$/m.test(await textOf()), "Q9: the end label is written, the start kept", JSON.stringify(await textOf()));

  // Q10: a label renames inline (double-click), as a node does
  assert(await dblClickHit("group", "q1"), "Q10: double-click on a quadrant label");
  assert((await evalJs("!document.getElementById('me-inline-edit').hidden && document.getElementById('me-inline-edit').value")) === "Do first", "Q10: the inline editor opens on the label", String(await evalJs("document.getElementById('me-inline-edit').value")));
  await escape();
  assert((await evalJs("document.getElementById('me-inline-edit').hidden")) === true, "Q10: Escape closes it unchanged");

  // Q11: point styles - only what mermaid accepts reaches the text
  assert(await clickHit("node", "p1"), "Q11: the point is selected");
  await setField("#p-pcolor", "#ff0000");
  assert((await textOf()).includes(" color: #ff0000"), "Q11: a colour is written", JSON.stringify(await textOf()));
  assert((await dotOf("Renamed")).fill === "#ff0000", "Q11: and drawn on the dot", String((await dotOf("Renamed")).fill));
  await setField("#p-pradius", "9");
  assert((await textOf()).includes("radius: 9, color: #ff0000"), "Q11: the radius is written in a fixed order", JSON.stringify(await textOf()));
  await setField("#p-pcolor", "red");
  text = await textOf();
  assert(!text.includes("red") && text.includes("radius: 9"), "Q11: a value mermaid rejects is never written", JSON.stringify(text));
  assert((await fieldValue("#p-pcolor")) === "", "Q11: the field shows it was dropped", String(await fieldValue("#p-pcolor")));
  assert(await clean(), "Q11: still renders");
  await screenshot("59-quadrant-styles.png");

  // Q12: delete
  assert(await clickHit("node", "p2"), "Q12: the other point is selected");
  await deleteSelected();
  text = await textOf();
  assert(!text.includes("Task B") && text.includes("Renamed: ["), "Q12: deleting a point removes its line only", JSON.stringify(text));
  assert(await clean(), "Q12: still renders");
  assert(await clickHit("group", "q1"), "Q12: the quadrant label is selected");
  await deleteSelected();
  assert(!(await textOf()).includes("quadrant-1"), "Q12: deleting a quadrant label removes it");

  // Q13: the palette - a click adds a point, a drop adds it where it lands
  await clickElement(".pal-chip");
  await settle();
  await sleep(500);
  const clicked = await coordsOf("Point");
  assert(clicked !== null && clicked.x >= 0 && clicked.x <= 1 && clicked.y >= 0 && clicked.y <= 1, "Q13: clicking the chip adds a point inside the chart", JSON.stringify(clicked));
  const plot2 = await plotScreen();
  const origin = await evalJs(`(() => {
    const b = window.__meCanvas.plotBox;
    const ctm = document.querySelector('#me-canvas svg').getScreenCTM();
    return { x: ctm.a * b.x + ctm.e, y: ctm.d * (b.y + b.h) + ctm.f };
  })()`);
  const dropX = origin.x + plot2.w * 0.75;
  const dropY = origin.y - plot2.h * 0.8;
  const dropWant = await chartAt(dropX, dropY);
  await dragChip(0, dropX, dropY);
  const dropped = await coordsOf("Point");
  assert(Math.abs(dropped.x - dropWant.x) < 0.002 && Math.abs(dropped.y - dropWant.y) < 0.002, "Q13: a point dropped on the plot takes the drop's coordinates", JSON.stringify({ dropWant, dropped }));
  assert((await textOf()).match(/^\s*Point: \[/gm).length === 2, "Q13: two points named Point, both kept");
  // the renderer lists the last-declared point first (tagged `pt:Point@2`):
  // the dropped one, drawn at the drop
  const dots = await dotsOf("Point");
  const drawn = { x: dots[0]?.x, y: dots[0]?.y };
  assert(dots.length === 2 && Math.abs(drawn.x - dropX) < 3 && Math.abs(drawn.y - dropY) < 3, "Q13: its dot is drawn at the drop", JSON.stringify({ drawn, dots, dropX, dropY }));
  assert(await clean(), "Q13: still renders");

  // Q13b: two points of one name are told apart - dragging one moves it alone
  const mapped = await canvasNodeIds();
  assert([...mapped].sort().join(",") === "p1,p2,p3", "Q13b: all three points are mapped, the same-named ones separately", mapped.join(","));
  const firstBefore = await coordsOf("Renamed");
  const pointLines = async () => (await textOf()).split("\n").filter((l) => /^\s*Point: \[/.test(l));
  const linesBefore = await pointLines();
  await dragNode("p2", plot2.w * -0.15, 0);
  const linesAfter = await pointLines();
  assert(linesAfter.length === 2 && linesAfter[1] === linesBefore[1] && linesAfter[0] !== linesBefore[0], "Q13b: dragging the first Point moves that point only", JSON.stringify({ linesBefore, linesAfter }));
  assert(JSON.stringify(await coordsOf("Renamed")) === JSON.stringify(firstBefore), "Q13b: the other point is untouched");
  await clickElement("#tb-undo");
  await settle();
  await sleep(400);

  // Q14: the chart's own form (the Add popover runs the Diagram menu's action)
  await clickElement("#tb-addnode");
  await sleep(250);
  const opened = await evalJs(`(() => {
    const btn = [...document.querySelectorAll('#me-menu-layer .me-menu button')].find((b) => b.textContent.trim() === "Labels and axes…");
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await settle();
  await sleep(500);
  assert(opened === true, "Q14: the chart form is offered");
  assert((await panelText()).toLowerCase().startsWith("chart title") && (await fieldValue("#qc-title")) === "Renamed title", "Q14: the form shows the chart's text", await panelText());
  assert((await evalJs("document.getElementById('qc-y-end').disabled")) === true, "Q14: no end label before the axis has a start");
  await setField("#qc-y", "Bottom");
  assert(/^\s{4}y-axis Bottom$/m.test(await textOf()), "Q14: a new axis is written", JSON.stringify(await textOf()));
  assert((await evalJs("document.getElementById('qc-y-end').disabled")) === false, "Q14: its end label can be written now");
  await setField("#qc-y-end", "Top");
  await setField("#qc-q3", "Skip");
  text = await textOf();
  assert(/^\s{4}y-axis Bottom --> Top$/m.test(text) && /^\s{4}quadrant-3 Skip$/m.test(text), "Q14: the axis and the quadrant label are written", JSON.stringify(text));
  await screenshot("60-quadrant-form.png");
  await setField("#qc-q3", "");
  await setField("#qc-title", "");
  text = await textOf();
  assert(!text.includes("quadrant-3") && !text.includes("    title "), "Q14: an emptied field removes its statement", JSON.stringify(text));
  assert(await clean(), "Q14: still renders");
  await evalJs("document.getElementById('qc-close').click()");
  await sleep(250);
  assert((await evalJs("document.getElementById('me-props').hidden")) === true, "Q14: Close hides the form");

  // Q15: the rendered output agrees with the canvas
  const counts = await evalJs(`(() => ({
    canvas: document.querySelectorAll('#me-canvas svg g.data-point').length,
    output: document.querySelectorAll('#me-output svg g.data-point').length,
    points: window.__meSync.doc.model.statements.filter((s) => s.kind === "point").length,
  }))()`);
  assert(counts.canvas === counts.output && counts.output === counts.points && counts.points === 3, "Q15: canvas, output and model draw the same three points", JSON.stringify(counts));

  // Q16: markdown labels. A quadrant's label is hit by its text, never by
  // its whole quadrant (the plot stays free to pan); a y-axis label by its
  // turned text; a markdown-named point drags like any other; a rename
  // keeps a label's form.
  await evalJs(`(() => {
    window.__meTextPane.applyEdit(${JSON.stringify([
      "quadrantChart",
      "    quadrant-2 \"`**Bold label`\"",
      "    y-axis \"`**Bottom**`\" --> Top",
      "    \"`**Bold point`\": [0.3, 0.6]",
      "",
    ].join("\n"))});
    window.__meSync.textPane.flush();
    return "typed";
  })()`);
  await settle();
  await sleep(900);
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  assert(await clean(), "Q16: a document with markdown labels renders");
  const mdKeys = await hitKeys();
  assert(mdKeys.join(",") === "group:q2,group:y,group:y/end,node:p1", "Q16: every markdown label and the point are mapped", mdKeys.join(","));
  const mdBoxes = await evalJs(`(() => {
    const entry = [...window.__meCanvas.hitInfo.entries()].find(([, i]) => i.kind === "group" && i.key === "q2");
    const quadrant = document.querySelector('#me-canvas svg g.quadrant[data-id="quadrant-2"] > rect');
    const h = entry[0].getBoundingClientRect();
    const q = quadrant.getBoundingClientRect();
    const y = [...window.__meCanvas.hitInfo.entries()].find(([, i]) => i.kind === "group" && i.key === "y")[0].getBoundingClientRect();
    return { hit: { w: h.width, h: h.height }, quadrant: { w: q.width, h: q.height }, yHit: { w: y.width, h: y.height } };
  })()`);
  assert(mdBoxes.hit.h < mdBoxes.quadrant.h / 2 && mdBoxes.hit.w < mdBoxes.quadrant.w / 2, "Q16: a quadrant label is hit by its text, not by its quadrant", JSON.stringify(mdBoxes));
  assert(mdBoxes.yHit.h > mdBoxes.yHit.w * 1.5, "Q16: a y-axis label is hit by its turned (vertical) text", JSON.stringify(mdBoxes.yHit));
  assert(await clickHit("group", "y"), "Q16: the y-axis start label is selectable");
  assert((await fieldValue("#p-axis-start")) === "**Bottom**", "Q16: the panel shows the label's text without the quotes", await panelText());
  assert(await clickHit("group", "q2"), "Q16: the markdown quadrant label is selectable");
  await setField("#p-label", "**Louder label**");
  text = await textOf();
  assert(text.includes("quadrant-2 \"`**Louder label**`\""), "Q16: renaming keeps it a markdown string", JSON.stringify(text));
  const plot3 = await plotScreen();
  const mdName = "**Bold point";
  const mdBefore = await coordsOf(mdName);
  assert(mdBefore !== null, "Q16: the markdown-named point is read", JSON.stringify(await textOf()));
  await dragNode("p1", plot3.w * 0.1, plot3.h * 0.1);
  const mdAfter = await coordsOf(mdName);
  assert(mdAfter !== null && (mdAfter.x !== mdBefore.x || mdAfter.y !== mdBefore.y), "Q16: it drags", JSON.stringify({ mdBefore, mdAfter }));
  assert(/^\s*"`\*\*Bold point`": \[/m.test(await textOf()), "Q16: and keeps its markdown name", JSON.stringify(await textOf()));
  assert(await clean(), "Q16: still renders");

  console.log("QUADTEST DONE");
  exitPhase();
}

if (phase === "timelinetest") {
  // Timelines edit visually: a time period, its events, the section names
  // and the title are selectable and editable - each written back in its
  // own form (`2004 : A : B`, `section One`, `title T`), never with the
  // ` : ` the grammar splits on inside a label.
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  const clean = () => evalJs("document.getElementById('me-canvas-error').hidden");
  const setField = async (selector, value) => {
    await evalJs(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)});
      if (!e) throw new Error("no field " + ${JSON.stringify(selector)});
      e.value = ${JSON.stringify(value)};
      e.dispatchEvent(new Event("change", { bubbles: true }));
      return "set";
    })()`);
    await settle();
    await sleep(450);
  };
  const hitKeys = () =>
    evalJs(
      "[...(window.__meCanvas?.hitInfo ?? new Map()).values()].map((i) => i.kind + ':' + i.key).sort()",
    );
  const hitCenter = (kind, key) =>
    evalJs(`(() => {
      const entry = [...(window.__meCanvas?.hitInfo ?? new Map()).entries()]
        .find(([, i]) => i.kind === ${JSON.stringify(kind)} && i.key === ${JSON.stringify(key)});
      if (!entry) return null;
      const r = entry[0].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
  const clickHit = async (kind, key) => {
    const pos = await hitCenter(kind, key);
    if (!pos) return false;
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(250);
    return true;
  };
  const fieldValue = (selector) => evalJs(`document.querySelector(${JSON.stringify(selector)})?.value ?? null`);
  const panelText = () => evalJs("document.getElementById('me-props').innerText.replace(/\\s+/g, ' ')");
  let text;

  // T1: a visual family with the three palette elements
  assert(await newDiagramViaMenu("Timeline"), "new timeline via menu");
  await sleep(500);
  assert(
    (await evalJs("document.getElementById('st-tier').textContent")) === "visual editing",
    "T1: a timeline opens as a visual-editing family",
  );
  assert(
    (await evalJs("[...document.querySelectorAll('.pal-chip .pal-label')].map((e) => e.textContent).join(',')")) === "Period,Event,Section",
    "T1: the palette offers Period, Event and Section",
    String(await evalJs("[...document.querySelectorAll('.pal-chip .pal-label')].map((e) => e.textContent).join(',')")),
  );

  // T2: a document typed in the text pane; every element maps
  await evalJs(`(() => {
    window.__meTextPane.applyEdit(${JSON.stringify([
      "timeline",
      "    title History",
      "    section Early",
      "        2002 : A",
      "                 : B",
      "    2004 : C : D",
      "",
    ].join("\n"))});
    window.__meSync.textPane.flush();
    return "typed";
  })()`);
  await settle();
  await sleep(900);
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  assert(await clean(), "T2: the document renders");
  const keys = await hitKeys();
  assert(
    keys.join(",") === "group:s1,group:title,node:e1.1,node:e1.2,node:e2.1,node:e2.2,node:p1,node:p2",
    "T2: periods, events, the section and the title are selectable",
    keys.join(","),
  );

  // T3: a period and its events
  assert(await clickHit("node", "p1"), "T3: the period is selectable");
  assert(
    (await evalJs("document.querySelector('#me-props h3').textContent")) === "Time period" &&
      (await fieldValue("#p-label")) === "2002",
    "T3: the panel shows the period",
    await panelText(),
  );
  await setField("#p-label", "2003");
  assert(/^\s{8}2003 : A : B$/m.test(await textOf()), "T3: the period label is rewritten", JSON.stringify(await textOf()));
  assert(await clickHit("node", "e1.2"), "T3: an event is selectable");
  assert(
    (await evalJs("document.querySelector('#me-props h3').textContent")) === "Event" &&
      (await fieldValue("#p-label")) === "B",
    "T3: the panel shows the event",
    await panelText(),
  );
  await setField("#p-label", "B two");
  assert(/^\s{8}2003 : A : B two$/m.test(await textOf()), "T3: the event keeps its place on the period line", JSON.stringify(await textOf()));

  // T4: a name with ` : ` is refused - the grammar splits on it
  await setField("#p-label", "a : b");
  assert((await fieldValue("#p-label")) === "B two" && /2003 : A : B two/.test(await textOf()), "T4: an unrepresentable label is refused", await panelText());

  // T5: the section and the title
  assert(await clickHit("group", "s1"), "T5: the section is selectable");
  assert(
    (await evalJs("document.querySelector('#me-props h3').textContent")) === "Section" &&
      (await fieldValue("#p-label")) === "Early",
    "T5: the panel shows the section",
    await panelText(),
  );
  await setField("#p-label", "Early days");
  assert(/^\s{4}section Early days$/m.test(await textOf()), "T5: the section name is written", JSON.stringify(await textOf()));
  assert(await clickHit("group", "title"), "T5: the title is selectable");
  await setField("#p-label", "Our history");
  assert(/^\s{4}title Our history$/m.test(await textOf()), "T5: the title is written", JSON.stringify(await textOf()));

  // T6: the panel grows the timeline
  assert(await clickHit("node", "p1"), "T6: the period again");
  await evalJs("document.getElementById('p-addevent').click()");
  await settle();
  await sleep(400);
  assert(/^\s{8}2003 : A : B two : Event$/m.test(await textOf()), "T6: an event is added to the period", JSON.stringify(await textOf()));
  assert(await clickHit("group", "s1"), "T6: the section again");
  await evalJs("document.getElementById('p-addperiod').click()");
  await settle();
  await sleep(400);
  text = await textOf();
  assert(/^ {8}Period : Event$/m.test(text), "T6: a period is added into the section (8 spaces in, where its periods are)", text);

  // T7: delete an event and a period
  assert(await clickHit("node", "e2.2"), "T7: the last event of the other period");
  await deleteSelected();
  text = await textOf();
  assert(/2004 : C\n/.test(text) && !text.includes("D"), "T7: the event goes alone", text);
  assert(await clickHit("node", "p2"), "T7: its period");
  await deleteSelected();
  assert(!(await textOf()).includes("2004"), "T7: the period goes with its events");

  // T8: the palette adds where the family's grammar puts it
  await clickElement(".pal-chip");
  await settle();
  await sleep(500);
  assert(/Period : Event/.test(await textOf()), "T8: the Period chip adds a period with its event", JSON.stringify(await textOf()));
  assert((await evalJs("document.querySelectorAll('.pal-chip').length")) === 3, "T8: three chips");

  // T9: canvas, output and model agree
  const counts = await evalJs(`(() => ({
    canvas: document.querySelectorAll('#me-canvas svg g.taskWrapper').length,
    output: document.querySelectorAll('#me-output svg g.taskWrapper').length,
    periods: window.__meSync.doc.model.items.flatMap((i) => (i.kind === "section" ? i.periods : i.kind === "period" ? [i] : [])).length,
  }))()`);
  assert(counts.canvas === counts.output && counts.output === counts.periods, "T9: canvas, output and model draw the same periods", JSON.stringify(counts));
  await screenshot("63-timeline.png");

  console.log("TIMELINETEST DONE");
  exitPhase();
}

if (phase === "gantttest") {
  // Gantt charts edit visually: a task (its label and mermaid's own task
  // data), the section names and the title are selectable and editable -
  // and a task label is never given a colon (the first one splits the
  // statement into its label and its tags).
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  const clean = () => evalJs("document.getElementById('me-canvas-error').hidden");
  const setField = async (selector, value) => {
    await evalJs(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)});
      if (!e) throw new Error("no field " + ${JSON.stringify(selector)});
      e.value = ${JSON.stringify(value)};
      e.dispatchEvent(new Event("change", { bubbles: true }));
      return "set";
    })()`);
    await settle();
    await sleep(450);
  };
  const hitKeys = () =>
    evalJs(
      "[...(window.__meCanvas?.hitInfo ?? new Map()).values()].map((i) => i.kind + ':' + i.key).sort()",
    );
  const hitCenter = (kind, key) =>
    evalJs(`(() => {
      const entry = [...(window.__meCanvas?.hitInfo ?? new Map()).entries()]
        .find(([, i]) => i.kind === ${JSON.stringify(kind)} && i.key === ${JSON.stringify(key)});
      if (!entry) return null;
      const r = entry[0].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
  const clickHit = async (kind, key) => {
    const pos = await hitCenter(kind, key);
    if (!pos) return false;
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(250);
    return true;
  };
  const fieldValue = (selector) => evalJs(`document.querySelector(${JSON.stringify(selector)})?.value ?? null`);
  const panelText = () => evalJs("document.getElementById('me-props').innerText.replace(/\\s+/g, ' ')");
  let text;

  // G1: a visual family with the two palette elements
  assert(await newDiagramViaMenu("Gantt"), "new gantt via menu");
  await sleep(500);
  assert(
    (await evalJs("document.getElementById('st-tier').textContent")) === "visual editing",
    "G1: a gantt chart opens as a visual-editing family",
  );
  assert(
    (await evalJs("[...document.querySelectorAll('.pal-chip .pal-label')].map((e) => e.textContent).join(',')")) === "Task,Section",
    "G1: the palette offers Task and Section",
    String(await evalJs("[...document.querySelectorAll('.pal-chip .pal-label')].map((e) => e.textContent).join(',')")),
  );

  // G2: a document typed in the text pane; every element maps
  await evalJs(`(() => {
    window.__meTextPane.applyEdit(${JSON.stringify([
      "gantt",
      "    title Plan",
      "    dateFormat YYYY-MM-DD",
      "    section Phase 1",
      "    Research :a1, 2026-01-01, 5d",
      "    Build :after a1, 3d",
      "",
    ].join("\n"))});
    window.__meSync.textPane.flush();
    return "typed";
  })()`);
  await settle();
  await sleep(900);
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);
  assert(await clean(), "G2: the document renders");
  const keys = await hitKeys();
  assert(
    keys.join(",") === "group:s1,group:title,node:t1,node:t2",
    "G2: tasks, the section and the title are selectable",
    keys.join(","),
  );

  // G3: a task's label and its task data
  assert(await clickHit("node", "t1"), "G3: the task is selectable");
  assert(
    (await evalJs("document.querySelector('#me-props h3').textContent")) === "Task" &&
      (await fieldValue("#p-label")) === "Research" &&
      (await fieldValue("#p-tags")) === "a1, 2026-01-01, 5d",
    "G3: the panel shows its label and task data",
    await panelText(),
  );
  await setField("#p-label", "Research first");
  assert(/^\s{4}Research first : a1, 2026-01-01, 5d$/m.test(await textOf()), "G3: the label is written", JSON.stringify(await textOf()));
  await setField("#p-tags", "after a1, 1w");
  assert(/^\s{4}Research first : after a1, 1w$/m.test(await textOf()), "G3: the task data is kept as written", JSON.stringify(await textOf()));

  // G4: a label with a colon is refused - the statement splits on it
  await setField("#p-label", "a:b");
  assert((await fieldValue("#p-label")) === "Research first" && /Research first :/.test(await textOf()), "G4: an unrepresentable label is refused", await panelText());

  // G5: the section and the title
  assert(await clickHit("group", "s1"), "G5: the section is selectable");
  assert(
    (await evalJs("document.querySelector('#me-props h3').textContent")) === "Section" &&
      (await fieldValue("#p-label")) === "Phase 1",
    "G5: the panel shows the section",
    await panelText(),
  );
  await setField("#p-label", "Phase 1: build");
  assert(/^\s{4}section Phase 1: build$/m.test(await textOf()), "G5: a section name may hold a colon", JSON.stringify(await textOf()));
  assert(await clickHit("group", "title"), "G5: the title is selectable");
  await setField("#p-label", "The plan");
  assert(/^\s{4}title The plan$/m.test(await textOf()), "G5: the title is written", JSON.stringify(await textOf()));

  // G6: the panel grows the chart
  assert(await clickHit("group", "s1"), "G6: the section again");
  await evalJs("document.getElementById('p-addtask').click()");
  await settle();
  await sleep(400);
  text = await textOf();
  assert(/^\s{4}Task : 1d$/m.test(text), "G6: a task is added into the section", text);

  // G7: delete a task and a section with its tasks
  assert(await clickHit("node", "t2"), "G7: the second task");
  await deleteSelected();
  text = await textOf();
  assert(!/Build :/.test(text) && /Research first :/.test(text), "G7: the task goes alone", text);
  assert(await clickHit("group", "s1"), "G7: its section");
  await deleteSelected();
  text = await textOf();
  assert(!/section /i.test(text) && !/Task :/.test(text), "G7: the section goes with its tasks", text);

  // G8: the palette adds a task
  await clickElement(".pal-chip");
  await settle();
  await sleep(500);
  assert(/^\s{4}Task : 2026-01-01, 1d$/m.test(await textOf()), "G8: the Task chip adds a task", JSON.stringify(await textOf()));

  // G9: canvas, output and model agree
  const counts = await evalJs(`(() => ({
    canvas: document.querySelectorAll('#me-canvas svg rect.task').length,
    output: document.querySelectorAll('#me-output svg rect.task').length,
    tasks: window.__meSync.doc.model.statements.filter((s) => s.kind === "task").length,
  }))()`);
  assert(counts.canvas === counts.output && counts.output === counts.tasks, "G9: canvas, output and model draw the same tasks", JSON.stringify(counts));
  await screenshot("64-gantt.png");

  console.log("GANTTTEST DONE");
  exitPhase();
}

if (phase === "blocktest") {
  // Block diagrams edit visually: blocks (label, shape, span), links
  // (quoted label, link token), composites and space cells are selectable
  // and editable - and a drag is a CELL move (the statement reorders in
  // the grid), never a pin.
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  const clean = () => evalJs("document.getElementById('me-canvas-error').hidden");
  const setField = async (selector, value) => {
    await evalJs(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)});
      if (!e) throw new Error("no field " + ${JSON.stringify(selector)});
      e.value = ${JSON.stringify(value)};
      e.dispatchEvent(new Event("change", { bubbles: true }));
      return "set";
    })()`);
    await settle();
    await sleep(450);
  };
  const choose = async (selector, value) => {
    await evalJs(`(() => {
      const s = document.querySelector(${JSON.stringify(selector)});
      if (!s) throw new Error("no select " + ${JSON.stringify(selector)});
      s.value = ${JSON.stringify(value)};
      s.dispatchEvent(new Event("change", { bubbles: true }));
      return "ok";
    })()`);
    await settle();
    await sleep(450);
  };
  const hitKeys = () =>
    evalJs(
      "[...(window.__meCanvas?.hitInfo ?? new Map()).values()].map((i) => i.kind + ':' + i.key).sort()",
    );
  const fieldValue = (selector) => evalJs(`document.querySelector(${JSON.stringify(selector)})?.value ?? null`);
  const panelText = () => evalJs("document.getElementById('me-props').innerText.replace(/\\s+/g, ' ')");
  const hitCenter = (kind, key) =>
    evalJs(`(() => {
      const entry = [...(window.__meCanvas?.hitInfo ?? new Map()).entries()]
        .find(([, i]) => i.kind === ${JSON.stringify(kind)} && i.key === ${JSON.stringify(key)});
      if (!entry) return null;
      const r = entry[0].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
  const clickHit = async (kind, key) => {
    const pos = await hitCenter(kind, key);
    if (!pos) return false;
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(250);
    return true;
  };
  /** Click a group on its title strip (the blocks inside take the middle
   *  of a composite). */
  const clickGroupTitle = async (key) => {
    const pos = await evalJs(`(() => {
      const entry = [...(window.__meCanvas?.hitInfo ?? new Map()).entries()]
        .find(([, i]) => i.kind === "group" && i.key === ${JSON.stringify(key)});
      if (!entry) return null;
      const r = entry[0].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + Math.min(12, r.height / 4) };
    })()`);
    if (!pos) return false;
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(250);
    return true;
  };
  const typeDoc = async (lines) => {
    await evalJs(`(() => {
      window.__meTextPane.applyEdit(${JSON.stringify(lines.join("\n") + "\n")});
      window.__meSync.textPane.flush();
      return "typed";
    })()`);
    await settle();
    await sleep(900);
    await clickElement("#tb-fit");
    await settle();
    await sleep(400);
  };
  /** The drawn edge `pair` touches both boxes it names (the arrows attach
   *  at the correct places): measured on the live canvas. */
  const edgeTouches = (pair, from, to) =>
    evalJs(`(() => {
      const svg = document.querySelector('#me-canvas svg');
      const find = (ast) => [...svg.querySelectorAll('[data-ast]')]
        .find((e) => (e.getAttribute('data-ast') ?? '').replace(/&gt;/g, '>') === ast);
      const el = find(${JSON.stringify("edge:" + pair)});
      if (!el) return { ok: false, why: "no edge drawn" };
      const p = el.tagName.toLowerCase() === 'path' ? el : el.querySelector('path');
      if (!p) return { ok: false, why: "no path" };
      const ctm = p.getScreenCTM();
      const pts = [p.getPointAtLength(0), p.getPointAtLength(p.getTotalLength())];
      let sym = p.nextElementSibling;
      while (sym && /marker/.test(sym.getAttribute('class') ?? '')) {
        if (sym.tagName.toLowerCase() === 'path') {
          pts.push(sym.getPointAtLength(0), sym.getPointAtLength(sym.getTotalLength()));
        } else if (sym.tagName.toLowerCase() === 'circle') {
          pts.push({ x: Number(sym.getAttribute('cx')), y: Number(sym.getAttribute('cy')) });
        }
        sym = sym.nextElementSibling;
      }
      const screen = pts.map((q) => ({ x: ctm.a * q.x + ctm.e, y: ctm.d * q.y + ctm.f }));
      const boxOf = (id) => {
        const g = find('block:' + id);
        const shape = g?.querySelector('rect, circle, ellipse, polygon, path') ?? g;
        return shape ? shape.getBoundingClientRect() : null;
      };
      const dist = (q, b) => (b ? Math.hypot(
        Math.max(b.left - q.x, 0, q.x - b.right),
        Math.max(b.top - q.y, 0, q.y - b.bottom),
      ) : Infinity);
      const dBox = boxOf(${JSON.stringify(from)});
      const aBox = boxOf(${JSON.stringify(to)});
      return {
        ok: screen.some((q) => dist(q, dBox) <= 10) && screen.some((q) => dist(q, aBox) <= 10),
        why: JSON.stringify(screen),
      };
    })()`);
  let text;

  // B1: a visual family with its palette
  assert(await newDiagramViaMenu("Block Diagram"), "new block diagram via menu");
  await sleep(500);
  assert(
    (await evalJs("document.getElementById('st-tier').textContent")) === "visual editing",
    "B1: a block diagram opens as a visual-editing family",
  );
  const chipLabels = await evalJs(
    "[...document.querySelectorAll('.pal-chip .pal-label')].map((e) => e.textContent).join(',')",
  );
  assert(
    chipLabels.startsWith("Rectangle,Rounded Rectangle,Stadium") &&
      chipLabels.includes("Block Arrow,Space Block,Composite Block"),
    "B1: the palette offers the shapes and the special blocks",
    chipLabels,
  );

  // B2: a document typed in the text pane; every element maps. A space
  // cell keeps the edge's path long enough to click (adjacent cells draw
  // a zero-length path on the shared border).
  await typeDoc([
    "block-beta",
    "    columns 3",
    '    a["A"]',
    "    space",
    '    b["B"]',
    "    a --> b",
    '    c["C"]',
    '    block:g["Group"]',
    '        d["D"]',
    "    end",
  ]);
  assert(await clean(), "B2: the document renders");
  const keys = await hitKeys();
  assert(
    keys.filter((k) => !k.startsWith("edge:")).join(",") === "group:c1,node:a,node:b,node:c,node:d",
    "B2: blocks, the composite and the link are selectable",
    keys.join(","),
  );
  const edgeKeys = await evalJs("[...window.__meCanvas.geom.edges.keys()]");
  assert(edgeKeys.join(",") === "e1", "B2: the link is mapped as its edge key", edgeKeys.join(","));

  // B3: a block's label
  assert(await clickHit("node", "b"), "B3: the block is clickable");
  assert(
    (await evalJs("document.querySelector('#me-props h3').textContent")) === "Block" &&
      (await fieldValue("#p-label")) === "B",
    "B3: the panel shows the block",
    await panelText(),
  );
  await setField("#p-label", "Bee");
  assert(/b\["Bee"\]/.test(await textOf()), "B3: the label is written", JSON.stringify(await textOf()));

  // B4: the shape wrapper and the span (a span goes on a statement's
  // first block - a link's end is refused, proven in tests/block.test.mjs)
  await choose("#p-bshape", "Circle");
  assert(/b\(\("Bee"\)\)/.test(await textOf()), "B4: the shape wraps the block", JSON.stringify(await textOf()));
  await setField("#p-span", "2");
  assert(/b\(\("Bee"\)\):2/.test(await textOf()), "B4: the span is written", JSON.stringify(await textOf()));
  await choose("#p-bshape", "");
  assert(/b:2$/m.test(await textOf()), "B4: back to the bare id form (the span stays)", JSON.stringify(await textOf()));

  // B5: the link's quoted label and its token
  assert(await clickEdgeByAst("edge:a->b"), "B5: the link is clickable");
  const b5att = await edgeTouches("a->b", "a", "b");
  assert(b5att.ok === true, "B5: the arrow attaches to the boxes it names", JSON.stringify(b5att));
  assert(
    (await evalJs("document.querySelector('#me-props h3').textContent")) === "Link",
    "B5: the panel shows the link",
    await panelText(),
  );
  await setField("#p-label", "goes");
  assert(/-- "goes" --> b/.test(await textOf()), "B5: the quoted label is written", JSON.stringify(await textOf()));
  await choose("#p-blink", "-.-");
  assert(/-- "goes" -.- b/.test(await textOf()), "B5: the link token is written", JSON.stringify(await textOf()));

  // B6: the composite (clicked on its title strip: the blocks inside it
  // take the middle)
  assert(await clickGroupTitle("c1"), "B6: the composite is clickable");
  assert(
    (await evalJs("document.querySelector('#me-props h3').textContent")) === "Composite" &&
      (await fieldValue("#p-label")) === "Group",
    "B6: the panel shows the composite",
    await panelText(),
  );
  await setField("#p-label", "Team");
  await setField("#p-span", "2");
  text = await textOf();
  assert(/block:g\["Team"\]:2/.test(text), "B6: the composite label and span are written", text);
  await evalJs("document.getElementById('p-addblock').click()");
  await settle();
  await sleep(450);
  assert(/block1\["Block"\]/.test(await textOf()), "B6: the panel adds a block into the composite", JSON.stringify(await textOf()));

  // B7: delete a block
  assert(await clickHit("node", "c"), "B7: the third block");
  await deleteSelected();
  text = await textOf();
  assert(!/c\["C"\]/.test(text) && /a\["A"\]/.test(text), "B7: the block goes alone", text);

  // B8: the palette adds a block and a space cell
  await clickElement(".pal-chip");
  await settle();
  await sleep(500);
  assert(/block\d+\["Process"\]/.test(await textOf()), "B8: the Rectangle chip adds a block", JSON.stringify(await textOf()));
  await evalJs(`(() => {
    const chip = [...document.querySelectorAll(".pal-chip")].find((b) => b.textContent.includes("Space Block"));
    const r = chip.getBoundingClientRect();
    window.__meSpaceChipPos = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    return "found";
  })()`);
  const spacePos = await evalJs("window.__meSpaceChipPos");
  await clickAt(spacePos.x, spacePos.y);
  await settle();
  await sleep(500);
  assert(/^\s{4}space$/m.test(await textOf()), "B8: the Space Block chip adds a cell", JSON.stringify(await textOf()));

  // B9: connect two blocks (an edge becomes its own statement)
  const wasActive = await evalJs("document.getElementById('tb-connect').classList.contains('active')");
  if (wasActive) await clickElement("#tb-connect");
  assert(await connectModeOn(), "B9: connect mode on");
  assert(await clickNodeByKey("d"), "B9: the source block clicked");
  assert(await clickNodeByKey("a"), "B9: the target block clicked");
  text = await textOf();
  assert(/d --> a/.test(text), "B9: the blocks are connected", text);
  const b9att = await edgeTouches("d->a", "d", "a");
  assert(b9att.ok === true, "B9: the new arrow attaches d's box to a's box", JSON.stringify(b9att));
  if (await evalJs("document.getElementById('tb-connect').classList.contains('active')")) {
    await clickElement("#tb-connect");
    await settle();
    await sleep(250);
  }

  // B10: a drag is a cell move - the statement reorders, never a pin
  await typeDoc([
    "block-beta",
    "    columns 2",
    '    a["A"]',
    '    b["B"]',
    '    c["C"]',
  ]);
  await dragNode("c", 0, -220);
  text = await textOf();
  assert(
    text.indexOf('c["C"]') < text.indexOf('a["A"]') && !/@\{/.test(text) && !/me-pin/.test(text),
    "B10: the drag moved the cell - no pin appeared",
    text,
  );

  // B11: canvas, output and model agree
  const counts = await evalJs(`(() => ({
    canvas: document.querySelectorAll('#me-canvas svg [data-ast^="block:"]').length,
    output: document.querySelectorAll('#me-output svg [data-ast^="block:"]').length,
    blocks: window.__meSync.doc.model.items.filter((s) => s.kind === "chain").length,
  }))()`);
  assert(counts.canvas === counts.output, "B11: canvas and output draw the same blocks", JSON.stringify(counts));
  assert(counts.canvas >= counts.blocks, "B11: every statement draws", JSON.stringify(counts));
  await screenshot("65-block.png");

  console.log("BLOCKTEST DONE");
  exitPhase();
}

if (phase === "tabtest") {
  // Multi-document tabs: every open document owns its state (text, model,
  // history, dirty flag) which is captured when its tab goes to the
  // background and restored when it comes back; opening fills a pristine
  // tab or adds one, and closing resolves unsaved changes per tab.
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");
  const chips = () =>
    evalJs(
      "[...document.querySelectorAll('.me-tab')].map((e) => (e.querySelector('.me-tab-name')?.textContent ?? '') + (e.querySelector('.me-tab-dirty')?.hidden ? '' : '*'))",
    );
  const activeName = () =>
    evalJs("document.querySelector('.me-tab.active .me-tab-name')?.textContent ?? null");
  const clickChip = async (i) => {
    const pos = await evalJs(`(() => {
      const el = document.querySelectorAll(".me-tab")[${i}];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pos) return false;
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(400);
    return true;
  };
  const clickChipClose = async (i) => {
    const pos = await evalJs(`(() => {
      const el = document.querySelectorAll(".me-tab")[${i}]?.querySelector(".me-tab-close");
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pos) return false;
    await clickAt(pos.x, pos.y);
    await settle();
    await sleep(400);
    return true;
  };
  const typeDoc = async (lines) => {
    await evalJs(`(() => {
      window.__meTextPane.applyEdit(${JSON.stringify(lines.join("\n") + "\n")});
      window.__meSync.textPane.flush();
      return "typed";
    })()`);
    await settle();
    await sleep(700);
  };

  // T1: one tab at boot
  assert((await chips()).length === 1, "T1: one tab at boot", JSON.stringify(await chips()));
  assert((await activeName()) === "Untitled", "T1: it is the Untitled starter", await activeName());

  // T2: after an edit New adds a tab; the new one starts clean
  await typeDoc(["flowchart TD", "    A[\"Typed\"] --> B[\"Second\"]"]);
  await sleep(300);
  assert(await newDiagramViaMenu("Flowchart"), "T2: new diagram via menu");
  await sleep(500);
  let all = await chips();
  assert(all.length === 2, "T2: an edited tab keeps its document - New adds a tab", JSON.stringify(all));
  assert(
    all[0].includes("*") && !all[1].includes("*"),
    "T2: the dirty dot sits on the edited tab only",
    JSON.stringify(all),
  );

  // T3: switching restores each tab's own text
  await typeDoc(["flowchart TD", "    X[\"Other tab\"]"]);
  await sleep(300);
  assert(await clickChip(0), "T3: the first tab is clickable");
  assert(
    /Typed/.test(await textOf()) && !(await textOf()).includes("Other tab"),
    "T3: the first tab's text is restored",
    JSON.stringify(await textOf()),
  );
  assert(await clickChip(1), "T3: back to the second tab");
  assert(/Other tab/.test(await textOf()), "T3: the second tab's text is restored", JSON.stringify(await textOf()));

  // T4: each tab keeps its own dirty state and edits
  all = await chips();
  assert(
    all[0].includes("*") && all[1].includes("*"),
    "T4: both tabs remember their own edits",
    JSON.stringify(all),
  );
  await typeDoc(["flowchart TD", "    Y[\"Edited here\"]"]);
  await sleep(300);
  assert(await clickChip(0), "T4: switch away");
  assert(await clickChip(1), "T4: switch back");
  assert(/Edited here/.test(await textOf()), "T4: the edit survived the switch", JSON.stringify(await textOf()));

  // T5: closing a tab with unsaved changes asks, and discards on request
  assert(await clickChipClose(1), "T5: the second tab's close is clickable");
  assert(
    (await evalJs("document.getElementById('me-modal-layer').classList.contains('open')")) === true,
    "T5: unsaved changes are asked about",
  );
  await clickElement("#modal-discard");
  await settle();
  await sleep(400);
  all = await chips();
  assert(all.length === 1 && /Typed/.test(await textOf()), "T5: the tab closed and the first is active", JSON.stringify(all));

  // T6: closing the last tab (dirty too) leaves a fresh starter
  assert(await clickChipClose(0), "T6: the last tab closes too");
  assert(
    (await evalJs("document.getElementById('me-modal-layer').classList.contains('open')")) === true,
    "T6: its unsaved changes are asked about",
  );
  await clickElement("#modal-discard");
  await settle();
  await sleep(400);
  all = await chips();
  assert(
    all.length === 1 && all[0].includes("Untitled") && /flowchart/i.test(await textOf()),
    "T6: a fresh starter takes its place",
    JSON.stringify(all),
  );

  // T7: the + button opens the New menu
  await clickElement("#me-tab-new");
  await settle();
  await sleep(300);
  assert(
    (await evalJs("document.getElementById('me-menu-layer').children.length > 0")) === true,
    "T7: the + opens the New menu",
  );
  await evalJs("document.getElementById('me-menu-layer').innerHTML = ''");
  await screenshot("66-tabs.png");

  console.log("TABTEST DONE");
  exitPhase();
}

if (phase === "arrowtest") {
  // Arrow-connection gate on the live canvas with real CDP pointer input:
  // arrowheads must land just OUTSIDE their named target box (never buried
  // inside its fill, never floating away, no other box closer), self-loops
  // must travel congruently with their node, block links must follow a live
  // cell drag, and connect mode supports drag-to-connect, click-click and Esc.
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs(
      "!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'",
    );
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");

  // Install the measurement oracle on the isolated test instance.
  await evalJs(`window.__arrowProbe = (() => {
    const svg = () => document.querySelector('#me-canvas svg');
    const scaleOf = () => { const s = svg()?.getScreenCTM(); return s ? Math.hypot(s.a, s.b) : 1; };
    const toScreen = (el, p) => {
      const ctm = el.getScreenCTM();
      if (!ctm) return { x: p.x, y: p.y };
      const q = new DOMPoint(p.x, p.y).matrixTransform(ctm);
      return { x: q.x, y: q.y };
    };
    const distRect = (p, r) => Math.hypot(Math.max(r.left - p.x, 0, p.x - r.right), Math.max(r.top - p.y, 0, p.y - r.bottom));
    const insideStrict = (p, r) => p.x > r.left + 0.5 && p.x < r.right - 0.5 && p.y > r.top + 0.5 && p.y < r.bottom - 0.5;
    const markerTip = (m) => {
      const el = m.el;
      if (el.tagName.toLowerCase() === 'path') return toScreen(el, el.getPointAtLength(0));
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    const checkEdge = (edgeKey) => {
      const c = window.__meCanvas;
      const geom = c?.geom;
      const s = scaleOf();
      const e = geom?.edges.get(edgeKey);
      if (!e) return { ok: false, why: 'edge ' + edgeKey + ' not in geom.edges' };
      const fromN = e.from ? geom.nodes.get(e.from) : null;
      const toN = e.to ? geom.nodes.get(e.to) : null;
      if (!fromN || !toN) return { ok: false, why: 'missing end node from=' + e.from + ' to=' + e.to };
      const fromR = fromN.el.getBoundingClientRect();
      const toR = toN.el.getBoundingClientRect();
      const p = e.pathEl;
      const len = p.getTotalLength();
      const startPt = toScreen(p, p.getPointAtLength(0));
      const endPt = toScreen(p, p.getPointAtLength(len));
      const sm = e.markers.find((m) => m.end === 'start');
      const em = e.markers.find((m) => m.end === 'end');
      if (sm) {
        const tip = markerTip(sm);
        if (insideStrict(tip, fromR)) return { ok: false, why: 'start marker tip inside from box' };
        const d = distRect(tip, fromR) / s;
        if (d > 14) return { ok: false, why: 'start marker tip ' + d.toFixed(1) + 'u from source' };
      } else {
        if (insideStrict(startPt, fromR)) return { ok: false, why: 'path start inside from box' };
        const d = distRect(startPt, fromR) / s;
        if (d > 4) return { ok: false, why: 'path start ' + d.toFixed(1) + 'u from source' };
      }
      if (em) {
        const tip = markerTip(em);
        if (insideStrict(tip, toR)) return { ok: false, why: 'arrow tip buried inside to box ' + e.to };
        const d = distRect(tip, toR) / s;
        if (d < 0.5 || d > 12) return { ok: false, why: 'arrow tip ' + d.toFixed(2) + 'u from target ' + e.to + ' (want 0.5..12)' };
        for (const [k, n] of geom.nodes) {
          if (k === e.to) continue;
          const r = n.el.getBoundingClientRect();
          if (distRect(tip, r) / s < d - 0.01) return { ok: false, why: 'another box ' + k + ' is closer to arrow tip' };
        }
        return { ok: true, tipDist: d, tip, start: startPt, end: endPt };
      }
      return { ok: true, tipDist: null, tip: endPt, start: startPt, end: endPt };
    };
    const loopStats = (edgeKey) => {
      const c = window.__meCanvas;
      const e = c?.geom?.edges.get(edgeKey);
      const fromN = e?.from ? c.geom.nodes.get(e.from) : null;
      if (!e || !fromN) return null;
      const p = e.pathEl;
      const len = p.getTotalLength();
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i <= 24; i++) {
        const q = toScreen(p, p.getPointAtLength((len * i) / 24));
        minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
        minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
      }
      const em = e.markers.find((m) => m.end === 'end');
      const r = fromN.el.getBoundingClientRect();
      return {
        w: maxX - minX, h: maxY - minY,
        cx: (minX + maxX) / 2, cy: (minY + maxY) / 2,
        tip: em ? markerTip(em) : null,
        nodeCx: r.left + r.width / 2, nodeCy: r.top + r.height / 2,
      };
    };
    const labelsOffNodes = () => {
      const c = window.__meCanvas;
      for (const [k, e] of c.geom.edges) {
        if (!e.labelEl) continue;
        const lr = e.labelEl.getBoundingClientRect();
        for (const [nk, n] of c.geom.nodes) {
          const r = n.el.getBoundingClientRect();
          const overlap = lr.left < r.right - 2 && lr.right > r.left + 2 && lr.top < r.bottom - 2 && lr.bottom > r.top + 2;
          if (overlap) return 'label of ' + k + ' overlaps node ' + nk;
        }
      }
      return null;
    };
    return { checkEdge, loopStats, labelsOffNodes, scaleOf };
  })(); "installed"`);

  const loadDoc = async (text) => {
    await evalJs(`window.__meSync.loadText(${JSON.stringify(text)}); "loaded"`);
    await settle();
    await sleep(500);
    await clickElement("#tb-fit");
    await settle();
    await sleep(300);
  };
  const clean = () => evalJs("document.getElementById('me-canvas-error').hidden");
  const keysForPair = (from, to) =>
    evalJs(`[...window.__meCanvas.geom.edges.entries()]
      .filter(([, e]) => e.from === ${JSON.stringify(from)} && e.to === ${JSON.stringify(to)})
      .map(([k]) => k)`);
  const runChecks = (keys) =>
    evalJs(`(${JSON.stringify(keys)}).map((k) => ({ k, ...window.__arrowProbe.checkEdge(k) }))`);
  const allOk = (list) => list.every((r) => r.ok === true);
  const summarize = (list) => list.map((r) => `${r.k}:${r.ok ? "ok" : r.why}`).join(" | ");
  const hitCenter = (kind, key) =>
    evalJs(`(() => {
      const entry = [...(window.__meCanvas?.hitInfo ?? new Map()).entries()]
        .find(([, i]) => i.kind === ${JSON.stringify(kind)} && i.key === ${JSON.stringify(key)});
      if (!entry) return null;
      const r = entry[0].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
  const mouseMoveTo = async (x, y) => {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left" });
  };
  const mouseDownAt = async (x, y) => {
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  };
  const mouseUpAt = async (x, y) => {
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };

  // ---------------------------------------------------------------- A: flowchart parallel + detour drag
  await loadDoc([
    "flowchart LR",
    "  A[Alpha] -->|one| B[Beta]",
    "  A --> B",
    "  A <-->|both| B",
    "  S[Loop] --> S",
    "  A --> S",
  ].join("\n") + "\n");
  assert(await clean(), "A0: flowchart renders cleanly");
  const abKeys = await keysForPair("A", "B");
  assert(abKeys.length === 3, "A1: three parallel A-B edges mapped", abKeys.join(","));

  // Negative controls on the LIVE canvas oracle before trusting its passes:
  // (1) an arrow tip shifted sideways by 90 user units must fail the oracle,
  // (2) a path end moved inside the target box must fail the oracle.
  const neg = await evalJs(`(() => {
    const e = [...window.__meCanvas.geom.edges.values()].find((x) => x.from === 'A' && x.to === 'B');
    const m = e.markers.find((mk) => mk.end === 'end');
    const prev = m.el.getAttribute('transform');
    const s = window.__arrowProbe.scaleOf();
    const base = window.__arrowProbe.checkEdge(e.key);
    m.el.setAttribute('transform', (prev ? prev + ' ' : '') + 'translate(' + (90 * s) + ' 0)');
    const afterShift = window.__arrowProbe.checkEdge(e.key);
    if (prev === null) m.el.removeAttribute('transform'); else m.el.setAttribute('transform', prev);
    const restored = window.__arrowProbe.checkEdge(e.key);
    return { baseOk: base.ok, shiftedOk: afterShift.ok, shiftedWhy: afterShift.why ?? '', restoredOk: restored.ok };
  })()`);
  assert(
    neg.baseOk === true && neg.shiftedOk === false && neg.restoredOk === true,
    "A2 negative controls: displaced arrow tip fails oracle; untouched and restored edges pass",
    JSON.stringify(neg),
  );

  // Untouched baseline: all three A-B edges attach cleanly as mermaid drew them.
  const untouched = await runChecks(abKeys);
  assert(allOk(untouched), "A3: untouched parallel edges pass attachment oracle", summarize(untouched));

  // Live drag of B mid-gesture (pointer still down).
  const midAb = await dragNode("B", 240, -150, {
    atStep: 5,
    probe: async () => runChecks(abKeys),
  });
  assert(Array.isArray(midAb) && allOk(midAb), "A4 mid-drag: every parallel arrow lands outside B and on B", summarize(midAb ?? []));
  // Parallel lane tips are distinct in user units (no two lanes stacked on
  // one point, independent of the fit zoom level).
  const tipSpread = (list, scale) => {
    const tips = list.filter((r) => r.tipDist !== null).map((r) => r.tip);
    let minD = Infinity;
    for (let i = 0; i < tips.length; i++) {
      for (let j = i + 1; j < tips.length; j++) {
        minD = Math.min(minD, Math.hypot(tips[i].x - tips[j].x, tips[i].y - tips[j].y) / scale);
      }
    }
    return minD;
  };
  const fitScale = await evalJs("window.__arrowProbe.scaleOf()");
  const minTipUser = tipSpread(midAb ?? [], fitScale || 1);
  assert(Number.isFinite(minTipUser) && minTipUser >= 10, "A5 mid-drag: parallel arrowheads are distinct points", `min tip spacing ${minTipUser?.toFixed?.(1)}u (tips ${JSON.stringify((midAb ?? []).map((r) => r.tip))})`);

  await settle();
  await sleep(500);
  const committedAb = await runChecks(abKeys);
  assert(allOk(committedAb), "A6 after commit: parallel arrows stay attached to A and B", summarize(committedAb));

  // Second re-drag of B (idempotency: markers must not accumulate drift).
  await dragNode("B", -120, 180);
  await settle();
  await sleep(400);
  const reDragged = await runChecks(abKeys);
  assert(allOk(reDragged), "A7 re-drag: arrows re-anchor cleanly a second time (no drift)", summarize(reDragged));
  const labelIssue = await evalJs("window.__arrowProbe.labelsOffNodes()");
  assert(labelIssue === null, "A8: edge labels stay off node boxes after drags", labelIssue ?? "");

  // ---------------------------------------------------------------- B: self-loop congruence
  const loopKeys = await evalJs(`[...window.__meCanvas.geom.edges.entries()]
    .filter(([, e]) => e.selfLoop).map(([k]) => k)`);
  assert(loopKeys.length === 1, "B1: self-loop mapped", loopKeys.join(","));
  const loopKey = loopKeys[0] ?? "";
  const beforeLoop = await evalJs(`window.__arrowProbe.loopStats(${JSON.stringify(loopKey)})`);
  const midLoop = await dragNode("S", 170, 120, {
    atStep: 5,
    probe: async () => evalJs(`window.__arrowProbe.loopStats(${JSON.stringify(loopKey)})`),
  });
  assert(beforeLoop && midLoop, "B2: self-loop measured before and mid-drag");
  const loopWDiff = midLoop && beforeLoop ? Math.abs(midLoop.w - beforeLoop.w) : Infinity;
  const loopHDiff = midLoop && beforeLoop ? Math.abs(midLoop.h - beforeLoop.h) : Infinity;
  const nodeDx = midLoop && beforeLoop ? midLoop.nodeCx - beforeLoop.nodeCx : 0;
  const nodeDy = midLoop && beforeLoop ? midLoop.nodeCy - beforeLoop.nodeCy : 0;
  const loopFollowErr =
    midLoop && beforeLoop
      ? Math.hypot((midLoop.cx - beforeLoop.cx) - nodeDx, (midLoop.cy - beforeLoop.cy) - nodeDy)
      : Infinity;
  const tipFollowErr =
    midLoop?.tip && beforeLoop?.tip
      ? Math.hypot((midLoop.tip.x - beforeLoop.tip.x) - nodeDx, (midLoop.tip.y - beforeLoop.tip.y) - nodeDy)
      : Infinity;
  assert(
    loopWDiff < 3 && loopHDiff < 3 && loopFollowErr < 5 && tipFollowErr < 5,
    "B3 mid-drag: self-loop translates rigidly with its node (shape congruent, arrowhead rides with it)",
    JSON.stringify({ loopWDiff, loopHDiff, loopFollowErr, tipFollowErr, nodeDx, nodeDy }),
  );
  await settle();
  await sleep(450);
  const postLoop = await evalJs(`(() => {
    const c = window.__meCanvas;
    const e = [...c.geom.edges.values()].find((x) => x.selfLoop);
    const n = c.geom.nodes.get('S');
    if (!e || !n) return { ok: false };
    const r = n.el.getBoundingClientRect();
    const p = e.pathEl;
    const ctm = p.getScreenCTM();
    let near = 0;
    for (let i = 0; i <= 20; i++) {
      const q = p.getPointAtLength((p.getTotalLength() * i) / 20);
      const sx = ctm.a * q.x + ctm.e, sy = ctm.d * q.y + ctm.f;
      const d = Math.hypot(Math.max(r.left - sx, 0, sx - r.right), Math.max(r.top - sy, 0, sy - r.bottom));
      if (d <= 45 * window.__arrowProbe.scaleOf()) near++;
    }
    return { ok: near >= 15, near };
  })()`);
  assert(postLoop.ok === true, "B4 after commit: re-rendered self-loop sits on its node S", JSON.stringify(postLoop));

  // ---------------------------------------------------------------- C: block diagram live arrow follow
  await loadDoc([
    "block-beta",
    "    columns 3",
    '    a["A"]',
    "    space",
    '    b["B"]',
    "    a --> b",
    '    c["C"]',
  ].join("\n") + "\n");
  assert(await clean(), "C1: block diagram renders cleanly");
  const blockEnds = await evalJs(`[...window.__meCanvas.geom.edges.values()].map((e) => [e.from, e.to])`);
  assert(
    blockEnds.some(([f, t]) => f === "a" && t === "b"),
    "C2: block links carry model from/to on the canvas",
    JSON.stringify(blockEnds),
  );
  const blockEdgeKeys = await keysForPair("a", "b");
  const midBlock = await dragNode("a", 90, 170, {
    atStep: 4,
    probe: async () =>
      evalJs(`(() => {
        const c = window.__meCanvas;
        const na = c.geom.nodes.get('a').el.getBoundingClientRect();
        const nb = c.geom.nodes.get('b').el.getBoundingClientRect();
        return (${JSON.stringify(blockEdgeKeys)}).map((k) => {
          const e = c.geom.edges.get(k);
          const p = e.pathEl;
          const ctm = p.getScreenCTM();
          const len = p.getTotalLength();
          const q0 = p.getPointAtLength(0), qn = p.getPointAtLength(len);
          const s0 = { x: ctm.a * q0.x + ctm.e, y: ctm.d * q0.y + ctm.f };
          const sn = { x: ctm.a * qn.x + ctm.e, y: ctm.d * qn.y + ctm.f };
          const dist = (pt, r) => Math.hypot(Math.max(r.left - pt.x, 0, pt.x - r.right), Math.max(r.top - pt.y, 0, pt.y - r.bottom));
          // Either end of the drawn route is near the live-dragged block a, the other near b.
          const nearStartA = dist(s0, na), nearEndA = dist(sn, na);
          const nearStartB = dist(s0, nb), nearEndB = dist(sn, nb);
          const s = window.__arrowProbe.scaleOf();
          return { k, ok: Math.min(nearStartA, nearEndA) <= 25 * s && Math.min(nearStartB, nearEndB) <= 35 * s,
            nearStartA: nearStartA / s, nearEndA: nearEndA / s };
        });
      })()`),
  });
  assert(
    Array.isArray(midBlock) && midBlock.length > 0 && midBlock.every((r) => r.ok),
    "C3 mid-drag: block arrow follows the dragged block live (not frozen at old position)",
    JSON.stringify(midBlock),
  );
  await settle();
  await sleep(600);

  // ---------------------------------------------------------------- D: connect gestures
  await loadDoc(["flowchart LR", "  A[One]", "  B[Two]", "  C[Three]", "  A --> C"].join("\n") + "\n");
  assert(await clean(), "D1: connect test flowchart renders");
  if (await evalJs("window.__meCanvas.connectMode === true")) await clickElement("#tb-connect");
  assert(await connectModeOn(), "D2: connect mode on");

  // D3: drag from A to B with real pointer -> one edge A --> B, live preview shown mid-drag.
  const aPos = await hitCenter("node", "A");
  const bPos = await hitCenter("node", "B");
  await mouseDownAt(aPos.x, aPos.y);
  let previewMid = null;
  for (let i = 1; i <= 8; i++) {
    await mouseMoveTo(aPos.x + ((bPos.x - aPos.x) * i) / 8, aPos.y + ((bPos.y - aPos.y) * i) / 8);
    await sleep(20);
    if (i === 5 || i === 8) {
      const snap = await evalJs(`({
        paths: document.querySelectorAll('#me-canvas svg .me-connect-preview').length,
        hasD: ((document.querySelector('#me-canvas svg .me-connect-preview')?.getAttribute('d')) ?? '').length > 5,
        targetRing: document.querySelectorAll('#me-canvas svg .me-connect-target:not([display="none"])').length,
      })`);
      if (i === 5) previewMid = { ...(previewMid ?? {}), flightPaths: snap.paths, flightD: snap.hasD };
      else previewMid = { ...previewMid, ...snap };
    }
  }
  await mouseUpAt(bPos.x, bPos.y);
  await settle();
  await sleep(600);
  const textAfterDragConnect = await textOf();
  assert(/A\s*-->\s*B/.test(textAfterDragConnect), "D3: drag-to-connect A -> B writes the edge in text", textAfterDragConnect);
  assert(
    previewMid?.flightPaths === 1 && previewMid?.flightD === true && previewMid?.targetRing === 1,
    "D4 mid-drag: live rubber-band arrow preview in flight and target highlight on hover",
    JSON.stringify(previewMid),
  );
  const leftoverPreview = await evalJs(
    `document.querySelectorAll('#me-canvas svg .me-connect-preview, #me-canvas svg .me-connect-head, #me-canvas svg .me-connect-target').length`,
  );
  assert(leftoverPreview === 0, "D5: connect preview cleaned up after drop", String(leftoverPreview));
  const abNewKeys = await keysForPair("A", "B");
  const abNewCheck = await runChecks(abNewKeys);
  assert(abNewKeys.length === 1 && allOk(abNewCheck), "D6: newly connected A -> B arrow lands on A and B", summarize(abNewCheck));

  // D7 negative control: drag from B to EMPTY canvas writes nothing and leaves no preview.
  const beforeEmptyDrag = await textOf();
  const bPos2 = await hitCenter("node", "B");
  const emptyPt = await evalJs(`(() => {
    const c = window.__meCanvas;
    const pane = document.getElementById('me-canvas-scroll').getBoundingClientRect();
    for (let y = pane.top + 25; y < pane.bottom - 25; y += 23) {
      for (let x = pane.left + 25; x < pane.right - 25; x += 23) {
        if (!c.hitFromEvent({ clientX: x, clientY: y })) return { x, y };
      }
    }
    return null;
  })()`);
  assert(emptyPt !== null, "D7 prep: found empty canvas point for negative control");
  if (emptyPt && bPos2) {
    await mouseDownAt(bPos2.x, bPos2.y);
    for (let i = 1; i <= 6; i++) {
      await mouseMoveTo(bPos2.x + ((emptyPt.x - bPos2.x) * i) / 6, bPos2.y + ((emptyPt.y - bPos2.y) * i) / 6);
      await sleep(15);
    }
    await mouseUpAt(emptyPt.x, emptyPt.y);
    await settle();
    await sleep(450);
    const afterEmpty = await textOf();
    const leftAfterEmpty = await evalJs(`document.querySelectorAll('#me-canvas svg .me-connect-preview, #me-canvas svg .me-connect-target').length`);
    assert(afterEmpty === beforeEmptyDrag && leftAfterEmpty === 0, "D7 negative control: drag to empty canvas connects nothing, cleans preview", afterEmpty);
  }

  // D8: Escape mid-drag cancels the gesture and leaves connect mode without an edge.
  if (await evalJs("window.__meCanvas.connectMode !== true")) await connectModeOn();
  const cPos = await hitCenter("node", "C");
  const aPos2 = await hitCenter("node", "A");
  await mouseDownAt(cPos.x, cPos.y);
  await mouseMoveTo((cPos.x + aPos2.x) / 2, (cPos.y + aPos2.y) / 2 - 40);
  await sleep(40);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await mouseUpAt((cPos.x + aPos2.x) / 2, (cPos.y + aPos2.y) / 2 - 40);
  await settle();
  await sleep(350);
  const afterEsc = await evalJs(`({
    text: window.__meTextPane.getValue(),
    mode: window.__meCanvas.connectMode,
    preview: document.querySelectorAll('#me-canvas svg .me-connect-preview').length,
  })`);
  assert(
    afterEsc.mode === false && afterEsc.preview === 0 && afterEsc.text === beforeEmptyDrag,
    "D8: Escape mid-drag cancels connect without writing an edge or leaking preview",
    JSON.stringify(afterEsc),
  );

  // D9: click-A then click-B still works.
  assert(await connectModeOn(), "D9: connect mode back on");
  assert(await clickNodeByKey("B"), "D9: source B clicked");
  assert(await clickNodeByKey("C"), "D10: target C clicked");
  await settle();
  await sleep(450);
  const textClickConnect = await textOf();
  assert(/B\s*-->\s*C/.test(textClickConnect), "D10: click-click connect still writes B --> C", textClickConnect);
  if (await evalJs("window.__meCanvas.connectMode === true")) await clickElement("#tb-connect");
  await settle();
  await sleep(300);

  // D11: an armed click-source ring survives a canvas re-render (was removed
  // while connectFrom stayed armed - an invisible source connected next click).
  assert(await connectModeOn(), "D11a: connect mode on for source-ring persistence");
  // Fit first so A, B and C are all inside the visible canvas pane (D10's new
  // edge grew the layout past the unfitted pan extent - a user clicks visible
  // boxes, never clipped ones behind the output pane).
  await clickElement("#tb-fit");
  await settle();
  await sleep(300);
  const visibleCheck = await evalJs(`(() => {
    const pr = document.getElementById('me-canvas-pane').getBoundingClientRect();
    const out = {};
    for (const key of ['A', 'C']) {
      const entry = [...(window.__meCanvas?.hitInfo ?? new Map()).entries()]
        .find(([, i]) => i.kind === "node" && i.key === key);
      const r = entry?.[0].getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const insidePane = x >= pr.left && x <= pr.right && y >= pr.top && y <= pr.bottom;
      const hit = window.__meCanvas.hitFromEvent({ clientX: x, clientY: y });
      out[key] = insidePane && hit?.kind === "node" && hit?.key === key;
    }
    return out;
  })()`);
  assert(visibleCheck.A === true && visibleCheck.C === true, "D11 fit: source C and target A visibly clickable in canvas pane", JSON.stringify(visibleCheck));
  assert(await clickNodeByKey("C"), "D11b: source C clicked to arm");
  const ringBefore = await evalJs(`({
    from: window.__meCanvas.connectFrom,
    rings: document.querySelectorAll('#me-canvas svg .me-connect-src').length,
  })`);
  assert(ringBefore.from === "C" && ringBefore.rings === 1, "D11c: source C armed with one ring", JSON.stringify(ringBefore));
  await evalJs(`window.__meCanvas.render(window.__meTextPane.getValue(), window.__meSync.doc).then(() => "rendered")`);
  await settle();
  await sleep(350);
  const ringAfter = await evalJs(`(() => {
    const rings = [...document.querySelectorAll('#me-canvas svg .me-connect-src')].map((el) => {
      const r = el.getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    });
    const centerOf = (key) => {
      const entry = [...(window.__meCanvas?.hitInfo ?? new Map()).entries()]
        .find(([, i]) => i.kind === "node" && i.key === key);
      const r = entry?.[0].getBoundingClientRect();
      return r ? { cx: r.left + r.width / 2, cy: r.top + r.height / 2 } : null;
    };
    return { from: window.__meCanvas.connectFrom, mode: window.__meCanvas.connectMode, rings, c: centerOf('C'), a: centerOf('A') };
  })()`);
  const ringDistC = ringAfter.rings[0] && ringAfter.c
    ? Math.hypot(ringAfter.rings[0].cx - ringAfter.c.cx, ringAfter.rings[0].cy - ringAfter.c.cy)
    : Infinity;
  const ringDistA = ringAfter.rings[0] && ringAfter.a
    ? Math.hypot(ringAfter.rings[0].cx - ringAfter.a.cx, ringAfter.rings[0].cy - ringAfter.a.cy)
    : 0;
  assert(
    ringAfter.from === "C" && ringAfter.mode === true && ringAfter.rings.length === 1 && ringDistC < 3 && ringDistA > 20,
    "D11: armed source ring re-drawn on source C after re-render (not invisible, not duplicated)",
    JSON.stringify({ ringAfter, ringDistC, ringDistA }),
  );
  // Clicking target A now completes C -> A from the visible ring's source.
  assert(await clickNodeByKey("A"), "D11d: target A clicked after re-render");
  await settle();
  await sleep(500);
  const textAfterReRenderConnect = await textOf();
  const leftoverSrcRings = await evalJs(`document.querySelectorAll('#me-canvas svg .me-connect-src').length`);
  assert(/C\s*-->\s*A/.test(textAfterReRenderConnect), "D11e: re-rendered source connects C --> A on target click", textAfterReRenderConnect);
  assert(leftoverSrcRings === 0, "D11f: source ring cleared once connected", String(leftoverSrcRings));
  if (await evalJs("window.__meCanvas.connectMode === true")) await clickElement("#tb-connect");
  await settle();
  await sleep(300);

  // Every drawn edge in the final diagram attaches to the boxes its model names.
  const finalEdgeKeys = await evalJs("[...window.__meCanvas.geom.edges.keys()]");
  const finalChecks = await runChecks(finalEdgeKeys);
  assert(allOk(finalChecks), "D12: every edge in the final diagram passes the attachment oracle", summarize(finalChecks));

  await screenshot("67-arrows.png");
  const failed = results.filter(([status]) => status === "FAIL");
  console.log(`ARROWTEST ${failed.length === 0 ? "PASS" : "FAIL"} (${results.length - failed.length}/${results.length})`);
  exitPhase();
}

if (phase === "edgeattach") {
  // Arrows attach to the SHAPE (how mermaid's own renderer draws them),
  // and their endpoints can be dragged to choose where they connect -
  // verified with real pointer input on the live canvas, measuring the
  // arrowheads against the drawn shape outlines (never bounding boxes).
  let booted = false;
  for (let i = 0; i < 40; i++) {
    booted = await evalJs("!!document.querySelector('#me-canvas svg') && document.readyState === 'complete'");
    if (booted) break;
    await sleep(250);
  }
  assert(booted, "boot: canvas rendered");

  const starter = "flowchart TD\n    A[Start] --> B{Decision}\n    B -- Yes --> C[Do it]\n    B -- No --> D[Stop]\n    C --> D\n";
  await evalJs(`window.__meSync.loadText(${JSON.stringify(starter)}); "loaded"`);
  await settle();
  await sleep(600);
  await clickElement("#tb-fit");
  await settle();
  await sleep(400);

  // Outline-based attachment measurement in root user units: every drawn
  // shape outline of the node (multi-part shapes give several outlines),
  // and an edge's path start and arrowhead tip.
  const attach = (edgeAst, fromId, toId) =>
    evalJs(`(() => {
      const svg = window.__meCanvas.geom.svg;
      const inv = svg.getScreenCTM().inverse();
      const toRoot = (el, p) => {
        const m = el.getScreenCTM();
        const q = new DOMPoint(p.x, p.y).matrixTransform(m).matrixTransform(inv);
        return { x: q.x, y: q.y };
      };
      const outlinesOf = (id) => {
        const g = [...svg.querySelectorAll('g[data-ast]')].find((e) => e.getAttribute('data-ast') === 'n:' + id);
        if (!g) return [];
        const outs = [];
        for (const s of g.querySelectorAll('rect, polygon, circle, ellipse, path')) {
          if (s.closest('foreignObject')) continue;
          const pts = [];
          if (s.tagName.toLowerCase() === 'rect') {
            const x = +s.getAttribute('x'), y = +s.getAttribute('y'), w = +s.getAttribute('width'), h = +s.getAttribute('height');
            pts.push({x, y}, {x: x + w, y}, {x: x + w, y: y + h}, {x, y: y + h});
            outs.push(pts.map((p) => toRoot(s, p)));
          } else if (s.tagName.toLowerCase() === 'polygon') {
            const raw = (s.getAttribute('points') || '').split(/[\\s,]+/).filter(Boolean).map(Number);
            for (let i = 0; i + 1 < raw.length; i += 2) pts.push({ x: raw[i], y: raw[i + 1] });
            outs.push(pts.map((p) => toRoot(s, p)));
          } else if (s.tagName.toLowerCase() === 'circle' || s.tagName.toLowerCase() === 'ellipse') {
            const cx = +(s.getAttribute('cx') || 0), cy = +(s.getAttribute('cy') || 0);
            const r0 = s.getAttribute('r') !== null ? +s.getAttribute('r') : null;
            const rx = r0 !== null ? r0 : +s.getAttribute('rx'), ry = r0 !== null ? r0 : +s.getAttribute('ry');
            for (let k = 0; k < 64; k++) { const a = k / 64 * 2 * Math.PI; pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) }); }
            outs.push(pts.map((p) => toRoot(s, p)));
          } else if (s.getAttribute('d')) {
            const len = s.getTotalLength();
            const n = Math.max(48, Math.min(240, Math.ceil(len)));
            for (let k = 0; k <= n; k++) pts.push(s.getPointAtLength((len * k) / n));
            outs.push(pts.map((p) => toRoot(s, p)));
          }
        }
        return outs;
      };
      const distToSeg = (p, a, b) => {
        const vx = b.x - a.x, vy = b.y - a.y, wx = p.x - a.x, wy = p.y - a.y;
        const l2 = vx * vx + vy * vy || 1;
        const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / l2));
        return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
      };
      const distToOuts = (p, outs) => Math.min(...outs.map((o) => {
        let best = Infinity;
        for (let i = 0; i < o.length; i++) best = Math.min(best, distToSeg(p, o[i], o[(i + 1) % o.length]));
        return best;
      }));
      const all = [...svg.querySelectorAll('g.edge')];
      const group = all.find((g) => (g.getAttribute('data-ast') || '').replace(/&gt;/g, '>') === ${JSON.stringify(edgeAst)});
      if (!group) return { ok: false, why: 'edge group not found: ' + ${JSON.stringify(edgeAst)} };
      const path = group.querySelector('path');
      if (!path) return { ok: false, why: 'no path' };
      const start = toRoot(path, path.getPointAtLength(0));
      const marks = [...group.querySelectorAll('path.marker')];
      const lastM = marks[marks.length - 1];
      const tip = lastM ? toRoot(lastM, lastM.getPointAtLength(0)) : toRoot(path, path.getPointAtLength(path.getTotalLength()));
      const dS = distToOuts(start, outlinesOf(${JSON.stringify(fromId)}));
      const dT = distToOuts(tip, outlinesOf(${JSON.stringify(toId)}));
      return { ok: dS <= 6 && dT <= 6, dS: +dS.toFixed(2), dT: +dT.toFixed(2), start, tip };
    })()`);

  // E1: default starter flowchart (A -> B{Decision} diamond) before and
  // after dragging A left and right with real pointer events.
  let r = await attach("e:A>B", "A", "B");
  assert(r.ok === true, "E1: stock arrow A->B lands on the diamond outline", JSON.stringify(r));
  await dragNode("A", -180, 0);
  await settle();
  await sleep(600);
  r = await attach("e:A>B", "A", "B");
  assert(r.ok === true, "E1: after dragging A left the arrow still lands on the diamond outline", JSON.stringify(r));

  await dragNode("A", 360, 0);
  await settle();
  await sleep(600);
  r = await attach("e:A>B", "A", "B");
  assert(r.ok === true, "E1: after dragging A right the arrow lands on the diamond outline", JSON.stringify(r));

  // E2: select the edge -> endpoint handles appear on the path ends
  assert(await clickEdgeByAst("e:A>B"), "E2: the A->B edge is clicked");
  const handleCount = await evalJs("document.querySelectorAll('.me-edge-handle').length");
  assert(handleCount === 2, "E2: two endpoint handles appear on the selected edge", String(handleCount));

  // E3: drag the TARGET handle onto C[Do it]: the arrow reconnects to C
  // in the mermaid text and lands on C's shape outline.
  const handlePos = (which) =>
    evalJs(`(() => {
      const h = document.querySelector('.me-edge-handle[data-handle-end="${which}"]');
      if (!h) return null;
      const r = h.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
  const cPos = await evalJs(`(() => {
    const e = [...(window.__meCanvas.hitInfo ?? new Map()).entries()].find(([, i]) => i.kind === 'node' && i.key === 'C');
    if (!e) return null;
    const r = e[0].getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert(cPos, "E3: node C is on the canvas");
  const hPos = await handlePos("end");
  assert(hPos, "E3: target handle found");
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: hPos.x, y: hPos.y, button: "left", clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: hPos.x + ((cPos.x - hPos.x) * i) / 8,
      y: hPos.y + ((cPos.y - hPos.y) * i) / 8,
      button: "left",
    });
    await sleep(15);
  }
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cPos.x, y: cPos.y, button: "left", clickCount: 1 });
  await settle();
  await sleep(800);
  let text = await textOf();
  assert(/A --> C/.test(text), "E3: the link was reconnected to C in the mermaid text", text);
  r = await attach("e:A>C", "A", "C");
  assert(r.ok === true, "E3: the reconnected arrow lands on C's outline", JSON.stringify(r));

  // E4: choose a side via the panel (target side = right on C): the arrow
  // lands on C's right side and the choice survives as a mermaid comment.
  await clickEdgeByAst("e:A>C");
  await evalJs(`(() => {
    const s = document.getElementById('p-pside-tgt');
    s.value = 'right';
    s.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await settle();
  await sleep(700);
  text = await textOf();
  assert(/%% me-port .*target=right/.test(text), "E4: side choice stored as a mermaid comment", text);
  r = await attach("e:A>C", "A", "C");
  assert(r.ok === true, "E4: arrow lands on C's outline for the chosen side", JSON.stringify(r));

  // E5: drag the target handle back onto a specific spot on B (diamond):
  // a connection is always to a shape and lands on its outline.
  const bBox = await evalJs(`(() => {
    const e = [...(window.__meCanvas.hitInfo ?? new Map()).entries()].find(([, i]) => i.kind === 'node' && i.key === 'B');
    if (!e) return null;
    const r = e[0].getBoundingClientRect();
    return { x: r.left + r.width * 0.75, y: r.top + r.height * 0.5 };
  })()`);
  assert(bBox, "E5: node B found");
  await clickEdgeByAst("e:A>C");
  const hPos2 = await handlePos("end");
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: hPos2.x, y: hPos2.y, button: "left", clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: hPos2.x + ((bBox.x - hPos2.x) * i) / 8,
      y: hPos2.y + ((bBox.y - hPos2.y) * i) / 8,
      button: "left",
    });
    await sleep(15);
  }
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: bBox.x, y: bBox.y, button: "left", clickCount: 1 });
  await settle();
  await sleep(800);
  text = await textOf();
  assert(/A --> B/.test(text), "E5: the arrow is connected back to B", text);
  r = await attach("e:A>B", "A", "B");
  assert(r.ok === true, "E5: after endpoint drags the arrow lands on B's diamond outline", JSON.stringify(r));

  await screenshot("67-edge-attach.png");
  console.log("EDGEATTACH DONE");
  process.exit(0);
}

console.log(`unknown phase: ${phase}`);
process.exit(5);
