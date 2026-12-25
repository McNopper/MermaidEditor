// The visual editor canvas: renders the mermaid text, applies the document's
// layout pins (official v13 `A@{ x, y }` for flowchart nodes, comment pins
// for every other visual family) by translating node containers and
// re-routing incident edges, and lays an interactive overlay on top:
// select, drag (with live edge re-routing), connect, inline rename, delete.

import mermaid from "mermaid";
import {
  borderAnchor,
  boxCenter,
  detourRoute,
  routeEdge,
  segmentHitsBox,
  shiftBox,
  sideOfPoint,
  unionBox,
  type Box,
  type DetourRoute,
} from "../engine/routing";
import { allItems } from "../engine/ops";
import { setLayoutPortPins } from "./pinlayoutPlugin";
import {
  blockMentionOf,
  blockStatements,
  chartPointOf,
  clampCoord,
  extractPortPins,
  gTaskByKey,
  portPinKeyOfEdge,
  quadAxisEnd,
  quadAxisStart,
  quadPointByKey,
  quadQuadrant,
  quadTitle,
} from "../engine";
import { mapEntities } from "./adapters";
import {
  applyDetour,
  applyRoute,
  applyShift,
  assignLanes,
  collectEdgeFacts,
  lineD,
  makeGhost,
  rootRect,
  type EdgeFacts,
  type LabelAvoid,
} from "./edges";
import { applySequenceShifts, collectSequenceFacts, type SequenceFacts } from "./seqdom";
import { ensureMermaid } from "./themes";
import type { MeDoc, MeOp, PortSpec, PortSide, Pt } from "../engine/types";

export type SelectionKind = "node" | "edge" | "group";
export interface Selection {
  kind: SelectionKind;
  key: string;
}

export interface RenderInfo {
  ok: boolean;
  error?: string;
  line?: number;
  column?: number;
  /** The exact text this render attempt used. */
  text?: string;
}

export interface CanvasHandlers {
  onSelect: (sel: Selection | null) => void;
  onOp: (op: MeOp) => void;
  /** A batch of ops applied as ONE undo step (subgraph drags). */
  onOps: (ops: MeOp[]) => void;
  /** Diagram-specific connect (addEdge / addMessage / addRel). */
  onConnect: (from: string, to: string) => void;
  onRendered: (info: RenderInfo) => void;
}

interface NodeGeom {
  key: string;
  el: SVGGElement;
  wrap: SVGGElement | null;
  baseDelta: Pt;
  /** VISIBLE box in svg-root user space (all transforms applied). */
  bbox: { x: number; y: number; w: number; h: number };
  /** Box in the CONTENT coordinate space (mermaid edge paths' space). */
  contentBox: { x: number; y: number; w: number; h: number };
  /** The element's own centre in svg-root user space where that is not the
   *  box centre: a quadrant chart point's dot (its label hangs below it). */
  anchor: Pt | null;
}

interface Geom {
  svg: SVGSVGElement;
  nodes: Map<string, NodeGeom>;
  edges: Map<string, EdgeFacts>;
  /** User-unit extent (viewBox), enforced as CSS pixel layout size. */
  userW: number;
  userH: number;
}

/** Model node ends of every routed edge, keyed by the adapter's edge key
 *  (flowchart edges, class/state/ER relations, mindmap parent links, block
 *  chain links - block keys must be here or a live block cell drag has no
 *  from/to boxes and leaves its arrows frozen behind). */
function modelEdgeEnds(doc: MeDoc): Map<string, { from: string | null; to: string | null }> {
  const out = new Map<string, { from: string | null; to: string | null }>();
  const m = doc.model;
  if (m.kind === "flowchart") {
    for (const e of m.edges) out.set(e.id, { from: e.from, to: e.to });
  } else if (m.kind === "class" || m.kind === "state" || m.kind === "er") {
    for (const r of m.rels) out.set(r.key, { from: r.from, to: r.to });
  } else if (m.kind === "mindmap") {
    const walk = (n: { key: string; children: { key: string; children: unknown[] }[] }): void => {
      for (const c of n.children) {
        out.set(`edge:n:${c.key}`, { from: n.key, to: c.key });
        walk(c as { key: string; children: { key: string; children: unknown[] }[] });
      }
    };
    walk(m.root);
  } else if (m.kind === "block") {
    for (const s of blockStatements(m.items)) {
      if (s.kind !== "chain") continue;
      let from = s.first.id;
      for (const l of s.links) {
        out.set(l.key, { from, to: l.node.id });
        from = l.node.id;
      }
    }
  }
  return out;
}

/** Families whose elements can be dragged. Sequence participants move
 *  horizontally only (their lifelines define the message columns); a
 *  quadrant chart point moves to the chart coordinates it is dropped at;
 *  a block diagram element moves CELLS (its statement reorders in the
 *  grid) - never a pin. */
const DRAG_FAMILIES = new Set(["flowchart", "class", "state", "er", "mindmap", "sequence", "quadrant", "block"]);

const SVG_NS = "http://www.w3.org/2000/svg";
const HIT_STROKE = 14;
/** Grid snap pitch in svg user units (matches the visible dot grid). */
const GRID = 10;

interface MmLike {
  key: string;
  text: string;
  srcLine: number;
  children: MmLike[];
}

function findMmNode(root: MmLike, key: string): MmLike | null {
  if (root.key === key) return root;
  for (const child of root.children) {
    const hit = findMmNode(child, key);
    if (hit) return hit;
  }
  return null;
}

export class Canvas {
  private handlers: CanvasHandlers;
  private canvasEl: HTMLElement;
  private innerEl: HTMLElement;
  private scrollEl: HTMLElement;
  private svgHost: SVGSVGElement | null = null;
  private errorEl: HTMLElement;
  private emptyEl: HTMLElement;

  zoom = 1;
  panX = 0;
  panY = 0;
  connectMode = false;
  selection: Selection | null = null;

  private gen = 0;
  private doc: MeDoc | null = null;
  private geom: Geom | null = null;
  private hitInfo = new Map<Element, { kind: SelectionKind; key: string }>();
  private selRects: Element[] = [];
  /** Additional selected nodes (shift+click); `selection` stays the
   *  primary one the properties panel and delete act on. */
  extraSelections: Selection[] = [];
  /** Snap drag deltas to the grid (user toggle; the app persists it). */
  gridSnap = false;
  private connectFromEl: SVGGElement | null = null;
  private dragging: {
    /** Dragged element keys (one node, or every member of a subgraph). */
    keys: string[];
    /** The subgraph being dragged as a whole, or null. */
    groupId: string | null;
    startX: number;
    startY: number;
    /** Per key: the pin value at drag start (visible top-left, root units). */
    basePins: Map<string, Pt>;
    moved: boolean;
  } | null = null;
  /** Sequence DOM facts (lifelines, messages, notes) for participant drags. */
  private seqFacts: SequenceFacts | null = null;
  private panning: { startX: number; startY: number; baseX: number; baseY: number } | null = null;

  constructor(handlers: CanvasHandlers) {
    this.handlers = handlers;
    this.canvasEl = document.getElementById("me-canvas") as HTMLElement;
    this.innerEl = document.getElementById("me-canvas-inner") as HTMLElement;
    this.scrollEl = document.getElementById("me-canvas-scroll") as HTMLElement;
    this.errorEl = document.getElementById("me-canvas-error") as HTMLElement;
    this.emptyEl = document.getElementById("me-canvas-empty") as HTMLElement;
    this.wireGestures();
  }

  // ----------------------------------------------------------- rendering

  async render(text: string, doc: MeDoc, opts?: { fit?: boolean }): Promise<void> {
    const myGen = ++this.gen;
    ensureMermaid();
    try {
      // Pins stay in the rendered text: the pin-aware layout plugin
      // (pinlayoutPlugin.ts) positions pinned nodes and routes their edges
      // at layout time - mermaid's stock engine would ignore the pins.
      const renderText = text;
      setLayoutPortPins(extractPortPins(renderText));
      const result = await mermaid.render(`me-svg-${myGen}`, renderText);
      if (myGen !== this.gen) return;
      this.canvasEl.innerHTML = result.svg;
      const svgEl = this.canvasEl.querySelector("svg") as SVGSVGElement | null;
      if (!svgEl) return;
      // Natural size for pan/zoom math, but KEEP the root style attribute:
      // mermaid 13 carries its theme's CSS variables there.
      svgEl.style.maxWidth = "none";
      svgEl.style.width = "auto";
      svgEl.style.height = "auto";

      this.doc = doc;
      // A render cancels any marquee in flight (its rect belongs to the
      // previous DOM).
      this.marqueeEl?.remove();
      this.marqueeEl = null;
      // Order matters: the svg must carry its final (viewBox-sized) geometry
      // BEFORE pin math — applyPins converts pin user units through the svg's
      // screen CTM, and buildGeom is what pins that CTM down by setting the
      // svg's width/height style.
      this.sizeSvgForGeom(svgEl);
      this.applyPins(doc, svgEl);
      this.buildGeom(doc, svgEl);
      // Edges are re-routed AFTER buildGeom (it snapshots every path's
      // auto-layout geometry) and BEFORE buildOverlay (its hit ghosts clone
      // the routed path data); cluster borders follow their members last.
      this.clusterBase.clear();
      this.clusterLabelBase.clear();
      // Sequence: pinned participants' columns shift their lifelines'
      // dependents (messages, notes) to match the wraps applyPins placed.
      if (this.seqFacts) applySequenceShifts(this.seqFacts, this.sequenceShifts());
      this.routeEdges();
      this.fitClusters();
      this.buildOverlay(svgEl);
      this.errorEl.hidden = true;
      this.emptyEl.hidden = doc.model.kind !== "text" || text.trim().length > 0;
      if (opts?.fit) this.fitToContent(svgEl);
      else this.applyTransform();
      this.drawSelection();
      this.handlers.onRendered({ ok: true, text });    } catch (e) {
      if (myGen !== this.gen) return;
      const err = e as { message?: string; shortMessage?: string; line?: number; column?: number };
      const msg = err.shortMessage ?? err.message ?? String(e);
      this.errorEl.textContent = msg;
      this.errorEl.hidden = false;
      this.handlers.onRendered({
        ok: false,
        error: msg,
        line: typeof err.line === "number" ? err.line : undefined,
        column: typeof err.column === "number" ? err.column : undefined,
        text,
      });
    }
  }

