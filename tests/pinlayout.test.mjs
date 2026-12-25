// Pin-aware layout tests: the pure post-pass (applyPinsToModel) on
// synthetic models, and the registered plugin through real mermaid 13 -
// which otherwise warns LAYOUT_PIN_IGNORED and draws pinned nodes at their
// auto-layout position.

import { test } from "node:test";
import assert from "node:assert/strict";
import mermaid from "mermaid";
import { layered } from "@mermaid-js/core/layout";
import { applyPinsToModel, boxesOverlap } from "../.gate/engine.mjs";
import { samplePathD } from "./svggeo.mjs";

const node = (x, y, w, h) => ({ x, y, width: w, height: h });
const edge = (points, extra = {}) => ({ points, ports: { source: "bottom", target: "top" }, ...extra });
const pt = (x, y, axis = "v") => ({ x, y, axis });

function synthetic() {
  return {
    graph: {
      nodes: [
        { id: "A", width: 100, height: 40 },
        { id: "B", width: 100, height: 40 },
        { id: "C", width: 100, height: 40 },
      ],
      edges: [
        { id: "e1", source: "A", target: "B" },
        { id: "e2", source: "B", target: "C" },
      ],
    },
    model: {
      width: 200,
      height: 300,
      nodes: new Map([
        ["A", node(100, 30, 100, 40)],
        ["B", node(100, 130, 100, 40)],
        ["C", node(100, 230, 100, 40)],
      ]),
      edges: new Map([
        ["e1", edge([pt(100, 50), pt(100, 110)])],
        ["e2", edge([pt(100, 150), pt(100, 210)])],
      ]),
      groups: new Map(),
    },
  };
}

test("applyPinsToModel: no pins, no changes", () => {
  const { graph, model } = synthetic();
  assert.deepEqual([...applyPinsToModel(graph, model)], []);
  assert.deepEqual(model.nodes.get("B"), node(100, 130, 100, 40));
  assert.equal(model.width, 200);
});

test("applyPinsToModel: a pinned node moves, its edges route on the exact box side lines (for mermaid's outline inset)", () => {
  const { graph, model } = synthetic();
  graph.nodes[1].pin = { x: 400, y: 60 }; // centre
  const moved = applyPinsToModel(graph, model);
  assert.deepEqual([...moved], ["B"]);
  assert.deepEqual(model.nodes.get("B"), node(400, 60, 100, 40));
  assert.deepEqual(model.nodes.get("A"), node(100, 30, 100, 40), "unpinned stays");
  const e1 = model.edges.get("e1");
  assert.ok(e1.points.length >= 2, "a route with mermaid's own stubs and corners");
  assert.deepEqual(e1.ports, { source: "right", target: "left" });
  const p0 = e1.points[0];
  const pn = e1.points[e1.points.length - 1];
  // On A's right side line (100 + 50, no offset) and B's left side line (400 - 50).
  assert.equal(p0.x, 150, "source end sits exactly on A's right side line");
  assert.equal(pn.x, 350, "target end sits exactly on B's left side line");
  assert.equal(e1.points[1].y, p0.y, "leaves A perpendicular to its right side");
  assert.equal(e1.points[e1.points.length - 2].y, pn.y, "enters B perpendicular to its side");
  const e2 = model.edges.get("e2");
  assert.deepEqual(e2.ports, { source: "left", target: "right" });
  assert.equal(e2.points[0].x, 350, "B-end on B's left side line");
  assert.equal(e2.points[e2.points.length - 1].x, 150, "C-end on C's right side line");
  assert.ok(model.width >= 458, "extent covers the moved node");
});

