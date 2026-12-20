// The visual editor canvas: renders the mermaid text, applies the document's
// pins (official v13 `A@{ x, y }` syntax) by translating node containers and
// re-anchoring incident edge paths, and lays an interactive overlay on top:
// select, drag (with live edge surgery), connect, inline rename, delete.

import mermaid from "mermaid";
import {
  pointInBox,
  pathEndpoints,
  shiftPathD,
} from "../engine/pathsurgery";
import { mapEntities } from "./adapters";
import { ensureMermaid } from "./themes";
import type { MeDoc, MeOp, Pt } from "../engine/types";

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
  /** Diagram-specific connect (addEdge / addMessage / addRel). */
  onConnect: (from: string, to: string) => void;
  onRendered: (info: RenderInfo) => void;
}

interface NodeGeom {
  key: string;
  el: SVGGElement;
  wrap: SVGGElement | null;
  baseDelta: Pt;
  bbox: { x: number; y: number; w: number; h: number };
}

interface EdgeGeom {
  key: string;
  pathEl: SVGPathElement | SVGLineElement;
  baseD: string;
  labelEl: SVGGElement | null;
  labelBase: Pt | null;
}

interface Geom {
  svg: SVGSVGElement;
  nodes: Map<string, NodeGeom>;
  edges: Map<string, EdgeGeom>;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const HIT_STROKE = 14;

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
  private overlay: SVGSVGElement;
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
  private selRect: SVGRectElement | null = null;
  private connectFromEl: SVGGElement | null = null;
  private dragging: {
    key: string;
    startX: number;
    startY: number;
    basePin: Pt;
    baseBBox: { x: number; y: number };
    startAnchorEdges: { key: string; start: boolean; end: boolean }[];
    moved: boolean;
  } | null = null;
  private panning: { startX: number; startY: number; baseX: number; baseY: number } | null = null;

  constructor(handlers: CanvasHandlers) {
    this.handlers = handlers;
    this.canvasEl = document.getElementById("me-canvas") as HTMLElement;
    this.innerEl = document.getElementById("me-canvas-inner") as HTMLElement;
    this.scrollEl = document.getElementById("me-canvas-scroll") as HTMLElement;
    this.overlay = document.getElementById("me-overlay") as unknown as SVGSVGElement;
    this.errorEl = document.getElementById("me-canvas-error") as HTMLElement;
    this.emptyEl = document.getElementById("me-canvas-empty") as HTMLElement;
    this.wireGestures();
  }

  // ----------------------------------------------------------- rendering

  async render(text: string, doc: MeDoc, opts?: { fit?: boolean }): Promise<void> {
    const myGen = ++this.gen;
    ensureMermaid();
    try {
      const result = await mermaid.render(`me-svg-${myGen}`, text);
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
      this.applyPins(doc, svgEl);
      this.buildGeom(doc, svgEl);
      this.buildOverlay(svgEl);
      this.errorEl.hidden = true;
      this.emptyEl.hidden = doc.model.kind !== "text" || text.trim().length > 0;
      if (opts?.fit) this.fitToContent(svgEl);
      else this.applyTransform();
      this.drawSelection();
      this.handlers.onRendered({ ok: true, text });
    } catch (e) {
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
    this.overlay.innerHTML = "";
    this.errorEl.hidden = true;
    this.emptyEl.hidden = false;
    if (message) this.emptyEl.innerHTML = message;
    this.geom = null;
    this.doc = null;
    this.clearSelection();
  }

  errorLine(): number | undefined {
    return undefined; // parsed from the error overlay in app via onRendered
  }

  // ----------------------------------------------------------- pins

  /** Apply the model's pins: wrap node containers in translate groups. */
  private applyPins(doc: MeDoc, svg: SVGSVGElement): void {
    if (doc.model.kind !== "flowchart") return;
    const mapping = mapEntities(doc, svg);
    for (const node of doc.model.nodes) {
      if (!node.pin) continue;
      const el = mapping.nodes.get(node.id);
      if (!el) continue;
      let bbox: DOMRect;
      try {
        bbox = el.getBBox();
      } catch {
        continue;
      }
      const dx = Math.round(node.pin.x - bbox.x);
      const dy = Math.round(node.pin.y - bbox.y);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const wrap = document.createElementNS(SVG_NS, "g");
      wrap.setAttribute("transform", `translate(${dx} ${dy})`);
      el.parentNode?.insertBefore(wrap, el);
      wrap.appendChild(el);
    }
  }

  private buildGeom(doc: MeDoc, svg: SVGSVGElement): void {
    const mapping = mapEntities(doc, svg);
    const nodes = new Map<string, NodeGeom>();
    const edges = new Map<string, EdgeGeom>();
    this.groupMap = mapping.groups;

    for (const [key, el] of mapping.nodes) {
      let wrap: SVGGElement | null = null;
      let baseDelta: Pt = { x: 0, y: 0 };
      const attr = el.getAttribute("transform");
      if (attr) {
        const m = /translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)/.exec(attr);
        if (m) {
          // Pin wrapper created by applyPins: geometry must be the UNWRAPPED
          // bbox, so measure the child instead.
          wrap = el;
          baseDelta = { x: parseFloat(m[1] ?? "0"), y: parseFloat(m[2] ?? "0") };
        }
      }
      let bboxEl: SVGGElement = el;
      if (wrap && wrap.childElementCount === 1) {
        bboxEl = wrap.firstElementChild as SVGGElement;
      }
      let bbox: DOMRect;
      try {
        bbox = bboxEl.getBBox();
      } catch {
        continue;
      }
      nodes.set(key, {
        key,
        el,
        wrap,
        baseDelta,
        bbox: { x: bbox.x, y: bbox.y, w: bbox.width, h: bbox.height },
      });
    }

    for (const [key, entry] of mapping.edges) {
      if (!entry.path) continue;
      const pathEl = entry.path as SVGPathElement;
      const baseD =
        pathEl.tagName.toLowerCase() === "path"
          ? (pathEl.getAttribute("d") ?? "")
          : "";
      let labelBase: Pt | null = null;
      if (entry.label) {
        const t = entry.label.getAttribute("transform");
        if (t) {
          const m = /translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)/.exec(t);
          if (m) labelBase = { x: parseFloat(m[1] ?? "0"), y: parseFloat(m[2] ?? "0") };
        }
      }
      edges.set(key, { key, pathEl, baseD, labelEl: entry.label, labelBase });
    }

