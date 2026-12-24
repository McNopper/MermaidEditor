// Pin-aware layout post-pass. mermaid 13's built-in `layered` engine ignores
// `LayoutNode.pin` (it warns LAYOUT_PIN_IGNORED); the editor registers a
// layout plugin that runs `layered` and then applies this pass, so pinned
// nodes sit where the author put them, their edges are routed between the
// final boxes at layout time (arrowheads, labels and the viewBox included),
// and groups grow around moved members. Pure structural math - the caller
// adapts mermaid's LayoutGraph/LayoutModel shapes (which are structurally
// compatible with the interfaces below).

import { detourRoute, labelBoxAt, laneStepFor, placeLabel, polylineMid, samplePolyline, slideOnSide, type Box as PinBox, type SideName } from "./routing";

export interface PinGraphNode {
  id: string;
  width: number;
  height: number;
  /** Group id the node sits in. */
  parent?: string;
  /** Where the author pinned the node: its CENTRE in layout units
   *  (mermaid's `pinFor` already turned the syntax's top-left corner into
   *  a centre). Absolute - the editor stores every pin in root space. */
  pin?: { x: number; y: number };
}

export interface PinGraphEdge {
  id: string;
  source: string;
  target: string;
  /** Measured size of the edge's label (mermaid's layout graph carries it;
   *  the layout model only returns the label's centre). */
  label?: { width: number; height: number };
}

export interface PinGraph {
  nodes: PinGraphNode[];
  edges: PinGraphEdge[];
}

export interface PinRoutePoint {
  x: number;
  y: number;
  axis: "v" | "h";
}

export type PinSide = "top" | "right" | "bottom" | "left";

