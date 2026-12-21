// Block diagrams: mermaid's lexer treats line breaks as blanks - blocks
// fill the grid in declaration order and wrap at `columns n` (absent or
// `auto` = one row), and a repeat of an id MERGES into its block. Every
// document here round-trips stably and - through stock mermaid 13 - draws
// identically, markup included; nothing in the corpus is left verbatim
// except the documents that say so. The shape wrappers, link tokens and
// quoted labels are mermaid's own grammar, kept as written.

import { test } from "node:test";
import assert from "node:assert/strict";
import mermaid from "mermaid";
import { compare, renderNormalized } from "./render.mjs";
import { applyOp, blockStatements, parseDiagram, serializeDiagram, DIAGRAM_TYPES } from "../.gate/engine.mjs";

mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { useMaxWidth: false } });

const DOCS = {
  template: DIAGRAM_TYPES.find((t) => t.type === "block").template,
  "every shape": "block-beta\n    a[\"Sq\"]\n    b(\"Ro\")\n    c((\"Ci\"))\n    d[[\"Sub\"]]\n    e))\"Bang\"((\n    f)\"Cloud\"(\n    g(((\"Double\")))\n    h{{\"Hex\"}}\n    i{\"Dia\"}\n    j([\"Stad\"])\n    k[(\"Cyl\")]\n    l[/\"Lr\"/]\n    m[\\\"Ll\"\\]\n    n[/\"T\"\\]\n    o[\\\"IT\"/]\n    p-)\"Rli\"(-\n    q(-\"Ra\"-)\n    r<[\"Ba\"]>(down)\n    s:2\n    t[\"Span\"]:3",
  "links and chains": "block-beta\n    a --> b\n    b --- c\n    c -.- d\n    d ==> e\n    e --o f\n    f --x g\n    g <--> h\n    a -- \"one\" --> b\n    b <-- \"two\" --> c\n    a --> b --> c",
  "columns, spans and spaces": "block-beta\n    columns 3\n    a:2 b\n    space:2 c\n    space\n    d e\n    f",
  "columns auto": "block-beta\n    columns auto\n    a b c",
  composites: "block-beta\n    columns 4\n    block:grp[\"Group\"]:2\n        a b\n        block:inner\n            c\n        end\n    end\n    block\n        d\n    end\n    e\n    block:tail --> e\n        f\n    end",
  "merges keep the statements": "block-beta\n    a[\"One\"]\n    b --> a((\"Two\"))\n    a\n    c --> a",
  "classes and styles": "block-beta\n    class  a,b  big\n    classDef big fill:#f00,stroke:#00f\n    style  a  fill:#0f0\n    a b c",
  "statements share lines": "block-beta\n    a b --> c d\n    columns 2\n    space:2 e",
  "keywords that are ids": "block-beta\n    columns\n    class[\"C\"]\n    style(\"S\")\n    classDef[[\"Cd\"]]\n    accTitle{\"At\"}",
};

/** Documents mermaid rejects, or lines the engine keeps as written: still
 *  stable, and the text is not rewritten around them. */
const KEPT = {
  "span before the label": "block-beta\n    a:2[\"L\"] b",
  "an anonymous composite with an edge": "block-beta\n    block --> x\n    a\n    end",
  "a reserved keyword line": "block-beta\n    linkStyle 0 stroke:#f00\n    a",
  "an unclosed composite": "block-beta\n    block:grp\n        a",
  "a comment on a statement": "block-beta\n    a[\"x\"] %% note",
  "a stray end": "block-beta\n    a\n    end",
  "columns with more after it": "block-beta\n    columns 2 extra\n    a",
  "a span past the first block": "block-beta\n    a --> b:2",
  "a class list with blanks around its commas": "block-beta\n    class a , b big\n    classDef big fill:#f00\n    a\n    b",
};
const slug = (s) => s.replace(/[^\w-]/g, "-");

/** Points of an SVG path `d` (M/L/H/V absolute, all this renderer draws). */
function pointsOfD(d) {
  const pts = [];
  for (const m of d.matchAll(/([MLHV])\s*(-?[\d.]+)(?:[ ,]+(-?[\d.]+))?/g)) {
    const [, cmd, a, b] = m;
    if (cmd === "H") pts.push([Number(a), pts.length ? pts[pts.length - 1][1] : 0]);
    else if (cmd === "V") pts.push([pts.length ? pts[pts.length - 1][0] : 0, Number(a)]);
    else pts.push([Number(a), Number(b)]);
  }
  return pts;
}

