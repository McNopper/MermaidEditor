// Entity-relationship diagram parser + serializer: entities, attribute
// blocks (type name keys "comment") and the cardinality relationship family
// are structured; classDef/style degrade to verbatim extras.

import { unquote } from "./text";
import type { BodyLine } from "./text";
import type {
  ErAttr,
  ErCard,
  ErEntity,
  ErModel,
  ErRel,
  ParseError,
} from "./types";

const ID_SOURCE = "[A-Za-z_\\p{L}][\\p{L}\\p{N}_-]*";
const ID_RE = new RegExp(`^${ID_SOURCE}$`, "u");

const LEFT_CARDS: Record<string, ErCard> = {
  "|o": "zeroOrOne",
  "||": "exactlyOne",
  "}o": "zeroOrMore",
  "}|": "oneOrMore",
};
const RIGHT_CARDS: Record<string, ErCard> = {
  "o|": "zeroOrOne",
  "||": "exactlyOne",
  "o{": "zeroOrMore",
  // mermaid 13.0.0's parser accepts `|{` here and rejects the `{|` /
  // `|}` spellings older docs show for "one or more" on the right.
  "|{": "oneOrMore",
};
export function leftCardToken(c: ErCard): string {
  for (const [tok, card] of Object.entries(LEFT_CARDS)) {
    if (card === c) return tok;
  }
  return "||";
}
export function rightCardToken(c: ErCard): string {
  for (const [tok, card] of Object.entries(RIGHT_CARDS)) {
    if (card === c) return tok;
  }
  return "||";
}

/** Words mermaid 13 reserves inside an ER relationship line; a label that
 *  is one of them, or holds anything but a plain identifier, must be
 *  quoted (`: "places order"`). */
const ER_RESERVED = new Set(["one", "many", "zero", "or", "more", "o", "x", "pk", "fk", "uk"]);

/** A relationship label as mermaid 13 accepts it. */
export function erLabelText(label: string): string {
  if (/^[A-Za-z_][\w-]*$/.test(label) && !ER_RESERVED.has(label.toLowerCase())) {
    return label;
  }
  return `"${label.replace(/"/g, "#quot;")}"`;
}

export interface ErParse {
  model: ErModel;
}

export function parseErDiagram(
  lines: BodyLine[],
): ErParse | { error: ParseError } {
  const entities: ErEntity[] = [];
  const byId = new Map<string, ErEntity>();
  const rels: ErRel[] = [];
  const extras: string[] = [];
  let counter = 0;
  let blockEntity: ErEntity | null = null;

  const ensure = (id: string, n: number): ErEntity => {
    const existing = byId.get(id);
    if (existing) return existing;
    const e: ErEntity = { id, attrs: [], srcLine: n };
    entities.push(e);
    byId.set(id, e);
    return e;
  };

  const parseAttr = (t: string): ErAttr | null => {
    let rest = t;
    let comment: string | null = null;
    const commentMatch = /\s*"([^"]*)"\s*$/.exec(rest);
    if (commentMatch) {
      comment = commentMatch[1] ?? null;
      rest = rest.slice(0, commentMatch.index);
    }
    const tokens = rest.trim().split(/\s+/).filter((s) => s.length > 0);
    if (tokens.length === 0) return null;
    const keys: string[] = [];
    while (tokens.length > 0) {
      const last = tokens[tokens.length - 1];
      if (last && /^(PK|FK|UK)(,(PK|FK|UK))*$/.test(last)) {
        keys.unshift(...last.split(","));
        tokens.pop();
      } else {
        break;
      }
    }
    if (tokens.length === 1) {
      return { name: tokens[0] ?? "attr", type: null, keys, comment };
    }
    const name = tokens[tokens.length - 1] ?? "attr";
    const type = tokens.slice(0, -1).join(" ");
    return { name, type, keys, comment };
  };

  for (const line of lines) {
    if (line.text === null) continue;
    const t = line.text.trim();
    if (t.length === 0) continue;
    const n = line.n;

    if (t === "erDiagram") continue;

    if (blockEntity) {
      if (t === "}") {
        blockEntity = null;
        continue;
      }
      const attr = parseAttr(t);
      if (attr) blockEntity.attrs.push(attr);
      continue;
    }

    const blockStart = new RegExp(`^(${ID_SOURCE})\\s*\\{\\s*$`, "u").exec(t);
    if (blockStart) {
      blockEntity = ensure(blockStart[1] ?? "Entity", n);
      continue;
    }

    const relMatch = new RegExp(
      `^(${ID_SOURCE})\\s*([|}][o|])\\s*(--|\\.\\.)\\s*([o|][|{])\\s*(${ID_SOURCE})\\s*(?::\\s*(.*))?$`,
      "u",
    ).exec(t);
    if (relMatch) {
      const left = LEFT_CARDS[relMatch[2] ?? ""];
      const right = RIGHT_CARDS[relMatch[4] ?? ""];
      if (left && right) {
        const from = ensure(relMatch[1] ?? "Entity", n);
        const to = ensure(relMatch[5] ?? "Entity", n);
        counter += 1;
        rels.push({
          key: `R${counter}`,
          from: from.id,
          to: to.id,
          left,
          right,
          identifying: relMatch[3] === "--",
          label: relMatch[6] ? unquote(relMatch[6].trim()) : null,
          srcLine: n,
        });
        continue;
      }
    }

    if (ID_RE.test(t)) {
      ensure(t, n);
      continue;
    }

    extras.push(t);
  }

  return { model: { kind: "er", entities, rels, extras } };
}

function attrLine(a: ErAttr): string {
  const parts: string[] = [];
  if (a.type) parts.push(a.type);
  parts.push(a.name);
  if (a.keys.length > 0) parts.push(a.keys.join(","));
  if (a.comment) parts.push(`"${a.comment}"`);
  return parts.join(" ");
}

export function serializeErDiagram(m: ErModel): string[] {
  const out: string[] = ["erDiagram"];
  for (const e of m.entities) {
    if (e.attrs.length > 0) {
      out.push(`${e.id} {`);
      for (const attr of e.attrs) out.push(`  ${attrLine(attr)}`);
      out.push("}");
    } else {
      out.push(e.id);
    }
  }
  for (const r of m.rels) {
    const link = r.identifying ? "--" : "..";
    const label = r.label ? ` : ${erLabelText(r.label)}` : "";
    out.push(
      `${r.from} ${leftCardToken(r.left)}${link}${rightCardToken(r.right)} ${r.to}${label}`,
    );
  }
  for (const extra of m.extras) out.push(extra);
  return out;
}