    this.geom = { svg, nodes, edges };
  }

  // ----------------------------------------------------------- overlay

  private buildOverlay(svg: SVGSVGElement): void {
    this.overlay.innerHTML = "";
    this.hitInfo.clear();
    this.selRect = null;
    const w = parseFloat(svg.getAttribute("width") ?? "800") || 800;
    const h = parseFloat(svg.getAttribute("height") ?? "600") || 600;
    this.overlay.setAttribute("width", String(w));
    this.overlay.setAttribute("height", String(h));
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
      this.overlay.appendChild(rect);
      this.hitInfo.set(rect, { kind, key });
    };

    for (const node of this.geom.nodes.values()) {
      let box = node.bbox;
      if (node.wrap && node.baseDelta) {
        box = {
          x: box.x + node.baseDelta.x,
          y: box.y + node.baseDelta.y,
          w: box.w,
          h: box.h,
        };
      }
      addHit("node", node.key, box);
    }
    // Edge hits: wide transparent strokes cloned from the rendered paths.
    for (const edge of this.geom.edges.values()) {
      if (!(edge.pathEl instanceof SVGPathElement)) continue;
      const ghost = document.createElementNS(SVG_NS, "path");
      ghost.setAttribute("d", edge.pathEl.getAttribute("d") ?? "");
      ghost.setAttribute("fill", "none");
      ghost.setAttribute("stroke", "transparent");
      ghost.setAttribute("stroke-width", String(HIT_STROKE));
      ghost.setAttribute("class", "me-hit");
      ghost.style.pointerEvents = "stroke";
      this.overlay.appendChild(ghost);
      this.hitInfo.set(ghost, { kind: "edge", key: edge.key });
    }
    for (const key of this.geom_groups()) {
      const el = this.geom_groups_get(key);
      if (!el) continue;
      let bbox: DOMRect;
      try {
        bbox = el.getBBox();
      } catch {
        continue;
      }
      addHit("group", key, { x: bbox.x, y: bbox.y, w: bbox.width, h: bbox.height });
    }
  }

  private groupMap: Map<string, SVGGElement> | null = null;

  private geom_groups(): string[] {
    return this.groupMap ? [...this.groupMap.keys()] : [];
  }
  private geom_groups_get(key: string): SVGGElement | null {
    return this.groupMap?.get(key) ?? null;
  }

  private applyTransform(): void {
    this.innerEl.style.transform = `translate(${this.panX}px ${this.panY}px) scale(${this.zoom})`;
  }

  fitToContent(svg?: SVGSVGElement): void {
    const target = svg ?? this.geom?.svg;
    if (!target) return;
    const w = parseFloat(target.getAttribute("width") ?? "0") || 800;
    const h = parseFloat(target.getAttribute("height") ?? "0") || 600;
    const cw = this.scrollEl.clientWidth;
    const ch = this.scrollEl.clientHeight;
    const pad = 28;
    const scale = Math.min((cw - pad) / w, (ch - pad) / h);
    this.zoom = Math.max(0.05, Math.min(4, scale > 0 ? scale : 1));
    this.panX = (cw - w * this.zoom) / 2;
    this.panY = (ch - h * this.zoom) / 2;
    this.applyTransform();
    this.handlers_onZoom?.(this.zoom);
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
    const rect = this.scrollEl.getBoundingClientRect();
    return {
      x: (x - rect.left - this.panX) / this.zoom,
      y: (y - rect.top - this.panY) / this.zoom,
    };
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
    this.drawSelection();
  }

  private clearSelection(): void {
    this.selection = null;
    this.drawSelection();
    this.handlers.onSelect(null);
  }

  private drawSelection(): void {
    if (this.selRect) {
      this.selRect.remove();
      this.selRect = null;
    }
    if (this.connectFromEl) {
      this.connectFromEl.remove();
      this.connectFromEl = null;
    }
    if (!this.selection || !this.geom) return;
    const sel = this.selection;
    let box: { x: number; y: number; w: number; h: number } | null = null;
    if (sel.kind === "node") {
      const node = this.geom.nodes.get(sel.key);
      if (node) {
        box = node.bbox;
        if (node.wrap) {
          box = { x: box.x + node.baseDelta.x, y: box.y + node.baseDelta.y, w: box.w, h: box.h };
        }
      }
    } else if (sel.kind === "edge") {
      const edge = this.geom.edges.get(sel.key);
      if (edge && edge.pathEl instanceof SVGPathElement) {
        try {
          const b = edge.pathEl.getBBox();
          box = { x: b.x, y: b.y, w: b.width, h: b.height };
        } catch {
          box = null;
        }
      }
    } else if (sel.kind === "group") {
      const el = this.groupMap?.get(sel.key);
      if (el) {
        try {
          const b = el.getBBox();
          box = { x: b.x, y: b.y, w: b.width, h: b.height };
        } catch {
          box = null;
        }
      }
    }
    if (!box) return;
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(box.x - 4));
    rect.setAttribute("y", String(box.y - 4));
    rect.setAttribute("width", String(box.w + 8));
    rect.setAttribute("height", String(box.h + 8));
    rect.setAttribute("class", "me-sel-rect");
    this.overlay.appendChild(rect);
    this.selRect = rect;
  }

  // ----------------------------------------------------------- gestures

  private wireGestures(): void {
    this.overlay.addEventListener("pointerdown", (ev) => this.onPointerDown(ev));
    this.overlay.addEventListener("dblclick", (ev) => this.onDblClick(ev));
    this.scrollEl.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      const rect = this.scrollEl.getBoundingClientRect();
      this.zoomAt(ev.clientX - rect.left, ev.clientY - rect.top, this.zoom * (ev.deltaY < 0 ? 1.12 : 0.9));
    }, { passive: false });
    this.scrollEl.addEventListener("pointerdown", (ev) => {
      if (ev.target === this.scrollEl || (ev.target as Element).id === "me-canvas") {
        this.panning = {
          startX: ev.clientX,
          startY: ev.clientY,
          baseX: this.panX,
          baseY: this.panY,
        };
        this.scrollEl.setPointerCapture(ev.pointerId);
      }
    });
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

  private hitFromEvent(ev: Event): { kind: SelectionKind; key: string } | null {
    const target = ev.target as Element | null;
    if (!target) return null;
    return this.hitInfo.get(target) ?? null;
  }

  private onPointerDown(ev: PointerEvent): void {
    const hit = this.hitFromEvent(ev);
    if (!hit) return;
    ev.preventDefault();
    if (this.connectMode) {
      this.handleConnectPick(hit);
      return;
    }
    if (hit.kind === "node" && ev.button === 0 && this.canDrag()) {
      this.beginDrag(hit.key, ev);
    }
  }

  private canDrag(): boolean {
    return this.doc?.model.kind === "flowchart";
  }

  private beginDrag(key: string, ev: PointerEvent): void {
    const node = this.geom?.nodes.get(key);
    const doc = this.doc;
    if (!node || !doc || doc.model.kind !== "flowchart") return;
    const model = doc.model;
    const modelNode = model.nodes.find((n) => n.id === key);
    if (!modelNode) return;

    const nodeBox = {
      x: node.bbox.x - 6,
      y: node.bbox.y - 6,
      w: node.bbox.w + 12,
      h: node.bbox.h + 12,
    };
    const startAnchorEdges: { key: string; start: boolean; end: boolean }[] = [];
    for (const edge of this.geom?.edges.values() ?? []) {
      const ends = edge.baseD ? pathEndpoints(edge.baseD) : null;
      if (!ends) continue;
      const start = pointInBox(ends.first, nodeBox);
      const end = pointInBox(ends.last, nodeBox);
      if (start || end) startAnchorEdges.push({ key: edge.key, start, end });
    }

    this.dragging = {
      key,
      startX: ev.clientX,
      startY: ev.clientY,
      basePin: modelNode.pin
        ? { ...modelNode.pin }
        : { x: node.bbox.x + node.baseDelta.x, y: node.bbox.y + node.baseDelta.y },
      baseBBox: { x: node.bbox.x + node.baseDelta.x, y: node.bbox.y + node.baseDelta.y },
      startAnchorEdges,
      moved: false,
    };

    const move = (e: PointerEvent): void => {
      const d = this.dragging;
      if (!d || !this.geom) return;
      const dx = (e.clientX - d.startX) / this.zoom;
      const dy = (e.clientY - d.startY) / this.zoom;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) d.moved = true;
      const node2 = this.geom.nodes.get(d.key);
      if (node2?.wrap) {
        node2.wrap.setAttribute(
          "transform",
          `translate(${node2.baseDelta.x + dx} ${node2.baseDelta.y + dy})`,
        );
      }
      for (const linked of d.startAnchorEdges) {
        const edge = this.geom.edges.get(linked.key);
        if (!edge || !(edge.pathEl instanceof SVGPathElement)) continue;
        edge.pathEl.setAttribute(
          "d",
          shiftPathD(edge.baseD, {
            start: linked.start ? { x: dx, y: dy } : undefined,
            end: linked.end ? { x: dx, y: dy } : undefined,
          }),
        );
        if (edge.labelEl && edge.labelBase) {
          edge.labelEl.setAttribute(
            "transform",
            `translate(${edge.labelBase.x + dx / 2} ${edge.labelBase.y + dy / 2})`,
          );
        }
      }
      this.drawLiveSelection(d.key, dx, dy);
    };

    const up = (e: PointerEvent): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const d = this.dragging;
      this.dragging = null;
      if (!d || !this.doc) return;
      if (d.moved) {
        const dx = (e.clientX - d.startX) / this.zoom;
        const dy = (e.clientY - d.startY) / this.zoom;
        // Round to whole pixels: the official pin syntax uses integers.
        const pin = { x: Math.round(d.basePin.x + dx), y: Math.round(d.basePin.y + dy) };
        this.handlers.onOp({ op: "movePin", key: d.key, pt: pin });
      } else {
        this.setSelection({ kind: "node", key: d.key });
        this.handlers.onSelect(this.selection);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  private drawLiveSelection(key: string, dx: number, dy: number): void {
    if (!this.geom) return;
    const node = this.geom.nodes.get(key);
    if (!node) return;
    const box = {
      x: node.bbox.x + node.baseDelta.x + dx,
      y: node.bbox.y + node.baseDelta.y + dy,
      w: node.bbox.w,
      h: node.bbox.h,
    };
    if (this.selRect) this.selRect.remove();
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(box.x - 4));
    rect.setAttribute("y", String(box.y - 4));
    rect.setAttribute("width", String(box.w + 8));
    rect.setAttribute("height", String(box.h + 8));
    rect.setAttribute("class", "me-sel-rect");
    this.overlay.appendChild(rect);
    this.selRect = rect;
  }

  private handleConnectPick(hit: { kind: SelectionKind; key: string }): void {
    if (hit.kind !== "node") return;
    if (this.connectFrom === null) {
      this.connectFrom = hit.key;
      const el = this.geom?.nodes.get(hit.key);
      if (el) {
        const box = el.bbox;
        const rect = document.createElementNS(SVG_NS, "rect");
        rect.setAttribute("x", String(box.x - 5));
        rect.setAttribute("y", String(box.y - 5));
        rect.setAttribute("width", String(box.w + 10));
        rect.setAttribute("height", String(box.h + 10));
        rect.setAttribute("class", "me-connect-src");
        this.overlay.appendChild(rect);
        this.connectFromEl = rect;
      }
      return;
    }
    const from = this.connectFrom;
    this.cancelConnect();
    if (from !== hit.key) {
      this.handlers.onConnect(from, hit.key);
    }
  }

  private connectFrom: string | null = null;

  setConnectMode(on: boolean): void {
    this.connectMode = on;
    this.scrollEl.style.cursor = on ? "crosshair" : "";
    if (!on) this.cancelConnect();
  }

  private cancelConnect(): void {
    this.connectFrom = null;
    if (this.connectFromEl) {
      this.connectFromEl.remove();
      this.connectFromEl = null;
    }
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
      default:
        return null;
    }
  }

  private labelOfEdge(key: string): string | null {
    const m = this.doc?.model;
    if (!m) return null;
    if (m.kind === "flowchart") {
      return m.edges.find((e) => e.id === key)?.label ?? "";
    }
    if (m.kind === "sequence") {
      const item = m.items.find((i) => i.key === key);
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
