// Sequence diagram parser + serializer: participants/actors (with `box`
// grouping), messages, notes, autonumber and frames (loop/alt/par/opt/
// break/critical/rect, nesting) are structured; activations and anything
// else stay as verbatim positional raw items, so the text round-trips and
// renders while canvas ops work on every structured element.

import { unquote } from "./text";
import type { BodyLine } from "./text";
import type {
  ParseError,
  SeqArrow,
  SeqFrame,
  SeqFrameKind,
  SeqItem,
  SeqMessage,
  SeqParticipant,
  SequenceModel,
} from "./types";

/** IDs may contain inner dashes but never end on one (so arrows stick). */
const ID_SOURCE = "[A-Za-z_\\p{L}][\\p{L}\\p{N}_]*(?:-[\\p{L}\\p{N}_]+)*";
const ID_RE = new RegExp(`^${ID_SOURCE}$`, "u");

/**
 * Every sequence arrow mermaid v13 accepts: token, engine kind, and the
 * docs' own description - in the docs table's order. Verified against the
 * pinned renderer: the eight half-arrows the docs list with a bare `|` or
 * `\` (`-|`, `|-`, `-\`, `\-` and their dotted forms) are syntax errors in
 * 13.0.0 and are not offered. The contract test renders each token.
 */
export const SEQ_ARROW_FORMS: ReadonlyArray<readonly [token: string, kind: SeqArrow, name: string]> = [
  ["->", "solidLine", "Solid line without arrow"],
  ["-->", "dashedLine", "Dotted line without arrow"],
  ["->>", "solid", "Solid line with arrowhead"],
  ["-->>", "dashed", "Dotted line with arrowhead"],
  ["<<->>", "bidi", "Solid line with bidirectional arrowheads"],
  ["<<-->>", "dashedBidi", "Dotted line with bidirectional arrowheads"],
  ["-x", "cross", "Solid line with a cross at the end"],
  ["--x", "dashedCross", "Dotted line with a cross at the end"],
  ["-)", "async", "Solid line with an open arrow at the end (async)"],
  ["--)", "asyncDashed", "Dotted line with an open arrow at the end (async)"],
  ["-|/", "solidHalfBottom", "Solid line with bottom half arrowhead"],
  ["--|/", "dashedHalfBottom", "Dotted line with bottom half arrowhead"],
  ["/|-", "solidRevHalfTop", "Solid line with reverse top half arrowhead"],
  ["/|--", "dashedRevHalfTop", "Dotted line with reverse top half arrowhead"],
  ["-//", "solidStickBottom", "Solid line with bottom stick half arrowhead"],
  ["--//", "dashedStickBottom", "Dotted line with bottom stick half arrowhead"],
  ["//-", "solidRevStickTop", "Solid line with reverse top stick half arrowhead"],
  ["//--", "dashedRevStickTop", "Dotted line with reverse top stick half arrowhead"],
];

/** The arrow choices for the properties panel: kind and official name. */
export const SEQ_ARROWS: ReadonlyArray<readonly [SeqArrow, string]> = SEQ_ARROW_FORMS.map(
  ([, kind, name]) => [kind, name],
);

const TOKEN_BY_KIND = new Map(SEQ_ARROW_FORMS.map(([token, kind]) => [kind, token]));

export function seqArrowToken(a: SeqArrow): string {
  return TOKEN_BY_KIND.get(a) ?? "->>";
}

function arrowFromToken(t: string): SeqArrow | null {
  return SEQ_ARROW_FORMS.find(([token]) => token === t)?.[1] ?? null;
}

// Longest token first, so `->>` is never read as `->` followed by `>`.
const ARROW_RE = new RegExp(
  [...SEQ_ARROW_FORMS]
    .map(([token]) => token)
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|"),
);

export interface SequenceParse {
  model: SequenceModel;
}

