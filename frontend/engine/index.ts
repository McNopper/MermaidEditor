// Parse/serialize orchestrators + re-exports. The parser is deliberately
// lenient: unknown constructs are preserved verbatim, so text round-trips
// and only mermaid's own render (strict) is the authority on validity.

import { parseClassDiagram, serializeClassDiagram } from "./classdiagram";
import { parseErDiagram, serializeErDiagram } from "./erdiagram";
import { parseFlowchart, serializeFlowchart, headAllowedForLine } from "./flowchart";
import { parseGeneric, serializeGeneric } from "./generic";
import { parseMindmap, serializeMindmap } from "./mindmap";
import { parsePie, serializePie } from "./pie";
import { parseQuadrant, serializeQuadrant } from "./quadrant";
import { parseBlock, serializeBlock } from "./block";
import { parseGantt, serializeGantt } from "./gantt";
import { parseTimeline, serializeTimeline } from "./timeline";
import { parseSequence, serializeSequence } from "./sequence";
import { parseStateDiagram, serializeStateDiagram } from "./statediagram";
import { splitLines, maskComments } from "./text";
import { detectType, tierFor } from "./registry";
import type {
  BlockModel,
  MeDoc,
  MeOp,
  ParseResult,
  PinComment,
  PortPin,
  PortSide,
  PortSpec,
  Pt,
} from "./types";
import { applyOp, docStats, classDefNameFor, classDefNameForModel, styleDefNameFor, CLASS_DEF_STARTER } from "./ops";

export { applyOp, docStats, classDefNameFor, classDefNameForModel, styleDefNameFor, CLASS_DEF_STARTER, headAllowedForLine };export { detectType, tierFor, templateFor, DIAGRAM_TYPES } from "./registry";
export { shiftPathD, translatePathD, pointInBox, pathEndpoints } from "./pathsurgery";
export { routeEdge, borderAnchor, borderGapToBox, slideOnSide, laneStepFor, sideNormalOut, sideOfPoint, boxCenter, unionBox, shiftBox, detourRoute, polylinePath, polylineMid, segmentHitsBox, cubicPoint, sampleCubic, samplePolyline, boxesOverlap, labelBoxAt, placeLabel } from "./routing";
export type { Box, RouteEnd, DetourPoint, DetourRoute, SideName, LabelPlacement } from "./routing";
export { applyPinsToModel } from "./pinlayout";
export type {
  PinGraph,
  PinModel,
  PinModelEdge,
  PinModelGroup,
  PinModelNode,
  PinRoutePoint,
  PinSide,
} from "./pinlayout";
export {
  FC_SHAPE_INFO,
  NAMED_SHAPES,
  PALETTE_NAMED_SHORTS,
  isNamedShape,
  namedShape,
  namedShapeName,
  shapeInfoFor,
  shapeDisplayName,
  shapeTooltip,
} from "./shapes";
export type { ShapeInfo, NamedShapeInfo } from "./shapes";
export { seqBranchKeyword, SEQ_ARROWS, SEQ_ARROW_FORMS, seqArrowToken } from "./sequence";
export { allItems } from "./ops";
export {
  gTasks,
  gTaskByKey,
  gTaskTagId,
  gTaskAstId,
  gTitle,
  gSectionOf,
} from "./gantt";
export {
  BLOCK_SHAPES,
  blockStatements,
  blockMentionOf,
  blockStatementOf,
  blockLinkOf,
} from "./block";
export {
  quadPoints,
  quadPointByKey,
  quadTitle,
  quadQuadrant,
  quadAxisStart,
  quadAxisEnd,
  quadLabelText,
  formatCoord,
  clampCoord,
  chartPointOf,
  svgPointOf,
  validQuadStyles,
  QUAD_LABEL_KEYS,
} from "./quadrant";
export type { QuadLabelKey } from "./quadrant";
export { findMermaidFence } from "./mdfence";
export { parseAstId, baseAstId, astNode, astEdge, astGroup } from "./astmap";
export { splitLines } from "./text";
export * from "./types";