/**
 * The drawn attachment facts of a block render: every node's box (from its
 * `block:<id>` group) and every edge's geometry (its `edge:<a>-><b>` path
 * plus the arrowhead/circle/cross that follows it).
 */
function blockAttachment(svg) {
  const nodes = new Map();
  const edges = [];
  let curNode = null;
  let curEdge = null;
  const union = (b, x, y, w, h) => ({
    x: Math.min(b.x, x),
    y: Math.min(b.y, y),
    w: Math.max(b.x + b.w, x + w) - Math.min(b.x, x),
    h: Math.max(b.y + b.h, y + h) - Math.min(b.y, y),
  });
  for (const m of svg.matchAll(/<(?:g|path|circle|rect|ellipse|polygon)\b[^>]*>/g)) {
    const tag = m[0];
    const ast = /data-ast="([^"]*)"/.exec(tag);
    if (ast && ast[1].startsWith("block:")) {
      const tr = /transform="translate\(([\d.-]+)[, ]+([\d.-]+)\)"/.exec(tag);
      curNode = {
        id: ast[1].slice(6).replace(/[@#]\d+$/, ""),
        tx: tr ? Number(tr[1]) : 0,
        ty: tr ? Number(tr[2]) : 0,
        box: null,
      };
      curEdge = null;
      continue;
    }
    if (ast && ast[1].startsWith("edge:")) {
      const d = /\sd="([^"]*)"/.exec(tag);
      const pair = ast[1].slice(5).replace(/[@#]\d+$/, "").replace(/&gt;/g, ">");
      curEdge = { pair, points: d ? pointsOfD(d[1]) : [] };
      edges.push(curEdge);
      curNode = null;
      continue;
    }
    if (curNode && !curEdge) {
      // the node's shape (rect, circle, polygon or path): its extent is the
      // block's box in the node group's local coordinates
      let box = null;
      const num = (re) => {
        const hit = re.exec(tag);
        return hit ? Number(hit[1]) : null;
      };
      if (tag.startsWith("<rect")) {
        const x = num(/\sx="([^"]*)"/) ?? 0;
        const y = num(/\sy="([^"]*)"/) ?? 0;
        box = { x, y, w: num(/width="([^"]*)"/) ?? 0, h: num(/height="([^"]*)"/) ?? 0 };
      } else if (tag.startsWith("<circle")) {
        const cx = num(/\scx="([^"]*)"/) ?? 0;
        const cy = num(/\scy="([^"]*)"/) ?? 0;
        const r = num(/\sr="([^"]*)"/) ?? 0;
        box = { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r };
      } else if (tag.startsWith("<ellipse")) {
        const cx = num(/\scx="([^"]*)"/) ?? 0;
        const cy = num(/\scy="([^"]*)"/) ?? 0;
        const rx = num(/\srx="([^"]*)"/) ?? 0;
        const ry = num(/\sry="([^"]*)"/) ?? 0;
        box = { x: cx - rx, y: cy - ry, w: 2 * rx, h: 2 * ry };
      } else if (tag.startsWith("<polygon")) {
        const pts = (/\spoints="([^"]*)"/.exec(tag)?.[1] ?? "")
          .split(/[\s,]+/)
          .map(Number)
          .filter((n) => Number.isFinite(n));
        const xs = pts.filter((_, i) => i % 2 === 0);
        const ys = pts.filter((_, i) => i % 2 === 1);
        if (xs.length > 0) {
          box = {
            x: Math.min(...xs),
            y: Math.min(...ys),
            w: Math.max(...xs) - Math.min(...xs),
            h: Math.max(...ys) - Math.min(...ys),
          };
        }
      } else if (tag.startsWith("<path")) {
        const d = /\sd="([^"]*)"/.exec(tag);
        const pts = d ? pointsOfD(d[1]) : [];
        if (pts.length > 0) {
          const xs = pts.map((p) => p[0]);
          const ys = pts.map((p) => p[1]);
          box = {
            x: Math.min(...xs),
            y: Math.min(...ys),
            w: Math.max(...xs) - Math.min(...xs),
            h: Math.max(...ys) - Math.min(...ys),
          };
        }
      }
      if (box && (box.w > 0 || box.h > 0)) {
        curNode.box = curNode.box ? union(curNode.box, box.x, box.y, box.w, box.h) : box;
        nodes.set(curNode.id, {
          x: curNode.tx + curNode.box.x,
          y: curNode.ty + curNode.box.y,
          w: curNode.box.w,
          h: curNode.box.h,
        });
      }
      continue;
    }
    if (curEdge && (tag.startsWith("<path") || tag.startsWith("<circle"))) {
      const d = /\sd="([^"]*)"/.exec(tag);
      const cx = /\scx="([^"]*)"/.exec(tag);
      const cy = /\scy="([^"]*)"/.exec(tag);
      if (d) curEdge.points.push(...pointsOfD(d[1]));
      else if (cx && cy) curEdge.points.push([Number(cx[1]), Number(cy[1])]);
    }
  }
  return { nodes, edges };
}

