// The properties panel: shows and edits the selected entity. Every commit
// becomes one op through the sync controller, so the mermaid text and the
// canvas regenerate together.

import type { ErAttr, ErCard, MeDoc, MeOp, PortSpec, QuadStyles, QuadrantModel, StyleDef } from "../engine/types";
import type { ClassModel, FcHead, FcShape, FlowchartModel, SeqArrow, StateModel } from "../engine/types";
import type { Selection } from "./canvas";
import { portPinKeyOfEdge } from "../engine";
import { FC_SHAPE_INFO, NAMED_SHAPES, namedShape } from "../engine/shapes";
import {
  allItems,
  blockLinkOf,
  blockMentionOf,
  blockStatementOf,
  BLOCK_SHAPES,
  SEQ_ARROWS,
  classDefNameForModel,
  gTaskByKey,
  gTitle,
  headAllowedForLine,
  quadAxisEnd,
  quadAxisStart,
  quadPointByKey,
  quadQuadrant,
  quadTitle,
} from "../engine";

/** Block link tokens as mermaid's lexer reads them - the docs show the
 *  tokens; there are no per-token names to invent. */
const BLOCK_LINKS: ReadonlyArray<readonly [string, string]> = [
  ["-->", "-->"],
  ["---", "---"],
  ["-.-", "-.-"],
  ["==>", "==>"],
  ["--o", "--o"],
  ["--x", "--x"],
  ["<-->", "<-->"],
];

export interface PropsHandlers {
  onOp: (op: MeOp) => void;
}

/** Every shape the properties panel can switch a node to: the classic
 *  shapes plus all official v13 named shapes, under their official names. */
const SHAPES: Array<[string, string]> = [
  ...FC_SHAPE_INFO.map((s) => [s.shape, s.name] as [string, string]),
  ...NAMED_SHAPES.map((s) => [namedShape(s.short), `${s.name} (${s.semantic})`] as [string, string]),
];

const FC_HEADS: Array<[string, string]> = [
  ["arrow", "Arrow"],
  ["open", "Open line"],
  ["circle", "Circle"],
  ["cross", "Cross"],
];
const FC_LINES: Array<[string, string]> = [
  ["solid", "Solid"],
  ["dotted", "Dotted"],
  ["thick", "Thick"],
];
const SEQ_ACTIVATIONS: Array<[string, string]> = [
  ["", "None"],
  ["+", "Activate (+)"],
  ["-", "Deactivate (-)"],
];
const SEQ_CENTRAL: Array<[string, string]> = [
  ["none", "None"],
  ["from", "At source"],
  ["to", "At target"],
  ["both", "At source and target"],
];
const CLS_KINDS: Array<[string, string]> = [
  ["association", "Association"],
  ["extends", "Inheritance"],
  ["composition", "Composition"],
  ["aggregation", "Aggregation"],
  ["dependency", "Dependency"],
  ["realizes", "Realizes"],
  ["link", "Link"],
];
const ER_CARDS: Array<[string, string]> = [
  ["zeroOrOne", "Zero or one"],
  ["exactlyOne", "Exactly one"],
  ["zeroOrMore", "Zero or more"],
  ["oneOrMore", "One or more"],
];

interface MmLike {
  key: string;
  text: string;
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

export class PropsPanel {
  private el: HTMLElement;
  private handlers: PropsHandlers;
  /** True while the diagram's own form is shown (a flowchart's class
   *  definitions, a quadrant chart's labels and axes - they belong to the
   *  diagram, not to a selection); the next selection ends it. */
  private stylesMode = false;

  constructor(handlers: PropsHandlers) {
    this.handlers = handlers;
    this.el = document.getElementById("me-props") as HTMLElement;
  }

  show(doc: MeDoc, sel: Selection | null): void {
    if (!sel) {
      if (this.stylesMode && (doc.model.kind === "flowchart" || doc.model.kind === "quadrant" || doc.model.kind === "class" || doc.model.kind === "state")) {
        this.showStyles(doc);
        return;
      }
      this.el.hidden = true;
      this.el.innerHTML = "";
      return;
    }
    this.stylesMode = false;
    const html = this.build(doc, sel);
    if (!html) {
      this.el.hidden = true;
      return;
    }
    this.el.hidden = false;
    this.el.innerHTML = html;
    this.wire(doc, sel);
  }

  /** The diagram's own form, shown through the Diagram menu: the class
   *  definitions of a flowchart, class or state diagram (list, rename,
   *  restyle, add, delete), or a quadrant chart's labels and axes. Stays
   *  up across re-renders until something is selected or it is closed. */
  showStyles(doc: MeDoc): void {
    const m = doc.model;
    if (m.kind === "flowchart" || m.kind === "class" || m.kind === "state") {
      this.stylesMode = true;
      this.el.hidden = false;
      const carriers = m.kind === "flowchart" ? m.nodes : m.entities;
      this.el.innerHTML = this.buildStyles(m.classDefs, carriers);
      this.wireStyles(m);
      return;
    }
    if (m.kind === "quadrant") {
      this.stylesMode = true;
      this.el.hidden = false;
      this.el.innerHTML = this.buildChart(m);
      this.wireChart(m);
      return;
    }
    this.stylesMode = false;
    this.el.hidden = true;
  }

  private field(id: string, label: string, value: string, placeholder = ""): string {
    return `<span class="pf"><label for="${id}">${label}</label><input id="${id}" value="${escapeAttr(value)}"${placeholder ? ` placeholder="${escapeAttr(placeholder)}"` : ""} /></span>`;
  }

