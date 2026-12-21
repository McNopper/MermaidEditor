// The editor's icons. Two sources, each the right tool for its job:
//
//  - Chrome icons (toolbar, palette chevrons, the non-shape chips) come from
//    lucide - the established icon set (ISC), bundled offline through its
//    tree-shaken ESM entry, so only the icons used here are in the bundle.
//  - The palette's shape chips show mermaid's OWN drawing of the shape: one
//    diagram with a node per shape is rendered once and everything of each
//    node except its label is lifted out. A general icon set has no
//    rounded rectangle, parallelogram or trapezoid, and a hand-drawn look
//    would drift from the pinned renderer; taken from the renderer, the
//    thumbnail is always the shape the user will get.

import mermaid from "mermaid";
import {
  ArrowRight,
  Box,
  Calendar,
  ChartPie,
  ChartScatter,
  ChevronDown,
  ChevronRight,
  Clock,
  Frame,
  MessageSquare,
  Redo2,
  Rows3,
  Sheet,
  Square,
  SquareDashed,
  SquareUser,
  Undo2,
  UserRound,
  ZoomIn,
  ZoomOut,
  createElement,
  type IconNode,
} from "lucide";
import { FC_SHAPE_INFO, NAMED_SHAPES, shapeInfoFor } from "../engine";
import type { FcShape } from "../engine/types";
import { ensureMermaid } from "./themes";

const SVG_NS = "http://www.w3.org/2000/svg";

/** lucide's icon description (re-exported so lucide is imported here only). */
export type { IconNode };

/** A lucide icon as an inline SVG element (sized by CSS through `class`). */
export function lucideIcon(node: IconNode, cls = "icon"): SVGSVGElement {
  const el = createElement(node) as SVGSVGElement;
  el.setAttribute("class", cls);
  el.setAttribute("aria-hidden", "true");
  return el;
}

/** The palette's non-shape chips, one icon per element kind. */
export const CHIP_ICONS = {
  group: Box,
  participant: SquareUser,
  actor: UserRound,
  note: MessageSquare,
  frame: Frame,
  class: Rows3,
  state: Square,
  entity: Sheet,
  mindmap: ChevronRight,
  slice: ChartPie,
  point: ChartScatter,
  period: Clock,
  section: Calendar,
  space: SquareDashed,
  blockArrow: ArrowRight,
} as const;
export const CHEVRON = { open: ChevronDown, closed: ChevronRight } as const;

/** Toolbar and chrome icons by the `data-icon` name used in index.html. */
const CHROME_ICONS: Record<string, IconNode> = {
  "chevron-down": ChevronDown,
  undo: Undo2,
  redo: Redo2,
  "zoom-in": ZoomIn,
  "zoom-out": ZoomOut,
};

/** Replace every `[data-icon]` placeholder in `root` with its icon. */
export function installChromeIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>("[data-icon]").forEach((placeholder) => {
    const node = CHROME_ICONS[placeholder.dataset.icon ?? ""];
    if (!node) return;
    placeholder.replaceWith(lucideIcon(node, `icon icon-${placeholder.dataset.icon ?? ""}`));
  });
}

// ------------------------------------------------------- shape thumbnails

/** Every shape the palette shows, by mermaid's own short name. */
const THUMBED_SHAPES: string[] = [
  ...FC_SHAPE_INFO.map((s) => s.short),
  ...NAMED_SHAPES.map((s) => s.short),
];

let thumbs: Promise<Map<string, SVGSVGElement>> | null = null;

/**
 * A small standalone <svg> of mermaid's drawing of `shape` (a clone), or
 * null when it cannot be rendered. All shapes come from one render, made
 * on first use and kept for the session.
 */
export function shapeThumb(shape: FcShape): Promise<SVGSVGElement | null> {
  thumbs ??= renderThumbs().catch(() => new Map());
  return thumbs.then((map) => {
    const thumb = map.get(shapeInfoFor(shape).short);
    return thumb ? (thumb.cloneNode(true) as SVGSVGElement) : null;
  });
}

/** One diagram with a node per shape; each node's drawing without its label. */
async function renderThumbs(): Promise<Map<string, SVGSVGElement>> {
  ensureMermaid();
  // A multi-line label gives the node a box closer to the chip's shape:
  // mermaid's minimum node width would otherwise make every drawing a
  // thin strip once fitted into the chip.
  const label = "x<br/>x<br/>x<br/>x<br/>x";
  const lines = THUMBED_SHAPES.map((short) => `    s${short.replace(/[^\w-]/g, "_")}@{ shape: ${short}, label: "${label}" }`);
  const { svg } = await mermaid.render("me-shape-thumbs", `flowchart LR\n${lines.join("\n")}\n`);
  const host = document.createElement("div");
  // in the document (getBBox needs a rendered element), out of sight
  host.style.cssText = "position:fixed;left:-99999px;top:0;width:1px;height:1px;overflow:hidden";
  host.innerHTML = svg;
  document.body.appendChild(host);
  const out = new Map<string, SVGSVGElement>();
  try {
    for (const short of THUMBED_SHAPES) {
      const node = host.querySelector(`g.node[data-id="s${short.replace(/[^\w-]/g, "_")}"]`);
      if (!node) continue;
      const thumb = document.createElementNS(SVG_NS, "svg");
      for (const child of [...node.children]) {
        if (!/^(text|foreignObject)$/.test(child.tagName.toLowerCase())) thumb.appendChild(child);
      }
      if (thumb.childElementCount === 0) continue;
      // in the document (off-screen) while measured: getBBox is 0 x 0 for a
      // detached element
      host.appendChild(thumb);
      try {
        const box = thumb.getBBox();
        if (box.width > 0 && box.height > 0) {
          // the drawing referenced the render's style variables and classes;
          // the thumbnail carries its own look (CSS: outline in the chip's colour)
          for (const el of thumb.querySelectorAll("*")) {
            for (const attr of ["fill", "stroke", "filter", "style", "class"]) el.removeAttribute(attr);
          }
          thumb.setAttribute("viewBox", `${box.x} ${box.y} ${box.width} ${box.height}`);
          thumb.setAttribute("class", "shape-thumb");
          thumb.setAttribute("aria-hidden", "true");
          out.set(short, thumb.cloneNode(true) as SVGSVGElement);
        }
      } catch {
        /* not measurable: no thumbnail for this shape */
      } finally {
        thumb.remove();
      }
    }
  } finally {
    host.remove();
  }
  return out;
}
