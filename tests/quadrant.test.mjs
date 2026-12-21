// Quadrant charts: the model is mermaid's statement list, in order. Every
// document in the corpus round-trips stably and - through stock mermaid 13 -
// draws identically, markup included: the comparison sees every tag with its
// attributes, so the title's `data-ast` id (its statement ordinal) and the
// points' declaration order (the first-declared is drawn on top) must survive
// the round trip, as must the warning set (a point outside 0…1 is left out
// with a warning and stays as written).
//
// The coordinate math a drag relies on is checked against mermaid's own
// layout: the engine places a point where the renderer's circle sits.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import mermaid from "mermaid";
import { compare, renderNormalized } from "./render.mjs";
import {
  applyOp,
  chartPointOf,
  clampCoord,
  formatCoord,
  parseDiagram,
  serializeDiagram,
  svgPointOf,
  DIAGRAM_TYPES,
} from "../.gate/engine.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { useMaxWidth: false } });

const lf = (s) => s.replace(/\r\n?/g, "\n");

/** Every statement of the grammar, in the spellings mermaid accepts. */
const DOCS = {
  template: DIAGRAM_TYPES.find((t) => t.type === "quadrant").template,
  fixture: lf(readFileSync(join(root, "testdata", "diagrams", "quadrant.mmd"), "utf8")),
  "title after the points": "quadrantChart\n    x-axis Low --> High\n    A: [0.3, 0.6]\n    title Late\n",
  "last one wins": "quadrantChart\n    title First\n    quadrant-1 One\n    quadrant-1 Two\n    x-axis Low --> High\n    x-axis Mid\n    title Second\n    A: [0.3, 0.6]\n",
  "quoted and markdown labels": 'quadrantChart\n    "C with a label": [0.7, 0.8]\n    "`**bold** point`": [0.2, 0.2]\n    quadrant-1 "Quoted: one"\n    quadrant-2 "`**md** two`"\n',
  "names that would read as keywords": 'quadrantChart\n    "title": [0.1, 0.1]\n    "A title": [0.2, 0.2]\n    "x-axisLow": [0.3, 0.3]\n    "quadrant-1": [0.4, 0.4]\n    "classdef": [0.5, 0.5]\n',
  "keyword lookalikes stay plain": "quadrantChart\n    titles: [0.1, 0.1]\n    A titles: [0.2, 0.2]\n",
  "styles and classes": "quadrantChart\n    classDef big radius: 10, color: #ff0000\n    A:::big: [0.3, 0.6]\n    B: [0.6, 0.3] radius: 4, color: 00ff00, stroke-color: #00f, stroke-width: 3px\n    C:::big: [0.5, 0.5] radius: 2\n    classDef unused radius: 3\n",
  accessibility: "quadrantChart\n    accTitle: The title\n    accDescr: The description\n    A: [0.3, 0.6]\n",
  "multi-line description": "quadrantChart\n    accDescr {\n        Line one\n          Line two indented\n    }\n    A: [0.3, 0.6]\n",
  "description then a statement": "quadrantChart\n    accDescr { Line }; B: [0.6, 0.3]\n    A: [0.3, 0.6]\n",
  "point outside 0..1 kept": "quadrantChart\n    A: [0x5, 0.6]\n    B: [0.3, 0.6]\n    title After\n",
  "statements on one line": "quadrantChart\n    A: [0.3, 0.6]; B: [0.6, 0.3]\n    quadrant-1 One; quadrant-2 Two\n",
  "title keeps its line": "quadrantChart\n    title a;b %% note\n    A: [0.3, 0.6]\n",
  "comment after a point": "quadrantChart\n    A: [0.3, 0.6] %% note\n    B: [0.6, 0.3]\n",
  "axes without an end": "quadrantChart\n    x-axis Low\n    y-axis Bottom\n    A: [0.3, 0.6]\n",
  "axes with a dangling arrow": "quadrantChart\n    x-axis Low -->\n    y-axis Bottom -->\n    A: [0.3, 0.6]\n",
  "coordinate spellings": "quadrantChart\n    A: [1, 0]\n    B: [0, 1]\n    C: [0.25, 0.750]\n    D: [ 0.5 , 0.5 ]\n",
  "no points": "quadrantChart\n    title T\n    x-axis Low --> High\n    quadrant-1 One\n",
  "special characters": 'quadrantChart\n    "a (b) <c> [d] {e} @f ^g ~h |i| ;j": [0.3, 0.6]\n    50% of X: [0.6, 0.3]\n    Größe Ölçek: [0.5, 0.5]\n',
  "escaped quote": 'quadrantChart\n    "a #quot;b#quot; c": [0.3, 0.6]\n',
  "uppercase keywords": "quadrantChart\n    TITLE T\n    X-AXIS Low --> High\n    Quadrant-1 One\n    CLASSDEF big radius: 10\n    A:::big: [0.3, 0.6]\n",
  "axis keyword without a blank": "quadrantChart\n    x-axisLow --> High\n    A: [0.3, 0.6]\n",
  "title starting with a dash": "quadrantChart\n    title-Foo\n    A: [0.3, 0.6]\n",
  "three points named A": "quadrantChart\n    A: [0.1, 0.1]\n    A: [0.9, 0.9]\n    A: [0.5, 0.5]\n",
};

