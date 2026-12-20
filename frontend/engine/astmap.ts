// Mermaid v13 data-ast id helpers. The rendered SVG carries `data-ast`
// attributes ("n:A", "e:A>B", "s:one", "m:Alice>Bob", ...) whose ids stay
// stable across label edits; counting suffixes (@2, #2) do shift, so they
// are stripped and the editor re-looks-up after every source change.

const SUFFIX_RE = /[#@]\d+$/;
const ENCODED: Array<[RegExp, string]> = [
  [/%25/g, "%"],
  [/%3E/gi, ">"],
  [/%40/gi, "@"],
  [/%23/gi, "#"],
];

export interface AstId {
  kind: string;
  /** Decoded name part (e.g. "A", "A>B", "one"). */
  name: string;
}

export function parseAstId(raw: string): AstId | null {
  const colon = raw.indexOf(":");
  if (colon <= 0) return null;
  let name = raw.slice(colon + 1).replace(SUFFIX_RE, "");
  for (const [re, to] of ENCODED) name = name.replace(re, to);
  return { kind: raw.slice(0, colon), name };
}

/** "n:A@2" -> "n:A"; "e:A>B#2" -> "e:A>B" */
export function baseAstId(raw: string): string {
  return raw.replace(SUFFIX_RE, "");
}

export function astNode(name: string): string {
  return `n:${name}`;
}

export function astEdge(from: string, to: string): string {
  return `e:${from}>${to}`;
}

export function astGroup(id: string): string {
  return `s:${id}`;
}
