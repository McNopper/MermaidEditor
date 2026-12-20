// Edge routing for manually placed elements. When a node is dragged away
// from its auto-layout position, keeping the original route's shape looks
// broken; instead the edge is re-routed between the two nodes' actual
// boxes: anchors on the borders along the center-to-center line and a
// cubic curve in mermaid's default style. Parallel edges get lane offsets
// so they stay distinguishable. Pure math - headless-testable.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Pt {
  x: number;
  y: number;
}

/** An anchor point plus the unit tangent of the route arriving there (the
 *  direction the path travels INTO the node). */
export interface RouteEnd {
  pt: Pt;
  dir: Pt;
}

export interface Route {
  d: string;
  start: RouteEnd;
  end: RouteEnd;
  /** Point on the curve at t = 0.5 (the label position). */
  mid: Pt;
}

export function boxCenter(b: Box): Pt {
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

/**
 * Intersection of the ray from `from` toward the box center with the box
 * border (rectangle), with the box expanded by `pad` (negative pulls the
 * anchor inward). Falls back to the center when the ray starts inside.
 */
export function borderAnchor(from: Pt, box: Box, pad = 0): Pt {
  const c = boxCenter(box);
  const dx = c.x - from.x;
  const dy = c.y - from.y;
  const left = box.x - pad;
  const top = box.y - pad;
  const right = box.x + box.w + pad;
  const bottom = box.y + box.h + pad;
  const tX = dx !== 0 ? ((dx > 0 ? left : right) - from.x) / dx : Infinity;
  const tY = dy !== 0 ? ((dy > 0 ? top : bottom) - from.y) / dy : Infinity;
  // Slab method: the ray enters the box through the LATER of the two
  // near-side planes; that intersection is the border anchor. A ray
  // parallel to an axis enters through the other axis' plane alone.
  const t =
    tX === Infinity ? tY : tY === Infinity ? tX : Math.max(tX, tY);
  if (!Number.isFinite(t) || t < 0) return c;
  return { x: from.x + dx * t, y: from.y + dy * t };
}

function unit(v: Pt): Pt {
  const len = Math.hypot(v.x, v.y);
  return len > 1e-9 ? { x: v.x / len, y: v.y / len } : { x: 1, y: 0 };
}

/** Unit vector perpendicular to a -> b (rotated +90 degrees). */
function perp(a: Pt, b: Pt): Pt {
  const u = unit({ x: b.x - a.x, y: b.y - a.y });
  return { x: -u.y, y: u.x };
}

function fmt(n: number): string {
  const r = Math.round(n * 100) / 100;
  return String(r);
}

/**
 * Route an edge from `a` to `b`. Either end may be a Box (a node: the
 * anchor sits on its border) or a fixed Pt (an end without a node box,
 * e.g. a transition to `[*]` or a subgraph boundary: the original anchor
 * point is kept). `lane` shifts both anchors perpendicular to the route
 * by `lane * laneGap` user units (parallel edges). Returns null for a
 * degenerate route (both ends the same point).
 */
export function routeEdge(
  a: Box | Pt,
  b: Box | Pt,
  opts: { lane?: number; laneGap?: number } = {},
): Route | null {
  const ca = "w" in a ? boxCenter(a) : a;
  const cb = "w" in b ? boxCenter(b) : b;
  if (Math.abs(cb.x - ca.x) < 1e-6 && Math.abs(cb.y - ca.y) < 1e-6) return null;
  let pa = "w" in a ? borderAnchor(cb, a) : a;
  let pb = "w" in b ? borderAnchor(ca, b) : b;
  const laneGap = opts.laneGap ?? 18;
  const lane = opts.lane ?? 0;
  if (lane !== 0) {
    const p = perp(ca, cb);
    pa = { x: pa.x + p.x * lane * laneGap, y: pa.y + p.y * lane * laneGap };
    pb = { x: pb.x + p.x * lane * laneGap, y: pb.y + p.y * lane * laneGap };
  }
  const dx = pb.x - pa.x;
  const dy = pb.y - pa.y;
  let c1: Pt;
  let c2: Pt;
  if (Math.abs(dx) >= Math.abs(dy)) {
    c1 = { x: pa.x + dx / 2, y: pa.y };
    c2 = { x: pb.x - dx / 2, y: pb.y };
  } else {
    c1 = { x: pa.x, y: pa.y + dy / 2 };
    c2 = { x: pb.x, y: pb.y - dy / 2 };
  }
  const d =
    `M${fmt(pa.x)} ${fmt(pa.y)}` +
    `C${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(pb.x)} ${fmt(pb.y)}`;
  // Cubic at t = 0.5.
  const mid = {
    x: (pa.x + 3 * c1.x + 3 * c2.x + pb.x) / 8,
    y: (pa.y + 3 * c1.y + 3 * c2.y + pb.y) / 8,
  };
  const startDir = unit({ x: pa.x - c1.x, y: pa.y - c1.y });
  const endDir = unit({ x: pb.x - c2.x, y: pb.y - c2.y });
  return { d, start: { pt: pa, dir: startDir }, end: { pt: pb, dir: endDir }, mid };
}

/** Merge two boxes into their bounding union. */
export function unionBox(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

/** Translate a box. */
export function shiftBox(b: Box, dx: number, dy: number): Box {
  return { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h };
}