const distToBox = (p, b) => {
  const dx = Math.max(b.x - p[0], 0, p[0] - (b.x + b.w));
  const dy = Math.max(b.y - p[1], 0, p[1] - (b.y + b.h));
  return Math.hypot(dx, dy);
};

/** Assert the drawn geometry of `edge` attaches to the boxes its ast
 *  names: its start side touches `from`, its end side touches `to`, and
 *  neither end is closer to any other block. */
function assertAttached(att, edge, tol, label) {
  const pair = edge.pair;
  const [from, to] = [pair.slice(0, pair.indexOf("->")), pair.slice(pair.indexOf("->") + 2)];
  const a = att.nodes.get(from);
  const b = att.nodes.get(to);
  assert.ok(a && b, `${label}: both blocks of ${pair} are drawn`);
  assert.ok(edge.points.length > 0, `${label}: ${pair} has geometry`);
  const ca = [a.x + a.w / 2, a.y + a.h / 2];
  const cb = [b.x + b.w / 2, b.y + b.h / 2];
  const t = [cb[0] - ca[0], cb[1] - ca[1]];
  const proj = (p) => (p[0] - ca[0]) * t[0] + (p[1] - ca[1]) * t[1];
  const sorted = [...edge.points].sort((p, q) => proj(p) - proj(q));
  const near = sorted[0];
  const far = sorted[sorted.length - 1];
  assert.ok(distToBox(near, a) <= tol, `${label}: ${pair} starts on ${from}'s box`, `${JSON.stringify(near)} vs ${JSON.stringify(a)}`);
  assert.ok(distToBox(far, b) <= tol, `${label}: ${pair} ends on ${to}'s box`, `${JSON.stringify(far)} vs ${JSON.stringify(b)}`);
  for (const [id, box] of att.nodes) {
    if (id === from || id === to) continue;
    assert.ok(
      distToBox(far, box) + 0.001 >= distToBox(far, b),
      `${label}: ${pair}'s end is not closer to ${id} than to ${to}`,
      `${JSON.stringify(far)}`,
    );
    assert.ok(
      distToBox(near, box) + 0.001 >= distToBox(near, a),
      `${label}: ${pair}'s start is not closer to ${id} than to ${from}`,
      `${JSON.stringify(near)}`,
    );
  }
}

test("every drawn edge attaches to the boxes its ast names", async () => {
  for (const [name, text] of Object.entries(DOCS)) {
    const { text: ours, doc } = stable(text);
    const r = await renderNormalized(`ba-${slug(name)}`, ours);
    const att = blockAttachment(r.svg);
    // every drawn edge lands on the boxes it names
    for (const e of att.edges) assertAttached(att, e, 8, name);
    // every edge the model holds is drawn between its blocks
    const modelPairs = [];
    for (const s of blockStatements(doc.model.items)) {
      if (s.kind !== "chain") continue;
      let from = s.first.id;
      for (const l of s.links) {
        modelPairs.push(`${from}->${l.node.id}`);
        from = l.node.id;
      }
    }
    const drawnCounts = new Map();
    for (const e of att.edges) drawnCounts.set(e.pair, (drawnCounts.get(e.pair) ?? 0) + 1);
    for (const pair of modelPairs) {
      assert.ok((drawnCounts.get(pair) ?? 0) > 0, `${name}: the model's edge ${pair} is drawn`);
    }
  }
});

