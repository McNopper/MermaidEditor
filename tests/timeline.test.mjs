// Timelines: the model is mermaid's statement order (it numbers the
// periods `per:N`, their events `ev:N.M` and the sections `sec:N` by it).
// Every document here round-trips stably and - through stock mermaid 13 -
// draws identically, markup included; nothing in the corpus is left
// verbatim except the one document that says so. The ` : ` rule is the
// grammar's: it separates the statement's parts, so a label can never
// contain one and the ops refuse to write one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import mermaid from "mermaid";
import { compare, renderNormalized } from "./render.mjs";
import { applyOp, parseDiagram, serializeDiagram, DIAGRAM_TYPES } from "../.gate/engine.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { useMaxWidth: false } });

const lf = (s) => s.replace(/\r\n?/g, "\n");

const DOCS = {
  template: DIAGRAM_TYPES.find((t) => t.type === "timeline").template,
  fixture: lf(readFileSync(join(root, "testdata", "diagrams", "timeline.mmd"), "utf8")),
  "sections and continuation": "timeline\n    title T\n    section One\n        2002 : A\n                 : B\n        2004 : C\n    section Two\n        2005 : D\n    2006 : E\n",
  "several events on a period": "timeline\n    2004 : Facebook : Google\n    2005 : Youtube\n",
  "period without events": "timeline\n    2002\n    2003 : B\n",
  "labels as written": "timeline\n    v1.2 : A\n    Q1'24 : B : C\n    \"a : b\" : D\n",
  "quoted section name": 'timeline\n    section "One two"\n    2002 : A\n',
  "title keeps its line": "timeline\n    title a;b %% note\n    2002 : A\n",
  accessibility: "timeline\n    accTitle: T\n    accDescr: D\n    2002 : A\n",
  "multi-line description": "timeline\n    accDescr {\n        Line one\n          Line two\n    }\n    2002 : A\n",
  "colons in an event": "timeline\n    2002 : a:b\n    2003 : c:d : e:f\n    2004 : A :B\n",
  "comment as text": "timeline\n    2002 : A %% note\n    2003%% note : B\n",
  "semicolon is text": "timeline\n    2002 : A; 2003 : B\n",
  "tabs and blank lines": "timeline\n\n\t2002 : A\n\t\t\t: B\n\n\t2003 : C\n",
  "no title": "timeline\n    2002 : A\n",
};

/** Documents mermaid rejects: kept verbatim, in place, still stable. */
const REJECTED = {
  "no blank after the colon": "timeline\n    2002:A\n    2003 : B\n",
  "empty event": "timeline\n    2002 :\n",
  "empty event piece": "timeline\n    2002 : A : : B\n",
  "trailing separator": "timeline\n    2002 : A :",
  "label with a comment": "timeline\n    2002#note : A\n",
  "bare title continues": "timeline\n    title\n    2002 : A\n",
  "section with a colon": "timeline\n    section S : T\n    2002 : A\n",
  "event without a period": "timeline\n    : B\n    2002 : A\n",
  "comment line": "timeline\n    # note\n    2002 : A\n",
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
  test(`timeline round trip renders identically: ${name}`, async () => {
    const { doc, text: ours } = stable(text);
    // a line kept verbatim would pass this comparison without proving
    // anything about the model: the corpus must be fully structured
    const raw = doc.model.items.filter((i) => i.kind === "raw").length;
    assert.equal(raw, 0, `${name}: statements the engine did not structure`);
    const a = await renderNormalized(`ta-${slug(name)}`, text);
    const a2 = await renderNormalized(`ta2-${slug(name)}`, text);
    const b = await renderNormalized(`tb-${slug(name)}`, ours);
    const verdict = compare(a.svg, a2.svg, b.svg);
    assert.equal(verdict, "identical", `${name}: the engine's text renders differently - ${verdict}`);
    assert.deepEqual(b.warnings, a.warnings, `${name}: warning set changed`);
  });
}

test("a timeline mermaid rejects is kept verbatim, in place, and round-trips stably", () => {
  for (const [name, text] of Object.entries(REJECTED)) {
    const p1 = parseDiagram(text);
    assert.equal(p1.ok, true, `${name} parses`);
    const t1 = serializeDiagram(p1.doc);
    const p2 = parseDiagram(t1);
    assert.equal(p2.ok, true, `${name} re-parses`);
    assert.equal(serializeDiagram(p2.doc), t1, `${name}: stable`);
    assert.equal(p1.doc.degraded, true, `${name}: counts as verbatim text`);
    assert.ok(t1.includes(text.split("\n")[1].trim()), `${name}: the line is kept as written`);
  }
  // a bare title is read by mermaid as a title continuing on the next line:
  // both lines stay as written
  const bare = parseDiagram("timeline\n    title\n    2002 : A\n").doc;
  assert.equal(bare.model.title, null);
  assert.deepEqual(bare.model.items.map((i) => i.kind), ["raw", "period"]);
});

