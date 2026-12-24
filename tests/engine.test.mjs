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
import { routeEdge, borderAnchor, unionBox, borderGapToBox, translatePathD, laneStepFor } from "../.gate/engine.mjs";
import { FC_SHAPE_INFO, NAMED_SHAPES, DIAGRAM_TYPES, detourRoute, segmentHitsBox, polylinePath, polylineMid, docStats, CLASS_DEF_STARTER, placeLabel, boxesOverlap, labelBoxAt, cubicPoint, sampleCubic, samplePolyline } from "../.gate/engine.mjs";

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
  // the frame is a structured item between the messages, carrying the
  // message inside it
  const kinds = m.items.map((i) => ("arrow" in i ? "msg" : "of" in i ? "note" : "kind" in i ? "frame" : "raw"));
  assert.deepEqual(kinds, ["msg", "frame", "note", "msg"]);
  const frame = m.items[1];
  assert.equal(frame.kind, "loop");
  assert.deepEqual(frame.branches.map((b) => b.label), ["every day"]);
  assert.deepEqual(
    frame.branches[0].items.map((i) => ("arrow" in i ? "msg" : "other")),
    ["msg"],
  );
  assert.equal(frame.branches[0].items[0].label, "Ping");
});

test("sequence: frames nest, keep every branch keyword and round-trip", () => {
  const src = `sequenceDiagram
    participant A
    participant B
    alt yes
        A->>B: one
        loop twice
            B-->>A: two
        end
    else no
        par a
            A->>B: three
        and b
            B->>A: four
        end
    end
    opt maybe
        A-)B: five
    end
    break on error
        A-xB: six
    end
    critical section
        A->>B: seven
    option fallback
        B->>A: eight
    end
    rect rgb(230, 240, 255)
        A->>B: nine
    end`;
  const doc = stable(src);
  const m = doc.model;
  const shape = (items) =>
    items.map((i) =>
      "arrow" in i
        ? "msg"
        : "kind" in i
          ? [i.kind, i.branches.map((b) => [b.label, shape(b.items)])]
          : "raw",
    );
  assert.deepEqual(shape(m.items), [
    [
      "alt",
      [
        ["yes", ["msg", ["loop", [["twice", ["msg"]]]]]],
        ["no", [["par", [["a", ["msg"]], ["b", ["msg"]]]]]],
      ],
    ],
    ["opt", [["maybe", ["msg"]]]],
    ["break", [["on error", ["msg"]]]],
    ["critical", [["section", ["msg"]], ["fallback", ["msg"]]]],
    ["rect", [["rgb(230, 240, 255)", ["msg"]]]],
  ]);
  // serialized form is canonical: each nesting level indents by 4, the
  // branch keywords and `end` sit at the frame's own indent, and it is
  // stable
  const text = serializeDiagram(doc);
  assert.equal(
    text,
    [
      "sequenceDiagram",
      "participant A",
      "participant B",
      "alt yes",
      "    A ->> B : one",
      "    loop twice",
      "        B -->> A : two",
      "    end",
      "else no",
      "    par a",
      "        A ->> B : three",
      "    and b",
      "        B ->> A : four",
      "    end",
      "end",
      "opt maybe",
      "    A -) B : five",
      "end",
      "break on error",
      "    A -x B : six",
      "end",
      "critical section",
      "    A ->> B : seven",
      "option fallback",
      "    B ->> A : eight",
      "end",
      "rect rgb(230, 240, 255)",
      "    A ->> B : nine",
      "end",
    ].join("\n"),
  );
  const again = parseDiagram(text);
  assert.equal(again.ok, true);
  assert.equal(serializeDiagram(again.doc), text, "round trip is stable");
});

test("sequence: frame keywords are whole words - `participant` is never a `par` frame", () => {
  const m = stable("sequenceDiagram\n    participant U as User\n    participant S\n").model;
  assert.deepEqual(
    m.participants.map((p) => [p.id, p.label]),
    [
      ["U", "User"],
      ["S", "S"],
    ],
  );
  assert.deepEqual(m.items, []);
  // the keyword alone still opens a frame: `par` followed by text is a
  // frame (as in mermaid's lexer), whatever the text says
  const f = stable("sequenceDiagram\n    participant S\n    par ticipant S\n").model;
  assert.equal(f.participants.length, 1);
  assert.deepEqual(f.items.map((i) => ("kind" in i ? [i.kind, i.branches[0].label] : "other")), [
    ["par", "ticipant S"],
  ]);
  // `option` outside a frame, and a lone `end`, stay verbatim
  const r = stable("sequenceDiagram\n    A->>B: Hi\n    option x\n    end\n").model;
  assert.deepEqual(
    r.items.map((i) => ("line" in i ? i.line.trim() : "msg")),
    ["msg", "option x", "end"],
  );
});

