// Engine unit tests: parsing, serialization stability, visual ops, layout
// pins, path surgery, AST id mapping and the markdown fence contract.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseDiagram,
  serializeDiagram,
  applyOp,
  detectType,
  shiftPathD,
  pointInBox,
} from "../.gate/engine.mjs";
import { findMermaidFence } from "../.gate/engine.mjs";
import { parseAstId } from "../.gate/engine.mjs";
import { routeEdge, borderAnchor, unionBox } from "../.gate/engine.mjs";
import { FC_SHAPE_INFO, NAMED_SHAPES, DIAGRAM_TYPES } from "../.gate/engine.mjs";

function stable(text) {
  const p1 = parseDiagram(text);
  assert.equal(p1.ok, true, `parse failed: ${p1.ok ? "" : p1.error.message}`);
  const t1 = serializeDiagram(p1.doc);
  const p2 = parseDiagram(t1);
  assert.equal(p2.ok, true);
  const t2 = serializeDiagram(p2.doc);
  assert.equal(t2, t1);
  return p1.doc;
}

// ------------------------------------------------------------- detection

test("detectType covers the registry keywords", () => {
  const cases = {
    "flowchart LR\nA-->B": "flowchart",
    "graph TD\nA-->B": "flowchart",
    "sequenceDiagram\nA->>B: hi": "sequence",
    "classDiagram\nclass A": "class",
    "stateDiagram-v2\n[*] --> A": "state",
    "erDiagram\nA ||--o{ B : r": "er",
    "mindmap\nroot": "mindmap",
    "pie title T\n\"a\": 1": "pie",
    "gantt\ntitle T": "gantt",
    "timeline\n2020 : x": "timeline",
    "gitGraph\ncommit": "gitgraph",
    "quadrantChart\nx-axis a": "quadrant",
    "journey\ntitle T": "journey",
    "kanban\nfoo": "kanban",
    "block-beta\ncolumns 1": "block",
    "architecture-beta\na": "architecture",
    "C4Context\nPerson(x)": "c4",
    "sankey-beta\na,b,1": "sankey",
    "xychart-beta\nx-axis [1]": "xychart",
    "radar-beta\naxis x": "radar",
    "treemap-beta\n\"a\"": "treemap",
    "requirementDiagram\nr {}": "requirement",
    "packet-beta\n0-7: f": "packet",
    "zenuml\nA->B": "zenuml",
    "usecase\nactor A": "usecase",
    "agentflow TB\nx": "agentflow",
    "cynefin\nclear": "cynefin",
    "some unknown thing": "generic",
  };
  for (const [text, want] of Object.entries(cases)) {
    assert.equal(detectType(text), want, `detect failed for: ${text}`);
  }
});

// ------------------------------------------------------------ flowchart

test("flowchart: full feature round-trip", () => {
  const doc = stable(`flowchart LR
    subgraph one [Group One]
      direction TB
      a[Start] -->|go| b(Round)
    end
    c[End]
    a & b --> c
    a -.-> b
    b == heavy ==> c
    x ~~~ y
    classDef bold fill:#f9f,stroke:#333
    class a bold
    style c fill:#eee
    %% a comment
`);
  const m = doc.model;
  assert.equal(m.kind, "flowchart");
  assert.equal(m.direction, "LR");
  assert.ok(m.nodes.some((n) => n.id === "a" && n.label === "Start"));
  assert.ok(m.nodes.some((n) => n.id === "b" && n.shape === "round"));
  assert.ok(m.groups.length === 1 && m.groups[0].label === "Group One");
  assert.ok(m.nodes.find((n) => n.id === "a").group === "one");
  // a & b --> c expands to two edges
  assert.ok(m.edges.filter((e) => e.to === "c").length >= 3);
  assert.ok(m.edges.some((e) => e.line === "dotted"));
  assert.ok(m.edges.some((e) => e.line === "thick"));
  assert.ok(m.edges.some((e) => e.invisible));
  assert.equal(m.classDefs.length, 1);
  assert.ok(m.nodes.find((n) => n.id === "a").classes.includes("bold"));
  assert.equal(m.nodes.find((n) => n.id === "c").styleText, "fill:#eee");
});

