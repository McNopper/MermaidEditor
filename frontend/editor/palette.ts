// The draggable element palette, draw.io-style: collapsible categories per
// diagram family; every supported element is a chip that can be dragged
// onto the canvas (the drop point decides where it goes — pinned there for
// flowchart nodes) or clicked (added at the view center).
//
// Drag is POINTER-based (pointerdown on a chip, pointerup over the
// canvas), not HTML5 drag-and-drop: Tauri's file-drop interception
// (`dragDropEnabled: true`) swallows HTML5 drag events on WebView2, while
// pointer events always reach the page. File drops keep working through the
// Tauri drag-drop event.

import type { FcShape, MeDoc, MeOp, Pt, SeqFrameKind } from "../engine/types";
import { metaFor } from "../engine/registry";
import {
  FC_SHAPE_INFO,
  NAMED_SHAPES,
  PALETTE_NAMED_SHORTS,
  namedShape,
  shapeTooltip,
} from "../engine/shapes";
import { CHIP_ICONS, CHEVRON, lucideIcon, shapeThumb, type IconNode } from "./icons";
import { BLOCK_SHAPES } from "../engine/block";

/** A block shape chip's thumbnail: mermaid's drawing of the same shape
 *  (the wrapper is the block grammar; the shape names are mermaid's own). */
const BLOCK_SHAPE_GLYPH: Record<string, FcShape> = {
  Rectangle: "square",
  "Rounded Rectangle": "round",
  Stadium: "stadium",
  "Framed Rectangle": "subroutine",
  Cylinder: "cylinder",
  Circle: "circle",
  "Double Circle": "dblcircle",
  Diamond: "diamond",
  Hexagon: "hexagon",
  Flag: "flag",
  Bang: namedShape("bang"),
  Cloud: namedShape("cloud"),
  "Lean Right": "parallelogram",
  "Lean Left": "parallelogramAlt",
  "Trapezoid Base Bottom": "trapezoid",
  "Trapezoid Base Top": "trapezoidAlt",
};

export interface PaletteHandlers {
  /** Current diagram family (model kind) or null when not editable. */
  family: () => string | null;
  /** Execute ops for a dropped/clicked chip as one batch. */
  onDropElement: (ops: MeOp[], pt: Pt) => void;
  svgPointFromClient: (x: number, y: number) => Pt;
  /** A point of the svg's user space as chart coordinates (0…1) where a
   *  family positions its elements that way (quadrant charts); null
   *  elsewhere. */
  chartPointFromSvg: (pt: Pt) => Pt | null;
}

/** What a chip shows on its left: mermaid's own drawing of a shape, or a
 *  lucide icon (an `[tag, attrs]` node list). */
export type ChipGlyph = { shape: FcShape } | IconNode;

const isIcon = (glyph: ChipGlyph): glyph is IconNode => Array.isArray(glyph);

interface ChipDef {
  /** Element kind (informational; the drop site is what matters). */
  kind: string;
  /** The chip's picture: a shape thumbnail or an icon. */
  glyph: ChipGlyph;
  /** The chip's label: mermaid v13's official name, one line. */
  label: string;
  /** Tooltip: official name with its semantic meaning. */
  title?: string;
  /** Builds the ops for a drop (or palette click). `toChart` reads the drop
   *  point as chart coordinates where the family positions by them. */
  build: (pt: Pt, doc: MeDoc | null, toChart: (pt: Pt) => Pt | null) => MeOp[];
}

interface CategoryDef {
  label: string;
  chips: ChipDef[];
}

const FC_SHAPES: Array<[FcShape, string, string]> = FC_SHAPE_INFO.filter(
  (s) => s.shape !== "text",
).map((s) => [s.shape, s.name, s.hint]);

/** The palette's named shapes (metadata syntax), in the official list's
 *  order, with their official names. */
const NAMED_CHIPS: Array<[FcShape, string, string]> = PALETTE_NAMED_SHORTS.map((short) => {
  const info = NAMED_SHAPES.find((n) => n.short === short);
  return [namedShape(short), info?.name ?? short, info?.semantic ?? short];
});

