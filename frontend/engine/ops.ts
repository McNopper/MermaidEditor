// Visual edit operations: every canvas gesture is one op applied to the
// model, and the serializer turns the result into Mermaid text. Pure and
// immutable-in / copy-out - headlessly testable.

import { isPlainId, nextId } from "./text";
import { headAllowedForLine, portPinKeyOfEdge } from "./flowchart";
import {
  blockLinkOf,
  blockMentionOf,
  blockStatementOf,
  blockStatements,
  BLOCK_SHAPES,
} from "./block";
import {
  gTasks,
  gTaskByKey,
  gTitle,
} from "./gantt";
import {
  clampCoord,
  quadAxisEnd,
  quadAxisStart,
  quadPointByKey,
  quadPoints,
  quadQuadrant,
  quadTitle,
  validQuadStyles,
} from "./quadrant";
import type {
  BlockMention,
  BlockModel,
  BlockStmt,
  ClassModel,
  ClsRelKind,
  DocStats,
  ErModel,
  FlowchartModel,
  GanttModel,
  GanttStatement,
  GanttTask,
  MeDoc,
  MeOp,
  PortPin,
  MindmapModel,
  PieModel,
  QuadLabel,
  QuadStatement,
  QuadrantModel,
  SeqFrame,
  SeqFrameKind,
  SeqItem,
  SequenceModel,
  StateModel,
  StyleDef,
  TlEvent,
  TlPeriod,
  TlSection,
  TimelineModel,
} from "./types";

export const STATE_PSEUDO = "[*]";

const CLS_KINDS: ClsRelKind[] = [
  "extends",
  "composition",
  "aggregation",
  "association",
  "dependency",
  "realizes",
  "link",
];

function asClsKind(kind: string | undefined): ClsRelKind {
  return CLS_KINDS.includes(kind as ClsRelKind) ? (kind as ClsRelKind) : "association";
}

/** The first style of a new class: the `classDef` example from mermaid's
 *  flowchart docs (a style-less `classDef` is invalid mermaid). */
export const CLASS_DEF_STARTER = "fill:#f9f,stroke:#333,stroke-width:4px";

/** Statement keywords a class name must not start with. mermaid's lexer
 *  matches longest, so `classy` is an id - but `class-2` reads as the
 *  keyword `class` followed by junk, which is a parse error. */
const LEADING_KEYWORDS_FLOWCHART =
  /^(class|classDef|style|linkStyle|subgraph|direction|flowchart|graph|click|end)(?![A-Za-z0-9])/i;
/** The class- and state-diagram grammars have their own keywords (and no
 *  `subgraph`/`linkStyle`; `note`, `namespace` and `state` start
 *  statements there). */
const LEADING_KEYWORDS_CLASS_STATE =
  /^(class|classDef|style|note|namespace|state|direction|accTitle|accDescr|title)(?![A-Za-z0-9])/i;

/**
 * A usable class name for `wanted` in any family with `classDef`: only
 * characters mermaid accepts, never a leading keyword, and not taken by a
 * definition or carried by an entity. Empty or unusable input becomes `c1`,
 * `c2`, ...; a taken name gets a numeric suffix. For a rename (`keep` = the
 * current name) an unusable or taken name keeps the current one instead -
 * a rename never invents a name.
 */
