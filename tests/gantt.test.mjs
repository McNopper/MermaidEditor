// Gantt charts: the model is mermaid's statement order (it numbers the
// tasks `task0`, `task1` on the bars and the id-less ones' AST ids by it).
// Every document here round-trips stably and - through stock mermaid 13 -
// draws identically, markup included; nothing in the corpus is left
// verbatim except the documents that say so. The task data (`: a1,
// 2026-01-01, 10d`) is mermaid's own, kept as written.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import mermaid from "mermaid";
import { compare, renderNormalized } from "./render.mjs";
import {
  applyOp,
  gTaskAstId,
  gTaskTagId,
  parseDiagram,
  serializeDiagram,
  DIAGRAM_TYPES,
} from "../.gate/engine.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { useMaxWidth: false } });

const lf = (s) => s.replace(/\r\n?/g, "\n");

const DOCS = {
  template: DIAGRAM_TYPES.find((t) => t.type === "gantt").template,
  fixture: lf(readFileSync(join(root, "testdata", "diagrams", "gantt.mmd"), "utf8")),
  "sections and task data": "gantt\n    title Project plan\n    dateFormat YYYY-MM-DD\n    section Phase 1\n    Research :a1, 2026-01-01, 10d\n    Design :after a1, 1w\n    section Phase 2\n    Build :2026-01-21, 3d\n",
  "statuses and milestone": "gantt\n    dateFormat YYYY-MM-DD\n    Research :done, a1, 2026-01-01, 5d\n    Build :crit, b1, after a1, 5d\n    Ship :active, c1, after b1, 5d\n    Launch :milestone, m1, after c1, 0d\n",
  "auto ids in order": "gantt\n    dateFormat YYYY-MM-DD\n    A :2026-01-01, 1d\n    B :bb, 2026-01-02, 1d\n    C :2026-01-03, 1d\n    D :2026-01-04, 1d\n",
  "every setting": "gantt\n    title T\n    dateFormat YYYY-MM-DD\n    axisFormat %d/%m\n    excludes weekends\n    includes 2026-01-06\n    todayMarker off\n    tickInterval 1week\n    A :a1, 2026-01-01, 5d\n",
  "labels as written": 'gantt\n    dateFormat YYYY-MM-DD\n    "Build x" :a1, 2026-01-01, 5d\n    Build v1.2 (x) :b1, 2026-01-01, 5d\n    Q1\'24 :c1, 2026-01-01, 5d\n',
  "title keeps its line": "gantt\n    title A title %% note\n    dateFormat YYYY-MM-DD\n    A :a1, 2026-01-01, 5d\n",
  "no sections": "gantt\n    dateFormat YYYY-MM-DD\n    A :a1, 2026-01-01, 5d\n",
};

/** Documents mermaid rejects or reads a warning out of: kept as written,
 *  still stable. */
const KEPT = {
  "no tags": "gantt\n    Build\n    Start :a1, 2026-01-01\n",
  "empty tags": "gantt\n    dateFormat YYYY-MM-DD\n    A :\n",
  "tags in the wrong order": "gantt\n    dateFormat YYYY-MM-DD\n    A :2026-01-01, 5d, a1\n",
  "comment in a task": "gantt\n    dateFormat YYYY-MM-DD\n    A :a1, 2026-01-01, 5d %% note\n",
  // mermaid splits statements at `;` but its label keeps the separator
  // (`; B`) - a split this engine cannot reproduce, so the line stays
  "statements on one line": "gantt\n    dateFormat YYYY-MM-DD\n    A :a1, 2026-01-01, 5d; B :b1, 2026-01-01, 5d\n",
};

const slug = (s) => s.replace(/[^\w-]/g, "-");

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
  test(`gantt round trip renders identically: ${name}`, async () => {
    const { doc, text: ours } = stable(text);
    // a line kept verbatim would pass this comparison without proving
    // anything about the model: the corpus must be fully structured
    assert.equal(
      doc.model.statements.filter((s) => s.kind === "raw").length,
      0,
      `${name}: statements the engine did not structure`,
    );
    const a = await renderNormalized(`ga-${slug(name)}`, text);
    const a2 = await renderNormalized(`ga2-${slug(name)}`, text);
    const b = await renderNormalized(`gb-${slug(name)}`, ours);
    const verdict = compare(a.svg, a2.svg, b.svg);
    assert.equal(verdict, "identical", `${name}: the engine's text renders differently - ${verdict}`);
    assert.deepEqual(b.warnings, a.warnings, `${name}: warning set changed`);
  });
}

test("a gantt mermaid rejects or warns about is kept as written, and round-trips stably", () => {
  for (const [name, text] of Object.entries(KEPT)) {
    const p1 = parseDiagram(text);
    assert.equal(p1.ok, true, `${name} parses`);
    const t1 = serializeDiagram(p1.doc);
    const p2 = parseDiagram(t1);
    assert.equal(p2.ok, true, `${name} re-parses`);
    assert.equal(serializeDiagram(p2.doc), t1, `${name}: stable`);
  }
  const written = (name) => serializeDiagram(parseDiagram(KEPT[name]).doc);
  // the lines mermaid rejects are kept verbatim, in place
  assert.equal(written("empty tags"), KEPT["empty tags"].replace(/\n$/, ""));
  assert.equal(written("statements on one line"), KEPT["statements on one line"].replace(/\n$/, ""));
  assert.equal(written("comment in a task"), KEPT["comment in a task"].replace(/\n$/, ""));
  assert.ok(written("no tags").includes("    Build"), "the task without tags is kept as written");
  // a modelled task keeps its tags exactly - they may be invalid task data
  // (mermaid reports that), but the text is not rewritten around them
  assert.ok(written("tags in the wrong order").includes("A : 2026-01-01, 5d, a1"), written("tags in the wrong order"));
  const comment = parseDiagram(KEPT["comment in a task"]).doc;
  assert.deepEqual(comment.model.statements.map((s) => s.kind), ["setting", "raw"]);
  assert.ok(comment.model.statements[1].text.includes("%% note"), "the comment stays with its task");
});