const nodeChip = (shape: FcShape, label: string, hint: string): ChipDef => ({
  kind: "node",
  glyph: { shape },
  label,
  title: shapeTooltip(shape),
  build: (pt) => [{ op: "addNode", shape, label: hint, pt }],
});

/** A shape chip: the thumbnail is mermaid's drawing of that shape. */
const shapeChip = ([shape, label, hint]: [FcShape, string, string]): ChipDef =>
  nodeChip(shape, label, hint);

/** Sequence frames: keyword (mermaid's own), chip label, default condition. */
const SEQ_FRAMES: Array<[SeqFrameKind, string, string]> = [
  ["loop", "Loop", "every time"],
  ["alt", "Alt", "yes"],
  ["par", "Par", "in parallel"],
  ["opt", "Opt", "maybe"],
  ["break", "Break", "on error"],
  ["critical", "Critical", "critical action"],
  ["rect", "Rect", "rgb(230, 240, 255)"],
];

function categoriesFor(kind: string): CategoryDef[] {
  switch (kind) {
    case "flowchart":
      return [
        {
          label: "Shapes",
          chips: FC_SHAPES.map(shapeChip),
        },
        {
          label: "More shapes",
          chips: NAMED_CHIPS.map(shapeChip),
        },
        {
          label: "Containers",
          chips: [
            {
              kind: "group",
              glyph: CHIP_ICONS.group,
              label: "Subgraph",
              build: () => [{ op: "addGroup", label: "Group" }],
            },
          ],
        },
      ];
    case "sequence":
      return [
        {
          label: "Participants",
          chips: [
            {
              kind: "participant",
              glyph: CHIP_ICONS.participant,
              label: "Participant",
              build: () => [{ op: "addParticipant", label: "Participant" }],
            },
            {
              kind: "actor",
              glyph: CHIP_ICONS.actor,
              label: "Actor",
              build: () => [{ op: "addParticipant", label: "Actor", actor: true }],
            },
          ],
        },
        {
          label: "Annotations",
          chips: [
            {
              kind: "note",
              glyph: CHIP_ICONS.note,
              label: "Note",
              build: (_pt, doc) => {
                const m = doc?.model;
                if (m?.kind === "sequence" && m.participants[0]) {
                  return [
                    {
                      op: "addNote",
                      anchor: "over",
                      of: [m.participants[0].id],
                      text: "Note",
                    },
                  ];
                }
                return [
                  { op: "addParticipant", label: "Participant" },
                  { op: "addNote", anchor: "over", of: ["Participant"], text: "Note" },
                ];
              },
            },
          ],
        },
        {
          label: "Frames",
          // mermaid v13's frame keywords, title-cased; the chip adds the
          // frame with its default condition text.
          chips: SEQ_FRAMES.map(([kind, label, condition]) => ({
            kind: "frame",
            glyph: CHIP_ICONS.frame,
            label,
            title: `${label} frame`,
            build: () => [{ op: "addFrame", kind, label: condition }],
          })),
        },
      ];
    case "class":
      return [
        {
          label: "Elements",
          chips: [
            { kind: "class", glyph: CHIP_ICONS.class, label: "Class", build: () => [{ op: "addClass", label: "Class" }] },
          ],
        },
      ];
    case "state":
      return [
        {
          label: "Elements",
          chips: [
            { kind: "state", glyph: CHIP_ICONS.state, label: "State", build: () => [{ op: "addState", label: "state" }] },
          ],
        },
      ];
    case "er":
      return [
        {
          label: "Elements",
          chips: [
            { kind: "entity", glyph: CHIP_ICONS.entity, label: "Entity", build: () => [{ op: "addClass", label: "ENTITY" }] },
          ],
        },
      ];
    case "mindmap":
      return [
        {
          label: "Elements",
          chips: [
            { kind: "mindmap", glyph: CHIP_ICONS.mindmap, label: "Node", build: () => [{ op: "addChild", parent: null, text: "New idea" }] },
          ],
        },
      ];
    case "pie":
      return [
        {
          label: "Elements",
          chips: [
            { kind: "slice", glyph: CHIP_ICONS.slice, label: "Slice", build: () => [{ op: "addSlice", label: "Slice", value: 10 }] },
          ],
        },
      ];
    case "quadrant":
      return [
        {
          label: "Elements",
          chips: [
            {
              kind: "point",
              glyph: CHIP_ICONS.point,
              label: "Point",
              title: "a point where it is dropped",
              // dropped in the plot: its chart coordinates; dropped outside
              // it or clicked: clamped to the chart's edge / its centre
              build: (pt, _doc, toChart) => {
                const at = toChart(pt) ?? { x: 0.5, y: 0.5 };
                return [{ op: "addPoint", label: "Point", x: at.x, y: at.y }];
              },
            },
          ],
        },
      ];
    case "timeline":
      return [
        {
          label: "Elements",
          chips: [
            {
              kind: "period",
              glyph: CHIP_ICONS.period,
              label: "Period",
              title: "a time period with its first event",
              build: () => [{ op: "addPeriod", label: "Period", event: "Event" }],
            },
            {
              kind: "event",
              glyph: CHIP_ICONS.note,
              label: "Event",
              title: "an event of the last period",
              build: (_pt, doc) => {
                const m = doc?.model;
                const periods =
                  m?.kind === "timeline"
                    ? m.items.flatMap((i) => (i.kind === "section" ? i.periods : i.kind === "period" ? [i] : []))
                    : [];
                const last = periods[periods.length - 1];
                return last
                  ? [{ op: "addEvent", period: last.key, text: "Event" }]
                  : [{ op: "addPeriod", label: "Period", event: "Event" }];
              },
            },
            {
              kind: "section",
              glyph: CHIP_ICONS.section,
              label: "Section",
              title: "a section, and the periods it groups",
              build: () => [{ op: "addSection", name: "Section" }],
            },
          ],
        },
      ];
    case "gantt":
      return [
        {
          label: "Elements",
          chips: [
            {
              kind: "task",
              glyph: CHIP_ICONS.period,
              label: "Task",
              title: "a task bar, with mermaid's own task data",
              build: () => [{ op: "addTask", label: "Task" }],
            },
            {
              kind: "section",
              glyph: CHIP_ICONS.section,
              label: "Section",
              title: "a section, and the tasks under it",
              build: () => [{ op: "addSection", name: "Section" }],
            },
          ],
        },
      ];
    case "block":
      return [
        {
          label: "Shapes",
          chips: BLOCK_SHAPES.filter((s) => !s.dirs).map((s) => ({
            kind: "block",
            glyph: { shape: BLOCK_SHAPE_GLYPH[s.name] ?? "square" },
            label: s.name,
            title: `${s.name} - ${s.hint}`,
            build: () => [{ op: "addBlock", label: s.hint, wrap: s.name }],
          })),
        },
        {
          label: "Special blocks",
          chips: [
            {
              kind: "block",
              glyph: CHIP_ICONS.blockArrow,
              label: "Block Arrow",
              title: "Block Arrow - flow",
              build: () => [{ op: "addBlock", label: "Flow", wrap: "Block Arrow" }],
            },
            {
              kind: "space",
              glyph: CHIP_ICONS.space,
              label: "Space Block",
              title: "Space Block - empty cells of the grid",
              build: () => [{ op: "addSpace" }],
            },
            {
              kind: "composite",
              glyph: CHIP_ICONS.group,
              label: "Composite Block",
              title: "Composite Block - a block inside a block",
              build: () => [{ op: "addComposite" }],
            },
          ],
        },
      ];
    default:
      return [];
  }
}

