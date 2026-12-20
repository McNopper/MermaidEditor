// Sequence diagram layout surgery for participant drags. Mermaid positions
// every sequence element with absolute coordinates: actor boxes and
// lifelines per participant, message lines between lifelines (with text,
// arrowhead and sequence number), and notes spanning participants. Moving
// a participant horizontally (the only meaningful drag in a sequence)
// rewrites those coordinates relative to the bases collected at render, so
// live shifts never compound.

import type { MeDoc } from "../engine/types";
import { allItems } from "../engine/ops";

interface MessageFacts {
  from: string;
  to: string;
  line: SVGLineElement | null;
  baseX1: number;
  baseX2: number;
  text: SVGTextElement | null;
  baseTextX: number;
  arrow: SVGPolygonElement | SVGPolylineElement | null;
  basePoints: Array<[number, number]>;
  numCircle: SVGCircleElement | null;
  baseCircleX: number;
  numText: SVGTextElement | null;
  baseNumX: number;
}

interface NoteFacts {
  over: string[];
  rect: SVGRectElement | null;
  baseX: number;
  baseW: number;
  text: SVGTextElement | null;
  baseTextX: number;
}

export interface SequenceFacts {
  messages: MessageFacts[];
  notes: NoteFacts[];
}

function parsePoints(el: SVGPolygonElement | SVGPolylineElement): Array<[number, number]> {
  const pts = el.getAttribute("points") ?? "";
  return pts
    .trim()
    .split(/\s+/)
    .map((p) => {
      const [x, y] = p.split(",").map(Number);
      return [x ?? 0, y ?? 0] as [number, number];
    });
}

/** Collect the sequence DOM facts (bases) for the current render. */
export function collectSequenceFacts(doc: MeDoc, svg: SVGSVGElement): SequenceFacts {
  const facts: SequenceFacts = { messages: [], notes: [] };
  if (doc.model.kind !== "sequence") return facts;
  // Messages with the same from/to pair share one data-ast: consume the
  // matching groups in document order.
  const groups = new Map<string, Element[]>();
  for (const g of svg.querySelectorAll('g.message[data-ast^="m:"]')) {
    const ast = g.getAttribute("data-ast") ?? "";
    const list = groups.get(ast) ?? [];
    list.push(g);
    groups.set(ast, list);
  }
  const noteGroups = [...svg.querySelectorAll("g.notes > g")];
  // document order, frames' contents included (pre-order = render order)
  for (const item of allItems(doc.model.items)) {
    if ("arrow" in item) {
      const g = groups.get(`m:${item.from}>${item.to}`)?.shift() ?? null;
      const line = (g?.querySelector("line") as SVGLineElement | null) ?? null;
      const text = (g?.querySelector("text.messageText") as SVGTextElement | null) ?? null;
      const arrow = (g?.querySelector("polygon, polyline") as
        | SVGPolygonElement
        | SVGPolylineElement
        | null) ?? null;
      const numCircle = (g?.querySelector("circle.sequenceNumberCircle") as SVGCircleElement | null) ?? null;
      const numText = (g?.querySelector("text.sequenceNumber") as SVGTextElement | null) ?? null;
      facts.messages.push({
        from: item.from,
        to: item.to,
        line,
        baseX1: Number(line?.getAttribute("x1") ?? 0),
        baseX2: Number(line?.getAttribute("x2") ?? 0),
        text,
        baseTextX: Number(text?.getAttribute("x") ?? 0),
        arrow,
        basePoints: arrow ? parsePoints(arrow) : [],
        numCircle,
        baseCircleX: Number(numCircle?.getAttribute("cx") ?? 0),
        numText,
        baseNumX: Number(numText?.getAttribute("x") ?? 0),
      });
    } else if ("of" in item) {
      // Mermaid keys notes with its own ids; the model notes and the
      // rendered note groups share the document order.
      const g = noteGroups.shift() ?? svg.querySelector(`[data-id="note:${item.key}"]`);
      const rect = (g?.querySelector("rect") as SVGRectElement | null) ?? null;
      const text = (g?.querySelector("text") as SVGTextElement | null) ?? null;
      facts.notes.push({
        over: item.of,
        rect,
        baseX: Number(rect?.getAttribute("x") ?? 0),
        baseW: Number(rect?.getAttribute("width") ?? 0),
        text,
        baseTextX: Number(text?.getAttribute("x") ?? 0),
      });
    }
  }
  return facts;
}

/** Horizontal shifts per participant (cumulative since the render): each
 *  message's line ends, label, arrowhead and sequence number follow its
 *  participants, and notes over them stretch or slide. Everything is
 *  recomputed from the collected bases, so repeated calls never compound. */
export function applySequenceShifts(
  facts: SequenceFacts | null,
  shifts: Map<string, number>,
): void {
  if (!facts) return;
  for (const m of facts.messages) {
    const sFrom = shifts.get(m.from) ?? 0;
    const sTo = shifts.get(m.to) ?? 0;
    if (sFrom === 0 && sTo === 0) continue;
    if (m.line) {
      m.line.setAttribute("x1", String(m.baseX1 + sFrom));
      m.line.setAttribute("x2", String(m.baseX2 + sTo));
    }
    m.text?.setAttribute("x", String(m.baseTextX + (sFrom + sTo) / 2));
    if (m.arrow && m.from !== m.to) {
      const pts = m.basePoints.map(([x, y]) => `${x + sTo},${y}`).join(" ");
      m.arrow.setAttribute("points", pts);
    }
    m.numCircle?.setAttribute("cx", String(m.baseCircleX + sFrom));
    m.numText?.setAttribute("x", String(m.baseNumX + sFrom));
  }
  for (const n of facts.notes) {
    let sx = 0;
    let sw = 0;
    n.over.forEach((pid, i) => {
      const s = shifts.get(pid) ?? 0;
      if (i === 0) sx += s;
      if (i === n.over.length - 1) sw += s;
    });
    if (sx === 0 && sw === 0) continue;
    if (n.rect) {
      n.rect.setAttribute("x", String(n.baseX + sx));
      n.rect.setAttribute("width", String(n.baseW + sw - sx));
    }
    n.text?.setAttribute("x", String(n.baseTextX + (sx + sw) / 2));
  }
}