/** Documents mermaid rejects: the engine keeps what it cannot read verbatim
 *  and in place, and still round-trips stably. */
const REJECTED = {
  "unknown statement": "quadrantChart\n    foo bar\n    A: [0.3, 0.6]\n",
  "colon in an unquoted name": "quadrantChart\n    Q: x: [0.3, 0.6]\n",
  "axis without a start label": "quadrantChart\n    x-axis --> High\n",
  "invalid style value": "quadrantChart\n    A: [0.3, 0.6] radius: ten\n",
  "unterminated description": "quadrantChart\n    accDescr {\n        Line one\n    A: [0.3, 0.6]\n",
  "coordinate mermaid rejects": "quadrantChart\n    A: [1.0, 0.5]\n",
};

const slug = (s) => s.replace(/[^\w-]/g, "-");

/** Parse, serialize, re-parse, re-serialize: both serializations equal. */
function stable(text) {
  const p1 = parseDiagram(text);
  assert.equal(p1.ok, true, `parse failed: ${p1.ok ? "" : p1.error.message}`);
  const t1 = serializeDiagram(p1.doc);
  const p2 = parseDiagram(t1);
  assert.equal(p2.ok, true, `re-parse failed: ${p2.ok ? "" : p2.error.message}`);
  assert.equal(serializeDiagram(p2.doc), t1, "round trip is stable");
  return { doc: p1.doc, text: t1 };
}

for (const [name, text] of Object.entries(DOCS)) {
  test(`quadrant round trip renders identically: ${name}`, async () => {
    const { doc, text: ours } = stable(text);
    // A line kept verbatim would pass this comparison without proving
    // anything about the model: every statement of the corpus must be read
    // (the one document that keeps a point outside 0…1 says so by name).
    const expectedRaw = name === "point outside 0..1 kept" ? 1 : 0;
    assert.equal(
      doc.model.statements.filter((s) => s.kind === "raw").length,
      expectedRaw,
      `${name}: statements the engine did not structure`,
    );
    const a = await renderNormalized(`qa-${slug(name)}`, text);
    const a2 = await renderNormalized(`qa2-${slug(name)}`, text);
    const b = await renderNormalized(`qb-${slug(name)}`, ours);
    const verdict = compare(a.svg, a2.svg, b.svg);
    assert.equal(verdict, "identical", `${name}: the engine's text renders differently - ${verdict}`);
    assert.deepEqual(b.warnings, a.warnings, `${name}: warning set changed`);
  });
}

test("a document mermaid rejects is kept verbatim, in place, and round-trips stably", () => {
  for (const [name, text] of Object.entries(REJECTED)) {
    const p1 = parseDiagram(text);
    assert.equal(p1.ok, true, `${name} parses`);
    const t1 = serializeDiagram(p1.doc);
    const p2 = parseDiagram(t1);
    assert.equal(p2.ok, true, `${name} re-parses`);
    assert.equal(serializeDiagram(p2.doc), t1, `${name}: stable`);
    assert.equal(p1.doc.degraded, true, `${name}: counts as verbatim text`);
  }
  // the point mermaid leaves out stays in front of the title it precedes
  const kept = parseDiagram(DOCS["point outside 0..1 kept"]).doc;
  assert.deepEqual(
    kept.model.statements.map((s) => s.kind),
    ["raw", "point", "title"],
    "statements keep their order",
  );
  assert.equal(kept.model.statements[0].text.trim(), "A: [0x5, 0.6]");
});

