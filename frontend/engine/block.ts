// Block diagram parser + serializer.
//
// mermaid 13's grammar (its own block parser and lexer are the reference):
//   block-beta | block           the header (also an anonymous composite)
//   columns <n> | columns auto   the level's grid (the last one wins)
//   space | space:<n>            empty cells
//   block:id["label"]:span ... end     a composite (its header may
//                                          also take edges)
//   <id>["label"]:<span>         a block; the wrappers are mermaid's shape
//                                grammar ([" "] , (" "), (( " )), ... ) and
//                                the label is always quoted (its quotes are
//                                grammar, not text)
//   <chain>                      a first mention and the links after it:
//                                a --> b --> c is one statement
//   classDef <name> <styles> | class <ids> <name> | style <ids> <styles>
//
// Facts the layout probes settled (stock mermaid 13.0.0 is the oracle):
//   - LINE BREAKS ARE NOT ROWS. The lexer treats them as blanks (`NL` never
//     fires): blocks fill the grid in DECLARATION order and wrap at
//     `columns n` (absent or `auto` = one row). Statements may share a line
//     (`space:2 a b`) or span lines (`block` … `end`) - so the serializer
//     writes one statement per line and the drawing is unchanged.
//   - A repeat of an id MERGES into its block (a later type or label wins)
//     and takes no grid cell; the statements are kept as written rather
//     than resolved into blocks - see BlockStmt.
//   - Keywords fire on mermaid's own boundaries: `class`/`style`/
//     `classDef`/`accTitle`/`accDescr` only before blanks (so `class["x"]`
//     is a BLOCK named `class`), `columns` only with `auto`/digits (bare
//     `columns` is a block), `space`/`end`/`block`/`linkStyle`/
//     `interpolate`/`default` on a word boundary. A keyword line that is
//     not its statement is kept as written.
//   - A line with an inline comment (`%%` - mermaid cuts it before lexing)
//     is kept as written (the gantt convention).
//   - Labels may not hold `"` (a quote ends the string) and a label is
//     written hard against its opener: rename refuses unrepresentable text.

import type { BodyLine } from "./text";
import type {
  BlockLabel,
  BlockMention,
  BlockModel,
  BlockStmt,
  ParseError,
} from "./types";

export interface BlockParse {
  model: BlockModel;
}

/** mermaid's `NodeId` token: `[^\(\[\n\-\)\{\}\s\<\>:=]+`. */
const ID_CHAR = /[^\s()[\]{}<>:=\-\n]/u;
const RE_COLUMNS = /^columns\s+(auto|\d+)\s*$/i;
const RE_SPACE = /^space(?::(\d+))?$/i;
const RE_CLASS_DEF = /^classDef\s+(\w+)\s+(.*)$/i;
// mermaid's class id list is comma-TIGHT: `a , b` does not split (it makes
// `a` carry the rest as class names), so anything else is kept as written
const RE_CLASS = /^class\s+(\w+(?:,\w+)*)\s+(\w+)$/i;
const RE_STYLE = /^style\s+(\w+(?:,\w+)*)\s+(.+)$/i;
const RE_ANON = /^block$/i;
const RE_HEADER = /^(block-beta|block)$/i;

/** The shape openers, in mermaid's rule order (longest first where one is
 *  the prefix of another). */
const OPENERS = ["-)", "(-", "))", ")", "(((", "((", "{{", "{", ">", "([", "(", "[[", "[|", "[(", "[\\", "[/", "["];
const CLOSERS = ["(((", ")))", "))", "}}", "}", "(-", "-)", "((", "]]", "(", "])", "\\]", "/]", ")]", ")", "]>", "]"];

function readId(t: string): { id: string; rest: string } | null {
  let i = 0;
  while (i < t.length && ID_CHAR.test(t.charAt(i))) i += 1;
  return i > 0 ? { id: t.slice(0, i), rest: t.slice(i) } : null;
}

/**
 * The block shapes under mermaid's own names (the Shape names of the v13
 * shape table, `engine/shapes.ts`; the block docs call some of them by
 * their classic names). `open` and `close` are the wrapper's grammar -
 * the label's quotes come from the label itself. A block arrow takes its
 * directions (`<[" "]>(down)`); nothing else does.
 */
