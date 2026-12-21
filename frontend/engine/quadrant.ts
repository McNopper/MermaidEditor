// Quadrant chart parser + serializer.
//
// mermaid 13's own grammar (`@mermaid-js/diagram-quadrant`) is the reference.
// Its statements:
//   title <text>                     accTitle: <text>
//   accDescr: <text>                 accDescr { <text> }         (multi-line)
//   x-axis <start> [--> [<end>]]     y-axis ...  (a start label is required)
//   quadrant-1 ... quadrant-4 <text>
//   <name>[:::class]: [x, y] [styles]            radius, color,
//   classDef <name> <styles>                     stroke-color, stroke-width
// Keywords are case-insensitive, and `x-axis`, `y-axis`, `quadrant-N` and
// `quadrantChart` need no word after them (`x-axisLow` is an axis statement),
// so a name that starts with one is written in quotes.
//
// Statements keep their document order in the model (see QuadStatement): the
// first-declared point is drawn on top, and the title's `data-ast` id is its
// statement ordinal. A line the engine does not structure stays a `raw`
// statement, in place, exactly as written.

import type { BodyLine } from "./text";
import type { Box } from "./routing";
import type {
  QuadAxisStatement,
  QuadLabel,
  QuadPointStatement,
  QuadStatement,
  QuadStyles,
  QuadrantModel,
  ParseError,
  Pt,
} from "./types";

export interface QuadrantParse {
  model: QuadrantModel;
}

const HEX = /^#?([\dA-Fa-f]{6}|[\dA-Fa-f]{3})$/;
/** A coordinate as mermaid's lexer reads it: `1`, `0` or `0.` and digits
 *  (`1.0` and `.5` are syntax errors; `0x5` reads as a number outside 0…1,
 *  and mermaid leaves the point out with a warning - kept verbatim). */
const COORD = /^(1|0|0\.\d+)$/;

/** Characters an unquoted label may start with (mermaid's `text` rule:
 *  words and the punctuation its lexer has no token of its own for). */
const LABEL_START_ASCII = "!$%&'*+,.#_=?/\\`";
/** A label written by the editor stays unquoted when it is plain words. */
const PLAIN_LABEL = /^[\p{L}\p{N}][\p{L}\p{N} _.,'!?&+=*$%/-]*$/u;
/** Words mermaid's lexer reads as a keyword wherever a token starts. */
const KEYWORD_WORD = /(^|[^\p{L}\p{N}_])(title|classdef|acctitle|accdescr)(?![\p{L}\p{N}_])/iu;
/** Keywords that need no word boundary after them. */
const KEYWORD_PREFIX = /^(x-axis|y-axis|quadrant-[1-4]|quadrantchart)/iu;

function isLabelStart(c: string): boolean {
  if (c.length === 0) return false;
  // every non-ASCII character is a `UnicodeText` token
  if (c.charCodeAt(0) > 0x7f) return true;
  return /[\p{L}\p{N}]/u.test(c) || LABEL_START_ASCII.includes(c);
}

function isLabelMore(c: string): boolean {
  return isLabelStart(c) || c === " " || c === "\t" || c === "-";
}

/** An unquoted label: the run of word characters, blanks and `-`. */
function readUnquoted(s: string): { label: QuadLabel; rest: string } | null {
  if (!isLabelStart(s.charAt(0))) return null;
  let i = 1;
  while (i < s.length && isLabelMore(s.charAt(i))) i += 1;
  return { label: { text: s.slice(0, i).trim(), md: false }, rest: s.slice(i) };
}

/**
 * The label at the start of `s`: a quoted string, a markdown string
 * (`"`…`"`) or unquoted words (words MAY follow a quoted string:
 * `"Q: x" more`). null when `s` does not start with a label mermaid accepts.
 */
function readLabel(s: string): { label: QuadLabel; rest: string } | null {
  if (!s.startsWith('"')) return readUnquoted(s);
  const md = s.startsWith('"`');
  const closeAt = s.indexOf(md ? '`"' : '"', md ? 2 : 1);
  if (closeAt < 0) return null; // unclosed: mermaid reports an error
  const inner = s.slice(md ? 2 : 1, closeAt);
  const tail = s.slice(closeAt + (md ? 2 : 1));
  const after = readUnquoted(tail) ?? { label: { text: "", md: false }, rest: tail };
  return {
    label: { text: `${inner} ${after.label.text}`.trim(), md },
    rest: after.rest,
  };
}

/** Where an inline `%%` comment starts (outside quotes); -1 when none. */
function commentAt(line: string): number {
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line.charAt(i);
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "%" && line.charAt(i + 1) === "%") return i;
  }
  return -1;
}