test("applyPinsToModel: labels follow re-drawn routes, parallel edges spread along the side, self-loops translate", () => {
  const { graph, model } = synthetic();
  model.edges.get("e1").label = { x: 100, y: 80 };
  graph.edges[0].label = { width: 30, height: 16 };
  graph.nodes[1].pin = { x: 400, y: 60 };
  applyPinsToModel(graph, model);
  const l1 = model.edges.get("e1").label;
  assert.notDeepEqual(l1, { x: 100, y: 80 }, "label left the old spot");
  assert.ok(
    !boxesOverlap({ x: l1.x - 15, y: l1.y - 8, w: 30, h: 16 }, { x: 350, y: 40, w: 100, h: 40 }) &&
      !boxesOverlap({ x: l1.x - 15, y: l1.y - 8, w: 30, h: 16 }, { x: 50, y: 10, w: 100, h: 40 }),
    "label does not overlap a node",
  );

  // parallel edges A->B twice: mermaid's spread spaces them on the side
  const g2 = {
    nodes: [
      { id: "A", width: 40, height: 20 },
      { id: "B", width: 40, height: 20, pin: { x: 200, y: 100 } },
    ],
    edges: [
      { id: "p1", source: "A", target: "B" },
      { id: "p2", source: "A", target: "B" },
    ],
  };
  const m2 = {
    width: 300,
    height: 200,
    nodes: new Map([
      ["A", node(100, 100, 40, 20)],
      ["B", node(100, 160, 40, 20)],
    ]),
    edges: new Map([
      ["p1", edge([pt(100, 110), pt(100, 150)])],
      ["p2", edge([pt(100, 110), pt(100, 150)])],
    ]),
    groups: new Map(),
  };
  applyPinsToModel(g2, m2);
  const p1 = m2.edges.get("p1").points;
  const p2 = m2.edges.get("p2").points;
  assert.equal(p1[0].x, 120, "first parallel start on A's right side line (100 + 20)");
  assert.equal(p2[0].x, 120, "second parallel start on A's right side line");
  assert.notEqual(p1[0].y, p2[0].y, "parallel starts do not stack on one point");
  assert.ok(p2[0].y >= 90 && p2[0].y <= 110, "lane anchor stays on A's side span");
  assert.equal(p1[p1.length - 1].x, 180, "lane target on B's left side line (200 - 20)");
  assert.equal(p2[p2.length - 1].x, 180, "lane target on B's left side line");

  // self-loop: the loop shape translates with the node
  const g3 = { nodes: [{ id: "L", width: 40, height: 20, pin: { x: 200, y: 100 } }], edges: [{ id: "s", source: "L", target: "L" }] };
  const m3 = {
    width: 100,
    height: 100,
    nodes: new Map([["L", node(50, 50, 40, 20)]]),
    edges: new Map([["s", edge([pt(70, 50, "h"), pt(70, 60, "h"), pt(30, 60, "h")], { label: { x: 50, y: 62 } })]]),
    groups: new Map(),
  };
  applyPinsToModel(g3, m3);
  assert.deepEqual(m3.edges.get("s").points, [pt(220, 100, "h"), pt(220, 110, "h"), pt(180, 110, "h")]);
  assert.deepEqual(m3.edges.get("s").label, { x: 200, y: 112 });
});

test("applyPinsToModel: groups grow around moved members, travel when all moved", () => {
  const mk = () => ({
    graph: {
      nodes: [
        { id: "M1", width: 80, height: 30, parent: "SG" },
        { id: "M2", width: 80, height: 30, parent: "SG" },
      ],
      edges: [],
    },
    model: {
      width: 300,
      height: 200,
      nodes: new Map([
        ["M1", node(60, 60, 80, 30)],
        ["M2", node(180, 60, 80, 30)],
      ]),
      edges: new Map(),
      groups: new Map([["SG", { x: 130, y: 65, width: 240, height: 70, title: { x: 130, y: 40 } }]]),
    },
  });
  // one member moves: the box spans the layout box and the member (plus
  // padding); the title keeps its offset from the top
  const a = mk();
  a.graph.nodes[0].pin = { x: 400, y: 150 };
  applyPinsToModel(a.graph, a.model);
  const ga = a.model.groups.get("SG");
  assert.equal(Math.round(ga.width), 448 - 10, "spans both boxes plus padding");
  assert.equal(ga.title.y, 30 + 10, "title keeps its offset from the top");
  // all members move: the box travels with the members, keeping the
  // engine's rooms (title room above, padding around) - title at
  // members top - 15 + 10, clear of the members
  const b = mk();
  b.graph.nodes[0].pin = { x: 400, y: 150 };
  b.graph.nodes[1].pin = { x: 520, y: 150 };
  applyPinsToModel(b.graph, b.model);
  const gb = b.model.groups.get("SG");
  assert.deepEqual(
    { x: Math.round(gb.x), y: Math.round(gb.y), w: Math.round(gb.width), h: Math.round(gb.height) },
    { x: 470, y: 155, w: 240, h: 70 },
    "the engine's rooms travel with the members",
  );
  assert.deepEqual(gb.title, { x: 470, y: 130 });
  assert.ok(gb.title.y < 135, "title sits above the moved members");
});