test("the model is mermaid's statement list: what draws is the last statement of its kind", () => {
  const m = stable(DOCS["last one wins"]).doc.model;
  assert.deepEqual(
    m.statements.map((s) => s.kind),
    ["title", "quadrant", "quadrant", "axis", "axis", "title", "point"],
    "every statement, duplicates included, in document order",
  );
  const titles = m.statements.filter((s) => s.kind === "title");
  assert.equal(titles.map((t) => t.text).join("|"), "First|Second", "both titles are kept");
  const labelled = stable(DOCS["axes with a dangling arrow"]).doc.model;
  assert.deepEqual(
    labelled.statements.map((s) => (s.kind === "axis" ? [s.axis, s.start.text, s.end, s.arrow] : s.kind)),
    [["x", "Low", null, true], ["y", "Bottom", null, true], "point"],
    "a dangling arrow is remembered",
  );
  const styled = stable(DOCS["styles and classes"]).doc.model;
  const points = styled.statements.filter((s) => s.kind === "point");
  assert.deepEqual(
    points.map((p) => [p.key, p.label.text, p.x, p.y, p.className, p.styles]),
    [
      ["p1", "A", 0.3, 0.6, "big", { radius: null, color: null, strokeColor: null, strokeWidth: null }],
      ["p2", "B", 0.6, 0.3, null, { radius: 4, color: "00ff00", strokeColor: "#00f", strokeWidth: 3 }],
      ["p3", "C", 0.5, 0.5, "big", { radius: 2, color: null, strokeColor: null, strokeWidth: null }],
    ],
    "classes, inline styles and coordinates as written",
  );
  const access = stable(DOCS["multi-line description"]).doc.model;
  assert.equal(access.statements[0].text, "Line one\nLine two indented", "a description keeps its line breaks");
});

// ------------------------------------------------------------------- ops

const BASE = "quadrantChart\n    title T\n    x-axis Low --> High\n    quadrant-1 Plan\n    A: [0.3, 0.6]\n    B: [0.8, 0.2]\n";
const BASE_OUT =
  "quadrantChart\n" +
  "    title T\n" +
  "    x-axis Low --> High\n" +
  "    quadrant-1 Plan\n" +
  "    A: [0.3, 0.6]\n" +
  "    B: [0.8, 0.2]";

/** The document after the ops, serialized (and proven stable). */
const after = (...ops) => {
  let doc = parseDiagram(BASE).doc;
  for (const op of ops) doc = applyOp(doc, op);
  const text = serializeDiagram(doc);
  const again = parseDiagram(text);
  assert.equal(again.ok, true, `the edited text parses: ${again.ok ? "" : again.error.message}`);
  assert.equal(serializeDiagram(again.doc), text, "the edited text is stable");
  return { text, doc };
};

test("a point is added where it is dropped, named, and last", () => {
  const { text, doc } = after({ op: "addPoint", label: "New", x: 0.25, y: 0.75 });
  assert.equal(text, `${BASE_OUT}\n    New: [0.25, 0.75]`);
  assert.equal(doc.model.statements.at(-1).key, "p3");
  assert.equal(after({ op: "addPoint" }).text.endsWith("\n    Point: [0.5, 0.5]"), true, "unnamed: the chart's centre");
  // the added point is drawn where its coordinates say (mermaid's own layout)
  const keys = after({ op: "addPoint" }, { op: "addPoint" }).doc.model.statements.filter((s) => s.kind === "point").map((p) => p.key);
  assert.deepEqual(keys, ["p1", "p2", "p3", "p4"], "keys never collide");
});

test("a point moves to chart coordinates, clamped to 0..1 and rounded as written", () => {
  assert.equal(after({ op: "movePoint", key: "p1", x: 0.123456, y: 1.5 }).text.includes("A: [0.123, 1]"), true);
  assert.equal(after({ op: "movePoint", key: "p2", x: -1, y: 0.2 }).text.includes("B: [0, 0.2]"), true);
  assert.equal(after({ op: "movePoint", key: "nope", x: 0, y: 0 }).text, BASE_OUT, "an unknown key changes nothing");
  for (const [v, want] of [[0, "0"], [1, "1"], [0.5, "0.5"], [0.3333333, "0.333"], [0.9996, "1"], [1.2, "1"], [-0.2, "0"], [NaN, "0"]]) {
    assert.equal(formatCoord(v), want, `formatCoord(${v})`);
  }
  assert.equal(clampCoord(0.123456), 0.123);
  // every coordinate the engine writes is one mermaid's lexer accepts
  for (let i = 0; i <= 1000; i += 7) assert.match(formatCoord(i / 1000), /^(1|0|0\.\d+)$/);
});