  showEmpty(message?: string): void {
    this.gen++;
    this.canvasEl.innerHTML = "";
    this.errorEl.hidden = true;
    this.emptyEl.hidden = false;
    if (message) this.emptyEl.innerHTML = message;
    this.geom = null;
    this.svgHost = null;
    this.doc = null;
    this.clearSelection();
  }

  errorLine(): number | undefined {
    return undefined; // parsed from the error overlay in app via onRendered
  }

  // ----------------------------------------------------------- pins

  /** Apply the model's pins: wrap node containers in translate groups.
   *
   * Positions are measured through getBoundingClientRect + the svg's CTM so
   * intermediate mermaid transforms cannot skew the result: the wrap moves
   * the node's VISUAL position to exactly the pin, regardless of any
   * container transforms between the svg root and the node. The rendered
   * text has pins stripped (see render), so mermaid's own pin handling
   * cannot interfere.
   */
  private applyPins(doc: MeDoc, svg: SVGSVGElement): void {
    const rootCtm = svg.getScreenCTM();
    if (!rootCtm) return;
    const mapping = mapEntities(doc, svg);
    // Flowchart nodes carry official pins on the model; every other visual
    // family carries comment pins (doc.pins). Both mean the same thing:
    // the element's visible top-left in svg-root user units.
    const pinned: Array<{ id: string; pt: Pt }> =
      doc.model.kind === "flowchart"
        ? doc.model.nodes.filter((n) => n.pin).map((n) => ({ id: n.id, pt: n.pin as Pt }))
        : doc.pins.map((p) => ({ id: p.key, pt: { x: p.x, y: p.y } }));
    for (const { id, pt } of pinned) {
      const el = mapping.nodes.get(id);
      if (!el || !el.parentNode) continue;
      let r: DOMRect;
      try {
        r = el.getBoundingClientRect();
      } catch {
        continue;
      }
      // The pin is stored in svg-root user units; convert it to SCREEN px,
      // measure the node's current SCREEN position, and apply the screen
      // delta in the wrap's parent space (scaled by the parent's CTM).
      // This is exact regardless of any cluster transforms in between.
      const pinScreen = new DOMPoint(pt.x, pt.y).matrixTransform(rootCtm);
      const dxScreen = pinScreen.x - r.left;
      const dyScreen = pinScreen.y - r.top;
      const parentEl = el.parentNode;
      const parentCtm = parentEl instanceof SVGGraphicsElement ? parentEl.getScreenCTM() : null;
      const scale = parentCtm && parentCtm.a > 0 ? parentCtm.a : 1;
      const dx = Math.round(dxScreen / scale);
      const dy = Math.round(dyScreen / scale);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const wrap = document.createElementNS(SVG_NS, "g");
      wrap.setAttribute("transform", `translate(${dx}, ${dy})`);
      // Marker: OUR pin wrap. buildGeom must never mistake mermaid's own
      // dagre translate on the mapped element for a pin offset — it reads
      // exactly this marker.
      wrap.setAttribute("data-me-pin-wrap", "");
      el.parentNode?.insertBefore(wrap, el);
      wrap.appendChild(el);
    }
  }

  /** Enforce 1 svg user unit == 1 CSS px at zoom 1 BEFORE any screen-CTM
   *  math (pin placement, hit measurement). Layout size comes from the
   *  viewBox (never the style-auto aspect fill), so the overlay svg, hit
   *  rects, pins and every client<->svg conversion stay exact. */
  private sizeSvgForGeom(svg: SVGSVGElement): void {
    const vb = svg.getAttribute("viewBox") ?? "";
    const vbParts = vb.split(/[\s,]+/).map(parseFloat);
    let vw = parseFloat(svg.getAttribute("width") ?? "") || 0;
    let vh = parseFloat(svg.getAttribute("height") ?? "") || 0;
    if (vbParts.length === 4 && (vbParts[2] ?? 0) > 0 && (vbParts[3] ?? 0) > 0) {
      vw = vbParts[2] as number;
      vh = vbParts[3] as number;
    }
    if (!(vw > 0)) vw = 800;
    if (!(vh > 0)) vh = 600;
    svg.style.width = `${vw}px`;
    svg.style.height = `${vh}px`;
    this.userW = vw;
    this.userH = vh;
  }

  private buildGeom(doc: MeDoc, svg: SVGSVGElement): void {
    const mapping = mapEntities(doc, svg);
    const modelEdges = modelEdgeEnds(doc);
    const keys = new Set<string>([...mapping.nodes.keys(), ...mapping.groups.keys()]);
    this.freshKeys = [...keys].filter((k) => !this.knownKeys.has(k));
    this.knownKeys = keys;
    const nodes = new Map<string, NodeGeom>();
    const edges = new Map<string, EdgeFacts>();
    this.groupMap = mapping.groups;
    this.groupHitBoxes = mapping.groupHitBoxes;
    this.nodeHitBoxes = mapping.nodeHitBoxes;
    this.plotBox = mapping.plotBox;
    this.seqFacts = doc.model.kind === "sequence" ? collectSequenceFacts(doc, svg) : null;
    const isQuadrant = doc.model.kind === "quadrant";

    for (const [key, el] of mapping.nodes) {
      let wrap: SVGGElement | null = null;
      let baseDelta: Pt = { x: 0, y: 0 };
      // The pin wrap is the marked parent `<g data-me-pin-wrap>` inserted by
      // applyPins (or the lazily created drag wrap). NEVER read the mapped
      // element's own transform: mermaid puts its dagre position translate
      // there, which is not a pin offset.
      const parentEl = el.parentElement;
      if (parentEl instanceof SVGGElement && parentEl.hasAttribute("data-me-pin-wrap")) {
        wrap = parentEl;
        const m = /translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)/.exec(
          wrap.getAttribute("transform") ?? "",
        );
        if (m) {
          baseDelta = { x: parseFloat(m[1] ?? "0"), y: parseFloat(m[2] ?? "0") };
        }
      }
      let bboxEl: SVGGElement = el;
      if (wrap && wrap.childElementCount === 1) {
        bboxEl = wrap.firstElementChild as SVGGElement;
      }
      // contentBox: the node's box in the CONTENT coordinate space (the same
      // space mermaid's edge paths are drawn in) — used for edge anchoring.
      let contentBox: { x: number; y: number; w: number; h: number };
      try {
        const bb = bboxEl.getBBox();
        contentBox = { x: bb.x, y: bb.y, w: bb.width, h: bb.height };
      } catch {
        continue;
      }
      // visualBox: the node's VISIBLE box in svg-ROOT user space (screen
      // rect converted through the svg's CTM) — includes every intermediate
      // transform and the pin wrap. Used for hits, selection and markers.
      let visualBox = contentBox;
      try {
        const ctm = svg.getScreenCTM();
        if (ctm) {
          const inv = ctm.inverse();
          const r = el.getBoundingClientRect();
          const p1 = new DOMPoint(r.left, r.top).matrixTransform(inv);
          const p2 = new DOMPoint(r.right, r.bottom).matrixTransform(inv);
          visualBox = { x: p1.x, y: p1.y, w: p2.x - p1.x, h: p2.y - p1.y };
        }
      } catch {
        /* keep contentBox */
      }
      // A quadrant point is moved by its dot: the centre of its circle.
      let anchor: Pt | null = null;
      if (isQuadrant) {
        const dot = el.querySelector("circle");
        if (dot) {
          try {
            const d = rootRect(dot, svg);
            anchor = { x: d.x + d.w / 2, y: d.y + d.h / 2 };
          } catch {
            /* fall back to the box centre */
          }
        }
      }
      nodes.set(key, {
        key,
        el,
        wrap,
        baseDelta,
        bbox: visualBox,
        contentBox,
        anchor,
      });
    }

    for (const [key, entry] of mapping.edges) {
      // A sequence message (<line>) is selectable; everything else is a path.
      if (
        !entry.path ||
        !(entry.path instanceof SVGPathElement || entry.path instanceof SVGLineElement)
      ) {
        continue;
      }
      const ends = modelEdges.get(key) ?? { from: null, to: null };
      const container =
        entry.path.closest("g.edge, g.transition, g.relationshipLine") ??
        entry.path.parentElement;
      edges.set(
        key,
        collectEdgeFacts(
          svg,
          key,
          container,
          entry.path,
          entry.label,
          ends.from,
          ends.to,
          (id) => {
            const n = id !== null ? nodes.get(id) : undefined;
            // Measure against the box position the BASE path was drawn to:
            // applyPins has already shifted node wraps by baseDelta, while
            // non-flowchart paths are still at their auto-layout positions
            // until routeEdges runs after buildGeom. Using n.bbox here would
            // measure the pin displacement as if it were marker clearance.
            return n
              ? { x: n.bbox.x - n.baseDelta.x, y: n.bbox.y - n.baseDelta.y, w: n.bbox.w, h: n.bbox.h }
              : null;
          },
        ),
      );
    }
    assignLanes(edges.values());

