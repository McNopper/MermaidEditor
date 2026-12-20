// Sequence diagram parser + serializer: participants/actors, messages,
// notes and autonumber are structured; frames (loop/alt/...), activations
// and anything else stay as verbatim positional raw items, so the text
// round-trips and renders while canvas ops concentrate on top-level items.

import { unquote } from "./text";
import type { BodyLine } from "./text";
import type {
  ParseError,
  SeqArrow,
  SeqMessage,
  SeqNote,
  SeqParticipant,
  SeqRaw,
  SequenceModel,
} from "./types";

/** IDs may contain inner dashes but never end on one (so arrows stick). */
const ID_SOURCE = "[A-Za-z_\\p{L}][\\p{L}\\p{N}_]*(?:-[\\p{L}\\p{N}_]+)*";
const ID_RE = new RegExp(`^${ID_SOURCE}$`, "u");

export function seqArrowToken(a: SeqArrow): string {
  switch (a) {
    case "solid":
      return "->>";
    case "dashed":
      return "-->>";
    case "cross":
      return "-x";
    case "open":
      return "-o";
    case "async":
      return "-)";
    case "asyncDashed":
      return "--)";
    case "bidi":
      return "<->>";
  }
}

function arrowFromToken(t: string): SeqArrow | null {
  switch (t) {
    case "->>":
      return "solid";
    case "-->>":
      return "dashed";
    case "-x":
      return "cross";
    case "--x":
      return "cross"; // dashed cross maps to cross
    case "-o":
      return "open";
    case "--o":
      return "open"; // dashed open maps to open
    case "-)":
      return "async";
    case "--)":
      return "asyncDashed";
    case "<->>":
      return "bidi";
    case "<<->>":
      return "bidi";
    default:
      return null;
  }
}

const ARROW_RE = /<<->>|<->>|-x|--x|-o|--o|--\)|-\)|-->>|->>/;

export interface SequenceParse {
  model: SequenceModel;
}

export function parseSequence(
  lines: BodyLine[],
): SequenceParse | { error: ParseError } {
  const participants: SeqParticipant[] = [];
  const byId = new Map<string, SeqParticipant>();
  const items: (SeqMessage | SeqNote | SeqRaw)[] = [];
  let autonumber = false;
  let counter = 0;

  // `box <title> ... end` groups participants; frames (alt/loop/...) may be
  // nested inside a box, so `end` only closes the box at frame depth zero.
  let currentBox: string | null = null;
  let frameDepth = 0;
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
      frameDepth = 0;
      continue;
    }
    if (t === "end" && currentBox !== null) {
      if (frameDepth > 0) frameDepth -= 1;
      else currentBox = null;
      continue;
    }
    if (currentBox !== null && /^(alt|else|loop|par|and|opt|break|critical|option|rect|box)\b/.test(t)) {
      // Openers nest; else/and/option stay on the same level.
      if (!/^(else|and|option)\b/.test(t)) frameDepth += 1;
    }
    if (t.startsWith("%%")) {
      counter += 1;
      items.push({ key: `R${counter}`, line: line.raw });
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
        items.push({ key: `R${counter}`, line: line.raw });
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
      items.push({
        key: `N${counter}`,
        anchor,
        of,
        text: unquote(((sideMatch ? sideMatch[3] : overMatch?.[2]) ?? "").trim()),
        srcLine: n,
      });
      for (const id of of) if (ID_RE.test(id)) ensureParticipant(id, n);
      continue;
    }

    const msgMatch = new RegExp(
      `^(${ID_SOURCE})\\s*(${ARROW_RE.source})\\s*(${ID_SOURCE})\\s*:\\s*(.*)$`,
      "u",
    ).exec(t);
    if (msgMatch) {
      const arrow = arrowFromToken(msgMatch[2] ?? "");
      if (arrow) {
        const from = ensureParticipant(msgMatch[1] ?? "p", n);
        const to = ensureParticipant(msgMatch[3] ?? "p", n);
        counter += 1;
        items.push({
          key: `M${counter}`,
          from: from.id,
          to: to.id,
          label: unquote((msgMatch[4] ?? "").trim()),
          arrow,
          srcLine: n,
        });
        continue;
      }
    }

    counter += 1;
    items.push({ key: `R${counter}`, line: line.raw });
  }

  return {
    model: { kind: "sequence", autonumber, participants, items },
  };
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
  for (const item of m.items) {
    if ("line" in item) {
      out.push(item.line);
    } else if ("arrow" in item) {
      out.push(`${item.from} ${seqArrowToken(item.arrow)} ${item.to} : ${item.label}`);
    } else if (item.anchor === "over") {
      out.push(`Note over ${item.of.join(",")} : ${item.text}`);
    } else {
      out.push(`Note ${item.anchor} of ${item.of.join(",")} : ${item.text}`);
    }
  }
  return out;
}