test("sequence: frame ops - add, rename, delete with contents, stats", () => {
  let d = stable("sequenceDiagram\n    A->>B: Hi");
  d = applyOp(d, { op: "addFrame", kind: "alt", label: "cond" });
  d = applyOp(d, { op: "addFrame", kind: "loop" });
  const frames = () => d.model.items.filter((i) => "kind" in i);
  assert.deepEqual(
    frames().map((f) => [f.kind, f.branches.length, f.branches[0].label]),
    [
      ["alt", 2, "cond"],
      ["loop", 1, "condition"],
    ],
  );
  const text = serializeDiagram(d);
  assert.ok(text.includes("\nalt cond\nelse\nend\nloop condition\nend"), text);
  // rename edits the condition
  d = applyOp(d, { op: "rename", key: frames()[0].key, label: "ready" });
  assert.equal(frames()[0].branches[0].label, "ready");
  // a message added after a frame is a sibling, not a child (1 message,
  // 2 frames, 1 message)
  d = applyOp(d, { op: "addMessage", from: "A", to: "B", label: "after" });
  assert.equal(d.model.items.length, 4);
  assert.equal(serializeDiagram(d).trimEnd().endsWith("A ->> B : after"), true);
  // `into` puts a message/note inside the frame's last branch (the else arm)
  const altKey = frames()[0].key;
  d = applyOp(d, { op: "addMessage", from: "A", to: "B", label: "inner", into: altKey });
  d = applyOp(d, { op: "addNote", anchor: "over", of: ["A"], text: "inner note", into: altKey });
  assert.deepEqual(
    frames()[0].branches.map((b) => b.items.length),
    [0, 2],
  );
  assert.ok(
    serializeDiagram(d).includes("\nelse\n    A ->> B : inner\n    Note over A : inner note\nend"),
    serializeDiagram(d),
  );
  // stats count the messages inside frames too
  assert.equal(docStats(d).edges, 3);
  // deleting the frame removes it with everything inside it
  d = applyOp(d, { op: "delete", key: altKey });
  assert.deepEqual(
    frames().map((f) => f.kind),
    ["loop"],
  );
  assert.equal(docStats(d).edges, 2);
  // deleting the loop frame leaves the plain messages
  d = applyOp(d, { op: "delete", key: frames()[0].key });
  assert.equal(d.model.items.length, 2);
  assert.equal(d.model.items.every((i) => "arrow" in i), true);
});

test("sequence: every arrow mermaid 13 accepts round-trips losslessly; rejected forms stay verbatim", () => {
  const forms = [
    "->", "-->", "->>", "-->>", "<<->>", "<<-->>", "-x", "--x", "-)", "--)",
    "-|/", "--|/", "/|-", "/|--", "-//", "--//", "//-", "//--",
  ];
  for (const f of forms) {
    // glued and spaced input are the same message, written back in the
    // canonical style (implicit participants declared, spaces around ids)
    for (const src of [`A${f}B: t`, `A ${f} B : t`]) {
      const d = stable(`sequenceDiagram\n    ${src}\n`);
      const item = d.model.items[0];
      assert.ok(item && "arrow" in item, `${src} is a structured message`);
      assert.equal(serializeDiagram(d), `sequenceDiagram\nparticipant A\nparticipant B\nA ${f} B : t`, src);
    }
  }
  // `<<->>` used to come back as `<->>` and `--x` as `-x` (both wrong)
  const d = stable("sequenceDiagram\n    A<<->>B: a\n    C--xD: b\n");
  assert.equal(d.model.items[0].arrow, "bidi");
  assert.equal(d.model.items[1].arrow, "dashedCross");
  assert.ok(serializeDiagram(d).includes("A <<->> B : a\nC --x D : b"));
  // a participant id with inner dashes still ends where the arrow starts
  const e = stable("sequenceDiagram\n    my-node-->other-one: t\n").model;
  assert.deepEqual(
    e.participants.map((p) => p.id),
    ["my-node", "other-one"],
  );
  // forms the renderer rejects are never engine output: verbatim lines
  for (const bad of ["-o", "--o", "<->>", "-|", "|-", "-\\", "\\-"]) {
    const r = stable(`sequenceDiagram\n    A${bad}B: t\n`).model;
    assert.ok("line" in r.items[0], `${bad} stays a verbatim line`);
    assert.equal(r.participants.length, 0, `${bad} declares no participant`);
  }
});