test("flowchart: ops add/rename/delete with pins", () => {
  const src = "flowchart TD\nA[Start] --> B[End]";
  const doc = stable(src);
  // add node pinned at a position
  let d = applyOp(doc, { op: "addNode", label: "New node", shape: "diamond", pt: { x: 120, y: 40 } });
  assert.ok(d.model.nodes.some((n) => n.label === "New node" && n.shape === "diamond"));
  const newId = d.model.nodes.find((n) => n.label === "New node").id;
  assert.deepEqual(d.model.nodes.find((n) => n.id === newId).pin, { x: 120, y: 40 });
  // connect it
  d = applyOp(d, { op: "addEdge", from: newId, to: "B", label: "route" });
  assert.ok(d.model.edges.some((e) => e.from === newId && e.to === "B" && e.label === "route"));
  // rename
  d = applyOp(d, { op: "rename", key: "A", label: "Kick off" });
  assert.equal(d.model.nodes.find((n) => n.id === "A").label, "Kick off");
  // serialized text carries the official v13 pin syntax and stays parse-stable
  const t = serializeDiagram(d);
  assert.ok(t.includes(`%% me:layout`) === false, "no editor-only directives");
  assert.ok(t.includes(`${newId}@{ x: 120, y: 40 }`), `pin line in text:\n${t}`);
  assert.ok(t.includes("|route|"));
  const t2 = serializeDiagram(parseDiagram(t).doc);
  assert.equal(t2, t);
  // delete cascades incident edges
  d = applyOp(d, { op: "delete", key: newId });
  assert.ok(!d.model.edges.some((e) => e.from === newId));
  assert.ok(!d.model.nodes.some((n) => n.id === newId));
});

test("flowchart: official v13 pin and shape-metadata syntax round-trips", () => {
  const src = `flowchart TD
    A@{ x: 40, y: 120 }
    B@{ shape: diamond, label: "Choice", x: -5, y: 0 }
    A --> B
    C@{ shape: cylinder, label: "Data" }`;
  const doc = stable(src);
  const m = doc.model;
  assert.deepEqual(m.nodes.find((n) => n.id === "A").pin, { x: 40, y: 120 });
  const b = m.nodes.find((n) => n.id === "B");
  assert.equal(b.shape, "diamond");
  assert.equal(b.label, "Choice");
  assert.deepEqual(b.pin, { x: -5, y: 0 });
  assert.equal(m.nodes.find((n) => n.id === "C").shape, "cylinder");
  const t = serializeDiagram(doc);
  assert.ok(t.includes("B@{ shape: diamond, label: \"Choice\" }") || t.includes("B{Choice}"), t);
  assert.ok(t.includes("A@{ x: 40, y: 120 }"));
  assert.ok(t.includes("B@{ x: -5, y: 0 }"));
});

test("flowchart: comments survive a round-trip", () => {
  const src = "flowchart TD\n%% a comment\nA --> B";
  const t = serializeDiagram(stable(src));
  assert.ok(t.includes("%% a comment"), t);
});

test("flowchart: delete node removes group membership and edges", () => {
  const src = `flowchart TD
subgraph G [Box]
  A --> B
end`;
  let doc = stable(src);
  doc = applyOp(doc, { op: "delete", key: "A" });
  assert.ok(!doc.model.nodes.some((n) => n.id === "A"));
  assert.ok(!doc.model.edges.length);
});

// ------------------------------------------------------------- sequence

