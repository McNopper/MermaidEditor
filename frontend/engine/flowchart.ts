// Flowchart (graph) parser + serializer - the flagship tier-1 type: full
// structured round-trip for nodes, shapes, edges, labels, subgraphs,
// classDef/class/style; click/linkStyle degrade to verbatim extras.

import {
  edgeLabelText,
  isPlainId,
  quoteShapeLabel,
  unquote,
} from "./text";
import type { BodyLine } from "./text";
import { isNamedShape, namedShape, namedShapeName } from "./shapes";
import type {
  StyleDef,
  FcEdge,
  FcGroup,
  FcHead,
  FcLine,
  FcNode,
  FcShape,
  FlowchartModel,
  ParseError,
} from "./types";

/** The key of an edge's port pin: `from>to` for the first edge of that
 *  pair, `from>to@2` for the second, and so on (mermaid's `@n` style). */
export function portPinKey(from: string, to: string, occurrence = 0): string {
  const base = `${from}>${to}`;
  return occurrence > 0 ? `${base}@${occurrence + 1}` : base;
}

/** The port-pin key of model edge `id` in an ordered flowchart edge list. */
export function portPinKeyOfEdge(
  edges: readonly { id: string; from: string; to: string }[],
  id: string,
): string {
  const target = edges.find((x) => x.id === id);
  if (!target) return id;
  let occ = 0;
  for (const x of edges) {
    if (x.id === id) return portPinKey(x.from, x.to, occ);
    if (x.from === target.from && x.to === target.to) occ += 1;
  }
  return id;
}

export const FC_DIRECTIONS = new Set([
  "TD",
  "TB",
  "LR",
  "RL",
  "BT",
  "DA",
  "DR",
  "DL",
]);

interface Wrapper {
  open: string;
  close: string;
  shape: FcShape;
}

const WRAPPERS: Wrapper[] = [
  { open: "(((", close: ")))", shape: "dblcircle" },
  { open: "([", close: "])", shape: "stadium" },
  { open: "[[", close: "]]", shape: "subroutine" },
  { open: "((", close: "))", shape: "circle" },
  { open: "[(", close: ")]", shape: "cylinder" },
  { open: "{{", close: "}}", shape: "hexagon" },
  { open: "[/", close: "\\]", shape: "trapezoid" },
  { open: "[\\", close: "/]", shape: "trapezoidAlt" },
  { open: "[/", close: "/]", shape: "parallelogram" },
  { open: "[\\", close: "\\]", shape: "parallelogramAlt" },
  { open: "[", close: "]", shape: "square" },
  { open: "(", close: ")", shape: "round" },
  { open: "{", close: "}", shape: "diamond" },
  { open: ">", close: "]", shape: "flag" },
];

export function shapeWrappers(shape: FcShape): { open: string; close: string } {
  const w = WRAPPERS.find((c) => c.shape === shape);
  return w ? { open: w.open, close: w.close } : { open: "[", close: "]" };
}

const ID_SOURCE = "[A-Za-z_\\p{L}][\\p{L}\\p{N}_-]*";
const ID_RE = new RegExp(`^${ID_SOURCE}$`, "u");

/** Parse `id[shape label]` style definitions. */
export function parseNodeDef(
  text: string,
): { id: string; shape: FcShape; label: string } | null {
  const m = new RegExp(`^(${ID_SOURCE})\\s*([\\[(>{].+)$`, "u").exec(
    text.trim(),
  );
  if (!m) return null;
  const id = m[1] ?? "";
  const rest = (m[2] ?? "").trim();
  for (const w of WRAPPERS) {
    if (
      rest.startsWith(w.open) &&
      rest.endsWith(w.close) &&
      rest.length >= w.open.length + w.close.length
    ) {
      const inner = rest
        .slice(w.open.length, rest.length - w.close.length)
        .trim();
      return { id, shape: w.shape, label: unquote(inner) };
    }
  }
  return null;
}

/** Parse `id@{ shape: ..., label: "...", x: 40, y: 120 }` metadata. */
export function parseNodeMeta(
  text: string,
): { id: string; shape: FcShape | null; label: string | null; pin: { x: number; y: number } | null } | null {
  const m = new RegExp(`^(${ID_SOURCE})\\s*@[{]\\s*(.*)\\s*[}]\\s*$`, "u").exec(
    text.trim(),
  );
  if (!m) return null;
  const id = m[1] ?? "";
  const body = m[2] ?? "";
  let shape: FcShape | null = null;
  let label: string | null = null;
  let pin: { x: number; y: number } | null = null;
  const shapeMatch = /(?:^|,)\s*shape\s*:\s*"?([\w-]+)"?/.exec(body);
  if (shapeMatch) {
    const name = shapeMatch[1] ?? "";
    // The classic aliases map onto modeled shapes; every other well-formed
    // name is an official named shape (`doc`, `bolt`, ...) and is carried
    // as `named:<name>` so a save never silently turns it into a rectangle.
    shape = META_SHAPE_NAMES.get(name) ?? (name.length > 0 ? namedShape(name) : null);
  }
  const labelMatch = /(?:^|,)\s*label\s*:\s*"([^"]*)"/.exec(body);
  if (labelMatch) label = labelMatch[1] ?? null;
  const xMatch = /(?:^|,)\s*x\s*:\s*(-?\d+)/.exec(body);
  const yMatch = /(?:^|,)\s*y\s*:\s*(-?\d+)/.exec(body);
  if (xMatch && yMatch) {
    pin = {
      x: parseInt(xMatch[1] ?? "0", 10),
      y: parseInt(yMatch[1] ?? "0", 10),
    };
  }
  if (!shape && !label && !pin) return null;
  return { id, shape, label, pin };
}

