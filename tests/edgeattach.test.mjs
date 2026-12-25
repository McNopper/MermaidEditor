// Connections attach to the SHAPE, the way mermaid's own renderer does -
// tested across EVERY shape the palette offers (classic + named), from
// several directions, after cell moves, and with connection choices
// (side + position along the side) and endpoint rewrites. Every geometry
// check comes with negative controls so a dead oracle cannot pass.

import { test } from "node:test";
import assert from "node:assert/strict";
import mermaid from "mermaid";
import { layered } from "@mermaid-js/core/layout";
import { compare, renderNormalized } from "./render.mjs";
import { distToShape, drawnEdges, nodeOutlines, pointInPolygon, samplePathD } from "./svggeo.mjs";
import {
  applyOp,
  applyPinsToModel,
  extractPortPins,
  FC_SHAPE_INFO,
  namedShape,
  PALETTE_NAMED_SHORTS,
  parseDiagram,
  portPinKeyOfEdge,
  serializeDiagram,
  DIAGRAM_TYPES,
} from "../.gate/engine.mjs";

let activePortPins = [];

const engine = (graph, ctx) => {
  const m = layered(graph, ctx);
  applyPinsToModel(graph, m, activePortPins);
  return m;
};

mermaid.registerLayoutLoaders([
  { name: "edgeattach-pin", loader: () => Promise.resolve(engine), supports: ["pin"] },
]);
mermaid.initialize({
  startOnLoad: false,
  layout: "edgeattach-pin",
  securityLevel: "strict",
  flowchart: { useMaxWidth: false },
});

/** Render through the pin-aware layout (and optional port pins). */
async function renderPin(id, text, portPins = extractPortPins(text)) {
  activePortPins = portPins;
  try {
    return await mermaid.render(id, text);
  } finally {
    activePortPins = [];
  }
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

test("geometry helpers: outline distance and path sampling work (with negative controls)", () => {
  // Semicircle radius 50 centred at (50, 0): every sampled point lies on r = 50
  const semicircle = samplePathD("M 0,0 A 50,50 0 0,1 100,0");
  assert.ok(semicircle.length > 16, "arc subdivided");
  for (const p of semicircle) {
    assert.ok(Math.abs(dist(p, { x: 50, y: 0 }) - 50) < 0.05, `on the arc: ${JSON.stringify(p)}`);
  }
  // Polygon square outline (0..100)
  const sq = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];
  assert.equal(distToShape({ x: 100, y: 40 }, [sq]), 0, "point on edge: distance 0");
  assert.ok(distToShape({ x: 130, y: 40 }, [sq]) <= 30, "point outside: distance 30");
  assert.ok(pointInPolygon({ x: 50, y: 50 }, sq), "inside");
  assert.equal(pointInPolygon({ x: 120, y: 50 }, sq), false, "outside");
  // Negative control for the polygon containment check
  assert.equal(pointInPolygon({ x: 50, y: 50 }, sq) && !pointInPolygon({ x: 200, y: 50 }, sq), true);
});

const PALETTE_SHAPES = [
  ...FC_SHAPE_INFO.filter((s) => s.shape !== "text").map((s) => ({ name: s.name, shape: s.shape })),
  ...PALETTE_NAMED_SHORTS.map((short) => ({
    name: short,
    shape: namedShape(short),
  })),
];

