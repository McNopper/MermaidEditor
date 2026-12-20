// The draggable element palette: chips per diagram family that the user
// drags onto the canvas; the drop point decides where the new element goes
// (pinned there for flowchart nodes). Rendered per document family.

import type { MeDoc, MeOp, Pt } from "../engine/types";

export interface PaletteHandlers {
  /** True when the current family supports visual palette elements. */
  family: () => string | null;
  /** Execute the op for a chip; `pt` is the svg-space drop point. */
  onDropElement: (op: MeOp, pt: Pt) => void;
  svgPointFromClient: (x: number, y: number) => Pt;
}

interface ChipDef {
  /** DataTransfer payload kind. */
  kind: string;
  /** Small glyph shown on the chip. */
  glyph: string;
  label: string;
  /** Builds the op for a drop (or palette click). */
  op: (pt: Pt) => MeOp;
}

const FC_SHAPES: Array<[string, string, string, string]> = [
  ["square", "▭", "Rectangle", "Step"],
  ["round", "▢", "Rounded", "Step"],
  ["stadium", "▢", "Stadium", "Start / end"],
  ["diamond", "◇", "Diamond", "Decision"],
  ["circle", "○", "Circle", "Connector"],
  ["dblcircle", "◎", "Double circle", "Stop"],
  ["hexagon", "⬡", "Hexagon", "Prepare"],
  ["cylinder", "☸", "Cylinder", "Database"],
  ["subroutine", "⊟", "Subroutine", "Subprocess"],
  ["parallelogram", "▰", "Parallelogram", "Input"],
  ["parallelogramAlt", "▱", "Parallelogram alt", "Output"],
  ["trapezoid", "⏢", "Trapezoid", "Manual"],
  ["flag", "⚑", "Flag", "Tag"],
];

function chipsFor(kind: string): ChipDef[] {
  switch (kind) {
    case "flowchart":
      return [
        ...FC_SHAPES.map(
          ([shape, glyph, label, hint]): ChipDef => ({
            kind: "node",
            glyph,
            label,
            op: (pt) => ({ op: "addNode", shape: shape as "square", label: hint, pt }),
          }),
        ),
        {
          kind: "group",
          glyph: "▦",
          label: "Subgraph",
          op: () => ({ op: "addGroup", label: "Group" }),
        },
      ];
    case "sequence":
      return [
        { kind: "participant", glyph: "▢", label: "Participant", op: () => ({ op: "addParticipant", label: "Participant" }) },
        { kind: "actor", glyph: "☻", label: "Actor", op: () => ({ op: "addParticipant", label: "Actor", actor: true }) },
      ];
    case "class":
      return [{ kind: "class", glyph: "▣", label: "Class", op: () => ({ op: "addClass", label: "Class" }) }];
    case "state":
      return [{ kind: "state", glyph: "▢", label: "State", op: () => ({ op: "addState", label: "state" }) }];
    case "er":
      return [{ kind: "entity", glyph: "▤", label: "Entity", op: () => ({ op: "addClass", label: "ENTITY" }) }];
    case "mindmap":
      return [{ kind: "mindmap", glyph: "◉", label: "Node", op: () => ({ op: "addChild", parent: null, text: "New idea" }) }];
    case "pie":
      return [{ kind: "slice", glyph: "◔", label: "Slice", op: () => ({ op: "addSlice", label: "Slice", value: 10 }) }];
    default:
      return [];
  }
}

const MIME = "application/x-me-element";

export class Palette {
  private el: HTMLElement;
  private handlers: PaletteHandlers;

  constructor(elId: string, handlers: PaletteHandlers) {
    this.el = document.getElementById(elId) as HTMLElement;
    this.handlers = handlers;
  }

  /** Rebuild the chips for the current document family. */
  refresh(doc: MeDoc | null): void {
    const kind = doc && doc.tier === "visual" ? doc.model.kind : null;
    const chips = kind ? chipsFor(kind) : [];
    this.el.hidden = chips.length === 0;
    this.el.innerHTML = "";
    if (chips.length === 0) return;

    const head = document.createElement("div");
    head.className = "pal-head";
    head.textContent = "Elements";
    this.el.appendChild(head);

    for (const chip of chips) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pal-chip";
      btn.draggable = true;
      btn.title = `Drag onto the canvas — ${chip.label}`;
      const glyph = document.createElement("span");
      glyph.className = "pal-glyph";
      glyph.textContent = chip.glyph;
      const label = document.createElement("span");
      label.className = "pal-label";
      label.textContent = chip.label;
      btn.appendChild(glyph);
      btn.appendChild(label);

      btn.addEventListener("dragstart", (ev) => {
        ev.dataTransfer?.setData(MIME, chip.kind);
        ev.dataTransfer?.setData("text/plain", chip.label);
        if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "copy";
      });
      // Click = add at view center (drag = add where dropped).
      btn.addEventListener("click", () => {
        const pt = this.handlers.svgPointFromClient(
          this.el.getBoundingClientRect().width + 160,
          160,
        );
        this.handlers.onDropElement(chip.op(pt), pt);
      });
      this.el.appendChild(btn);
    }
  }
}

/** Install the drop handling on the canvas scroll container. */
export function installCanvasDrop(
  scrollEl: HTMLElement,
  handlers: PaletteHandlers,
): void {
  scrollEl.addEventListener("dragover", (ev) => {
    if (ev.dataTransfer?.types.includes(MIME)) {
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
    }
  });
  scrollEl.addEventListener("drop", (ev) => {
    if (!ev.dataTransfer?.types.includes(MIME)) return;
    ev.preventDefault();
    const kind = ev.dataTransfer.getData(MIME);
    if (!kind) return;
    const pt = handlers.svgPointFromClient(ev.clientX, ev.clientY);
    const chips = chipsFor(handlers.family() ?? "");
    const chip = chips.find((c) => c.kind === kind) ?? chips[0];
    if (chip) handlers.onDropElement(chip.op(pt), pt);
  });
}