/** The statements of one line: `;` ends a statement, as a line break does. */
function splitStatements(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (const c of line) {
    if (c === '"') quoted = !quoted;
    if (c === ";" && !quoted) {
      out.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  out.push(current);
  return out.filter((s) => s.trim().length > 0);
}

function emptyStyles(): QuadStyles {
  return { radius: null, color: null, strokeColor: null, strokeWidth: null };
}

/** `<styles>` as mermaid validates them (`radius: 10, color: #ff0000`);
 *  null when anything in `s` is not a style mermaid accepts. */
function parseStyles(s: string): QuadStyles | null {
  const out = emptyStyles();
  if (s.trim().length === 0) return null;
  for (const part of s.split(",")) {
    const m = /^([a-z-]+)\s*:\s*(.*?)\s*$/.exec(part.trim());
    const key = m?.[1] ?? "";
    const value = m?.[2] ?? "";
    if (key === "radius" && /^\d+$/.test(value)) out.radius = parseInt(value, 10);
    else if (key === "color" && HEX.test(value)) out.color = value;
    else if (key === "stroke-color" && HEX.test(value)) out.strokeColor = value;
    else if (key === "stroke-width" && /^\d+px$/.test(value)) out.strokeWidth = parseInt(value, 10);
    else return null;
  }
  return out;
}

/** The styles as one statement tail (`radius: 10, color: #ff0000`), in a
 *  fixed order so serialization is deterministic; "" when none. */
function stylesText(st: QuadStyles): string {
  const parts: string[] = [];
  if (st.radius !== null) parts.push(`radius: ${st.radius}`);
  if (st.color !== null) parts.push(`color: ${st.color}`);
  if (st.strokeColor !== null) parts.push(`stroke-color: ${st.strokeColor}`);
  if (st.strokeWidth !== null) parts.push(`stroke-width: ${st.strokeWidth}px`);
  return parts.join(", ");
}

/**
 * Styles with every value mermaid accepts kept and every other one dropped
 * (mermaid rejects the whole diagram over `color: red`): a style set from
 * the properties panel can so never write invalid text.
 */
export function validQuadStyles(st: QuadStyles): QuadStyles {
  return {
    radius: st.radius !== null && Number.isInteger(st.radius) && st.radius >= 0 ? st.radius : null,
    color: st.color !== null && HEX.test(st.color) ? st.color : null,
    strokeColor: st.strokeColor !== null && HEX.test(st.strokeColor) ? st.strokeColor : null,
    strokeWidth: st.strokeWidth !== null && Number.isInteger(st.strokeWidth) && st.strokeWidth >= 0 ? st.strokeWidth : null,
  };
}

/** A coordinate for the text: three decimals (half a pixel of the chart),
 *  in the only spellings mermaid's lexer accepts (`1`, `0`, `0.` and digits). */
export function formatCoord(v: number): string {
  const valid = Number.isFinite(v) ? v : 0;
  const rounded = Math.round(Math.min(1, Math.max(0, valid)) * 1000) / 1000;
  return String(rounded);
}

/** A label as mermaid text: unquoted when it is plain words, in quotes
 *  otherwise (`:` `;` brackets `@ ^ ~ | < >` and a name that would read as a
 *  keyword need them). A quote inside becomes mermaid's `#quot;` entity. */
export function quadLabelText(label: QuadLabel): string {
  const text = label.text;
  if (
    !label.md &&
    !text.includes("%%") &&
    PLAIN_LABEL.test(text) &&
    !KEYWORD_WORD.test(text) &&
    !KEYWORD_PREFIX.test(text)
  ) {
    return text;
  }
  const inner = text.replace(/"/g, "#quot;");
  return label.md ? `"\`${inner}\`"` : `"${inner}"`;
}

const RE_HEADER = /^quadrantchart(?![\p{L}\p{N}])/iu;
const RE_TITLE = /^title\b(.*)$/i;
const RE_ACC_TITLE = /^acctitle\s*:\s*(.*)$/i;
const RE_ACC_DESCR = /^accdescr\s*:\s*(.*)$/i;
const RE_ACC_DESCR_OPEN = /^accdescr\s*\{(.*)$/i;
const RE_AXIS = /^(x-axis|y-axis)\s*(.*)$/i;
const RE_QUADRANT = /^quadrant-([1-4])\s*(.*)$/i;
const RE_CLASS_DEF = /^classdef\s+(\S+)\s+(.+)$/i;
const RE_CLASS_DEF_NAME = /^[\p{L}\p{N},:#&*-]+$/u;
const RE_POINT = /^(?:\s*:::([\p{L}\p{N}_]+))?\s*:\s*\[\s*([^\s,\]]+)\s*,\s*([^\s,\]]+)\s*\]\s*(.*)$/u;

type WithoutKey<T> = Omit<T, "key">;

/** `<name>[:::class]: [x, y] [styles]`, or null when `body` is not a point
 *  mermaid draws (its coordinates must be `1`, `0` or `0.` and digits). */
function readPoint(body: string, n: number): WithoutKey<QuadPointStatement> | null {
  const name = readLabel(body);
  const point = name ? RE_POINT.exec(name.rest) : null;
  const x = point?.[2] ?? "";
  const y = point?.[3] ?? "";
  if (!name || !point || !COORD.test(x) || !COORD.test(y)) return null;
  const tail = (point[4] ?? "").trim();
  const styles = tail.length === 0 ? emptyStyles() : parseStyles(tail);
  if (!styles) return null;
  const className = point[1] ?? "";
  return {
    kind: "point",
    label: name.label,
    x: Number(x),
    y: Number(y),
    className: className.length > 0 ? className : null,
    styles,
    srcLine: n,
  };
}

/** Where an axis delimiter starts in `s`: a run of two or more dashes
 *  followed by `>`, outside quotes (mermaid's `AxisTextDelimiter`; a lone
 *  dash is part of the label). -1 when there is none. */
function delimiterAt(s: string): { at: number; after: number } | null {
  let quoted = false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charAt(i);
    if (c === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted || c !== "-") continue;
    let j = i;
    while (s.charAt(j) === "-") j += 1;
    if (j - i >= 2 && s.charAt(j) === ">") return { at: i, after: j + 1 };
  }
  return null;
}

/** `x-axis <start> [--> [<end>]]`, or null when the statement is not one
 *  mermaid accepts (the start label is required, nothing may follow). */
function readAxis(keyword: string, rest: string, n: number): QuadAxisStatement | null {
  const axis: "x" | "y" = keyword.toLowerCase().startsWith("x") ? "x" : "y";
  const delimiter = delimiterAt(rest);
  if (!delimiter) {
    const start = readLabel(rest);
    if (!start || start.rest.trim().length > 0) return null;
    return { kind: "axis", axis, start: start.label, end: null, arrow: false, srcLine: n };
  }
  const start = readLabel(rest.slice(0, delimiter.at));
  if (!start || start.rest.trim().length > 0) return null;
  const afterArrow = rest.slice(delimiter.after).trimStart();
  if (afterArrow.trim().length === 0) {
    return { kind: "axis", axis, start: start.label, end: null, arrow: true, srcLine: n };
  }
  const end = readLabel(afterArrow);
  if (!end || end.rest.trim().length > 0) return null;
  return { kind: "axis", axis, start: start.label, end: end.label, arrow: false, srcLine: n };
}

export function parseQuadrant(
  lines: BodyLine[],
): QuadrantParse | { error: ParseError } {
  const statements: QuadStatement[] = [];
  let pointCount = 0;

  /** One statement (`;` ends one, as a line break does); false when the
   *  engine does not structure it - the caller keeps it verbatim. */
  const read = (t: string, n: number): boolean => {
    if (statements.length === 0 && RE_HEADER.test(t)) return true;

    // `title`, `accTitle:` and `accDescr:` take the rest of the statement as
    // their text (an inline `%%` comment included, as mermaid reads it).
    const title = RE_TITLE.exec(t);
    if (title) {
      statements.push({ kind: "title", text: (title[1] ?? "").trim(), srcLine: n });
      return true;
    }
    const accTitle = RE_ACC_TITLE.exec(t);
    if (accTitle) {
      statements.push({ kind: "accTitle", text: (accTitle[1] ?? "").trim(), srcLine: n });
      return true;
    }
    const accDescr = RE_ACC_DESCR.exec(t);
    if (accDescr) {
      statements.push({ kind: "accDescr", text: (accDescr[1] ?? "").trim(), srcLine: n });
      return true;
    }

    // An inline comment: mermaid skips one after a point; in any other
    // statement its words would become part of a label, so only a point is
    // read before the comment and everything else stays as written.
    const at = commentAt(t);
    if (at >= 0) {
      const point = readPoint(t.slice(0, at), n);
      if (!point) return false;
      pointCount += 1;
      statements.push({ ...point, key: `p${pointCount}` });
      return true;
    }

    const axis = RE_AXIS.exec(t);
    if (axis) {
      const st = readAxis(axis[1] ?? "", axis[2] ?? "", n);
      if (st) statements.push(st);
      return st !== null;
    }
    const quadrant = RE_QUADRANT.exec(t);
    if (quadrant) {
      const label = readLabel(quadrant[2] ?? "");
      if (!label || label.rest.trim().length > 0) return false;
      statements.push({
        kind: "quadrant",
        n: Number(quadrant[1]) as 1 | 2 | 3 | 4,
        label: label.label,
        srcLine: n,
      });
      return true;
    }

    const classDef = RE_CLASS_DEF.exec(t);
    if (classDef) {
      const name = classDef[1] ?? "";
      const styles = parseStyles(classDef[2] ?? "");
      if (!RE_CLASS_DEF_NAME.test(name) || !styles) return false;
      statements.push({ kind: "classDef", name, styles, srcLine: n });
      return true;
    }

    const point = readPoint(t, n);
    if (!point) return false;
    pointCount += 1;
    statements.push({ ...point, key: `p${pointCount}` });
    return true;
  };

  const readLine = (text: string, n: number): void => {
    const whole = text.trim();
    // `title`, `accTitle:` and `accDescr:` take the rest of the LINE: a `;`
    // in it is text, not the end of the statement.
    if (RE_TITLE.test(whole) || RE_ACC_TITLE.test(whole) || RE_ACC_DESCR.test(whole)) {
      if (!read(whole, n)) statements.push({ kind: "raw", text: text.trimEnd(), srcLine: n });
      return;
    }
    for (const statement of splitStatements(text)) {
      const t = statement.trim();
      if (t.length === 0) continue;
      if (!read(t, n)) statements.push({ kind: "raw", text: statement.trimEnd(), srcLine: n });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.text === null) continue;
    const n = line.n;

    // `accDescr {` opens a multi-line description: its text is everything up
    // to the closing `}`, and what follows the `}` on that line is more
    // statements. An unterminated block is an error in mermaid - kept as written.
    const open = RE_ACC_DESCR_OPEN.exec(line.text.trim());
    if (!open) {
      readLine(line.text, n);
      continue;
    }
    const firstRest = open[1] ?? "";
    const blockLines: string[] = [line.text];
    let closed = firstRest.includes("}");
    while (!closed && i + 1 < lines.length) {
      i += 1;
      const next = lines[i]?.raw ?? "";
      blockLines.push(next);
      closed = next.includes("}");
    }
    const joined = [firstRest, ...blockLines.slice(1)].join("\n");
    const end = joined.indexOf("}");
    if (end < 0) {
      // unterminated: an error in mermaid - the block stays as written
      for (const l of blockLines) {
        if (l.trim().length > 0) statements.push({ kind: "raw", text: l.trimEnd(), srcLine: n });
      }
      continue;
    }
    statements.push({
      kind: "accDescr",
      // as mermaid's DB keeps it: trimmed, and a line break never followed by indentation
      text: joined.slice(0, end).replace(/\n\s+/g, "\n").trim(),
      srcLine: n,
    });
    // Only `;` may follow the closing `}` on its line (mermaid's statement
    // end); anything else is an error there and stays as written.
    const remainder = joined.slice(end + 1);
    if (/^\s*;/.test(remainder)) readLine(remainder, n);
    else if (remainder.trim().length > 0) {
      statements.push({ kind: "raw", text: remainder.trim(), srcLine: n });
    }
  }

  return { model: { kind: "quadrant", statements } };
}

export function serializeQuadrant(m: QuadrantModel): string[] {
  const out: string[] = ["quadrantChart"];
  for (const s of m.statements) {
    switch (s.kind) {
      case "title":
        out.push(`    title ${s.text}`.trimEnd());
        break;
      case "accTitle":
        out.push(`    accTitle: ${s.text}`.trimEnd());
        break;
      case "accDescr":
        if (s.text.includes("\n")) {
          out.push("    accDescr {");
          for (const l of s.text.split("\n")) out.push(`        ${l}`.trimEnd());
          out.push("    }");
        } else {
          out.push(`    accDescr: ${s.text}`.trimEnd());
        }
        break;
      case "axis": {
        const end = s.end ? ` ${quadLabelText(s.end)}` : "";
        out.push(`    ${s.axis}-axis ${quadLabelText(s.start)}${s.end || s.arrow ? ` -->${end}` : ""}`);
        break;
      }
      case "quadrant":
        out.push(`    quadrant-${s.n} ${quadLabelText(s.label)}`);
        break;
      case "point":
        out.push(
          `    ${quadLabelText(s.label)}${s.className ? `:::${s.className}` : ""}: [${formatCoord(s.x)}, ${formatCoord(s.y)}]` +
            (stylesText(s.styles) ? ` ${stylesText(s.styles)}` : ""),
        );
        break;
      case "classDef":
        out.push(`    classDef ${s.name} ${stylesText(s.styles)}`);
        break;
      case "raw":
        out.push(s.text.trimEnd());
        break;
    }
  }
  return out;
}

// ------------------------------------------------------------- readers

export function quadPoints(m: QuadrantModel): QuadPointStatement[] {
  return m.statements.filter((s): s is QuadPointStatement => s.kind === "point");
}

export function quadPointByKey(m: QuadrantModel, key: string): QuadPointStatement | null {
  return quadPoints(m).find((p) => p.key === key) ?? null;
}

/** The last statement of the model that satisfies `is` (ES2022 has no
 *  Array.prototype.findLast). */
function lastStatement<S extends QuadStatement>(
  m: QuadrantModel,
  is: (s: QuadStatement) => s is S,
): S | null {
  for (let i = m.statements.length - 1; i >= 0; i -= 1) {
    const s = m.statements[i];
    if (s && is(s)) return s;
  }
  return null;
}

/** The title that draws: the last `title` statement. */
export function quadTitle(m: QuadrantModel): Extract<QuadStatement, { kind: "title" }> | null {
  return lastStatement(m, (s): s is Extract<QuadStatement, { kind: "title" }> => s.kind === "title");
}

/** The quadrant label that draws: the last `quadrant-N` statement. */
export function quadQuadrant(
  m: QuadrantModel,
  n: 1 | 2 | 3 | 4,
): Extract<QuadStatement, { kind: "quadrant" }> | null {
  return lastStatement(
    m,
    (s): s is Extract<QuadStatement, { kind: "quadrant" }> => s.kind === "quadrant" && s.n === n,
  );
}

/** The last statement of an axis: the one whose start label draws. */
export function quadAxisStart(m: QuadrantModel, axis: "x" | "y"): QuadAxisStatement | null {
  return lastStatement(m, (s): s is QuadAxisStatement => s.kind === "axis" && s.axis === axis);
}

/** The statement carrying the end label that draws (the last one written),
 *  null when the axis has no end label. */
export function quadAxisEnd(m: QuadrantModel, axis: "x" | "y"): QuadAxisStatement | null {
  return lastStatement(
    m,
    (s): s is QuadAxisStatement => s.kind === "axis" && s.axis === axis && s.end !== null,
  );
}

/** The selection keys of the labels the canvas maps: mermaid's own ids
 *  (`title`, `q:1`…`q:4`, `ax:x`, `ax:x/end`, ...), written without the
 *  kind prefix. */
export const QUAD_LABEL_KEYS = [
  "title",
  "q1",
  "q2",
  "q3",
  "q4",
  "x",
  "x/end",
  "y",
  "y/end",
] as const;
export type QuadLabelKey = (typeof QUAD_LABEL_KEYS)[number];

// ------------------------------------------------------- plot coordinates

/**
 * Chart coordinates (0…1, x to the right, y upwards) of a point given in
 * the svg root's user space. `plot` is the square the four quadrants tile
 * (mermaid: `cx = left + x * width`, `cy = top + height - y * height`).
 */
export function chartPointOf(pt: Pt, plot: Box): Pt {
  const w = plot.w > 0 ? plot.w : 1;
  const h = plot.h > 0 ? plot.h : 1;
  return { x: (pt.x - plot.x) / w, y: (plot.y + plot.h - pt.y) / h };
}

/** The inverse of chartPointOf: where a chart coordinate sits in the svg. */
export function svgPointOf(xy: Pt, plot: Box): Pt {
  return { x: plot.x + xy.x * plot.w, y: plot.y + plot.h - xy.y * plot.h };
}

/** A chart coordinate made valid: 0…1, and rounded the way the text is
 *  written (three decimals), so a drag never writes what it cannot read. */
export function clampCoord(v: number): number {
  return Number(formatCoord(v));
}