function stable(text) {
  const p1 = parseDiagram(text);
  assert.equal(p1.ok, true, `parse failed: ${p1.ok ? "" : p1.error.message}`);
  const t1 = serializeDiagram(p1.doc);
  const p2 = parseDiagram(t1);
  assert.equal(p2.ok, true, `re-parse failed: ${p2.ok ? "" : p2.error.message}`);
  assert.equal(serializeDiagram(p2.doc), t1, "round trip is stable");
  return { doc: p1.doc, text: t1 };
}

/** Every raw statement of a model, composites' items included. */
function rawsOf(items) {
  return items.flatMap((s) =>
    s.kind === "raw" ? [s] : s.kind === "composite" ? rawsOf(s.items) : [],
  );
}

for (const [name, text] of Object.entries(DOCS)) {
  test(`block round trip renders identically: ${name}`, async () => {
    const { doc, text: ours } = stable(text);
    // a line kept verbatim would pass this comparison without proving
    // anything about the model: the corpus must be fully structured
    assert.deepEqual(rawsOf(doc.model.items), [], `${name}: statements the engine did not structure`);
    const a = await renderNormalized(`bl-${slug(name)}`, text);
    const a2 = await renderNormalized(`bl2-${slug(name)}`, text);
    const b = await renderNormalized(`blb-${slug(name)}`, ours);
    const verdict = compare(a.svg, a2.svg, b.svg);
    assert.equal(verdict, "identical", `${name}: the engine's text renders differently - ${verdict}`);
    assert.deepEqual(b.warnings, a.warnings, `${name}: warning set changed`);
  });
}

test("a block mermaid rejects, or a line kept as written, round-trips stably and verbatim", () => {
  for (const [name, text] of Object.entries(KEPT)) {
    const p1 = parseDiagram(text);
    assert.equal(p1.ok, true, `${name} parses`);
    const t1 = serializeDiagram(p1.doc);
    const p2 = parseDiagram(t1);
    assert.equal(p2.ok, true, `${name} re-parses`);
    assert.equal(serializeDiagram(p2.doc), t1, `${name}: stable`);
    assert.equal(t1, text.replace(/\n$/, ""), `${name}: the text was rewritten`);
  }
  const written = (name) => serializeDiagram(parseDiagram(KEPT[name]).doc);
  // an unclosed composite gains no `end` around mermaid's error
  assert.equal(written("an unclosed composite").match(/\bend\b/g), null, "no end was added");
  // a comment on a statement stays with it (mermaid cuts it before lexing)
  assert.ok(written("a comment on a statement").includes('a["x"] %% note'), "the comment stays");
  const parsed = parseDiagram(KEPT["a comment on a statement"]).doc;
  assert.deepEqual(parsed.model.items.map((s) => s.kind), ["raw"]);
});

test("the keys are positions in the document, and the order is the drawing", () => {
  const doc = stable("block-beta\n    columns 2\n    a --> b -- \"x\" --> c\n    space:3\n    block:g\n        d\n    end").doc;
  const m = doc.model;
  assert.deepEqual(
    m.items.map((s) => (s.kind === "chain" ? `ch:${s.key} ${s.first.id}` : s.kind === "space" ? `sp:${s.key}` : s.kind === "composite" ? `c:${s.key} ${s.id}` : s.kind)),
    ["columns", "ch:ch1 a", "sp:sp1", "c:c1 g"],
    "statements in document order",
  );
  const chain = m.items.find((s) => s.kind === "chain");
  assert.deepEqual(chain.links.map((l) => `${l.key} ${l.node.id}`), ["e1 b", "e2 c"], "edges numbered along the chain");
});