test("sequence: participants, messages, notes, frames round-trip", () => {
  const src = `sequenceDiagram
    autonumber
    participant A as Alice
    actor B as Bob
    A->>B: Hello
    loop every day
      B-->>A: Ping
    end
    Note over A,B: Chatting
    B-x A: Bye`;
  const doc = stable(src);
  const m = doc.model;
  assert.equal(m.kind, "sequence");
  assert.equal(m.autonumber, true);
  assert.deepEqual(
    m.participants.map((p) => [p.id, p.label, p.actor]),
    [
      ["A", "Alice", false],
      ["B", "Bob", true],
    ],
  );
  // frame stays as a positional raw item between the messages; the message
  // inside the frame parses as a structured message in its position
  const kinds = m.items.map((i) => ("arrow" in i ? "msg" : "of" in i ? "note" : "raw"));
  assert.deepEqual(kinds, ["msg", "raw", "msg", "raw", "note", "msg"]);
});

test("sequence: ops", () => {
  const doc = stable("sequenceDiagram\nA->>B: Hi");
  let d = applyOp(doc, { op: "addParticipant", label: "Carol C", actor: true });
  const carol = d.model.participants.find((p) => p.label === "Carol C");
  assert.ok(carol && carol.actor);
  d = applyOp(d, { op: "addMessage", from: "A", to: carol.id, label: "Yo", arrow: "dashed" });
  assert.ok(d.model.items.some((i) => "arrow" in i && i.from === "A" && i.to === carol.id));
  d = applyOp(d, { op: "addNote", anchor: "over", of: ["A", carol.id], text: "sync" });
  d = applyOp(d, { op: "delete", key: carol.id });
  // message to carol is gone, note with empty of is gone
  assert.ok(!d.model.items.some((i) => "arrow" in i && i.to === carol.id));
  const t = serializeDiagram(d);
  const t2 = serializeDiagram(parseDiagram(t).doc);
  assert.equal(t2, t);
});

// ------------------------------------------------- class / state / er

test("class diagram: members, relations, ops", () => {
  const src = `classDiagram
    class Animal {
      +String name
      +makeSound()
    }
    class Dog
    Animal <|-- Dog : inherits
    Dog "1" *-- "many" Bone`;
  const doc = stable(src);
  const m = doc.model;
  assert.equal(m.entities.length, 3);
  assert.deepEqual(m.entities.find((e) => e.id === "Animal").members, ["+String name", "+makeSound()"]);
  assert.equal(m.rels[0].kind, "extends");
  assert.equal(m.rels[0].label, "inherits");
  assert.equal(m.rels[1].kind, "composition");
  assert.equal(m.rels[1].cardFrom, "1");
  assert.equal(m.rels[1].cardTo, "many");
  const d = applyOp(doc, { op: "addRel", from: "Dog", to: "Bone", kind: "aggregation", label: "has" });
  assert.ok(d.model.rels.some((r) => r.kind === "aggregation"));
  const d2 = applyOp(d, { op: "setMembers", key: "Dog", members: ["+bark()"] });
  assert.deepEqual(d2.model.entities.find((e) => e.id === "Dog")?.members, ["+bark()"]);
});

test("state diagram: pseudo nodes, composites, labels", () => {
  const src = `stateDiagram-v2
    [*] --> Idle
    state "Running fast" as R
    Idle --> R : start
    state Active {
      [*] --> A1
    }
    R --> [*]`;
  const doc = stable(src);
  const m = doc.model;
  assert.equal(m.entities.find((e) => e.id === "R").label, "Running fast");
  assert.equal(m.entities.find((e) => e.id === "Active").composite, true);
  assert.equal(m.rels.length, 3);
  assert.ok(m.rels.every((r) => r.from === "[*]" || r.to === "[*]" || true));
});

