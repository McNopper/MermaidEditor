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
  const extras: Array<{ text: string; srcLine: number }> = [];
  /** Class assignments, in document order; applied at the end (they may
   *  name a state the document declares later, as in mermaid) but in this
   *  order: the class attribute keeps the application order. */
  const pendingApps: Array<{ id: string; cls: string; marker: boolean }> = [];
  const pendingStyles = new Map<string, { styleText: string; raw: string; srcLine: number }>();
  /** Where the `:::cls` marker applications sit in their entity's class
   *  list (application order is part of the class attribute). */
  const markerApps: Array<{ id: string; index: number }> = [];
  let counter = 0;
  let composite: StEntity | null = null;
  let embeddedLines: string[] | null = null;
  let embeddedDepth = 0;
  let embeddedStart = 0;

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
          extras.push({ text: embeddedLines.join("\n"), srcLine: embeddedStart });
          embeddedLines = null;
          embeddedDepth = 0;
        }
      }
      continue;
    }
    if (/^mermaid\s+\S.*\{\s*$/.test(t)) {
      embeddedLines = [line.raw];
      embeddedDepth = 1;
      embeddedStart = n;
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
      if (cls.length > 0 && ids.length > 0) for (const id of ids) pendingApps.push({ id, cls, marker: false });
      continue;
    }

    // `style <id> <styles>`: a state's own style (never for `[*]`, which
    // mermaid rejects; such a line stays verbatim).
    const style = /^style\s+(\S+)\s+(.+?)\s*$/.exec(t);
    if (style) {
      pendingStyles.set(style[1] ?? "", { styleText: (style[2] ?? "").replace(/;\s*$/, ""), raw: t, srcLine: n });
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
      // (on `[*]` it is a no-op in mermaid; such a line stays verbatim);
      // the marker rides with the transition, whose statement mermaid
      // counts edges by
      const raw = relMatch[0];
      if ((from.cls && from.id === PSEUDO) || (to.cls && to.id === PSEUDO)) {
        extras.push({ text: raw, srcLine: n });
        continue;
      }
      if (from.id !== PSEUDO) ensure(from.id, n);
      if (to.id !== PSEUDO) ensure(to.id, n);
      if (from.cls) pendingApps.push({ id: from.id, cls: from.cls, marker: true });
      if (to.cls) pendingApps.push({ id: to.id, cls: to.cls, marker: true });
      counter += 1;
      rels.push({
        key: `R${counter}`,
        from: from.id,
        to: to.id,
        label: relMatch[3] ? unquote(relMatch[3].trim()) : null,
        fromClass: from.cls,
        toClass: to.cls,
        srcLine: n,
      });
      continue;
    }

    if (ID_RE.test(t)) {
      ensure(t, n);
      continue;
    }

    extras.push({ text: t, srcLine: n });
  }

  // Class applications reach the states the document declares, whichever
  // side of them the statements came on (as in mermaid); an id that never
  // becomes a state is ignored there, and its application drops. The
  // order is kept - mermaid counts the applications in the class
  // attribute - and a marker application's position among them is
  // recorded, so its `:::cls` can be written back on its transition.
  for (const app of pendingApps) {
    const e = byId.get(app.id);
    if (!e) continue;
    if (app.marker) markerApps.push({ id: e.id, index: e.classes.length });
    e.classes.push(app.cls);
  }
  for (const [id, style] of pendingStyles) {
    const e = byId.get(id);
    if (e) e.styleText = style.styleText;
    else extras.push({ text: style.raw, srcLine: style.srcLine });
  }

  return { model: { kind: "state", entities, rels, classDefs, markerApps, extras } };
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
    // the `:::cls` markers ride with the transition - their statement is
    // one mermaid counts edges by
    const from = `${r.from}${r.fromClass ? `:::${r.fromClass}` : ""}`;
    const to = `${r.to}${r.toClass ? `:::${r.toClass}` : ""}`;
    statements.push({ n: r.srcLine, lines: [`${from} --> ${to}${label}`] });
  }
  // Unstructured lines (notes, ...) keep their line: mermaid counts edges
  // by statement, so a moved note renumbers every edge after it.
  for (const extra of m.extras) statements.push({ n: extra.srcLine, lines: [extra.text] });
  // The class applications a marker does not carry are `class` statements,
  // one per application. The class attribute keeps the application order,
  // so those an entity applied before its first marker go before the
  // transitions and the rest after (markers are on their transitions).
  const markerIndex = new Map<string, number>();
  for (const app of m.markerApps) {
    const first = markerIndex.get(app.id);
    if (first === undefined || app.index < first) markerIndex.set(app.id, app.index);
  }
  const covered = new Set(m.markerApps.map((app) => `${app.id}\u0000${app.index}`));
  for (const e of m.entities) {
    const first = markerIndex.get(e.id) ?? Infinity;
    e.classes.forEach((cls, i) => {
      if (covered.has(`${e.id}\u0000${i}`)) return;
      const lines = [`class ${e.id} ${cls}`];
      statements.push(i < first ? { n: -1, lines } : { n: Number.MAX_SAFE_INTEGER, lines });
    });
  }
  statements.sort((a, b) => a.n - b.n);
  for (const s of statements) out.push(...s.lines);
  // Styling last (its position does not change the drawing, and the exact
  // parity check says so): the definitions, then the states' own styles.
  for (const def of m.classDefs) out.push(`classDef ${def.name} ${def.styleText}`);
  for (const e of m.entities) {
    if (e.styleText) out.push(`style ${e.id} ${e.styleText}`);
  }
  return out;
}
