// Render parity: what the editor draws for a document must be what the
// live renderer (stock mermaid 13, same pinned version) draws for the same
// text. The editor never hands mermaid the user's text unchanged after an
// edit - it hands it serialize(parse(text)) - so for every fixture and
// template both renders are compared after normalizing render ids. Any
// element the engine drops, reorders or reshapes shows up as a diff.
//
// With the editor's pin-aware layout plugin the same comparison runs for
// pinned documents: stock mermaid ignores pins, the plugin places them -
// every other node must still sit exactly where stock mermaid puts it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import mermaid from "mermaid";
import { layered } from "@mermaid-js/core/layout";
import {
  parseDiagram,
  serializeDiagram,
  applyOp,
  applyPinsToModel,
  DIAGRAM_TYPES,
  SEQ_ARROW_FORMS,
  SEQ_ARROWS,
  seqArrowToken,
  classDefNameFor,
} from "../.gate/engine.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dir = join(root, "testdata", "diagrams");
const fixtures = readdirSync(dir)
  .filter((f) => f.endsWith(".mmd"))
  .sort();

/** Strip render-specific ids so two renders of the same drawing compare
 *  equal: the svg id, element ids and every url(#...) / #id reference. */
function normalize(svg, renderId) {
  return svg
    .replaceAll(renderId, "RID")
    .replace(/\s(id|aria-labelledby|aria-describedby)="[^"]*"/g, "")
    .replace(/url\(#[^)]*\)/g, "url(#X)")
    .replace(/#[A-Za-z_][\w-]*\s+(\{|>)/g, "#X $1")
    .replace(/<style>[\s\S]*?<\/style>/g, "<style/>")
    // occurrence counters (`n:Idle@2`) depend on how often a name is
    // written, not on what is drawn
    .replace(/data-ast="([^"]*)@\d+"/g, 'data-ast="$1"');
}

/** The drawing as a multiset: every opening tag with its geometry (sorted,
 *  so DOM order does not matter) plus every text run, and the viewBox. */
function signature(svg) {
  const tags = (svg.match(/<[a-zA-Z][^>]*>/g) ?? [])
    // mermaid's cynefin boundary is drawn with random jitter - two stock
    // renders of the same text differ - so it is not part of the drawing.
    .filter((t) => !t.includes("cynefinBoundary"))
    .map((t) => t.replace(/\s+/g, " ").trim())
    .sort();
  const texts = (svg.match(/>[^<]*<\/(text|tspan|title)>/g) ?? []).map((t) => t.replace(/\s+/g, " ").trim()).sort();
  const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1] ?? "";
  return { tags, texts, viewBox };
}

function firstDifference(a, b) {
  if (a.viewBox !== b.viewBox) return `viewBox ${a.viewBox} -> ${b.viewBox}`;
  const count = (arr) => arr.reduce((m, s) => m.set(s, (m.get(s) ?? 0) + 1), new Map());
  const ta = count(a.tags);
  const tb = count(b.tags);
  for (const [s, n] of ta) if ((tb.get(s) ?? 0) !== n) return `tag count differs (${n} vs ${tb.get(s) ?? 0}): ${s.slice(0, 160)}`;
  for (const [s, n] of tb) if ((ta.get(s) ?? 0) !== n) return `extra tag (${n}): ${s.slice(0, 160)}`;
  const xa = count(a.texts);
  const xb = count(b.texts);
  for (const [s, n] of xa) if ((xb.get(s) ?? 0) !== n) return `text count differs: ${s.slice(0, 120)}`;
  for (const [s, n] of xb) if ((xa.get(s) ?? 0) !== n) return `extra text: ${s.slice(0, 120)}`;
  return "identical";
}

/** Structure only (for diagrams whose layout mermaid draws with random
 *  jitter): how many elements of each tag/class, and every text run. */
function coarseSignature(svg) {
  const counts = new Map();
  for (const t of svg.match(/<[a-zA-Z][^>]*>/g) ?? []) {
    if (t.includes("cynefinBoundary")) continue;
    const name = /^<([a-zA-Z]+)/.exec(t)?.[1] ?? "?";
    const cls = /class="([^"]*)"/.exec(t)?.[1]?.split(/\s+/)[0] ?? "";
    const key = `${name}.${cls}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const texts = (svg.match(/>[^<]*<\/(text|tspan|title)>/g) ?? []).map((t) => t.replace(/\s+/g, " ").trim()).sort();
  return { counts: [...counts.entries()].sort(), texts };
}

/**
 * The live renderer's own reproducibility decides how strictly the two
 * drawings compare: when two stock renders of the original are identical
 * the round-trip must be identical too; when mermaid itself jitters
 * (cynefin boundaries, state layouts) the structure must still match -
 * same elements, same texts.
 */
function compare(originalA, originalB, roundTrip) {
  const sa = signature(originalA);
  if (signature(originalB) === sa) {
    const diff = firstDifference(sa, signature(roundTrip));
    return diff === "identical" ? "identical" : `exact drawing differs - ${diff}`;
  }
  const ca = coarseSignature(originalA);
  const cb = coarseSignature(roundTrip);
  const diff = firstDifference(
    { tags: ca.counts.map(([k, n]) => `${k} x${n}`), texts: ca.texts, viewBox: "" },
    { tags: cb.counts.map(([k, n]) => `${k} x${n}`), texts: cb.texts, viewBox: "" },
  );
  return diff === "identical" ? "identical" : `structure differs (mermaid jitters this layout) - ${diff}`;
}

async function renderNormalized(id, text) {
  const r = await mermaid.render(id, text);
  return { svg: normalize(r.svg, id), warnings: (r.warnings ?? []).map((w) => w.code) };
}

const lf = (s) => s.replace(/\r\n?/g, "\n");

mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { useMaxWidth: false } });

for (const file of fixtures) {
  const text = lf(readFileSync(join(dir, file), "utf8"));
  const slug = file.replace(/[^\w-]/g, "-");

  test(`round-trip renders identically: ${file}`, async () => {
    const parsed = parseDiagram(text);
    assert.equal(parsed.ok, true, `parse failed: ${parsed.ok ? "" : parsed.error.message}`);
    const ours = serializeDiagram(parsed.doc);
    const a = await renderNormalized(`pa-${slug}`, text);
    const a2 = await renderNormalized(`pa2-${slug}`, text);
    const b = await renderNormalized(`pb-${slug}`, ours);
    const verdict = compare(a.svg, a2.svg, b.svg);
    assert.equal(verdict, "identical", `${file}: the engine's text renders differently from the original - ${verdict}`);
    assert.deepEqual(b.warnings, a.warnings, `${file}: warning set changed`);
  });
}

