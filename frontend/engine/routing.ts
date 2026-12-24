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
  /** Point on the curve at t = 0.5 (the preferred label position). */
  mid: Pt;
  /** The cubic's four points (start, control 1, control 2, end), to
   *  sample the curve - for label placement. */
  curve: [Pt, Pt, Pt, Pt];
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

function fmt(n: number): string {
  const r = Math.round(n * 100) / 100;
  return String(r);
}

/** Outward unit normal of a box side (pointing into free space). */
export function sideNormalOut(side: SideName): Pt {
  switch (side) {
    case "top":
      return { x: 0, y: -1 };
    case "bottom":
      return { x: 0, y: 1 };
    case "left":
      return { x: -1, y: 0 };
    default:
      return { x: 1, y: 0 };
  }
}

/** Which side of `box` a border point `p` lies on (nearest side as tie-break). */
export function sideOfPoint(box: Box, p: Pt): SideName {
  const dLeft = Math.abs(p.x - box.x);
  const dRight = Math.abs(p.x - (box.x + box.w));
  const dTop = Math.abs(p.y - box.y);
  const dBottom = Math.abs(p.y - (box.y + box.h));
  const m = Math.min(dLeft, dRight, dTop, dBottom);
  if (m === dLeft) return "left";
  if (m === dRight) return "right";
  if (m === dTop) return "top";
  return "bottom";
}

/**
 * Slide a point on one side of `box` along that side by `lateral` (in the
 * direction of `sideTangent`), clamped inside the side's own span inset
 * from the corners, and offset outward along the side normal by `pad`.
 * Unlike shifting perpendicular to the route (which pushes anchors off
 * narrow boxes into space), the result ALWAYS sits on the box's side line.
 */
export function slideOnSide(
  box: Box,
  side: SideName,
  lateral: number,
  pad = 0,
  inset = 4,
  base?: Pt,
): { pt: Pt; side: SideName } {
  const n = sideNormalOut(side);
  const verticalSide = n.x !== 0;
  const lo = verticalSide ? box.y : box.x;
  const hi = verticalSide ? box.y + box.h : box.x + box.w;
  const ins = Math.min(inset, Math.max(0, (hi - lo) / 4));
  const baseAlong =
    base !== undefined
      ? verticalSide
        ? base.y
        : base.x
      : (lo + hi) / 2;
  const along = Math.min(hi - ins, Math.max(lo + ins, baseAlong + lateral));
  const pt: Pt = verticalSide
    ? { x: n.x > 0 ? box.x + box.w + pad : box.x - pad, y: along }
    : { x: along, y: n.y > 0 ? box.y + box.h + pad : box.y - pad };
  return { pt, side };
}

/**
 * Lateral spacing per lane unit on a side of length `sideLen`. Uses
 * `laneGap` when the side is long enough; when a narrow side cannot fit
 * `2 * laneMax + 1` lane offsets at `laneGap` it compresses the step so
 * lanes spread EVENLY inside the side's inset span instead of clamping
 * onto the same corner point and stacking their arrowheads on each other.
 */
export function laneStepFor(sideLen: number, laneGap: number, laneMax = 0, inset = 4): number {
  if (!laneMax || laneMax <= 0) return laneGap;
  const usable = Math.max(0, sideLen - 2 * Math.min(inset, sideLen / 4));
  return Math.min(laneGap, usable / (2 * laneMax));
}

/**
 * How far outside `box`'s border a base path endpoint `from` sits, measured
 * as Euclidean distance to the rectangle (`0` on or inside the border),
 * clamped to [0, 24]. Deliberately NOT the distance along the curve tangent
 * to enter the box: on a curve leaving at a shallow angle that ray travels
 * 40+ units sideways before entering, which would push the re-routed anchor
 * 40 units out into space. Euclidean clearance keeps on-border starts at 0
 * and mermaid's arrowhead path ends at their real ~13.5px clearance.
 */
