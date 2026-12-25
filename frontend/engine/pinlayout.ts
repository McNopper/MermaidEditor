// Pin-aware layout post-pass. mermaid 13's built-in `layered` engine ignores
// `LayoutNode.pin` (it warns LAYOUT_PIN_IGNORED); the editor registers a
// layout plugin that runs `layered` and then applies this pass, so pinned
// nodes sit where the author put them, their edges are routed between the
// final boxes at layout time (arrowheads, labels and the viewBox included),
// and groups grow around moved members. Pure structural math - the caller
// adapts mermaid's LayoutGraph/LayoutModel shapes (which are structurally
// compatible with the interfaces below).

import { labelBoxAt, placeLabel, polylineMid, samplePolyline, type Box as PinBox } from "./routing";
import type { LayoutGraph, LayoutModel } from "@mermaid-js/core/layout";
import { honourSides } from "@mermaid-js/core/layout/sides";
import { portPinKey } from "./flowchart";
import type { PortPin, PortSide, PortSpec } from "./types";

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
  /** The side each end leaves/enters by (mermaid's `LayoutEdge.sides` -
   *  read by `honourSides`). */
  sides?: { source?: PinSide; target?: PinSide };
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

/** Room a group keeps around its members. */
const GROUP_PAD = 8;
/** Room the drawing keeps around its outermost boxes. */
const DRAW_PAD = 8;
/** How far a label that cannot sit on its route is placed beside it. */
const LABEL_SIDE_GAP = 6;

/** Translate every element of a pin model rigidly (nodes, groups,
 *  labels and route points), undoing `grow`'s margin shift. */
function translatePinModel(model: PinModel, dx: number, dy: number): void {
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return;
  for (const n of model.nodes.values()) {
    n.x += dx;
    n.y += dy;
  }
  for (const g of model.groups.values()) {
    g.x += dx;
    g.y += dy;
    g.title = { ...g.title, x: g.title.x + dx, y: g.title.y + dy };
  }
  for (const e of model.edges.values()) {
    for (const p of e.points) {
      p.x += dx;
      p.y += dy;
    }
    if (e.label) e.label = { ...e.label, x: e.label.x + dx, y: e.label.y + dy };
    const ext = e as unknown as { startLabel?: { x: number; y: number }; endLabel?: { x: number; y: number } };
    if (ext.startLabel) ext.startLabel = { ...ext.startLabel, x: ext.startLabel.x + dx, y: ext.startLabel.y + dy };
    if (ext.endLabel) ext.endLabel = { ...ext.endLabel, x: ext.endLabel.x + dx, y: ext.endLabel.y + dy };
  }
}