test("the keys mirror mermaid's own ids, and the order is the drawing", () => {
  const doc = stable("timeline\n    title T\n    section One\n        2002 : A\n                 : B\n        2004 : C\n    section Two\n        2005 : D\n    2006 : E\n").doc;
  const m = doc.model;
  assert.equal(m.title, "T");
  assert.deepEqual(
    m.items.map((i) => (i.kind === "section" ? `s:${i.key} ${i.name}` : `p:${i.key} ${i.period}`)),
    ["s:s1 One", "s:s2 Two"],
    "sections in document order - and everything after a section header belongs to it",
  );
  assert.deepEqual(m.items[0].periods.map((p) => [p.key, p.period, p.events.map((e) => e.key)]), [
    ["p1", "2002", ["e1.1", "e1.2"]],
    ["p2", "2004", ["e2.1"]],
  ], "periods keep their global numbering, events their own (per:N, ev:N.M)");
  assert.deepEqual(m.items[1].periods.map((p) => [p.key, p.period]), [["p3", "2005"], ["p4", "2006"]]);
});

test("timeline ops: add, rename and delete", () => {
  // a period before any section stays outside one; everything after a
  // `section` header is in it
  const base = "timeline\n    title T\n    2000 : Start\n    section One\n        2002 : A\n";
  const after = (...ops) => {
    let doc = parseDiagram(base).doc;
    for (const op of ops) doc = applyOp(doc, op);
    const text = serializeDiagram(doc);
    assert.equal(serializeDiagram(parseDiagram(text).doc), text, "stable");
    return { text, doc };
  };
  // a new period joins the section it would read back into
  let r = after({ op: "addPeriod", label: "2004", event: "C" });
  assert.ok(r.text.endsWith("        2004 : C"), r.text);
  assert.equal(serializeDiagram(parseDiagram(r.text).doc), r.text, "reads back inside the section");
  r = after({ op: "addPeriod", label: "2004", event: "C", into: "s1" });
  assert.ok(r.text.endsWith("        2004 : C"), r.text);
  r = after({ op: "addSection", name: "Two" }, { op: "addPeriod", label: "2005", event: "D" });
  assert.ok(r.text.endsWith("    section Two\n        2005 : D"), r.text);
  r = after({ op: "addEvent", period: "p2", text: "Also" });
  assert.ok(r.text.includes("2002 : A : Also"), r.text);
  // renames: a period label or section name never holds a colon, an event
  // text never ` : `, and none of them is empty
  assert.ok(after({ op: "rename", key: "p1", label: "2001" }).text.includes("2001 : Start"), "period renamed");
  assert.ok(after({ op: "rename", key: "e2.1", label: "First" }).text.includes("2002 : First"), "event renamed");
  assert.ok(after({ op: "rename", key: "s1", label: "Phase" }).text.includes("section Phase"), "section renamed");
  assert.ok(after({ op: "rename", key: "title", label: "New" }).text.includes("    title New"), "title renamed");
  assert.equal(after({ op: "rename", key: "e2.1", label: "a : b" }).text.includes("2002 : A"), true, "an unrepresentable event text is refused");
  assert.equal(after({ op: "rename", key: "p1", label: "a:b" }).text.includes("2000 : Start"), true, "a period label with a colon is refused");
  assert.equal(after({ op: "rename", key: "s1", label: "   " }).text.includes("section One"), true, "an emptied name is refused");
  // deletes: an event goes alone, a period and a section with their contents
  r = after({ op: "delete", key: "e2.1" });
  assert.ok(r.text.endsWith("        2002"), r.text);
  r = after({ op: "delete", key: "p2" });
  assert.ok(!r.text.includes("2002") && r.text.includes("section One"), r.text);
  r = after({ op: "delete", key: "s1" });
  assert.ok(!r.text.includes("section One") && !r.text.includes("2002") && r.text.includes("2000 : Start"), r.text);
  r = after({ op: "delete", key: "title" });
  assert.ok(!r.text.includes("title"), r.text);
  assert.equal(after({ op: "delete", key: "nope" }).text, serializeDiagram(parseDiagram(base).doc), "an unknown key changes nothing");
});

test("an edited timeline draws like the document it became (through mermaid)", async () => {
  let doc = parseDiagram("timeline\n    2002 : A\n    2003 : B\n").doc;
  doc = applyOp(doc, { op: "addEvent", period: "p1", text: "Also" });
  doc = applyOp(doc, { op: "rename", key: "e2.1", label: "Later" });
  doc = applyOp(doc, { op: "addSection", name: "Phase two" });
  doc = applyOp(doc, { op: "addPeriod", label: "2004", event: "C" });
  const text = serializeDiagram(doc);
  const handWritten = "timeline\n    2002 : A : Also\n    2003 : Later\n    section Phase two\n        2004 : C";
  assert.equal(text, handWritten);
  const a = await renderNormalized("tl-edit-a", handWritten);
  const b = await renderNormalized("tl-edit-b", text);
  assert.equal(compare(a.svg, a.svg, b.svg), "identical");
});