export function borderGapToBox(from: Pt, box: Box): number {
  const dx = Math.max(box.x - from.x, 0, from.x - (box.x + box.w));
  const dy = Math.max(box.y - from.y, 0, from.y - (box.y + box.h));
  return Math.min(24, Math.hypot(dx, dy));
}

/**
 * Route an edge from `a` to `b`. Either end may be a Box (a node: the
 * anchor sits on its border) or a fixed Pt (an end without a node box,
 * e.g. a transition to `[*]` or a subgraph boundary: the original anchor
 * point is kept). `lane` slides box anchors ALONG their side border by
 * `lane * laneGap` (clamped inside the side span) so parallel edges stay
 * attached to their boxes. `startGap`/`endGap` pull the path endpoints
 * that far outside the box border along its normal (mermaid's own paths
 * stop short of the border and their arrowhead tips extend past the path
 * end - pull the path end back by the measured gap so the arrow tip lands
 * right outside the new border instead of inside the box). Returns null
 * for a degenerate route (both ends the same point).
 */
export function routeEdge(
  a: Box | Pt,
  b: Box | Pt,
  opts: {
    lane?: number;
    laneGap?: number;
    /** Largest |lane| among this edge's parallel siblings: lets narrow
     *  sides compress lane spacing evenly instead of piling lanes onto
     *  the clamped corner. */
    laneMax?: number;
    startGap?: number;
    endGap?: number;
  } = {},
): Route | null {
  const ca = "w" in a ? boxCenter(a) : a;
  const cb = "w" in b ? boxCenter(b) : b;
  if (Math.abs(cb.x - ca.x) < 1e-6 && Math.abs(cb.y - ca.y) < 1e-6) return null;
  const laneGap = opts.laneGap ?? 18;
  const laneMax = opts.laneMax ?? 0;
  const lane = opts.lane ?? 0;
  let paBorder: Pt;
  let pbBorder: Pt;
  let outA: Pt;
  let outB: Pt;
  if ("w" in a) {
    const baseA = borderAnchor(cb, a);
    const sideA = sideOfPoint(a, baseA);
    const nA = sideNormalOut(sideA);
    const sideLenA = nA.x !== 0 ? a.h : a.w;
    const stepA = laneStepFor(sideLenA, laneGap, laneMax, 4);
    // Slide directly by lane * step along the side's own axis (no projection
    // onto perp, which shrinks lane spacing to ~0 on diagonal approaches).
    const latA = lane * stepA;
    // When lanes compress on a narrow side, centre the fan-out on the
    // side's midpoint so offsets stay symmetric inside the side span.
    const anchorBaseA = laneMax > 0 && stepA < laneGap ? undefined : baseA;
    paBorder = slideOnSide(a, sideA, latA, 0, 4, anchorBaseA).pt;
    outA = nA;
  } else {
    paBorder = a;
    outA = unit({ x: cb.x - a.x, y: cb.y - a.y });
  }
  if ("w" in b) {
    const baseB = borderAnchor(ca, b);
    const sideB = sideOfPoint(b, baseB);
    const nB = sideNormalOut(sideB);
    const sideLenB = nB.x !== 0 ? b.h : b.w;
    const stepB = laneStepFor(sideLenB, laneGap, laneMax, 4);
    const latB = lane * stepB;
    const anchorBaseB = laneMax > 0 && stepB < laneGap ? undefined : baseB;
    pbBorder = slideOnSide(b, sideB, latB, 0, 4, anchorBaseB).pt;
    outB = nB;
  } else {
    pbBorder = b;
    outB = unit({ x: cb.x - a.x, y: cb.y - a.y });
  }
  const startGap = "w" in a ? (opts.startGap ?? 0) : 0;
  const endGap = "w" in b ? (opts.endGap ?? 0) : 0;
  // Path endpoints sit `gap` outside the side border along its normal;
  // direction `dir` points INTO the box (opposite `out`), matching
  // collectEdgeFacts' pathEnds convention for marker rotation.
  const pa = { x: paBorder.x + outA.x * startGap, y: paBorder.y + outA.y * startGap };
  const pb = { x: pbBorder.x + outB.x * endGap, y: pbBorder.y + outB.y * endGap };
  const dist = Math.hypot(pb.x - pa.x, pb.y - pa.y);
  const handle = Math.max(4, dist / 2);
  const c1 = { x: pa.x + outA.x * handle, y: pa.y + outA.y * handle };
  const c2 = { x: pb.x + outB.x * handle, y: pb.y + outB.y * handle };
  const d =
    `M${fmt(pa.x)} ${fmt(pa.y)}` +
    `C${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(pb.x)} ${fmt(pb.y)}`;
  const curve: [Pt, Pt, Pt, Pt] = [pa, c1, c2, pb];
  const mid = cubicPoint(curve, 0.5);
  const startDir = unit({ x: pa.x - c1.x, y: pa.y - c1.y });
  const endDir = unit({ x: pb.x - c2.x, y: pb.y - c2.y });
  return { d, start: { pt: pa, dir: startDir }, end: { pt: pb, dir: endDir }, mid, curve };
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
  opts: {
    lane?: number;
    laneGap?: number;
    laneMax?: number;
    margin?: number;
    gap?: number;
    startGap?: number;
    endGap?: number;
  } = {},
): DetourRoute | null {
  const margin = opts.margin ?? 8;
  const gap = opts.gap ?? 1;
  const startGap = opts.startGap ?? gap;
  const endGap = opts.endGap ?? gap;
  const ca = boxCenter(a);
  const cb = boxCenter(b);
  const horizontal = Math.abs(cb.x - ca.x) >= Math.abs(cb.y - ca.y);
  const straightA = borderAnchor(cb, a);
  const straightB = borderAnchor(ca, b);
  const blocked = obstacles.filter((o) => segmentHitsBox(straightA, straightB, o, margin));
  if (blocked.length === 0) return null;

  const u = blocked.reduce((acc, o) => unionBox(acc, o));
  const laneGap = opts.laneGap ?? 18;
  const laneNum = opts.lane ?? 0;
  const laneShift = laneNum * laneGap;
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
    // Lane offsets slide the end anchors ALONG the box side (clamped inside
    // its span) so parallel detours neither leave their boxes nor overlap
    // on a single shared exit leg. Detour sides run perpendicular to the
    // center line (top/bottom for a horizontal route), so their tangent is
    // along the route direction: slide monotonically by lane * step on each.
    const nSide = sideNormalOut(side);
    const verticalSide = nSide.x !== 0;
    const laneMax = opts.laneMax ?? 0;
    const stepA = laneStepFor(verticalSide ? a.h : a.w, laneGap, laneMax, 4);
    const stepB = laneStepFor(verticalSide ? b.h : b.w, laneGap, laneMax, 4);
    const p0 = slideOnSide(a, side, (opts.lane ?? 0) * stepA, startGap).pt;
    const p3 = slideOnSide(b, side, (opts.lane ?? 0) * stepB, endGap).pt;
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

// ------------------------------------------------------ label placement

/** Point on the cubic bezier `c` (start, control 1, control 2, end) at `t`. */
export function cubicPoint(c: readonly [Pt, Pt, Pt, Pt], t: number): Pt {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const k = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * c[0].x + b * c[1].x + k * c[2].x + d * c[3].x,
    y: a * c[0].y + b * c[1].y + k * c[2].y + d * c[3].y,
  };
}