const META_SHAPE_NAMES = new Map<string, FcShape>([
  ["rect", "square"],
  ["rectangle", "square"],
  ["proc", "square"],
  ["process", "square"],
  ["rounded", "round"],
  ["event", "round"],
  ["stadium", "stadium"],
  ["pill", "stadium"],
  ["terminal", "stadium"],
  ["diamond", "diamond"],
  ["diam", "diamond"],
  ["decision", "diamond"],
  ["question", "diamond"],
  ["circle", "circle"],
  ["circ", "circle"],
  ["dbl-circ", "dblcircle"],
  ["double-circle", "dblcircle"],
  ["hexagon", "hexagon"],
  ["hex", "hexagon"],
  ["prepare", "hexagon"],
  ["cylinder", "cylinder"],
  ["cyl", "cylinder"],
  ["database", "cylinder"],
  ["db", "cylinder"],
  ["subroutine", "subroutine"],
  ["subproc", "subroutine"],
  ["subprocess", "subroutine"],
  ["fr-rect", "subroutine"],
  ["flag", "flag"],
  ["paper-tape", "flag"],
  ["lean-r", "parallelogram"],
  ["lean-right", "parallelogram"],
  ["lean-l", "parallelogramAlt"],
  ["lean-left", "parallelogramAlt"],
  ["trap-b", "trapezoid"],
  ["trapezoid", "trapezoid"],
  ["trapezoid-bottom", "trapezoid"],
  ["trap-t", "trapezoidAlt"],
  ["trapezoid-top", "trapezoidAlt"],
  ["text", "text"],
]);

