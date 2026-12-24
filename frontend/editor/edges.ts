// Edge geometry for every routed family (flowchart, class, state, ER,
// mindmap): collects per-edge DOM facts at render time (path, arrowhead /
// cardinality markers, label), and applies routes produced by the pure
// router (engine/routing.ts) — at render for pinned nodes and live during
// drags. Mermaid positions markers and labels with absolute coordinates,
// so a route moves them by transform relative to their collected bases.

import {
  borderGapToBox,
  labelBoxAt,
  placeLabel,
  polylineMid,
  polylinePath,
  routeEdge,
  sampleCubic,
  samplePolyline,
  shiftPathD,
  translatePathD,
  type Box,
  type DetourRoute,
  type Pt,
  type RouteEnd,
} from "../engine";

export interface MarkerGeom {
  el: Element;
  /** Which anchor the marker rides. */
  end: "start" | "end";
  /** Original anchor (root user units) and arrival direction it was
   *  positioned against. */
  anchor: Pt;
  dir: Pt;
}

export interface EdgeFacts {
  key: string;
  /** Model node ids; null when an end has no node box (fixed anchor). */
  from: string | null;
  to: string | null;
  selfLoop: boolean;
  /** The drawn route. A sequence message is a `<line>` (no `d`): it is
   *  selectable, but its geometry belongs to the sequence shift logic -
   *  the router only handles paths. */
  pathEl: SVGPathElement | SVGLineElement;
  /** The untouched auto-layout path. */
  baseD: string;
  baseStart: RouteEnd;
  baseEnd: RouteEnd;
  /** How far outside each end's box border the base PATH endpoint sits
   *  (mermaid stops paths short of the border and extends arrowheads past
   *  the path end). Re-routes pull path endpoints back by this gap along
   *  the side normal so arrowhead tips land at mermaid's own clearance
   *  outside the new border instead of inside the box. 0 for ends without
   *  a node box or for self-loops. */
  startGap: number;
  endGap: number;
  markers: MarkerGeom[];
  labelEl: SVGGElement | null;
  /** Label center in root user units at render (null: no label). */
  labelCenter: Pt | null;
  /** Label size in root user units at render (0 x 0 without a label). */
  labelSize: { w: number; h: number };
  /** Lane among parallel edges (assigned per render). */
  lane: number;
  /** Largest |lane| among this edge's parallel siblings (0 when alone):
   *  lets narrow box sides spread lanes evenly instead of piling them up
   *  at a clamped corner. */
  laneMax: number;
  /** True once a route/shift was applied (so labels/markers reset right). */
  touched: boolean;
  /** True when, at render, another node sits on the straight route (the
   *  layout detoured it): a live drag of that node re-evaluates the edge. */
  avoided: boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** A DOM rect converted to svg-root user units. */
export function rootRect(el: Element, svg: SVGSVGElement): Box {
  const r = el.getBoundingClientRect();
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: r.left, y: r.top, w: r.width, h: r.height };
  const inv = ctm.inverse();
  const p1 = new DOMPoint(r.left, r.top).matrixTransform(inv);
  const p2 = new DOMPoint(r.right, r.bottom).matrixTransform(inv);
  return { x: p1.x, y: p1.y, w: p2.x - p1.x, h: p2.y - p1.y };
}