// ------------------------------------------------------- through mermaid

const engine = (graph, ctx) => {
  const model = layered(graph, ctx);
  applyPinsToModel(graph, model);
  return model;
};
mermaid.registerLayoutLoaders([{ name: "me-pin-test", loader: () => Promise.resolve(engine), supports: ["pin"] }]);
mermaid.initialize({
  startOnLoad: false,
  layout: "me-pin-test",
  securityLevel: "strict",
  flowchart: { useMaxWidth: false },
});

test("applyPinsToModel: a label never sits on a node - it moves along its own edge", () => {
  const { graph, model } = synthetic();
  // e2 (B -> C) is untouched by the pin; its label sits at its route's midpoint
  model.edges.get("e2").label = { x: 100, y: 180 };
  // ... and A is pinned right onto it (A is 100 x 40)
  graph.nodes[0].pin = { x: 100, y: 180 };
  applyPinsToModel(graph, model);
  const label = model.edges.get("e2").label;
  assert.ok(label.y < 160, `the label left A's box (y 160..200): ${JSON.stringify(label)}`);
  assert.ok(label.y >= 150 && label.x === 100, `and stays on e2's route (x = 100, y 150..210): ${JSON.stringify(label)}`);
  // the stock layout's label size survives a re-route, and a clear label
  // keeps its position
  const t = synthetic();
  t.model.edges.get("e1").label = { x: 100, y: 80, width: 30, height: 16 };
  t.graph.edges[0].label = { width: 30, height: 16 };
  t.graph.nodes[1].pin = { x: 400, y: 60 };
  applyPinsToModel(t.graph, t.model);
  const tl = t.model.edges.get("e1").label;
  assert.ok(Number.isFinite(tl.x) && Number.isFinite(tl.y), "label has a position");
  assert.ok(tl.x > 150 && tl.y >= 10 && tl.y < 80, "label follows the moved route: " + JSON.stringify(tl));
});