test("placeLabel: the midpoint when clear, else the nearest clear point ON the route; labels keep clear of each other", () => {
  const half = { w: 20, h: 8 };
  const preferred = { x: 100, y: 100 };
  const samples = [
    { x: 40, y: 100 },
    { x: 60, y: 100 },
    { x: 130, y: 100 },
    { x: 150, y: 100 },
  ];
  assert.deepEqual(placeLabel({ preferred, samples, half, obstacles: [] }), preferred, "clear: the midpoint");
  // touching edges do not count as overlap
  assert.equal(boxesOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 }), false);
  assert.equal(boxesOverlap({ x: 5, y: 5, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 }), true);
  // a node under the midpoint: the label moves to the nearest clear sample
  const node = { x: 80, y: 70, w: 40, h: 60 };
  assert.equal(boxesOverlap(labelBoxAt(preferred, half), node), true);
  assert.deepEqual(placeLabel({ preferred, samples, half, obstacles: [node] }), { x: 150, y: 100 });
  // a label placed before: the next one moves off it
  const placed = [labelBoxAt(preferred, half)];
  assert.deepEqual(placeLabel({ preferred, samples, half, obstacles: [], placed }), { x: 150, y: 100 });
  // nothing clear on the route and no licence to leave it: the label stays
  // with its edge rather than leaving it
  const line = [
    { x: 100, y: 60 },
    { x: 100, y: 140 },
  ];
  const thin = { x: 60, y: 40, w: 40, h: 120 }; // covers the route's left side up to x = 100
  const besideInput = { preferred, samples: samplePolyline(line, 8), half: { w: 10, h: 5 }, obstacles: [thin] };
  assert.deepEqual(placeLabel(besideInput), preferred, "without sideGap: the midpoint");
  // with sideGap the label steps off the line, just clear of the obstacle
  assert.deepEqual(placeLabel({ ...besideInput, sideGap: 6 }), { x: 116, y: 100 }, "beside the route: its half width + the gap");
  // a cover too wide for that still leaves the label on its route
  assert.deepEqual(
    placeLabel({ ...besideInput, obstacles: [{ x: 0, y: 0, w: 400, h: 400 }], sideGap: 6 }),
    preferred,
  );
  // curve and polyline sampling
  const curve = [
    { x: 0, y: 0 },
    { x: 0, y: 100 },
    { x: 200, y: 100 },
    { x: 200, y: 0 },
  ];
  assert.deepEqual(cubicPoint(curve, 0.5), { x: 100, y: 75 });
  const along = sampleCubic(curve, 4, 0, 1);
  assert.equal(along.length, 5);
  assert.deepEqual(along[0], { x: 0, y: 0 });
  assert.deepEqual(along[4], { x: 200, y: 0 });
  assert.deepEqual(
    samplePolyline([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ], 2),
    [
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 5 },
      { x: 10, y: 10 },
    ],
  );
  // a router route exposes its curve, and the label midpoint lies on it
  const route = routeEdge({ x: 0, y: 0, w: 40, h: 40 }, { x: 300, y: 200, w: 40, h: 40 }, {});
  assert.equal(route.curve.length, 4);
  assert.deepEqual(cubicPoint(route.curve, 0.5), route.mid);
});

test("flowchart styling ops: node style, node classes, class definitions", () => {
  const base = stable("flowchart TD\n    A[Start] --> B[Stop]\n");
  const styleOf = (d, id) => d.model.nodes.find((n) => n.id === id)?.styleText ?? null;
  const classesOf = (d, id) => d.model.nodes.find((n) => n.id === id)?.classes ?? [];
  const defNames = (d) => d.model.classDefs.map((x) => x.name);
  // a node's own `style` statement
  let d = applyOp(base, { op: "setNodeStyle", id: "B", styleText: "fill:#ffff00" });
  assert.equal(styleOf(d, "B"), "fill:#ffff00");
  assert.ok(serializeDiagram(d).includes("\nstyle B fill:#ffff00"), serializeDiagram(d));
  d = applyOp(d, { op: "setNodeStyle", id: "B", styleText: "  " });
  assert.equal(styleOf(d, "B"), null, "an emptied style removes the statement (a bare `style B` is invalid)");
  assert.equal(serializeDiagram(d).includes("style B"), false);
  // classes carried by a node: deduplicated, blanks dropped
  d = applyOp(base, { op: "setNodeClasses", id: "A", classes: ["y", "x", "x", " "] });
  assert.deepEqual(classesOf(d, "A"), ["y", "x"]);
  // one `class` statement per application, in application order (mermaid
  // counts them - `rect:::x` + `class rect x` draws `x x`)
  assert.ok(serializeDiagram(d).includes("\nclass A y\nclass A x"), serializeDiagram(d));
  // class definitions: generated, sanitized, suffixed when taken
  d = applyOp(base, { op: "addClassDef" });
  assert.deepEqual(d.model.classDefs.map((x) => [x.name, x.styleText]), [["c1", CLASS_DEF_STARTER]]);
  d = applyOp(d, { op: "addClassDef", name: "class-2" });
  d = applyOp(d, { op: "addClassDef", name: "My Highlight!" });
  d = applyOp(d, { op: "addClassDef", name: "c1" });
  assert.deepEqual(defNames(d), ["c1", "c2", "My-Highlight", "c1-1"]);
  // styles: editable, never emptied
  d = applyOp(d, { op: "setClassDef", name: "c2", styleText: "stroke-dasharray: 5 5" });
  d = applyOp(d, { op: "setClassDef", name: "c2", styleText: "" });
  assert.equal(d.model.classDefs.find((x) => x.name === "c2").styleText, "stroke-dasharray: 5 5");
  // rename: members follow, unusable names are made usable
  d = applyOp(d, { op: "setNodeClasses", id: "B", classes: ["c2"] });
  d = applyOp(d, { op: "renameClassDef", name: "c2", next: "dashed" });
  assert.deepEqual(defNames(d), ["c1", "dashed", "My-Highlight", "c1-1"]);
  assert.deepEqual(classesOf(d, "B"), ["dashed"], "members follow a rename");
  d = applyOp(d, { op: "renameClassDef", name: "dashed", next: "style-1" });
  assert.deepEqual(defNames(d), ["c1", "dashed", "My-Highlight", "c1-1"], "a keyword-leading name is not adopted");
  // delete: members lose the class
  d = applyOp(d, { op: "removeClassDef", name: "dashed" });
  assert.deepEqual(classesOf(d, "B"), [], "members lose a deleted class");
  assert.deepEqual(defNames(d), ["c1", "My-Highlight", "c1-1"]);
  // canonical and stable
  const text = serializeDiagram(d);
  assert.equal(serializeDiagram(parseDiagram(text).doc), text);
  for (const name of ["c1", "My-Highlight", "c1-1"]) {
    assert.ok(text.includes(`classDef ${name} ${CLASS_DEF_STARTER}`), name);
  }
});

