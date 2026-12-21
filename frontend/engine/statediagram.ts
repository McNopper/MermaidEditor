// State diagram (v2) parser + serializer: states, labels, transitions,
// composite state blocks and the styling statements (`classDef`,
// `class A,B cls`, `style`) are structured; notes and stereotype keywords
// degrade to verbatim extras. `[*]` stays a literal token on transitions.
// A class is attached by `class A,B cls` or by `:::cls` on a transition's
// end; neither form creates a state (mermaid ignores one that never
// exists), so the assignments are applied to what the document declares.

import { unquote } from "./text";
import type { BodyLine } from "./text";
import type { ParseError, StateModel, StEntity, StRel, StyleDef } from "./types";

const ID_SOURCE = "[A-Za-z_\\p{L}][\\p{L}\\p{N}_-]*";
const ID_RE = new RegExp(`^${ID_SOURCE}$`, "u");
export const PSEUDO = "[*]";

export interface StateParse {
  model: StateModel;
}

/** `id:::cls` -> the id and the class the marker attaches (null: none). */
function splitMarker(id: string): { id: string; cls: string | null } {
  const at = id.lastIndexOf(":::");
  return at > 0
    ? { id: id.slice(0, at), cls: id.slice(at + 3) || null }
    : { id, cls: null };
}

export function parseStateDiagram(
  lines: BodyLine[],
): StateParse | { error: ParseError } {
  const entities: StEntity[] = [];
  const byId = new Map<string, StEntity>();
  const rels: StRel[] = [];
  const classDefs: StyleDef[] = [];
  const extras: string[] = [];
  /** Class assignments and styles, applied at the end (both may name a
   *  state the document declares later; mermaid reads them order-free). */
  const classAssignments: Array<{ ids: string[]; cls: string; srcLine: number }> = [];
  const pendingStyles = new Map<string, { styleText: string; raw: string }>();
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
      classes: [],
      styleText: null,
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

    // `classDef <name> <styles>` (the styles as written).
    const classDef = /^classDef\s+(\S+)\s+(.+?)\s*$/.exec(t);
    if (classDef) {
      classDefs.push({
        name: classDef[1] ?? "",
        styleText: (classDef[2] ?? "").replace(/;\s*$/, ""),
        srcLine: n,
      });
      continue;
    }

    // `class A,B cls` (this family's documented form) and the class
    // diagram's `class A:::cls`, which mermaid reads here too.
    const classAssignment = /^class\s+(\S+)\s+(\S+)\s*$/.exec(t);
    if (classAssignment) {
      const marked = splitMarker(classAssignment[1] ?? "");
      const cls = marked.cls ?? classAssignment[2] ?? "";
      const ids = (marked.cls ? [marked.id] : (classAssignment[1] ?? "").split(","))
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (cls.length > 0 && ids.length > 0) classAssignments.push({ ids, cls, srcLine: n });
      continue;
    }

    // `style <id> <styles>`: a state's own style (never for `[*]`, which
    // mermaid rejects; such a line stays verbatim).
    const style = /^style\s+(\S+)\s+(.+?)\s*$/.exec(t);
    if (style) {
      pendingStyles.set(style[1] ?? "", { styleText: (style[2] ?? "").replace(/;\s*$/, ""), raw: t });
      continue;
    }

    const relMatch = new RegExp(
      `^(\\S+)\\s*-->\\s*(\\S+)\\s*(?::\\s*(.*))?$`,
      "u",
    ).exec(t);
    if (relMatch) {
      const from = splitMarker(relMatch[1] ?? "");
      const to = splitMarker(relMatch[2] ?? "");
      // a `:::cls` on a transition end attaches the class to that state
      // (on `[*]` it is a no-op in mermaid; such a line stays verbatim)
      const raw = relMatch[0];
      if ((from.cls && from.id === PSEUDO) || (to.cls && to.id === PSEUDO)) {
        extras.push(raw);
        continue;
      }
      if (from.id !== PSEUDO) ensure(from.id, n);
      if (to.id !== PSEUDO) ensure(to.id, n);
      if (from.cls) classAssignments.push({ ids: [from.id], cls: from.cls, srcLine: n });
      if (to.cls) classAssignments.push({ ids: [to.id], cls: to.cls, srcLine: n });
      counter += 1;
      rels.push({
        key: `R${counter}`,
        from: from.id,
        to: to.id,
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

  // Class assignments and styles apply to the states the document declares,
  // whichever side of them the statements came on (as in mermaid); an id
  // that never becomes a state is ignored there, and its statement drops.
  for (const { ids, cls } of classAssignments) {
    for (const id of ids) {
      const e = byId.get(id);
      if (e && !e.classes.includes(cls)) e.classes.push(cls);
    }
  }
  for (const [id, style] of pendingStyles) {
    const e = byId.get(id);
    if (e) e.styleText = style.styleText;
    else extras.push(style.raw);
  }

  return { model: { kind: "state", entities, rels, classDefs, extras } };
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
  // Styling last, in statement-kind order (deterministic): the definitions,
  // then one `class` statement per class with the states carrying it (this
  // family's documented form), then the states' own styles.
  for (const def of m.classDefs) out.push(`classDef ${def.name} ${def.styleText}`);
  const byClass = new Map<string, string[]>();
  for (const e of m.entities) {
    for (const cls of e.classes) {
      const ids = byClass.get(cls) ?? [];
      ids.push(e.id);
      byClass.set(cls, ids);
    }
  }
  for (const [cls, ids] of byClass) out.push(`class ${ids.join(",")} ${cls}`);
  for (const e of m.entities) {
    if (e.styleText) out.push(`style ${e.id} ${e.styleText}`);
  }
  for (const extra of m.extras) out.push(extra);
  return out;
}