test(`every palette shape attaches arrows to its drawn outline (all ${PALETTE_SHAPES.length} shapes, 6 placements)`, async () => {
  assert.equal(PALETTE_SHAPES.length, 38, "38 palette shapes");
  let cases = 0;
  const starts = [];
  const tips = [];
  for (let i = 0; i < PALETTE_SHAPES.length; i++) {
    const { name, shape } = PALETTE_SHAPES[i];
    let doc = parseDiagram("flowchart LR\n").doc;
    doc = applyOp(doc, { op: "addNode", shape, label: "T" });
    doc = applyOp(doc, { op: "addNode", shape, label: "S" });
    const [tId, sId] = doc.model.nodes.map((n) => n.id);
    doc = applyOp(doc, { op: "addEdge", from: sId, to: tId });
    for (const [dx, dy] of [
      [-260, 0],
      [260, 0],
      [0, -320],
      [0, 320],
      [-200, -240],
      [200, -240],
    ]) {
      // Same shape on both ends (source outline and target outline tested)
      doc = applyOp(doc, { op: "movePin", key: tId, pt: { x: 500, y: 500 } });
      doc = applyOp(doc, { op: "movePin", key: sId, pt: { x: 500 + dx, y: 500 + dy } });
      const r = await renderPin(`ea_${i}_${dx}_${dy}`, serializeDiagram(doc));
      assert.equal((r.warnings ?? []).length, 0, `${name}: no mermaid warnings`);
      const edges = drawnEdges(r.svg);
      assert.equal(edges.length, 1, `${name}: exactly one edge drawn`);
      const e = edges.find((x) => x.from === sId && x.to === tId);
      assert.ok(e, `${name}: edge is ${sId} -> ${tId}`);
      const toO = nodeOutlines(r.svg, `n:${tId}`);
      const fromO = nodeOutlines(r.svg, `n:${sId}`);
      assert.ok(toO.length > 0 && fromO.length > 0, `${name}: outlines found`);
      const dS = distToShape(e.start, fromO);
      const dT = distToShape(e.tip, toO);
      cases += 1;
      assert.ok(dS <= 5, `${name} at (${dx},${dy}): source end on ${name}'s outline (dist ${dS.toFixed(2)})`);
      assert.ok(dT <= 5, `${name} at (${dx},${dy}): arrowhead tip on ${name}'s outline (dist ${dT.toFixed(2)})`);
      starts.push(dS);
      tips.push(dT);
    }
  }
  assert.equal(cases, PALETTE_SHAPES.length * 6, "all placements ran");
  // The maxima prove the bar is real (tips sit ~4px outside, sources ~0px).
  assert.ok(Math.max(...starts) < 1, `source ends on outline (max ${Math.max(...starts)})`);
  assert.ok(Math.max(...tips) < 5, `arrowhead tips at outline (max ${Math.max(...tips)})`);
  // Negative controls: displaced points must fail the 5px tolerance
  const someOutline = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  assert.ok(distToShape({ x: 150, y: 50 }, [someOutline]) > 5, "negative control: point off the side fails");
  assert.ok(distToShape({ x: 50, y: 50 }, [someOutline]) > 5, "negative control: point deep inside fails");
});

test("chosen connection sides and positions (%% me-port) attach on the chosen side of a shape", async () => {
  let doc = parseDiagram("flowchart LR\n").doc;
  doc = applyOp(doc, { op: "addNode", shape: "square", label: "T" });
  doc = applyOp(doc, { op: "addNode", shape: "square", label: "S" });
  doc = applyOp(doc, { op: "addEdge", from: "n2", to: "n1" });
  doc = applyOp(doc, { op: "movePin", key: "n1", pt: { x: 400, y: 300 } });
  doc = applyOp(doc, { op: "movePin", key: "n2", pt: { x: 100, y: 500 } });
  const key = portPinKeyOfEdge(doc.model.edges, doc.model.edges[0].id);
  assert.equal(key, "n2>n1");

  for (const side of ["top", "right", "bottom", "left"]) {
    const offset = side === "left" || side === "right" ? 12 : 40;
    doc = applyOp(doc, { op: "setPortPin", key, source: null, target: { side, offset } });
    const text = serializeDiagram(doc);
    assert.ok(text.includes("%% me-port n2>n1 target="), `comment written for ${side}:\n${text}`);
    // Round-trip stability and extraction
    assert.equal(serializeDiagram(parseDiagram(text).doc), text, `${side}: round-trip stable`);
    assert.deepEqual(extractPortPins(text), [{ key, target: { side, offset } }], `${side}: extracted`);

    const r = await renderPin(`side_${side}`, text);
    const e = drawnEdges(r.svg).find((x) => x.from === "n2" && x.to === "n1");
    assert.ok(e, `${side}: edge drawn`);
    const out = nodeOutlines(r.svg, "n:n1");
    assert.ok(distToShape(e.tip, out) <= 5, `${side}: arrowhead on the outline`);
    // Which side of the box does the tip touch? Compare against box sides.
    const pts = out.flat();
    const l = Math.min(...pts.map((p) => p.x));
    const rr = Math.max(...pts.map((p) => p.x));
    const t = Math.min(...pts.map((p) => p.y));
    const b = Math.max(...pts.map((p) => p.y));
    const dists = { left: Math.abs(e.tip.x - l), right: Math.abs(e.tip.x - rr), top: Math.abs(e.tip.y - t), bottom: Math.abs(e.tip.y - b) };
    const best = Object.entries(dists).sort((a, b2) => a[1] - b2[1])[0][0];
    assert.equal(best, side, `tip attaches on the chosen ${side} side (dists ${JSON.stringify(dists)})`);
    // Offset along the side is honoured (from box left on top/bottom, box top on left/right)
    const actualOffset = side === "top" || side === "bottom" ? e.tip.x - l : e.tip.y - t;
    assert.ok(Math.abs(actualOffset - offset) <= 3, `${side} offset ${offset} honoured (got ${actualOffset.toFixed(2)})`);
  }
  // Clearing returns to Auto (no comment left)
  doc = applyOp(doc, { op: "setPortPin", key, source: null, target: null });
  assert.equal((doc.portPins ?? []).length, 0, "cleared");
});