  /** A select; an option's third element disables it (with the fourth as
   *  the reason, shown as a tooltip). */
  private select(
    id: string,
    label: string,
    options: ReadonlyArray<readonly [string, string, boolean?, string?]>,
    value: string,
  ): string {
    const opts = options
      .map(
        ([v, l, disabled, why]) =>
          `<option value="${v}"${v === value ? " selected" : ""}${disabled ? ' disabled title="' + escapeAttr(why ?? "") + '"' : ""}>${l}</option>`,
      )
      .join("");
    return `<span class="pf"><label for="${id}">${label}</label><select id="${id}">${opts}</select></span>`;
  }

  private area(id: string, label: string, value: string, rows = 6): string {
    return `<span class="pf wide"><label for="${id}">${label}</label><textarea id="${id}" rows="${rows}">${escapeHtml(value)}</textarea></span>`;
  }

  /** A node's own `style` statement and the classes it carries - one toggle
   *  per class definition of the diagram. */
  private nodeStyleHtml(defs: StyleDef[], styleText: string | null, classes: string[]): string {
    const toggles = defs.map((def) => {
      const on = classes.includes(def.name);
      const title = `classDef ${def.name} ${def.styleText}`;
      return `<button type="button" class="cls-toggle${on ? " on" : ""}" data-cls="${escapeAttr(def.name)}" title="${escapeAttr(title)}" aria-pressed="${on}">${escapeHtml(def.name)}</button>`;
    });
    const none = `<i class="hint">No classes yet — Diagram ▸ Styles and classes</i>`;
    return (
      `<span class="pf wide"><label for="p-style">Style</label>` +
      `<input id="p-style" class="mono" value="${escapeAttr(styleText ?? "")}" placeholder="fill:#f9f,stroke:#333,stroke-width:4px" spellcheck="false" /></span>` +
      `<span class="pf wide"><label>Classes</label><span class="cls-list">${toggles.join("")}${toggles.length === 0 ? none : ""}</span></span>`
    );
  }