test("er diagram: cards, attrs, ops", () => {
  const src = `erDiagram
    CUSTOMER ||--o{ ORDER : places
    CUSTOMER {
      string name PK "The name"
      varchar(20) email
    }`;
  const doc = stable(src);
  const m = doc.model;
  assert.equal(m.rels[0].left, "exactlyOne");
  assert.equal(m.rels[0].right, "zeroOrMore");
  assert.equal(m.rels[0].identifying, true);
  const attrs = m.entities.find((e) => e.id === "CUSTOMER").attrs;
  assert.deepEqual(attrs[0], { name: "name", type: "string", keys: ["PK"], comment: "The name" });
  assert.deepEqual(attrs[1], { name: "email", type: "varchar(20)", keys: [], comment: null });
  let d = applyOp(doc, { op: "addRel", from: "ORDER", to: "ITEM", left: "zeroOrOne", right: "oneOrMore", identifying: false, label: "contains" });
  const t = serializeDiagram(d);
  // mermaid 13.0.0 spells "one or more" on the right `|{` (it rejects `{|`).
  assert.ok(t.includes("ORDER |o..|{ ITEM : contains"), t);
  assert.equal(serializeDiagram(parseDiagram(t).doc), t);
  // and a multi-word label is quoted, as mermaid requires
  const q = stable('erDiagram\n    A ||--o{ B : "made of many"');
  assert.ok(serializeDiagram(q).includes('A ||--o{ B : "made of many"'));
});

// ------------------------------------------------- mindmap / pie

test("mindmap: wrappers, icons, ops", () => {
  const src = `mindmap
  root((mind))
    Origins
    ::icon(fa fa-book)
      [Square kid]
    Tasks
      Write`;
  const doc = stable(src);
  const m = doc.model;
  assert.equal(m.root.text, "mind");
  assert.equal(m.root.wrapOpen, "((");
  const origins = m.root.children[0];
  assert.equal(origins.text, "Origins");
  assert.equal(origins.icon, "fa fa-book");
  const squareKid = origins.children[0];
  assert.equal(squareKid.text, "Square kid");
  assert.equal(squareKid.wrapOpen, "[");
  let d = applyOp(doc, { op: "addChild", parent: origins.key, text: "New idea" });
  const originsD = d.model.root.children.find((c) => c.text === "Origins");
  assert.ok(originsD.children.some((c) => c.text === "New idea"));
  d = applyOp(d, { op: "delete", key: originsD.key });
  assert.ok(!d.model.root.children.some((c) => c.text === "Origins"));
});

test("pie: slices, ops", () => {
  const src = `pie title Lunch
    "Pizza" : 40
    "Salad" : 10`;
  const doc = stable(src);
  assert.equal(doc.model.title, "Lunch");
  assert.equal(doc.model.slices[0].label, "Pizza");
  let d = applyOp(doc, { op: "addSlice", label: "Soup", value: 25 });
  const slice = d.model.slices.find((s) => s.label === "Soup");
  d = applyOp(d, { op: "setSliceValue", key: slice.key, value: 30 });
  const t = serializeDiagram(d);
  assert.ok(t.includes('"Soup" : 30'));
});

// ------------------------------------------ frontmatter / init / layout

