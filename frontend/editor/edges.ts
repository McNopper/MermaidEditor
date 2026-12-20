// Edge geometry for every routed family (flowchart, class, state, ER,
// mindmap): collects per-edge DOM facts at render time (path, arrowhead /
// cardinality markers, label), and applies routes produced by the pure
// router (engine/routing.ts) — at render for pinned nodes and live during
// drags. Mermaid positions markers and labels with absolute coordinates,
// so a route moves them by transform relative to their collected bases.

import {
  polylineMid,
  polylinePath,
  routeEdge,
  shiftPathD,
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
  markers: MarkerGeom[];
  labelEl: SVGGElement | null;
  /** Label center in root user units at render (null: no label). */
  labelCenter: Pt | null;
  /** Lane among parallel edges (assigned per render). */
  lane: number;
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
): EdgeFacts {
  const baseD = pathEl.getAttribute("d") ?? lineD(pathEl);
  // Sample the original arrival directions from the rendered path.
  const ends = pathEnds(pathEl, svg);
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
    selfLoop: from !== null && from === to,
    pathEl,
    baseD,
    baseStart: ends.start,
    baseEnd: ends.end,
    markers,
    labelEl,
    labelCenter: labelEl ? rectCenter(rootRect(labelEl, svg)) : null,
    lane: 0,
    touched: false,
    avoided: false,
  };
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
 *  around the center line (0, -1, +1, -2, ...). */
export function assignLanes(edges: Iterable<EdgeFacts>): void {
  const groups = new Map<string, EdgeFacts[]>();
  for (const e of edges) {
    if (!e.from || !e.to || e.selfLoop) {
      e.lane = 0;
      continue;
    }
    const k = e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`;
    const list = groups.get(k) ?? [];
    list.push(e);
    groups.set(k, list);
  }
  for (const list of groups.values()) {
    list.forEach((e, i) => {
      e.lane = i === 0 ? 0 : (i % 2 === 1 ? -1 : 1) * Math.ceil(i / 2);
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

/** Apply a router route: path, ghost, markers (translate + rotate about
 *  their anchor) and label (moved to the curve midpoint). */
export function applyRoute(edge: EdgeFacts, route: NonNullable<ReturnType<typeof routeEdge>>, target: RouteTarget): void {
  placeEnds(edge, route.start, route.end, route.mid, route.d, target);
}

/** Apply an avoidance detour (orthogonal polyline around obstacles). */
export function applyDetour(edge: EdgeFacts, detour: DetourRoute, target: RouteTarget): void {
  const first = detour.points[0] ?? detour.points[detour.points.length - 1];
  const last = detour.points[detour.points.length - 1] ?? first;
  if (!first || !last) return;
  placeEnds(
    edge,
    { pt: first, dir: detour.startDir },
    { pt: last, dir: detour.endDir },
    polylineMid(detour.points).mid,
    polylinePath(detour.points),
    target,
  );
}

/** Shift an edge's anchors (self-loops, fixed ends): path via path surgery,
 *  markers and label by the matching offsets. */
export function applyShift(edge: EdgeFacts, start: Pt, end: Pt, target: RouteTarget): void {
  const d = shiftPathD(edge.baseD, { start, end });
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
