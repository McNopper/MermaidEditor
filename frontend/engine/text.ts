// Shared text helpers for the parsers/serializers.

/** Normalize line endings to LF and split. */
export function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n");
}

export interface BodyLine {
  /** Line text with full-line comments masked (null when comment). */
  text: string | null;
  /** The original line, always. */
  raw: string;
  /** 1-based original line number. */
  n: number;
}

/**
 * Mask full-line comments (leading `%%`) as null but keep the position and
 * the original text, so parsers can report source lines and the generic
 * fallback can round-trip comments verbatim. `me:` directives are peeled
 * earlier by the orchestrator and never reach here.
 */
export function maskComments(lines: string[]): BodyLine[] {
  return lines.map((raw, i) => {
    const trimmed = raw.trim();
    const isComment = trimmed.startsWith("%%") && !trimmed.startsWith("%%{");
    return { text: isComment ? null : raw, raw, n: i + 1 };
  });
}

export function indentOf(line: string): number {
  const m = /^\s*/.exec(line);
  return m ? m[0].replace(/\t/g, "  ").length : 0;
}

export function unquote(s: string): string {
  const t = s.trim();
  if (
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
  ) {
    return t.slice(1, -1);
  }
  return t;
}

const LABEL_SPECIALS = /["|<>()[\]{}]/;

/** Quote a label for use inside a mermaid bracket shape when needed. */
export function quoteShapeLabel(label: string): string {
  if (LABEL_SPECIALS.test(label) || label !== label.trim()) {
    return `"${label.replace(/\\/g, "\\\\").replace(/"/g, "#quot;")}"`;
  }
  return label;
}

/** Serialize an edge label as |text| (quoted when it contains pipes/quotes). */
export function edgeLabelText(label: string): string {
  if (/[|"]/.test(label)) {
    return `|"${label.replace(/"/g, "#quot;")}"|`;
  }
  return `|${label}|`;
}

const ID_RE = /[A-Za-z][A-Za-z0-9_-]*/;

/** Deterministic unused id: prefix1, prefix2, ... */
export function nextId(taken: Set<string>, prefix: string): string {
  let i = 1;
  while (taken.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

export function isPlainId(s: string): boolean {
  return ID_RE.test(s) && ID_RE.exec(s)?.[0] === s;
}

export function toNumber(s: string): number {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