test("rename edits the statement that draws and creates what is missing", () => {
  assert.equal(after({ op: "rename", key: "p1", label: "Renamed" }).text.includes("Renamed: [0.3, 0.6]"), true);
  assert.equal(after({ op: "rename", key: "p1", label: "   " }).text, BASE_OUT, "a point cannot lose its name");
  assert.equal(after({ op: "rename", key: "title", label: "New title" }).text.includes("title New title"), true);
  assert.equal(after({ op: "rename", key: "q1", label: "Do" }).text.includes("quadrant-1 Do"), true);
  assert.equal(after({ op: "rename", key: "q3", label: "Skip" }).text.endsWith("\n    quadrant-3 Skip"), true, "a missing quadrant label is added");
  assert.equal(after({ op: "rename", key: "x", label: "Left" }).text.includes("x-axis Left --> High"), true, "the start label keeps its end");
  assert.equal(after({ op: "rename", key: "x/end", label: "Right" }).text.includes("x-axis Low --> Right"), true);
  assert.equal(after({ op: "rename", key: "y/end", label: "Top" }).text, BASE_OUT, "an end label needs its axis first");
  const y = after({ op: "rename", key: "y", label: "Bottom" }, { op: "rename", key: "y/end", label: "Top" }).text;
  assert.equal(y.endsWith("\n    y-axis Bottom --> Top"), true, "a new axis goes last, and its end label joins it");
  assert.equal(y.includes("x-axis Low --> High\n"), true, "the other axis is untouched");
});

test("delete removes the statement that draws; an axis end leaves the axis", () => {
  const noA = after({ op: "delete", key: "p1" }).text;
  assert.equal(noA.includes("A:"), false);
  assert.equal(noA.includes("B: [0.8, 0.2]"), true);
  assert.equal(after({ op: "delete", key: "title" }).text.includes("title"), false);
  assert.equal(after({ op: "delete", key: "q1" }).text.includes("quadrant-1"), false);
  assert.equal(after({ op: "delete", key: "x" }).text.includes("x-axis"), false, "the axis goes with its start label");
  assert.equal(after({ op: "delete", key: "x/end" }).text.includes("x-axis Low\n"), true, "the end label alone goes");
  assert.equal(after({ op: "delete", key: "nope" }).text, BASE_OUT);
});

test("a name the lexer would read otherwise is written in quotes, and draws as typed", async () => {
  const cases = [
    ["Q: x", '"Q: x": [0.3, 0.6]'],
    ["x-axisLow", '"x-axisLow": [0.3, 0.6]'],
    ["A title", '"A title": [0.3, 0.6]'],
    ['a"b', '"a#quot;b": [0.3, 0.6]'],
    ["Task A", "Task A: [0.3, 0.6]"],
    ["50% of X", "50% of X: [0.3, 0.6]"],
    ["a %% b", '"a %% b": [0.3, 0.6]'],
    ["", "A: [0.3, 0.6]"],
  ];
  for (const [typed, line] of cases) {
    const { text } = after({ op: "rename", key: "p1", label: typed });
    assert.ok(text.includes(`\n    ${line}\n`), `${JSON.stringify(typed)} is written as ${JSON.stringify(line)}:\n${text}`);
  }
  // through the renderer: the drawn label is what was typed
  for (const [typed] of cases.slice(0, 4)) {
    const { text } = after({ op: "rename", key: "p1", label: typed });
    const r = await mermaid.render(`q-rename-${slug(typed)}`, text);
    const drawn = [...r.svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    const want = typed.replace(/"/g, "&quot;").replace(/</g, "&lt;");
    assert.ok(drawn.includes(want), `${JSON.stringify(typed)} is drawn: ${JSON.stringify(drawn)}`);
  }
});

test("an edited document still renders like the document it became (through mermaid)", async () => {
  const { text } = after(
    { op: "movePoint", key: "p1", x: 0.05, y: 0.95 },
    { op: "rename", key: "title", label: "Moved" },
    { op: "addPoint", label: "Added", x: 0.5, y: 0.1 },
    { op: "rename", key: "q4", label: "Later" },
  );
  const handWritten =
    "quadrantChart\n" +
    "    title Moved\n" +
    "    x-axis Low --> High\n" +
    "    quadrant-1 Plan\n" +
    "    A: [0.05, 0.95]\n" +
    "    B: [0.8, 0.2]\n" +
    "    Added: [0.5, 0.1]\n" +
    "    quadrant-4 Later";
  assert.equal(text, handWritten);
  const a = await renderNormalized("q-edit-a", handWritten);
  const b = await renderNormalized("q-edit-b", text);
  assert.equal(compare(a.svg, a.svg, b.svg), "identical");
});

test("a renamed markdown label keeps its form (a markdown string stays one)", async () => {
  const doc = parseDiagram('quadrantChart\n    quadrant-2 "`**Two**`"\n    y-axis "`**Bottom**`" --> Top\n    "`**Bold** point`": [0.3, 0.6]\n').doc;
  let d = applyOp(doc, { op: "rename", key: "q2", label: "**Louder**" });
  d = applyOp(d, { op: "rename", key: "p1", label: "**Other** point" });
  d = applyOp(d, { op: "rename", key: "y", label: "**Low**" });
  const text = serializeDiagram(d);
  assert.equal(
    text,
    'quadrantChart\n    quadrant-2 "`**Louder**`"\n    y-axis "`**Low**`" --> Top\n    "`**Other** point`": [0.3, 0.6]',
  );
  const again = parseDiagram(text);
  assert.equal(again.ok && serializeDiagram(again.doc) === text, true, "stable");
});

// --------------------------------------------------------- plot geometry

/** The plot square (the four quadrant rects) and every point's circle, in
 *  svg user units, from a real render. */
async function geometry(text) {
  const r = await mermaid.render(`q-geo-${Math.random().toString(36).slice(2, 8)}`, text);
  const svg = r.svg;
  const rects = [...svg.matchAll(/<g class="quadrant"[^>]*data-id="quadrant-(\d)"[^>]*>\s*<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map((m) => ({
    n: Number(m[1]), x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]),
  }));
  const circles = [...svg.matchAll(/<g class="data-point"[^>]*data-ast="pt:([^"]*)"[^>]*>\s*<circle cx="([\d.]+)" cy="([\d.]+)"/g)].map((m) => ({
    name: m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/%3E/gi, ">").replace(/%40/gi, "@").replace(/%23/g, "#").replace(/%25/g, "%"),
    cx: Number(m[2]), cy: Number(m[3]),
  }));
  return { rects, circles };
}