export function parseSequence(
  lines: BodyLine[],
): SequenceParse | { error: ParseError } {
  const participants: SeqParticipant[] = [];
  const byId = new Map<string, SeqParticipant>();
  const items: SeqItem[] = [];
  let autonumber = false;
  let counter = 0;

  // `box <title> ... end` groups participants; frames (loop/alt/...) nest
  // inside everything, so `end` closes the innermost frame first and the
  // box only when no frame is open.
  let currentBox: string | null = null;
  const frameStack: SeqFrame[] = [];
  /** Items go to the innermost open frame branch, else to the top level. */
  const push = (item: SeqItem): void => {
    const top = frameStack[frameStack.length - 1];
    const branch = top?.branches[top.branches.length - 1];
    if (branch) branch.items.push(item);
    else items.push(item);
  };
  const ensureParticipant = (id: string, n: number): SeqParticipant => {
    const existing = byId.get(id);
    if (existing) return existing;
    const p: SeqParticipant = { id, label: id, actor: false, box: currentBox, srcLine: n };
    participants.push(p);
    byId.set(id, p);
    return p;
  };

  for (const line of lines) {
    if (line.text === null) continue;
    const t = line.text.trim();
    if (t.length === 0) continue;
    const n = line.n;

    if (t === "sequenceDiagram") continue;
    if (t === "autonumber") {
      autonumber = true;
      continue;
    }
    const boxMatch = /^box\s+(.+)$/.exec(t);
    if (boxMatch) {
      currentBox = (boxMatch[1] ?? "").trim();
      continue;
    }
    // Frames: `loop x`, `alt x`, `par x`, `opt x`, `break x`,
    // `critical x`, `rect rgb(...)`; `else`/`and`/`option` open the next
    // branch of the innermost frame; `end` closes it. The keyword must be
    // a whole word (mermaid's lexer knows `participant`/`option` as their
    // own tokens, so `par` never matches inside `participant`).
    const frameMatch = /^(loop|alt|par|opt|break|critical|rect)(?:\s+(.*))?$/.exec(t);
    if (frameMatch) {
      const kind = frameMatch[1] as SeqFrameKind;
      const label = (frameMatch[2] ?? "").trim();
      counter += 1;
      const frame: SeqFrame = {
        key: `F${counter}`,
        kind,
        branches: [{ label: label.length > 0 ? label : null, items: [] }],
        srcLine: n,
      };
      push(frame);
      frameStack.push(frame);
      continue;
    }
    const branchMatch = /^(else|and|option)(?:\s+(.*))?$/.exec(t);
    if (branchMatch && frameStack.length > 0) {
      const top = frameStack[frameStack.length - 1] as SeqFrame;
      const label = (branchMatch[2] ?? "").trim();
      top.branches.push({ label: label.length > 0 ? label : null, items: [] });
      continue;
    }
    if (t === "end" && (frameStack.length > 0 || currentBox !== null)) {
      if (frameStack.length > 0) frameStack.pop();
      else currentBox = null;
      continue;
    }
    if (t.startsWith("%%")) {
      counter += 1;
      push({ key: `R${counter}`, line: line.raw });
      continue;
    }

    const partMatch = /^(participant|actor)\s+(.+)$/.exec(t);
    if (partMatch) {
      const rest = (partMatch[2] ?? "").trim();
      const asMatch = new RegExp(`^(${ID_SOURCE})\\s+as\\s+(.+)$`, "u").exec(rest);
      if (asMatch) {
        const p = ensureParticipant(asMatch[1] ?? "p", n);
        p.label = unquote((asMatch[2] ?? "").trim());
        p.actor = partMatch[1] === "actor";
      } else if (ID_RE.test(rest)) {
        ensureParticipant(rest, n).actor = partMatch[1] === "actor";
      } else {
        counter += 1;
        push({ key: `R${counter}`, line: line.raw });
      }
      continue;
    }

    // mermaid accepts `Note` and `note`; the anchor is left/right/over.
    const sideMatch = /^note\s+(left|right)\s+of\s+(.+?)\s*:\s*(.+)$/i.exec(t);
    const overMatch = sideMatch ? null : /^note\s+over\s+(.+?)\s*:\s*(.+)$/i.exec(t);
    if (sideMatch || overMatch) {
      const anchor = (sideMatch ? sideMatch[1] : "over") as "left" | "right" | "over";
      const of = ((sideMatch ? sideMatch[2] : overMatch?.[1]) ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      counter += 1;
      push({
        key: `N${counter}`,
        anchor,
        of,
        text: unquote(((sideMatch ? sideMatch[3] : overMatch?.[2]) ?? "").trim()),
        srcLine: n,
      });
      for (const id of of) if (ID_RE.test(id)) ensureParticipant(id, n);
      continue;
    }

    // A message: `from [()] arrow [+|-] [()] to : text`. The `()` are
    // central-connection markers; the `+`/`-` right after the arrow is the
    // activation shortcut. mermaid 13 accepts either, never both on one
    // message - a line combining them stays verbatim (as do the arrow
    // forms it rejects), so the renderer reports it instead of the editor
    // rewriting it into something else.
    const msgMatch = new RegExp(
      `^(${ID_SOURCE})\\s*(\\(\\))?\\s*(${ARROW_RE.source})([+-])?\\s*(\\(\\))?\\s*(${ID_SOURCE})\\s*:\\s*(.*)$`,
      "u",
    ).exec(t);
    if (msgMatch) {
      const arrow = arrowFromToken(msgMatch[3] ?? "");
      const central = Boolean(msgMatch[2]) || Boolean(msgMatch[5]);
      const act = msgMatch[4];
      if (arrow && !(central && act)) {
        const from = ensureParticipant(msgMatch[1] ?? "p", n);
        const to = ensureParticipant(msgMatch[6] ?? "p", n);
        counter += 1;
        const msg: SeqMessage = {
          key: `M${counter}`,
          from: from.id,
          to: to.id,
          label: unquote((msgMatch[7] ?? "").trim()),
          arrow,
          srcLine: n,
        };
        if (msgMatch[2]) msg.centralFrom = true;
        if (msgMatch[5]) msg.centralTo = true;
        if (act === "+" || act === "-") msg.act = act;
        push(msg);
        continue;
      }
    }

    counter += 1;
    push({ key: `R${counter}`, line: line.raw });
  }

  return {
    model: { kind: "sequence", autonumber, participants, items },
  };
}

/** The keyword that opens the next branch of a frame (null: single-branch). */
export function seqBranchKeyword(kind: SeqFrameKind): "else" | "and" | "option" | null {
  switch (kind) {
    case "alt":
      return "else";
    case "par":
      return "and";
    case "critical":
      return "option";
    default:
      return null;
  }
}

function serializeItems(items: SeqItem[], indent: string, out: string[]): void {
  for (const item of items) {
    if ("line" in item) {
      out.push(indent + item.line.trim());
    } else if ("arrow" in item) {
      // canonical: markers glued (`A()->>()B`), the activation shortcut
      // right after the arrow (`A ->>+B`) - both verified renderable forms
      const head = item.centralFrom ? `${item.from}()` : item.from;
      const tail = item.centralTo ? `${seqArrowToken(item.arrow)}()` : `${seqArrowToken(item.arrow)}${item.act ?? ""}`;
      out.push(`${indent}${head} ${tail} ${item.to} : ${item.label}`);
    } else if ("kind" in item) {
      const first = item.branches[0];
      out.push(`${indent}${item.kind}${first?.label ? ` ${first.label}` : ""}`);
      if (first) serializeItems(first.items, `${indent}    `, out);
      const sep = seqBranchKeyword(item.kind);
      for (const branch of item.branches.slice(1)) {
        if (sep) out.push(`${indent}${sep}${branch.label ? ` ${branch.label}` : ""}`);
        else {
          // A branch the frame kind cannot express stays as a comment, so
          // no content is lost.
          out.push(`${indent}%% ${branch.label ?? ""}`);
        }
        serializeItems(branch.items, `${indent}    `, out);
      }
      out.push(`${indent}end`);
    } else if (item.anchor === "over") {
      out.push(`${indent}Note over ${item.of.join(",")} : ${item.text}`);
    } else {
      out.push(`${indent}Note ${item.anchor} of ${item.of.join(",")} : ${item.text}`);
    }
  }
}

export function serializeSequence(m: SequenceModel): string[] {
  const out: string[] = ["sequenceDiagram"];
  if (m.autonumber) out.push("autonumber");
  // Participants keep their declaration order; a `box ... end` opens at
  // its first participant and closes when the box changes (or at the end).
  let openBox: string | null | undefined = undefined;
  for (const p of m.participants) {
    const box = p.box ?? null;
    if (box !== openBox) {
      if (openBox) out.push("end");
      openBox = box;
      if (box) out.push(`box ${box}`);
    }
    if (p.label && p.label !== p.id) {
      out.push(`${p.actor ? "actor" : "participant"} ${p.id} as ${p.label}`);
    } else {
      out.push(`${p.actor ? "actor" : "participant"} ${p.id}`);
    }
  }
  if (openBox) out.push("end");
  serializeItems(m.items, "", out);
  return out;
}