export interface PinModelNode {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PinModelEdge {
  points: PinRoutePoint[];
  /** Label centre. (The layout model returns no size; `width`/`height` are
   *  read only when a caller supplies them - the layout graph edge's
   *  measured `label` size is the primary source.) */
  label?: { x: number; y: number; width?: number; height?: number };
  ports: { source: PinSide; target: PinSide };
}

export interface PinModelGroup {
  x: number;
  y: number;
  width: number;
  height: number;
  title: { x: number; y: number };
}

export interface PinModel {
  width: number;
  height: number;
  nodes: Map<string, PinModelNode>;
  edges: Map<string, PinModelEdge>;
  groups: Map<string, PinModelGroup>;
}

/** Room the routed edge ends keep from the box (the arrowhead's length). */
const END_GAP = 1;
/** Lateral distance between parallel edges' routes. */
const LANE_GAP = 18;
/** Room a group keeps around its members. */
const GROUP_PAD = 8;
/** Room the drawing keeps around its outermost boxes. */
const DRAW_PAD = 8;
/** How far a label that cannot sit on its route is placed beside it. */
const LABEL_SIDE_GAP = 6;

/** A node's axis-aligned box (its x/y is the centre). */
function boxOf(n: PinModelNode): PinBox {
  return { x: n.x - n.width / 2, y: n.y - n.height / 2, w: n.width, h: n.height };
}

/** Point on `node`'s border on the side facing `toward` (a centre). */
function borderPoint(node: PinModelNode, toward: { x: number; y: number }): PinRoutePoint {
  const dx = toward.x - node.x;
  const dy = toward.y - node.y;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  if (horizontal) {
    const sx = dx >= 0 ? 1 : -1;
    return { x: node.x + sx * (node.width / 2 + END_GAP), y: node.y, axis: "h" };
  }
  const sy = dy >= 0 ? 1 : -1;
  return { x: node.x, y: node.y + sy * (node.height / 2 + END_GAP), axis: "v" };
}

function portOf(node: PinModelNode, toward: { x: number; y: number }): PinSide {
  const dx = toward.x - node.x;
  const dy = toward.y - node.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

/**
 * Apply the graph's pins to a finished layout model, in place. Returns the
 * ids of the moved nodes. Nodes without a pin keep their positions; edges
 * touching a moved node are routed between the final boxes (parallel edges
 * on lanes), self-loops translate, groups grow around moved members, and
 * the drawing extent covers everything.
 */
export function applyPinsToModel(graph: PinGraph, model: PinModel): Set<string> {
  // Per group: the rooms the engine kept around its members (title room
  // above, padding around), measured BEFORE any pin moves a member, so a
  // group whose members all move travels with the same margins.
  const groupRooms = new Map<
    string,
    { left: number; top: number; right: number; bottom: number; titleOffset: number }
  >();
  for (const [gid, g] of model.groups) {
    const members = graph.nodes.filter((n) => n.parent === gid);
    if (members.length === 0) continue;
    let l = Infinity;
    let t = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    for (const m of members) {
      const mn = model.nodes.get(m.id);
      if (!mn) continue;
      l = Math.min(l, mn.x - mn.width / 2);
      t = Math.min(t, mn.y - mn.height / 2);
      r = Math.max(r, mn.x + mn.width / 2);
      b = Math.max(b, mn.y + mn.height / 2);
    }
    if (!Number.isFinite(l)) continue;
    const boxLeft = g.x - g.width / 2;
    const boxTop = g.y - g.height / 2;
    groupRooms.set(gid, {
      left: Math.max(0, l - boxLeft),
      top: Math.max(0, t - boxTop),
      right: Math.max(0, g.x + g.width / 2 - r),
      bottom: Math.max(0, g.y + g.height / 2 - b),
      titleOffset: g.title.y - boxTop,
    });
  }

  const moved = new Set<string>();
  const delta = new Map<string, { x: number; y: number }>();
  for (const n of graph.nodes) {
    if (!n.pin) continue;
    const mn = model.nodes.get(n.id);
    if (!mn) continue;
    delta.set(n.id, { x: n.pin.x - mn.x, y: n.pin.y - mn.y });
    mn.x = n.pin.x;
    mn.y = n.pin.y;
    moved.add(n.id);
  }
  if (moved.size === 0) return moved;

  // Lanes for parallel edges (same undirected pair): zigzag around the
  // center line so they stay distinguishable.
  const lanes = new Map<string, number>();
  const laneMaxById = new Map<string, number>();
  const pairs = new Map<string, string[]>();
  for (const e of graph.edges) {
    const k = e.source < e.target ? `${e.source}|${e.target}` : `${e.target}|${e.source}`;
    const list = pairs.get(k) ?? [];
    list.push(e.id);
    pairs.set(k, list);
  }
  for (const list of pairs.values()) {
    list.forEach((id, i) => lanes.set(id, i === 0 ? 0 : (i % 2 === 1 ? -1 : 1) * Math.ceil(i / 2)));
    const lMax = list.length > 1 ? Math.ceil((list.length - 1) / 2) : 0;
    for (const id of list) laneMaxById.set(id, lMax);
  }

  for (const e of graph.edges) {
    const me = model.edges.get(e.id);
    if (!me) continue;
    const sMoved = moved.has(e.source);
    const tMoved = moved.has(e.target);
    if (!sMoved && !tMoved) continue;
    const src = model.nodes.get(e.source);
    const tgt = model.nodes.get(e.target);
    if (e.source === e.target) {
      // Self-loop: keep the engine's loop shape, translated with the node.
      const d = delta.get(e.source) ?? { x: 0, y: 0 };
      for (const p of me.points) {
        p.x += d.x;
        p.y += d.y;
      }
      if (me.label) {
        me.label.x += d.x;
        me.label.y += d.y;
      }
      continue;
    }
    const first = me.points[0];
    const last = me.points[me.points.length - 1];
    const fallback = (n: PinModelNode | undefined, other: PinRoutePoint | undefined): PinRoutePoint =>
      n ? borderPoint(n, other ?? n) : (other ?? { x: 0, y: 0, axis: "v" as const });
    // Where each end goes: the node's border facing the other end, or the
    // engine's own route point when that end is not a node we know (a
    // group id, a missing box) and did not move.
    const srcBase = src && (sMoved || tgt) ? borderPoint(src, tgt ?? last ?? src) : fallback(undefined, first);
    const tgtBase = tgt && (tMoved || src) ? borderPoint(tgt, src ?? first ?? tgt) : fallback(undefined, last);
    const lane = lanes.get(e.id) ?? 0;
    // Parallel lanes slide ALONG each anchor's own box side (clamped inside
    // the side span) rather than perpendicular off the box into space.
    const toRoutePt = (p: { x: number; y: number }, side: SideName): PinRoutePoint => ({
      x: p.x,
      y: p.y,
      axis: side === "left" || side === "right" ? "h" : "v",
    });
    let srcPt: PinRoutePoint = srcBase;
    let tgtPt: PinRoutePoint = tgtBase;
    const srcSide: SideName | null = src ? portOf(src, tgt ?? last ?? src) : null;
    const tgtSide: SideName | null = tgt ? portOf(tgt, src ?? first ?? tgt) : null;
    if (lane !== 0) {
      const laneMax = laneMaxById.get(e.id) ?? 0;
      if (src && srcSide) {
        const verticalSide = srcSide === "left" || srcSide === "right";
        const step = laneStepFor(verticalSide ? src.height : src.width, LANE_GAP, laneMax, 4);
        const s = slideOnSide(boxOf(src), srcSide, lane * step, END_GAP);
        srcPt = toRoutePt(s.pt, s.side);
      }
      if (tgt && tgtSide) {
        const verticalSide = tgtSide === "left" || tgtSide === "right";
        const step = laneStepFor(verticalSide ? tgt.height : tgt.width, LANE_GAP, laneMax, 4);
        const t = slideOnSide(boxOf(tgt), tgtSide, lane * step, END_GAP);
        tgtPt = toRoutePt(t.pt, t.side);
      }
    }
    me.points = [srcPt, tgtPt];
    if (me.label) me.label = { ...me.label, x: (srcPt.x + tgtPt.x) / 2, y: (srcPt.y + tgtPt.y) / 2 };
    if (src && tgt) {
      me.ports = {
        source: srcSide ?? portOf(src, tgt),
        target: tgtSide ?? portOf(tgt, src),
      };
      // Avoidance: a node on the straight route gets an orthogonal detour
      // (the same router the canvas uses live), re-anchored on the facing
      // sides; `axis` tells the renderer how the route runs into a point.
      const obstacles: PinBox[] = [];
      for (const [id, n] of model.nodes) {
        if (id !== e.source && id !== e.target) obstacles.push(boxOf(n));
      }
      const detour = detourRoute(boxOf(src), boxOf(tgt), obstacles, {
        lane,
        laneMax: laneMaxById.get(e.id) ?? 0,
        gap: END_GAP,
      });
      if (detour) {
        me.points = detour.points.map((p, i) => {
          const prev = i === 0 ? detour.points[1] : detour.points[i - 1];
          const horizontal = prev ? p.x !== prev.x : true;
          return { x: p.x, y: p.y, axis: horizontal ? "h" : "v" };
        });
        me.ports = { source: detour.startSide, target: detour.endSide };
        const detourMid = polylineMid(detour.points).mid;
        if (me.label) me.label = { ...me.label, x: detourMid.x, y: detourMid.y };
      }
    }
  }

  // Labels stay on their edge and off the nodes: a moved node can land on a
  // stock-placed label, and the midpoint of a re-routed edge can touch a
  // third node. Every label takes the nearest clear point along its own
  // route (the midpoint when it is clear), and keeps clear of the labels
  // placed before it. Self-loops keep the engine's loop shape as it is.
  // The label's box is its measured size from the layout graph.
  const nodeBoxes: PinBox[] = [...model.nodes.values()].map(boxOf);
  const placed: PinBox[] = [];
  for (const e of graph.edges) {
    const me = model.edges.get(e.id);
    if (!me?.label || e.source === e.target) continue;
    const width = e.label?.width ?? me.label.width ?? 0;
    const height = e.label?.height ?? me.label.height ?? 0;
    const half = { w: width / 2, h: height / 2 };
    const at = placeLabel({
      preferred: { x: me.label.x, y: me.label.y },
      samples: samplePolyline(me.points),
      half,
      obstacles: nodeBoxes,
      placed,
      sideGap: LABEL_SIDE_GAP,
    });
    placed.push(labelBoxAt(at, half));
    if (at.x !== me.label.x || at.y !== me.label.y) me.label = { ...me.label, x: at.x, y: at.y };
  }

  // Groups: with a member still at home, the box spans the engine's box
  // and every moved member (plus padding); when every member moved, the
  // box travels with the members' bounding box and the engine's rooms.
  for (const [gid, g] of model.groups) {
    const rooms = groupRooms.get(gid);
    if (!rooms) continue;
    const members = graph.nodes.filter((n) => n.parent === gid);
    const anyHome = members.some((n) => !moved.has(n.id));
    let left = anyHome ? g.x - g.width / 2 : Infinity;
    let top = anyHome ? g.y - g.height / 2 : Infinity;
    let right = anyHome ? g.x + g.width / 2 : -Infinity;
    let bottom = anyHome ? g.y + g.height / 2 : -Infinity;
    for (const m of members) {
      const mn = model.nodes.get(m.id);
      if (!mn) continue;
      const pad = anyHome ? GROUP_PAD : 0;
      left = Math.min(left, mn.x - mn.width / 2 - pad);
      top = Math.min(top, mn.y - mn.height / 2 - pad);
      right = Math.max(right, mn.x + mn.width / 2 + pad);
      bottom = Math.max(bottom, mn.y + mn.height / 2 + pad);
    }
    if (!Number.isFinite(left)) continue;
    if (!anyHome) {
      left -= rooms.left;
      top -= rooms.top;
      right += rooms.right;
      bottom += rooms.bottom;
    }
    g.x = (left + right) / 2;
    g.y = (top + bottom) / 2;
    g.width = right - left;
    g.height = bottom - top;
    g.title = { x: g.x, y: top + rooms.titleOffset };
  }

  // Drawing extent covers every box (pins may lie outside the auto layout).
  let maxX = model.width - DRAW_PAD;
  let maxY = model.height - DRAW_PAD;
  for (const n of model.nodes.values()) {
    maxX = Math.max(maxX, n.x + n.width / 2);
    maxY = Math.max(maxY, n.y + n.height / 2);
  }
  for (const e of model.edges.values()) {
    for (const p of e.points) {
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  for (const g of model.groups.values()) {
    maxX = Math.max(maxX, g.x + g.width / 2);
    maxY = Math.max(maxY, g.y + g.height / 2);
  }
  model.width = maxX + DRAW_PAD;
  model.height = maxY + DRAW_PAD;
  return moved;
}