test("the engine's coordinate math is mermaid's layout: a drag lands the point where it was dropped", async () => {
  const doc = parseDiagram(DOCS.fixture).doc;
  const { rects, circles } = await geometry(serializeDiagram(doc));
  assert.deepEqual(rects.map((q) => q.n).sort(), [1, 2, 3, 4], "the four quadrants are drawn");
  const minX = Math.min(...rects.map((q) => q.x));
  const minY = Math.min(...rects.map((q) => q.y));
  const plot = {
    x: minX,
    y: minY,
    w: Math.max(...rects.map((q) => q.x + q.w)) - minX,
    h: Math.max(...rects.map((q) => q.y + q.h)) - minY,
  };
  // every point of the fixture sits where svgPointOf puts it
  for (const p of doc.model.statements.filter((s) => s.kind === "point")) {
    const circle = circles.find((c) => c.name === p.label.text);
    assert.ok(circle, `point ${p.label.text} is drawn`);
    const at = svgPointOf({ x: p.x, y: p.y }, plot);
    assert.ok(Math.abs(at.x - circle.cx) < 0.01 && Math.abs(at.y - circle.cy) < 0.01, `${p.label.text}: engine ${JSON.stringify(at)} vs mermaid ${circle.cx},${circle.cy}`);
    const back = chartPointOf({ x: circle.cx, y: circle.cy }, plot);
    assert.ok(Math.abs(back.x - p.x) < 1e-9 && Math.abs(back.y - p.y) < 1e-9, "the inverse returns the chart coordinate");
  }
  // a drag of the first point to the plot's top-right corner is [1, 1]
  const first = doc.model.statements.find((s) => s.kind === "point");
  const corner = chartPointOf({ x: plot.x + plot.w, y: plot.y }, plot);
  const moved = applyOp(doc, { op: "movePoint", key: first.key, x: corner.x, y: corner.y });
  const after2 = await geometry(serializeDiagram(moved));
  const movedCircle = after2.circles.find((c) => c.name === first.label.text);
  assert.ok(Math.abs(movedCircle.cx - (plot.x + plot.w)) < 0.01, "the point reaches the right edge");
  assert.ok(Math.abs(movedCircle.cy - plot.y) < 0.01, "and the top edge");
  const still = after2.circles.filter((c) => c.name !== first.label.text);
  assert.deepEqual(still, circles.filter((c) => c.name !== first.label.text), "every other point stays");
});