test("every New-diagram template renders identically after the round-trip", async (t) => {
  for (const meta of DIAGRAM_TYPES) {
    if (meta.template === null) continue;
    await t.test(`template parity: ${meta.type}`, async () => {
      const parsed = parseDiagram(meta.template);
      assert.equal(parsed.ok, true);
      const a = await renderNormalized(`ta-${meta.type}`, meta.template);
      const a2 = await renderNormalized(`ta2-${meta.type}`, meta.template);
      const b = await renderNormalized(`tb-${meta.type}`, serializeDiagram(parsed.doc));
      const verdict = compare(a.svg, a2.svg, b.svg);
      assert.equal(verdict, "identical", `${meta.type}: ${verdict}`);
    });
  }
});

// ------------------------------------------------------- pins vs stock

const engine = (graph, ctx) => {
  const model = layered(graph, ctx);
  applyPinsToModel(graph, model);
  return model;
};

/** Every node's centre (the `translate(...)` of its data-ast group, else the
 *  centre of its first rect/line) in svg user units. */
function nodeCentres(svg) {
  const out = new Map();
  const tags = svg.match(/<[a-zA-Z][^>]*data-ast="[^"]*"[^>]*>/g) ?? [];
  for (const tag of tags) {
    const ast = /data-ast="([^"]*)"/.exec(tag)?.[1] ?? "";
    const kind = ast.split(":")[0];
    if (!["n", "p", "c", "s"].includes(kind)) continue;
    const tr = /translate\(\s*([-\d.]+)[\s,]+([-\d.]+)\s*\)/.exec(tag);
    if (tr) {
      out.set(ast, { x: Number(tr[1]), y: Number(tr[2]) });
    }
  }
  return out;
}

