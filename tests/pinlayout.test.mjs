// Pin-aware layout tests: the pure post-pass (applyPinsToModel) on
// synthetic models, and the registered plugin through real mermaid 13 -
// which otherwise warns LAYOUT_PIN_IGNORED and draws pinned nodes at their
// auto-layout position.

import { test } from "node:test";
import assert from "node:assert/strict";
import mermaid from "mermaid";
import { layered } from "@mermaid-js/core/layout";
import { applyPinsToModel } from "../.gate/engine.mjs";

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

test("applyPinsToModel: a pinned node moves, its edges route between the final boxes", () => {
  const { graph, model } = synthetic();
  graph.nodes[1].pin = { x: 400, y: 60 }; // centre
  const moved = applyPinsToModel(graph, model);
  assert.deepEqual([...moved], ["B"]);
  assert.deepEqual(model.nodes.get("B"), node(400, 60, 100, 40));
  assert.deepEqual(model.nodes.get("A"), node(100, 30, 100, 40), "unpinned stays");
  const e1 = model.edges.get("e1");
  assert.equal(e1.points.length, 2);
  // A's right border (150 + gap) to B's left border (350 - gap), both on the horizontal axis
  assert.deepEqual(e1.points[0], { x: 151, y: 30, axis: "h" });
  assert.deepEqual(e1.points[1], { x: 349, y: 60, axis: "h" });
  assert.deepEqual(e1.ports, { source: "right", target: "left" });
  // the edge on the other side of the moved node re-routes too (B's left
  // border to C's right border)
  assert.deepEqual(model.edges.get("e2").points, [
    { x: 349, y: 60, axis: "h" },
    { x: 151, y: 230, axis: "h" },
  ]);
  assert.deepEqual(model.edges.get("e2").ports, { source: "left", target: "right" });
  // extent covers the moved node
  assert.equal(model.width, 458); // 400 + 50 + 8
});

test("applyPinsToModel: labels follow, parallel edges get lanes, self-loops translate", () => {
  const { graph, model } = synthetic();
  model.edges.get("e1").label = { x: 100, y: 80 };
  graph.nodes[1].pin = { x: 400, y: 60 };
  applyPinsToModel(graph, model);
  assert.deepEqual(model.edges.get("e1").label, { x: 250, y: 45 });

  // parallel edges A->B twice: lanes zigzag around the center line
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
  assert.equal(p1[0].y, 100, "first parallel edge rides the center line");
  assert.equal(p2[0].y, 100 - 18, "second parallel edge takes a lane");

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
  const ys = [...ac[2].matchAll(/[ML]\s*(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => Number(m[2]));
  // the horizontal run of the detour lies above B's top (B is ~42 high)
  const bTop = b.y - 21;
  assert.ok(Math.min(...ys) < bTop, `detour above B: min y ${Math.min(...ys)} vs B top ${bTop}`);
  // the straight edges A -> B and B -> C are untouched (horizontal at the row)
  const ab = paths.find(([, ast]) => ast === "A&gt;B" || ast === "A>B");
  assert.ok(ab && /,[\d.]+L/.test(ab[2]) && !/Q/.test(ab[2]), `A -> B stays straight: ${ab?.[2]}`);
});