/** The canonical v13 metadata shape name for a model shape. */
export function metaShapeName(shape: FcShape): string {
  if (isNamedShape(shape)) return namedShapeName(shape);
  for (const [name, model] of META_SHAPE_NAMES) {
    if (model === shape) return name;
  }
  return "rect";
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Every link token mermaid 13 accepts, longest first (a shorter token must
 * never match inside a longer one: `o-->` before `-->`).
 *
 * A link is `<start><line><end>`. The start is nothing, a circle `o`, a
 * cross `x` or an arrowhead `<`; the line is solid `--`, thick `==` or
 * dotted `-.`; the end is nothing (an open link), an arrowhead `>`, a
 * circle `o` or a cross `x`. An open link has no end symbol to close it and
 * takes one more dash or equals (`---`, `===`). A dotted link has no circle
 * or cross end in mermaid 13 (`-.o-` is a syntax error): it is open (`-.-`)
 * or arrowed (`-.->`). `~~~` is the invisible link.
 *
 * This table is generated from that rule because a hand-kept one fell
 * behind: 21 of the 40 combinations mermaid draws were not modelled (raw
 * lines, unselectable) and two (`<-.->`, `<==>`) were modelled with their
 * start arrowhead silently dropped. `tests/links.test.mjs` checks every
 * combination against the renderer.
 */
type LinkLine = "solid" | "thick" | "dotted";
const LINK_STARTS = ["", "o", "x", "<"] as const;
const LINK_ENDS = ["", ">", "o", "x"] as const;

/** The token for a line style with a start symbol and an end symbol. */
function linkTokenOf(line: LinkLine, start: string, end: string): string {
  if (line === "dotted") return `${start}-.${end === ">" ? "->" : "-"}`;
  const base = line === "thick" ? "==" : "--";
  const close = end === "" ? (line === "thick" ? "=" : "-") : end;
  return `${start}${base}${close}`;
}

const LINK_TOKENS: string[] = [
  "~~~",
  ...LINK_STARTS.flatMap((start) => LINK_ENDS.map((end) => linkTokenOf("solid", start, end))),
  ...LINK_STARTS.flatMap((start) => LINK_ENDS.map((end) => linkTokenOf("thick", start, end))),
  ...LINK_STARTS.flatMap((start) => (["", ">"] as const).map((end) => linkTokenOf("dotted", start, end))),
].sort((a, b) => b.length - a.length);
const LINK_RE = new RegExp(LINK_TOKENS.map((t) => escapeRe(t)).join("|"), "g");

/**
 * A verbatim line that mermaid might count as a link (it contains a run of
 * dashes or equals, a dotted-link start or the invisible link). Loose on
 * purpose: a false alarm only keeps `linkStyle` statements as written.
 */
const MIGHT_BE_A_LINK_RE = /(-{2,}|={2,}|-\.|~{3})/;

/**
 * Longer links (`----->`, `=====`, `-...->`) add ranks between the nodes.
 * Each extra dash/equals/dot is one more rank; the canonical token carries
 * the style, the count rides on the edge as `minLen`. A link is "long" one
 * character past its canonical form: `-->`, `==>` and `-.->` (arrowed) are
 * two dashes / equals / one dot, `---`, `===` and `-.-` (open) three / one
 * dot - so `--->` and `===>` are length 2, as in mermaid's length table.
 */
const LONG_LINK_RE = /(-{3,}>|-{4,}|={3,}>|={4,}|-\.{2,}->|-\.{2,}-)/g;

function shortenLinks(text: string): { text: string; extra: number[] } {
  const extra: number[] = [];
  const out = text.replace(LONG_LINK_RE, (tok) => {
    let core = tok;
    let tail = "";
    if (core.endsWith(">")) {
      tail = ">";
      core = core.slice(0, -1);
    }
    if (core[0] === "=") {
      extra.push(core.length - (tail ? 2 : 3));
      return tail ? "==>" : "===";
    }
    if (core.startsWith("-.")) {
      const dots = (core.match(/\./g) ?? []).length;
      extra.push(Math.max(0, dots - 1));
      return "-." + (tail ? "->" : "-");
    }
    extra.push(core.length - (tail ? 2 : 3));
    return tail ? "-->" : "---";
  });
  return { text: out, extra };
}

/** The canonical link token for an edge model, with its extra length. */
function linkTokenWithLength(e: {
  head: FcHead;
  headStart: boolean;
  headStartSym: "o" | "x" | null;
  line: FcLine;
  invisible: boolean;
  minLen?: number;
}): string {
  const base = edgeToken(e);
  const extra = Math.max(0, (e.minLen ?? 1) - 1);
  if (extra === 0) return base;
  // A start arrowhead (`<-->`) wraps the lengthened token.
  if (base.startsWith("<")) {
    return `<${linkTokenWithLength({ ...e, headStart: false, minLen: e.minLen })}`;
  }
  // An open solid link grows its run of dashes (three in the canonical form),
  // keeping a start-side circle/cross (a start arrowhead took the `<` branch).
  if (e.line === "solid" && e.head === "open") {
    const start = e.headStart && e.headStartSym ? e.headStartSym : "";
    return `${start}${"-".repeat(3 + extra)}`;
  }
  if (e.line === "thick") return base.replace("==", "=".repeat(2 + extra));
  if (e.line === "dotted") return base.replace("-.", "-." + ".".repeat(extra));
  return base.replace("--", "-".repeat(2 + extra));
}

interface LinkProps {
  head: FcHead;
  headStart: boolean;
  headStartSym: "o" | "x" | null;
  line: FcLine;
  invisible: boolean;
}

export function tokenProps(token: string): LinkProps {
  if (token === "~~~") {
    return {
      head: "open",
      headStart: false,
      headStartSym: null,
      line: "solid",
      invisible: true,
    };
  }
  // `<start><line><end>`: the first symbol is the start head, the last the
  // end head, and the style is in the body (`==` thick, a dot dotted).
  let line: FcLine = "solid";
  if (token.includes("==")) line = "thick";
  else if (token.includes(".")) line = "dotted";

  const start = token[0];
  const headStart = start === "<" || start === "o" || start === "x";
  const headStartSym: "o" | "x" | null = start === "o" ? "o" : start === "x" ? "x" : null;
  let head: FcHead = "open";
  const end = token[token.length - 1];
  if (end === ">") head = "arrow";
  else if (end === "o") head = "circle";
  else if (end === "x") head = "cross";
  return { head, headStart, headStartSym, line, invisible: false };
}

/**
 * Whether mermaid 13 has a token for a line style with these ends: a dotted
 * link has no circle or cross end (and `~~~` aside, neither has an
 * invisible variant of its own).
 */
export function headAllowedForLine(line: FcLine, head: FcHead): boolean {
  return line !== "dotted" || head === "arrow" || head === "open";
}

/** The canonical link token for an edge model. */
export function edgeToken(e: {
  head: FcHead;
  headStart: boolean;
  headStartSym: "o" | "x" | null;
  line: FcLine;
  invisible: boolean;
}): string {
  if (e.invisible) return "~~~";
  // No start symbol means an arrowhead there (`<-->`); a dotted link cannot
  // carry a circle or cross end, so it falls back to an arrowhead.
  const start = e.headStart ? e.headStartSym ?? "<" : "";
  const endSym = e.head === "circle" ? "o" : e.head === "cross" ? "x" : "";
  const arrow = e.head === "arrow" || !headAllowedForLine(e.line, e.head);
  if (e.line === "dotted") return `${start}-.${arrow ? "->" : "-"}`;
  const base = e.line === "thick" ? "==" : "--";
  // An open link (`A --- B`) has no end symbol to close it, so it takes a
  // third dash; with an arrowhead or a circle/cross the two suffice.
  const close = arrow ? ">" : e.head === "open" ? (e.line === "thick" ? "=" : "-") : endSym;
  return `${start}${base}${close}`;
}

interface LinkMatch {
  token: string;
  start: number;
  end: number;
}

function findLinks(line: string): LinkMatch[] {
  LINK_RE.lastIndex = 0;
  const out: LinkMatch[] = [];
  let m: RegExpExecArray | null;
  while ((m = LINK_RE.exec(line)) !== null) {
    out.push({ token: m[0], start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Split a leading `|label|` off a segment; returns [labelOrNull, rest]. */
function peelLabel(seg: string): [string | null, string] {
  const t = seg.trimStart();
  if (t.startsWith("|")) {
    const end = t.indexOf("|", 1);
    if (end > 0) {
      return [unquote(t.slice(1, end)), t.slice(end + 1).trimStart()];
    }
  }
  return [null, seg];
}

export interface FlowchartParse {
  model: FlowchartModel;
  direction: string;
}

interface Ctx {
  nodes: Map<string, FcNode>;
  nodeOrder: string[];
  groupStack: FcGroup[];
  /** Every subgraph id seen so far: an edge may start or end at a
   *  subgraph (`sg1 --> A`) without that id becoming a node. */
  groupIds: Set<string>;
}

function ensureNode(
  ctx: Ctx,
  id: string,
  n: number,
  def?: { shape: FcShape; label: string },
): FcNode {
  const existing = ctx.nodes.get(id);
  if (existing) {
    if (def) {
      existing.label = def.label;
      existing.shape = def.shape;
    }
    return existing;
  }
  const node: FcNode = {
    id,
    label: def ? def.label : id,
    shape: def ? def.shape : "square",
    group:
      ctx.groupStack.length > 0
        ? (ctx.groupStack[ctx.groupStack.length - 1]?.id ?? null)
        : null,
    classes: [],
    styleText: null,
    pin: null,
    srcLine: n,
  };
  ctx.nodes.set(id, node);
  ctx.nodeOrder.push(id);
  return node;
}

export function parseFlowchart(
  lines: BodyLine[],
): FlowchartParse | { error: ParseError } {
  const ctx: Ctx = { nodes: new Map(), nodeOrder: [], groupStack: [], groupIds: new Set() };
  const edges: FcEdge[] = [];
  const groups: FcGroup[] = [];
  const classDefs: StyleDef[] = [];
  const extras: string[] = [];
  let defaultLinkStyle: string | null = null;
  // `linkStyle <numbers | default> <styles>`: resolved onto the edges once
  // the document is parsed - its numbers count mermaid's links, which is
  // the engine's edge order as long as every link is modelled.
  const linkStyles: { raw: string; indexes: number[] | "default"; style: string }[] = [];
  let direction = "TD";
  let edgeCounter = 0;
  let sgCounter = 0;
  let headerSeen = false;
  // Embedded diagram block (v13 `mermaid <id>[..] {`): captured verbatim so
  // inner diagram syntax never corrupts the host model.
  let embeddedLines: string[] | null = null;
  let embeddedDepth = 0;

  const addEdge = (
    from: string,
    to: string,
    props: LinkProps,
    label: string | null,
    n: number,
    minLen = 1,
  ): void => {
    edgeCounter += 1;
    edges.push({
      id: `E${edgeCounter}`,
      from,
      to,
      label,
      head: props.head,
      // a start head exists for every line style (`o-.->`, `<==>`, `x---`)
      headStart: props.headStart,
      headStartSym: props.headStart ? props.headStartSym : null,
      line: props.line,
      invisible: props.invisible,
      styleText: null,
      minLen,
      srcLine: n,
    });
  };

  for (const line of lines) {
    if (line.text === null) {
      // Full-line comments are kept verbatim (moved to the end), so a
      // visual edit never silently deletes the author's notes.
      extras.push(line.raw);
      continue;
    }
    const raw = line.text;
    const t = raw.trim();
    if (t.length === 0) continue;
    const n = line.n;

    if (!headerSeen) {
      const m = /^(flowchart(?:-elk)?|graph)\s*(\S+)?\s*$/.exec(t);
      headerSeen = true;
      if (m) {
        if (m[2] && FC_DIRECTIONS.has(m[2])) direction = m[2];
        continue;
      }
    }

    // Embedded diagram block (v13): capture verbatim until braces close.
    if (embeddedLines !== null) {
      embeddedLines.push(raw);
      if (/\{\s*$/.test(t)) embeddedDepth += 1;
      if (t.startsWith("}")) {
        embeddedDepth -= 1;
        if (embeddedDepth <= 0) {
          extras.push(embeddedLines.join("\n"));
          embeddedLines = null;
          embeddedDepth = 0;
        }
      }
      continue;
    }
    if (/^mermaid\s+\S.*\{\s*$/.test(t)) {
      embeddedLines = [raw];
      embeddedDepth = 1;
      continue;
    }

    if (t === "end") {
      ctx.groupStack.pop();
      continue;
    }

    if (/^subgraph\b/.test(t)) {
      const rest = t.slice("subgraph".length).trim();
      let id: string;
      let label: string;
      const bracket = /^\[([^[\]]*)\]$/.exec(rest);
      const pair = new RegExp(`^(${ID_SOURCE})\\s*\\[([^[]*)\\]$`, "u").exec(rest);
      if (pair) {
        id = pair[1] ?? "";
        label = unquote((pair[2] ?? "").trim());
      } else if (bracket) {
        sgCounter += 1;
        id = `sg${sgCounter}`;
        label = unquote((bracket[1] ?? "").trim());
      } else if (rest.length > 0) {
        id = rest;
        label = rest;
      } else {
        sgCounter += 1;
        id = `sg${sgCounter}`;
        label = id;
      }
      const parent =
        ctx.groupStack.length > 0
          ? (ctx.groupStack[ctx.groupStack.length - 1]?.id ?? null)
          : null;
      const group: FcGroup = { id, label, direction: null, parent, srcLine: n };
      groups.push(group);
      ctx.groupIds.add(id);
      // An edge written before the subgraph (`A --> sg1`) created a node
      // under the subgraph's id: it is the subgraph, not a node.
      if (ctx.nodes.delete(id)) ctx.nodeOrder = ctx.nodeOrder.filter((x) => x !== id);
      ctx.groupStack.push(group);
      continue;
    }

    const dirMatch = /^direction\s+(\S+)\s*$/.exec(t);
    if (dirMatch) {
      if (ctx.groupStack.length > 0) {
        const top = ctx.groupStack[ctx.groupStack.length - 1];
        if (top) top.direction = dirMatch[1] ?? null;
      } else if (FC_DIRECTIONS.has(dirMatch[1] ?? "")) {
        direction = dirMatch[1] ?? "TD";
      }
      continue;
    }

    const classDefMatch = /^classDef\s+(\S+)\s+(.+)$/.exec(t);
    if (classDefMatch) {
      classDefs.push({
        name: classDefMatch[1] ?? "",
        styleText: (classDefMatch[2] ?? "").trim(),
        srcLine: n,
      });
      continue;
    }
    const classMatch = /^class\s+(.+?)\s+(\S+)\s*$/.exec(t);
    if (classMatch) {
      const className = classMatch[2] ?? "";
      for (const id of (classMatch[1] ?? "").split(",").map((s) => s.trim())) {
        const node = ctx.nodes.get(id);
        // one push per statement and per `:::cls`: mermaid counts the
        // applications (`rect:::x` + `class rect x` draws `x x`)
        if (node) node.classes.push(className);
      }
      continue;
    }
    const styleMatch = /^style\s+(\S+)\s+(.+)$/.exec(t);
    if (styleMatch) {
      const node = ctx.nodes.get(styleMatch[1] ?? "");
      if (node) node.styleText = (styleMatch[2] ?? "").trim();
      else extras.push(raw);
      continue;
    }

    const linkStyleMatch = /^linkStyle\s+(default|[\d\s,]+?)\s+(.+)$/.exec(t);
    if (linkStyleMatch) {
      const target = (linkStyleMatch[1] ?? "").trim();
      linkStyles.push({
        raw,
        indexes:
          target === "default"
            ? "default"
            : target.split(",").map((s) => parseInt(s.trim(), 10)).filter((x) => Number.isFinite(x)),
        style: (linkStyleMatch[2] ?? "").trim(),
      });
      continue;
    }

    // Inline-label edge forms: `B -- Yes --> C[Do it]`, `A-. text .->B`,
    // `A== text ==>B`, and the same with an open link (`B -- Yes --- C`,
    // `A-. text .- B`, `A== text === B`). They run on the length-shortened
    // line, so `B -- Yes ----> C` is a length-2 link with a label; a dotted
    // link's extra length sits on its closing dots (`A -. text ..-> B`).
    //
    // Each form is anchored on an EXACT token - two dashes, three dashes,
    // `-.`, `==`, by lookaround - so that a chain of open links
    // (`A --- B --- C`) is never read as one link labelled "B": the label
    // may also not start with '>'/'-'/'.'/'='.
    const DASH2 = "(?<!-)--(?!-)";
    const DASH3 = "(?<!-)---(?!-)";
    const DOTTED_START = "(?<![.-])-\\.(?![.-])";
    const EQ2 = "(?<!=)==(?![=>])";
    // group numbers inside the match (a dotted form also captures its closing dots)
    const inlineForms: Array<{
      re: RegExp;
      token: string;
      labelAt: number;
      tgtAt: number;
      dotsAt?: number;
    }> = [
      {
        re: new RegExp(`^(.+?)\\s*${DOTTED_START}\\s*([^|>\\-.][^|]*?)\\s*(?<!\\.)(\\.{1,})->\\s*(.+)$`, "u"),
        token: "-.->",
        labelAt: 2,
        tgtAt: 4,
        dotsAt: 3,
      },
      {
        re: new RegExp(`^(.+?)\\s*${DOTTED_START}\\s*([^|>\\-.][^|]*?)\\s*(?<!\\.)(\\.{1,})-(?![->])\\s*(.+)$`, "u"),
        token: "-.-",
        labelAt: 2,
        tgtAt: 4,
        dotsAt: 3,
      },
      { re: new RegExp(`^(.+?)\\s*${EQ2}\\s*([^|>\\-=][^|]*?)\\s*(?<!=)==>\\s*(.+)$`, "u"), token: "==>", labelAt: 2, tgtAt: 3 },
      { re: new RegExp(`^(.+?)\\s*${EQ2}\\s*([^|>\\-=][^|]*?)\\s*(?<!=)===(?!=)\\s*(.+)$`, "u"), token: "===", labelAt: 2, tgtAt: 3 },
      { re: new RegExp(`^(.+?)\\s*${DASH2}\\s*([^|>\\-.][^|]*?)\\s*${DASH3}\\s*(.+)$`, "u"), token: "---", labelAt: 2, tgtAt: 3 },
      { re: new RegExp(`^(.+?)\\s*${DASH2}\\s*([^|>\\-.][^|]*?)\\s*(?<!-)-->\\s*(.+)$`, "u"), token: "-->", labelAt: 2, tgtAt: 3 },
    ];
    const shortenedInline = shortenLinks(t);
    let inline: { src: string; label: string; tgt: string; token: string; minLen: number } | null = null;
    for (const form of inlineForms) {
      const m = form.re.exec(shortenedInline.text);
      if (m) {
        inline = {
          src: m[1] ?? "",
          label: (m[form.labelAt] ?? "").trim(),
          tgt: m[form.tgtAt] ?? "",
          token: form.token,
          // a dotted link's length is its closing dots; the others were
          // shortened, and the shortening counted the extra length
          minLen: form.dotsAt !== undefined ? (m[form.dotsAt] ?? ".").length : 1 + (shortenedInline.extra[0] ?? 0),
        };
        break;
      }
    }
    if (inline) {
      const props = tokenProps(inline.token);
      const srcDef = parseNodeDef(inline.src);
      const tgtDef = parseNodeDef(inline.tgt);
      const a = srcDef
        ? ensureNode(ctx, srcDef.id, n, { shape: srcDef.shape, label: srcDef.label })
        : ID_RE.test(inline.src.trim())
          ? ensureNode(ctx, inline.src.trim(), n)
          : null;
      const b = tgtDef
        ? ensureNode(ctx, tgtDef.id, n, { shape: tgtDef.shape, label: tgtDef.label })
        : ID_RE.test(inline.tgt.trim())
          ? ensureNode(ctx, inline.tgt.trim(), n)
          : null;
      if (a && b) {
        addEdge(a.id, b.id, props, inline.label, n, inline.minLen);
        continue;
      }
    }

    const edgeResult = parseEdgeLine(t, n, ctx, addEdge);
    if (edgeResult === "edge") continue;

    // Standalone node definition line (e.g. `A[Start]`).
    const defOnly = parseNodeDef(t);
    if (defOnly) {
      ensureNode(ctx, defOnly.id, n, { shape: defOnly.shape, label: defOnly.label });
      continue;
    }

    // Node metadata line (e.g. `A@{ shape: diamond, x: 40, y: 120 }`).
    const metaOnly = parseNodeMeta(t);
    if (metaOnly) {
      const node = ensureNode(ctx, metaOnly.id, n);
      if (metaOnly.shape) node.shape = metaOnly.shape;
      if (metaOnly.label !== null) node.label = metaOnly.label;
      if (metaOnly.pin) node.pin = metaOnly.pin;
      continue;
    }

    // A class attached to a node on a line of its own (`A:::someclass`,
    // `A[Label]:::someclass`): no link on the line, the node gets the class.
    if (t.includes(":::") && resolveIdPart(t, ctx, n) !== null) continue;

    // Bare id line: defines a square node.
    if (ID_RE.test(t)) {
      ensureNode(ctx, t, n);
      continue;
    }

    extras.push(raw);
  }

  // `linkStyle 3 ...` styles the fourth link in mermaid's numbering, which
  // is the engine's edge order (tests/links.test.mjs) as long as every
  // link of the document is modelled. A verbatim line that might be a
  // link would shift that count, so then the statements stay as written
  // (comments are ignored by mermaid and cannot shift anything).
  if (extras.some((l) => !l.trimStart().startsWith("%%") && MIGHT_BE_A_LINK_RE.test(l))) {
    for (const ls of linkStyles) extras.push(ls.raw);
  } else {
    for (const ls of linkStyles) {
      if (ls.indexes === "default") defaultLinkStyle = ls.style;
      else for (const i of ls.indexes) {
        const edge = edges[i];
        if (edge) edge.styleText = ls.style;
      }
    }
  }

  return {
    direction,
    model: {
      kind: "flowchart",
      direction,
      nodes: ctx.nodeOrder.map((id) => ctx.nodes.get(id) as FcNode),
      edges,
      groups,
      classDefs,
      defaultLinkStyle,
      extras,
    },
  };
}

type EdgeParseResult = "edge" | "no";

/**
 * One id of a link end (or of a line of its own): `id`, `id[Label]`,
 * `id@{ ... }` metadata, with a class attached through mermaid's `:::`
 * operator (`id:::class`, `id[Label]:::class`), or a subgraph id. A node
 * that is new gets defined; a subgraph stays a group. Null when the text is
 * none of these.
 */
function resolveIdPart(pieceT: string, ctx: Ctx, n: number): string | null {
  if (pieceT.length === 0) return null;
  // A node defined by metadata (`b@{ shape: doc, label: "x" }`) may sit at
  // either end of an edge.
  const meta = parseNodeMeta(pieceT);
  if (meta) {
    const node = ensureNode(ctx, meta.id, n);
    if (meta.shape) node.shape = meta.shape;
    if (meta.label !== null) node.label = meta.label;
    if (meta.pin) node.pin = meta.pin;
    return meta.id;
  }
  // A class attaches to the node through mermaid's `:::` operator - THREE
  // colons, then one class name (chaining `:::a:::b` is a syntax error in
  // mermaid 13). The part before it must not itself end in a colon.
  const clsMatch = new RegExp(`^(.*?[^:\\s])\\s*(?::{3}([\\w-]+))$`, "u").exec(pieceT);
  const bare = clsMatch ? (clsMatch[1] ?? "").trim() : pieceT;
  const classes = clsMatch ? [(clsMatch[2] ?? "")] : [];
  const attach = (node: FcNode): void => {
    // one push per `:::cls` occurrence: mermaid counts the applications
    for (const c of classes) node.classes.push(c);
  };
  const def = parseNodeDef(bare);
  if (def) {
    attach(ensureNode(ctx, def.id, n, { shape: def.shape, label: def.label }));
    return def.id;
  }
  if (ctx.groupIds.has(bare)) {
    // A subgraph as an edge end: no node for it.
    return bare;
  }
  if (ID_RE.test(bare)) {
    attach(ensureNode(ctx, bare, n));
    return bare;
  }
  return null;
}

function parseEdgeLine(
  t: string,
  n: number,
  ctx: Ctx,
  addEdge: (
    from: string,
    to: string,
    props: LinkProps,
    label: string | null,
    n: number,
    minLen?: number,
  ) => void,
): EdgeParseResult {
  // Longer links (`----->`) are shortened to their canonical token first;
  // the extra length of link i rides on its edges as `minLen`.
  const shortened = shortenLinks(t);
  const links = findLinks(shortened.text);
  if (links.length === 0) return "no";

  const resolvePart = (
    seg: string,
    allowMulti: boolean,
  ): { ids: string[] } | null => {
    const rest = peelLabel(seg)[1];
    const ids: string[] = [];
    for (const piece of rest.split("&")) {
      const id = resolveIdPart(piece.trim(), ctx, n);
      if (id === null) return null;
      ids.push(id);
    }
    if (!allowMulti && ids.length !== 1) return null;
    return { ids };
  };

  // parts[i] holds the ids between link i-1 and link i; each part after the
  // first may carry the incoming edge's |label| prefix. A part between two
  // links may name several ids (`a --> b & c--> d`): each is a target of
  // the link before it and a source of the one after, as in mermaid.
  const src = shortened.text;
  const parts: { ids: string[]; label: string | null }[] = [];
  const pre = resolvePart(src.slice(0, links[0]?.start ?? 0), true);
  if (!pre) return "no";
  parts.push({ ids: pre.ids, label: null });

  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    if (!link) continue;
    const gapEnd = i + 1 < links.length ? (links[i + 1]?.start ?? src.length) : src.length;
    const gap = src.slice(link.end, gapEnd);
    const [label, rest] = peelLabel(gap);
    const resolved = resolvePart(rest, true);
    if (!resolved) return "no";
    parts.push({ ids: resolved.ids, label });
  }

  for (let i = 0; i < links.length; i++) {
    const srcPart = parts[i];
    const tgt = parts[i + 1];
    if (!srcPart || !tgt) continue;
    const props = tokenProps(links[i]?.token ?? "-->");
    const minLen = 1 + (shortened.extra[i] ?? 0);
    for (const from of srcPart.ids) {
      for (const to of tgt.ids) {
        addEdge(from, to, props, tgt.label, n, minLen);
      }
    }
  }
  return "edge";
}

export function serializeFlowchart(m: FlowchartModel): string[] {
  const out: string[] = [`flowchart ${m.direction}`];

  // Named shapes use the metadata syntax; a pin rides in the same
  // `@{ ... }` statement (one metadata line per node).
  const metaDef = (node: FcNode): string => {
    const label = `"${node.label.replace(/"/g, "#quot;")}"`;
    const pin =
      node.pin ? `, x: ${Math.round(node.pin.x)}, y: ${Math.round(node.pin.y)}` : "";
    const short = isNamedShape(node.shape) ? namedShapeName(node.shape) : metaShapeName(node.shape);
    return `${node.id}@{ shape: ${short}, label: ${label}${pin} }`;
  };

  const nodeDef = (node: FcNode): string => {
    // Text Block and the named shapes only exist in the metadata syntax
    // (`id "label"` is not valid mermaid).
    if (node.shape === "text" || isNamedShape(node.shape)) return metaDef(node);
    const { open, close } = shapeWrappers(node.shape);
    return `${node.id}${open}${quoteShapeLabel(node.label)}${close}`;
  };

  // Emit defs and subgraph blocks in MODEL ORDER, so round-trips are stable:
  // a group block opens when its first member is reached and closes as soon
  // as the walk leaves it.
  const findGroup = (id: string | null): FcGroup | null =>
    id ? (m.groups.find((g) => g.id === id) ?? null) : null;
  const chainOf = (group: FcGroup | null): FcGroup[] => {
    const chain: FcGroup[] = [];
    let g = group;
    while (g) {
      chain.unshift(g);
      g = findGroup(g.parent);
    }
    return chain;
  };
  const emittedGroups = new Set<string>();
  const openGroups: FcGroup[] = [];

  for (const node of m.nodes) {
    const target = findGroup(node.group);
    const chain = chainOf(target);
    while (
      openGroups.length > 0 &&
      !chain.includes(openGroups[openGroups.length - 1] as FcGroup)
    ) {
      openGroups.pop();
      out.push(`${"  ".repeat(openGroups.length)}end`);
    }
    for (const g of chain) {
      if (!emittedGroups.has(g.id)) {
        emittedGroups.add(g.id);
        openGroups.push(g);
        const indent = "  ".repeat(openGroups.length - 1);
        if (g.label && g.label !== g.id) {
          out.push(`${indent}subgraph ${g.id} [${quoteShapeLabel(g.label)}]`);
        } else {
          out.push(`${indent}subgraph ${g.id}`);
        }
        if (g.direction) {
          out.push(`${"  ".repeat(openGroups.length)}direction ${g.direction}`);
        }
      }
    }
    out.push(`${"  ".repeat(openGroups.length)}${nodeDef(node)}`);
    // Metadata-defined nodes carry their pin inside the same statement.
    if (node.pin && node.shape !== "text" && !isNamedShape(node.shape)) {
      out.push(
        `${"  ".repeat(openGroups.length)}${node.id}@{ x: ${Math.round(node.pin.x)}, y: ${Math.round(node.pin.y)} }`,
      );
    }
  }
  while (openGroups.length > 0) {
    openGroups.pop();
    out.push(`${"  ".repeat(openGroups.length)}end`);
  }
  // Groups without member nodes still render; emit them after the walk.
  for (const g of m.groups) {
    if (!emittedGroups.has(g.id)) {
      emittedGroups.add(g.id);
      if (g.label && g.label !== g.id) {
        out.push(`subgraph ${g.id} [${quoteShapeLabel(g.label)}]`);
      } else {
        out.push(`subgraph ${g.id}`);
      }
      if (g.direction) out.push(`  direction ${g.direction}`);
      out.push("end");
    }
  }

  for (const edge of m.edges) {
    const token = linkTokenWithLength(edge);
    if (edge.label !== null && edge.label.length > 0) {
      out.push(`${edge.from} ${token}${edgeLabelText(edge.label)} ${edge.to}`);
    } else {
      out.push(`${edge.from} ${token} ${edge.to}`);
    }
  }

  for (const def of m.classDefs) {
    out.push(`classDef ${def.name} ${def.styleText}`);
  }
  // Canonical, order-independent emission: one `class` statement per class
  // application (mermaid counts them - `rect:::x` + `class rect x` draws
  // `x x`), in each node's application order so the class attribute comes
  // out identical. Styles follow by sorted node id: the text is stable no
  // matter which order nodes were first seen in.
  for (const node of m.nodes) {
    for (const cls of node.classes) {
      out.push(`class ${node.id} ${cls}`);
    }
  }
  for (const node of [...m.nodes].sort((a, b) => a.id.localeCompare(b.id))) {
    if (node.styleText) out.push(`style ${node.id} ${node.styleText}`);
  }
  // Link styles last: each statement names its link by mermaid's number,
  // which is the edge's position above.
  if (m.defaultLinkStyle) out.push(`linkStyle default ${m.defaultLinkStyle}`);
  m.edges.forEach((edge, i) => {
    if (edge.styleText) out.push(`linkStyle ${i} ${edge.styleText}`);
  });
  for (const extra of m.extras) out.push(extra);
  return out;
}

export { isPlainId };