/** The chip currently under a pointer drag (module-wide: one pointer). */
let activeDragChip: ChipDef | null = null;
let lastDropAt = 0;

export class Palette {
  private el: HTMLElement;
  private handlers: PaletteHandlers;
  private doc: MeDoc | null = null;
  /** Collapsed category keys ("kind/label"). */
  private collapsed = new Set<string>();

  constructor(elId: string, handlers: PaletteHandlers) {
    this.el = document.getElementById(elId) as HTMLElement;
    this.handlers = handlers;
  }

  /** Rebuild the chips for the current document family. */
  refresh(doc: MeDoc | null): void {
    this.doc = doc;
    const kind = doc && doc.tier === "visual" ? doc.model.kind : null;
    const cats = kind ? categoriesFor(kind) : [];
    this.el.hidden = cats.length === 0;
    this.el.innerHTML = "";
    if (cats.length === 0) return;

    const head = document.createElement("div");
    head.className = "pal-head";
    head.textContent = doc ? `Elements — ${metaFor(doc.type).label}` : "Elements";
    this.el.appendChild(head);

    for (const cat of cats) {
      const key = `${kind}/${cat.label}`;
      const collapsed = this.collapsed.has(key);

      const catHead = document.createElement("button");
      catHead.type = "button";
      catHead.className = "pal-cat" + (collapsed ? " collapsed" : "");
      catHead.setAttribute("aria-expanded", collapsed ? "false" : "true");
      const chevron = document.createElement("span");
      chevron.className = "pal-chevron";
      chevron.appendChild(lucideIcon(collapsed ? CHEVRON.closed : CHEVRON.open));
      const catLabel = document.createElement("span");
      catLabel.textContent = cat.label;
      const count = document.createElement("span");
      count.className = "pal-count";
      count.textContent = String(cat.chips.length);
      catHead.append(chevron, catLabel, count);
      catHead.addEventListener("click", (ev) => {
        // A drag that ends on a category header must not toggle it.
        if (Date.now() - lastDropAt < 400) return;
        ev.stopPropagation();
        if (this.collapsed.has(key)) this.collapsed.delete(key);
        else this.collapsed.add(key);
        this.refresh(this.doc);
      });
      this.el.appendChild(catHead);

      if (collapsed) continue;
      const body = document.createElement("div");
      body.className = "pal-body";
      for (const chip of cat.chips) this.appendChip(body, chip);
      this.el.appendChild(body);
    }
  }

