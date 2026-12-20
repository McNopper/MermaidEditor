// Pie chart parser + serializer.

import { unquote } from "./text";
import type { BodyLine } from "./text";
import type { ParseError, PieModel, PieSlice } from "./types";

export interface PieParse {
  model: PieModel;
}

export function parsePie(
  lines: BodyLine[],
): PieParse | { error: ParseError } {
  const slices: PieSlice[] = [];
  let title: string | null = null;
  let showData = false;
  let counter = 0;

  for (const line of lines) {
    if (line.text === null) continue;
    const t = line.text.trim();
    if (t.length === 0) continue;
    const n = line.n;

    // Header: `pie`, optionally `showData` and `title ...` in either order
    // (`pie showData title Effort`, `pie title Effort showData`).
    const header = /^pie\b(.*)$/.exec(t);
    if (header) {
      const rest = header[1] ?? "";
      if (/\bshowData\b/.test(rest)) showData = true;
      const titleOnHeader = /\btitle\s+(.+)$/.exec(rest);
      if (titleOnHeader) title = unquote((titleOnHeader[1] ?? "").trim());
      continue;
    }
    const titleMatch = /^title\s+(.+)$/.exec(t);
    if (titleMatch) {
      title = unquote((titleMatch[1] ?? "").trim());
      continue;
    }
    if (t === "showData") {
      showData = true;
      continue;
    }
    const sliceMatch = /^"?([^":]+?)"?\s*:\s*(-?[\d.]+)\s*$/.exec(t);
    if (sliceMatch) {
      counter += 1;
      slices.push({
        key: `s${counter}`,
        label: unquote((sliceMatch[1] ?? "").trim()),
        value: Number(sliceMatch[2] ?? 0),
        srcLine: n,
      });
      continue;
    }
  }

  return { model: { kind: "pie", title, showData, slices } };
}

export function serializePie(m: PieModel): string[] {
  // mermaid 13 reads `showData` and `title` on the header line only
  // (`pie showData title Effort`); separate lines are silently ignored.
  const header = ["pie"];
  if (m.showData) header.push("showData");
  if (m.title !== null && m.title.length > 0) header.push(`title ${m.title}`);
  const out: string[] = [header.join(" ")];
  for (const s of m.slices) {
    // Quoted always; inner quotes become the #quot; entity so the line
    // stays valid mermaid by design.
    const label = `"${s.label.replace(/"/g, "#quot;")}"`;
    out.push(`${label} : ${s.value}`);
  }
  return out;
}