  /** The diagram's class definitions, one editable row each. */
  private buildStyles(defs: StyleDef[], carriers: Array<{ classes: string[] }>): string {
    const rows = defs.map((def) => {
      const count = carriers.filter((c) => c.classes.includes(def.name)).length;
      // a swatch of the class's fill, when it names one
      const fill = /(?:^|,)\s*fill\s*:\s*(#[0-9a-fA-F]{3,8}|[A-Za-z]+)\b/.exec(def.styleText)?.[1] ?? null;
      const name = escapeAttr(def.name);
      return (
        `<span class="pf wide cd-row">` +
        `<b class="swatch"${fill ? ` style="background:${escapeAttr(fill)}"` : ""}></b>` +
        `<input class="cd-name mono" data-name="${name}" value="${name}" aria-label="Class name" spellcheck="false" />` +
        `<input class="cd-style mono" data-name="${name}" value="${escapeAttr(def.styleText)}" title="${escapeAttr(def.styleText)}" aria-label="Class styles" spellcheck="false" />` +
        `<span class="cd-count">${count} ${count === 1 ? "node" : "nodes"}</span>` +
        `<button class="cd-del danger" data-name="${name}">Delete</button>` +
        `</span>`
      );
    });
    const help =
      `<span class="pf wide hint">A class (<code>classDef</code>) styles every element that carries it. ` +
      `mermaid style properties: <code>fill</code>, <code>stroke</code>, <code>stroke-width</code>, ` +
      `<code>stroke-dasharray</code>, <code>color</code>, <code>opacity</code>, <code>font-size</code>, ` +
      `<code>font-weight</code>. Assign a class to an element in that element's properties.</span>`;
    const empty = `<span class="pf wide hint">No classes yet.</span>`;
    const actions = `<span class="pf wide cd-actions"><button id="cd-add">Add class</button><button id="cd-close">Close</button></span>`;
    return `<h3>Styles — classes</h3>${help}${rows.join("") || empty}${actions}`;
  }

  private wireStyles(m: FlowchartModel | ClassModel | StateModel): void {
    const op = this.handlers.onOp;
    // The engine is the judge of what a rename may be called: an unusable or
    // taken name keeps the current one. Decide here with the same rule, so
    // a refused edit restores the field instead of becoming a no-op step.
    this.el.querySelectorAll<HTMLInputElement>(".cd-name").forEach((input) => {
      input.addEventListener("change", () => {
        const from = input.dataset.name ?? "";
        const next = classDefNameForModel(m, input.value, from);
        if (next !== from) op({ op: "renameClassDef", name: from, next });
        else input.value = from;
      });
    });
    this.el.querySelectorAll<HTMLInputElement>(".cd-style").forEach((input) => {
      input.addEventListener("change", () => {
        const name = input.dataset.name ?? "";
        const styleText = input.value.trim();
        // an emptied style would be invalid mermaid: keep the last valid one
        if (styleText) op({ op: "setClassDef", name, styleText });
        else input.value = m.classDefs.find((d) => d.name === name)?.styleText ?? "";
      });
    });
    this.el.querySelectorAll<HTMLButtonElement>(".cd-del").forEach((btn) => {
      btn.addEventListener("click", () => op({ op: "removeClassDef", name: btn.dataset.name ?? "" }));
    });
    document.getElementById("cd-add")?.addEventListener("click", () => {
      op({ op: "addClassDef", name: classDefNameForModel(m, "") });
    });
    document.getElementById("cd-close")?.addEventListener("click", () => {
      this.stylesMode = false;
      this.el.hidden = true;
      this.el.innerHTML = "";
    });
  }

  private build(doc: MeDoc, sel: Selection): string | null {
    const m = doc.model;
    const head = `<h3>${escapeHtml(sel.kind)}: ${escapeHtml(sel.key)}</h3>`;
    const deleteBtn = `<button id="p-delete" class="danger">Delete</button>`;

    if (m.kind === "flowchart") {
      if (sel.kind === "node") {
        const node = m.nodes.find((n) => n.id === sel.key);
        if (!node) return null;
        return (
          head +
          this.field("p-label", "Label", node.label) +
          this.select("p-shape", "Shape", SHAPES, node.shape) +
          `<span class="pf"><label>Pin</label><span class="xy">
             <input id="p-x" type="number" step="1" value="${node.pin ? Math.round(node.pin.x) : ""}" placeholder="x (auto)" />
             <input id="p-y" type="number" step="1" value="${node.pin ? Math.round(node.pin.y) : ""}" placeholder="y (auto)" />
           </span></span>` +
          this.select("p-group", "Subgraph", [
            ["", "— none —"],
            ...m.groups.map(
              (g) => [g.id, g.label || g.id] as [string, string],
            ),
          ], node.group ?? "") +
          this.nodeStyleHtml(m.classDefs, node.styleText, node.classes) +
          `<button id="p-unpin"${node.pin ? "" : " hidden"}>Release pin (auto layout)</button>` +
          deleteBtn
        );
      }
      if (sel.kind === "edge") {
        const edge = m.edges.find((e) => e.id === sel.key);
        if (!edge) return null;
        const pinKey = portPinKeyOfEdge(m.edges, edge.id);
        const pin = (doc.portPins ?? []).find((p) => p.key === pinKey);
        const sideOpts: Array<[string, string]> = [
          ["auto", "Auto (mermaid)"],
          ["top", "Top"],
          ["right", "Right"],
          ["bottom", "Bottom"],
          ["left", "Left"],
        ];
        if (!edge) return null;
        return (
          head +
          `<span class="pf"><label>Connection</label><b>${escapeHtml(edge.from)} → ${escapeHtml(edge.to)}</b></span>` +
          this.field("p-label", "Label", edge.label ?? "") +
          this.select(
            "p-head",
            "Arrowhead",
            FC_HEADS.map(([v, l]) => [v, l, !headAllowedForLine(edge.line, v as FcHead), "mermaid has no dotted circle or cross end"] as const),
            edge.head,
          ) +
          this.select("p-line", "Line", FC_LINES, edge.line) +
          this.select("p-pside-src", "Source side", sideOpts, pin?.source?.side ?? "auto") +
          this.select("p-pside-tgt", "Target side", sideOpts, pin?.target?.side ?? "auto") +
          `<span class="pf wide"><label for="p-edgestyle">Style</label>` +
          `<input id="p-edgestyle" class="mono" value="${escapeAttr(edge.styleText ?? "")}" placeholder="stroke:#f66,stroke-width:2px" spellcheck="false" /></span>` +
          deleteBtn
        );
      }
      if (sel.kind === "group") {
        const group = m.groups.find((g) => g.id === sel.key);
        if (!group) return null;
        return head + this.field("p-label", "Title", group.label) + deleteBtn;
      }
      return null;
    }

    if (m.kind === "sequence") {
      const p = m.participants.find((x) => x.id === sel.key);
      if (p) {
        return head + this.field("p-label", "Display name", p.label) + deleteBtn;
      }
      // Frames are selectable by their label box: the condition is edited
      // through the first branch's text; Delete removes the whole frame.
      if (sel.kind === "group") {
        const frame = allItems(m.items).find((i) => i.key === sel.key);
        if (!frame || !("kind" in frame)) return null;
        const title = frame.kind === "rect" ? "Rect" : frame.kind.charAt(0).toUpperCase() + frame.kind.slice(1);
        return (
          `<h3>Frame: ${escapeHtml(title)}</h3>` +
          this.field("p-label", "Condition", frame.branches[0]?.label ?? "") +
          `<span class="pf"><label>Contains</label><b>${allItems(frame.branches.flatMap((b) => b.items)).length} elements</b></span>` +
          `<button id="p-addmsg">Add message</button>` +
          `<button id="p-addnote">Add note</button>` +
          deleteBtn
        );
      }
      const item = allItems(m.items).find((i) => i.key === sel.key);
      if (item && "arrow" in item) {
        const central =
          item.centralFrom && item.centralTo ? "both" : item.centralFrom ? "from" : item.centralTo ? "to" : "none";
        return (
          head +
          `<span class="pf"><label>Between</label><b>${escapeHtml(item.from)} → ${escapeHtml(item.to)}</b></span>` +
          this.field("p-label", "Message", item.label) +
          this.select("p-arrow", "Arrow", SEQ_ARROWS, item.arrow) +
          this.select("p-act", "Activation", SEQ_ACTIVATIONS, item.act ?? "") +
          this.select("p-central", "Central connection", SEQ_CENTRAL, central) +
          deleteBtn
        );
      }
      if (item && "of" in item) {
        return head + this.field("p-label", "Note text", item.text) + deleteBtn;
      }
      return null;
    }

    if (m.kind === "class") {
      const e = m.entities.find((x) => x.id === sel.key);
      if (e) {
        return (
          head +
          this.field("p-label", "Class name", e.id) +
          this.area("p-members", "Members (one per line)", e.members.join("\n")) +
          this.nodeStyleHtml(m.classDefs, e.styleText, e.classes) +
          deleteBtn
        );
      }
      const r = m.rels.find((x) => x.key === sel.key);
      if (r) {
        return (
          head +
          `<span class="pf"><label>Between</label><b>${escapeHtml(r.from)} → ${escapeHtml(r.to)}</b></span>` +
          this.select("p-kind", "Relation", CLS_KINDS, r.kind) +
          this.field("p-label", "Label", r.label ?? "") +
          deleteBtn
        );
      }
      return null;
    }

    if (m.kind === "state") {
      const e = m.entities.find((x) => x.id === sel.key);
      if (e) {
        return (
          head +
          this.field("p-label", "Display name", e.label ?? e.id) +
          this.nodeStyleHtml(m.classDefs, e.styleText, e.classes) +
          deleteBtn
        );
      }
      const r = m.rels.find((x) => x.key === sel.key);
      if (r) {
        return (
          head +
          `<span class="pf"><label>Transition</label><b>${escapeHtml(r.from)} → ${escapeHtml(r.to)}</b></span>` +
          this.field("p-label", "Label", r.label ?? "") +
          deleteBtn
        );
      }
      return null;
    }

    if (m.kind === "er") {
      const e = m.entities.find((x) => x.id === sel.key);
      if (e) {
        const attrText = e.attrs
          .map((a: ErAttr) =>
            [
              a.type,
              a.name,
              a.keys.join(","),
              a.comment ? `"${a.comment}"` : "",
            ]
              .filter(Boolean)
              .join(" "),
          )
          .join("\n");
        return (
          head +
          this.field("p-label", "Entity name", e.id) +
          this.area("p-attrs", 'Attributes (type name KEYS "comment")', attrText, 8) +
          deleteBtn
        );
      }
      const r = m.rels.find((x) => x.key === sel.key);
      if (r) {
        return (
          head +
          `<span class="pf"><label>Between</label><b>${escapeHtml(r.from)} → ${escapeHtml(r.to)}</b></span>` +
          this.select("p-left", "Left cardinality", ER_CARDS, r.left) +
          this.select("p-right", "Right cardinality", ER_CARDS, r.right) +
          this.select(
            "p-ident",
            "Identifying",
            [
              ["yes", "Identifying (--)"],
              ["no", "Non-identifying (..)"],
            ],
            r.identifying ? "yes" : "no",
          ) +
          this.field("p-label", "Label", r.label ?? "") +
          deleteBtn
        );
      }
      return null;
    }

    if (m.kind === "mindmap") {
      const node = findMmNode(m.root, sel.key);
      if (node) {
        return (
          head +
          this.field("p-label", "Text", node.text) +
          `<button id="p-addchild">Add child</button>` +
          deleteBtn
        );
      }
      return null;
    }

    if (m.kind === "pie") {
      const s = m.slices.find((x) => x.key === sel.key);
      if (s) {
        return (
          head +
          this.field("p-label", "Label", s.label) +
          this.field("p-value", "Value", String(s.value)) +
          deleteBtn
        );
      }
      return null;
    }

    if (m.kind === "quadrant") return this.buildQuadrant(m, sel, deleteBtn);

    if (m.kind === "timeline") {
      const heading = (title: string): string => `<h3>${escapeHtml(title)}</h3>`;
      if (sel.key === "title") {
        return heading("Title") + this.field("p-label", "Title", m.title ?? "") + deleteBtn;
      }
      const section = m.items.find((i) => i.kind === "section" && i.key === sel.key);
      if (section && section.kind === "section") {
        return (
          heading("Section") +
          this.field("p-label", "Name", section.name) +
          `<button id="p-addperiod">Add period</button>` +
          deleteBtn
        );
      }
      for (const item of m.items) {
        const periods = item.kind === "section" ? item.periods : item.kind === "period" ? [item] : [];
        const period = periods.find((p) => p.key === sel.key);
        if (period) {
          return (
            heading("Time period") +
            this.field("p-label", "Period", period.period) +
            `<button id="p-addevent">Add event</button>` +
            deleteBtn
          );
        }
        for (const p of periods) {
          const event = p.events.find((e) => e.key === sel.key);
          if (event) {
            return heading("Event") + this.field("p-label", "Event", event.text) + deleteBtn;
          }
        }
      }
      return null;
    }

    if (m.kind === "gantt") {
      const heading = (title: string): string => `<h3>${escapeHtml(title)}</h3>`;
      if (sel.key === "title") {
        return heading("Title") + this.field("p-label", "Title", gTitle(m)?.text ?? "") + deleteBtn;
      }
      const task = gTaskByKey(m, sel.key);
      if (task) {
        return (
          heading("Task") +
          this.field("p-label", "Label", task.label) +
          this.field("p-tags", "Task data", task.tags, "a1, 2026-01-01, 10d") +
          `<i class="hint">mermaid's own task data: an id, a start (<code>2026-01-01</code>, <code>after a1</code>) and a length (<code>10d</code>, <code>until 2026-02-01</code>); <code>milestone</code>, <code>done</code>, <code>crit</code> and <code>active</code> go among them</i>` +
          deleteBtn
        );
      }
      const section = m.statements.find((s) => s.kind === "section" && s.key === sel.key);
      if (section && section.kind === "section") {
        return (
          heading("Section") +
          this.field("p-label", "Name", section.name) +
          `<button id="p-addtask">Add task</button>` +
          deleteBtn
        );
      }
      return null;
    }

    if (m.kind === "block") {
      const heading = (title: string): string => `<h3>${escapeHtml(title)}</h3>`;
      const spanField = (span: number | null): string =>
        this.field("p-span", "Columns", span !== null ? String(span) : "", "1");
      // a block: the label it draws, mermaid's shape wrapper and the
      // columns it takes on the grid
      const mention = blockMentionOf(m, sel.key);
      if (mention) {
        const shape = BLOCK_SHAPES.find(
          (s) => s.open === mention.wrapOpen && s.close === mention.wrapClose,
        );
        return (
          heading("Block") +
          this.field("p-label", "Label", mention.label?.text ?? "") +
          this.select(
            "p-bshape",
            "Shape",
            [["", "(the id as text)"], ...BLOCK_SHAPES.map((s) => [s.name, s.name] as const)],
            shape?.name ?? "",
          ) +
          spanField(mention.span) +
          deleteBtn
        );
      }
      // an edge: its quoted label and the link token as written
      const link = blockLinkOf(m, sel.key);
      if (link) {
        return (
          heading("Link") +
          this.field("p-label", "Label", link.link.label?.text ?? "") +
          this.select("p-blink", "Link", BLOCK_LINKS, link.link.link) +
          deleteBtn
        );
      }
      const loc = blockStatementOf(m, sel.key);
      if (loc && loc.stmt.kind === "composite") {
        return (
          heading("Composite") +
          this.field("p-label", "Label", loc.stmt.label?.text ?? "") +
          spanField(loc.stmt.span) +
          `<button id="p-addblock">Add block</button>` +
          deleteBtn
        );
      }
      if (loc && loc.stmt.kind === "space") {
        return heading("Space") + spanField(loc.stmt.span) + deleteBtn;
      }
      return null;
    }
    return null;
  }

  /**
   * A quadrant chart selection: a point (its label, its chart coordinates
   * and its styles), or one of the chart's labels - the title, a quadrant
   * label, an axis (both of its labels; Delete removes the axis).
   */
  private buildQuadrant(m: QuadrantModel, sel: Selection, deleteBtn: string): string | null {
    const heading = (title: string): string => `<h3>${escapeHtml(title)}</h3>`;
    const point = quadPointByKey(m, sel.key);
    if (point) {
      const num = (v: number | null): string => (v === null ? "" : String(v));
      return (
        heading("Point") +
        this.field("p-label", "Label", point.label.text) +
        `<span class="pf"><label>Position</label><span class="xy">` +
          `<input id="p-px" type="number" step="0.01" min="0" max="1" value="${point.x}" aria-label="x (0 to 1, rightwards)" />` +
          `<input id="p-py" type="number" step="0.01" min="0" max="1" value="${point.y}" aria-label="y (0 to 1, upwards)" />` +
          `</span></span>` +
        this.field("p-pcolor", "Color", point.styles.color ?? "", "#ff0000") +
        this.field("p-pradius", "Radius", num(point.styles.radius), "5") +
        this.field("p-pstroke", "Stroke color", point.styles.strokeColor ?? "", "#000000") +
        this.field("p-pwidth", "Stroke width (px)", num(point.styles.strokeWidth), "2") +
        deleteBtn
      );
    }
    if (sel.key === "title") {
      return heading("Title") + this.field("p-label", "Title", quadTitle(m)?.text ?? "") + deleteBtn;
    }
    const quadrant = /^q([1-4])$/.exec(sel.key);
    if (quadrant) {
      const label = quadQuadrant(m, Number(quadrant[1]) as 1 | 2 | 3 | 4)?.label.text ?? "";
      return heading(`Quadrant ${quadrant[1]}`) + this.field("p-label", "Label", label) + deleteBtn;
    }
    const axisKey = /^(x|y)(\/end)?$/.exec(sel.key);
    if (!axisKey) return null;
    const axis = axisKey[1] === "x" ? "x" : "y";
    return (
      heading(axis === "x" ? "X axis" : "Y axis") +
      this.field("p-axis-start", "Start label", quadAxisStart(m, axis)?.start.text ?? "") +
      this.field("p-axis-end", "End label", quadAxisEnd(m, axis)?.end?.text ?? "") +
      `<button id="p-delete-axis" class="danger">Delete axis</button>`
    );
  }

  /**
   * A quadrant chart's own text: its title, both axes and the four quadrant
   * labels (mermaid places quadrant 1 top right, 2 top left, 3 bottom
   * left, 4 bottom right). An empty field adds what is missing.
   */
  private buildChart(m: QuadrantModel): string {
    const axisStart = (axis: "x" | "y"): string => quadAxisStart(m, axis)?.start.text ?? "";
    const axisEnd = (axis: "x" | "y"): string => quadAxisEnd(m, axis)?.end?.text ?? "";
    // `x-axis --> High` is not mermaid: an end label needs its start first
    const endField = (axis: "x" | "y", label: string): string => {
      const hasStart = quadAxisStart(m, axis) !== null;
      return `<span class="pf"><label for="qc-${axis}-end">${label}</label>` +
        `<input id="qc-${axis}-end" value="${escapeAttr(axisEnd(axis))}"${hasStart ? "" : ' disabled title="Needs a start label first"'} /></span>`;
    };
    const quadrant = (n: 1 | 2 | 3 | 4): string => quadQuadrant(m, n)?.label.text ?? "";
    return (
      `<h3>Chart</h3>` +
      `<span class="pf wide"><label for="qc-title">Title</label><input id="qc-title" value="${escapeAttr(quadTitle(m)?.text ?? "")}" /></span>` +
      this.field("qc-x", "X axis: start", axisStart("x")) +
      endField("x", "X axis: end") +
      this.field("qc-y", "Y axis: start", axisStart("y")) +
      endField("y", "Y axis: end") +
      this.field("qc-q1", "Quadrant 1 (top right)", quadrant(1)) +
      this.field("qc-q2", "Quadrant 2 (top left)", quadrant(2)) +
      this.field("qc-q3", "Quadrant 3 (bottom left)", quadrant(3)) +
      this.field("qc-q4", "Quadrant 4 (bottom right)", quadrant(4)) +
      `<span class="pf wide cd-actions"><button id="qc-close">Close</button></span>`
    );
  }

  private wireChart(m: QuadrantModel): void {
    const op = this.handlers.onOp;
    // A typed text renames (or adds) the statement; an emptied field removes
    // the one that is there - as Delete does for the same label on the canvas.
    const edit = (id: string, key: string, exists: () => boolean): void => {
      const input = document.getElementById(id) as HTMLInputElement | null;
      input?.addEventListener("change", () => {
        const text = (input.value ?? "").trim();
        if (text.length > 0) op({ op: "rename", key, label: text });
        else if (exists()) op({ op: "delete", key });
      });
    };
    edit("qc-title", "title", () => quadTitle(m) !== null);
    edit("qc-x", "x", () => quadAxisStart(m, "x") !== null);
    edit("qc-x-end", "x/end", () => quadAxisEnd(m, "x") !== null);
    edit("qc-y", "y", () => quadAxisStart(m, "y") !== null);
    edit("qc-y-end", "y/end", () => quadAxisEnd(m, "y") !== null);
    for (const n of [1, 2, 3, 4] as const) {
      edit(`qc-q${n}`, `q${n}`, () => quadQuadrant(m, n) !== null);
    }
    document.getElementById("qc-close")?.addEventListener("click", () => {
      this.stylesMode = false;
      this.el.hidden = true;
      this.el.innerHTML = "";
    });
  }

  private wire(doc: MeDoc, sel: Selection): void {
    const m = doc.model;
    const labelEl = document.getElementById("p-label") as HTMLInputElement | null;
    const deleteBtn = document.getElementById("p-delete");
    labelEl?.addEventListener("change", () => {
      this.handlers.onOp({ op: "rename", key: sel.key, label: labelEl.value });
    });

    const shapeEl = document.getElementById("p-shape") as HTMLSelectElement | null;
    shapeEl?.addEventListener("change", () => {
      this.handlers.onOp({ op: "setShape", key: sel.key, shape: shapeEl.value as FcShape });
    });

    const xEl = document.getElementById("p-x") as HTMLInputElement | null;
    const yEl = document.getElementById("p-y") as HTMLInputElement | null;
    const applyPin = (): void => {
      if (!xEl || !yEl) return;
      const x = parseInt(xEl.value, 10);
      const y = parseInt(yEl.value, 10);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        this.handlers.onOp({ op: "movePin", key: sel.key, pt: { x, y } });
      }
    };
    xEl?.addEventListener("change", applyPin);
    yEl?.addEventListener("change", applyPin);

    document.getElementById("p-unpin")?.addEventListener("click", () => {
      this.handlers.onOp({ op: "unpin", key: sel.key });
    });

    const groupEl = document.getElementById("p-group") as HTMLSelectElement | null;
    groupEl?.addEventListener("change", () => {
      const v = groupEl.value;
      this.handlers.onOp({ op: "setGroup", key: sel.key, group: v.length > 0 ? v : null });
    });

    // Styling: the entity's own `style` statement and the classes it
    // carries (one toggle per class definition of the diagram) - the same
    // for flowchart nodes, class and state entities.
    const carrier =
      m.kind === "flowchart"
        ? m.nodes.find((n) => n.id === sel.key)
        : m.kind === "class" || m.kind === "state"
          ? m.entities.find((e) => e.id === sel.key)
          : undefined;
    const styleEl = document.getElementById("p-style") as HTMLInputElement | null;
    styleEl?.addEventListener("change", () => {
      this.handlers.onOp({ op: "setNodeStyle", id: sel.key, styleText: styleEl.value });
    });
    // A link's own `linkStyle` statement, written with the link's number.
    const linkStyleEl = document.getElementById("p-edgestyle") as HTMLInputElement | null;
    linkStyleEl?.addEventListener("change", () => {
      this.handlers.onOp({ op: "setLinkStyle", key: sel.key, styleText: linkStyleEl.value });
    });
    if (carrier) {
      this.el.querySelectorAll<HTMLButtonElement>(".cls-toggle").forEach((btn) => {
        btn.addEventListener("click", () => {
          const cls = btn.dataset.cls ?? "";
          if (cls.length === 0) return;
          const classes = carrier.classes.includes(cls)
            ? carrier.classes.filter((c) => c !== cls)
            : [...carrier.classes, cls];
          this.handlers.onOp({ op: "setNodeClasses", id: sel.key, classes });
        });
      });
    }

    const headEl = document.getElementById("p-head") as HTMLSelectElement | null;
    headEl?.addEventListener("change", () => {
      this.handlers.onOp({
        op: "setEdgeStyle",
        key: sel.key,
        head: headEl.value as "arrow" | "open" | "circle" | "cross",
      });
    });
    const lineEl = document.getElementById("p-line") as HTMLSelectElement | null;
    lineEl?.addEventListener("change", () => {
      this.handlers.onOp({
        op: "setEdgeStyle",
        key: sel.key,
        line: lineEl.value as "solid" | "dotted" | "thick",
      });
    });

    // Where each end meets its shape (flowchart): "auto" is mermaid's own
    // side choice; a side keeps its offset when the side did not change.
    if (m.kind === "flowchart") {
      const pinKey = portPinKeyOfEdge(m.edges, sel.key);
      const current = () => (doc.portPins ?? []).find((p) => p.key === pinKey);
      const pick = (value: string, prev: PortSpec | undefined): PortSpec | undefined => {
        if (value === "auto") return undefined;
        const side = value as PortSpec["side"];
        return prev && prev.side === side && prev.offset !== undefined ? { side, offset: prev.offset } : { side };
      };
      const applySides = (): void => {
        const srcVal = (document.getElementById("p-pside-src") as HTMLSelectElement | null)?.value ?? "auto";
        const tgtVal = (document.getElementById("p-pside-tgt") as HTMLSelectElement | null)?.value ?? "auto";
        const pin = current();
        this.handlers.onOp({
          op: "setPortPin",
          key: pinKey,
          source: pick(srcVal, pin?.source) ?? null,
          target: pick(tgtVal, pin?.target) ?? null,
        });
      };
      document.getElementById("p-pside-src")?.addEventListener("change", applySides);
      document.getElementById("p-pside-tgt")?.addEventListener("change", applySides);
    }

    const arrowEl = document.getElementById("p-arrow") as HTMLSelectElement | null;
    arrowEl?.addEventListener("change", () => {
      this.handlers.onOp({ op: "setArrow", key: sel.key, arrow: arrowEl.value as SeqArrow });
    });
    // mermaid 13 accepts an activation shortcut or central markers, never
    // both: each op clears the other (engine side), the panel re-renders.
    const actEl = document.getElementById("p-act") as HTMLSelectElement | null;
    actEl?.addEventListener("change", () => {
      const act = actEl.value === "+" || actEl.value === "-" ? actEl.value : null;
      this.handlers.onOp({ op: "setActivation", key: sel.key, act });
    });
    const centralEl = document.getElementById("p-central") as HTMLSelectElement | null;
    centralEl?.addEventListener("change", () => {
      const v = centralEl.value;
      this.handlers.onOp({
        op: "setCentral",
        key: sel.key,
        from: v === "from" || v === "both",
        to: v === "to" || v === "both",
      });
    });

    const kindEl = document.getElementById("p-kind") as HTMLSelectElement | null;
    kindEl?.addEventListener("change", () => {
      this.handlers.onOp({ op: "setRelKind", key: sel.key, kind: kindEl.value });
    });

    const leftEl = document.getElementById("p-left") as HTMLSelectElement | null;
    const rightEl = document.getElementById("p-right") as HTMLSelectElement | null;
    const identEl = document.getElementById("p-ident") as HTMLSelectElement | null;
    const applyCards = (): void => {
      if (!leftEl || !rightEl || !identEl) return;
      this.handlers.onOp({
        op: "setCards",
        key: sel.key,
        left: leftEl.value as ErCard,
        right: rightEl.value as ErCard,
        identifying: identEl.value === "yes",
      });
    };
    leftEl?.addEventListener("change", applyCards);
    rightEl?.addEventListener("change", applyCards);
    identEl?.addEventListener("change", applyCards);

    const membersEl = document.getElementById("p-members") as HTMLTextAreaElement | null;
    membersEl?.addEventListener("change", () => {
      this.handlers.onOp({
        op: "setMembers",
        key: sel.key,
        members: membersEl.value.split("\n"),
      });
    });

    const attrsEl = document.getElementById("p-attrs") as HTMLTextAreaElement | null;
    attrsEl?.addEventListener("change", () => {
      this.handlers.onOp({
        op: "setAttrs",
        key: sel.key,
        attrs: attrsEl.value
          .split("\n")
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
          .map(parseAttrLine),
      });
    });

    document.getElementById("p-addchild")?.addEventListener("click", () => {
      this.handlers.onOp({ op: "addChild", parent: sel.key, text: "New idea" });
    });

    // A sequence frame grows through its panel: a message (between the
    // first two participants, declared if needed) or a note lands in the
    // frame's last branch.
    if (sel.kind === "group" && m.kind === "sequence") {
      const first = m.participants[0]?.id ?? "A";
      const second = m.participants[1]?.id ?? (m.participants[0] ? first : "B");
      document.getElementById("p-addmsg")?.addEventListener("click", () => {
        this.handlers.onOp({ op: "addMessage", from: first, to: second, label: "New message", into: sel.key });
      });
      document.getElementById("p-addnote")?.addEventListener("click", () => {
        this.handlers.onOp({ op: "addNote", anchor: "over", of: [first], text: "Note", into: sel.key });
      });
    }

    const valueEl = document.getElementById("p-value") as HTMLInputElement | null;
    valueEl?.addEventListener("change", () => {
      const v = Number(valueEl.value);
      if (Number.isFinite(v)) {
        this.handlers.onOp({ op: "setSliceValue", key: sel.key, value: v });
      }
    });

    // A quadrant chart point: its position (chart coordinates, 0…1) and
    // its styles. The engine drops a value mermaid would reject, and the
    // panel - rebuilt from the model - then shows the field empty.
    if (m.kind === "quadrant") {
      const pxEl = document.getElementById("p-px") as HTMLInputElement | null;
      const pyEl = document.getElementById("p-py") as HTMLInputElement | null;
      const applyPoint = (): void => {
        if (!pxEl || !pyEl) return;
        const x = Number(pxEl.value);
        const y = Number(pyEl.value);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          this.handlers.onOp({ op: "movePoint", key: sel.key, x, y });
        }
      };
      pxEl?.addEventListener("change", applyPoint);
      pyEl?.addEventListener("change", applyPoint);

      const inputOf = (id: string): HTMLInputElement | null =>
        document.getElementById(id) as HTMLInputElement | null;
      const [color, radius, strokeColor, strokeWidth] = [
        inputOf("p-pcolor"),
        inputOf("p-pradius"),
        inputOf("p-pstroke"),
        inputOf("p-pwidth"),
      ];
      const applyPointStyle = (): void => {
        if (!color || !radius || !strokeColor || !strokeWidth) return;
        const styles: QuadStyles = {
          radius: radius.value.trim().length > 0 ? Number(radius.value) : null,
          color: color.value.trim() || null,
          strokeColor: strokeColor.value.trim() || null,
          strokeWidth: strokeWidth.value.trim().length > 0 ? Number(strokeWidth.value) : null,
        };
        this.handlers.onOp({ op: "setPointStyle", key: sel.key, styles });
      };
      for (const input of [color, radius, strokeColor, strokeWidth]) {
        input?.addEventListener("change", applyPointStyle);
      }

      // an axis: its start and end labels, and the axis as a whole
      const axis = /^(x|y)/.exec(sel.key)?.[1] === "y" ? "y" : "x";
      const axisStartEl = inputOf("p-axis-start");
      axisStartEl?.addEventListener("change", () => {
        const text = (axisStartEl.value ?? "").trim();
        if (text.length > 0) this.handlers.onOp({ op: "rename", key: axis, label: text });
      });
      const axisEndEl = inputOf("p-axis-end");
      axisEndEl?.addEventListener("change", () => {
        const text = (axisEndEl.value ?? "").trim();
        if (text.length > 0) this.handlers.onOp({ op: "rename", key: `${axis}/end`, label: text });
      });
      document.getElementById("p-delete-axis")?.addEventListener("click", () => {
        this.handlers.onOp({ op: "delete", key: axis });
      });
    }