export function styleDefNameFor(
  defs: StyleDef[],
  carried: Iterable<string>,
  wanted: string,
  keep?: string,
  keywords: RegExp = LEADING_KEYWORDS_FLOWCHART,
): string {
  const base = (wanted ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const taken = new Set<string>([...defs.map((d) => d.name), ...carried]);
  if (keep) taken.delete(keep);
  const usable = /^[A-Za-z0-9]/.test(base) && !keywords.test(base);
  if (!usable) return keep ?? firstFree(taken, "c");
  if (!taken.has(base)) return base;
  return keep ?? firstFree(taken, `${base}-`);
}

/** Flowchart form of the shared rule (its own keyword set). */
export function classDefNameFor(model: FlowchartModel, wanted: string, keep?: string): string {
  return styleDefNameFor(
    model.classDefs,
    model.nodes.flatMap((n) => n.classes),
    wanted,
    keep,
    LEADING_KEYWORDS_FLOWCHART,
  );
}

/** The name rule for the model's own family (flowchart and class/state
 *  diagrams have different keyword sets). */
export function classDefNameForModel(
  m: FlowchartModel | ClassModel | StateModel,
  wanted: string,
  keep?: string,
): string {
  if (m.kind === "flowchart") return classDefNameFor(m, wanted, keep);
  return styleDefNameFor(
    m.classDefs,
    m.entities.flatMap((x) => x.classes),
    wanted,
    keep,
    LEADING_KEYWORDS_CLASS_STATE,
  );
}

/** `<prefix><n>` (n = 1, 2, ...) that is not taken. */
function firstFree(taken: Set<string>, prefix: string): string {
  for (let i = 1; ; i += 1) {
    const candidate = `${prefix}${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function applyOp(doc: MeDoc, op: MeOp): MeDoc {
  const d: MeDoc = structuredClone(doc);
  switch (op.op) {
    case "setPinComment": {
      const next = d.pins.filter((p) => p.key !== op.key);
      next.push({ key: op.key, x: op.pt.x, y: op.pt.y });
      d.pins = next.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      return d;
    }
    case "removePinComment":
      d.pins = d.pins.filter((p) => p.key !== op.key);
      return d;
    case "clearPins": {
      d.pins = [];
      if (d.model.kind === "flowchart") {
        for (const n of d.model.nodes) n.pin = null;
      }
      return d;
    }
    case "setPortPin": {
      const next = (d.portPins ?? []).filter((p) => p.key !== op.key);
      const entry: PortPin = { key: op.key };
      if (op.source) entry.source = op.source;
      if (op.target) entry.target = op.target;
      if (entry.source || entry.target) next.push(entry);
      d.portPins = next.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      return d;
    }
    default:
      break;
  }
  switch (d.model.kind) {
    case "flowchart":
      applyFlowchart(d, d.model, op);
      break;
    case "sequence":
      applySequence(d, d.model, op);
      break;
    case "class":
      applyClass(d.model, op);
      break;
    case "state":
      applyState(d.model, op);
      break;
    case "er":
      applyEr(d.model, op);
      break;
    case "mindmap":
      applyMindmap(d.model, op);
      break;
    case "pie":
      applyPie(d.model, op);
      break;
    case "quadrant":
      applyQuadrant(d.model, op);
      break;
    case "timeline":
      applyTimeline(d.model, op);
      break;
    case "gantt":
      applyGantt(d.model, op);
      break;
    case "block":
      applyBlock(d.model, op);
      break;
    case "text":
      break;
  }
  prunePins(d);
  return d;
}

/** Drop comment pins whose element no longer exists (deletes cascade their
 *  positions); keeps the list sorted by key for deterministic output. */
function prunePins(d: MeDoc): void {
  if (d.pins.length === 0) return;
  const live = new Set<string>();
  const m = d.model;
  if (m.kind === "sequence") {
    for (const p of m.participants) live.add(p.id);
  } else if (m.kind === "class" || m.kind === "er") {
    for (const e of m.entities) live.add(e.id);
  } else if (m.kind === "state") {
    for (const e of m.entities) live.add(e.id);
  } else if (m.kind === "mindmap") {
    const walk = (n: MindmapModel["root"]): void => {
      live.add(n.key);
      for (const c of n.children) walk(c);
    };
    walk(m.root);
  } else {
    return; // flowchart carries its own pins; text/pie have nothing to pin
  }
  d.pins = d.pins.filter((p) => live.has(p.key));
}

// ------------------------------------------------------- styles (3 families)

/** The entity shape the styling ops work on (flowchart nodes, class and
 *  state entities). */
interface StyledEntity {
  id: string;
  classes: string[];
  styleText: string | null;
}

/**
 * The styling ops shared by the three families with `classDef`: an
 * entity's own `style` statement, the classes it carries, and the class
 * definitions (add, restyle, rename with the carriers following, delete).
 * Returns false when the op is not one of them.
 */
function applyStyles(
  classDefs: StyleDef[],
  entities: StyledEntity[],
  op: MeOp,
  keywords: RegExp,
): boolean {
  switch (op.op) {
    case "setNodeStyle": {
      const e = entities.find((x) => x.id === op.id);
      if (e) {
        const text = op.styleText?.trim() ?? "";
        e.styleText = text.length > 0 ? text : null;
      }
      return true;
    }
    case "setNodeClasses": {
      const e = entities.find((x) => x.id === op.id);
      if (e) e.classes = [...new Set(op.classes.map((c) => c.trim()).filter((c) => c.length > 0))];
      return true;
    }
    case "addClassDef": {
      const styleText = op.styleText?.trim() ?? "";
      classDefs.push({
        name: styleDefNameFor(
          classDefs,
          entities.flatMap((x) => x.classes),
          op.name ?? "",
          undefined,
          keywords,
        ),
        // a style-less `classDef` is invalid mermaid: start from the docs'
        // own example
        styleText: styleText.length > 0 ? styleText : CLASS_DEF_STARTER,
        srcLine: 0,
      });
      return true;
    }
    case "setClassDef": {
      const def = classDefs.find((x) => x.name === op.name);
      const text = op.styleText.trim();
      // emptied styles would write an invalid `classDef name`: keep them
      if (def && text.length > 0) def.styleText = text;
      return true;
    }
    case "renameClassDef": {
      const def = classDefs.find((x) => x.name === op.name);
      if (!def || op.next.trim().length === 0) return true;
      const next = styleDefNameFor(
        classDefs,
        entities.flatMap((x) => x.classes),
        op.next,
        def.name,
        keywords,
      );
      if (next === def.name) return true;
      for (const e of entities) e.classes = e.classes.map((c) => (c === def.name ? next : c));
      def.name = next;
      return true;
    }
    case "removeClassDef": {
      const keep = classDefs.filter((x) => x.name !== op.name);
      classDefs.length = 0;
      classDefs.push(...keep);
      for (const e of entities) e.classes = e.classes.filter((c) => c !== op.name);
      return true;
    }
    default:
      return false;
  }
}

// ---------------------------------------------------------------- flowchart

function applyFlowchart(
  d: MeDoc,
  m: FlowchartModel,
  op: MeOp,
): void {
  if (applyStyles(m.classDefs, m.nodes, op, LEADING_KEYWORDS_FLOWCHART)) return;
  switch (op.op) {
    case "rename": {
      const node = m.nodes.find((x) => x.id === op.key);
      if (node) {
        node.label = op.label;
        return;
      }
      const group = m.groups.find((x) => x.id === op.key);
      if (group) {
        group.label = op.label;
        return;
      }
      const edge = m.edges.find((x) => x.id === op.key);
      if (edge) edge.label = op.label.length > 0 ? op.label : null;
      return;
    }
    case "movePin": {
      const node = m.nodes.find((x) => x.id === op.key);
      if (node) node.pin = { x: op.pt.x, y: op.pt.y };
      return;
    }
    case "rewireEdge": {
      const edge = m.edges.find((x) => x.id === op.key);
      if (!edge) return;
      const from = op.from ?? edge.from;
      const to = op.to ?? edge.to;
      // a connection is always to a shape: both endpoints must be nodes
      if (!m.nodes.some((x) => x.id === from) || !m.nodes.some((x) => x.id === to)) return;
      const oldPinKey = portPinKeyOfEdge(m.edges, edge.id);
      edge.from = from;
      edge.to = to;
      if (oldPinKey !== portPinKeyOfEdge(m.edges, edge.id)) {
        // an old choice belonged to the old endpoints: drop it
        d.portPins = (d.portPins ?? []).filter((p) => p.key !== oldPinKey);
      }
      return;
    }
    case "unpin": {
      const node = m.nodes.find((x) => x.id === op.key);
      if (node) node.pin = null;
      return;
    }
    case "addNode": {
      const taken = new Set(m.nodes.map((x) => x.id));
      const id = nextId(taken, "n");
      m.nodes.push({
        id,
        label: op.label ?? "New node",
        shape: op.shape ?? "square",
        group: op.group ?? null,
        classes: [],
        styleText: null,
        pin: op.pt ?? null,
        srcLine: 0,
      });
      return;
    }
    case "addEdge": {
      const ensure = (id: string): void => {
        if (!m.nodes.some((x) => x.id === id)) {
          m.nodes.push({
            id,
            label: id,
            shape: "square",
            group: null,
            classes: [],
            styleText: null,
            pin: null,
            srcLine: 0,
          });
        }
      };
      ensure(op.from);
      ensure(op.to);
      m.edges.push({
        id: nextId(new Set(m.edges.map((x) => x.id)), "E"),
        from: op.from,
        to: op.to,
        label: op.label ?? null,
        head: op.head ?? "arrow",
        // a start head exists for every line style; a circle is its default symbol
        headStart: op.headStart ?? false,
        headStartSym: op.headStart ? op.headStartSym ?? "o" : null,
        line: op.line ?? "solid",
        invisible: op.invisible ?? false,
        styleText: null,
        srcLine: 0,
      });
      return;
    }
    case "setLinkStyle": {
      const edge = m.edges.find((x) => x.id === op.key);
      if (edge) {
        const text = op.styleText?.trim() ?? "";
        // a `linkStyle <n>` with nothing after the number is invalid mermaid
        edge.styleText = text.length > 0 ? text : null;
      }
      return;
    }
    case "setEdgeStyle": {
      const edge = m.edges.find((x) => x.id === op.key);
      if (edge) {
        if (op.head) edge.head = op.head;
        if (op.line) edge.line = op.line;
        // mermaid has no dotted circle/cross end: the link stays an arrow
        // rather than becoming text mermaid rejects
        if (!headAllowedForLine(edge.line, edge.head)) edge.head = "arrow";
      }
      return;
    }
    case "setShape": {
      const node = m.nodes.find((x) => x.id === op.key);
      if (node) node.shape = op.shape;
      return;
    }
    case "setGroup": {
      const node = m.nodes.find((x) => x.id === op.key);
      if (node) node.group = op.group;
      return;
    }
    case "addGroup": {
      const taken = new Set(m.groups.map((x) => x.id));
      m.groups.push({
        id: nextId(taken, "sg"),
        label: op.label,
        direction: null,
        parent: null,
        srcLine: 0,
      });
      return;
    }
    case "delete": {
      if (m.nodes.some((x) => x.id === op.key)) {
        m.nodes = m.nodes.filter((x) => x.id !== op.key);
        m.edges = m.edges.filter((x) => x.from !== op.key && x.to !== op.key);
        return;
      }
      if (m.edges.some((x) => x.id === op.key)) {
        m.edges = m.edges.filter((x) => x.id !== op.key);
        return;
      }
      if (m.groups.some((x) => x.id === op.key)) {
        const doomed = new Set<string>([op.key]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const g of m.groups) {
            if (g.parent && doomed.has(g.parent) && !doomed.has(g.id)) {
              doomed.add(g.id);
              grew = true;
            }
          }
        }
        m.groups = m.groups.filter((x) => !doomed.has(x.id));
        for (const node of m.nodes) {
          if (node.group && doomed.has(node.group)) node.group = null;
        }
      }
      return;
    }
    default:
      return;
  }
}

// ---------------------------------------------------------------- sequence

/** Declare participants for plain ids that are not declared yet (a
 *  message/note between unknown ids declares them, as the parser does). */
function declareAll(m: SequenceModel, ids: string[]): void {
  for (const id of ids) {
    if (isPlainId(id) && !m.participants.some((p) => p.id === id)) {
      m.participants.push({ id, label: id, actor: false, box: null, srcLine: 0 });
    }
  }
}

function applySequence(
  _d: MeDoc,
  m: SequenceModel,
  op: MeOp,
): void {
  switch (op.op) {
    case "addParticipant": {
      const base = op.label.replace(/[^A-Za-z0-9_]/g, "") || "p";
      const taken = new Set(m.participants.map((x) => x.id));
      const id = isPlainId(base) && !taken.has(base) ? base : nextId(taken, base);
      m.participants.push({
        id,
        label: op.label,
        actor: op.actor ?? false,
        box: null,
        srcLine: 0,
      });
      return;
    }
    case "addMessage": {
      // Like the parser, a message between unknown ids declares them.
      declareAll(m, [op.from, op.to]);
      sinkFor(m.items, op.into).push({
        key: nextId(new Set(allItems(m.items).map((i) => i.key)), "M"),
        from: op.from,
        to: op.to,
        label: op.label ?? "New message",
        arrow: op.arrow ?? "solid",
        srcLine: 0,
      });
      return;
    }
    case "addNote": {
      declareAll(m, op.of);
      sinkFor(m.items, op.into).push({
        key: nextId(new Set(allItems(m.items).map((i) => i.key)), "N"),
        anchor: op.anchor,
        of: op.of,
        text: op.text || "Note",
        srcLine: 0,
      });
      return;
    }
    case "setAutonumber": {
      m.autonumber = op.on;
      return;
    }
    case "setArrow": {
      const item = findItem(m.items, op.key);
      if (item && "arrow" in item) item.arrow = op.arrow;
      return;
    }
    case "setActivation": {
      const item = findItem(m.items, op.key);
      if (item && "arrow" in item) {
        if (op.act) {
          // mermaid 13 accepts an activation shortcut or central markers,
          // never both on one message
          delete item.centralFrom;
          delete item.centralTo;
          item.act = op.act;
        } else {
          delete item.act;
        }
      }
      return;
    }
    case "setCentral": {
      const item = findItem(m.items, op.key);
      if (item && "arrow" in item) {
        // the same shape the parser produces: the flag is absent, not
        // false, when the marker is not there
        if (op.from) item.centralFrom = true;
        else delete item.centralFrom;
        if (op.to) item.centralTo = true;
        else delete item.centralTo;
        if (op.from || op.to) delete item.act;
      }
      return;
    }
    case "rename": {
      const p = m.participants.find((x) => x.id === op.key);
      if (p) {
        p.label = op.label;
        return;
      }
      const item = findItem(m.items, op.key);
      if (!item) return;
      if ("arrow" in item) item.label = op.label;
      else if ("kind" in item) {
        // A frame's label is its condition (the first branch's text).
        const first = item.branches[0];
        if (first) first.label = op.label;
      } else if ("text" in item) item.text = op.label;
      return;
    }
    case "addFrame": {
      const kind = op.kind as SeqFrameKind;
      const taken = new Set(allItems(m.items).map((i) => i.key));
      const frame: SeqFrame = {
        key: nextId(taken, "F"),
        kind,
        branches: [{ label: op.label ?? "condition", items: [] }],
        srcLine: 0,
      };
      // alt / par / critical need their second branch to render both arms.
      if (kind === "alt" || kind === "par" || kind === "critical") {
        frame.branches.push({ label: null, items: [] });
      }
      m.items.push(frame);
      return;
    }
    case "delete": {
      if (m.participants.some((x) => x.id === op.key)) {
        m.participants = m.participants.filter((x) => x.id !== op.key);
        const prune = (items: SeqItem[]): SeqItem[] =>
          items.flatMap((item): SeqItem[] => {
            if ("kind" in item) {
              const frame: SeqFrame = { ...item, branches: item.branches.map((b) => ({ ...b, items: prune(b.items) })) };
              return [frame];
            }
            if ("arrow" in item) return item.from === op.key || item.to === op.key ? [] : [item];
            if ("of" in item) {
              const of = item.of.filter((s) => s !== op.key);
              return of.length > 0 ? [{ ...item, of }] : [];
            }
            return [item];
          });
        m.items = prune(m.items);
        return;
      }
      // Deleting a frame removes it with everything inside it.
      m.items = removeItem(m.items, op.key);
      return;
    }
    default:
      return;
  }
}

/** Every sequence item, frames' contents included. */
export function allItems(items: SeqItem[]): SeqItem[] {
  return items.flatMap((item) => ("kind" in item ? [item, ...allItems(item.branches.flatMap((b) => b.items))] : [item]));
}

/**
 * Where a new sequence item goes: the last branch of the frame `into`
 * (nested frames resolved by key), else the top level.
 */
function sinkFor(items: SeqItem[], into: string | undefined): SeqItem[] {
  if (!into) return items;
  const frame = findFrame(items, into);
  return frame?.branches[frame.branches.length - 1]?.items ?? items;
}

function findFrame(items: SeqItem[], key: string): SeqFrame | undefined {
  for (const item of items) {
    if (!("kind" in item)) continue;
    if (item.key === key) return item;
    for (const b of item.branches) {
      const hit = findFrame(b.items, key);
      if (hit) return hit;
    }
  }
  return undefined;
}

function findItem(items: SeqItem[], key: string): SeqItem | undefined {
  for (const item of items) {
    if (item.key === key) return item;
    if ("kind" in item) {
      for (const b of item.branches) {
        const hit = findItem(b.items, key);
        if (hit) return hit;
      }
    }
  }
  return undefined;
}

function removeItem(items: SeqItem[], key: string): SeqItem[] {
  return items.flatMap((item): SeqItem[] => {
    if (item.key === key) return [];
    if ("kind" in item) {
      const frame: SeqFrame = { ...item, branches: item.branches.map((b) => ({ ...b, items: removeItem(b.items, key) })) };
      return [frame];
    }
    return [item];
  });
}

// ---------------------------------------------------------------- class

function applyClass(m: ClassModel, op: MeOp): void {
  if (applyStyles(m.classDefs, m.entities, op, LEADING_KEYWORDS_CLASS_STATE)) return;
  switch (op.op) {
    case "addClass": {
      const base = (op.label ?? "Class").replace(/[^A-Za-z0-9_]/g, "") || "Class";
      const taken = new Set(m.entities.map((x) => x.id));
      const id = isPlainId(base) && !taken.has(base) ? base : nextId(taken, base);
      m.entities.push({ id, members: [], generic: null, namespace: null, classes: [], styleText: null, srcLine: 0 });
      return;
    }
    case "setMembers": {
      const e = m.entities.find((x) => x.id === op.key);
      if (e) e.members = op.members.filter((s) => s.trim().length > 0);
      return;
    }
    case "setRelKind": {
      const rel = m.rels.find((r) => r.key === op.key);
      if (rel && CLS_KINDS.includes(op.kind as ClsRelKind)) {
        rel.kind = op.kind as ClsRelKind;
      }
      return;
    }
    case "addRel": {
      const ensure = (id: string): void => {
        if (!m.entities.some((x) => x.id === id)) {
          m.entities.push({ id, members: [], generic: null, namespace: null, classes: [], styleText: null, srcLine: 0 });
        }
      };
      ensure(op.from);
      ensure(op.to);
      m.rels.push({
        key: nextId(new Set(m.rels.map((x) => x.key)), "R"),
        from: op.from,
        to: op.to,
        kind: asClsKind(op.kind),
        label: op.label ?? null,
        cardFrom: null,
        cardTo: null,
        srcLine: 0,
      });
      return;
    }
    case "rename": {
      const e = m.entities.find((x) => x.id === op.key);
      if (e && isPlainId(op.label) && op.label !== e.id) {
        const old = e.id;
        e.id = op.label;
        for (const r of m.rels) {
          if (r.from === old) r.from = op.label;
          if (r.to === old) r.to = op.label;
        }
      }
      return;
    }
    case "delete": {
      if (m.entities.some((x) => x.id === op.key)) {
        m.entities = m.entities.filter((x) => x.id !== op.key);
        m.rels = m.rels.filter((x) => x.from !== op.key && x.to !== op.key);
        return;
      }
      m.rels = m.rels.filter((x) => x.key !== op.key);
      return;
    }
    default:
      return;
  }
}

// ---------------------------------------------------------------- state

function applyState(m: StateModel, op: MeOp): void {
  if (applyStyles(m.classDefs, m.entities, op, LEADING_KEYWORDS_CLASS_STATE)) {
    // A class edit rewrites the text in canonical form: the `:::cls`
    // markers go back to `class` statements (they stay on their
    // transitions only for what the parser read).
    if (op.op === "setNodeClasses" || op.op === "renameClassDef" || op.op === "removeClassDef") {
      m.markerApps = [];
      for (const r of m.rels) {
        r.fromClass = null;
        r.toClass = null;
      }
    }
    return;
  }
  switch (op.op) {
    case "addState": {
      const base = (op.label ?? "state").replace(/[^A-Za-z0-9_]/g, "") || "state";
      const taken = new Set(m.entities.map((x) => x.id));
      const id = isPlainId(base) && !taken.has(base) ? base : nextId(taken, base);
      m.entities.push({
        id,
        label: op.label ?? id,
        composite: false,
        inner: [],
        stereotype: null,
        classes: [],
        styleText: null,
        srcLine: 0,
      });
      return;
    }
    case "addRel": {
      m.rels.push({
        key: nextId(new Set(m.rels.map((x) => x.key)), "R"),
        from: op.from,
        to: op.to,
        label: op.label ?? null,
        fromClass: null,
        toClass: null,
        srcLine: 0,
      });
      return;
    }
    case "rename": {
      const e = m.entities.find((x) => x.id === op.key);
      if (e) e.label = op.label;
      return;
    }
    case "delete": {
      if (m.entities.some((x) => x.id === op.key)) {
        m.entities = m.entities.filter((x) => x.id !== op.key);
        m.rels = m.rels.filter((x) => x.from !== op.key && x.to !== op.key);
        return;
      }
      m.rels = m.rels.filter((x) => x.key !== op.key);
      return;
    }
    default:
      return;
  }
}

// ---------------------------------------------------------------- er

function applyEr(m: ErModel, op: MeOp): void {
  switch (op.op) {
    case "addClass": {
      const base = (op.label ?? "Entity").replace(/[^A-Za-z0-9_]/g, "") || "Entity";
      const taken = new Set(m.entities.map((x) => x.id));
      const id = isPlainId(base) && !taken.has(base) ? base : nextId(taken, base);
      m.entities.push({ id, attrs: [], srcLine: 0 });
      return;
    }
    case "setAttrs": {
      const e = m.entities.find((x) => x.id === op.key);
      if (e) e.attrs = op.attrs;
      return;
    }
    case "setCards": {
      const rel = m.rels.find((r) => r.key === op.key);
      if (rel) {
        rel.left = op.left;
        rel.right = op.right;
        rel.identifying = op.identifying;
      }
      return;
    }
    case "addRel": {
      const ensure = (id: string): void => {
        if (!m.entities.some((x) => x.id === id)) {
          m.entities.push({ id, attrs: [], srcLine: 0 });
        }
      };
      ensure(op.from);
      ensure(op.to);
      m.rels.push({
        key: nextId(new Set(m.rels.map((x) => x.key)), "R"),
        from: op.from,
        to: op.to,
        left: op.left ?? "exactlyOne",
        right: op.right ?? "zeroOrMore",
        identifying: op.identifying ?? true,
        label: op.label ?? null,
        srcLine: 0,
      });
      return;
    }
    case "rename": {
      const e = m.entities.find((x) => x.id === op.key);
      if (e && isPlainId(op.label) && op.label !== e.id) {
        const old = e.id;
        e.id = op.label;
        for (const r of m.rels) {
          if (r.from === old) r.from = op.label;
          if (r.to === old) r.to = op.label;
        }
      }
      return;
    }
    case "delete": {
      if (m.entities.some((x) => x.id === op.key)) {
        m.entities = m.entities.filter((x) => x.id !== op.key);
        m.rels = m.rels.filter((x) => x.from !== op.key && x.to !== op.key);
        return;
      }
      m.rels = m.rels.filter((x) => x.key !== op.key);
      return;
    }
    default:
      return;
  }
}

// ---------------------------------------------------------------- mindmap

function applyMindmap(m: MindmapModel, op: MeOp): void {
  const find = (key: string, node = m.root): MindmapModel["root"] | null => {
    if (node.key === key) return node;
    for (const child of node.children) {
      const hit = find(key, child);
      if (hit) return hit;
    }
    return null;
  };
  switch (op.op) {
    case "addChild": {
      const parent = op.parent ? find(op.parent) : m.root;
      if (!parent) return;
      const counter = countDescendants(m.root);
      parent.children.push({
        key: `m${counter}`,
        id: null,
        text: op.text ?? "New idea",
        wrapOpen: "",
        wrapClose: "",
        icon: null,
        children: [],
        srcLine: 0,
      });
      return;
    }
    case "rename": {
      const node = find(op.key);
      if (node) node.text = op.label;
      return;
    }
    case "delete": {
      if (op.key === m.root.key) return;
      const remove = (node: MindmapModel["root"]): boolean => {
        const before = node.children.length;
        node.children = node.children.filter((c) => c.key !== op.key);
        if (node.children.length < before) return true;
        for (const c of node.children) {
          if (remove(c)) return true;
        }
        return false;
      };
      remove(m.root);
      return;
    }
    default:
      return;
  }
}

function countDescendants(node: MindmapModel["root"]): number {
  let count = 1;
  for (const child of node.children) count += countDescendants(child);
  return count;
}

// ---------------------------------------------------------------- pie

function applyPie(m: PieModel, op: MeOp): void {
  switch (op.op) {
    case "addSlice": {
      m.slices.push({
        key: nextId(new Set(m.slices.map((x) => x.key)), "s"),
        label: op.label ?? "Slice",
        value: op.value ?? 10,
        srcLine: 0,
      });
      return;
    }
    case "setSliceValue": {
      const s = m.slices.find((x) => x.key === op.key);
      if (s) s.value = op.value;
      return;
    }
    case "rename": {
      const s = m.slices.find((x) => x.key === op.key);
      if (s) s.label = op.label;
      return;
    }
    case "delete": {
      m.slices = m.slices.filter((x) => x.key !== op.key);
      return;
    }
    default:
      return;
  }
}

// ---------------------------------------------------------------- quadrant

function plainLabel(text: string): QuadLabel {
  return { text, md: false };
}

/** A renamed label keeps its form: a markdown string stays one. */
function relabel(previous: QuadLabel, text: string): QuadLabel {
  return { text, md: previous.md };
}

/**
 * Quadrant chart ops. The statements keep their order (see QuadStatement);
 * an edit touches the statement that draws - the last `title`, the last
 * `quadrant-N`, the last statement of an axis - and what it adds goes last.
 * A coordinate is made valid and rounded the way the text is written (see
 * clampCoord), so the model never holds a position the text cannot say.
 */
function applyQuadrant(m: QuadrantModel, op: MeOp): void {
  switch (op.op) {
    case "addPoint": {
      m.statements.push({
        kind: "point",
        key: nextId(new Set(quadPoints(m).map((p) => p.key)), "p"),
        label: plainLabel(op.label?.trim() || "Point"),
        x: clampCoord(op.x ?? 0.5),
        y: clampCoord(op.y ?? 0.5),
        className: null,
        styles: { radius: null, color: null, strokeColor: null, strokeWidth: null },
        srcLine: 0,
      });
      return;
    }
    case "movePoint": {
      const point = quadPointByKey(m, op.key);
      if (point) {
        point.x = clampCoord(op.x);
        point.y = clampCoord(op.y);
      }
      return;
    }
    case "setPointStyle": {
      const point = quadPointByKey(m, op.key);
      // a value mermaid does not accept is dropped, never written
      if (point) point.styles = validQuadStyles(op.styles);
      return;
    }
    case "rename": {
      const text = op.label.trim();
      // A point is named by its label: an empty one is no name (mermaid
      // rejects `"": [x, y]`), so an emptied rename changes nothing.
      const point = quadPointByKey(m, op.key);
      if (point) {
        if (text.length > 0) point.label = relabel(point.label, text);
        return;
      }
      if (op.key === "title") {
        const title = quadTitle(m);
        if (title) title.text = text;
        else m.statements.push({ kind: "title", text, srcLine: 0 });
        return;
      }
      const quadrant = /^q([1-4])$/.exec(op.key);
      if (quadrant) {
        const n = Number(quadrant[1]) as 1 | 2 | 3 | 4;
        const current = quadQuadrant(m, n);
        if (current) {
          if (text.length > 0) current.label = relabel(current.label, text);
        } else if (text.length > 0) {
          m.statements.push({ kind: "quadrant", n, label: plainLabel(text), srcLine: 0 });
        }
        return;
      }
      const axisKey = /^(x|y)(\/end)?$/.exec(op.key);
      if (!axisKey || text.length === 0) return;
      const axis = axisKey[1] === "x" ? "x" : "y";
      if (axisKey[2]) {
        // the end label that draws belongs to the statement that last wrote
        // one; without any, to the axis's last statement. A start label
        // comes first: `x-axis --> High` is not mermaid.
        const withEnd = quadAxisEnd(m, axis) ?? quadAxisStart(m, axis);
        if (!withEnd) return;
        withEnd.end = withEnd.end ? relabel(withEnd.end, text) : plainLabel(text);
        withEnd.arrow = false;
        return;
      }
      const start = quadAxisStart(m, axis);
      if (start) start.start = relabel(start.start, text);
      else {
        m.statements.push({ kind: "axis", axis, start: plainLabel(text), end: null, arrow: false, srcLine: 0 });
      }
      return;
    }
    case "delete": {
      const axisKey = /^(x|y)(\/end)?$/.exec(op.key);
      let doomed: QuadStatement | null = quadPointByKey(m, op.key);
      if (!doomed && op.key === "title") doomed = quadTitle(m);
      if (!doomed && quadrantOf(op.key)) doomed = quadQuadrant(m, quadrantOf(op.key) as 1 | 2 | 3 | 4);
      if (axisKey) {
        const axis = axisKey[1] === "x" ? "x" : "y";
        if (axisKey[2]) {
          // the end label goes, the axis stays (`x-axis Low --> High` -> `x-axis Low`)
          const withEnd = quadAxisEnd(m, axis);
          if (withEnd) {
            withEnd.end = null;
            withEnd.arrow = false;
          }
          return;
        }
        doomed = quadAxisStart(m, axis);
      }
      if (!doomed) return;
      const at = m.statements.lastIndexOf(doomed);
      if (at >= 0) m.statements.splice(at, 1);
      return;
    }
    default:
      return;
  }
}

/** The quadrant number of a `q1`…`q4` selection key, else null. */
function quadrantOf(key: string): 1 | 2 | 3 | 4 | null {
  const m = /^q([1-4])$/.exec(key);
  return m ? (Number(m[1]) as 1 | 2 | 3 | 4) : null;
}

// ---------------------------------------------------------------- block

/** Every id a block diagram names: mentions and composites. */
function blockIds(m: BlockModel): Set<string> {
  const taken = new Set<string>();
  for (const s of blockStatements(m.items)) {
    if (s.kind === "composite") taken.add(s.id);
    else if (s.kind === "chain") {
      taken.add(s.first.id);
      for (const link of s.links) taken.add(link.node.id);
    }
  }
  return taken;
}

/**
 * Block diagram ops. The statements keep their order (the grid fills in
 * declaration order and mermaid numbers the edges by it), an edit touches
 * the statement that draws - the mention whose label wins, the link that
 * holds the edge - and what it adds goes at the end, or into a composite.
 */
function applyBlock(m: BlockModel, op: MeOp): void {
  switch (op.op) {
    case "rename": {
      const text = op.label.trim();
      const mention = blockMentionOf(m, op.key);
      if (mention) {
        // a label is a quoted string: quotes are grammar, so a label that
        // would need one is refused
        if (text.length > 0 && !text.includes('"')) {
          mention.label = { text, md: false };
          // a bare id draws its own text - to carry a label it grows the
          // square wrapper mermaid reads it in (the quotes come from the
          // label itself)
          if (!mention.wrapOpen) {
            mention.wrapOpen = "[";
            mention.wrapClose = "]";
          }
        }
        return;
      }
      const composite = blockStatements(m.items).find(
        (s) => s.kind === "composite" && s.key === op.key,
      );
      if (
        composite &&
        composite.kind === "composite" &&
        composite.named &&
        text.length > 0 &&
        !text.includes('"')
      ) {
        composite.label = { text, md: false };
        return;
      }
      for (const s of blockStatements(m.items)) {
        if (s.kind !== "chain") continue;
        for (const link of s.links) {
          if (link.key !== op.key) continue;
          if (text.length > 0 && !text.includes('"')) {
            link.label = { text, md: false };
            if (link.startLink === null) link.startLink = "--";
          }
          return;
        }
      }
      return;
    }
    case "delete": {
      // an edge key (`eN`) removes just the link; a block id goes with
      // every mention of it and every edge to it. Either way a chain SPLITS
      // at the gap: `a --> b --> c` loses `b` as `a` and `c`, never as a
      // new `a --> c` edge.
      type ChainStmt = Extract<BlockStmt, { kind: "chain" }>;
      const rebuild = (items: BlockModel["items"]): BlockModel["items"] => {
        const out: BlockModel["items"] = [];
        for (const s of items) {
          if (s.kind === "composite") {
            if (s.key === op.key) continue;
            out.push({ ...s, items: rebuild(s.items) });
            continue;
          }
          if (s.kind !== "chain") {
            if (!("key" in s) || s.key !== op.key) out.push(s);
            continue;
          }
          const isBlock = blockMentionOf(m, op.key) !== null;
          if (!isBlock && !s.links.some((l) => l.key === op.key)) {
            out.push(s);
            continue;
          }
          const segs: Array<{ first: ChainStmt["first"]; links: ChainStmt["links"] }> = [];
          let cur: { first: ChainStmt["first"]; links: ChainStmt["links"] } | null =
            s.first.id === op.key ? null : { first: s.first, links: [] };
          for (const link of s.links) {
            if (link.key === op.key) {
              // the link dies, its target stays: a new segment starts there
              if (cur) segs.push(cur);
              cur = { first: link.node, links: [] };
              continue;
            }
            if (link.node.id === op.key) {
              // the target dies with the link; the next node starts anew
              if (cur) segs.push(cur);
              cur = null;
              continue;
            }
            if (cur) cur.links.push(link);
            else cur = { first: link.node, links: [] };
          }
          if (cur) segs.push(cur);
          for (const seg of segs) {
            out.push({ kind: "chain", key: "", first: seg.first, links: seg.links, srcLine: s.srcLine });
          }
        }
        return out;
      };
      // the keys are positions in the document: renumber after the rebuild
      m.items = rebuild(m.items);
      renumberBlock(m);
      return;
    }
    case "addBlock": {
      const shape = BLOCK_SHAPES.find((s) => s.name === op.wrap) ?? null;
      const label = (op.label ?? "").trim();
      const wrapped = shape !== null || label.length > 0;
      const text = label.length > 0 ? label : (shape?.hint ?? "Block");
      const stmt: BlockStmt = {
        kind: "chain",
        key: `ch${blockStatements(m.items).filter((s) => s.kind === "chain").length + 1}`,
        first: {
          id: nextId(blockIds(m), "block"),
          wrapOpen: wrapped ? (shape?.open ?? "[") : "",
          wrapClose: wrapped ? (shape?.close ?? "]") : "",
          label: wrapped ? { text, md: false } : null,
          span: null,
          dirs: shape?.dirs ? "down" : null,
        },
        links: [],
        srcLine: 0,
      };
      blockSink(m, op.into).push(stmt);
      return;
    }
    case "addBlockEdge": {
      const count = blockStatements(m.items).filter((s) => s.kind === "chain").length;
      const edges = blockStatements(m.items).reduce(
        (n, s) => n + (s.kind === "chain" ? s.links.length : 0),
        0,
      );
      const label = op.label?.trim() || "";
      const stmt: BlockStmt = {
        kind: "chain",
        key: `ch${count + 1}`,
        first: { id: op.from, wrapOpen: "", wrapClose: "", label: null, span: null, dirs: null },
        links: [
          {
            key: `e${edges + 1}`,
            startLink: label.length > 0 ? "--" : null,
            label: label.length > 0 ? { text: label, md: false } : null,
            link: "-->",
            node: { id: op.to, wrapOpen: "", wrapClose: "", label: null, span: null, dirs: null },
          },
        ],
        srcLine: 0,
      };
      blockSink(m, op.into).push(stmt);
      return;
    }
    case "addComposite": {
      const stmt: BlockStmt & { kind: "composite" } = {
        kind: "composite",
        key: `c${blockStatements(m.items).filter((s) => s.kind === "composite").length + 1}`,
        named: true,
        id: nextId(blockIds(m), "group"),
        span: null,
        label: null,
        headerTail: null,
        closed: true,
        items: [],
        srcLine: 0,
      };
      blockSink(m, op.into).push(stmt);
      return;
    }
    case "addSpace": {
      const count = blockStatements(m.items).filter((s) => s.kind === "space").length;
      const span = op.span !== undefined && op.span !== null && op.span > 1 ? op.span : null;
      blockSink(m, op.into).push({
        kind: "space",
        key: `sp${count + 1}`,
        span,
        srcLine: 0,
      });
      return;
    }
    case "setBlockWrap": {
      const nodes = blockStatements(m.items).flatMap((s) =>
        s.kind === "chain" ? [s.first, ...s.links.map((l) => l.node)] : [],
      );
      const target = [...nodes].reverse().find((n) => n.id === op.key && n.wrapOpen) ??
        nodes.find((n) => n.id === op.key);
      if (!target) return;
      // an empty wrap is the bare form: the id draws as its own text
      const shape = BLOCK_SHAPES.find((s) => s.name === op.wrap);
      if (op.wrap === "") {
        target.wrapOpen = "";
        target.wrapClose = "";
        target.dirs = null;
        target.label = null;
        return;
      }
      if (!shape) return;
      // the merge rule draws the last wrapper as the type: edit the last
      // mention that carries one, else the declaration
      target.wrapOpen = shape.open;
      target.wrapClose = shape.close;
      target.dirs = shape.dirs ? (target.dirs ?? "down") : null;
      // a wrapper without a label writes `id[]`: the id draws as its text
      if (!target.label) target.label = { text: target.id, md: false };
      return;
    }
    case "setBlockSpan": {
      const span = op.span !== null && op.span !== undefined && op.span > 1 ? op.span : null;
      const loc = blockStatementOf(m, op.key);
      if (!loc) return;
      if (loc.stmt.kind === "chain") {
        // mermaid reads a span only right after a statement's FIRST block
        // (`a --> b:2` is an error) - so only the declaration takes one
        if (loc.stmt.first.id === op.key) loc.stmt.first.span = span;
        return;
      }
      if (loc.stmt.kind === "composite" || loc.stmt.kind === "space") loc.stmt.span = span;
      return;
    }
    case "setBlockLink": {
      // a link token as mermaid's lexer reads it (`<`? `-`/`=`/`.` run,
      // `x`/`o`/`>` end) - anything else is refused
      if (!/^(<)?([-=.]+)([xo>])?$/.test(op.link)) return;
      const found = blockLinkOf(m, op.key);
      if (found) found.link.link = op.link;
      return;
    }
    case "moveBlock": {
      // A cell move: the grid fills in declaration order, so moving a cell
      // is moving the statement that DECLARES the block (its first
      // mention) before/after the target's statement - across levels too
      // (dropping beside a block inside a composite moves it in). A chain
      // statement SPLITS: only the dragged block's mention moves, its
      // links follow it as their own statements (a repeat mention takes no
      // cell), so no edge is lost and none is invented. A chain moves
      // whole only where its links cannot follow: into another level.
      const loc = blockStatementOf(m, op.key);
      const targetKey = op.before ?? op.after;
      const target = targetKey !== undefined ? blockStatementOf(m, targetKey) : null;
      if (!loc || !target || loc.stmt === target.stmt) return;
      const sameLevel = loc.parent === target.parent;

      const chain = loc.stmt.kind === "chain" ? loc.stmt : null;
      const solo = chain !== null && chain.links.length === 0;
      if (chain && !solo && !sameLevel) return;

      const copyMention = (n: BlockMention): BlockMention => ({
        ...n,
        label: n.label ? { ...n.label } : null,
      });
      type ChainStmt = Extract<BlockStmt, { kind: "chain" }>;
      const copyLink = (from: BlockMention, l: ChainStmt["links"][number]): BlockStmt => ({
        kind: "chain",
        key: "",
        first: copyMention(from),
        links: [{ ...l, label: l.label ? { ...l.label } : null, node: copyMention(l.node) }],
        srcLine: chain?.srcLine ?? 0,
      });
      const soloStmt = (n: BlockMention): BlockStmt => ({
        kind: "chain",
        key: "",
        first: copyMention(n),
        links: [],
        srcLine: chain?.srcLine ?? 0,
      });

      let xdecl: BlockStmt = loc.stmt;
      let segs: BlockStmt[] = [];
      let xlinks: BlockStmt[] = [];
      if (chain && !solo) {
        type Seg = { first: BlockMention; links: ChainStmt["links"] };
        const outSegs: Seg[] = [];
        const outLinks: BlockStmt[] = [];
        let cur: Seg | null = null;
        let decl: BlockStmt | null = null;
        const close = (): void => {
          if (cur) {
            outSegs.push(cur);
            cur = null;
          }
        };
        const nodes = [chain.first, ...chain.links.map((l) => l.node)];
        const inLink = [null, ...chain.links];
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i]!;
          const link = inLink[i];
          const touchX = node.id === op.key || (link !== null && nodes[i - 1]!.id === op.key);
          if (touchX) {
            close();
            if (link) outLinks.push(copyLink(nodes[i - 1]!, link));
            if (node.id === op.key) {
              if (!decl) decl = soloStmt(node);
            } else {
              // the link into this node died with the move, the node did
              // not: it starts the next segment
              cur = { first: node, links: [] };
            }
            continue;
          }
          if (cur && link) cur.links.push(link);
          else {
            close();
            cur = { first: node, links: [] };
          }
        }
        close();
        if (!decl) return;
        xdecl = decl;
        segs = outSegs.map((s) => ({
          kind: "chain",
          key: "",
          first: s.first,
          links: s.links,
          srcLine: chain.srcLine,
        }));
        xlinks = outLinks;
      }

      // the segments stay where the statement stood
      const at = loc.parent.indexOf(loc.stmt);
      loc.parent.splice(at, 1, ...segs);
      // the declaration goes to the drop site (re-located: the surgery may
      // have shifted positions)
      const tloc = blockStatementOf(m, targetKey!)!;
      const tAt = tloc.parent.indexOf(tloc.stmt);
      const insertAt = op.before !== undefined ? tAt : tAt + 1;
      tloc.parent.splice(insertAt, 0, xdecl);
      // the links follow the later of the declaration and the segments -
      // only then is every block they mention already declared (a mention
      // before its declaration TAKES the cell there)
      if (xlinks.length > 0) {
        const list = tloc.parent;
        const declAt = list.indexOf(xdecl);
        const segAt = segs.length > 0 ? list.indexOf(segs[segs.length - 1]!) : -1;
        list.splice(Math.max(declAt, segAt) + 1, 0, ...xlinks);
      }
      renumberBlock(m);
      return;
    }
    default:
      return;
  }
}

/** The keys are positions in the document: renumber after a rebuild. */
function renumberBlock(m: BlockModel): void {
  let chainN = 0;
  let edgeN = 0;
  let spaceN = 0;
  let compositeN = 0;
  const walk = (items: BlockModel["items"]): void => {
    for (const s of items) {
      if (s.kind === "composite") {
        s.key = `c${(compositeN += 1)}`;
        walk(s.items);
      } else if (s.kind === "chain") {
        s.key = `ch${(chainN += 1)}`;
        for (const link of s.links) link.key = `e${(edgeN += 1)}`;
      } else if (s.kind === "space") {
        s.key = `sp${(spaceN += 1)}`;
      }
    }
  };
  walk(m.items);
}

/** Where a new statement goes: the composite `into`, else the top level. */
function blockSink(m: BlockModel, into: string | undefined): BlockModel["items"] {
  const target = into
    ? blockStatements(m.items).find((s) => s.kind === "composite" && s.key === into)
    : undefined;
  return target && target.kind === "composite" ? target.items : m.items;
}

// ---------------------------------------------------------------- gantt

/**
 * Gantt chart ops. The statements keep their order - mermaid numbers the
 * tasks (`task0`, `task1` on the bars) and the id-less ones' ids by it -
 * an edit touches its own statement and what it adds goes where the
 * grammar would read it back: a task without a target joins the section it
 * would land in anyway.
 */
function applyGantt(m: GanttModel, op: MeOp): void {
  switch (op.op) {
    case "rename": {
      const text = op.label.trim();
      if (op.key === "title") {
        const title = gTitle(m);
        if (title) title.text = text;
        else m.statements.push({ kind: "title", text, srcLine: 0 });
        return;
      }
      const task = gTaskByKey(m, op.key);
      if (task) {
        // a task label may never hold a colon: the first one splits the
        // statement into its label and its tags
        if (text.length > 0 && !text.includes(":")) task.label = text;
        return;
      }
      const section = m.statements.find((s): s is Extract<GanttStatement, { kind: "section" }> => s.kind === "section" && s.key === op.key);
      if (section && text.length > 0) section.name = text;
      return;
    }
    case "delete": {
      if (op.key === "title") {
        const title = gTitle(m);
        if (title) m.statements.splice(m.statements.indexOf(title), 1);
        return;
      }
      const task = gTaskByKey(m, op.key);
      if (task) {
        m.statements.splice(m.statements.indexOf(task), 1);
        return;
      }
      // a section goes with everything under it (its span ends at the next)
      const at = m.statements.findIndex((s) => s.kind === "section" && s.key === op.key);
      if (at >= 0) {
        let end = at + 1;
        while (end < m.statements.length && m.statements[end]?.kind !== "section") end += 1;
        m.statements.splice(at, end - at);
      }
      return;
    }
    case "addSection": {
      const sections = m.statements.filter((s) => s.kind === "section").length;
      m.statements.push({
        kind: "section",
        key: `s${sections + 1}`,
        name: timelineLabel(op.name ?? "") ?? "Section",
        srcLine: 0,
      });
      return;
    }
    case "addTask": {
      const tasks = gTasks(m).length;
      const label = timelineLabel(op.label ?? "") ?? "Task";
      const task: GanttTask = {
        kind: "task",
        key: `t${tasks + 1}`,
        label,
        // a task without a start runs after the previous one; the first
        // task of a chart needs a date
        tags: op.tags?.trim() || (tasks > 0 ? "1d" : "2026-01-01, 1d"),
        srcLine: 0,
      };
      const at = op.into
        ? m.statements.findIndex((s) => s.kind === "section" && s.key === op.into)
        : -1;
      if (at >= 0) {
        // into that section: after its last statement, before the next
        let end = at + 1;
        while (end < m.statements.length && m.statements[end]?.kind !== "section") end += 1;
        m.statements.splice(end, 0, task);
      } else {
        m.statements.push(task);
      }
      return;
    }
    case "setTaskTags": {
      const task = gTaskByKey(m, op.key);
      const tags = op.tags?.trim() ?? "";
      if (task && tags.length > 0) task.tags = tags;
      return;
    }
    default:
      return;
  }
}

// ---------------------------------------------------------------- timeline

/** Text that cannot be written as a timeline label: ` : ` separates the
 *  statement's parts there, and an empty label is no statement. An event
 *  text may hold colons (`a:b`), a period label or a section name may not. */
function timelineText(text: string): string | null {
  const t = text.trim();
  return t.length > 0 && !t.includes(" : ") ? t : null;
}

/** A period label or a section name: never a colon at all. */
function timelineLabel(text: string): string | null {
  const t = text.trim();
  return t.length > 0 && !t.includes(":") ? t : null;
}

function findPeriod(m: TimelineModel, key: string): TlPeriod | null {
  for (const item of m.items) {
    const periods = item.kind === "section" ? item.periods : item.kind === "period" ? [item] : [];
    for (const period of periods) if (period.key === key) return period;
  }
  return null;
}

function findEvent(
  m: TimelineModel,
  key: string,
): { period: TlPeriod; event: TlEvent } | null {
  for (const item of m.items) {
    const periods = item.kind === "section" ? item.periods : item.kind === "period" ? [item] : [];
    for (const period of periods) {
      const event = period.events.find((e) => e.key === key);
      if (event) return { period, event };
    }
  }
  return null;
}

function applyTimeline(m: TimelineModel, op: MeOp): void {
  switch (op.op) {
    case "rename": {
      const text = op.label.trim();
      if (op.key === "title") {
        m.title = text;
        return;
      }
      const event = findEvent(m, op.key);
      if (event) {
        const next = timelineText(text);
        if (next !== null) event.event.text = next;
        return;
      }
      const period = findPeriod(m, op.key);
      if (period) {
        const next = timelineLabel(text);
        if (next !== null) period.period = next;
        return;
      }
      const section = m.items.find((i): i is TlSection => i.kind === "section" && i.key === op.key);
      if (section) {
        const next = timelineLabel(text);
        if (next !== null) section.name = next;
        return;
      }
      return;
    }
    case "delete": {
      if (op.key === "title") {
        m.title = null;
        return;
      }
      const event = findEvent(m, op.key);
      if (event) {
        event.period.events = event.period.events.filter((e) => e.key !== op.key);
        return;
      }
      for (const item of m.items) {
        if (item.kind === "section") {
          const before = item.periods.length;
          item.periods = item.periods.filter((p) => p.key !== op.key);
          if (item.periods.length < before) return;
        }
      }
      const at = m.items.findIndex((i) => i.kind !== "raw" && i.key === op.key);
      if (at >= 0) m.items.splice(at, 1);
      return;
    }
    case "addSection": {
      const { sections } = timelineCounters(m);
      m.items.push({
        kind: "section",
        key: `s${sections + 1}`,
        name: timelineLabel(op.name ?? "") ?? "Section",
        periods: [],
        srcLine: 0,
      });
      return;
    }
    case "addPeriod": {
      // A period after a section header belongs to that section in
      // mermaid's grammar, so a new one without a target joins the last
      // section - writing it outside would read back inside anyway.
      const into = op.into ? m.items.find((i): i is TlSection => i.kind === "section" && i.key === op.into) : null;
      const tail = m.items[m.items.length - 1];
      const host = into ?? (tail && tail.kind === "section" ? tail : null);
      const { periods } = timelineCounters(m);
      const period: TlPeriod = {
        kind: "period",
        key: `p${periods + 1}`,
        period: timelineLabel(op.label ?? "") ?? "Period",
        events: [],
        srcLine: 0,
      };
      const event = timelineText(op.event ?? "");
      if (event !== null) period.events.push({ key: `e${periods + 1}.1`, text: event, srcLine: 0 });
      if (host) host.periods.push(period);
      else m.items.push(period);
      return;
    }
    case "addEvent": {
      const period = findPeriod(m, op.period);
      if (!period) return;
      const text = timelineText(op.text ?? "") ?? "Event";
      period.events.push({ key: `e${period.key.replace(/^p/, "")}.${period.events.length + 1}`, text, srcLine: 0 });
      return;
    }
    default:
      return;
  }
}

/** The keys a new item takes: the document's own counters (p1, s1, ...). */
function timelineCounters(m: TimelineModel): { periods: number; sections: number } {
  let periods = 0;
  let sections = 0;
  for (const item of m.items) {
    if (item.kind === "section") {
      sections += 1;
      periods += item.periods.length;
    } else if (item.kind === "period") periods += 1;
  }
  return { periods, sections };
}

// ---------------------------------------------------------------- stats

export function docStats(doc: MeDoc): DocStats {
  const m = doc.model;
  switch (m.kind) {
    case "flowchart":
      return { nodes: m.nodes.length, edges: m.edges.length, extra: m.extras.length };
    case "sequence": {
      const all = allItems(m.items);
      return {
        nodes: m.participants.length,
        edges: all.filter((i) => "arrow" in i).length,
        extra: all.filter((i) => "line" in i).length,
      };
    }
    case "class":
      return { nodes: m.entities.length, edges: m.rels.length, extra: m.extras.length };
    case "state":
      return { nodes: m.entities.length, edges: m.rels.length, extra: m.extras.length };
    case "er":
      return { nodes: m.entities.length, edges: m.rels.length, extra: m.extras.length };
    case "mindmap":
      return { nodes: countDescendants(m.root), edges: 0, extra: 0 };
    case "pie":
      return { nodes: m.slices.length, edges: 0, extra: 0 };
    case "quadrant":
      return {
        nodes: quadPoints(m).length,
        edges: 0,
        extra: m.statements.filter((s) => s.kind === "raw").length,
      };
    case "timeline": {
      const periods = m.items.flatMap((i) => (i.kind === "section" ? i.periods : i.kind === "period" ? [i] : []));
      return {
        nodes: periods.reduce((n, p) => n + p.events.length, 0),
        edges: periods.length,
        extra: m.items.filter((i) => i.kind === "raw").length,
      };
    }
    case "gantt":
      return {
        nodes: m.statements.filter((s) => s.kind === "task").length,
        edges: 0,
        extra: m.statements.filter((s) => s.kind === "raw").length,
      };
    case "block": {
      let nodes = 0;
      let edges = 0;
      let extra = 0;
      const walk = (items: BlockModel["items"]): void => {
        for (const s of items) {
          if (s.kind === "chain") {
            nodes += 1 + s.links.length;
            edges += s.links.length;
          } else if (s.kind === "composite") walk(s.items);
          else if (s.kind === "raw") extra += 1;
        }
      };
      walk(m.items);
      return { nodes, edges, extra };
    }
    case "text":
      return { nodes: 0, edges: 0, extra: 0 };
  }
}