    this.geom = { svg, nodes, edges, userW: this.userW, userH: this.userH };
  }

  /**
   * Re-route every edge whose ends moved away from the auto layout —
   * pinned nodes (at render) and/or the nodes dragged live. Untouched
   * edges keep mermaid's own route; self-loops keep their loop shape and
   * translate; ends without a node box (e.g. `[*]`) keep their anchor.
   */
  private routeEdges(live?: { keys: Set<string>; dx: number; dy: number }): void {
    const geom = this.geom;
    if (!geom) return;
    const liveOff = (id: string): Pt =>
      live?.keys.has(id) ? { x: live.dx, y: live.dy } : { x: 0, y: 0 };
    const displaced = (id: string | null): boolean => {
      if (!id) return false;
      const n = geom.nodes.get(id);
      if (!n) return false;
      return live?.keys.has(id) === true || n.baseDelta.x !== 0 || n.baseDelta.y !== 0;
    };
    const boxOf = (id: string | null): Box | null => {
      const n = id ? geom.nodes.get(id) : undefined;
      if (!id || !n) return null;
      const off = liveOff(id);
      return { x: n.bbox.x + off.x, y: n.bbox.y + off.y, w: n.bbox.w, h: n.bbox.h };
    };
    // A node dragged live also acts on edges it does not touch: dragged
    // into an edge's way it pushes the edge around; dragged away it
    // releases a detour that existed because of it.
    const liveBoxes: Box[] = [];
    if (live) {
      for (const key of live.keys) {
        const lb = boxOf(key);
        if (lb) liveBoxes.push(lb);
      }
    }
    // Avoidance: every other node's (live) box is an obstacle for the
    // straight route between the edge's end boxes.
    const detourFor = (e: EdgeFacts): DetourRoute | null => {
      const a = boxOf(e.from);
      const b = boxOf(e.to);
      if (!a || !b) return null;
      const obstacles: Box[] = [];
      for (const key of geom.nodes.keys()) {
        if (key === e.from || key === e.to) continue;
        const ob = boxOf(key);
        if (ob) obstacles.push(ob);
      }
      return detourRoute(a, b, obstacles, {
        lane: e.lane,
        laneMax: e.laneMax,
        startGap: e.startGap,
        endGap: e.endGap,
      });
    };
    // Flowchart edges are mermaid's own at rest: the pin-aware layout
    // routes them (honourSides) and flowchart's renderer draws path,
    // arrowheads and labels, insetting ends onto each shape's outline -
    // never re-drawn by DOM overrides at rest. Only `avoided` is recorded
    // (for live drags to release a detour); live drags preview in the DOM.
    if (!live && this.doc?.model.kind === "flowchart") {
      for (const e of geom.edges.values()) {
        if (e.touched || e.selfLoop || !(e.pathEl instanceof SVGPathElement)) continue;
        e.avoided = detourFor(e) !== null;
      }
      return;
    }
    const inTheWay = (e: EdgeFacts): boolean => {      if (liveBoxes.length === 0) return false;
      const a = boxOf(e.from);
      const b = boxOf(e.to);
      if (!a || !b) return e.touched;
      const sa = borderAnchor(boxCenter(b), a);
      const sb = borderAnchor(boxCenter(a), b);
      return e.touched || e.avoided || liveBoxes.some((lb) => segmentHitsBox(sa, sb, lb, 8));
    };
    // Labels stay off the nodes and off each other: every node box is an
    // obstacle (at its live position), and each placed label joins the list
    // the next one avoids.
    const labelAvoid: LabelAvoid = { obstacles: [], placed: [] };
    for (const key of geom.nodes.keys()) {
      const ob = boxOf(key);
      if (ob) labelAvoid.obstacles.push(ob);
    }
    for (const e of geom.edges.values()) {
      // sequence messages (<line>) are shifted by the sequence logic
      if (!(e.pathEl instanceof SVGPathElement)) continue;
      if (!displaced(e.from) && !displaced(e.to) && !inTheWay(e)) continue;
      const ghost = this.edgeGhosts.get(e.key) ?? null;
      if (e.selfLoop && e.from) {
        const n = geom.nodes.get(e.from);
        const lv = liveOff(e.from);
        const off = n
          ? { x: n.baseDelta.x + lv.x, y: n.baseDelta.y + lv.y }
          : { x: 0, y: 0 };
        applyShift(e, off, off, { ghost });
        continue;
      }
      const aBox = boxOf(e.from);
      const bBox = boxOf(e.to);
      const route = routeEdge(aBox ?? e.baseStart.pt, bBox ?? e.baseEnd.pt, {
        lane: e.lane,
        laneMax: e.laneMax,
        startGap: aBox ? e.startGap : 0,
        endGap: bBox ? e.endGap : 0,
      });
      if (!route) continue;
      // When another node sits on the straight route, detour around it
      // (orthogonal, over/under or around) instead of crossing it.
      const detour = detourFor(e);
      if (detour) applyDetour(e, detour, { ghost }, labelAvoid);
      else applyRoute(e, route, { ghost }, labelAvoid);
    }
    if (!live) {
      // Remember which untouched edges the layout had to detour, so a
      // live drag of the blocking node re-evaluates them.
      for (const e of geom.edges.values()) {
        if (e.touched || e.selfLoop || !(e.pathEl instanceof SVGPathElement)) continue;
        e.avoided = detourFor(e) !== null;
      }
    }
  }

  /** Horizontal shift per sequence participant: the pin offset of every
   *  pinned participant, plus the live delta of the dragged one. */
  private sequenceShifts(liveKey?: string, liveDx?: number): Map<string, number> {
    const out = new Map<string, number>();
    for (const [key, n] of this.geom?.nodes ?? []) {
      if (n.baseDelta.x !== 0) out.set(key, n.baseDelta.x);
    }
    if (liveKey) {
      const n = this.geom?.nodes.get(liveKey);
      out.set(liveKey, (n?.baseDelta.x ?? 0) + (liveDx ?? 0));
    }
    return out;
  }

  /**
   * Subgraph borders follow their members: each cluster rect grows to the
   * union of its members' boxes (live drag included), and its label stays
   * centered on the top edge. The auto-layout box is included only while
   * some member still sits at its layout position — a subgraph whose
   * members all moved travels instead of stretching back to its origin.
   * During a group drag the whole box travels with the members.
   */
  private fitClusters(live?: {
    keys: Set<string>;
    dx: number;
    dy: number;
    groupDrag: boolean;
  }): void {
    const geom = this.geom;
    const doc = this.doc;
    if (!geom || !doc || doc.model.kind !== "flowchart") return;
    for (const [groupId, clusterEl] of this.groupMap ?? []) {
      const members = doc.model.nodes.filter((n) => n.group === groupId);
      if (members.length === 0) continue;
      // The pin-aware layout already sizes clusters around moved members;
      // the DOM pass only acts during live drags and for members this
      // editor wrapped itself (comment-pin families never reach here).
      const displaced = members.some((m) => {
        const n = geom.nodes.get(m.id);
        return n !== undefined && (n.baseDelta.x !== 0 || n.baseDelta.y !== 0);
      });
      if (!live && !displaced) continue;
      const rect = clusterEl.querySelector(":scope > rect");
      const label = clusterEl.querySelector("text.cluster-label");
      if (!(rect instanceof SVGRectElement)) continue;
      const original: Box = this.clusterBase.get(groupId) ?? rootRect(rect, geom.svg);
      if (!this.clusterBase.has(groupId)) this.clusterBase.set(groupId, original);
      let base = original;
      if (live?.groupDrag) base = shiftBox(base, live.dx, live.dy);
      // Include the layout box only while a member still sits at home.
      const anyHome = members.some((m) => {
        const n = geom.nodes.get(m.id);
        if (!n) return false;
        const moving = live?.keys.has(m.id) === true;
        return !moving && n.baseDelta.x === 0 && n.baseDelta.y === 0;
      });
      let box: Box | null = live?.groupDrag ? null : anyHome ? base : null;
      for (const m of members) {
        const n = geom.nodes.get(m.id);
        if (!n) continue;
        // Only dragged members carry the live delta (a group drag already
        // moves every member).
        const lv =
          live && live.keys.has(m.id) ? { x: live.dx, y: live.dy } : { x: 0, y: 0 };
        const b = shiftBox(n.bbox, lv.x, lv.y);
        box = box ? unionBox(box, b) : b;
      }
      if (!box) box = base;
      const pad = 8;
      const x = box.x - pad;
      const y = box.y - pad;
      const w = box.w + pad * 2;
      const h = box.h + pad * 2;
      rect.setAttribute("x", String(x));
      rect.setAttribute("y", String(y));
      rect.setAttribute("width", String(w));
      rect.setAttribute("height", String(h));
      if (label) {
        let lb = this.clusterLabelBase.get(groupId);
        if (!lb) {
          lb = { yOff: Number(label.getAttribute("y") ?? "0") - base.y };
          this.clusterLabelBase.set(groupId, lb);
        }
        // Centered on the top edge, keeping its offset from the rect top.
        label.setAttribute("x", String(x + w / 2));
        label.setAttribute("y", String(y + lb.yOff));
      }
    }
  }

  /** Cluster rect boxes and label offsets at render (root user units). */
  private clusterBase = new Map<string, Box>();
  /** Entity keys (nodes and groups) of the previous render; the ones new
   *  since it are what a palette add brought in (see revealAdded). */
  private knownKeys = new Set<string>();
  private freshKeys: string[] = [];
  private clusterLabelBase = new Map<string, { yOff: number }>();

  // ----------------------------------------------------------- overlay
  //
  // Hit rects, the selection rectangle and the connect-source marker are
  // appended DIRECTLY to the mermaid svg (after its content): they share the
  // content's user space and every transform, so alignment is structural —
  // no overlay coordinate math to drift.

  private buildOverlay(svg: SVGSVGElement): void {
    this.svgHost = svg;
    svg.style.overflow = "visible";
    // A re-render mid-gesture invalidates the gesture's overlay elements and
    // coordinate snapshot: drop its window listeners before clearing marks.
    this.connectDragCleanup?.();
    // Remove marks from the previous render.
    for (const old of [
      ...svg.querySelectorAll(
        ".me-hit, .me-sel-rect, .me-connect-src, .me-marquee, .me-connect-preview, .me-connect-head, .me-connect-target",
      ),
    ]) {
      old.remove();
    }
    this.hitInfo.clear();
    this.selRects = [];
    this.connectFromEl = null;
    this.marqueeEl = null;
    this.edgeGhosts.clear();
    if (!this.geom) return;

    const addHit = (
      kind: SelectionKind,
      key: string,
      box: { x: number; y: number; w: number; h: number },
    ): void => {
      const rect = document.createElementNS(SVG_NS, "rect");
      rect.setAttribute("x", String(box.x - 3));
      rect.setAttribute("y", String(box.y - 3));
      rect.setAttribute("width", String(box.w + 6));
      rect.setAttribute("height", String(box.h + 6));
      rect.setAttribute("class", "me-hit");
      (rect as unknown as Record<string, unknown>).pointerEvents = "all";
      svg.appendChild(rect);
      this.hitInfo.set(rect, { kind, key });
    };

    // Z-order matters: group (subgraph) hit rects first, so node and edge
    // hit rects appended after them WIN wherever they overlap — a click on
    // a member inside a cluster must reach the member, not the cluster.
    for (const key of this.geom_groups()) {
      const el = this.geom_groups_get(key);
      if (!el) continue;
      // A sequence frame's hit area is its label box; a quadrant chart
      // label's is its text; a subgraph's is its drawn rect (root user units).
      const hitBox = this.groupHitBoxes.get(key);
      if (hitBox) {
        addHit("group", key, hitBox);
        continue;
      }
      const rect = el.querySelector(":scope > rect");
      if (!(rect instanceof SVGRectElement)) continue;
      const box = rootRect(rect, svg);
      addHit("group", key, box);
    }
    for (const node of this.geom.nodes.values()) {
      // node.bbox is the VISIBLE box (pin transform included) - never add
      // baseDelta on top. A node whose hit area is its bar and its label
      // (a gantt task) brings its own.
      addHit("node", node.key, this.nodeHitBoxes.get(node.key) ?? node.bbox);
    }
    // Edge hits: wide transparent strokes cloned from the rendered paths,
    // appended INTO the same container as the path (same coordinate space).
    // Mindmap branches have no edge model (nothing to select), so they get
    // no ghost.
    const selectable = this.doc?.model.kind !== "mindmap";
    for (const edge of this.geom.edges.values()) {
      // A sequence message is a <line> (no `d` to clone): give its ghost
      // the line's geometry...
      const ghost = makeGhost();
      ghost.setAttribute("d", edge.pathEl.getAttribute("d") ?? lineD(edge.pathEl));
      ghost.setAttribute("stroke-width", String(HIT_STROKE));
      ghost.setAttribute("class", "me-hit");
      ghost.style.pointerEvents = "stroke";
      edge.pathEl.parentNode?.appendChild(ghost);
      this.edgeGhosts.set(edge.key, ghost);
      if (!selectable) continue;
      this.hitInfo.set(ghost, { kind: "edge", key: edge.key });
      // ... and a band over the line and its text as the easy target (a
      // one-pixel line alone is hard to click).
      if (!(edge.pathEl instanceof SVGPathElement)) {
        const band = this.messageBand(edge);
        if (band) addHit("edge", edge.key, band);
      }
    }
    // An edge's label selects the edge: users click the word, not the line.
    // Appended last, the label box wins over the line's ghost where the two
    // overlap. (A sequence message's band already covers its text.)
    if (selectable) {
      for (const edge of this.geom.edges.values()) {
        if (!edge.labelEl || !(edge.pathEl instanceof SVGPathElement)) continue;
        try {
          addHit("edge", edge.key, rootRect(edge.labelEl, svg));
        } catch {
          /* not measurable */
        }
      }
    }
    // Restore the armed connect-source ring on the new overlay (buildOverlay
    // cleared the old ring; connectFrom is still armed until connect/cancel).
    this.drawConnectSourceRing();
  }

  /** Box (root user units) around a sequence message's line and text. */
  private messageBand(edge: EdgeFacts): Box | null {
    const svg = this.geom?.svg;
    if (!svg) return null;
    const box = rootRect(edge.pathEl, svg);
    const text = edge.pathEl.parentElement?.querySelector("text.messageText") ?? null;
    return text ? unionBox(box, rootRect(text, svg)) : box;
  }

  private groupMap: Map<string, SVGGElement> | null = null;
  /** Hit boxes of the groups that are hit by a part of themselves (sequence
   *  frames, quadrant chart labels), in root user units, by group key. */
  private groupHitBoxes: Map<string, Box> = new Map();
  /** Hit boxes of nodes that are not their element's own box (a gantt
   *  task: its bar and its label), in root user units, by node key. */
  private nodeHitBoxes: Map<string, Box> = new Map();
  /** A quadrant chart's plot square in root user units (null elsewhere). */
  private plotBox: Box | null = null;
  private userW = 800;
  private userH = 600;

  /** Total svg-units-per-screen-px scale (zoom x any base scaling). */
  private currentScale(): number {
    const ctm = this.geom?.svg.getScreenCTM();
    return ctm && ctm.a > 0 ? ctm.a : this.zoom;
  }

  private geom_groups(): string[] {
    return this.groupMap ? [...this.groupMap.keys()] : [];
  }
  private geom_groups_get(key: string): SVGGElement | null {
    return this.groupMap?.get(key) ?? null;
  }

  /** Edge-key -> hit-ghost path, rebuilt by buildOverlay; drag keeps the
   *  ghost's `d` in sync with the live path so hit-testing follows. */
  private edgeGhosts = new Map<string, SVGPathElement>();

  private applyTransform(): void {
    // Comma-separated arguments: this WebView2's CSS parser rejects the
    // space-separated translate() form, which silently dropped pan/zoom.
    this.innerEl.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
  }

  fitToContent(svg?: SVGSVGElement): void {
    const target = svg ?? this.geom?.svg;
    if (!target || !this.geom) return;
    const cw = this.scrollEl.clientWidth;
    const ch = this.scrollEl.clientHeight;
    const pad = 28;

    // Content union in user units: the svg bounds plus every rendered node
    // (pinned nodes may sit outside the auto layout).
    let minX = 0;
    let minY = 0;
    let maxX = this.userW;
    let maxY = this.userH;
    for (const node of this.geom.nodes.values()) {
      try {
        // node.bbox is the visible box in root user space (pin included).
        const bb = node.bbox;
        minX = Math.min(minX, bb.x);
        minY = Math.min(minY, bb.y);
        maxX = Math.max(maxX, bb.x + bb.w);
        maxY = Math.max(maxY, bb.y + bb.h);
      } catch {
        continue;
      }
    }
    const uw = Math.max(1, maxX - minX);
    const uh = Math.max(1, maxY - minY);
    const scale = Math.min((cw - pad) / uw, (ch - pad) / uh);
    this.zoom = Math.max(0.05, Math.min(4, scale > 0 ? scale : 1));
    this.panX = (cw - uw * this.zoom) / 2 - minX * this.zoom;
    this.panY = (ch - uh * this.zoom) / 2 - minY * this.zoom;
    this.applyTransform();
    this.handlers_onZoom?.(this.zoom);
  }

  /**
   * Fit when something just added is not fully on screen. A flowchart node
   * is pinned where it was dropped and is already in view; an element
   * without a free position (a sequence participant or frame, ...) lands at
   * the end of the layout - possibly outside it, with nothing to show for
   * the add. Returns true when it fitted.
   */
  revealAdded(): boolean {
    const view = this.scrollEl.getBoundingClientRect();
    const onScreen = (r: DOMRect): boolean =>
      r.left >= view.left - 1 && r.right <= view.right + 1 && r.top >= view.top - 1 && r.bottom <= view.bottom + 1;
    const boxes: DOMRect[] = [];
    for (const key of this.freshKeys) {
      const el = this.geom?.nodes.get(key)?.el ?? this.groupMap?.get(key);
      if (!el) continue;
      try {
        boxes.push(el.getBoundingClientRect());
      } catch {
        /* not rendered */
      }
    }
    if (boxes.length === 0 || boxes.every(onScreen)) return false;
    this.fitToContent();
    return true;
  }

  /** A different document was loaded: nothing in it counts as "added". */
  forgetKnown(): void {
    this.knownKeys.clear();
  }

  private handlers_onZoom?: (z: number) => void;

  setOnZoom(cb: (z: number) => void): void {
    this.handlers_onZoom = cb;
  }

  zoomBy(factor: number): void {
    const rect = this.scrollEl.getBoundingClientRect();
    this.zoomAt(rect.width / 2, rect.height / 2, this.zoom * factor);
  }

  private zoomAt(mx: number, my: number, next: number): void {
    next = Math.max(0.05, Math.min(6, next));
    this.panX = mx - ((mx - this.panX) * next) / this.zoom;
    this.panY = my - ((my - this.panY) * next) / this.zoom;
    this.zoom = next;
    this.applyTransform();
    this.handlers_onZoom?.(this.zoom);
  }

  svgPointFromClient(x: number, y: number): Pt {
    const svg = this.geom?.svg;
    if (!svg) return { x: 0, y: 0 };
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const p = new DOMPoint(x, y).matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }

  centerPt(): Pt {
    const rect = this.scrollEl.getBoundingClientRect();
    return {
      x: (rect.width / 2 - this.panX) / this.zoom,
      y: (rect.height / 2 - this.panY) / this.zoom,
    };
  }

  // ----------------------------------------------------------- selection

  setSelection(sel: Selection | null): void {
    this.selection = sel;
    this.extraSelections = [];
    this.drawSelection();
  }

  private clearSelection(): void {
    this.selection = null;
    this.drawSelection();
    this.handlers.onSelect(null);
  }

  private clearSelRects(): void {
    for (const r of this.selRects) r.remove();
    this.selRects = [];
  }

  private addSelRect(box: Box, extra = false): void {
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(box.x - 4));
    rect.setAttribute("y", String(box.y - 4));
    rect.setAttribute("width", String(box.w + 8));
    rect.setAttribute("height", String(box.h + 8));
    rect.setAttribute("class", extra ? "me-sel-rect me-sel-extra" : "me-sel-rect");
    this.svgHost?.appendChild(rect);
    this.selRects.push(rect);
  }

  private drawSelection(): void {
    this.clearSelRects();
    // Re-draw the armed source ring rather than removing it outright:
    // drawSelection runs after buildOverlay on render and on every
    // selection change, and connectFrom stays armed across both.
    this.drawConnectSourceRing();
    // Extra (shift-selected) nodes: thin markers around each.
    for (const extra of this.extraSelections) {
      if (extra.kind !== "node") continue;
      const n = this.geom?.nodes.get(extra.key);
      if (n) this.addSelRect(n.bbox, true);
    }
    if (!this.selection || !this.geom) return;
    const sel = this.selection;
    let box: Box | null = null;
    if (sel.kind === "node") {
      const node = this.geom.nodes.get(sel.key);
      if (node) box = node.bbox; // visible box (pin included) — no delta.
    }
    if (!box && sel.kind === "edge") {
      const edge = this.geom.edges.get(sel.key);
      if (edge && edge.pathEl instanceof SVGPathElement) {
        try {
          const b = edge.pathEl.getBBox();
          box = { x: b.x, y: b.y, w: b.width, h: b.height };
        } catch {
          box = null;
        }
      } else if (edge) {
        // a sequence message outlines its band (line + text)
        box = this.messageBand(edge);
      }
    } else if (!box && sel.kind === "group") {
      const el = this.groupMap?.get(sel.key);
      // A sequence frame outlines as a whole and a quadrant as a whole (a
      // label's hit box is only its text); a subgraph outlines its rect.
      if (el && this.groupHitBoxes.has(sel.key)) box = rootRect(el, this.geom.svg);
      else {
        const r = el?.querySelector(":scope > rect");
        if (el && r instanceof SVGRectElement) box = rootRect(r, this.geom.svg);
      }
    }
    if (!box) return;
    this.addSelRect(box);
    // Selected flowchart edges get endpoint handles: drag a handle to
    // another shape (or another side/place on its shape) to choose where
    // the arrow connects. Only flowchart (its pins/sides route through
    // mermaid's layout).
    if (sel.kind === "edge" && this.doc?.model.kind === "flowchart") {
      const edge = this.geom.edges.get(sel.key);
      const path = edge && edge.pathEl instanceof SVGPathElement ? edge.pathEl : null;
      const points = path ? this.pathEndPoints(path) : null;
      if (points) {
        for (const [which, pt] of [
          ["start", points[0]],
          ["end", points[1]],
        ] as const) {
          const c = document.createElementNS(SVG_NS, "circle");
          c.setAttribute("cx", String(pt.x));
          c.setAttribute("cy", String(pt.y));
          c.setAttribute("r", "6");
          c.setAttribute("class", "me-edge-handle");
          c.setAttribute("data-edge-key", sel.key);
          c.setAttribute("data-handle-end", which);
          this.svgHost?.appendChild(c);
          this.selRects.push(c);
        }
      }
    }
  }

  /** Shift+click: add/remove a node from the selection. */
  private toggleExtra(key: string): void {
    if (this.selection?.kind === "node" && this.selection.key === key) {
      // The primary leaves: promote the first extra.
      this.selection = this.extraSelections.shift() ?? null;
    } else {
      const at = this.extraSelections.findIndex((s) => s.key === key);
      if (at >= 0) this.extraSelections.splice(at, 1);
      else if (this.selection?.kind === "node") this.extraSelections.push({ kind: "node", key });
      else this.selection = { kind: "node", key };
    }
    this.drawSelection();
    this.handlers.onSelect(this.selection);
  }

  /** Every selected node key (primary first). */
  selectedNodeKeys(): string[] {
    const keys: string[] = [];
    if (this.selection?.kind === "node") keys.push(this.selection.key);
    for (const s of this.extraSelections) {
      if (s.kind === "node" && !keys.includes(s.key)) keys.push(s.key);
    }
    return keys;
  }

  selectAll(): void {
    const keys = this.geom ? [...this.geom.nodes.keys()] : [];
    if (keys.length === 0) return;
    this.selection = { kind: "node", key: keys[0] as string };
    this.extraSelections = keys.slice(1).map((key) => ({ kind: "node" as const, key }));
    this.drawSelection();
    this.handlers.onSelect(this.selection);
  }

  /** The pin op moving a node by (dx, dy) user units: official pins for
   *  flowchart, comment pins elsewhere; sequence participants only move
   *  horizontally. A quadrant chart point has no free position (its
   *  coordinates are its data, written by a drag): no pin op for it. */
  private pinOpFor(key: string, dx: number, dy: number): MeOp | null {
    const doc = this.doc;
    const n = this.geom?.nodes.get(key);
    if (!doc || !n || doc.model.kind === "quadrant") return null;
    if (doc.model.kind === "sequence") dy = 0;
    let base: Pt = { x: n.bbox.x, y: n.bbox.y };
    if (doc.model.kind === "flowchart") {
      const mn = doc.model.nodes.find((x) => x.id === key);
      if (mn?.pin) base = { ...mn.pin };
    } else {
      const p = doc.pins.find((x) => x.key === key);
      if (p) base = { x: p.x, y: p.y };
    }
    const pt = { x: Math.round(base.x + dx), y: Math.round(base.y + dy) };
    return doc.model.kind === "flowchart"
      ? { op: "movePin", key, pt }
      : { op: "setPinComment", key, pt };
  }

  /** Align the selected nodes to their common bounding box (one undo step). */
  alignSelection(mode: "left" | "hcenter" | "right" | "top" | "middle" | "bottom"): void {
    const geom = this.geom;
    if (!geom) return;
    const items = this.selectedNodeKeys()
      .map((key) => ({ key, b: geom.nodes.get(key)?.bbox }))
      .filter((x): x is { key: string; b: Box } => !!x.b);
    if (items.length < 2) return;
    const minX = Math.min(...items.map((i) => i.b.x));
    const maxX = Math.max(...items.map((i) => i.b.x + i.b.w));
    const minY = Math.min(...items.map((i) => i.b.y));
    const maxY = Math.max(...items.map((i) => i.b.y + i.b.h));
    const ops: MeOp[] = [];
    for (const { key, b } of items) {
      let dx = 0;
      let dy = 0;
      if (mode === "left") dx = minX - b.x;
      else if (mode === "hcenter") dx = (minX + maxX) / 2 - (b.x + b.w / 2);
      else if (mode === "right") dx = maxX - (b.x + b.w);
      else if (mode === "top") dy = minY - b.y;
      else if (mode === "middle") dy = (minY + maxY) / 2 - (b.y + b.h / 2);
      else dy = maxY - (b.y + b.h);
      if (dx === 0 && dy === 0) continue;
      const op = this.pinOpFor(key, dx, dy);
      if (op) ops.push(op);
    }
    if (ops.length > 0) this.handlers.onOps(ops);
  }

  /** Distribute the selected nodes evenly along an axis (centers; the
   *  outermost stay put; one undo step). */
  distributeSelection(axis: "h" | "v"): void {
    const geom = this.geom;
    if (!geom) return;
    const items = this.selectedNodeKeys()
      .map((key) => ({ key, b: geom.nodes.get(key)?.bbox }))
      .filter((x): x is { key: string; b: Box } => !!x.b);
    if (items.length < 3) return;
    const center = (b: Box): number => (axis === "h" ? b.x + b.w / 2 : b.y + b.h / 2);
    items.sort((a, b) => center(a.b) - center(b.b));
    const first = center(items[0]!.b);
    const last = center(items[items.length - 1]!.b);
    const step = (last - first) / (items.length - 1);
    const ops: MeOp[] = [];
    items.forEach(({ key, b }, i) => {
      const d = first + i * step - center(b);
      if (Math.abs(d) < 0.5) return;
      const op = axis === "h" ? this.pinOpFor(key, d, 0) : this.pinOpFor(key, 0, d);
      if (op) ops.push(op);
    });
    if (ops.length > 0) this.handlers.onOps(ops);
  }

  // ----------------------------------------------------------- gestures

  private wireGestures(): void {
    // Gestures ride the main svg: every click inside the content reaches the
    // svg first, and hit rects live there too. Misses (empty canvas) fall
    // through to the scroll pane's own pan handler.
    this.scrollEl.addEventListener("pointerdown", (ev) => this.onPointerDown(ev));
    this.scrollEl.addEventListener("dblclick", (ev) => this.onDblClick(ev));
    this.scrollEl.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      const rect = this.scrollEl.getBoundingClientRect();
      this.zoomAt(ev.clientX - rect.left, ev.clientY - rect.top, this.zoom * (ev.deltaY < 0 ? 1.12 : 0.9));
    }, { passive: false });
    this.scrollEl.addEventListener("pointermove", (ev) => {
      if (!this.panning) return;
      this.panX = this.panning.baseX + (ev.clientX - this.panning.startX);
      this.panY = this.panning.baseY + (ev.clientY - this.panning.startY);
      this.applyTransform();
    });
    this.scrollEl.addEventListener("pointerup", () => {
      this.panning = null;
    });
  }

  private hitFromEvent(ev: Event & { clientX?: number; clientY?: number }): { kind: SelectionKind; key: string } | null {
    const target = ev.target as Element | null;
    if (target) {
      const direct = this.hitInfo.get(target);
      if (direct) return direct;
    }
    // The overlay is rebuilt on every render; a click that raced a re-render
    // lands on a detached rect. Re-hit-test the coordinates instead.
    const cx = ev.clientX;
    const cy = ev.clientY;
    if (cx === undefined || cy === undefined) return null;
    const at = document.elementFromPoint(cx, cy);
    return at ? (this.hitInfo.get(at) ?? null) : null;
  }

  private onPointerDown(ev: PointerEvent): void {
    if (ev.target instanceof Element && ev.target.classList.contains("me-edge-handle")) {
      const key = ev.target.getAttribute("data-edge-key");
      const end = ev.target.getAttribute("data-handle-end");
      if (key && (end === "start" || end === "end") && ev.button === 0) {
        ev.preventDefault();
        this.panning = null;
        this.beginEndpointDrag(key, end, ev);
        return;
      }
    }
    const hit = this.hitFromEvent(ev);
    if (!hit) {
      // Shift+drag on empty canvas: marquee selection (extends the current
      // selection). Plain drag pans.
      if (ev.button === 0 && ev.shiftKey && this.geom) {
        this.beginMarquee(ev);
        return;
      }
      // Empty canvas: start a pan gesture.
      if (ev.button === 0 && ev.target instanceof Element) {
        this.panning = {
          startX: ev.clientX,
          startY: ev.clientY,
          baseX: this.panX,
          baseY: this.panY,
        };
        this.scrollEl.setPointerCapture(ev.pointerId);
      }
      return;
    }
    ev.preventDefault();
    this.panning = null;
    if (this.connectMode) {
      if (hit.kind === "node" && ev.button === 0) {
        this.beginConnectGesture(hit.key, ev);
      } else {
        this.handleConnectPick(hit);
      }
      return;
    }
    // Shift+click builds a multi-selection (never starts a drag).
    if (ev.shiftKey && hit.kind === "node" && ev.button === 0) {
      this.toggleExtra(hit.key);
      return;
    }
    if (hit.kind === "node" && ev.button === 0 && this.canDrag()) {
      // Pressing a node that is part of the selection drags them all.
      const selected = this.selectedNodeKeys();
      const keys = selected.length > 1 && selected.includes(hit.key) ? selected : [hit.key];
      this.beginDrag(keys, ev, null);
      return;
    }
    if (hit.kind === "group" && ev.button === 0 && this.canDragGroup()) {
      const members = this.groupMembers(hit.key);
      if (members.length > 0) {
        this.beginDrag(members, ev, hit.key);
        return;
      }
    }
    // A plain click selects the element (also the fallback for families
    // without dragging) so the properties panel and delete work.
    if (ev.button === 0) {
      this.setSelection({ kind: hit.kind, key: hit.key });
      this.handlers.onSelect(this.selection);
    }
  }

  /** Shift+drag on empty canvas: a marquee rect; on release every node it
   *  touches joins the selection. */
  private beginMarquee(ev: PointerEvent): void {
    const start = this.svgPointFromClient(ev.clientX, ev.clientY);
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("class", "me-marquee");
    this.svgHost?.appendChild(rect);
    this.marqueeEl = rect;
    const boxOf = (e: PointerEvent): Box => {
      const p = this.svgPointFromClient(e.clientX, e.clientY);
      return {
        x: Math.min(start.x, p.x),
        y: Math.min(start.y, p.y),
        w: Math.abs(p.x - start.x),
        h: Math.abs(p.y - start.y),
      };
    };
    const move = (e: PointerEvent): void => {
      const b = boxOf(e);
      rect.setAttribute("x", String(b.x));
      rect.setAttribute("y", String(b.y));
      rect.setAttribute("width", String(b.w));
      rect.setAttribute("height", String(b.h));
    };
    const up = (e: PointerEvent): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const box = boxOf(e);
      rect.remove();
      this.marqueeEl = null;
      if (box.w < 3 && box.h < 3) return;
      const keys = new Set(this.selectedNodeKeys());
      for (const [key, n] of this.geom?.nodes ?? []) {
        const b = n.bbox;
        if (b.x < box.x + box.w && b.x + b.w > box.x && b.y < box.y + box.h && b.y + b.h > box.y) {
          keys.add(key);
        }
      }
      if (keys.size === 0) return;
      const list = [...keys];
      if (!this.selection || this.selection.kind !== "node" || !keys.has(this.selection.key)) {
        this.selection = { kind: "node", key: list[0] as string };
      }
      const primary = this.selection.key;
      this.extraSelections = list
        .filter((k) => k !== primary)
        .map((key) => ({ kind: "node" as const, key }));
      this.drawSelection();
      this.handlers.onSelect(this.selection);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  private marqueeEl: SVGRectElement | null = null;

  private canDrag(): boolean {
    const kind = this.doc?.model.kind;
    return kind !== undefined && DRAG_FAMILIES.has(kind);
  }

  private canDragGroup(): boolean {
    const kind = this.doc?.model.kind;
    return kind === "flowchart" || kind === "block";
  }

  private groupMembers(groupId: string): string[] {
    const m = this.doc?.model;
    if (!m) return [];
    if (m.kind === "flowchart") {
      return m.nodes
        .filter((n) => n.group === groupId && this.geom?.nodes.has(n.id))
        .map((n) => n.id);
    }
    if (m.kind === "block") {
      // a composite drags with the blocks inside it (their statements are
      // nested in its own)
      const stmt = blockStatements(m.items).find(
        (s) => s.kind === "composite" && s.key === groupId,
      );
      if (!stmt || stmt.kind !== "composite") return [];
      const ids = blockStatements(stmt.items).flatMap((s) =>
        s.kind === "chain" ? [s.first, ...s.links.map((l) => l.node)].map((n) => n.id) : [],
      );
      return [...new Set(ids)].filter((id) => this.geom?.nodes.has(id));
    }
    return [];
  }

  /**
   * Drag one element or every member of a subgraph and re-route their
   * incident edges live. Commit on release (one undo step): official pins
   * for flowchart nodes, comment pins everywhere else. Sequence
   * participants move horizontally only. A quadrant chart point is moved
   * by its dot and commits the chart coordinates the dot was dropped at.
   */
  private beginDrag(keys: string[], ev: PointerEvent, groupId: string | null): void {
    const doc = this.doc;
    const geom = this.geom;
    if (!doc || !geom) return;
    const kind = doc.model.kind;
    if (!DRAG_FAMILIES.has(kind)) return;
    const basePins = new Map<string, Pt>();
    for (const key of keys) {
      const n = geom.nodes.get(key);
      if (!n) return;
      // Pin semantics: the element's visible top-left in svg-root user
      // units; for an unpinned element that is its current visible box
      // (NOT contentBox-based, which is cluster-local for subgraph members).
      basePins.set(key, { x: n.bbox.x, y: n.bbox.y });
    }
    const horizontalOnly = kind === "sequence";
    this.dragging = {
      keys,
      groupId,
      startX: ev.clientX,
      startY: ev.clientY,
      basePins,
      moved: false,
    };

    const deltaOf = (e: PointerEvent): Pt => {
      const scale = this.currentScale();
      let dx = (e.clientX - ev.clientX) / scale;
      let dy = (e.clientY - ev.clientY) / scale;
      if (horizontalOnly) dy = 0;
      if (this.gridSnap) {
        dx = Math.round(dx / GRID) * GRID;
        dy = Math.round(dy / GRID) * GRID;
      }
      return { x: dx, y: dy };
    };

    const move = (e: PointerEvent): void => {
      const d = this.dragging;
      if (!d || !this.geom) return;
      const { x: dx, y: dy } = deltaOf(e);
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) d.moved = true;
      // Under the move threshold nothing may touch the DOM: a click that
      // ends in selection must leave nodes and edges exactly where they
      // were (no sub-threshold drift to revert).
      if (!d.moved) return;
      for (const key of d.keys) {
        const n = this.geom.nodes.get(key);
        if (!n) continue;
        // Unpinned elements have no wrap yet — create one on the fly so
        // the FIRST drag moves them live.
        if (!n.wrap && n.el.parentNode) {
          const wrap = document.createElementNS(SVG_NS, "g");
          wrap.setAttribute(
            "transform",
            `translate(${n.baseDelta.x}, ${n.baseDelta.y})`,
          );
          wrap.setAttribute("data-me-pin-wrap", "");
          n.el.parentNode.insertBefore(wrap, n.el);
          wrap.appendChild(n.el);
          n.wrap = wrap;
        }
        n.wrap?.setAttribute(
          "transform",
          `translate(${n.baseDelta.x + dx}, ${n.baseDelta.y + dy})`,
        );
      }
      const keySet = new Set(d.keys);
      if (kind === "sequence") {
        applySequenceShifts(this.seqFacts, this.sequenceShifts(d.keys[0] ?? "", dx));
      } else {
        this.routeEdges({ keys: keySet, dx, dy });
        this.fitClusters({ keys: keySet, dx, dy, groupDrag: d.groupId !== null });
      }
      this.drawLiveSelectionMulti(d.keys, dx, dy);
    };

    const up = (e: PointerEvent): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const d = this.dragging;
      this.dragging = null;
      if (!d || !this.doc) return;
      const { x: dx, y: dy } = deltaOf(e);
      if (d.moved) {
        // A block diagram drag is a CELL move, never a pin: the statement
        // that declares the dragged block (or the dragged composite)
        // reorders beside the nearest cell of the grid.
        if (kind === "block") {
          const moved = this.blockMoveTarget(d.groupId ?? d.keys[0] ?? "", dx, dy);
          if (moved) this.handlers.onOp(moved);
          return;
        }
        // Round to whole units: the official pin syntax uses integers.
        const ops: MeOp[] = [];
        for (const key of d.keys) {
          const base = d.basePins.get(key);
          if (!base) continue;
          if (kind === "quadrant") {
            // the dot's centre, moved by the drag, read back as chart
            // coordinates (0…1, y upwards) inside the plot square
            const n = geom.nodes.get(key);
            const from = n?.anchor ?? { x: base.x + (n?.bbox.w ?? 0) / 2, y: base.y + (n?.bbox.h ?? 0) / 2 };
            const plot = this.plotBox;
            if (n && plot) {
              const at = chartPointOf({ x: from.x + dx, y: from.y + dy }, plot);
              ops.push({ op: "movePoint", key, x: clampCoord(at.x), y: clampCoord(at.y) });
            }
            continue;
          }
          const pin = { x: Math.round(base.x + dx), y: Math.round(base.y + dy) };
          ops.push(
            kind === "flowchart"
              ? { op: "movePin", key, pt: pin }
              : { op: "setPinComment", key, pt: pin },
          );
        }
        if (ops.length === 1) this.handlers.onOp(ops[0] as MeOp);
        else if (ops.length > 1) this.handlers.onOps(ops);
      } else {
        const key = d.groupId ?? d.keys[0] ?? "";
        this.setSelection({ kind: d.groupId ? "group" : "node", key });
        this.handlers.onSelect(this.selection);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  /**
   * The cell move a block drag commits: `moveBlock` before/after the
   *  statement of the nearest cell to the dragged element's dropped centre
   *  (row-major: above-left is before). The dragged composite's box is the
   *  union of the blocks inside it.
   */
  private blockMoveTarget(key: string, dx: number, dy: number): MeOp | null {
    const geom = this.geom;
    if (!geom || key === "") return null;
    const own = new Set([key, ...this.groupMembers(key)]);
    let box: Box | null = null;
    for (const k of own) {
      const n = geom.nodes.get(k);
      if (!n) continue;
      const b = shiftBox(n.bbox, dx, dy);
      box = box ? unionBox(box, b) : b;
    }
    if (!box) return null;
    const at = boxCenter(box);
    let best: { key: string; box: Box } | null = null;
    let bestD = Infinity;
    const consider = (k: string, b: Box): void => {
      if (own.has(k) || b.w <= 0 || b.h <= 0) return;
      const c = boxCenter(b);
      const d2 = (c.x - at.x) ** 2 + (c.y - at.y) ** 2;
      if (d2 < bestD) {
        bestD = d2;
        best = { key: k, box: b };
      }
    };
    for (const [k, n] of geom.nodes) consider(k, n.bbox);
    for (const k of this.geom_groups()) {
      const el = this.geom_groups_get(k);
      const hit = this.groupHitBoxes.get(k);
      let b: Box | null = hit ?? null;
      if (!b && el) {
        try {
          b = rootRect(el, geom.svg);
        } catch {
          b = null;
        }
      }
      if (b) consider(k, b);
    }
    const target = best as { key: string; box: Box } | null;
    if (!target) return null;
    const c = boxCenter(target.box);
    const before =
      at.y < c.y - target.box.h / 4 ||
      (Math.abs(at.y - c.y) <= target.box.h / 4 && at.x < c.x);
    return { op: "moveBlock", key, ...(before ? { before: target.key } : { after: target.key }) };
  }

  /** One live selection rect around the dragged element(s), following the
   *  live delta. bbox is pin-inclusive — the delta is the ONLY offset on
   *  top (adding baseDelta would double-count the pin). */
  private drawLiveSelectionMulti(keys: string[], dx: number, dy: number): void {
    if (!this.geom) return;
    let box: Box | null = null;
    for (const key of keys) {
      const node = this.geom.nodes.get(key);
      if (!node) continue;
      const b = shiftBox(node.bbox, dx, dy);
      box = box ? unionBox(box, b) : b;
    }
    if (!box) return;
    this.clearSelRects();
    this.addSelRect(box);
  }

  private handleConnectPick(hit: { kind: SelectionKind; key: string }): void {
    if (hit.kind !== "node") return;
    if (this.connectFrom === null) {
      this.connectFrom = hit.key;
      this.drawConnectSourceRing();
      return;
    }
    const from = this.connectFrom;
    this.cancelConnect();
    if (from !== hit.key) {
      this.handlers.onConnect(from, hit.key);
    }
  }

  /** Draw (or re-draw after an overlay rebuild) the armed connect-source
   *  ring. Ring is pointer-events:none so it never steals a node click;
   *  a source whose node no longer exists is disarmed. */
  private drawConnectSourceRing(): void {
    if (this.connectFromEl) {
      this.connectFromEl.remove();
      this.connectFromEl = null;
    }
    if (!this.connectMode || this.connectFrom === null) return;
    const el = this.geom?.nodes.get(this.connectFrom);
    if (!el) {
      this.connectFrom = null;
      return;
    }
    // el.bbox is pin-inclusive - never add baseDelta on top.
    const box = el.bbox;
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(box.x - 5));
    rect.setAttribute("y", String(box.y - 5));
    rect.setAttribute("width", String(box.w + 10));
    rect.setAttribute("height", String(box.h + 10));
    rect.setAttribute("class", "me-connect-src");
    rect.style.pointerEvents = "none";
    this.svgHost?.appendChild(rect);
    this.connectFromEl = rect;
  }

  private connectFrom: string | null = null;
  /** Removes an in-flight connect gesture's window listeners and overlay. */
  private connectDragCleanup: (() => void) | null = null;

  setConnectMode(on: boolean): void {
    this.connectMode = on;
    this.scrollEl.style.cursor = on ? "crosshair" : "";
    if (!on) this.cancelConnect();
  }

  private cancelConnect(): void {
    this.connectDragCleanup?.();
    this.connectFrom = null;
    if (this.connectFromEl) {
      this.connectFromEl.remove();
      this.connectFromEl = null;
    }
  }

  /**
   * Connect-mode press on a node: a plain click keeps click-A-then-click-B
   * (delegated to handleConnectPick on release); dragging past the slop
   * threshold draws a live arrow from the source's border to the hovered
   * target's border (or the pointer) and connects on drop. Dropping on
   * empty space or pressing Escape cancels without writing an edge.
   */
  private beginConnectGesture(key: string, ev: PointerEvent): void {
    const geom = this.geom;
    if (!geom || !geom.nodes.has(key)) {
      this.handleConnectPick({ kind: "node", key });
      return;
    }
    this.connectDragCleanup?.();
    const startX = ev.clientX;
    const startY = ev.clientY;
    let moved = false;
    let hoverKey: string | null = null;
    let live = true;

    const mk = (tag: string, cls: string): SVGElement => {
      const el = document.createElementNS(SVG_NS, tag);
      el.setAttribute("class", cls);
      el.style.pointerEvents = "none";
      return el;
    };
    const ring = mk("rect", "me-connect-src");
    ring.setAttribute("stroke-width", "2.5");
    ring.setAttribute("fill", "none");
    const targetRing = mk("rect", "me-connect-target");
    targetRing.setAttribute("stroke", "var(--me-accent)");
    targetRing.setAttribute("stroke-width", "2.5");
    targetRing.setAttribute("fill", "none");
    const line = mk("path", "me-connect-preview");
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", "var(--me-accent)");
    line.setAttribute("stroke-width", "2");
    line.setAttribute("stroke-dasharray", "6 4");
    const head = mk("path", "me-connect-head");
    head.setAttribute("fill", "var(--me-accent)");
    head.setAttribute("stroke", "none");
    const els: Element[] = [ring, targetRing, line, head];
    let mounted = false;

    const fmt = (n: number): string => String(Math.round(n * 100) / 100);
    const drawPreview = (e: PointerEvent): void => {
      if (!mounted) {
        const host = this.geom?.svg ?? this.svgHost;
        if (!host) return;
        for (const el of els) host.appendChild(el);
        mounted = true;
      }
      const curGeom = this.geom;
      if (!curGeom) return;
      const src = curGeom.nodes.get(key);
      if (!src) return;
      const sb: Box = src.bbox;
      const p = this.svgPointFromClient(e.clientX, e.clientY);
      const hit = this.hitFromEvent(e);
      const overTarget =
        hit && hit.kind === "node" && hit.key !== key && curGeom.nodes.get(hit.key) ? hit.key : null;
      hoverKey = overTarget;
      // Source ring around the box being dragged from.
      ring.setAttribute("x", String(sb.x - 5));
      ring.setAttribute("y", String(sb.y - 5));
      ring.setAttribute("width", String(sb.w + 10));
      ring.setAttribute("height", String(sb.h + 10));
      if (overTarget) {
        const tb = curGeom.nodes.get(overTarget)?.bbox;
        if (tb) {
          targetRing.setAttribute("display", "");
          targetRing.setAttribute("x", String(tb.x - 5));
          targetRing.setAttribute("y", String(tb.y - 5));
          targetRing.setAttribute("width", String(tb.w + 10));
          targetRing.setAttribute("height", String(tb.h + 10));
          const r = routeEdge(sb, tb);
          if (r) this.drawPreviewCurve(line, head, r.d, r.end.pt, r.end.dir, fmt);
          return;
        }
      }
      targetRing.setAttribute("display", "none");
      const r = routeEdge(sb, p);
      if (r) this.drawPreviewCurve(line, head, r.d, r.end.pt, r.end.dir, fmt);
    };

    const move = (e: PointerEvent): void => {
      if (!live) return;
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) > 4) moved = true;
      if (moved) drawPreview(e);
    };
    const cleanup = (): void => {
      if (!live) return;
      live = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      for (const el of els) el.remove();
      this.connectDragCleanup = null;
    };
    const cancel = (): void => {
      cleanup();
    };
    const up = (): void => {
      const wasMoved = moved;
      const target = hoverKey;
      cleanup();
      if (wasMoved) {
        if (target !== null && target !== key) {
          // Drop on a different box: write one edge from source to target.
          this.cancelConnect();
          this.handlers.onConnect(key, target);
        }
        return;
      }
      this.handleConnectPick({ kind: "node", key });
    };
    this.connectDragCleanup = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }

  /** Edge endpoint handle points (start and end of the drawn path). */
  private pathEndPoints(path: SVGPathElement): [Pt, Pt] | null {
    const svg = this.geom?.svg;
    const pm = path.getScreenCTM();
    const sm = svg?.getScreenCTM();
    if (!svg || !pm || !sm) return null;
    const inv = sm.inverse();
    const toRoot = (pt: DOMPoint): Pt => {
      const q = new DOMPoint(pt.x, pt.y).matrixTransform(pm).matrixTransform(inv);
      return { x: q.x, y: q.y };
    };
    const len = path.getTotalLength();
    return [toRoot(path.getPointAtLength(0)), toRoot(path.getPointAtLength(len))];
  }

  /**
   * Drag one end of an arrow to choose where it connects. The drop picks a
   * shape (the shape under the pointer, else the nearest within snap
   * reach, else the shape the end is already on - a connection is always
   * to a shape) and a side plus a position along that side. Dropping on a
   * different shape also rewrites the link's endpoint in the mermaid text.
   */
  private beginEndpointDrag(
    edgeKey: string,
    end: "start" | "end",
    ev: PointerEvent,
  ): void {
    const doc = this.doc;
    const geom = this.geom;
    if (!doc || doc.model.kind !== "flowchart" || !geom) return;
    const edge = geom.edges.get(edgeKey);
    if (!edge || !(edge.pathEl instanceof SVGPathElement)) return;
    const ends = this.pathEndPoints(edge.pathEl);
    if (!ends) return;
    const oldFrom = edge.from ?? "";
    const oldTo = edge.to ?? "";
    const fixedNode = end === "start" ? oldTo : oldFrom;
    const fixedPt = end === "start" ? ends[1] : ends[0];

    const mk = (tag: string, cls: string): SVGElement => {
      const el = document.createElementNS(SVG_NS, tag);
      el.setAttribute("class", cls);
      el.setAttribute("pointer-events", "none");
      return el;
    };
    const ring = mk("rect", "me-connect-ring");
    ring.setAttribute("fill", "none");
    ring.setAttribute("stroke", "var(--me-accent)");
    ring.setAttribute("stroke-width", "2");
    const line = mk("path", "me-connect-preview");
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", "var(--me-accent)");
    line.setAttribute("stroke-width", "2");
    line.setAttribute("stroke-dasharray", "6 4");
    const head = mk("path", "me-connect-head");
    head.setAttribute("fill", "var(--me-accent)");
    head.setAttribute("stroke", "none");
    const els: Element[] = [ring, line, head];

    const SNAP = 48;
    const boxDist = (p: Pt, b: Box): number =>
      Math.hypot(Math.max(b.x - p.x, 0, p.x - (b.x + b.w)), Math.max(b.y - p.y, 0, p.y - (b.y + b.h)));

    /** Resolve a pointer position to a shape, a side and a side offset. */
    const resolve = (
      p: Pt,
      ev: PointerEvent,
    ): { node: string; side: PortSide; offset: number; point: Pt } | null => {
      let nodeKey: string | null = null;
      const hit = this.hitFromEvent(ev);
      if (hit?.kind === "node" && geom.nodes.has(hit.key)) nodeKey = hit.key;
      if (!nodeKey) {
        let best = SNAP;
        for (const [k, n] of geom.nodes) {
          const d = boxDist(p, n.bbox);
          if (d < best) {
            best = d;
            nodeKey = k;
          }
        }
      }
      // Always a shape: with nothing under/near the drop the end stays on
      // the shape it is connected to.
      if (!nodeKey) nodeKey = end === "start" ? oldFrom : oldTo;
      if (!nodeKey || !geom.nodes.has(nodeKey)) nodeKey = fixedNode;
      const n = nodeKey ? geom.nodes.get(nodeKey) : undefined;
      if (!n) return null;
      const b = n.bbox;
      const side = sideOfPoint(b, p);
      const vertical = side === "left" || side === "right";
      const len = vertical ? b.h : b.w;
      const corner = Math.min(12, len * 0.15);
      const along = (vertical ? p.y : p.x) - (vertical ? b.y : b.x);
      const offset = Math.round(Math.min(len - corner, Math.max(corner, along)) * 10) / 10;
      const point: Pt = vertical
        ? { x: side === "left" ? b.x : b.x + b.w, y: b.y + offset }
        : { x: b.x + offset, y: side === "top" ? b.y : b.y + b.h };
      return { node: nodeKey, side, offset, point };
    };

    let last: { node: string; side: PortSide; offset: number; point: Pt } | null = null;
    let moved = false;
    let live = true;
    const startX = ev.clientX;
    const startY = ev.clientY;

    const drawPreview = (e: PointerEvent): void => {
      if (!geom) return;
      if (!els[0]?.parentNode) for (const el of els) geom.svg.appendChild(el);
      const p = this.svgPointFromClient(e.clientX, e.clientY);
      const r = resolve(p, e);
      if (!r) return;
      last = r;
      const b = geom.nodes.get(r.node)?.bbox;
      if (b) {
        ring.setAttribute("x", String(b.x - 5));
        ring.setAttribute("y", String(b.y - 5));
        ring.setAttribute("width", String(b.w + 10));
        ring.setAttribute("height", String(b.h + 10));
      }
      const fromPt = end === "start" ? r.point : fixedPt;
      const toPt = end === "start" ? fixedPt : r.point;
      const route = routeEdge(fromPt, toPt);
      if (route) {
        this.drawPreviewCurve(line, head, route.d, route.end.pt, route.end.dir, (n) =>
          String(Math.round(n * 100) / 100),
        );
      }
    };

    const move = (e: PointerEvent): void => {
      if (!live) return;
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) > 4) moved = true;
      if (moved) drawPreview(e);
    };
    const cleanup = (): void => {
      if (!live) return;
      live = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cleanup);
      for (const el of els) el.remove();
    };
    const up = (e: PointerEvent): void => {
      if (!live) return;
      if (moved) {
        const p = this.svgPointFromClient(e.clientX, e.clientY);
        last = resolve(p, e) ?? last;
      }
      cleanup();
      if (!moved || !last) return;
      const drop = last as { node: string; side: PortSide; offset: number; point: Pt };
      const newFrom = end === "start" ? drop.node : oldFrom;
      const newTo = end === "end" ? drop.node : oldTo;
      const ops: MeOp[] = [];
      if (doc.model.kind !== "flowchart") return;
      if (newFrom !== oldFrom || newTo !== oldTo) {
        ops.push({ op: "rewireEdge", key: edgeKey, from: newFrom, to: newTo });
      }
      const spec: PortSpec = { side: drop.side, offset: drop.offset };
      const oldKey = portPinKeyOfEdge(doc.model.edges, edgeKey);
      const prev = (doc.portPins ?? []).find((x) => x.key === oldKey);
      const newKey = portPinKeyOfEdge(
        doc.model.edges.map((x) => (x.id === edgeKey ? { ...x, from: newFrom, to: newTo } : x)),
        edgeKey,
      );
      ops.push({
        op: "setPortPin",
        key: newKey,
        source: end === "start" ? spec : (prev?.source ?? null),
        target: end === "end" ? spec : (prev?.target ?? null),
      });
      this.handlers.onOps(ops);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cleanup);
  }

  private drawPreviewCurve(
    line: Element,
    head: Element,
    d: string,
    tip: Pt,
    dir: Pt,
    fmt: (n: number) => string,
  ): void {
    line.setAttribute("d", d);
    const bx = tip.x - dir.x * 11;
    const by = tip.y - dir.y * 11;
    const px = -dir.y;
    const py = dir.x;
    head.setAttribute(
      "d",
      `M${fmt(tip.x)} ${fmt(tip.y)}L${fmt(bx + px * 5)} ${fmt(by + py * 5)}L${fmt(bx - px * 5)} ${fmt(by - py * 5)}Z`,
    );
  }

  // ----------------------------------------------------------- rename

  private onDblClick(ev: MouseEvent): void {
    const hit = this.hitFromEvent(ev);
    if (!hit || !this.doc) return;
    if (hit.kind === "node") {
      const label = this.labelOfNode(hit.key);
      if (label !== null) this.beginInlineEdit(hit.key, label, ev);
    } else if (hit.kind === "edge") {
      const label = this.labelOfEdge(hit.key);
      if (label !== null) this.beginInlineEdit(hit.key, label, ev);
    } else if (hit.kind === "group") {
      const label = this.labelOfGroup(hit.key);
      if (label !== null) this.beginInlineEdit(hit.key, label, ev);
    }
  }

  private labelOfNode(key: string): string | null {
    const m = this.doc?.model;
    if (!m) return null;
    switch (m.kind) {
      case "flowchart":
        return m.nodes.find((n) => n.id === key)?.label ?? null;
      case "sequence":
        return m.participants.find((p) => p.id === key)?.label ?? null;
      case "class":
        return m.entities.find((e) => e.id === key)?.id ?? null;
      case "state":
        return m.entities.find((e) => e.id === key)?.label ?? m.entities.find((e) => e.id === key)?.id ?? null;
      case "er":
        return m.entities.find((e) => e.id === key)?.id ?? null;
      case "mindmap":
        return findMmNode(m.root as MmLike, key)?.text ?? null;
      case "pie":
        return m.slices.find((s) => s.key === key)?.label ?? null;
      case "quadrant":
        return quadPointByKey(m, key)?.label.text ?? null;
      case "timeline": {
        for (const item of m.items) {
          if (item.kind === "raw") continue;
          const periods = item.kind === "section" ? item.periods : [item];
          for (const p of periods) {
            if (p.key === key) return p.period;
            const event = p.events.find((e) => e.key === key);
            if (event) return event.text;
          }
        }
        return null;
      }
      case "gantt":
        return gTaskByKey(m, key)?.label ?? null;
      case "block": {
        const mention = blockMentionOf(m, key);
        return mention ? (mention.label?.text ?? mention.id) : null;
      }
      default:
        return null;
    }
  }

  /** The text a double-click edits on a group: the labels of a quadrant
   *  chart (its title, quadrant and axis labels) and of a timeline (its
   *  title and section names). A sequence frame's condition is edited
   *  through its properties, not inline. */
  private labelOfGroup(key: string): string | null {
    const m = this.doc?.model;
    if (!m) return null;
    if (m.kind === "timeline") {
      if (key === "title") return m.title;
      const section = m.items.find((i) => i.kind === "section" && i.key === key);
      return section && section.kind === "section" ? section.name : null;
    }
    if (m.kind === "gantt") {
      if (key === "title") return m.statements.find((s) => s.kind === "title")?.text ?? null;
      const section = m.statements.find((s) => s.kind === "section" && s.key === key);
      return section && section.kind === "section" ? section.name : null;
    }
    if (m.kind === "block") {
      const composite = blockStatements(m.items).find(
        (s) => s.kind === "composite" && s.key === key,
      );
      return composite && composite.kind === "composite"
        ? (composite.label?.text ?? composite.id)
        : null;
    }
    if (m.kind !== "quadrant") return null;
    if (key === "title") return quadTitle(m)?.text ?? null;
    const quadrant = /^q([1-4])$/.exec(key);
    if (quadrant) return quadQuadrant(m, Number(quadrant[1]) as 1 | 2 | 3 | 4)?.label.text ?? null;
    const axisKey = /^(x|y)(\/end)?$/.exec(key);
    if (!axisKey) return null;
    const axis = axisKey[1] === "x" ? "x" : "y";
    return axisKey[2] ? (quadAxisEnd(m, axis)?.end?.text ?? null) : (quadAxisStart(m, axis)?.start.text ?? null);
  }

  /**
   * The chart coordinates (0…1, clamped) of a point of the svg root's user
   * space in a quadrant chart - where a palette chip was dropped. Null in
   * every other family (nothing there is positioned by a drop).
   */
  chartPointFromSvg(pt: Pt): Pt | null {
    if (this.doc?.model.kind !== "quadrant" || !this.plotBox) return null;
    const at = chartPointOf(pt, this.plotBox);
    return { x: clampCoord(at.x), y: clampCoord(at.y) };
  }

  private labelOfEdge(key: string): string | null {
    const m = this.doc?.model;
    if (!m) return null;
    if (m.kind === "flowchart") {
      return m.edges.find((e) => e.id === key)?.label ?? "";
    }
    if (m.kind === "sequence") {
      const item = allItems(m.items).find((i) => i.key === key);
      if (item && "arrow" in item) return item.label;
    }
    return null;
  }

  beginInlineEdit(key: string, current: string, ev?: MouseEvent): void {
    const input = document.getElementById("me-inline-edit") as HTMLInputElement;
    const selKey = { key };
    input.value = current;
    input.hidden = false;
    if (ev) {
      input.style.left = `${ev.clientX - 40}px`;
      input.style.top = `${ev.clientY - 14}px`;
    } else {
      input.style.left = "60px";
      input.style.top = "60px";
    }
    input.style.width = `${Math.max(90, current.length * 8 + 24)}px`;
    input.focus();
    input.select();
    const commit = (): void => {
      input.removeEventListener("blur", commit);
      input.hidden = true;
      const value = input.value.trim();
      if (value && value !== current) {
        this.handlers.onOp({ op: "rename", key: selKey.key, label: value });
      }
    };
    input.addEventListener("blur", commit);
    input.onkeydown = (e): void => {
      if (e.key === "Enter") {
        commit();
      } else if (e.key === "Escape") {
        input.removeEventListener("blur", commit);
        input.hidden = true;
      }
    };
  }

  /** Recolor + rerender request after theme change. */
  invalidate(): void {
    this.gen++;
  }
}
