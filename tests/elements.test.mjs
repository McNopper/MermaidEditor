// Element coverage: every diagram type mermaid 13 ships is exercised by a
// fixture, and for every editable (visual-tier) family the "elements-*"
// fixtures use EACH element the editor offers - every shape, arrow, line,
// cardinality, frame, note form and styling statement - so nothing the
// palette or the properties panel can produce is untested.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseDiagram,
  detectType,
  DIAGRAM_TYPES,
  BLOCK_SHAPES,
  blockStatements,
  FC_SHAPE_INFO,
  NAMED_SHAPES,
  allItems,
  SEQ_ARROWS,
  gTaskTagId,
  quadLabelText,
} from "../.gate/engine.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dir = join(root, "testdata", "diagrams");
const files = readdirSync(dir).filter((f) => f.endsWith(".mmd")).sort();
const load = (name) => parseDiagram(readFileSync(join(dir, name), "utf8").replace(/\r\n?/g, "\n"));
const model = (name) => {
  const p = load(name);
  assert.equal(p.ok, true, `${name} parses`);
  return p.doc;
};

test("every mermaid 13 diagram type the editor knows is used in a fixture", () => {
  const covered = new Set(files.map((f) => detectType(readFileSync(join(dir, f), "utf8"))));
  const missing = DIAGRAM_TYPES.map((d) => d.type).filter((t) => t !== "generic" && !covered.has(t));
  assert.deepEqual(missing, [], `diagram types without a fixture: ${missing.join(", ")}`);
  assert.ok(files.length >= 45, `fixture corpus size ${files.length}`);
});

test("flowchart fixture uses every shape, link style, arrowhead and styling element", () => {
  const m = model("elements-flowchart.mmd").model;
  const shapes = new Set(m.nodes.map((n) => n.shape));
  for (const s of FC_SHAPE_INFO) assert.ok(shapes.has(s.shape), `classic shape used: ${s.name}`);
  for (const n of NAMED_SHAPES) assert.ok(shapes.has(`named:${n.short}`), `named shape used: ${n.name}`);
  const combos = new Set(m.edges.map((e) => `${e.head}/${e.line}/${e.headStart ? e.headStartSym ?? "arrow" : "-"}`));
  for (const want of [
    "arrow/solid/-", "open/solid/-", "circle/solid/-", "cross/solid/-",
    "arrow/dotted/-", "open/dotted/-", "arrow/thick/-", "open/thick/-",
    "circle/solid/o", "cross/solid/x", "arrow/solid/arrow", "circle/solid/x",
  ]) {
    assert.ok(combos.has(want), `link style/arrowhead used: ${want}`);
  }
  // every head on every line the panel offers (a dotted link has no circle
  // or cross end in mermaid 13), and a start head on each line style
  const headLines = new Set(m.edges.map((e) => `${e.head}/${e.line}`));
  for (const want of [
    "arrow/solid", "open/solid", "circle/solid", "cross/solid",
    "arrow/dotted", "open/dotted", "arrow/thick", "open/thick", "circle/thick", "cross/thick",
  ]) {
    assert.ok(headLines.has(want), `arrowhead on a line style used: ${want}`);
  }
  for (const want of ["arrow/dotted/o", "arrow/thick/arrow", "open/solid/x"]) {
    assert.ok(combos.has(want), `start head on a line style used: ${want}`);
  }
  assert.ok(m.edges.some((e) => (e.minLen ?? 1) === 3), "link of length 3 used");
  assert.ok(m.edges.some((e) => e.head === "open" && e.label === "labelled"), "a labelled open link used");
  assert.deepEqual(
    m.edges.filter((e) => e.from === "circlehead" || e.from === "crosshead").map((e) => `${e.from}>${e.to}`),
    ["circlehead>bothsrc", "crosshead>bothsrc"],
    "combined ids on the source side",
  );
  assert.ok(m.edges.some((e) => e.invisible), "invisible link used");
  assert.ok(m.edges.some((e) => (e.minLen ?? 1) > 1), "minimum-length link used");
  assert.ok(m.edges.some((e) => e.label), "edge labels used");
  assert.ok(m.groups.length >= 1 && m.groups.some((g) => g.direction), "subgraph with direction used");
  assert.ok(m.classDefs.length >= 1, "classDef used");
  assert.ok(m.nodes.some((n) => n.styleText), "style statement used");
  // A class written on a link end (`id:::class`) is attached to its node -
  // checked on the node of that line, not merely on "some node has a class"
  // (which `class X name` statements satisfy too).
  for (const id of ["rect", "classed"]) {
    const node = m.nodes.find((n) => n.id === id);
    assert.ok(node?.classes.includes("emphasized"), `\`${id}:::emphasized\` attached the class to ${id}`);
  }
  assert.ok(
    m.edges.some((e) => e.from === "rect" && e.to === "openlink" && e.head === "open" && !e.invisible),
    "the open link on the `:::` line is modelled",
  );
  assert.ok(m.extras.some((l) => l.trim().startsWith("linkStyle")) === false, "no linkStyle line is left verbatim");
  // `linkStyle` is structured: the fixture's `linkStyle 0 ...` is the first
  // edge's own style (its number counts mermaid's links = the edge order)
  assert.equal(m.edges[0]?.styleText, "stroke:#f66,stroke-width:2px", "linkStyle structured on its edge");
  assert.equal(m.edges.filter((e) => e.styleText).length, 1, "exactly the styled edge carries a style");
  assert.ok(m.groups.some((g) => m.edges.some((e) => e.from === g.id || e.to === g.id)), "edge to a subgraph used");
  assert.equal(m.nodes.some((n) => m.groups.some((g) => g.id === n.id)), false, "a subgraph id never becomes a node");
});