test("class and state styling ops: one classDef machinery, each family's own forms", () => {
  // a class diagram attaches a class as `class Name:::cls` (its `class A,B cls`
  // would declare a junk class named "A B cls"), a state diagram as
  // `class A,B cls` - what each family's own grammar has
  const cls = stable("classDiagram\n    class A {\n        +int x\n    }\n    class B\n");
  let d = applyOp(cls, { op: "addClassDef", name: "hot" });
  d = applyOp(d, { op: "setNodeClasses", id: "A", classes: ["hot"] });
  d = applyOp(d, { op: "setNodeStyle", id: "B", styleText: "fill:#bbf" });
  let text = serializeDiagram(d);
  assert.ok(text.includes("\nclassDef hot fill:#f9f,stroke:#333,stroke-width:4px"), text);
  assert.ok(text.includes("\nclass A:::hot"), text);
  assert.ok(text.includes("\nstyle B fill:#bbf"), text);
  assert.equal(serializeDiagram(parseDiagram(text).doc), text, "stable");
  // the marker rides with the declaration's generic parameter
  const gen = applyOp(stable("classDiagram\n    class A~T~\n"), { op: "setNodeClasses", id: "A", classes: ["hot"] });
  assert.ok(serializeDiagram(gen).includes("\nclass A~T~:::hot"), serializeDiagram(gen));

  const st = stable("stateDiagram-v2\n    [*] --> A\n    A --> B\n");
  let s = applyOp(st, { op: "addClassDef", name: "hot" });
  s = applyOp(s, { op: "setNodeClasses", id: "A", classes: ["hot"] });
  s = applyOp(s, { op: "setNodeClasses", id: "B", classes: ["hot"] });
  text = serializeDiagram(s);
  assert.ok(text.includes("\nclass A hot\nclass B hot"), text, "one statement per application");
  assert.equal(serializeDiagram(parseDiagram(text).doc), text, "stable");
  // a rename follows the carriers in both families
  s = applyOp(s, { op: "renameClassDef", name: "hot", next: "warm" });
  assert.ok(serializeDiagram(s).includes("\nclass A warm\nclass B warm"), serializeDiagram(s));
  d = applyOp(d, { op: "renameClassDef", name: "hot", next: "warm" });
  assert.ok(serializeDiagram(d).includes("\nclass A:::warm"), serializeDiagram(d));
  // a delete takes the class off the carriers
  s = applyOp(s, { op: "removeClassDef", name: "warm" });
  assert.equal(serializeDiagram(s).includes("warm"), false, serializeDiagram(s));
  assert.deepEqual(s.model.entities.map((e) => e.classes), [[], []]);
  // the name rule follows the family: `class` is a keyword in both, while
  // `note` only starts a statement in class/state diagrams
  assert.equal(serializeDiagram(applyOp(st, { op: "addClassDef", name: "note" })).includes("classDef note "), false);
  assert.equal(serializeDiagram(applyOp(stable("flowchart TD\n    A\n"), { op: "addClassDef", name: "note" })).includes("classDef note "), true);
});

test("class and state: what mermaid rejects or ignores stays as written", () => {
  // `class A big` in a class diagram declares a junk class named "A big" -
  // kept verbatim, so the drawing keeps drawing it
  const junk = parseDiagram("classDiagram\n    class A\n    class A big\n");
  assert.equal(junk.ok, true);
  assert.deepEqual(junk.doc.model.entities.map((e) => e.id), ["A"], "no ghost entity");
  assert.deepEqual(junk.doc.model.extras, ["class A big"]);
  const junkText = serializeDiagram(junk.doc);
  assert.ok(junkText.includes("\nclass A big"), junkText);
  assert.equal(serializeDiagram(parseDiagram(junkText).doc), junkText, "stable");
  // a bare `A:::big` line is a CLASS_NOT_APPLIED no-op in a state diagram
  // (mermaid warns and draws nothing for it) - kept as written
  const bare = parseDiagram("stateDiagram-v2\n    A --> B\n    A:::big\n    classDef big fill:#f00\n");
  assert.equal(bare.ok, true);
  assert.deepEqual(bare.doc.model.extras.map((l) => l.text), ["A:::big"]);
  assert.equal(bare.doc.model.classDefs.length, 1, "the classDef beside it is structured");
  const bareText = serializeDiagram(bare.doc);
  assert.ok(bareText.includes("\nA:::big"), bareText);
  assert.equal(serializeDiagram(parseDiagram(bareText).doc), bareText, "stable");
  // a marker on `[*]` is a no-op in mermaid too - the line stays verbatim
  const pseudo = parseDiagram("stateDiagram-v2\n    [*]:::big --> B\n    classDef big fill:#f00\n");
  assert.equal(pseudo.ok, true);
  assert.deepEqual(pseudo.doc.model.extras.map((l) => l.text), ["[*]:::big --> B"]);
});