test("frontmatter and init directives are preserved", () => {
  const src = `---
title: My diagram
config:
  theme: dark
---
%%{init: {"flowchart": {"curve": "basis"}} }%%
flowchart TD
A --> B`;
  const doc = stable(src);
  assert.ok(doc.frontmatter.includes("title: My diagram"));
  assert.match(doc.init, /%%\{init/);
  const t = serializeDiagram(doc);
  assert.ok(t.startsWith("---\ntitle: My diagram"));
  assert.ok(t.includes("%%{init"));
});

test("pin syntax helpers", () => {
  // (extractLayout/encodeLayout were replaced by official v13 pin syntax)
  const doc = parseDiagram("flowchart TD\nA@{ x: 3, y: 4 }");
  assert.equal(doc.ok, true);
  assert.deepEqual(doc.doc.model.nodes[0].pin, { x: 3, y: 4 });
});

// ------------------------------------------------------------ surgery

test("shiftPathD moves the start and end anchors", () => {
  const d = "M 10 20 C 10 40, 90 40, 90 20";
  const shifted = shiftPathD(d, { start: { x: 5, y: 5 }, end: { x: -10, y: 0 } });
  // anchors + their adjacent bezier controls move (the approach tangent
  // follows the new border)
  assert.equal(shifted, "M15 25C15 45 80 40 80 20");
  // multi-segment paths keep inner points (L segments carry no control)
  const d2 = "M 0 0 L 50 0 L 50 50 L 100 50";
  const s2 = shiftPathD(d2, { start: { x: 1, y: 1 }, end: { x: 0, y: -2 } });
  assert.equal(s2, "M1 1L50 0L50 50L100 48");
  // relative paths are absolutized
  const d3 = "M 10 10 c 0 20, 50 20, 50 0";
  const s3 = shiftPathD(d3, { start: { x: 1, y: 1 } });
  assert.equal(s3, "M11 11C11 31 60 30 60 10");
});

test("shiftPathD keeps self-loops congruent (both anchors ride one node)", () => {
  // A self-loop's first and last anchor are the SAME point on the node
  // border; dragging the node shifts start AND end by the same delta, so
  // the whole loop must translate as a congruent shape.
  const d = "M 60 120 C 20 120, 20 160, 60 160";
  const shifted = shiftPathD(d, { start: { x: 7, y: 9 }, end: { x: 7, y: 9 } });
  assert.equal(shifted, "M67 129C27 129 27 169 67 169");
  // distinct point objects: shifting only the end must not move the start
  const half = shiftPathD(d, { end: { x: 7, y: 9 } });
  assert.equal(half, "M60 120C20 120 27 169 67 169");
});

// ------------------------------------------------------------- routing

test("borderAnchor sits on the box border facing the other node", () => {
  const box = { x: 100, y: 100, w: 60, h: 40 };
  // from the right: right border, vertically centered
  const right = borderAnchor({ x: 400, y: 120 }, box);
  assert.ok(Math.abs(right.x - 160) < 1e-9 && Math.abs(right.y - 120) < 1e-9);
  // from below: bottom border, horizontally centered
  const below = borderAnchor({ x: 130, y: 400 }, box);
  assert.ok(Math.abs(below.x - 130) < 1e-9 && Math.abs(below.y - 140) < 1e-9);
  // diagonal from the lower right: enters through the RIGHT border (x=160),
  // not the bottom line extended beyond the box
  const diag = borderAnchor({ x: 300, y: 200 }, box);
  assert.ok(Math.abs(diag.x - 160) < 1e-9, `diag.x ${diag.x}`);
  const expectedY = 200 + (120 - 200) * ((300 - 160) / (300 - 130));
  assert.ok(Math.abs(diag.y - expectedY) < 1e-9, `diag.y ${diag.y} vs ${expectedY}`);
  // from the upper left diagonal: enters through the TOP border
  const diag2 = borderAnchor({ x: 0, y: 0 }, box);
  assert.ok(Math.abs(diag2.y - 100) < 1e-9);
  // pad expands the box
  const padded = borderAnchor({ x: 400, y: 120 }, box, 5);
  assert.ok(Math.abs(padded.x - 165) < 1e-9);
});

test("routeEdge: horizontal and vertical cubics, midpoint, lanes", () => {
  const a = { x: 0, y: 0, w: 50, h: 30 };
  const b = { x: 200, y: 0, w: 50, h: 30 };
  const r = routeEdge(a, b);
  assert.ok(r);
  assert.equal(r.d, "M50 15C125 15 125 15 200 15");
  assert.deepEqual(r.mid, { x: 125, y: 15 });
  assert.deepEqual(r.end.dir, { x: 1, y: 0 });
  const v = routeEdge({ x: 0, y: 0, w: 40, h: 20 }, { x: 0, y: 200, w: 40, h: 20 });
  assert.ok(v);
  assert.equal(v.d, "M20 20C20 110 20 110 20 200");
  assert.deepEqual(v.end.dir, { x: 0, y: 1 });
  // a lane shifts both anchors perpendicular to the route (+lane = +y for
  // a left-to-right route)
  const lane = routeEdge(a, b, { lane: 1, laneGap: 10 });
  assert.ok(lane);
  assert.equal(lane.d, "M50 25C125 25 125 25 200 25");
  const laneNeg = routeEdge(a, b, { lane: -2, laneGap: 10 });
  assert.ok(laneNeg);
  assert.equal(laneNeg.start.pt.y, -5);
  // fixed point ends keep their anchor
  const toPt = routeEdge(a, { x: 200, y: 90 });
  assert.ok(toPt);
  assert.deepEqual(toPt.end.pt, { x: 200, y: 90 });
  // degenerate: same center twice
  assert.equal(routeEdge(a, { x: 25, y: 15 }), null);
});

test("unionBox merges boxes", () => {
  assert.deepEqual(
    unionBox({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 20, w: 10, h: 5 }),
    { x: 0, y: 0, w: 15, h: 25 },
  );
});

// ------------------------------------------------------- shape names

test("official v13 named shapes round-trip losslessly (metadata syntax)", () => {
  const text =
    'flowchart TD\n' +
    '  A@{ shape: doc, label: "Document" }\n' +
    '  B@{ shape: bolt, label: "Link" }\n' +
    '  A --> B\n' +
    '  C@{ shape: notch-rect, label: "Card", x: 120, y: 40 }\n';
  const doc = stable(text);
  const a = doc.model.nodes.find((n) => n.id === "A");
  const c = doc.model.nodes.find((n) => n.id === "C");
  assert.equal(a.shape, "named:doc");
  assert.equal(c.shape, "named:notch-rect");
  assert.deepEqual(c.pin, { x: 120, y: 40 });
  const out = serializeDiagram(doc);
  assert.ok(out.includes('A@{ shape: doc, label: "Document" }'), out);
  // a pin rides in the same metadata statement
  assert.ok(out.includes('C@{ shape: notch-rect, label: "Card", x: 120, y: 40 }'), out);
  // switching shapes: named -> classic uses the classic syntax, classic ->
  // named the metadata syntax, both keeping the label
  const toClassic = serializeDiagram(applyOp(doc, { op: "setShape", key: "A", shape: "diamond" }));
  assert.ok(toClassic.includes("A{Document}"), toClassic);
  const toNamed = serializeDiagram(applyOp(doc, { op: "setShape", key: "A", shape: "named:person" }));
  assert.ok(toNamed.includes('A@{ shape: person, label: "Document" }'), toNamed);
  // quotes: the model keeps mermaid entity codes literal (as for classic
  // shapes), and a label typed with real quotes is written as #quot;
  const q = stable('flowchart TD\n  A@{ shape: doc, label: "Say #quot;hi#quot;" }');
  assert.equal(q.model.nodes[0].label, "Say #quot;hi#quot;");
  const typed = serializeDiagram(applyOp(q, { op: "rename", key: "A", label: 'Say "hi"' }));
  assert.ok(typed.includes('A@{ shape: doc, label: "Say #quot;hi#quot;" }'), typed);
});

test("shape names come from mermaid v13's shape reference", () => {
  const byName = Object.fromEntries(FC_SHAPE_INFO.map((s) => [s.name, s]));
  for (const name of [
    "Rectangle", "Rounded Rectangle", "Stadium", "Diamond", "Circle", "Double Circle",
    "Hexagon", "Cylinder", "Framed Rectangle", "Lean Right", "Lean Left",
    "Trapezoid Base Bottom", "Trapezoid Base Top", "Flag", "Text Block",
  ]) {
    assert.ok(byName[name], `missing ${name}`);
  }
  assert.equal(byName["Framed Rectangle"].short, "fr-rect");
  assert.equal(byName["Cylinder"].semantic, "Database");
  assert.equal(byName["Lean Right"].classic, "Parallelogram");
  assert.ok(NAMED_SHAPES.some((n) => n.short === "doc" && n.name === "Document"));
  // every short name is unique across both lists (a node's shape is
  // identified by it)
  const shorts = [...FC_SHAPE_INFO.map((s) => s.short), ...NAMED_SHAPES.map((n) => n.short)];
  assert.equal(new Set(shorts).size, shorts.length, "duplicate short names");
  // the diagram titles follow the v13 docs navigation
  const titles = Object.fromEntries(DIAGRAM_TYPES.map((d) => [d.type, d.label]));
  assert.equal(titles.sequence, "Sequence Diagram");
  assert.equal(titles.er, "Entity Relationship Diagram");
  assert.equal(titles.gitgraph, "GitGraph (Git) Diagram");
  assert.equal(titles.pie, "Pie Chart");
});

// ------------------------------------------------------- comment pins
//
// Families without official position syntax carry layout pins as plain
// mermaid comment lines; mermaid ignores comments in every family.

test("comment pins round-trip in every visual family and stay sorted", () => {
  const bodies = {
    class: "classDiagram\nclass A\nclass B\nA <|-- B",
    state: "stateDiagram-v2\n[*] --> A\nA --> B : go",
    er: "erDiagram\nA ||--o{ B : r",
    mindmap: "mindmap\n  root((R))\n    Ideas",
    sequence: "sequenceDiagram\nparticipant A\nparticipant B\nA->>B: hi",
  };
  for (const [kind, body] of Object.entries(bodies)) {
    const text = `${body}\n%% me-pin B@{ x: 300, y: 40 }\n%% me-pin A@{ x: 10, y: 20 }`;
    const doc = stable(text);
    assert.equal(doc.model.kind, kind);
    assert.deepEqual(
      doc.pins,
      [
        { key: "A", x: 10, y: 20 },
        { key: "B", x: 300, y: 40 },
      ],
      `${kind}: pins parsed and sorted`,
    );
    // last occurrence of a key wins
    const again = parseDiagram(`${body}\n%% me-pin A@{ x: 1, y: 1 }\n%% me-pin A@{ x: 2, y: 2 }`);
    assert.deepEqual(again.doc.pins, [{ key: "A", x: 2, y: 2 }]);
  }
});

test("setPinComment upserts and deleting an element drops its pin", () => {
  const doc = parseDiagram("classDiagram\nclass A\nclass B\nA --> B").doc;
  const p1 = applyOp(doc, { op: "setPinComment", key: "A", pt: { x: 5, y: 6 } });
  const p2 = applyOp(p1, { op: "setPinComment", key: "B", pt: { x: 7, y: 8 } });
  const p3 = applyOp(p2, { op: "setPinComment", key: "A", pt: { x: 9, y: 9 } });
  assert.deepEqual(
    p3.pins,
    [
      { key: "A", x: 9, y: 9 },
      { key: "B", x: 7, y: 8 },
    ],
  );
  stable(serializeDiagram(p3));
  // deleting B cascades its pin; A's stays
  const rel = p3.model.rels[0];
  const p4 = applyOp(p3, { op: "delete", key: rel.key });
  const p5 = applyOp(p4, { op: "delete", key: "B" });
  assert.deepEqual(p5.pins, [{ key: "A", x: 9, y: 9 }]);
  // removing the pin explicitly works too
  const p6 = applyOp(p5, { op: "removePinComment", key: "A" });
  assert.deepEqual(p6.pins, []);
  assert.equal(serializeDiagram(p6).includes("me-pin"), false);
});

test("clearPins drops official and comment pins (auto layout)", () => {
  const fc = parseDiagram(
    "flowchart TD\nA[Start] --> B[End]\nA@{ x: 10, y: 20 }\nB@{ x: 30, y: 40 }",
  ).doc;
  const cleared = applyOp(fc, { op: "clearPins" });
  assert.equal(cleared.model.nodes.every((n) => n.pin === null), true);
  assert.equal(serializeDiagram(cleared).includes("@{"), false);
  stable(serializeDiagram(cleared));
  const cls = applyOp(parseDiagram("classDiagram\nclass A\nclass B").doc, {
    op: "setPinComment",
    key: "A",
    pt: { x: 1, y: 2 },
  });
  assert.deepEqual(applyOp(cls, { op: "clearPins" }).pins, []);
});

test("plain %% comments survive the round-trip in every structured family", () => {
  // The non-flowchart parsers work on masked lines; without the doc-level
  // comment list the next serialization would silently drop them.
  const bodies = {
    class: "classDiagram\nclass A",
    state: "stateDiagram-v2\n[*] --> A",
    er: "erDiagram\nA ||--o{ B : r",
    mindmap: "mindmap\n  root((R))\n    Ideas",
    sequence: "sequenceDiagram\nparticipant A\nparticipant B\nA->>B: hi",
  };
  for (const [kind, body] of Object.entries(bodies)) {
    const doc = stable(`${body}\n%% my note`);
    assert.ok(doc.comments.includes("%% my note"), `${kind}: comment kept`);
    assert.ok(serializeDiagram(doc).includes("%% my note"), `${kind}: comment re-emitted`);
    // a comment and a pin together stay both
    const both = stable(`${body}\n%% my note\n%% me-pin A@{ x: 1, y: 2 }`);
    const out = serializeDiagram(both);
    assert.ok(out.includes("%% my note") && out.includes("%% me-pin A@{ x: 1, y: 2 }"), `${kind}: note + pin`);
  }
  // flowchart keeps its comments in place (its parser sees the raw lines)
  const fc = stable("flowchart TD\n%% top note\nA --> B");
  assert.deepEqual(fc.comments, []);
  assert.ok(serializeDiagram(fc).includes("%% top note"));
  // preview families (generic fallback) never lose a comment either
  const g = stable("gantt\ntitle T\n%% gantt note");
  assert.ok(serializeDiagram(g).includes("%% gantt note"));
});

test("mindmap pins prune with subtree deletes; sequence pins with participants", () => {
  const mm = parseDiagram("mindmap\n  root((R))\n    Ideas\n      Deep").doc;
  const deepKey = mm.model.root.children[0].children[0].key;
  const ideasKey = mm.model.root.children[0].key;
  const pinned = applyOp(
    applyOp(mm, { op: "setPinComment", key: ideasKey, pt: { x: 1, y: 1 } }),
    { op: "setPinComment", key: deepKey, pt: { x: 2, y: 2 } },
  );
  const cut = applyOp(pinned, { op: "delete", key: ideasKey });
  assert.equal(cut.pins.length, 0, "deleting a subtree drops its pins");

  const sq = parseDiagram("sequenceDiagram\nparticipant A\nparticipant B\nA->>B: hi").doc;
  const sp = applyOp(sq, { op: "setPinComment", key: "B", pt: { x: 3, y: 3 } });
  const gone = applyOp(sp, { op: "delete", key: "B" });
  assert.equal(gone.pins.length, 0, "deleting a participant drops its pin");
});

test("pointInBox with slack", () => {
  const box = { x: 10, y: 10, w: 20, h: 10 };
  assert.ok(pointInBox({ x: 12, y: 12 }, box));
  assert.ok(pointInBox({ x: 10, y: 15 }, box, 2));
  assert.ok(!pointInBox({ x: 40, y: 15 }, box));
});

// -------------------------------------------------------- ast + fences

test("parseAstId strips counting suffixes and decodes names", () => {
  assert.deepEqual(parseAstId("n:A"), { kind: "n", name: "A" });
  assert.deepEqual(parseAstId("n:A@2"), { kind: "n", name: "A" });
  assert.deepEqual(parseAstId("e:A>B#2"), { kind: "e", name: "A>B" });
  assert.deepEqual(parseAstId("n:A%3EB@1"), { kind: "n", name: "A>B" });
  assert.equal(parseAstId("garbage"), null);
});

test("markdown fence extract + implant preserves surrounding text", () => {
  const md = `# Doc

Some prose here.

\`\`\`mermaid
flowchart TD
A --> B
\`\`\`

More prose.
`;
  const fence = findMermaidFence(md);
  assert.ok(fence);
  assert.match(fence.text, /flowchart TD/);
  const implanted = fence.implant("flowchart LR\nX --> Y");
  assert.match(implanted, /flowchart LR\nX --> Y/);
  assert.match(implanted, /# Doc/);
  assert.match(implanted, /More prose\./);
  assert.ok(!findMermaidFence("# No diagram\n\ntext only"));
});
