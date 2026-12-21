// Class diagram parser + serializer: classes, members (block and colon
// forms), the relation family and the styling statements (`classDef`,
// `class Name:::cls`, `style`) are structured; note, namespace and
// stereotypes degrade to verbatim extras. In this family a class is
// attached only as `class Name:::cls` (the flowchart's `class A,B cls`
// declares a junk class named "A B cls" here) - mermaid's own grammar.

import { unquote } from "./text";
import type { BodyLine } from "./text";
import type {
  ClassModel,
  ClsEntity,
  ClsRel,
  ClsRelKind,
  ParseError,
  StyleDef,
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
  const classDefs: StyleDef[] = [];
  const extras: string[] = [];
  const pendingStyles = new Map<string, { styleText: string; srcLine: number; raw: string }>();
  let counter = 0;

  let blockEntity: ClsEntity | null = null;
  let currentNamespace: string | null = null;

  const ensure = (id: string, n: number, generic: string | null = null): ClsEntity => {
    const existing = byId.get(id);
    if (existing) {
      if (generic && !existing.generic) existing.generic = generic;
      return existing;
    }
    const e: ClsEntity = { id, members: [], generic, namespace: currentNamespace, classes: [], styleText: null, srcLine: n };
    entities.push(e);
    byId.set(id, e);
    return e;
  };

  /** `Name~T~` -> the class id and its generic parameter as written. */
  const splitGeneric = (name: string): { id: string; generic: string | null } => {
    const m = /^(.+?)((?:~[^~]+~)+)$/.exec(name);
    return m ? { id: m[1] ?? name, generic: m[2] ?? null } : { id: name, generic: null };
  };

  /** `Name:::cls` -> the declaration's name part and the class it carries. */
  const splitMarker = (name: string): { name: string; cls: string | null } => {
    const at = name.lastIndexOf(":::");
    return at > 0
      ? { name: name.slice(0, at), cls: name.slice(at + 3) || null }
      : { name, cls: null };
  };

  /** `class Name[:::cls]` as a declaration: the entity (created here - the
   *  statement declares it) and the classes the markers attach. Each
   *  application is kept (mermaid counts them). */
  const declare = (raw: string, n: number): ClsEntity => {
    const marked = splitMarker(raw);
    const g = splitGeneric(marked.name);
    const e = ensure(g.id, n, g.generic);
    if (marked.cls) e.classes.push(marked.cls);
    return e;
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
      blockEntity = declare(blockStart[1] ?? "Class", n);
      continue;
    }

    const classMatch = /^class\s+(\S+)\s*$/.exec(t);
    if (classMatch) {
      declare(classMatch[1] ?? "Class", n);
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

    // `style <id> <styles>`: the entity's own style. Kept for the end of
    // the parse - the statement may name a class declared later - and
    // dropped verbatim when no such class exists (mermaid ignores it too).
    const style = /^style\s+(\S+)\s+(.+?)\s*$/.exec(t);
    if (style) {
      pendingStyles.set(style[1] ?? "", {
        styleText: (style[2] ?? "").replace(/;\s*$/, ""),
        srcLine: n,
        raw: t,
      });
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

  for (const [id, style] of pendingStyles) {
    const entity = byId.get(id);
    if (entity) entity.styleText = style.styleText;
    else extras.push(style.raw);
  }

  return { model: { kind: "class", entities, rels, classDefs, extras } };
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
  // Styling last, in statement-kind order (deterministic): the definitions,
  // then the classes each entity carries (`class Name:::cls` is the only
  // attachment form this family has), then the entities' own styles.
  for (const def of m.classDefs) out.push(`classDef ${def.name} ${def.styleText}`);
  for (const e of m.entities) {
    for (const cls of e.classes) out.push(`class ${e.id}${e.generic ?? ""}:::${cls}`);
    if (e.styleText) out.push(`style ${e.id} ${e.styleText}`);
  }
  for (const extra of m.extras) out.push(extra);
  return out;
}