test("a pinned node landing on an edge label pushes the label along its edge (through real mermaid)", async () => {
  const base = "flowchart TD\n    A[Start] --> B{Choice}\n    B -- yes --> C[Ok]\n    B -- no --> D[Not ok]\n";
  const r0 = await mermaid.render("pinlayout-label0", base);
  // an edge label is a rect with absolute x/y/width/height
  const labelRect = (svg, text) => {
    const m = new RegExp(
      `<g class="edgeLabel"[^>]*>\\s*<rect x="([\\d.]+)" y="([\\d.]+)" width="([\\d.]+)" height="([\\d.]+)"[^>]*/>\\s*<text[^>]*>${text}<`,
    ).exec(svg);
    assert.ok(m, `label "${text}" found`);
    const [x, y, w, h] = m.slice(1).map(Number);
    return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
  };
  const nodeBox = (svg, ast) => {
    const tag = new RegExp(`<g class="node[^"]*"[^>]*data-ast="n:${ast}"[^>]*>([\\s\\S]*?)</g>`).exec(svg);
    assert.ok(tag, `node ${ast} found`);
    const t = /translate\(([^)]+)\)/.exec(tag[0])?.[1]?.split(",").map(Number) ?? [];
    const r = /<rect[^>]*width="([\d.]+)"[^>]*height="([\d.]+)"/.exec(tag[1] ?? "");
    assert.ok(r, `node ${ast} rect`);
    const w = Number(r[1]);
    const h = Number(r[2]);
    return { x: t[0] - w / 2, y: t[1] - h / 2, w, h, cx: t[0], cy: t[1] };
  };
  const yes = labelRect(r0.svg, "yes");
  const no = labelRect(r0.svg, "no");
  const a0 = nodeBox(r0.svg, "A");
  // pin A's top-left corner so that A lands exactly on the "yes" label
  const pinned = `${base}A@{ x: ${Math.round(yes.cx - a0.w / 2)}, y: ${Math.round(yes.cy - a0.h / 2)} }\n`;
  const r1 = await mermaid.render("pinlayout-label1", pinned);
  const a1 = nodeBox(r1.svg, "A");
  assert.ok(
    Math.abs(a1.cx - yes.cx) < 1 && Math.abs(a1.cy - yes.cy) < 1,
    `A moved onto the label's spot: ${JSON.stringify(a1)} vs ${JSON.stringify(yes)}`,
  );
  const yes1 = labelRect(r1.svg, "yes");
  assert.equal(boxesOverlap(yes1, a1), false, `the label got out of A's way: label ${JSON.stringify(yes1)}, A ${JSON.stringify(a1)}`);
  // ... and it stayed with its own edge (B -> C): the whole route is covered
  // by A, so the label sits beside it, close to the path
  const path = [...r1.svg.matchAll(/<g class="edge[^"]*"[^>]*data-ast="e:([^"]+)"[^>]*>\s*<path[^>]*d="([^"]+)"/g)].find(
    ([, ast]) => ast === "B&gt;C" || ast === "B>C",
  );
  assert.ok(path, "B -> C edge drawn");
  const pts = [...path[2].matchAll(/[ML]\s*(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
  const distance = Math.min(...pts.map((q) => Math.hypot(q.x - yes1.cx, q.y - yes1.cy)));
  assert.ok(distance <= 45, `the label stayed with B -> C (distance ${distance.toFixed(1)}): ${JSON.stringify(yes1)}`);
  // a label nothing collided with keeps its exact place
  assert.deepEqual(labelRect(r1.svg, "no"), no);
});

test("the registered layout makes mermaid honour pins (stock mermaid ignores them)", async () => {
  const text = "flowchart TD\nA[Start] --> B[End]\nB --> C[Done]\nB@{ x: 300, y: 40 }";
  const r = await mermaid.render("pinlayout-exp", text);
  const codes = (r.warnings ?? []).map((w) => w.code);
  assert.equal(codes.includes("LAYOUT_PIN_IGNORED"), false, `warnings: ${codes.join(",")}`);
  // B's centre: pin top-left (300, 40) + half its measured size
  const bTag = /<g class="node[^"]*"[^>]*data-ast="n:B"[^>]*>/.exec(r.svg)?.[0] ?? "";
  const t = /translate\(([^)]+)\)/.exec(bTag)?.[1]?.split(",").map(Number) ?? [];
  assert.equal(t.length, 2);
  assert.ok(t[0] > 300 && t[0] < 380, `B centre x ${t[0]}`);
  assert.ok(t[1] > 40 && t[1] < 65, `B centre y ${t[1]}`);
  // the viewBox grew to cover the moved node
  const vb = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(r.svg)?.slice(1).map(Number) ?? [];
  assert.ok(vb[0] > 300, `viewBox width ${vb[0]}`);
  // both edges end at B's border
  const paths = [...r.svg.matchAll(/<g class="edge[^"]*"[^>]*data-ast="e:([^"]+)"[^>]*>\s*<path[^>]*d="([^"]+)"/g)];
  assert.equal(paths.length, 2);
  for (const [, ast, d] of paths) {
    const nums = d.match(/-?[\d.]+/g).map(Number);
    const xs = nums.filter((_, i) => i % 2 === 0);
    assert.ok(Math.max(...xs) > 280, `${ast.replace(/&gt;/g, ">")} reaches B: ${d}`);
  }
});

test("the registered layout detours an edge around a node on its way (through real mermaid)", async () => {
  // A and C pinned on one row with B in between: the A -> C edge must not
  // cross B; it leaves A's top, runs above B and enters C's top.
  const text =
    "flowchart TD\n" +
    "    A[Left] --> B[Middle]\n" +
    "    B --> C[Right]\n" +
    "    A --> C\n" +
    "    A@{ x: 40, y: 300 }\n" +
    "    C@{ x: 460, y: 300 }\n" +
    "    B@{ x: 250, y: 300 }\n";
  const r = await mermaid.render("pinlayout-avoid", text);
  assert.equal((r.warnings ?? []).length, 0, `warnings: ${(r.warnings ?? []).map((w) => w.code).join(",")}`);
  const centre = (ast) => {
    const tag = new RegExp(`<g class="node[^"]*"[^>]*data-ast="n:${ast}"[^>]*>`).exec(r.svg)?.[0] ?? "";
    const t = /translate\(([^)]+)\)/.exec(tag)?.[1]?.split(",").map(Number) ?? [];
    return { x: t[0], y: t[1] };
  };
  const a = centre("A");
  const b = centre("B");
  const c = centre("C");
  assert.ok(Math.abs(a.x - 116) < 2 && Math.abs(c.x - 536) < 2, "A and C at their pins");
  const paths = [...r.svg.matchAll(/<g class="edge[^"]*"[^>]*data-ast="e:([^"]+)"[^>]*>\s*<path[^>]*d="([^"]+)"/g)];
  const ac = paths.find(([, ast]) => ast === "A&gt;C" || ast === "A>C");
  assert.ok(ac, "A -> C edge drawn");
  const pts = samplePathD(ac[2]);
  // B's drawn box (roughly 40-60 wide, ~40 high around its centre): no
  // sampled point of the A -> C route may run inside it
  const bBox = { x: b.x - 26, y: b.y - 22, w: 52, h: 44 };
  const inside = pts.filter((p) => p.x > bBox.x && p.x < bBox.x + bBox.w && p.y > bBox.y && p.y < bBox.y + bBox.h);
  assert.equal(inside.length, 0, `the route avoids B's box (min y ${Math.min(...pts.map((p) => p.y)).toFixed(1)}, max y ${Math.max(...pts.map((p) => p.y)).toFixed(1)}, B top ${bBox.y})`);
  // the straight edges A -> B and B -> C are untouched (horizontal at the row)
  const ab = paths.find(([, ast]) => ast === "A&gt;B" || ast === "A>B");
  assert.ok(ab && /,[\d.]+L/.test(ab[2]) && !/Q/.test(ab[2]), `A -> B stays straight: ${ab?.[2]}`);
});

test("pinned parallel edges land their arrowheads on their own boxes (attachment oracle + negative controls)", async () => {
  const text =
    "flowchart LR\n" +
    "    A[x] --> B[y]\n" +
    "    A --> B\n" +
    "    A --> B\n" +
    "    A --> B\n" +
    "    C[nearby] \n" +
    "    A@{ x: 40, y: 300 }\n" +
    "    B@{ x: 420, y: 40 }\n" +
    "    C@{ x: 420, y: 180 }\n";
  const r = await mermaid.render("pinlayout-arrow-attach", text);
  const boxOf = (ast) => {
    const tag = new RegExp(`<g class="node[^"]*"[^>]*data-ast="n:${ast}"[^>]*>([\\s\\S]*?)</g>`).exec(r.svg);
    assert.ok(tag, `node ${ast} found`);
    const t = /translate\(([^)]+)\)/.exec(tag[0])?.[1]?.split(",").map(Number) ?? [];
    const rectTag = /<rect[^>]*>/.exec(tag[1])?.[0] ?? "";
    const num = (name, dflt) => Number(new RegExp(` ${name}="([\\d.-]+)"`).exec(rectTag)?.[1] ?? dflt);
    const w = num("width", 0);
    const h = num("height", 0);
    return { x: t[0] + num("x", -w / 2), y: t[1] + num("y", -h / 2), w, h };
  };
  const boxes = { A: boxOf("A"), B: boxOf("B"), C: boxOf("C") };
  const dist = (p, b) =>
    Math.hypot(Math.max(b.x - p.x, 0, p.x - (b.x + b.w)), Math.max(b.y - p.y, 0, p.y - (b.y + b.h)));
  const inside = (p, b) => p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h;

  /** Oracle: path start touches fromBox, arrow tip sits just outside toBox
   *  (never inside it) and no other box is closer. */
  const checkEdge = (startPt, tipPt, fromBox, toBox, otherBoxes) => {
    if (dist(startPt, fromBox) > 4) return { ok: false, why: `start ${dist(startPt, fromBox).toFixed(1)}px from source` };
    if (inside(tipPt, toBox)) return { ok: false, why: "arrow tip buried inside target box" };
    const dTarget = dist(tipPt, toBox);
    if (dTarget < 1 || dTarget > 10) return { ok: false, why: `tip ${dTarget.toFixed(2)}px from target (want 1..10)` };
    for (const o of otherBoxes) {
      if (dist(tipPt, o) < dTarget) return { ok: false, why: "another box is closer to the arrow tip" };
    }
    return { ok: true };
  };

  // Positive sanity check + negative controls for every oracle branch.
  const b = boxes.B;
  const srcFake = { x: b.x - 50, y: b.y + 10, w: 40, h: 20 };
  const startOk = { x: b.x - 10, y: b.y + 20 };
  assert.equal(checkEdge(startOk, { x: b.x - 4, y: b.y + 20 }, srcFake, b, []).ok, true, "oracle passes a clean 4px arrow");
  const badInside = checkEdge(startOk, { x: b.x + 12, y: b.y + 20 }, srcFake, b, []);
  assert.equal(badInside.ok, false);
  assert.match(badInside.why, /inside target/, `negative control (buried tip): ${badInside.why}`);
  const badFloating = checkEdge(startOk, { x: b.x - 30, y: b.y + 20 }, srcFake, b, []);
  assert.equal(badFloating.ok, false);
  assert.match(badFloating.why, /from target/, `negative control (floating tip): ${badFloating.why}`);
  const badCloser = checkEdge(startOk, { x: b.x - 4, y: b.y + 20 }, srcFake, b, [
    { x: b.x - 6.5, y: b.y + 16, w: 2, h: 8 },
  ]);
  assert.equal(badCloser.ok, false);
  assert.match(badCloser.why, /closer/, `negative control (closer foreign box): ${badCloser.why}`);

  const groups = [...r.svg.matchAll(/<g class="edge[^"]*"[^>]*data-ast="e:([^"]+)"[^>]*>([\s\S]*?)<\/g>/g)];
  const abEdges = groups.filter(([, ast]) => ast.replace(/&gt;/g, ">").replace(/#\d+$/, "") === "A>B");
  assert.equal(abEdges.length, 4, "four parallel A -> B edges drawn");
  const tips = [];
  for (const [, , body] of abEdges) {
    const d = /<path[^>]*d="([^"]+)"/.exec(body)?.[1] ?? "";
    const mk = /<path class="marker"[^>]*d="([^"]+)"/.exec(body)?.[1] ?? "";
    assert.ok(d && mk, `edge has path and arrowhead: ${body.slice(0, 160)}`);
    const s = d.match(/M(-?[\d.]+),(-?[\d.]+)/).slice(1).map(Number);
    const t = mk.match(/M(-?[\d.]+),(-?[\d.]+)/).slice(1).map(Number);
    const startPt = { x: s[0], y: s[1] };
    const tipPt = { x: t[0], y: t[1] };
    const verdict = checkEdge(startPt, tipPt, boxes.A, boxes.B, [boxes.C]);
    assert.equal(verdict.ok, true, `arrow attaches A -> B: ${verdict.why ?? ""} tip=${JSON.stringify(tipPt)}`);
    tips.push(tipPt);
  }
  // Distinct lanes must not stack their arrowheads on one point.
  for (let i = 0; i < tips.length; i++) {
    for (let j = i + 1; j < tips.length; j++) {
      const d = Math.hypot(tips[i].x - tips[j].x, tips[i].y - tips[j].y);
      assert.ok(d >= 4, `arrow tips ${i} and ${j} separated (${d.toFixed(2)}px): ${JSON.stringify(tips)}`);
    }
  }
});