export const BLOCK_SHAPES: ReadonlyArray<{
  name: string;
  hint: string;
  open: string;
  close: string;
  dirs?: boolean;
}> = [
  { name: "Rectangle", hint: "Process", open: "[", close: "]" },
  { name: "Rounded Rectangle", hint: "Event", open: "(", close: ")" },
  { name: "Stadium", hint: "Start / end", open: "([", close: "])" },
  { name: "Framed Rectangle", hint: "Subprocess", open: "[[", close: "]]" },
  { name: "Cylinder", hint: "Database", open: "[(", close: ")]" },
  { name: "Circle", hint: "Start", open: "((", close: "))" },
  { name: "Double Circle", hint: "Stop", open: "(((", close: ")))" },
  { name: "Diamond", hint: "Decision", open: "{", close: "}" },
  { name: "Hexagon", hint: "Prepare", open: "{{", close: "}}" },
  { name: "Flag", hint: "Tag", open: ">", close: "]" },
  { name: "Bang", hint: "Alert", open: "))", close: "((" },
  { name: "Cloud", hint: "Cloud", open: ")", close: "(" },
  { name: "Lean Right", hint: "Input", open: "[/", close: "/]" },
  { name: "Lean Left", hint: "Output", open: "[\\", close: "\\]" },
  { name: "Trapezoid Base Bottom", hint: "Priority", open: "[/", close: "\\]" },
  { name: "Trapezoid Base Top", hint: "Manual", open: "[\\", close: "/]" },
  { name: "Block Arrow", hint: "Flow", open: "<[", close: "]>", dirs: true },
];

/** Every statement of a block diagram, composites' items included. */
export function blockStatements(items: BlockModel["items"]): BlockStmt[] {
  return items.flatMap((s) => (s.kind === "composite" ? [s, ...blockStatements(s.items)] : [s]));
}

/**
 * The mention that draws the block. mermaid merges the mentions of an id
 * and a LATER explicit label wins - but a bare mention's text is the id,
 * which never replaces a label. So the drawing shows the last explicit
 * label; without one, the first mention is the block's declaration.
 */
export function blockMentionOf(m: BlockModel, id: string): BlockMention | null {
  let first: BlockMention | null = null;
  let draws: BlockMention | null = null;
  for (const s of blockStatements(m.items)) {
    if (s.kind !== "chain") continue;
    for (const node of [s.first, ...s.links.map((l) => l.node)]) {
      if (node.id !== id) continue;
      if (!first) first = node;
      if (node.label && node.label.text !== id) draws = node;
    }
  }
  return draws ?? first;
}

/**
 * Where a key lives: a block id resolves to the statement that DECLARES it
 * (its first mention - the cell it takes), a `cN`/`spN` key to its own
 * statement. The parent list is what a move edits.
 */
export function blockStatementOf(
  m: BlockModel,
  key: string,
): { stmt: BlockStmt; parent: BlockModel["items"] } | null {
  const find = (items: BlockModel["items"]): { stmt: BlockStmt; parent: BlockModel["items"] } | null => {
    for (const s of items) {
      if (s.kind === "composite") {
        if (s.key === key) return { stmt: s, parent: items };
        const inner = find(s.items);
        if (inner) return inner;
        continue;
      }
      if (s.kind !== "chain") {
        if ("key" in s && s.key === key) return { stmt: s, parent: items };
        continue;
      }
      // a block id: the statement of its FIRST mention (document order)
      for (const node of [s.first, ...s.links.map((l) => l.node)]) {
        if (node.id === key) return { stmt: s, parent: items };
      }
    }
    return null;
  };
  return find(m.items);
}

/** The edge a key names (`eN`), or null. */
export function blockLinkOf(m: BlockModel, key: string): {
  link: NonNullable<BlockStmt & { kind: "chain" }>["links"][number];
  chain: BlockStmt & { kind: "chain" };
} | null {
  for (const s of blockStatements(m.items)) {
    if (s.kind !== "chain") continue;
    const link = s.links.find((l) => l.key === key);
    if (link) return { link, chain: s };
  }
  return null;
}

