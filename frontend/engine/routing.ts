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

// ------------------------------------------------------------ avoidance

export type SideName = "top" | "right" | "bottom" | "left";

/** A waypoint with the direction the route travels THROUGH it. */
export interface DetourPoint extends Pt {
  axis: "v" | "h";
}

export interface DetourRoute {
  points: DetourPoint[];
  startSide: SideName;
  endSide: SideName;
  /** Unit tangents of the route arriving at each end (pointing into the
   *  node), matching RouteEnd.dir. */
  startDir: Pt;
  endDir: Pt;
}

/** Does the axis-aligned box `b` (inflated by `pad`) meet the segment p→q? */
export function segmentHitsBox(p: Pt, q: Pt, b: Box, pad = 0): boolean {
  const left = b.x - pad;
  const right = b.x + b.w + pad;
  const top = b.y - pad;
  const bottom = b.y + b.h + pad;
  // Liang-Barsky clipping of the segment against the box.
  let t0 = 0;
  let t1 = 1;
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const clip = (dir: number, dist: number): boolean => {
    // dir: -1 for "p + t*d < left/top" style bounds, handled by sign of d
    if (dir === 0) return dist >= 0;
    const t = dist / dir;
    if (dir < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return (
    clip(-dx, p.x - left) &&
    clip(dx, right - p.x) &&
    clip(-dy, p.y - top) &&
    clip(dy, bottom - p.y)
  );
}

function sidePoint(box: Box, side: SideName, gap: number): Pt {
  switch (side) {
    case "top":
      return { x: box.x + box.w / 2, y: box.y - gap };
    case "bottom":
      return { x: box.x + box.w / 2, y: box.y + box.h + gap };
    case "left":
      return { x: box.x - gap, y: box.y + box.h / 2 };
    default:
      return { x: box.x + box.w + gap, y: box.y + box.h / 2 };
  }
}

/**
 * An orthogonal detour for an edge whose straight route is blocked: over
 * the top or under the bottom (around the left/right for mostly vertical
 * edges), re-anchored on both nodes' facing sides. `obstacles` excludes
 * the two end boxes. Returns null when the straight route is clear.
 */
export function detourRoute(
  a: Box,
  b: Box,
  obstacles: Box[],
  opts: { lane?: number; laneGap?: number; margin?: number; gap?: number } = {},
): DetourRoute | null {
  const margin = opts.margin ?? 8;
  const gap = opts.gap ?? 1;
  const ca = boxCenter(a);
  const cb = boxCenter(b);
  const horizontal = Math.abs(cb.x - ca.x) >= Math.abs(cb.y - ca.y);
  const straightA = borderAnchor(cb, a);
  const straightB = borderAnchor(ca, b);
  const blocked = obstacles.filter((o) => segmentHitsBox(straightA, straightB, o, margin));
  if (blocked.length === 0) return null;

  const u = blocked.reduce((acc, o) => unionBox(acc, o));
  const laneShift = (opts.lane ?? 0) * (opts.laneGap ?? 18);
  // A polyline through the waypoints; reject a candidate whose detour
  // segments cross yet another obstacle when the alternative is clear.
  const blockersOf = (pts: Pt[]): number => {
    let n = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      for (const o of obstacles) if (segmentHitsBox(pts[i] as Pt, pts[i + 1] as Pt, o, margin)) n++;
    }
    return n;
  };
  const build = (side: "top" | "bottom" | "left" | "right"): DetourRoute => {
    const verticalLegs = side === "top" || side === "bottom";
    const sign = side === "top" || side === "left" ? -1 : 1;
    const p0 = sidePoint(a, side, gap);
    const p3 = sidePoint(b, side, gap);
    let across: number;
    if (side === "top") across = u.y - margin + laneShift;
    else if (side === "bottom") across = u.y + u.h + margin + laneShift;
    else if (side === "left") across = u.x - margin + laneShift;
    else across = u.x + u.w + margin + laneShift;
    // The detour line must also clear both end nodes' own extents.
    if (side === "top") across = Math.min(across, a.y - margin, b.y - margin);
    if (side === "bottom") across = Math.max(across, a.y + a.h + margin, b.y + b.h + margin);
    if (side === "left") across = Math.min(across, a.x - margin, b.x - margin);
    if (side === "right") across = Math.max(across, a.x + a.w + margin, b.x + b.w + margin);
    const points: DetourPoint[] = verticalLegs
      ? [
          { x: p0.x, y: p0.y, axis: "v" },
          { x: p0.x, y: across, axis: "h" },
          { x: p3.x, y: across, axis: "v" },
          { x: p3.x, y: p3.y, axis: "v" },
        ]
      : [
          { x: p0.x, y: p0.y, axis: "h" },
          { x: across, y: p0.y, axis: "v" },
          { x: across, y: p3.y, axis: "h" },
          { x: p3.x, y: p3.y, axis: "h" },
        ];
    // Into the node at each end: opposite of the outward heading at the
    // start, the final heading at the end (both are -sign).
    const startDir = verticalLegs ? { x: 0, y: -sign } : { x: -sign, y: 0 };
    const endDir = verticalLegs ? { x: 0, y: -sign } : { x: -sign, y: 0 };
    return { points, startSide: side, endSide: side, startDir, endDir };
  };
  const candidates: DetourRoute[] = horizontal
    ? [build("top"), build("bottom")]
    : [build("left"), build("right")];
  // Prefer the clear candidate; among blocked ones the one with fewer
  // crossings; ties go to the first (top/left).
  const scored = candidates.map((c) => ({ c, n: blockersOf(c.points) }));
  scored.sort((p, q) => p.n - q.n);
  return (scored[0] as { c: DetourRoute }).c;
}

/** A polyline through `points` as an SVG path with rounded corners. */
export function polylinePath(points: Pt[], radius = 8): string {
  if (points.length < 2) return "";
  const f = (n: number): string => String(Math.round(n * 100) / 100);
  let d = `M${f(points[0]!.x)} ${f(points[0]!.y)}`;
  for (let i = 1; i + 1 < points.length; i++) {
    const prev = points[i - 1]!;
    const cur = points[i]!;
    const next = points[i + 1]!;
    const inLen = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const outLen = Math.hypot(next.x - cur.x, next.y - cur.y);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    const inU = { x: (cur.x - prev.x) / (inLen || 1), y: (cur.y - prev.y) / (inLen || 1) };
    const outU = { x: (next.x - cur.x) / (outLen || 1), y: (next.y - cur.y) / (outLen || 1) };
    d += `L${f(cur.x - inU.x * r)} ${f(cur.y - inU.y * r)}Q${f(cur.x)} ${f(cur.y)} ${f(cur.x + outU.x * r)} ${f(cur.y + outU.y * r)}`;
  }
  const last = points[points.length - 1]!;
  d += `L${f(last.x)} ${f(last.y)}`;
  return d;
}

/** Point at half the polyline's length, and the unit tangent there. */
export function polylineMid(points: Pt[]): { mid: Pt; dir: Pt } {
  const lens: number[] = [];
  let total = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const l = Math.hypot(points[i + 1]!.x - points[i]!.x, points[i + 1]!.y - points[i]!.y);
    lens.push(l);
    total += l;
  }
  let want = total / 2;
  for (let i = 0; i < lens.length; i++) {
    const l = lens[i] ?? 0;
    if (want <= l || i === lens.length - 1) {
      const t = l > 0 ? want / l : 0;
      const p = points[i]!;
      const q = points[i + 1]!;
      return {
        mid: { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t },
        dir: { x: (q.x - p.x) / (l || 1), y: (q.y - p.y) / (l || 1) },
      };
    }
    want -= l;
  }
  const p = points[0]!;
  return { mid: { x: p.x, y: p.y }, dir: { x: 1, y: 0 } };
}