test("sequence fixture uses every message arrow, participant kind, frame and note form", () => {
  const m = model("elements-sequence.mmd").model;
  assert.equal(m.autonumber, true, "autonumber used");
  assert.ok(m.participants.some((p) => p.actor), "actor used");
  assert.ok(m.participants.some((p) => !p.actor && p.label !== p.id), "participant with alias used");
  assert.ok(m.participants.some((p) => p.box), "box grouping used");
  // frames are structured: every item inside them counts too
  const all = allItems(m.items);
  const msgs = all.filter((i) => "arrow" in i);
  const arrows = new Set(msgs.map((i) => i.arrow));
  // every arrow mermaid 13 accepts is used (the engine's verified table)
  for (const [kind] of SEQ_ARROWS) {
    assert.ok(arrows.has(kind), `message arrow used: ${kind}`);
  }
  assert.equal(arrows.size, 18, "exactly the verified arrow kinds appear");
  assert.ok(msgs.some((i) => i.act === "+") && msgs.some((i) => i.act === "-"), "activation shortcuts used");
  assert.ok(msgs.some((i) => i.centralFrom) && msgs.some((i) => i.centralTo), "central connections used");
  const anchors = new Set(all.filter((i) => "anchor" in i).map((i) => i.anchor));
  for (const a of ["left", "right", "over"]) assert.ok(anchors.has(a), `note anchor used: ${a}`);
  // every frame kind the palette offers is used, each holding a message
  const frames = all.filter((i) => "kind" in i);
  for (const k of ["alt", "loop", "par", "opt", "break", "critical", "rect"]) {
    const f = frames.find((x) => x.kind === k);
    assert.ok(f, `frame used: ${k}`);
    assert.ok(
      f.branches.every((b) => b.items.some((i) => "arrow" in i)),
      `frame ${k} holds a message in every branch`,
    );
  }
  // the branching frames carry their keyword branch as a real second branch
  assert.deepEqual(
    frames.filter((f) => ["alt", "par", "critical"].includes(f.kind)).map((f) => [f.kind, f.branches.length, f.branches[1].label]),
    [
      ["alt", 2, "Otherwise"],
      ["par", 2, "Second"],
      ["critical", 2, "Fallback"],
    ],
  );
  assert.ok(frames.filter((f) => ["loop", "opt", "break"].includes(f.kind)).every((f) => f.branches.length === 1), "single-branch frames");
  const raw = all.filter((i) => "line" in i).map((i) => i.line.trim()).join("\n");
  for (const kw of ["activate ", "deactivate ", "link "]) {
    assert.ok(raw.includes(kw), `sequence element used: ${kw.trim()}`);
  }
});