    // A timeline grows through its panel: an event into the selected
    // period, a period into the selected section.
    document.getElementById("p-addevent")?.addEventListener("click", () => {
      this.handlers.onOp({ op: "addEvent", period: sel.key, text: "Event" });
    });
    document.getElementById("p-addperiod")?.addEventListener("click", () => {
      this.handlers.onOp({ op: "addPeriod", label: "Period", event: "Event", into: sel.key });
    });
    // A gantt chart grows through its panel too: a task into the section.
    document.getElementById("p-addtask")?.addEventListener("click", () => {
      this.handlers.onOp({ op: "addTask", label: "Task", tags: "1d", into: sel.key });
    });
    // A gantt task's data is mermaid's own: kept as written; an emptied
    // one is refused (a task is its `label : tags`).
    const tagsEl = document.getElementById("p-tags") as HTMLInputElement | null;
    tagsEl?.addEventListener("change", () => {
      const tags = (tagsEl.value ?? "").trim();
      if (tags.length > 0) this.handlers.onOp({ op: "setTaskTags", key: sel.key, tags });
    });

    // A block diagram: the shape wrapper (mermaid's own grammar), the
    // columns the cell takes and the link token as written.
    const bshapeEl = document.getElementById("p-bshape") as HTMLSelectElement | null;
    bshapeEl?.addEventListener("change", () => {
      this.handlers.onOp({ op: "setBlockWrap", key: sel.key, wrap: bshapeEl.value });
    });
    const spanEl = document.getElementById("p-span") as HTMLInputElement | null;
    spanEl?.addEventListener("change", () => {
      const n = parseInt(spanEl.value, 10);
      this.handlers.onOp({ op: "setBlockSpan", key: sel.key, span: Number.isFinite(n) ? n : null });
    });
    const blinkEl = document.getElementById("p-blink") as HTMLSelectElement | null;
    blinkEl?.addEventListener("change", () => {
      this.handlers.onOp({ op: "setBlockLink", key: sel.key, link: blinkEl.value });
    });
    // a composite grows through its panel too: a block into it
    document.getElementById("p-addblock")?.addEventListener("click", () => {
      this.handlers.onOp({ op: "addBlock", label: "Block", into: sel.key });
    });

    deleteBtn?.addEventListener("click", () => {
      this.handlers.onOp({ op: "delete", key: sel.key });
    });

    void m;
  }
}

function parseAttrLine(s: string): ErAttr {
  let rest = s;
  let comment: string | null = null;
  const cm = /\s*"([^"]*)"\s*$/.exec(rest);
  if (cm) {
    comment = cm[1] ?? null;
    rest = rest.slice(0, cm.index);
  }
  const tokens = rest.trim().split(/\s+/).filter(Boolean);
  const keys: string[] = [];
  while (
    tokens.length > 0 &&
    /^(PK|FK|UK)(,(PK|FK|UK))*$/.test(tokens[tokens.length - 1] ?? "")
  ) {
    const top = tokens.pop();
    if (top) keys.unshift(...top.split(","));
  }
  if (tokens.length === 0) return { name: "attr", type: null, keys, comment };
  if (tokens.length === 1) {
    return { name: tokens[0] ?? "attr", type: null, keys, comment };
  }
  return {
    name: tokens[tokens.length - 1] ?? "attr",
    type: tokens.slice(0, -1).join(" ") || null,
    keys,
    comment,
  };
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
