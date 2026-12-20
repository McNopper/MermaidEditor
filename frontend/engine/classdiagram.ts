// Class diagram parser + serializer: classes, members (block and colon
// forms) and the relation family are structured; classDef/style/note/
// namespace and stereotypes degrade to verbatim extras.

import { unquote } from "./text";
import type { BodyLine } from "./text";
import type {
  ClassModel,
  ClsEntity,
  ClsRel,
  ClsRelKind,
  ParseError,
} from "./types";

const ID_SOURCE = "[A-Za-z_\\p{L}][\\p{L}\\p{N}_~\\-]*";
const ID_RE = new RegExp(`^${ID_SOURCE}$`, "u");

const REL_TOKENS: Array<[string, ClsRelKind]> = [
  // mermaid class diagram relations: extension, realization (a filled
  // triangle on a dotted line: `<|..`), composition, aggregation,
  // dependency, association, link and dotted link.
  ["<|--", "extends"],
  ["<|..", "realizes"],
  ["*--", "composition"],
  ["o--", "aggregation"],
  ["..>", "dependency"],
  ["-->", "association"],
  ["--", "link"],
  ["..", "link"],
];

const REL_RE = new RegExp(
  REL_TOKENS.map(([t]) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
);

export function clsRelToken(kind: ClsRelKind): string {
  switch (kind) {
    case "extends":
      return "<|--";
    case "composition":
      return "*--";
    case "aggregation":
      return "o--";
    case "association":
      return "-->";
    case "dependency":
      return "..>";
    case "realizes":
      return "<|..";
    case "link":
      return "--";
  }
}

export interface ClassParse {
  model: ClassModel;
}

export function parseClassDiagram(
  lines: BodyLine[],
): ClassParse | { error: ParseError } {
  const entities: ClsEntity[] = [];
  const byId = new Map<string, ClsEntity>();
  const rels: ClsRel[] = [];
  const extras: string[] = [];
  let counter = 0;

  let blockEntity: ClsEntity | null = null;
  let currentNamespace: string | null = null;

  const ensure = (id: string, n: number, generic: string | null = null): ClsEntity => {
    const existing = byId.get(id);
    if (existing) {
      if (generic && !existing.generic) existing.generic = generic;
      return existing;
    }
    const e: ClsEntity = { id, members: [], generic, namespace: currentNamespace, srcLine: n };
    entities.push(e);
    byId.set(id, e);
    return e;
  };

  /** `Name~T~` -> the class id and its generic parameter as written. */
  const splitGeneric = (name: string): { id: string; generic: string | null } => {
    const m = /^(.+?)((?:~[^~]+~)+)$/.exec(name);
    return m ? { id: m[1] ?? name, generic: m[2] ?? null } : { id: name, generic: null };
  };

  for (const line of lines) {
    if (line.text === null) continue;
    const t = line.text.trim();
    if (t.length === 0) continue;
    const n = line.n;

    if (t === "classDiagram") continue;

    // Inside `class X { ... }` blocks: collect members verbatim.
    if (blockEntity) {
      if (t === "}") {
        blockEntity = null;
        continue;
      }
      blockEntity.members.push(t);
      continue;
    }

    const blockStart = /^class\s+(\S+?)\s*\{\s*$/.exec(t);
    if (blockStart) {
      const g = splitGeneric(blockStart[1] ?? "Class");
      blockEntity = ensure(g.id, n, g.generic);
      continue;
    }

    const classMatch = /^class\s+(\S+)\s*$/.exec(t);
    if (classMatch) {
      const g = splitGeneric(classMatch[1] ?? "Class");
      ensure(g.id, n, g.generic);
      continue;
    }

    // `namespace Name {` groups the classes declared until its `}`.
    const nsMatch = /^namespace\s+(\S+)\s*\{\s*$/.exec(t);
    if (nsMatch) {
      currentNamespace = nsMatch[1] ?? null;
      continue;
    }
    if (t === "}" && currentNamespace !== null) {
      currentNamespace = null;
      continue;
    }

    const memberMatch = new RegExp(`^(${ID_SOURCE})\\s*:\\s*(.+)$`, "u").exec(t);
    if (memberMatch) {
      ensure(memberMatch[1] ?? "Class", n).members.push((memberMatch[2] ?? "").trim());
      continue;
    }

    // Relation with optional quoted cardinalities and label.
    const relMatch = new RegExp(
      `^(${ID_SOURCE})\\s*(?:"([^"]*)"\\s*)?(${REL_RE.source})\\s*(?:"([^"]*)"\\s*)?(${ID_SOURCE})\\s*(?::\\s*(.*))?$`,
      "u",
    ).exec(t);
    if (relMatch) {
      const token = relMatch[3] ?? "";
      const kind = REL_TOKENS.find(([tok]) => tok === token)?.[1];
      if (kind) {
        const from = ensure(relMatch[1] ?? "Class", n);
        const to = ensure(relMatch[5] ?? "Class", n);
        counter += 1;
        rels.push({
          key: `R${counter}`,
          from: from.id,
          to: to.id,
          kind,
          label: relMatch[6] ? unquote(relMatch[6].trim()) : null,
          cardFrom: relMatch[2] ?? null,
          cardTo: relMatch[4] ?? null,
          srcLine: n,
        });
        continue;
      }
    }

    if (ID_RE.test(t)) {
      ensure(t, n);
      continue;
    }

    extras.push(line.text.trim());
  }

  return { model: { kind: "class", entities, rels, extras } };
}

export function serializeClassDiagram(m: ClassModel): string[] {
  const out: string[] = ["classDiagram"];
  const classLines = (e: ClsEntity, indent: string): string[] => {
    const head = `class ${e.id}${e.generic ?? ""}`;
    if (e.members.length > 0) {
      return [`${indent}${head} {`, ...e.members.map((member) => `${indent}  ${member}`), `${indent}}`];
    }
    return [`${indent}${head}`];
  };
  const topLevel = m.entities.filter((e) => e.namespace === null);
  const inNamespace = m.entities.filter((e) => e.namespace !== null);
  for (const e of topLevel) out.push(...classLines(e, ""));
  // Namespaces are emitted with their classes (an empty namespace is not
  // valid mermaid); order follows the first class declared in each.
  const seen = new Set<string>();
  for (const e of inNamespace) {
    const ns = e.namespace ?? "";
    if (seen.has(ns)) continue;
    seen.add(ns);
    out.push(`namespace ${ns} {`);
    for (const member of m.entities.filter((x) => x.namespace === ns)) {
      out.push(...classLines(member, "  "));
    }
    out.push("}");
  }
  for (const r of m.rels) {
    const left = r.cardFrom ? `"${r.cardFrom}" ` : "";
    const right = r.cardTo ? ` "${r.cardTo}"` : "";
    const label = r.label ? ` : ${r.label}` : "";
    out.push(`${r.from} ${left}${clsRelToken(r.kind)}${right} ${r.to}${label}`);
  }
  for (const extra of m.extras) out.push(extra);
  return out;
}