test("class fixture uses every relation kind, cardinalities, members, notes and styling", () => {
  const m = model("elements-class.mmd").model;
  const kinds = new Set(m.rels.map((r) => r.kind));
  for (const k of ["extends", "realizes", "composition", "aggregation", "association", "dependency", "link"]) {
    assert.ok(kinds.has(k), `relation kind used: ${k}`);
  }
  assert.ok(m.rels.some((r) => r.cardFrom && r.cardTo), "cardinalities used");
  assert.ok(m.rels.some((r) => r.label), "relation labels used");
  assert.ok(m.entities.some((e) => e.generic), "generic class used");
  assert.ok(m.entities.some((e) => e.namespace), "namespace used");
  const members = m.entities.flatMap((e) => e.members).join("\n");
  for (const vis of ["+", "-", "#", "~"]) assert.ok(members.includes(`\n${vis}`) || members.startsWith(vis), `visibility used: ${vis}`);
  assert.ok(members.includes("<<interface>>"), "annotation used");
  const extras = m.extras.join("\n");
  assert.ok(extras.includes("note "), "notes kept");
  // styling is structured: `classDef`, the `class Name:::cls` attachment
  // (the only form this family has - `class A,B cls` declares a junk class
  // named "A B cls" in mermaid) and the entity's own `style`
  assert.equal(m.classDefs.length, 1, "classDef structured");
  assert.equal(m.classDefs[0].name, "highlighted");
  assert.equal(m.entities.find((e) => e.id === "Dog")?.classes.join(","), "highlighted", "a class attached after a members block");
  assert.equal(m.entities.find((e) => e.id === "Cat")?.classes.join(","), "highlighted,highlighted", "every application is kept - mermaid counts them");
  assert.equal(m.entities.find((e) => e.id === "Food")?.styleText, "fill:#bbf", "an entity's own style");
  assert.equal(m.extras.some((l) => l.includes("classDef") || l.includes(":::")), false, "no styling line left verbatim");
});

test("state fixture uses start/end, described, composite, fork, join, choice, note and styling", () => {
  const m = model("elements-state.mmd").model;
  assert.ok(m.rels.some((r) => r.from === "[*]") && m.rels.some((r) => r.to === "[*]"), "start and end used");
  assert.ok(m.entities.some((e) => e.label && e.label !== e.id), "described state used");
  assert.ok(m.entities.some((e) => e.composite && e.inner.length > 0), "composite state used");
  const stereotypes = new Set(m.entities.map((e) => e.stereotype).filter(Boolean));
  for (const s of ["fork", "join", "choice"]) assert.ok(stereotypes.has(s), `stereotype used: ${s}`);
  assert.ok(m.rels.some((r) => r.label), "transition labels used");
  assert.ok(m.rels.some((r) => r.from === r.to), "self transition used");
  assert.ok(m.extras.some((l) => l.text.startsWith("note ")), "note kept, in place (it counts as a statement to mermaid)");
  assert.deepEqual(
    m.extras.map((l) => l.text.trim()),
    ["direction LR", "note right of Running : A note"],
    "the unstructured lines are kept verbatim",
  );
  // styling is structured, in both forms mermaid has: `class A,B name` and
  // `:::name` on a transition's end - and every application is kept (mermaid
  // counts them in the class attribute)
  assert.equal(m.classDefs.length, 2, "classDefs structured");
  assert.equal(m.classDefs[0].name, "hot");
  assert.equal(m.entities.find((e) => e.id === "Idle")?.classes.join(","), "hot", "`class Idle,Running hot` attached");
  assert.equal(m.entities.find((e) => e.id === "Running")?.classes.join(","), "hot,hot", "a second application is kept");
  assert.equal(m.entities.find((e) => e.id === "choice_state")?.classes.join(","), "hot", "`:::hot` on a transition end attached");
  assert.equal(m.entities.find((e) => e.id === "C")?.classes.join(","), "warm,hot", "a statement before a marker keeps its order");
  assert.equal(m.rels.find((r) => r.from === "C" && r.to === "join_state")?.fromClass, "hot", "the marker rides with its transition");
  assert.equal(m.entities.find((e) => e.id === "fork_state")?.styleText, "fill:#bbf", "a state's own style");
  assert.equal(m.extras.some((l) => l.text.includes("classDef") || l.text.includes(":::") || l.text.startsWith("class ")), false, "no styling line left verbatim");
});

test("ER fixture uses every cardinality on both sides, both line kinds, keys and comments", () => {
  const m = model("elements-er.mmd").model;
  const cards = ["zeroOrOne", "exactlyOne", "zeroOrMore", "oneOrMore"];
  for (const c of cards) {
    assert.ok(m.rels.some((r) => r.left === c), `left cardinality used: ${c}`);
    assert.ok(m.rels.some((r) => r.right === c), `right cardinality used: ${c}`);
  }
  assert.ok(m.rels.some((r) => r.identifying) && m.rels.some((r) => !r.identifying), "identifying and non-identifying lines used");
  assert.ok(m.rels.some((r) => r.label), "relationship labels used");
  const attrs = m.entities.flatMap((e) => e.attrs);
  for (const key of ["PK", "FK", "UK"]) assert.ok(attrs.some((a) => a.keys.includes(key)), `attribute key used: ${key}`);
  assert.ok(attrs.some((a) => a.comment), "attribute comment used");
  assert.ok(attrs.some((a) => a.type), "attribute type used");
});