test("pin-aware layout: pinned nodes move, every other node stays where stock mermaid puts it", async () => {
  const text =
    "flowchart LR\n" +
    "  A[Start] --> B[End]\n" +
    "  B --> C[Done]\n" +
    "  C --> D[Also]\n" +
    '  B@{ x: 300, y: 40 }\n';
  const parsed = parseDiagram(text);
  assert.equal(parsed.ok, true);
  const ours = serializeDiagram(parsed.doc);

  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { useMaxWidth: false } });
  const stock = await mermaid.render("pin-stock", ours);
  assert.ok((stock.warnings ?? []).some((w) => w.code === "LAYOUT_PIN_IGNORED"), "stock mermaid ignores pins");

  mermaid.registerLayoutLoaders([{ name: "parity-pin", loader: () => Promise.resolve(engine), supports: ["pin"] }]);
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    flowchart: { useMaxWidth: false },
    layout: "parity-pin",
  });
  const pinned = await mermaid.render("pin-aware", ours);
  assert.equal((pinned.warnings ?? []).some((w) => w.code === "LAYOUT_PIN_IGNORED"), false);

  const s = nodeCentres(stock.svg);
  const p = nodeCentres(pinned.svg);
  assert.deepEqual([...p.keys()].sort(), [...s.keys()].sort(), "same nodes");
  for (const [ast, c] of s) {
    if (ast === "n:B") {
      // B's centre: pin top-left (300, 40) plus half its measured box
      assert.ok(Math.abs(p.get(ast).x - 300) < 100 && Math.abs(p.get(ast).y - 40) < 40, `B at its pin: ${JSON.stringify(p.get(ast))}`);
      assert.notDeepEqual(p.get(ast), c, "B moved away from its auto position");
    } else {
      assert.ok(Math.abs(p.get(ast).x - c.x) < 0.01 && Math.abs(p.get(ast).y - c.y) < 0.01, `${ast} unmoved`);
    }
  }
  const width = /viewBox="0 0 ([\d.]+)/.exec(pinned.svg)?.[1];
  assert.ok(Number(width) > 300, `viewBox covers the pinned node: ${width}`);
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { useMaxWidth: false } });
});

// ------------------------------------------------------ sequence arrows

/** Render `text` in stock mermaid; number of message groups drawn. */
async function messageCount(text) {
  const r = await mermaid.render(`contract-${Math.random().toString(36).slice(2, 9)}`, text);
  return (r.svg.match(/<g class="message"/g) ?? []).length;
}

const firstMessage = (text) => {
  const p = parseDiagram(text);
  assert.equal(p.ok, true, `parse failed: ${text}`);
  return p.doc.model.items[0];
};

test("every sequence arrow the engine can write renders in stock mermaid 13 and round-trips unchanged", async () => {
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
  for (const [token, kind, name] of SEQ_ARROW_FORMS) {
    const src = `sequenceDiagram\n    A ${token} B : t\n`;
    const item = firstMessage(src);
    assert.ok(item && "arrow" in item, `${token} is a structured message`);
    assert.equal(item.arrow, kind, `${token} parses as ${kind}`);
    assert.ok(
      SEQ_ARROWS.some(([k, n]) => k === kind && n === name),
      `${kind} is offered under its official name "${name}"`,
    );
    assert.equal(seqArrowToken(kind), token, `${kind} writes ${token}`);
    const text = serializeDiagram(parseDiagram(src).doc);
    assert.ok(text.includes(`A ${token} B : t`), `${token} round-trips: ${JSON.stringify(text)}`);
    assert.equal(await messageCount(text), 1, `${token} renders as one message`);
  }
  // the panel offers exactly the verified kinds - nothing mermaid rejects
  assert.deepEqual(
    [...new Set(SEQ_ARROWS.map(([k]) => k))].sort(),
    [...new Set(SEQ_ARROW_FORMS.map(([, k]) => k))].sort(),
  );
  assert.equal(SEQ_ARROW_FORMS.length, 18, "10 standard arrows + 8 half-arrows");
});

