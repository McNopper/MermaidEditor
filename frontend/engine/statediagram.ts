// State diagram (v2) parser + serializer: states, labels, transitions and
// composite state blocks are structured; notes and stereotype keywords
// degrade to verbatim extras. `[*]` stays a literal token on transitions.

import { unquote } from "./text";
import type { BodyLine } from "./text";
import type { ParseError, StateModel, StEntity, StRel } from "./types";

const ID_SOURCE = "[A-Za-z_\\p{L}][\\p{L}\\p{N}_-]*";
const ID_RE = new RegExp(`^${ID_SOURCE}$`, "u");
export const PSEUDO = "[*]";

export interface StateParse {
  model: StateModel;
}

export function parseStateDiagram(
  lines: BodyLine[],
): StateParse | { error: ParseError } {
  const entities: StEntity[] = [];
  const byId = new Map<string, StEntity>();
  const rels: StRel[] = [];
  const extras: string[] = [];
  let counter = 0;
  let composite: StEntity | null = null;
  let embeddedLines: string[] | null = null;
  let embeddedDepth = 0;

  const ensure = (id: string, n: number): StEntity => {
    const existing = byId.get(id);
    if (existing) return existing;
    const e: StEntity = { id, label: null, composite: false, inner: [], srcLine: n };
    entities.push(e);
    byId.set(id, e);
    return e;
  };

  for (const line of lines) {
    if (line.text === null) continue;
    const t = line.text.trim();
    if (t.length === 0) continue;
    const n = line.n;

    if (/^stateDiagram(-v2)?$/.test(t)) continue;

    // Embedded diagram block (v13): capture verbatim until braces close.
    if (embeddedLines !== null) {
      embeddedLines.push(line.raw);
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
      embeddedLines = [line.raw];
      embeddedDepth = 1;
      continue;
    }

    if (composite) {
      if (t === "}") {
        composite = null;
        continue;
      }
      composite.inner.push(line.text);
      continue;
    }

    const compStart = /^state\s+(\S+?)\s*\{\s*$/.exec(t);
    if (compStart) {
      composite = ensure(compStart[1] ?? "state", n);
      composite.composite = true;
      continue;
    }

    const labeled = new RegExp(
      `^state\\s+"([^"]*)"\\s+as\\s+(${ID_SOURCE})\\s*$`,
      "u",
    ).exec(t);
    if (labeled) {
      const e = ensure(labeled[2] ?? "state", n);
      e.label = labeled[1] ?? null;
      continue;
    }

    const stateKeyword = /^state\s+(\S+?)\s*(<<.+>>)?\s*$/.exec(t);
    if (stateKeyword) {
      if (stateKeyword[2]) {
        extras.push(t); // stereotypes stay verbatim
      } else {
        ensure(stateKeyword[1] ?? "state", n);
      }
      continue;
    }

    const relMatch = new RegExp(
      `^(\\S+)\\s*-->\\s*(\\S+)\\s*(?::\\s*(.*))?$`,
      "u",
    ).exec(t);
    if (relMatch) {
      const from = relMatch[1] ?? "";
      const to = relMatch[2] ?? "";
      if (from !== PSEUDO) ensure(from, n);
      if (to !== PSEUDO) ensure(to, n);
      counter += 1;
      rels.push({
        key: `R${counter}`,
        from,
        to,
        label: relMatch[3] ? unquote(relMatch[3].trim()) : null,
        srcLine: n,
      });
      continue;
    }

    if (ID_RE.test(t)) {
      ensure(t, n);
      continue;
    }

    extras.push(t);
  }

  return { model: { kind: "state", entities, rels, extras } };
}

export function serializeStateDiagram(m: StateModel): string[] {
  const out: string[] = ["stateDiagram-v2"];
  for (const e of m.entities) {
    if (e.composite) {
      out.push(`state ${e.id} {`);
      for (const inner of e.inner) out.push(inner);
      out.push("}");
    } else if (e.label && e.label !== e.id) {
      out.push(`state "${e.label}" as ${e.id}`);
    } else {
      out.push(`state ${e.id}`);
    }
  }
  for (const r of m.rels) {
    const label = r.label ? ` : ${r.label}` : "";
    out.push(`${r.from} --> ${r.to}${label}`);
  }
  for (const extra of m.extras) out.push(extra);
  return out;
}