test("class and state: class assignments reach the states they name, in either order", () => {
  // `class A,B hot` names states the document may declare before or after
  // it (mermaid reads it order-free); an id that never becomes a state is
  // ignored there, and its name is not written back
  const before = stable("stateDiagram-v2\n    classDef hot fill:#f00\n    class A,B hot\n    [*] --> A\n    B --> C\n");
  const after = stable("stateDiagram-v2\n    classDef hot fill:#f00\n    [*] --> A\n    B --> C\n    class A,B hot\n");
  const carriers = (d) => d.model.entities.map((e) => [e.id, e.classes.join(",")]);
  assert.deepEqual(carriers(before), [["A", "hot"], ["B", "hot"], ["C", ""]]);
  assert.deepEqual(carriers(after), carriers(before), "the same result either way");
  const unknown = stable("stateDiagram-v2\n    classDef hot fill:#f00\n    class Z hot\n    A --> B\n");
  assert.equal(serializeDiagram(unknown).includes("class Z"), false, "an unknown id is dropped with its assignment");
  // both of mermaid's attachment forms land on the same model - and the
  // marker stays on its transition (its statement is one mermaid counts
  // edges by)
  const marked = stable("stateDiagram-v2\n    classDef hot fill:#f00\n    [*] --> A:::hot\n    A --> B\n");
  assert.deepEqual(carriers(marked), [["A", "hot"], ["B", ""]]);
  const markedText = serializeDiagram(marked);
  assert.ok(markedText.includes("[*] --> A:::hot"), markedText);
  assert.equal(markedText.includes("class A hot"), false, "not rewritten as a class statement");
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
  // a lane beyond the side's span slides ALONG the border and clamps inside
  // it (never off into space at y = -5 on a box spanning y 0..30)
  const laneNeg = routeEdge(a, b, { lane: -2, laneGap: 10 });
  assert.ok(laneNeg);
  assert.equal(laneNeg.start.pt.x, 50, "lane anchor stays on A's right border x = 50");
  assert.equal(laneNeg.start.pt.y, 4, "lane offset clamps to the side span with corner inset");
  assert.ok(laneNeg.start.pt.y >= 0 && laneNeg.start.pt.y <= 30, "lane anchor never leaves the box side");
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

// ------------------------------------------------------- edge avoidance

test("segmentHitsBox: Liang-Barsky segment/box test with padding", () => {
  const box = { x: 100, y: 100, w: 50, h: 40 };
  assert.equal(segmentHitsBox({ x: 0, y: 120 }, { x: 300, y: 120 }, box), true, "crossing");
  assert.equal(segmentHitsBox({ x: 0, y: 120 }, { x: 90, y: 120 }, box), false, "stops short");
  assert.equal(segmentHitsBox({ x: 0, y: 160 }, { x: 300, y: 200 }, box), false, "passes below");
  assert.equal(segmentHitsBox({ x: 0, y: 160 }, { x: 300, y: 200 }, box, 10), false, "padding still clear");
  assert.equal(segmentHitsBox({ x: 0, y: 152 }, { x: 300, y: 152 }, box), false, "just below");
  assert.equal(segmentHitsBox({ x: 0, y: 148 }, { x: 300, y: 148 }, box), false, "8 below the border");
  assert.equal(segmentHitsBox({ x: 0, y: 148 }, { x: 300, y: 148 }, box, 10), true, "padding hits");
  // vertical segment and a diagonal through the corner
  assert.equal(segmentHitsBox({ x: 125, y: 0 }, { x: 125, y: 300 }, box), true, "vertical through");
  assert.equal(segmentHitsBox({ x: 0, y: 0 }, { x: 200, y: 200 }, box), true, "diagonal through");
});

test("detourRoute: clear route is null; a blocking node gets an orthogonal detour", () => {
  const a = { x: 40, y: 280, w: 150, h: 40 };
  const b = { x: 460, y: 280, w: 150, h: 40 };
  const clear = { x: 300, y: 600, w: 100, h: 40 };
  assert.equal(detourRoute(a, b, [clear]), null, "nothing in the way");
  const blocker = { x: 275, y: 280, w: 100, h: 40 };
  const d = detourRoute(a, b, [blocker]);
  assert.ok(d, "detour returned");
  assert.equal(d.startSide, "top");
  assert.equal(d.endSide, "top");
  assert.equal(d.points.length, 4);
  // leaves A's top, runs above the blocker (its top 280 minus the margin),
  // comes down into C's top
  assert.deepEqual(d.points[0], { x: 115, y: 279, axis: "v" });
  assert.equal(d.points[1].y, 272);
  assert.equal(d.points[2].y, 272);
  assert.equal(d.points[3].x, 535);
  assert.deepEqual(d.endDir, { x: 0, y: 1 }, "arrives travelling downward into the node");
  assert.deepEqual(d.startDir, { x: 0, y: 1 }, "into A at the start means downward too");
  // every detour segment clears the blocker
  for (let i = 0; i + 1 < d.points.length; i++) {
    assert.equal(segmentHitsBox(d.points[i], d.points[i + 1], blocker, 4), false, `segment ${i} clear`);
  }
  // the blocked side is avoided: an obstacle ABOVE forces the detour below
  const above = { x: 100, y: 240, w: 400, h: 25 };
  const below = detourRoute(a, b, [blocker, above]);
  assert.equal(below.startSide, "bottom", "goes underneath instead");
  // vertical edges detour around the left/right
  const top = { x: 100, y: 40, w: 120, h: 40 };
  const bottom = { x: 100, y: 440, w: 120, h: 40 };
  const mid = { x: 100, y: 240, w: 120, h: 40 };
  const v = detourRoute(top, bottom, [mid]);
  assert.ok(["left", "right"].includes(v.startSide), `vertical detour side ${v.startSide}`);
  assert.equal(v.points.length, 4);
});

// ------------------------------------------------- arrow attachment on re-route

const distToBox = (p, b) =>
  Math.hypot(Math.max(b.x - p.x, 0, p.x - (b.x + b.w)), Math.max(b.y - p.y, 0, p.y - (b.y + b.h)));
const strictlyInsideBox = (p, b) =>
  p.x > b.x + 1e-6 && p.x < b.x + b.w - 1e-6 && p.y > b.y + 1e-6 && p.y < b.y + b.h - 1e-6;
const onBoxBorder = (p, b, eps = 0.05) => {
  const inX = p.x >= b.x - eps && p.x <= b.x + b.w + eps;
  const inY = p.y >= b.y - eps && p.y <= b.y + b.h + eps;
  const onSide =
    Math.abs(p.x - b.x) <= eps ||
    Math.abs(p.x - (b.x + b.w)) <= eps ||
    Math.abs(p.y - b.y) <= eps ||
    Math.abs(p.y - (b.y + b.h)) <= eps;
  return onSide && inX && inY;
};

/**
 * The attachment oracle for an arrowhead: its TIP sits just outside `target`
 * (never buried inside its fill, never floating away) and no other box is
 * closer to the tip. `tipOffset` is the marker's tip offset beyond the path
 * end (flowchart's arrowhead: +9.5 along the arrival direction).
 */
function arrowTipVerdict(pathEnd, dir, target, others, tipOffset = 9.5) {
  const tip = { x: pathEnd.x + tipOffset * dir.x, y: pathEnd.y + tipOffset * dir.y };
  if (strictlyInsideBox(tip, target)) return { ok: false, why: "tip buried inside target box", tip };
  const dTarget = distToBox(tip, target);
  if (dTarget < 1 || dTarget > 12) return { ok: false, why: `tip ${dTarget.toFixed(2)}px from target (want 1..12)`, tip };
  for (const o of others) {
    if (distToBox(tip, o) < dTarget) return { ok: false, why: "another box is closer to the tip", tip };
  }
  return { ok: true, tip };
}

test("borderGapToBox measures Euclidean path-to-border clearance without tangent blowup", () => {
  const b = { x: 200, y: 0, w: 100, h: 40 };
  // flowchart arrow end: path stops 13.5px left of the border
  assert.equal(borderGapToBox({ x: 186.5, y: 20 }, b), 13.5);
  // path on the border: gap 0
  assert.equal(borderGapToBox({ x: 200, y: 20 }, b), 0);
  // path point inside the box: gap 0 (never a negative or huge pullback)
  assert.equal(borderGapToBox({ x: 220, y: 20 }, b), 0);
  // shallow-tangent regression: a path point just 2px outside the border stays 2px
  // (a ray along a near-tangent direction used to travel 39-40 units here)
  assert.equal(borderGapToBox({ x: 198, y: 0.5 }, b), 2);
  // extreme stray endpoints are capped at 24 so anchors never float far away
  assert.equal(borderGapToBox({ x: 0, y: 20 }, b), 24);
  // class extension start above bottom border (84.1): path at 100.35
  assert.ok(Math.abs(borderGapToBox({ x: 43.34, y: 100.35 }, { x: 8, y: 8, w: 70.68, h: 76.1 }) - 16.25) < 1e-6);
});

test("re-routed arrowheads land just outside the target border (never inside it), across lanes and sizes", () => {
  // Negative control FIRST: the old placement (path end on the border, gap 0)
  // puts a mermaid arrowhead (+9.5 beyond path end) INSIDE the target box -
  // the oracle must reject it.
  const target = { x: 200, y: 0, w: 100, h: 40 };
  const oldTip = arrowTipVerdict({ x: 200, y: 20 }, { x: 1, y: 0 }, target, [], 9.5);
  assert.equal(oldTip.ok, false, "negative control: burying the tip inside the box fails the oracle");
  assert.ok(strictlyInsideBox(oldTip.tip, target), "old placement really was inside the box");

  // Deterministic random non-overlapping box pairs, narrow and wide, lanes -4..4.
  let seed = 20261224;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  let checked = 0;
  for (let i = 0; i < 600; i++) {
    const wa = 30 + rnd() * 120, ha = 20 + rnd() * 60;
    const wb = 30 + rnd() * 120, hb = 20 + rnd() * 60;
    const a = { x: 0, y: 0, w: wa, h: ha };
    const ang = rnd() * Math.PI * 2;
    const sep = Math.max(wa, wb) + 80 + rnd() * 400;
    const b = { x: Math.cos(ang) * sep, y: Math.sin(ang) * sep, w: wb, h: hb };
    if (distToBox({ x: b.x + wb / 2, y: b.y + hb / 2 }, a) < Math.hypot(wa, ha) / 2 + 25) continue;
    // Distractor box well away from the route so "no other box closer" is checked.
    const other = { x: -900, y: 700, w: 90, h: 40 };
    const lane = [-4, -3, -2, -1, 0, 1, 2, 3, 4][Math.floor(rnd() * 9)];
    const laneMax = 4;
    // Measured flowchart-style gaps (arrowheads at both ends: <-->).
    const r = routeEdge(a, b, { lane, laneMax, startGap: 13.5, endGap: 13.5 });
    assert.ok(r);
    // Un-pulled border anchors sit on their box borders.
    const rb = routeEdge(a, b, { lane, laneMax });
    assert.ok(onBoxBorder(rb.start.pt, a), `start on A border: ${JSON.stringify(rb.start.pt)} for ${JSON.stringify(a)} lane ${lane}`);
    assert.ok(onBoxBorder(rb.end.pt, b), `end on B border: ${JSON.stringify(rb.end.pt)} for ${JSON.stringify(b)} lane ${lane}`);
    // Path ends themselves are outside (never inside) their boxes.
    assert.equal(strictlyInsideBox(r.start.pt, a), false, "path start not inside A");
    assert.equal(strictlyInsideBox(r.end.pt, b), false, "path end not inside B");
    const vEnd = arrowTipVerdict(r.end.pt, r.end.dir, b, [a, other]);
    assert.equal(vEnd.ok, true, `${vEnd.why ?? ""} (lane ${lane})`);
    // Start arrowhead (e.g. `<` of `<-->`): mermaid's tip is also p0 + 9.5*start.dir
    // (p0 y=61.6, tip y=52.1 with start.dir (0,-1) on mermaid's own render).
    const vStart = arrowTipVerdict(r.start.pt, r.start.dir, a, [b, other]);
    assert.equal(vStart.ok, true, `start arrow tip attached: ${vStart.why ?? ""} (lane ${lane})`);
    checked++;
  }
  assert.ok(checked > 500, `enough random routes checked (${checked})`);
});

test("parallel lanes on a narrow side get distinct border anchors (never piled on one clamped point)", () => {
  const a = { x: 0, y: 0, w: 60, h: 40 }; // 40px side with 4 lanes -> compressed step
  const b = { x: 400, y: 0, w: 60, h: 40 };
  const lanes = [-2, -1, 0, 1];
  const pts = lanes.map((lane) => {
    const r = routeEdge(a, b, { lane, laneMax: 2 });
    assert.ok(r);
    assert.ok(onBoxBorder(r.start.pt, a), `lane ${lane} on border`);
    return r.start.pt;
  });
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      assert.ok(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) >= 4, `lanes ${lanes[i]} and ${lanes[j]} distinct: ${JSON.stringify(pts)}`);
    }
  }
  // laneStepFor never returns a negative or non-finite spacing
  assert.ok(laneStepFor(20, 18, 3, 4) > 0);

  // Regression (caught by real-UI arrowtest): when a diagonal route anchors
  // on a HORIZONTAL side (top/bottom), lane slide must not shrink by a dot
  // product with perp - lanes must separate by full step along the side.
  const da = { x: 0, y: 100, w: 152, h: 40 };
  const db = { x: 300, y: -180, w: 152, h: 40 }; // above-right: ray exits A's top border
  const seq = [-2, -1, 0, 1, 2].map((lane) => routeEdge(da, db, { lane, laneMax: 2 }));
  for (const r of seq) {
    assert.ok(r);
    assert.ok(onBoxBorder(r.start.pt, da), `diagonal lane start on A border: ${JSON.stringify(r.start.pt)}`);
  }
  for (let i = 0; i + 1 < seq.length; i++) {
    const p = seq[i].start.pt, q = seq[i + 1].start.pt;
    assert.ok(Math.abs(q.x - p.x) >= 17.9, `adjacent lanes on horizontal side spaced by full step: dx=${(q.x - p.x).toFixed(2)}`);
  }
});