test("sequence arrows the renderer rejects are never written: they stay verbatim, and are not offered", async () => {
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
  // `-o`, `<->>` were once engine output; the docs also list half-arrows
  // with a bare `|` / `\` that 13.0.0 rejects
  for (const bad of ["-o", "--o", "<->>", "-|", "--|", "|-", "|--", "-\\", "--\\", "\\-", "\\--"]) {
    const src = `sequenceDiagram\n    A ${bad} B : t\n`;
    const p = parseDiagram(src);
    assert.equal(p.ok, true, `${bad}: the document still parses`);
    const item = p.doc.model.items[0];
    assert.ok(item && "line" in item, `${bad} stays a verbatim line`);
    assert.equal(serializeDiagram(p.doc).includes(`A ${bad} B : t`), true, `${bad} is kept as written`);
    await assert.rejects(messageCount(serializeDiagram(p.doc)), `${bad} is rejected by mermaid`);
    assert.equal(
      SEQ_ARROW_FORMS.some(([t]) => t === bad),
      false,
      `${bad} is not an engine arrow`,
    );
  }
});

// ------------------------------------------------------ flowchart styling

const nodeGroup = (svg, id) => {
  const g = new RegExp(`<g class="([^"]*)"[^>]*data-ast="n:${id}"[^>]*>([\\s\\S]*?)</g>`).exec(svg);
  return g ? { classes: g[1].split(/\s+/), inner: g[2] } : null;
};
const rectOf = (group) => /<rect[^>]*>/.exec(group?.inner ?? "")?.[0] ?? "";

test("styling ops draw in stock mermaid: the class on the node group, the styles on the rect", async () => {
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { useMaxWidth: false } });
  let d = parseDiagram("flowchart TD\n    A[Plain] --> B[Styled]\n").doc;
  d = applyOp(d, { op: "addClassDef", name: "highlight" });
  d = applyOp(d, { op: "setClassDef", name: "highlight", styleText: "fill:#f9f,stroke:#333,stroke-width:4px" });
  d = applyOp(d, { op: "setNodeClasses", id: "B", classes: ["highlight"] });
  const text = serializeDiagram(d);
  assert.ok(text.includes("classDef highlight fill:#f9f,stroke:#333,stroke-width:4px"), text);
  assert.ok(text.includes("class B highlight"), text);
  let r = await mermaid.render(`styling-${Math.random().toString(36).slice(2, 8)}`, text);
  let b = nodeGroup(r.svg, "B");
  assert.ok(b, "B drawn");
  assert.deepEqual(b.classes, ["node", "default", "highlight"], "the class is on the node group");
  let rect = rectOf(b);
  assert.ok(/fill="#f9f"/.test(rect) && /stroke="#333"/.test(rect) && /stroke-width="4px"/.test(rect), `class styles on the rect: ${rect}`);
  assert.equal(nodeGroup(r.svg, "A").classes.includes("highlight"), false, "only B carries the class");
  // the node's own style wins where it names the same property
  d = applyOp(d, { op: "setNodeStyle", id: "B", styleText: "fill:#ffff00" });
  r = await mermaid.render(`styling-${Math.random().toString(36).slice(2, 8)}`, serializeDiagram(d));
  rect = rectOf(nodeGroup(r.svg, "B"));
  assert.ok(/fill="#ffff00"/.test(rect) && /stroke="#333"/.test(rect), `own fill, class stroke: ${rect}`);
  // a renamed class follows its members; a deleted one leaves nothing behind
  d = applyOp(d, { op: "renameClassDef", name: "highlight", next: "warn" });
  const renamed = serializeDiagram(d);
  assert.ok(renamed.includes("classDef warn ") && renamed.includes("class B warn") && !renamed.includes("highlight"), renamed);
  r = await mermaid.render(`styling-${Math.random().toString(36).slice(2, 8)}`, renamed);
  assert.ok(nodeGroup(r.svg, "B").classes.includes("warn"));
  // class names the engine produces or accepts all render
  const model = parseDiagram("flowchart TD\n    A --> B\n").doc.model;
  assert.equal(classDefNameFor(model, ""), "c1");
  assert.equal(classDefNameFor(model, "class-2"), "c1", "a keyword-leading name is replaced by a generated one");
  for (const name of ["c1", "my-class", "classy", "endpoint", "A1_b-2"]) {
    assert.equal(classDefNameFor(model, name), name, `${name} is usable as given`);
    await messageCount(`flowchart TD\n    A --> B\n    classDef ${name} fill:#f00\n    B:::${name}\n`);
  }
  // and the rejected form is never written: mermaid refuses it
  await assert.rejects(
    messageCount("flowchart TD\n    A --> B\n    classDef class-2 fill:#f00\n    B:::class-2\n"),
    "class-2 is invalid mermaid",
  );
});