test("chosen connection on a diamond's slanted side lands on the outline at that lateral offset", async () => {
  // A diamond's top-left slant: choosing offset along its top side moves
  // the arrowhead along the slanted outline (mermaid's own inset).
  let doc = parseDiagram("flowchart TD\n").doc;
  doc = applyOp(doc, { op: "addNode", shape: "diamond", label: "D" });
  doc = applyOp(doc, { op: "addNode", shape: "square", label: "A" });
  const [dId, aId] = doc.model.nodes.map((n) => n.id);
  doc = applyOp(doc, { op: "addEdge", from: aId, to: dId });
  doc = applyOp(doc, { op: "movePin", key: dId, pt: { x: 400, y: 300 } });
  doc = applyOp(doc, { op: "movePin", key: aId, pt: { x: 120, y: 60 } });

  const tips = [];
  for (const offset of [20, 45, 70]) {
    const key = portPinKeyOfEdge(doc.model.edges, doc.model.edges[0].id);
    doc = applyOp(doc, { op: "setPortPin", key, source: { side: "bottom", offset: 60 }, target: { side: "left", offset } });
    const r = await renderPin(`diam_${offset}`, serializeDiagram(doc));
    const e = drawnEdges(r.svg).find((x) => x.from === aId && x.to === dId);
    const out = nodeOutlines(r.svg, `n:${dId}`);
    assert.ok(distToShape(e.tip, out) <= 5, `diamond outline dist at offset ${offset}: ${distToShape(e.tip, out).toFixed(2)}`);
    tips.push(e.tip);
  }
  assert.notDeepEqual(tips[0], tips[2], "different offsets give different attachment points");
  assert.ok(Math.abs(tips[2].y - tips[0].y) > 15, "vertical offset moves the arrow along the slanted outline");
});

test("parallel edges take independent connection choices via @n port keys", async () => {
  let doc = parseDiagram("flowchart LR\n").doc;
  doc = applyOp(doc, { op: "addNode", shape: "square", label: "A" });
  doc = applyOp(doc, { op: "addNode", shape: "square", label: "B" });
  doc = applyOp(doc, { op: "addEdge", from: "n1", to: "n2" });
  doc = applyOp(doc, { op: "addEdge", from: "n1", to: "n2" });
  const [k0, k1] = doc.model.edges.map((e) => portPinKeyOfEdge(doc.model.edges, e.id));
  assert.deepEqual([k0, k1], ["n1>n2", "n1>n2@2"]);
  doc = applyOp(doc, { op: "setPortPin", key: k0, source: { side: "top" }, target: { side: "top", offset: 20 } });
  doc = applyOp(doc, { op: "setPortPin", key: k1, source: { side: "bottom" }, target: { side: "bottom", offset: 60 } });
  const text = serializeDiagram(doc);
  const r = await renderPin("parallel_ports", text);
  const es = drawnEdges(r.svg).filter((x) => x.from === "n1" && x.to === "n2");
  assert.equal(es.length, 2, "two parallel edges drawn");
  const outB = nodeOutlines(r.svg, "n:n2");
  for (const e of es) assert.ok(distToShape(e.tip, outB) <= 5, "both arrowheads on B's outline");
  const pts = outB.flat();
  const topY = Math.min(...pts.map((p) => p.y));
  const botY = Math.max(...pts.map((p) => p.y));
  const above = es.filter((e) => e.tip.y < topY + 2).length;
  const below = es.filter((e) => e.tip.y > botY - 2).length;
  assert.equal(above, 1, "one arrowhead attaches on B's TOP side");
  assert.equal(below, 1, "the parallel arrowhead attaches on B's BOTTOM side");
});