/** Parse editor text into the structured document. Never throws. */
export function parseDiagram(text: string): ParseResult {
  try {
    const lines = splitLines(text);

    // 1. YAML frontmatter.
    const frontmatter: string[] = [];
    let idx = 0;
    if ((lines[0] ?? "").trim() === "---") {
      let close = -1;
      for (let j = 1; j < lines.length; j++) {
        if ((lines[j] ?? "").trim() === "---") {
          close = j;
          break;
        }
      }
      if (close > 0) {
        frontmatter.push(...lines.slice(1, close));
        idx = close + 1;
      }
    }

    // 2. %%{init}%% directive (single- or multi-line, first content).
    let init: string | null = null;
    const afterFrontmatter: string[] = [];
    let k = idx;
    let initLines: string[] = [];
    let inInit = false;
    for (; k < lines.length; k++) {
      const line = lines[k] ?? "";
      const t = line.trim();
      if (!inInit) {
        if (t.length === 0 && afterFrontmatter.length === 0) continue;
        if (t.startsWith("%%{")) {
          initLines = [line];
          inInit = true;
          if (t.includes("}%%")) {
            init = initLines.join("\n");
            inInit = false;
          }
          continue;
        }
        afterFrontmatter.push(line);
        continue;
      }
      // Collecting a multi-line init.
      initLines.push(line);
      if (t.includes("}%%")) {
        init = initLines.join("\n");
        inInit = false;
      }
    }
    if (inInit) {
      // Unterminated directive: put it back as content.
      afterFrontmatter.unshift(...initLines);
    }

    // Layout pins for families without official position syntax travel as
    // plain mermaid comment lines (`%% me-pin key@{ x, y }`): extracted here
    // so no family parser ever sees them, re-emitted sorted by the
    // serializer. Last occurrence of a key wins. Other full-line comments
    // are kept too: the structured non-flowchart parsers work on masked
    // lines, so the comments are collected and re-emitted after the body.
    const detected = detectType(afterFrontmatter.join("\n"));
    const keepsCommentsInPlace = detected === "flowchart" || detected === "generic";
    const pins: PinComment[] = [];
    const portPins: PortPin[] = [];
    const comments: string[] = [];
    const contentLines: string[] = [];
    for (const line of afterFrontmatter) {
      const pin = parsePinComment(line);
      if (pin) {
        const at = pins.findIndex((p) => p.key === pin.key);
        if (at >= 0) pins[at] = pin;
        else pins.push(pin);
        continue;
      }
      const portPin = parsePortPinComment(line);
      if (portPin) {
        const at = portPins.findIndex((p) => p.key === portPin.key);
        if (at >= 0) portPins[at] = portPin;
        else portPins.push(portPin);
        continue;
      }
      if (!keepsCommentsInPlace && /^\s*%%(?!\{)/.test(line)) {
        comments.push(line);
      } else {
        contentLines.push(line);
      }
    }
    pins.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    portPins.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    // 3. Detect + parse. Flowchart positions persist as official mermaid
    //    v13 pin syntax (`A@{ x: 40, y: 120 }`); every other visual family
    //    persists them as the comment pins extracted above.
    const type = detected;
    const body = maskComments(contentLines);

    let model: MeDoc["model"];
    let degraded = false;
    switch (type) {
      case "flowchart": {
        const r = parseFlowchart(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        degraded = r.model.extras.length > 0;
        break;
      }
      case "sequence": {
        const r = parseSequence(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        // Frames are structured; only verbatim lines limit the canvas ops.
        const hasRaw = (xs: typeof r.model.items): boolean =>
          xs.some((i) => "line" in i || ("kind" in i && hasRaw(i.branches.flatMap((b) => b.items))));
        degraded = hasRaw(r.model.items);
        break;
      }
      case "class": {
        const r = parseClassDiagram(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        degraded = r.model.extras.length > 0;
        break;
      }
      case "state": {
        const r = parseStateDiagram(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        degraded = r.model.extras.length > 0;
        break;
      }
      case "er": {
        const r = parseErDiagram(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        degraded = r.model.extras.length > 0;
        break;
      }
      case "mindmap": {
        const r = parseMindmap(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        break;
      }
      case "pie": {
        const r = parsePie(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        break;
      }
      case "quadrant": {
        const r = parseQuadrant(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        // A statement kept verbatim limits nothing here (points, labels and
        // positions are structured), but it counts as unparsed text.
        degraded = r.model.statements.some((s) => s.kind === "raw");
        break;
      }
      case "timeline": {
        const r = parseTimeline(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        degraded = r.model.items.some((s) => s.kind === "raw");
        break;
      }
      case "gantt": {
        const r = parseGantt(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        degraded = r.model.statements.some((s) => s.kind === "raw");
        break;
      }
      case "block": {
        const r = parseBlock(body);
        if ("error" in r) return { ok: false, error: r.error };
        model = r.model;
        const raws = (items: BlockModel["items"]): boolean =>
          items.some((s) => s.kind === "raw" || (s.kind === "composite" && raws(s.items)));
        degraded = raws(r.model.items);
        break;
      }
      default: {
        model = parseGeneric(body).model;
        break;
      }
    }

    const doc: MeDoc = {
      type,
      tier: tierFor(type),
      frontmatter,
      init,
      model,
      degraded,
      pins,
      portPins,
      comments,
    };
    return { ok: true, doc };
  } catch (e) {
    return {
      ok: false,
      error: { message: e instanceof Error ? e.message : String(e) },
    };
  }
}

const PIN_COMMENT_RE =
  /^\s*%%\s*me-pin\s+([^\s@]+)@\{\s*x:\s*(-?\d+)\s*,\s*y:\s*(-?\d+)\s*\}\s*$/;

/** Parse one `%% me-pin key@{ x, y }` line; null when it is not one. */
export function parsePinComment(line: string): PinComment | null {
  const m = PIN_COMMENT_RE.exec(line);
  if (!m) return null;
  return {
    key: m[1] ?? "",
    x: Number(m[2]),
    y: Number(m[3]),
  };
}

/** The canonical text form of a comment pin (deterministic). */
export function pinCommentLine(pin: PinComment): string {
  return `%% me-pin ${pin.key}@{ x: ${pin.x}, y: ${pin.y} }`;
}

/** `%% me-port <key> source=<side>[:offset] target=<side>[:offset]` - the
 *  connection choice of one edge (`offset` optional: mermaid's own side
 *  placement). */
const PORT_COMMENT_RE = /^\s*%%\s*me-port\s+(\S+)\s+(.*?)\s*$/u;
const PORT_SPEC_PART = (name: string): RegExp =>
  new RegExp(`(?:^|\\s)${name}=(top|right|bottom|left)(?::(-?\\d+(?:\\.\\d+)?))?(?=\\s|$)`, "u");

export function parsePortPinComment(line: string): PortPin | null {
  const m = PORT_COMMENT_RE.exec(line);
  if (!m) return null;
  const rest = m[2] ?? "";
  const spec = (name: string): PortPin["source"] => {
    const hit = PORT_SPEC_PART(name).exec(rest);
    if (!hit) return undefined;
    const side = hit[1] as PortSide;
    return hit[2] !== undefined ? { side, offset: Number(hit[2]) } : { side };
  };
  const source = spec("source");
  const target = spec("target");
  if (!source && !target) return null;
  return {
    key: m[1] ?? "",
    ...(source ? { source } : {}),
    ...(target ? { target } : {}),
  };
}

export function portPinCommentLine(pin: PortPin): string {
  const part = (name: string, s: PortSpec | undefined): string =>
    s ? ` ${name}=${s.side}${s.offset !== undefined ? `:${Math.round(s.offset * 100) / 100}` : ""}` : "";
  return `%% me-port ${pin.key}${part("source", pin.source)}${part("target", pin.target)}`;
}

/** All `%% me-port` lines of a text, sorted by key (last occurrence of a
 *  key wins). Used by `parseDiagram` and by the renderers that feed the
 *  pin-aware layout before `mermaid.render`. */
export function extractPortPins(text: string): PortPin[] {
  const out: PortPin[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const p = parsePortPinComment(line);
    if (!p) continue;
    const at = out.findIndex((q) => q.key === p.key);
    if (at >= 0) out[at] = p;
    else out.push(p);
  }
  out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

export { portPinKey, portPinKeyOfEdge } from "./flowchart";

/** Serialize the document back to editor text. Deterministic. */export function serializeDiagram(doc: MeDoc): string {
  const out: string[] = [];
  if (doc.frontmatter.length > 0) {
    out.push("---", ...doc.frontmatter, "---");
  }
  if (doc.init !== null) out.push(doc.init);

  switch (doc.model.kind) {
    case "flowchart":
      out.push(...serializeFlowchart(doc.model));
      break;
    case "sequence":
      out.push(...serializeSequence(doc.model));
      break;
    case "class":
      out.push(...serializeClassDiagram(doc.model));
      break;
    case "state":
      out.push(...serializeStateDiagram(doc.model));
      break;
    case "er":
      out.push(...serializeErDiagram(doc.model));
      break;
    case "mindmap":
      out.push(...serializeMindmap(doc.model));
      break;
    case "pie":
      out.push(...serializePie(doc.model));
      break;
    case "quadrant":
      out.push(...serializeQuadrant(doc.model));
      break;
    case "timeline":
      out.push(...serializeTimeline(doc.model));
      break;
    case "gantt":
      out.push(...serializeGantt(doc.model));
      break;
    case "block":
      out.push(...serializeBlock(doc.model));
      break;
    case "text":
      out.push(...serializeGeneric(doc.model));
      break;
  }
  // Kept comments follow the body (families whose parsers mask them), then
  // the comment-carried layout pins, sorted by key.
  if (doc.comments.length > 0) out.push(...doc.comments);
  for (const pin of doc.pins) out.push(pinCommentLine(pin));
  const portPins = [...(doc.portPins ?? [])].sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  );
  for (const p of portPins) out.push(portPinCommentLine(p));

  // No unconditional trailing newline: round-trip identity holds for text
  // with or without one (file writes add it when saving).
  return out.join("\n");
}

/** Apply one visual edit: returns the new document. */
export function editDoc(doc: MeDoc, op: MeOp): MeDoc {
  return applyOp(doc, op);
}

/** Pin one node at an absolute position (used by the canvas drag commit). */
export function pinNode(doc: MeDoc, key: string, pt: Pt): MeDoc {
  return applyOp(doc, { op: "movePin", key, pt });
}