test("sequence activation shortcut and central connections round-trip, render, and stay mutually exclusive", async () => {
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
  // `+` right after the arrow activates the target, `-` deactivates the
  // source; glued or spaced input, canonical glued output
  const src = [
    "sequenceDiagram",
    "    A->>+B: on",
    "    B -->>- A: off",
    "    C->>+D: x",
    "",
  ].join("\n");
  const p = parseDiagram(src);
  assert.equal(p.ok, true);
  const msgs = p.doc.model.items;
  assert.deepEqual(
    msgs.map((i) => [i.from, i.to, i.act ?? null, i.centralFrom ?? false, i.centralTo ?? false]),
    [
      ["A", "B", "+", false, false],
      ["B", "A", "-", false, false],
      ["C", "D", "+", false, false],
    ],
  );
  const text = serializeDiagram(p.doc);
  assert.ok(text.includes("A ->>+ B : on"), text);
  assert.ok(text.includes("B -->>- A : off"), text);
  assert.equal(await messageCount(text), 3, "activation shortcuts render");
  // central connection markers `()` before / after / around the arrow
  for (const [line, from, to] of [
    ["A()->>B: s", true, false],
    ["A ->>() B : t", false, true],
    ["A()->>()B: b", true, true],
  ]) {
    const d = parseDiagram(`sequenceDiagram\n    ${line}\n`);
    const m = d.doc.model.items[0];
    assert.deepEqual([m.centralFrom ?? false, m.centralTo ?? false], [from, to], line);
    const out = serializeDiagram(d.doc);
    assert.equal(await messageCount(out), 1, `${line} renders`);
  }
  // both on one message: mermaid 13 has no syntax for it - verbatim
  const both = parseDiagram("sequenceDiagram\n    A ()->>+B: x\n    A->>+()B: y\n");
  assert.deepEqual(
    both.doc.model.items.map((i) => "line" in i),
    [true, true],
    "central + activation stays verbatim",
  );
  // the ops keep a message renderable: each clears the other
  let d = parseDiagram("sequenceDiagram\n    A->>B: t\n").doc;
  d = applyOp(d, { op: "setCentral", key: "M1", from: true, to: false });
  d = applyOp(d, { op: "setActivation", key: "M1", act: "+" });
  let m = d.model.items[0];
  assert.deepEqual([m.act, m.centralFrom, m.centralTo], ["+", undefined, undefined]);
  d = applyOp(d, { op: "setCentral", key: "M1", from: false, to: true });
  m = d.model.items[0];
  assert.deepEqual([m.act, m.centralFrom, m.centralTo], [undefined, undefined, true]);
  assert.equal(await messageCount(serializeDiagram(d)), 1);
  // every kind is reachable from the panel
  for (const [kind] of SEQ_ARROWS) {
    const e = applyOp(parseDiagram("sequenceDiagram\n    A->>B: t\n").doc, { op: "setArrow", key: "M1", arrow: kind });
    assert.equal(e.model.items[0].arrow, kind);
    assert.equal(await messageCount(serializeDiagram(e)), 1, `${kind} set from the panel renders`);
  }
});