test("block ops: add, rename and delete", () => {
  const base = "block-beta\n    columns 2\n    a[\"A\"] --> b -- \"x\" --> c\n    block:g\n        d e\n    end\n    f";
  const after = (...ops) => {
    let doc = parseDiagram(base).doc;
    for (const op of ops) doc = applyOp(doc, op);
    const text = serializeDiagram(doc);
    assert.equal(serializeDiagram(parseDiagram(text).doc), text, "stable");
    return text;
  };
  // adds: a block, into a composite; a labelled edge; a composite
  assert.ok(after({ op: "addBlock", label: "New" }).endsWith("    block1[\"New\"]"), "block added");
  assert.ok(after({ op: "addBlock", label: "In", into: "c1" }).includes("        block1[\"In\"]"), "added into the composite");
  assert.ok(after({ op: "addBlockEdge", from: "f", to: "a", label: "back" }).endsWith("    f -- \"back\" --> a"), "edge added");
  assert.ok(after({ op: "addBlockEdge", from: "f", to: "a" }).endsWith("    f --> a"), "unlabelled edge added");
  assert.ok(after({ op: "addComposite" }).endsWith("    block:group1\n    end"), "composite added");
  // renames: a label is a quoted string, so a label that would need a
  // quote is refused; a bare id grows the square wrapper
  assert.ok(after({ op: "rename", key: "b", label: "Bee" }).includes("b[\"Bee\"]"), "block renamed");
  assert.ok(after({ op: "rename", key: "e1", label: "goes" }).includes("a[\"A\"] -- \"goes\" --> b"), "edge renamed");
  assert.ok(after({ op: "rename", key: "c1", label: "Group" }).includes("block:g[\"Group\"]"), "composite renamed");
  assert.equal(after({ op: "rename", key: "b", label: "x\"y" }).includes("x\"y"), false, "a label with a quote is refused");
  assert.equal(after({ op: "rename", key: "b", label: "  " }).includes("[\"Bee\"]"), false, "an emptied label is refused");
  // deletes split the chain at the gap - never invent an edge
  assert.equal(after({ op: "delete", key: "b" }), "block-beta\n    columns 2\n    a[\"A\"]\n    c\n    block:g\n        d\n        e\n    end\n    f", "the block goes with its edges");
  assert.equal(after({ op: "delete", key: "e1" }), "block-beta\n    columns 2\n    a[\"A\"]\n    b -- \"x\" --> c\n    block:g\n        d\n        e\n    end\n    f", "the edge goes, its blocks stay");
  assert.equal(after({ op: "delete", key: "e2" }), "block-beta\n    columns 2\n    a[\"A\"] --> b\n    c\n    block:g\n        d\n        e\n    end\n    f", "the labelled edge goes");
  assert.equal(after({ op: "delete", key: "c1" }), "block-beta\n    columns 2\n    a[\"A\"] --> b -- \"x\" --> c\n    f", "the composite goes with its items");
  assert.equal(after({ op: "delete", key: "nope" }), serializeDiagram(parseDiagram(base).doc), "an unknown key changes nothing");
});

test("block ops: spans, shapes, spaces and link tokens", () => {
  const base = "block-beta\n    columns 3\n    a\n    b\n    c";
  const after = (...ops) => {
    let doc = parseDiagram(base).doc;
    for (const op of ops) doc = applyOp(doc, op);
    const text = serializeDiagram(doc);
    assert.equal(serializeDiagram(parseDiagram(text).doc), text, "stable");
    return text;
  };
  assert.equal(after({ op: "addSpace", span: 2 }), "block-beta\n    columns 3\n    a\n    b\n    c\n    space:2", "a space cell");
  assert.equal(after({ op: "setBlockSpan", key: "b", span: 3 }), "block-beta\n    columns 3\n    a\n    b:3\n    c", "a span");
  assert.equal(after({ op: "setBlockSpan", key: "b", span: 1 }), "block-beta\n    columns 3\n    a\n    b\n    c", "span 1 is one cell: nothing written");
  assert.equal(after({ op: "setBlockWrap", key: "b", wrap: "Circle" }), "block-beta\n    columns 3\n    a\n    b((\"b\"))\n    c", "a shape wraps the id as its text");
  assert.equal(
    after({ op: "setBlockWrap", key: "a", wrap: "Block Arrow" }),
    "block-beta\n    columns 3\n    a<[\"a\"]>(down)\n    b\n    c",
    "a block arrow keeps its directions",
  );
  assert.equal(after({ op: "setBlockWrap", key: "b", wrap: "No such shape" }), after(), "an unknown shape changes nothing");
  assert.equal(
    after({ op: "rename", key: "a", label: "See" }, { op: "setBlockWrap", key: "a", wrap: "Stadium" }),
    "block-beta\n    columns 3\n    a([\"See\"])\n    b\n    c",
    "the label survives a shape change",
  );
  const chain = "block-beta\n    a --> b";
  let doc = parseDiagram(chain).doc;
  doc = applyOp(doc, { op: "setBlockLink", key: "e1", link: "-.-" });
  assert.equal(serializeDiagram(doc), "block-beta\n    a -.- b", "a link token");
  doc = applyOp(doc, { op: "setBlockLink", key: "e1", link: "not a link" });
  assert.equal(serializeDiagram(doc), "block-beta\n    a -.- b", "a token mermaid would not lex is refused");
  // a span goes only on a statement's first block (mermaid rejects `a --> b:2`)
  doc = applyOp(doc, { op: "setBlockSpan", key: "b", span: 2 });
  assert.equal(serializeDiagram(doc), "block-beta\n    a -.- b", "a span on a link's end is refused");
  doc = applyOp(doc, { op: "setBlockSpan", key: "a", span: 2 });
  assert.equal(serializeDiagram(doc), "block-beta\n    a:2 -.- b", "a span on the first block is written");
});