test("the keys mirror mermaid's own ids, and the order is the drawing", () => {
  const doc = stable(DOCS["sections and task data"]).doc;
  const m = doc.model;
  assert.deepEqual(
    m.statements.map((s) => (s.kind === "task" ? `t:${s.key} ${s.label}` : s.kind === "section" ? `s:${s.key} ${s.name}` : s.kind)),
    ["title", "setting", "s:s1 Phase 1", "t:t1 Research", "t:t2 Design", "s:s2 Phase 2", "t:t3 Build"],
    "statements in document order",
  );
  // mermaid tags the bars `t:<id>`: an id the tags give, else task<N>
  // counting the id-less tasks in that same order
  const tasks = m.statements.filter((s) => s.kind === "task");
  assert.deepEqual(tasks.map((t) => gTaskTagId(t)), ["a1", null, null]);
  assert.deepEqual(tasks.map((t) => gTaskAstId(m, t)), ["a1", "task1", "task2"]);
  const mixed = stable(DOCS["auto ids in order"]).doc.model;
  assert.deepEqual(
    mixed.statements.filter((s) => s.kind === "task").map((t) => gTaskAstId(mixed, t)),
    ["task1", "bb", "task2", "task3"],
  );
});

test("gantt ops: add, rename and delete", () => {
  const base = "gantt\n    title T\n    dateFormat YYYY-MM-DD\n    section One\n    A :a1, 2026-01-01, 5d\n";
  const after = (...ops) => {
    let doc = parseDiagram(base).doc;
    for (const op of ops) doc = applyOp(doc, op);
    const text = serializeDiagram(doc);
    assert.equal(serializeDiagram(parseDiagram(text).doc), text, "stable");
    return { text, doc };
  };
  // a task without a target joins the section it would read back into
  let r = after({ op: "addTask", label: "B", tags: "1d" });
  assert.ok(r.text.endsWith("    B : 1d"), r.text);
  r = after({ op: "addTask", label: "B", tags: "after a1, 1d", into: "s1" });
  assert.ok(r.text.endsWith("    B : after a1, 1d"), r.text);
  r = after({ op: "addSection", name: "Two" }, { op: "addTask", label: "C", tags: "2026-01-01, 1d" });
  assert.ok(r.text.endsWith("    section Two\n    C : 2026-01-01, 1d"), r.text);
  // renames: a task label never holds a colon (the first one splits the
  // statement), a section name or the title is free text
  assert.ok(after({ op: "rename", key: "t1", label: "Renamed" }).text.includes("    Renamed : a1, 2026-01-01, 5d"), "task renamed");
  assert.equal(after({ op: "rename", key: "t1", label: "a:b" }).text.includes("    A : a1"), true, "a label with a colon is refused");
  assert.equal(after({ op: "rename", key: "t1", label: "  " }).text.includes("    A : a1"), true, "an emptied label is refused");
  assert.ok(after({ op: "rename", key: "s1", label: "Phase: one" }).text.includes("    section Phase: one"), "a section name may hold a colon");
  assert.ok(after({ op: "rename", key: "title", label: "New" }).text.includes("    title New"), "title renamed");
  // deletes: a task alone, a section with everything under it, the title
  r = after({ op: "delete", key: "t1" });
  assert.ok(!r.text.includes("A :") && r.text.includes("section One"), r.text);
  r = after({ op: "delete", key: "s1" });
  assert.ok(!r.text.includes("section One") && !r.text.includes("A :"), r.text);
  r = after({ op: "delete", key: "title" });
  assert.ok(!r.text.includes("title"), r.text);
  assert.equal(after({ op: "delete", key: "nope" }).text, serializeDiagram(parseDiagram(base).doc), "an unknown key changes nothing");
});

test("an edited gantt draws like the document it became (through mermaid)", async () => {
  let doc = parseDiagram("gantt\n    dateFormat YYYY-MM-DD\n    A :a1, 2026-01-01, 5d\n").doc;
  doc = applyOp(doc, { op: "addTask", label: "B", tags: "after a1, 3d", into: null });
  doc = applyOp(doc, { op: "rename", key: "t1", label: "First" });
  const text = serializeDiagram(doc);
  const handWritten = "gantt\n    dateFormat YYYY-MM-DD\n    First : a1, 2026-01-01, 5d\n    B : after a1, 3d";
  assert.equal(text, handWritten);
  const a = await renderNormalized("gt-edit-a", handWritten);
  const b = await renderNormalized("gt-edit-b", text);
  assert.equal(compare(a.svg, a.svg, b.svg), "identical");
});
