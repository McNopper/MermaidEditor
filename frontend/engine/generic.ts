// Generic fallback: every diagram type the structured parsers do not cover
// is preserved verbatim (minus frontmatter/init/layout). It renders live
// with mermaid v13 (all grammar types), with text as the editing surface.

import type { BodyLine } from "./text";
import type { TextModel } from "./types";

export interface GenericParse {
  model: TextModel;
}

export function parseGeneric(lines: BodyLine[]): GenericParse {
  const kept: string[] = [];
  for (const line of lines) {
    // The header keyword line (first non-comment) stays in the model so the
    // document always renders; comments round-trip verbatim.
    kept.push(line.text ?? line.raw);
  }
  return { model: { kind: "text", lines: kept } };
}

export function serializeGeneric(m: TextModel): string[] {
  return [...m.lines];
}