/** A node's axis-aligned box (its x/y is the centre). */
function boxOf(n: PinModelNode): PinBox {
  return { x: n.x - n.width / 2, y: n.y - n.height / 2, w: n.width, h: n.height };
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
export function applyPinsToModel(
  graph: PinGraph,
  model: PinModel,
  portPins: readonly PortPin[] = [],
): Set<string> {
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
  // Side and port choices for edges that must be re-drawn. A connection
  // always lands on its node's border; only edges that touch a moved node
  // (or carry an explicit connection choice) are re-drawn - every other
  // edge keeps the engine's own route, label and ports.
  const specByKey = new Map<string, PortPin>();
  for (const p of portPins) specByKey.set(p.key, p);
  const specs = new Map<string, PortPin>();
  const pairCounts = new Map<string, number>();
  for (const e of graph.edges) {
    const pair = `${e.source}>${e.target}`;
    const occ = pairCounts.get(pair) ?? 0;
    pairCounts.set(pair, occ + 1);
    const key = portPinKey(e.source, e.target, occ);
    const spec = specByKey.get(key);
    if (spec) specs.set(e.id, spec);
  }
  const anyPorts = specs.size > 0;
  if (moved.size === 0 && !anyPorts) return moved;

  for (const e of graph.edges) {
    const me = model.edges.get(e.id);
    if (!me) continue;
    if (e.source === e.target) {
      // Self-loop: keep the engine's loop shape, translated with the node.
      if (!moved.has(e.source)) continue;
      const d = delta.get(e.source) ?? { x: 0, y: 0 };
      for (const p of me.points) {
        p.x += d.x;
        p.y += d.y;
      }
      if (me.label) {
        me.label.x += d.x;
        me.label.y += d.y;
      }
    }
  }

  const edgesForSides = graph.edges.map((e) => {
    const copy = { ...e };
    if (e.source === e.target) return copy;
    const src = model.nodes.get(e.source);
    const tgt = model.nodes.get(e.target);
    const sMoved = moved.has(e.source);
    const tMoved = moved.has(e.target);
    const spec = specs.get(e.id);
    if (!sMoved && !tMoved && !spec) return copy;
    if (!src && !spec?.source) return copy;
    const sSide: PortSide =
      spec?.source?.side ?? (src && tgt ? portOf(src, tgt) : "right");
    const tSide: PortSide =
      spec?.target?.side ?? (src && tgt ? portOf(tgt, src) : "left");
    copy.sides = { source: sSide, target: tSide };
    return copy;
  });
  const anySides = edgesForSides.some((e) => e.sides !== undefined);
  const redrawnIds = new Set(
    edgesForSides.filter((e) => e.sides !== undefined).map((e) => e.id),
  );
  if (anySides) {
    // mermaid's own side router (D503, D718): stubs out of each side,
    // right angles around walls, labels beside the routes, ends ON the
    // exact box side lines so flowchart's renderer insets them onto the
    // shape's own outline (diamond slants, circle arcs, stadium curves).
    // honourSides's "keep layered's route" check compares layered's OLD
    // route (from before we moved the nodes!) against the new boxes and
    // would keep a route that no longer touches its nodes: clear `ports`
    // on the model routes we are replacing so every named-side route is
    // freshly drawn.
    for (const e of graph.edges) {
      const id = edgesForSides.find((x) => x.id === e.id)?.sides;
      if (!id) continue;
      const me = model.edges.get(e.id);
      if (me) (me as { ports: unknown }).ports = {};
    }
    const g = {
      ...graph,
      groups: (graph as { groups?: unknown[] }).groups ?? [],
      edges: edgesForSides,
    };
    // honourSides's internal `grow` rigidly translates the whole model to
    // keep route points inside its margin. Undo that translation so the
    // model stays in the pin coordinate frame: pinned nodes sit AT their
    // pins (no DOM wraps needed to pull them back) and every route stays
    // attached to its nodes.
    const refNode = model.nodes.values().next().value as PinModelNode | undefined;
    const refBefore = refNode ? { x: refNode.x, y: refNode.y } : null;
    honourSides(g as unknown as LayoutGraph, model as unknown as LayoutModel);
    const afterNode = refNode ? model.nodes.values().next().value as PinModelNode | undefined : undefined;
    if (refBefore && afterNode) {
      translatePinModel(model, refBefore.x - afterNode.x, refBefore.y - afterNode.y);
    }
  }

  // Explicit lateral position along a side: shift the end AND its stub
  // point together along the side's own axis, so the leg into the side
  // stays perpendicular (mermaid's drawRoute draws its S-curve from
  // there) and the end stays on the side line (so mermaid's renderer
  // still insets it onto the shape outline at that offset).
  const cornerRoom = Number(
    (graph as { metrics?: { corner?: number } }).metrics?.corner ?? 10,
  );
  const shiftEnd = (pts: PinRoutePoint[], endIndex: number, node: PinModelNode, spec: PortSpec, isSource: boolean): void => {
    const side = spec.side;
    const vertical = side === "left" || side === "right";
    const sideLen = vertical ? node.height : node.width;
    const ins = Math.min(Math.max(0, cornerRoom), sideLen / 4);
    const along = Math.min(sideLen - ins, Math.max(ins, spec.offset as number));
    const origin = vertical ? node.y - node.height / 2 : node.x - node.width / 2;
    const first = pts[endIndex];
    const second = pts[isSource ? endIndex + 1 : endIndex - 1];
    if (!first || !second) return;
    const cur = (vertical ? first.y : first.x) - origin;
    const d = along - cur;
    if (Math.abs(d) < 0.01) return;
    if (vertical) {
      first.y += d;
      second.y += d;
    } else {
      first.x += d;
      second.x += d;
    }
  };
  for (const e of graph.edges) {
    const spec = specs.get(e.id);
    if (!spec) continue;
    const me = model.edges.get(e.id);
    if (!me || me.points.length < 2) continue;
    const src = model.nodes.get(e.source);
    const tgt = model.nodes.get(e.target);
    if (src && spec.source?.offset !== undefined) {
      shiftEnd(me.points, 0, src, spec.source, true);
    }
    if (tgt && spec.target?.offset !== undefined) {
      shiftEnd(me.points, me.points.length - 1, tgt, spec.target, false);
    }
  }

  // Labels on re-routed edges stay on their route: mermaid's router places
  // them beside the new route when the graph carries the label's size
  // (flowchart always does); without a size, put the label at the new
  // route's own midpoint first, then keep clear of node boxes below.
  for (const e of graph.edges) {
    if (!redrawnIds.has(e.id)) continue;
    const me = model.edges.get(e.id);
    if (!me?.label || e.source === e.target) continue;
    if (e.label && e.label.width > 0) continue;
    const mid = polylineMid(me.points).mid;
    me.label = { ...me.label, x: mid.x, y: mid.y };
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