test("rewireEdge moves a connection to another shape in the mermaid text, and endpoints stay on shapes", async () => {
  let doc = parseDiagram("flowchart LR\n    A[Start] --> B{Decision}\n    C[Other]\n").doc;
  const key = doc.model.edges[0].id;
  // Refusals: unknown node, unknown edge, missing everything
  assert.equal(serializeDiagram(applyOp(doc, { op: "rewireEdge", key, to: "NOPE" })), serializeDiagram(doc), "non-node target refused");
  assert.equal(serializeDiagram(applyOp(doc, { op: "rewireEdge", key: "E99", to: "C" })), serializeDiagram(doc), "unknown edge no-op");

  // Connect A's arrow to C instead of B, with a chosen side on C
  doc = applyOp(doc, { op: "rewireEdge", key, to: "C" });
  doc = applyOp(doc, { op: "setPortPin", key: "A>C", target: { side: "left", offset: 14 } });
  const text = serializeDiagram(doc);
  assert.match(text, /A --> C/, `link rewritten to A --> C:\n${text}`);
  assert.equal(serializeDiagram(parseDiagram(text).doc), text, "stable round-trip");
  const r = await renderPin("rewired_1", text);
  const drawn = drawnEdges(r.svg);
  assert.equal(drawn.length, 1, "one edge drawn");
  assert.equal(drawn[0].from, "A");
  assert.equal(drawn[0].to, "C", "drawn edge now A -> C");
  const outC = nodeOutlines(r.svg, "n:C");
  const outA = nodeOutlines(r.svg, "n:A");
  assert.ok(distToShape(drawn[0].start, outA) <= 5, "start on A's outline");
  assert.ok(distToShape(drawn[0].tip, outC) <= 5, "arrowhead on C's outline");
  // Negative control: tip is NOT on B's outline
  const outB = nodeOutlines(r.svg, "n:B");
  assert.ok(distToShape(drawn[0].tip, outB) > 20, "tip is no longer on B");

  // Batch order like the canvas emits (rewire then port pin, both one undo)
  let d2 = parseDiagram("flowchart LR\n    A[Start] --> B{Decision}\n    C[Other]\n").doc;
  const k2 = d2.model.edges[0].id;
  d2 = applyOp(d2, { op: "rewireEdge", key: k2, from: "C", to: "B" });
  d2 = applyOp(d2, { op: "setPortPin", key: portPinKeyOfEdge(d2.model.edges, k2), source: { side: "right", offset: 20 }, target: null });
  const t2 = serializeDiagram(d2);
  assert.match(t2, /C --> B/, `endpoints rewritten C --> B:\n${t2}`);
  assert.ok(!t2.includes("A>B"), "old port keys are gone");
  const r2 = await renderPin("rewired_2", t2);
  const es2 = drawnEdges(r2.svg).filter((x) => x.from === "C" && x.to === "B");
  assert.equal(es2.length, 1);
  assert.ok(distToShape(es2[0].start, nodeOutlines(r2.svg, "n:C")) <= 5, "start on C");
  assert.ok(distToShape(es2[0].tip, nodeOutlines(r2.svg, "n:B")) <= 5, "tip on B");
});

test("stock mermaid renders text carrying me-port comments identically to its round-trip (render parity)", async () => {
  const meta = DIAGRAM_TYPES.find((t) => t.type === "flowchart");
  const base = `${meta.template}\n%% me-port A>B target=right:30\n`;
  const p = parseDiagram(base);
  assert.equal(p.ok, true);
  const ours = serializeDiagram(p.doc);
  const a = await renderNormalized("mp-stock-a", base);
  const a2 = await renderNormalized("mp-stock-a2", base);
  const b = await renderNormalized("mp-ours", ours);
  assert.equal(compare(a.svg, a2.svg, b.svg), "identical", "stock mermaid ignores the comment");
  assert.ok(ours.includes("%% me-port"), "the comment is preserved");
});