export function rectCenter(b: Box): Pt {
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

/** Collect the routing facts of one rendered edge. `container` is the
 *  group holding the path and its markers (g.edge / g.transition /
 *  g.relationshipLine); `labelEl` the outer label group, if any. */
export function collectEdgeFacts(
  svg: SVGSVGElement,
  key: string,
  container: Element | null,
  pathEl: SVGPathElement | SVGLineElement,
  labelEl: SVGGElement | null,
  from: string | null,
  to: string | null,
  boxOf?: (id: string | null) => Box | null,
): EdgeFacts {
  const baseD = pathEl.getAttribute("d") ?? lineD(pathEl);
  // Sample the original arrival directions from the rendered path.
  const ends = pathEnds(pathEl, svg);
  const selfLoop = from !== null && from === to;
  const fromBox = !selfLoop && boxOf ? boxOf(from) : null;
  const toBox = !selfLoop && boxOf ? boxOf(to) : null;
  const startGap = fromBox ? borderGapToBox(ends.start.pt, fromBox) : 0;
  const endGap = toBox ? borderGapToBox(ends.end.pt, toBox) : 0;
  const markers: MarkerGeom[] = [];
  if (container) {
    for (const el of container.querySelectorAll("path.marker, g.marker")) {
      if (el === pathEl) continue;
      const c = rectCenter(rootRect(el, svg));
      const dStart = Math.hypot(c.x - ends.start.pt.x, c.y - ends.start.pt.y);
      const dEnd = Math.hypot(c.x - ends.end.pt.x, c.y - ends.end.pt.y);
      const end = dStart <= dEnd ? "start" : "end";
      markers.push({ el, end, anchor: end === "start" ? ends.start.pt : ends.end.pt, dir: ends[end].dir });
    }
  }
  return {
    key,
    from,
    to,
    selfLoop,
    pathEl,
    baseD,
    baseStart: ends.start,
    baseEnd: ends.end,
    startGap,
    endGap,
    markers,
    labelEl,
    labelCenter: labelEl ? rectCenter(rootRect(labelEl, svg)) : null,
    labelSize: labelEl ? labelSizeOf(labelEl, svg) : { w: 0, h: 0 },
    lane: 0,
    laneMax: 0,
    touched: false,
    avoided: false,
  };
}

/** A label's drawn size in root user units: its background rect when it has
 *  one (mermaid draws `text + padding` - the box that actually collides),
 *  else its text, else the whole group. */
function labelSizeOf(labelEl: SVGGElement, svg: SVGSVGElement): { w: number; h: number } {
  const drawn = labelEl.querySelector("rect, foreignObject, text");
  const r = rootRect(drawn ?? labelEl, svg);
  return { w: Math.max(0, r.w), h: Math.max(0, r.h) };
}

/** Start/end anchors and arrival directions of a drawn route element (a
 *  path or a line), in root user units (sampled from the current geometry). */
function pathEnds(pathEl: SVGGeometryElement, svg: SVGSVGElement): { start: RouteEnd; end: RouteEnd } {
  const len = pathEl.getTotalLength();
  const toRoot = (p: DOMPoint): Pt => {
    const m = pathEl.getScreenCTM();
    const s = svg.getScreenCTM();
    if (!m || !s) return { x: p.x, y: p.y };
    const q = new DOMPoint(p.x, p.y).matrixTransform(m).matrixTransform(s.inverse());
    return { x: q.x, y: q.y };
  };
  const unit = (v: Pt): Pt => {
    const l = Math.hypot(v.x, v.y);
    return l > 1e-9 ? { x: v.x / l, y: v.y / l } : { x: 0, y: 1 };
  };
  const p0 = toRoot(pathEl.getPointAtLength(0));
  const p1 = toRoot(pathEl.getPointAtLength(Math.min(1, len)));
  const pn = toRoot(pathEl.getPointAtLength(len));
  const pm = toRoot(pathEl.getPointAtLength(Math.max(0, len - 1)));
  return {
    start: { pt: p0, dir: unit({ x: p0.x - p1.x, y: p0.y - p1.y }) },
    end: { pt: pn, dir: unit({ x: pn.x - pm.x, y: pn.y - pm.y }) },
  };
}

/** Lanes for parallel edges: edges sharing an undirected node pair zigzag
 *  around the center line (0, -1, +1, -2, ...). Also records each group's
 *  largest |lane| so narrow sides can spread lanes without clamping two
 *  lanes onto the same point. */
export function assignLanes(edges: Iterable<EdgeFacts>): void {
  const groups = new Map<string, EdgeFacts[]>();
  for (const e of edges) {
    if (!e.from || !e.to || e.selfLoop) {
      e.lane = 0;
      e.laneMax = 0;
      continue;
    }
    const k = e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`;
    const list = groups.get(k) ?? [];
    list.push(e);
    groups.set(k, list);
  }
  for (const list of groups.values()) {
    const lMax = list.length > 1 ? Math.ceil((list.length - 1) / 2) : 0;
    list.forEach((e, i) => {
      e.lane = i === 0 ? 0 : (i % 2 === 1 ? -1 : 1) * Math.ceil(i / 2);
      e.laneMax = lMax;
    });
  }
}

export interface RouteTarget {
  /** The ghost hit path, kept in sync with the route. */
  ghost?: SVGPathElement | null;
}

/** Place markers and label for a route between the given ends. */
function placeEnds(
  edge: EdgeFacts,
  start: RouteEnd,
  end: RouteEnd,
  labelAt: Pt | null,
  d: string,
  target: RouteTarget,
): void {
  edge.pathEl.setAttribute("d", d);
  if (target.ghost) target.ghost.setAttribute("d", d);
  for (const m of edge.markers) {
    const oldAnchor = m.anchor;
    const newEnd = m.end === "start" ? start : end;
    const dx = newEnd.pt.x - oldAnchor.x;
    const dy = newEnd.pt.y - oldAnchor.y;
    const a0 = Math.atan2(m.dir.y, m.dir.x);
    const a1 = Math.atan2(newEnd.dir.y, newEnd.dir.x);
    const deg = ((a1 - a0) * 180) / Math.PI;
    (m.el as SVGElement).setAttribute(
      "transform",
      `translate(${dx} ${dy}) rotate(${deg} ${oldAnchor.x} ${oldAnchor.y})`,
    );
  }
  if (edge.labelEl && edge.labelCenter && labelAt) {
    edge.labelEl.setAttribute(
      "transform",
      `translate(${labelAt.x - edge.labelCenter.x} ${labelAt.y - edge.labelCenter.y})`,
    );
  }
  edge.touched = true;
}

/** What a routed edge's label must keep clear of during one routing pass. */
export interface LabelAvoid {
  /** Every node box (root user units, at its current position). */
  obstacles: Box[];
  /** Label boxes placed so far in this pass. */
  placed: Box[];
}

/** How far a label that cannot sit on its route is placed beside it. */
const LABEL_SIDE_GAP = 6;

/**
 * The label's position for a route: the preferred point, or the nearest
 * clear point along the route's samples (off the nodes and the labels
 * placed before it). The chosen box joins `avoid.placed`. No label, or no
 * `avoid`: the preferred point.
 */
function labelPosition(edge: EdgeFacts, preferred: Pt, samples: Pt[], avoid?: LabelAvoid): Pt {
  if (!edge.labelEl || !avoid) return preferred;
  const half = { w: edge.labelSize.w / 2, h: edge.labelSize.h / 2 };
  const at = placeLabel({
    preferred,
    samples,
    half,
    obstacles: avoid.obstacles,
    placed: avoid.placed,
    sideGap: LABEL_SIDE_GAP,
  });
  avoid.placed.push(labelBoxAt(at, half));
  return at;
}

/** Apply a router route: path, ghost, markers (translate + rotate about
 *  their anchor) and label (on the curve - its midpoint when clear). */
export function applyRoute(
  edge: EdgeFacts,
  route: NonNullable<ReturnType<typeof routeEdge>>,
  target: RouteTarget,
  avoid?: LabelAvoid,
): void {
  const labelAt = labelPosition(edge, route.mid, sampleCubic(route.curve), avoid);
  placeEnds(edge, route.start, route.end, labelAt, route.d, target);
}

/** Apply an avoidance detour (orthogonal polyline around obstacles). */
export function applyDetour(
  edge: EdgeFacts,
  detour: DetourRoute,
  target: RouteTarget,
  avoid?: LabelAvoid,
): void {
  const first = detour.points[0] ?? detour.points[detour.points.length - 1];
  const last = detour.points[detour.points.length - 1] ?? first;
  if (!first || !last) return;
  const labelAt = labelPosition(edge, polylineMid(detour.points).mid, samplePolyline(detour.points), avoid);
  placeEnds(
    edge,
    { pt: first, dir: detour.startDir },
    { pt: last, dir: detour.endDir },
    labelAt,
    polylinePath(detour.points),
    target,
  );
}

/** Shift an edge's anchors (self-loops, fixed ends): path via path surgery,
 *  markers and label by the matching offsets. */
export function applyShift(edge: EdgeFacts, start: Pt, end: Pt, target: RouteTarget): void {
  // Equal deltas on both ends mean a rigid translation (a self-loop riding
  // its node): move EVERY point, not just the end vertices - mermaid's
  // self-loops are L/A polylines, so moving only the endpoints tears the
  // loop away from its own arrowhead.
  const whole = Math.abs(start.x - end.x) < 1e-6 && Math.abs(start.y - end.y) < 1e-6;
  const d = whole ? translatePathD(edge.baseD, start.x, start.y) : shiftPathD(edge.baseD, { start, end });
  edge.pathEl.setAttribute("d", d);
  if (target.ghost) target.ghost.setAttribute("d", d);
  for (const m of edge.markers) {
    const off = m.end === "start" ? start : end;
    (m.el as SVGElement).setAttribute("transform", `translate(${off.x} ${off.y})`);
  }
  if (edge.labelEl && edge.labelCenter) {
    const mx = (start.x + end.x) / 2;
    const my = (start.y + end.y) / 2;
    edge.labelEl.setAttribute(
      "transform",
      `translate(${mx} ${my})`,
    );
  }
  edge.touched = true;
}

export function makeGhost(): SVGPathElement {
  const ghost = document.createElementNS(SVG_NS, "path");
  ghost.setAttribute("fill", "none");
  ghost.setAttribute("stroke", "transparent");
  return ghost;
}

/** Path data for an element without `d`: a `<line>` becomes `M x1 y1 L x2 y2`
 *  (sequence messages are lines), anything else an empty path. */
export function lineD(el: SVGPathElement | SVGLineElement): string {
  if (!(el instanceof SVGLineElement)) return "";
  const x1 = Number(el.getAttribute("x1") ?? 0);
  const y1 = Number(el.getAttribute("y1") ?? 0);
  const x2 = Number(el.getAttribute("x2") ?? 0);
  const y2 = Number(el.getAttribute("y2") ?? 0);
  return `M${x1} ${y1}L${x2} ${y2}`;
}