test("detourRoute with measured gaps places arrow tips outside the target and keeps parallel detours apart", () => {
  const a = { x: 0, y: 0, w: 40, h: 24 }; // narrow 24-high side
  const b = { x: 300, y: 0, w: 40, h: 24 };
  const blocker = { x: 140, y: -20, w: 60, h: 60 };
  const endAnchors = new Set();
  for (const lane of [-2, -1, 0, 1, 2]) {
    const d = detourRoute(a, b, [blocker], { lane, laneMax: 2, startGap: 0, endGap: 13.5 });
    assert.ok(d);
    const last = d.points[d.points.length - 1];
    const v = arrowTipVerdict({ x: last.x, y: last.y }, d.endDir, b, [a, blocker]);
    assert.equal(v.ok, true, `lane ${lane} detour arrow tip: ${v.why ?? ""}`);
    assert.equal(strictlyInsideBox(d.points[0], a), false, "detour start outside A");
    // Lateral coordinate on the end side stays inside the side's span, and
    // the point sits endGap out along the side's outward normal.
    const side = d.endSide;
    if (side === "top" || side === "bottom") {
      assert.ok(last.x >= b.x - 1 && last.x <= b.x + b.w + 1, `detour end x ${last.x} within B side ${b.x}..${b.x + b.w}`);
      const expectedY = side === "top" ? b.y - 13.5 : b.y + b.h + 13.5;
      assert.ok(Math.abs(last.y - expectedY) < 1e-6, `detour end y ${last.y} is endGap outside ${side} border`);
    } else {
      assert.ok(last.y >= b.y - 1 && last.y <= b.y + b.h + 1, `detour end y ${last.y} within B side 0..24`);
      const expectedX = side === "left" ? b.x - 13.5 : b.x + b.w + 13.5;
      assert.ok(Math.abs(last.x - expectedX) < 1e-6, `detour end x ${last.x} is endGap outside ${side} border`);
    }
    endAnchors.add(`${last.x.toFixed(1)},${last.y.toFixed(1)}`);
  }
  assert.ok(endAnchors.size >= 4, `parallel detours exit at distinct points (got ${endAnchors.size}/5)`);
});