/** A quoted label (`"text"`, `` "`md`" ``); the quotes are grammar. */
function readQuoted(t: string): { label: BlockLabel; rest: string } | null {
  if (!t.startsWith('"')) return null;
  const md = t.startsWith('"`');
  const close = md ? '`"' : '"';
  const at = t.indexOf(close, md ? 2 : 1);
  if (at < 0) return null;
  return {
    label: { text: t.slice(md ? 2 : 1, at), md },
    rest: t.slice(at + close.length),
  };
}

/** The `:span` a mention may carry after its shape. */
function finishMention(node: BlockMention, rest: string): { node: BlockMention; rest: string } {
  const span = /^\s*:\s*(\d+)/.exec(rest);
  if (span) {
    node.span = Number(span[1]);
    rest = rest.slice(span[0].length);
  }
  return { node, rest: rest.trimStart() };
}

/** One mention of a block: `id`, `id["Label"]:2`, `id("L")`, a block arrow
 *  `id<["L"]>(down)` ... */
function readMention(t: string): { node: BlockMention; rest: string } | null {
  const id = readId(t);
  if (!id) return null;
  const node: BlockMention = {
    id: id.id,
    wrapOpen: "",
    wrapClose: "",
    label: null,
    span: null,
    dirs: null,
  };
  let rest = id.rest;
  // a block arrow: `<["Label"]>(down)`
  if (rest.startsWith("<[")) {
    const quoted = readQuoted(rest.slice(2));
    if (!quoted || !quoted.rest.startsWith("]>")) return null;
    rest = quoted.rest.slice(2).trimStart();
    const dirs = /^\(([^)]*)\)/.exec(rest);
    if (!dirs) return null;
    node.wrapOpen = "<[";
    node.wrapClose = "]>";
    node.label = quoted.label;
    node.dirs = (dirs[1] ?? "").trim();
    rest = rest.slice(dirs[0].length);
    return finishMention(node, rest);
  }
  const opener = OPENERS.find((o) => rest.startsWith(o));
  if (opener) {
    const afterOpen = rest.slice(opener.length);
    const quoted = readQuoted(afterOpen);
    if (!quoted) return null;
    const closer = CLOSERS.find((c) => quoted.rest.startsWith(c));
    if (!closer) return null;
    node.wrapOpen = opener;
    node.wrapClose = closer;
    node.label = quoted.label;
    rest = quoted.rest.slice(closer.length);
  }
  return finishMention(node, rest);
}

/** A link as written: `-->`, `---`, `-.->`, `--o`, `<-->`, `==` ... */
function readLink(t: string): { link: string; rest: string } | null {
  const m = /^(<)?([-=.]+)([xo>])?/.exec(t);
  if (!m) return null;
  return { link: m[0], rest: t.slice(m[0].length).trimStart() };
}

type BlockChainLink = NonNullable<BlockStmt & { kind: "chain" }>["links"][number];

/** The statements one line holds: chains (`<mention> (<link> <mention>)*`)
 *  and `space` cells, juxtaposed with blanks. A line mermaid would not read
 *  this way returns null: the whole line is kept as written. */