test("timeline fixture uses every element: title, sections, periods and their events", () => {
  const m = model("elements-timeline.mmd").model;
  assert.ok(m.title !== null && m.accTitle !== null && m.accDescr !== null, "title and accessibility text used");
  assert.equal(m.items.some((i) => i.kind === "period"), true, "a period outside every section used");
  const sections = m.items.filter((i) => i.kind === "section");
  assert.deepEqual(sections.map((s) => s.name), ["Early", "Growth"], "sections used");
  const periods = sections.flatMap((s) => s.periods);
  assert.equal(periods.some((p) => p.events.length === 3), true, "a period with several events used (the ` : ` split)");
  assert.equal(periods.some((p) => p.events.length === 0), true, "a period without events used");
  assert.equal(periods.some((p) => p.events.some((e) => e.text.includes(":"))), true, "an event with a colon used");
  assert.equal(periods.some((p) => p.period === "v1.2"), true, "a period label as written used");
  assert.equal(m.items.some((i) => i.kind === "raw"), false, "every statement is structured");
});

test("gantt fixture uses every element: title, the settings, sections and every task-data form", () => {
  const m = model("elements-gantt.mmd").model;
  const kinds = new Set(m.statements.map((s) => s.kind));
  assert.ok(kinds.has("title") && kinds.has("setting") && kinds.has("section") && kinds.has("task"), "every statement used");
  const settings = m.statements.filter((s) => s.kind === "setting").map((s) => s.text.split(/\s+/)[0]);
  for (const kw of ["dateFormat", "axisFormat", "excludes", "todayMarker", "tickInterval"]) {
    assert.ok(settings.includes(kw), `setting used: ${kw}`);
  }
  const tasks = m.statements.filter((s) => s.kind === "task");
  const firstSection = m.statements.findIndex((s) => s.kind === "section");
  assert.equal(
    m.statements.some((s, i) => s.kind === "task" && i < firstSection),
    true,
    "a task outside every section used",
  );
  assert.ok(tasks.some((t) => gTaskTagId(t) !== null), "a task with its own id used");
  assert.ok(tasks.some((t) => t.tags.startsWith("after ")), "a start after another task used");
  assert.ok(tasks.some((t) => /^\d+[dwmy]$/i.test(t.tags)), "a length-only task used");
  assert.ok(tasks.some((t) => t.tags.includes("until ")), "an end date used");
  assert.ok(tasks.some((t) => t.tags.startsWith("milestone")), "a milestone used");
  for (const status of ["done", "crit", "active"]) {
    assert.ok(tasks.some((t) => t.tags.startsWith(`${status},`)), `status used: ${status}`);
  }
  assert.ok(tasks.some((t) => t.label === '"Quoted task"'), "a quoted label used");
  assert.ok(tasks.some((t) => t.label === "Build v1.2 (x)"), "a label as written used");
  assert.equal(m.statements.some((s) => s.kind === "raw"), false, "every statement is structured");
});