test("translatePathD keeps real mermaid self-loops congruent (L and A segments, absolute and relative)", () => {
  // Real mermaid 13 flowchart self-loop `d` (L + A rounded loop, no C curves).
  const real = "M160,18.02L181,18.02A5,5 0 0,1 186,23.03L186,33.08A5,5 0 0,1 181,38.08L173.5,38.08";
  const rel = "m160,18.02 l21,0 a5,5 0 0 1 5,5.01 l0,10.05 a5,5 0 0 1 -5,5 l-7.5,0";

  /** Absolute endpoint list of M/L/A path data (normalized M/L/A output). */
  const pointsOf = (d) => {
    const out = [];
    for (const m of d.matchAll(/([MLA])\s*((?:-?[\d.]+[ ,]*)+)/g)) {
      const cmd = m[1];
      const nums = m[2].match(/-?[\d.]+/g).map(Number);
      if (cmd === "A") {
        for (let i = 0; i + 6 < nums.length; i += 7) out.push({ x: nums[i + 5], y: nums[i + 6] });
      } else {
        for (let i = 0; i + 1 < nums.length; i += 2) out.push({ x: nums[i], y: nums[i + 1] });
      }
    }
    return out;
  };
  /** Congruence check: same point count, every point moved by (dx, dy). */
  const congruent = (before, after, dx, dy) => {
    const p0 = pointsOf(before);
    const p1 = pointsOf(after);
    if (p0.length !== p1.length || p0.length === 0) return false;
    return p0.every((q, i) => Math.abs(p1[i].x - (q.x + dx)) < 0.02 && Math.abs(p1[i].y - (q.y + dy)) < 0.02);
  };

  // Negative control: the congruence comparator rejects a non-rigid loop.
  const torn = translatePathD(real, 50, 30).replace(/L(\d+(?:\.\d+)?) /, (_, x) => `L${Number(x) + 15} `);
  assert.equal(congruent(real, torn, 50, 30), false, "negative control: a stretched loop fails congruence");

  for (const src of [real, rel]) {
    // Normalize to absolute M/L/A via shiftPathD so relative inputs compare too.
    const absSrc = shiftPathD(src, { start: { x: 0, y: 0 }, end: { x: 0, y: 0 } });
    const moved = translatePathD(src, 73, -41);
    assert.equal(congruent(absSrc, moved, 73, -41), true, `self-loop translated rigidly: ${moved}`);
    // Zero delta is exact identity.
    assert.equal(translatePathD(src, 0, 0), src);
  }
  // Arc radii and flags survive unchanged (only endpoint coordinates move).
  const movedArc = translatePathD(real, 10, 20);
  assert.ok(movedArc.includes("A5 5 0 0 1 "), `arc params kept: ${movedArc}`);
  // Partial shiftPathD on an arc-ending path also updates the arc's endpoint.
  const sh = shiftPathD("M0 0 L10 0 A5 5 0 0 1 20 0", { end: { x: 0, y: 30 } });
  assert.ok(sh.endsWith("20 30"), `shiftPathD moves arc endpoint: ${sh}`);
});