function readChainLine(
  t: string,
): Array<{ chain?: { first: BlockMention; links: BlockChainLink[] }; span: number | null }> | null {
  const out: Array<{ chain?: { first: BlockMention; links: BlockChainLink[] }; span: number | null }> = [];
  let rest = t.trim();
  while (rest.length > 0) {
    // `space` / `space:n` juxtaposes with the rest of the line
    const space = /^(space)(?::(\d+))?/.exec(rest);
    if (space && (rest.length === space[0].length || /^[\s(]/.test(rest.slice(space[0].length)))) {
      out.push({ span: space[2] === undefined ? null : Number(space[2]) });
      rest = rest.slice(space[0].length).trimStart();
      continue;
    }
    const first = readMention(rest);
    if (!first) return null;
    const links: BlockChainLink[] = [];
    rest = first.rest;
    for (;;) {
      const link = readLink(rest);
      if (!link) break;
      const after = link.rest;
      const quoted = readQuoted(after);
      if (quoted) {
        // a labelled edge: `<start link> "label" <link>`
        const close = readLink(quoted.rest.trimStart());
        if (!close) return null;
        const next = readMention(close.rest);
        if (!next) return null;
        // a span goes only on a statement's FIRST block: mermaid rejects
        // it anywhere else (`a --> b:2`), so the line stays as written
        if (next.node.span !== null) return null;
        links.push({ key: "", startLink: link.link, label: quoted.label, link: close.link, node: next.node });
        rest = next.rest;
        continue;
      }
      const next = readMention(after);
      if (!next) return null;
      if (next.node.span !== null) return null;
      links.push({ key: "", startLink: null, label: null, link: link.link, node: next.node });
      rest = next.rest;
    }
    out.push({ chain: { first: first.node, links }, span: null });
    rest = rest.trimStart();
  }
  return out.length > 0 ? out : null;
}

export function parseBlock(lines: BodyLine[]): BlockParse | { error: ParseError } {
  const items: BlockStmt[] = [];
  let header = "block-beta";
  let chainCount = 0;
  let spaceCount = 0;
  let compositeCount = 0;
  let edgeCount = 0;
  const stack: Array<BlockStmt & { kind: "composite" }> = [];

  const sink = (): BlockStmt[] => (stack.length > 0 ? stack[stack.length - 1]!.items : items);

  for (const line of lines) {
    if (!line || line.text === null) continue;
    const n = line.n;
    const raw = (): void => {
      sink().push({ kind: "raw", text: line.text!.trimEnd(), srcLine: n });
    };
    // mermaid cuts an inline comment before lexing - and this engine keeps
    // comments, so a line that carries one is kept as written (the gantt
    // convention)
    if (line.text.includes("%%")) {
      raw();
      continue;
    }
    const t = line.text.trim();
    if (t.length === 0) continue;

    // the header (`block-beta` / `block`) is not a statement - but a later
    // bare `block` opens an anonymous composite
    if (items.length === 0 && stack.length === 0 && RE_HEADER.test(t)) {
      header = t.toLowerCase() === "block" ? "block" : "block-beta";
      continue;
    }

    if (/^end(?![\p{L}\p{N}_])/iu.test(t)) {
      if (!/^end$/i.test(t)) {
        raw();
        continue;
      }
      if (stack.length > 0) {
        stack[stack.length - 1]!.closed = true;
        stack.pop();
      } else raw();
      continue;
    }

    const columns = RE_COLUMNS.exec(t);
    if (columns) {
      sink().push({ kind: "columns", count: columns[1] ?? "", srcLine: n });
      continue;
    }
    // the `columns` keyword fired but the value is not its statement form
    if (/^columns\s+(auto|\d+)(?!\S)/i.test(t)) {
      raw();
      continue;
    }
    const space = RE_SPACE.exec(t);
    if (space) {
      spaceCount += 1;
      sink().push({
        kind: "space",
        key: `sp${spaceCount}`,
        span: space[1] === undefined ? null : Number(space[1]),
        srcLine: n,
      });
      continue;
    }
    const classDef = RE_CLASS_DEF.exec(t);
    if (classDef) {
      sink().push({ kind: "classDef", name: classDef[1] ?? "", styles: (classDef[2] ?? "").trim(), srcLine: n });
      continue;
    }
    const klass = RE_CLASS.exec(t);
    if (klass) {
      sink().push({
        kind: "class",
        ids: (klass[1] ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0),
        name: (klass[2] ?? "").trim(),
        srcLine: n,
      });
      continue;
    }
    const style = RE_STYLE.exec(t);
    if (style) {
      sink().push({
        kind: "style",
        ids: (style[1] ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0),
        styles: (style[2] ?? "").trim(),
        srcLine: n,
      });
      continue;
    }
    // a keyword that fired before blanks but is not one of the statements
    // above (`accTitle text`, `class a big extra`, ...) stays as written
    if (/^(classDef|class|style|accTitle|accDescr)\s/i.test(t)) {
      raw();
      continue;
    }
    // always-keyword words on mermaid's word boundary
    if (/^(linkStyle|interpolate|default)(?![\p{L}\p{N}_])/iu.test(t)) {
      raw();
      continue;
    }
    // bare keyword words (mermaid fires them at the end of the text too)
    if (/^(classDef|class|style|accTitle|accDescr)$/i.test(t)) {
      raw();
      continue;
    }

    // `block:id["label"]:span` opens a composite (its header may take
    // edges); a bare `block` opens an anonymous one
    if (/^block(?![\p{L}\p{N}_])/iu.test(t)) {
      const named = /^block:/i.exec(t);
      const parsed = named ? readMention(t.slice(named[0].length)) : RE_ANON.test(t) ? null : undefined;
      if (parsed === undefined || (named && !parsed)) {
        // a header mermaid would not read either (`block["x"]` ...): kept
        // as written
        raw();
        continue;
      }
      compositeCount += 1;
      const stmt: BlockStmt & { kind: "composite" } = {
        kind: "composite",
        key: `c${compositeCount}`,
        named: named !== null,
        id: parsed ? parsed.node.id : `id-${compositeCount}`,
        span: parsed?.node.span ?? null,
        label: parsed?.node.label ?? null,
        headerTail: parsed && parsed.rest.length > 0 ? parsed.rest.trim() : null,
        closed: false,
        items: [],
        srcLine: n,
      };
      sink().push(stmt);
      stack.push(stmt);
      continue;
    }

    // `space` juxtaposed with the rest of its line - but a line that starts
    // with the word and reads no cell first is a keyword error: as written
    const startsSpace = /^space(?![\p{L}\p{N}_])/iu.test(t);
    const parts = readChainLine(t);
    if (!parts || (startsSpace && parts[0]?.chain)) {
      raw();
      continue;
    }
    for (const part of parts) {
      // a `space` cell of the line, or one of its chains
      if (!part.chain) {
        spaceCount += 1;
        sink().push({ kind: "space", key: `sp${spaceCount}`, span: part.span, srcLine: n });
        continue;
      }
      chainCount += 1;
      for (const link of part.chain.links) {
        edgeCount += 1;
        link.key = `e${edgeCount}`;
      }
      sink().push({
        kind: "chain",
        key: `ch${chainCount}`,
        first: part.chain.first,
        links: part.chain.links,
        srcLine: n,
      });
    }
  }

  return { model: { kind: "block", header, items } };
}

function writeLabel(label: BlockLabel): string {
  return label.md ? `"\`${label.text}\`"` : `"${label.text}"`;
}

function writeMention(node: BlockMention): string {
  const shape = node.wrapOpen
    ? `${node.wrapOpen}${node.label ? writeLabel(node.label) : ""}${node.wrapClose}`
    : "";
  const dirs = node.dirs !== null ? `(${node.dirs})` : "";
  return `${node.id}${shape}${dirs}${node.span !== null ? `:${node.span}` : ""}`;
}

export function serializeBlock(m: BlockModel): string[] {
  const out: string[] = [m.header];
  const write = (items: BlockStmt[], indent: string): void => {
    for (const s of items) {
      switch (s.kind) {
        case "chain": {
          let text = writeMention(s.first);
          for (const link of s.links) {
            const labelled = link.startLink !== null && link.label !== null;
            text += labelled
              ? ` ${link.startLink} ${writeLabel(link.label!)} ${link.link}`
              : ` ${link.link}`;
            text += ` ${writeMention(link.node)}`;
          }
          out.push(`${indent}${text}`);
          break;
        }
        case "columns":
          out.push(`${indent}columns ${s.count}`);
          break;
        case "space":
          out.push(`${indent}space${s.span !== null ? `:${s.span}` : ""}`);
          break;
        case "composite": {
          // the only order mermaid reads: `id["label"]:span`
          const head = `${s.named ? s.id : ""}${s.label ? `[${writeLabel(s.label)}]` : ""}${s.span !== null ? `:${s.span}` : ""}${s.headerTail ? ` ${s.headerTail}` : ""}`;
          out.push(`${indent}block${s.named ? `:${head}` : head.length > 0 ? ` ${head}` : ""}`);
          write(s.items, `${indent}    `);
          // an unclosed composite writes back without `end`: mermaid rejects
          // the document, and the text is not rewritten around the error
          if (s.closed) out.push(`${indent}end`);
          break;
        }
        case "classDef":
          out.push(`${indent}classDef ${s.name} ${s.styles}`);
          break;
        case "class":
          out.push(`${indent}class ${s.ids.join(",")} ${s.name}`);
          break;
        case "style":
          out.push(`${indent}style ${s.ids.join(",")} ${s.styles}`);
          break;
        case "raw":
          out.push(s.text);
          break;
      }
    }
  };
  write(m.items, "    ");
  return out;
}