/** `steps` + 1 points along a cubic, from t = `from` to t = `to`. */
export function sampleCubic(
  c: readonly [Pt, Pt, Pt, Pt],
  steps = 16,
  from = 0.1,
  to = 0.9,
): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i += 1) {
    out.push(cubicPoint(c, from + ((to - from) * i) / steps));
  }
  return out;
}

/** Points along a polyline: every segment in `perSegment` steps. */
export function samplePolyline(points: Pt[], perSegment = 8): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i + 1 < points.length; i += 1) {
    const a = points[i] as Pt;
    const b = points[i + 1] as Pt;
    for (let k = 0; k < perSegment; k += 1) {
      out.push({ x: a.x + ((b.x - a.x) * k) / perSegment, y: a.y + ((b.y - a.y) * k) / perSegment });
    }
  }
  const last = points[points.length - 1];
  if (last) out.push({ x: last.x, y: last.y });
  return out;
}

/** True when the two boxes share area (touching edges do not count). */
export function boxesOverlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** The label box centred on `p` (`half` = half the label's size), `margin`
 *  of clear space around it. */
export function labelBoxAt(p: Pt, half: { w: number; h: number }, margin = 2): Box {
  const w = half.w + margin;
  const h = half.h + margin;
  return { x: p.x - w, y: p.y - h, w: 2 * w, h: 2 * h };
}

export interface LabelPlacement {
  /** Where the label belongs on its edge (the route's midpoint). */
  preferred: Pt;
  /** Points along the edge's route to try instead, in route order. */
  samples: Pt[];
  /** Half the label's size. */
  half: { w: number; h: number };
  /** Boxes a label must not touch (every node). */
  obstacles: Box[];
  /** Label boxes already placed (for other edges) - kept clear too. */
  placed?: Box[];
  /** When no point ON the route is clear, try beside it: the label centre
   *  this far out from the line, beyond the label's own extent. (undefined:
   *  never leave the route.) */
  sideGap?: number;
}

/**
 * Where an edge label goes: the preferred point when its box touches
 * neither an obstacle nor a label already placed; otherwise the sampled
 * route point nearest to it that is clear - the label stays ON its edge.
 * When the whole route is covered and `sideGap` is given, the nearest clear
 * point beside the route (a label next to its edge still reads as its
 * label; one under a node does not). The preferred point when nothing is
 * clear: better an overlapping label than one that leaves its edge.
 */
export function placeLabel(p: LabelPlacement): Pt {
  const free = (at: Pt): boolean => {
    const box = labelBoxAt(at, p.half);
    if (p.obstacles.some((o) => boxesOverlap(box, o))) return false;
    return !(p.placed ?? []).some((o) => boxesOverlap(box, o));
  };
  const nearest = (candidates: Pt[]): Pt | null => {
    let best: Pt | null = null;
    let bestDist = Infinity;
    for (const s of candidates) {
      if (!free(s)) continue;
      const dist = Math.hypot(s.x - p.preferred.x, s.y - p.preferred.y);
      if (dist < bestDist) {
        best = s;
        bestDist = dist;
      }
    }
    return best;
  };
  if (free(p.preferred)) return p.preferred;
  const onRoute = nearest(p.samples);
  if (onRoute || p.sideGap === undefined) return onRoute ?? p.preferred;
  // beside the route: at every sample, off the line on both sides
  const beside: Pt[] = [];
  for (let i = 0; i < p.samples.length; i += 1) {
    const s = p.samples[i] as Pt;
    const prev = p.samples[Math.max(0, i - 1)] as Pt;
    const next = p.samples[Math.min(p.samples.length - 1, i + 1)] as Pt;
    const len = Math.hypot(next.x - prev.x, next.y - prev.y);
    if (len < 1e-6) continue;
    const tx = (next.x - prev.x) / len;
    const ty = (next.y - prev.y) / len;
    // the label's extent across the route (its height on a horizontal
    // leg, its width on a vertical one)
    const across = Math.abs(tx) >= Math.abs(ty) ? p.half.h : p.half.w;
    const d = across + p.sideGap;
    beside.push({ x: s.x - ty * d, y: s.y + tx * d }, { x: s.x + ty * d, y: s.y - tx * d });
  }
  return nearest(beside) ?? p.preferred;
}