test("a cell move reorders the statements and keeps every edge", async () => {
  const after = (base, ...ops) => {
    let doc = parseDiagram(base).doc;
    for (const op of ops) doc = applyOp(doc, op);
    const text = serializeDiagram(doc);
    assert.equal(serializeDiagram(parseDiagram(text).doc), text, "stable");
    return text;
  };
  // a solo statement is exactly its cell
  const grid = "block-beta\n    columns 3\n    a\n    b\n    c\n    d\n    e\n    f";
  assert.equal(after(grid, { op: "moveBlock", key: "a", after: "f" }), "block-beta\n    columns 3\n    b\n    c\n    d\n    e\n    f\n    a", "to the end");
  assert.equal(after(grid, { op: "moveBlock", key: "c", before: "a" }), "block-beta\n    columns 3\n    c\n    a\n    b\n    d\n    e\n    f", "to the front");
  // a chain SPLITs at the moved block: only its cell moves, the links
  // follow as their own statements (a repeat mention takes no cell)
  const chain = "block-beta\n    columns 2\n    a --> b --> c\n    d";
  assert.equal(
    after(chain, { op: "moveBlock", key: "b", before: "d" }),
    "block-beta\n    columns 2\n    a\n    c\n    b\n    a --> b\n    b --> c\n    d",
    "the middle block moves alone",
  );
  assert.equal(
    after(chain, { op: "moveBlock", key: "a", after: "d" }),
    "block-beta\n    columns 2\n    b --> c\n    d\n    a\n    a --> b",
    "the first block moves alone",
  );
  // a block beside one of its own statement's blocks is not addressable
  assert.equal(after(chain, { op: "moveBlock", key: "c", before: "a" }), chain.replace(/\n$/, ""), "within one statement the order stands");
  // across levels: dropping beside a block inside a composite moves in
  const nested = "block-beta\n    block:g\n        x\n        y\n    end\n    z";
  assert.equal(
    after(nested, { op: "moveBlock", key: "z", before: "x" }),
    "block-beta\n    block:g\n        z\n        x\n        y\n    end",
    "into the composite",
  );
  // the moved grid draws like the document it became (through mermaid)
  const moved = after(chain, { op: "moveBlock", key: "b", before: "d" });
  const a = await renderNormalized("bl-move-a", moved);
  const b = await renderNormalized("bl-move-b", "block-beta\n    columns 2\n    a\n    c\n    b\n    a --> b\n    b --> c\n    d");
  assert.equal(compare(a.svg, a.svg, b.svg), "identical");
  // and every edge still attaches to the boxes it names - a cell move
  // moves the block, never the arrowheads off their boxes
  const att = blockAttachment(a.svg);
  for (const e of att.edges) assertAttached(att, e, 8, "moved");
});

test("an edited block draws like the document it became (through mermaid)", async () => {
  let doc = parseDiagram("block-beta\n    a\n    b --> a\n").doc;
  doc = applyOp(doc, { op: "addBlock", label: "See" });
  doc = applyOp(doc, { op: "rename", key: "a", label: "First" });
  doc = applyOp(doc, { op: "addBlockEdge", from: "b", to: "block1", label: "to" });
  const text = serializeDiagram(doc);
  const handWritten = "block-beta\n    a[\"First\"]\n    b --> a\n    block1[\"See\"]\n    b -- \"to\" --> block1";
  assert.equal(text, handWritten);
  const a = await renderNormalized("bl-edit-a", handWritten);
  const b = await renderNormalized("bl-edit-b", text);
  assert.equal(compare(a.svg, a.svg, b.svg), "identical");
});