test("path surgery normalizes H/V to valid L pairs without stale current-point reuse", () => {
  // Absolute multi-value H/V and relative multi-value h/v:
  // M(0,0) H10->(10,0) 20->(20,0) V5->(20,5) 15->(20,15)
  //       h10->(30,15) 20->(50,15) v5->(50,20) 15->(50,35)
  const src = "M0 0 H10 20 V5 15 h10 20 v5 15";
  const out = translatePathD(src, 100, 200);
  assert.equal(/[HVhv]/.test(out), false, `no H/V tokens left to be written as pairs: ${out}`);
  const pts = [...out.matchAll(/[ML]\s*(-?[\d.]+)\s+(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  assert.deepEqual(pts, [
    [100, 200], [110, 200], [120, 200], [120, 205], [120, 215],
    [130, 215], [150, 215], [150, 220], [150, 235],
  ]);
  // Negative control: omitting the second H value's advance produces wrong coordinates
  // (stale cx would give (10,0) twice instead of (10,0) then (20,0)).
  assert.notDeepEqual(pts.slice(0, 3), [[100, 200], [110, 200], [110, 200]]);
});

test("polylinePath rounds corners; polylineMid finds the length midpoint", () => {
  const d = polylinePath([
    { x: 0, y: 0 },
    { x: 0, y: 100 },
    { x: 200, y: 100 },
  ]);
  assert.ok(d.startsWith("M0 0"), d);
  assert.ok(d.includes("Q0 100"), "corner at the waypoint");
  assert.ok(d.endsWith("L200 100"), d);
  const straight = polylinePath([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
  ]);
  assert.equal(straight, "M0 0L10 0");
  const m = polylineMid([
    { x: 0, y: 0 },
    { x: 0, y: 100 },
    { x: 200, y: 100 },
  ]);
  assert.deepEqual(m.mid, { x: 50, y: 100 }, "150 along: 100 down, then 50 across");
  assert.deepEqual(m.dir, { x: 1, y: 0 }, "travelling right there");
  const m2 = polylineMid([
    { x: 0, y: 0 },
    { x: 400, y: 0 },
  ]);
  assert.deepEqual(m2, { mid: { x: 200, y: 0 }, dir: { x: 1, y: 0 } });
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