  private appendChip(body: HTMLElement, chip: ChipDef): void {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pal-chip";
    btn.title = `Drag onto the canvas — ${chip.title ?? chip.label}`;
    const glyph = document.createElement("span");
    glyph.className = "pal-glyph";
    if (isIcon(chip.glyph)) {
      glyph.appendChild(lucideIcon(chip.glyph));
    } else {
      // mermaid's own drawing of the shape: it arrives asynchronously from
      // the one render every shape chip shares
      glyph.classList.add("pending");
      void shapeThumb(chip.glyph.shape).then((thumb) => {
        glyph.classList.remove("pending");
        if (thumb && glyph.isConnected) glyph.appendChild(thumb);
      });
    }
    const label = document.createElement("span");
    label.className = "pal-label";
    label.textContent = chip.label;
    btn.appendChild(glyph);
    btn.appendChild(label);

    btn.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      activeDragChip = chip;
      document.body.classList.add("palette-dragging");
    });
    // Click (pointer stayed on the chip) = add at the view center. A drag
    // ending over the canvas suppresses this via lastDropAt.
    btn.addEventListener("click", () => {
      if (Date.now() - lastDropAt < 400) return;
      const rect = this.handlers.svgPointFromClient(
        this.el.getBoundingClientRect().right + 120,
        this.el.getBoundingClientRect().top + 140,
      );
      this.handlers.onDropElement(chip.build(rect, this.doc, (pt) => this.handlers.chartPointFromSvg(pt)), rect);
    });
    body.appendChild(btn);
  }
}

/** Install the drop handling on the canvas scroll container. */
export function installCanvasDrop(
  scrollEl: HTMLElement,
  handlers: PaletteHandlers,
  getDoc: () => MeDoc | null,
): void {
  const inside = (x: number, y: number): boolean => {
    const rect = scrollEl.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  };

  window.addEventListener("pointermove", (ev) => {
    if (!activeDragChip) return;
    scrollEl.classList.toggle("drop-target", inside(ev.clientX, ev.clientY));
  });

  window.addEventListener("pointerup", (ev) => {
    const chip = activeDragChip;
    if (!chip) return;
    activeDragChip = null;
    document.body.classList.remove("palette-dragging");
    scrollEl.classList.remove("drop-target");
    if (!inside(ev.clientX, ev.clientY)) return;
    lastDropAt = Date.now();
    const pt = handlers.svgPointFromClient(ev.clientX, ev.clientY);
    handlers.onDropElement(chip.build(pt, getDoc(), (p) => handlers.chartPointFromSvg(p)), pt);
  });
}
