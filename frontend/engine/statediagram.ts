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
    const e: StEntity = {
      id,
      label: null,
      composite: false,
      inner: [],
      stereotype: null,
      srcLine: n,
    };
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
      composite.srcLine = n;
      continue;
    }

    const labeled = new RegExp(
      `^state\\s+"([^"]*)"\\s+as\\s+(${ID_SOURCE})\\s*$`,
      "u",
    ).exec(t);
    if (labeled) {
      const e = ensure(labeled[2] ?? "state", n);
      e.label = labeled[1] ?? null;
      e.srcLine = n;
      continue;
    }

    const stateKeyword = /^state\s+(\S+?)\s*(<<.+>>)?\s*$/.exec(t);
    if (stateKeyword) {
      const e = ensure(stateKeyword[1] ?? "state", n);
      if (stateKeyword[2]) {
        // `state X <<fork>>`: a stereotype declaration, kept on the entity
        // so the serializer can place it in statement order.
        e.stereotype = stateKeyword[2].replace(/^<<|>>$/g, "").trim();
        e.srcLine = n;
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
  // mermaid lays a state diagram out in statement order, so declarations
  // and transitions are emitted interleaved by their source line. A plain
  // state that transitions introduce gets no declaration line (a redundant
  // `state X` would change the drawing); declarations exist for composite,
  // described, stereotyped and unreferenced states.
  const referenced = new Set(m.rels.flatMap((r) => [r.from, r.to]));
  const statements: { n: number; lines: string[] }[] = [];
  for (const e of m.entities) {
    if (e.composite) {
      statements.push({ n: e.srcLine, lines: [`state ${e.id} {`, ...e.inner, "}"] });
    } else if (e.stereotype) {
      statements.push({ n: e.srcLine, lines: [`state ${e.id} <<${e.stereotype}>>`] });
    } else if (e.label && e.label !== e.id) {
      statements.push({ n: e.srcLine, lines: [`state "${e.label}" as ${e.id}`] });
    } else if (!referenced.has(e.id)) {
      statements.push({ n: e.srcLine, lines: [`state ${e.id}`] });
    }
  }
  for (const r of m.rels) {
    const label = r.label ? ` : ${r.label}` : "";
    statements.push({ n: r.srcLine, lines: [`${r.from} --> ${r.to}${label}`] });
  }
  statements.sort((a, b) => a.n - b.n);
  for (const s of statements) out.push(...s.lines);
  for (const extra of m.extras) out.push(extra);
  return out;
}