test("block fixture uses every shape wrapper, link token, grid and styling element", () => {
  const m = model("elements-block.mmd").model;
  const wrappers = new Set();
  const links = [];
  const raws = [];
  const walk = (items) => {
    for (const s of items) {
      if (s.kind === "raw") raws.push(s.text);
      if (s.kind === "composite") walk(s.items);
      if (s.kind !== "chain") continue;
      for (const n of [s.first, ...s.links.map((l) => l.node)]) {
        if (n.wrapOpen) wrappers.add(`${n.wrapOpen}${n.wrapClose}${n.dirs !== null ? "(dirs)" : ""}`);
      }
      links.push(...s.links);
    }
  };
  walk(m.items);
  for (const shape of BLOCK_SHAPES) {
    const want = `${shape.open}${shape.close}${shape.dirs ? "(dirs)" : ""}`;
    assert.ok(wrappers.has(want), `shape wrapper used: ${shape.name}`);
  }
  for (const want of ["-->", "---", "-.-", "==>", "--o", "--x", "<-->"]) {
    assert.ok(links.some((l) => l.link === want), `link token used: ${want}`);
  }
  assert.ok(links.some((l) => l.label !== null), "a quoted edge label used");
  // the grid: columns, a span on a block, both space forms
  assert.ok(m.items.some((s) => s.kind === "columns"), "columns used");
  const mentioned = blockStatements(m.items).flatMap((s) =>
    s.kind === "chain" ? [s.first, ...s.links.map((l) => l.node)] : [],
  );
  assert.ok(mentioned.some((n) => n.span !== null), "a column span used");
  const spaces = blockStatements(m.items).filter((s) => s.kind === "space");
  assert.ok(spaces.some((s) => s.span === null) && spaces.some((s) => s.span !== null), "both space forms used");
  // composites: named with a label and a span, and a nested anonymous one
  const composites = blockStatements(m.items).filter((s) => s.kind === "composite");
  assert.ok(
    composites.some((s) => s.named && s.label !== null && s.span !== null),
    "a named composite with a label and a span used",
  );
  assert.ok(composites.some((s) => !s.named), "an anonymous composite used");
  assert.ok(composites.some((s) => s.items.some((i) => i.kind === "composite")), "a nested composite used");
  // the styling statements
  const kinds = new Set(blockStatements(m.items).map((s) => s.kind));
  for (const want of ["classDef", "class", "style"]) {
    assert.ok(kinds.has(want), `styling statement used: ${want}`);
  }
  assert.deepEqual(raws, [], "every statement is structured");
});

test("mindmap fixture uses every mermaid v13 shape; pie fixture uses every pie element", () => {
  const mm = model("elements-mindmap.mmd").model;
  const wraps = new Set();
  const walk = (n) => {
    wraps.add(n.wrapOpen);
    for (const c of n.children) walk(c);
  };
  walk(mm.root);
  for (const w of ["", "[", "(", "((", ")", "))", "{{"]) assert.ok(wraps.has(w), `mindmap shape used: ${JSON.stringify(w)}`);
  assert.ok(mm.root.children.some((c) => c.children.length > 0), "nested branch used");

  const pie = model("elements-pie.mmd").model;
  assert.ok(pie.title, "pie title used");
  assert.equal(pie.showData, true, "pie showData used");
  assert.ok(pie.slices.length >= 3, "pie slices used");
});

test("quadrant fixture uses every statement: title, accessibility text, both axes, four quadrants, styled and classed points", () => {
  const m = model("elements-quadrant.mmd").model;
  const kinds = new Set(m.statements.map((s) => s.kind));
  for (const k of ["title", "accTitle", "accDescr", "axis", "quadrant", "point", "classDef"]) {
    assert.ok(kinds.has(k), `quadrant statement used: ${k}`);
  }
  assert.equal(m.statements.some((s) => s.kind === "raw"), false, "every statement is structured");
  assert.ok(m.statements.some((s) => s.kind === "accDescr" && s.text.includes("\n")), "a multi-line description used");
  const axes = m.statements.filter((s) => s.kind === "axis");
  assert.ok(axes.some((a) => a.axis === "x" && a.end), "x-axis with an end label used");
  assert.ok(axes.some((a) => a.axis === "y" && !a.end && !a.arrow), "y-axis with a start label only used");
  assert.ok(axes.some((a) => a.arrow), "an axis arrow without an end label used");
  assert.deepEqual(
    m.statements.filter((s) => s.kind === "quadrant").map((q) => q.n).sort(),
    [1, 2, 3, 4],
    "all four quadrant labels used",
  );
  const points = m.statements.filter((s) => s.kind === "point");
  assert.ok(
    points.some((p) => !p.label.md && p.className === null && Object.values(p.styles).every((v) => v === null)),
    "a plain point used",
  );
  assert.ok(points.some((p) => !p.label.md && quadLabelText(p.label).startsWith('"')), "a quoted label used");
  assert.ok(points.some((p) => p.label.md), "a markdown label used");
  assert.ok(points.some((p) => p.className), "a classed point (`:::`) used");
  const styled = points.find((p) => p.styles.radius !== null);
  assert.ok(styled && styled.styles.color !== null && styled.styles.strokeColor !== null && styled.styles.strokeWidth !== null, "every point style used: radius, color, stroke-color, stroke-width");
  assert.ok(m.statements.some((s) => s.kind === "classDef" && s.styles.radius !== null), "classDef used");
});
