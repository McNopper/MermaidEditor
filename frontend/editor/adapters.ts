// Adapters: map rendered SVG elements to model entity keys, using mermaid
// v13's official `data-ast` attributes ("n:A", "e:A>B", "s:one",
// "m:Alice>Bob") with label-text fallbacks for renderers that do not tag a
// construct. Pure DOM reading - no mutation here.

import { parseAstId } from "../engine/astmap";
import {
  allItems,
  blockLinkOf,
  blockMentionOf,
  blockStatements,
  gTasks,
  gTaskAstId,
  quadAxisEnd,
  quadAxisStart,
  quadPoints,
  quadQuadrant,
  quadTitle,
} from "../engine";
import { unionBox } from "../engine/routing";
import type { Box } from "../engine/routing";
import type { GanttModel, MeDoc, QuadrantModel, SeqFrame, TlPeriod, TimelineModel } from "../engine/types";
import { rootRect } from "./edges";

export interface EdgeElements {
  path: SVGPathElement | SVGLineElement | null;
  label: SVGGElement | null;
}

export interface EntityMap {
  nodes: Map<string, SVGGElement>;
  edges: Map<string, EdgeElements>;
  groups: Map<string, SVGGElement>;
  /** Hit/selection boxes of groups whose hit area is not a drawn rect, in
   *  svg-root user units, keyed by group key: sequence frames (their label
   *  box, so the messages inside stay clickable) and quadrant chart labels
   *  (their text, so the plot stays free for panning and for its points). */
  groupHitBoxes: Map<string, Box>;
  /** Hit boxes of nodes whose hit area is not their element's own box, in
   *  svg-root user units: a gantt task's bar and its label together. */
  nodeHitBoxes: Map<string, Box>;
  /** A quadrant chart's plot square (the four quadrant rects) in svg-root
   *  user units; null for every other family. */
  plotBox: Box | null;
  /** Document order of the mapped edge keys (labels zip against it). */
  edgeOrder: string[];
}

/**
 * Climb from a data-ast element to the outermost <g> with the same bbox:
 * the container that can carry a transform for the whole entity.
 */
export function positionalContainer(el: Element): Element {
  let node = el;
  if (typeof (node as SVGGElement).getBBox !== "function") {
    return node.parentElement ?? node;
  }
  while (node.parentElement && node.parentElement.tagName.toLowerCase() !== "svg") {
    const parent = node.parentElement;
    if (typeof (parent as unknown as { getBBox?: unknown }).getBBox !== "function") break;
    try {
      const a = (node as unknown as SVGGElement).getBBox();
      const b = (parent as unknown as SVGGElement).getBBox();
      const same =
        Math.abs(a.x - b.x) < 0.5 &&
        Math.abs(a.y - b.y) < 0.5 &&
        Math.abs(a.width - b.width) < 0.5 &&
        Math.abs(a.height - b.height) < 0.5;
      if (!same) break;
      node = parent;
    } catch {
      break;
    }
  }
  return node;
}

function nearest(el: Element, predicate: (e: Element) => boolean): Element | null {
  let cur: Element | null = el;
  while (cur) {
    if (predicate(cur)) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function textContentOf(el: Element): string {
  return (el.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** Locate elements whose label text equals the given string (fallback). */
export function findByLabel(
  svg: SVGSVGElement,
  label: string,
  structural: (e: Element) => boolean,
): Element | null {
  const texts = svg.querySelectorAll("text, span");
  const want = label.replace(/\s+/g, " ").trim().toLowerCase();
  for (const t of texts) {
    if (textContentOf(t).toLowerCase() === want) {
      const host = nearest(t, structural);
      if (host && host !== svg) return host;
    }
  }
  return null;
}

const isG = (e: Element): boolean => e.tagName.toLowerCase() === "g";

export function mapEntities(doc: MeDoc, svg: SVGSVGElement): EntityMap {
  const map: EntityMap = {
    nodes: new Map(),
    edges: new Map(),
    groups: new Map(),
    groupHitBoxes: new Map(),
    nodeHitBoxes: new Map(),
    plotBox: null,
    edgeOrder: [],
  };
  const tagged = svg.querySelectorAll("[data-ast]");
  const edgeMatches = new Map<string, EdgeElements>();
  // Parallel edges (the same from/to twice) produce identical data-ast
  // tokens; consume model edges per DOM occurrence in order, so every
  // parallel instance maps to its own path (first-match-by-pair would
  // collapse them and silently drop the extras from drag/hit mapping).
  const edgeQueues = new Map<string, string[]>();
  const queueEdge = (pair: string, id: string): void => {
    const q = edgeQueues.get(pair) ?? [];
    q.push(id);
    edgeQueues.set(pair, q);
  };
  if (doc.model.kind === "flowchart") {
    for (const e of doc.model.edges) queueEdge(`${e.from}>${e.to}`, e.id);
  } else if (doc.model.kind === "sequence") {
    // Messages with the same pair (the usual case inside frames: `A->>B` in
    // every branch) share one data-ast; queue them in document order.
    for (const i of allItems(doc.model.items)) {
      if ("arrow" in i) queueEdge(`${i.from}>${i.to}`, i.key);
    }
  } else if (doc.model.kind === "class" || doc.model.kind === "state" || doc.model.kind === "er") {
    for (const r of doc.model.rels) queueEdge(`${r.from}>${r.to}`, r.key);
  } else if (doc.model.kind === "quadrant") {
    // Points are tagged `pt:<name>`; the renderer lists the LAST-declared
    // first (the first declared is drawn on top), so each name's points -
    // duplicates of a name share one token - queue in reverse order.
    for (const p of [...quadPoints(doc.model)].reverse()) queueEdge(`pt:${p.label.text}`, p.key);
  } else if (doc.model.kind === "timeline") {
    // Periods, events and sections are tagged `per:N`, `ev:N.M`, `sec:N` -
    // mermaid's own numbering, which the model's keys mirror (pN, pN.M, sN).
    const periods = timelinePeriods(doc.model);
    for (const p of periods) queueEdge(`per:${p.key.slice(1)}`, p.key);
    for (const p of periods) {
      const index = p.key.slice(1);
      p.events.forEach((e, i) => queueEdge(`ev:${index}.${i + 1}`, e.key));
    }
    let sections = 0;
    for (const item of doc.model.items) {
      if (item.kind === "section") queueEdge(`sec:${++sections}`, item.key);
    }
  } else if (doc.model.kind === "gantt") {
    // Tasks are tagged `t:<id>` (the id the tags give, else mermaid's own
    // `task<N>`) and sections `s:<name>`; the bars are drawn date-sorted,
    // so the match is by the expected tag, never by position.
    for (const task of gTasks(doc.model)) queueEdge(`gt:${gTaskAstId(doc.model, task)}`, task.key);
    for (const s of doc.model.statements) {
      if (s.kind === "section") queueEdge(`gs:${s.name}`, s.key);
    }
  } else if (doc.model.kind === "block") {
    // Edges are tagged `edge:<a>-><b>` (HTML-escaped in the markup, decoded
    // here); repeats carry `@2` and are consumed in document order
    // (flowchart's parallel rule).
    for (const s of blockStatements(doc.model.items)) {
      if (s.kind !== "chain") continue;
      let from = s.first.id;
      for (const l of s.links) {
        queueEdge(`${from}->${l.node.id}`, l.key);
        from = l.node.id;
      }
    }
  }

  for (const el of tagged) {
    const raw = el.getAttribute("data-ast") ?? "";
    const ast = parseAstId(raw);
    if (!ast) continue;
    if (doc.model.kind === "flowchart") {
      const m = doc.model;
      if (ast.kind === "n") {
        if (m.nodes.some((n) => n.id === ast.name)) {
          const host = positionalContainer(el);
          if (isG(host)) map.nodes.set(ast.name, host as SVGGElement);
        }
      } else if (ast.kind === "s") {
        if (m.groups.some((g) => g.id === ast.name)) {
          const host = nearest(el, (e) => isG(e) && /cluster/i.test(e.getAttribute("class") ?? ""));
          if (host) map.groups.set(ast.name, host as SVGGElement);
        }
      } else if (ast.kind === "e") {
        const pair = ast.name;
        const q = edgeQueues.get(pair);
        const edgeId = q?.shift();
        if (edgeId && !edgeMatches.has(edgeId)) {
          // v13 puts the data-ast on the g.edge group; the path is a child.
          const path =
            el.tagName.toLowerCase() === "path"
              ? el
              : (el.querySelector("path") ??
                nearest(el, (e) => e.tagName.toLowerCase() === "path"));
          if (path) {
            edgeMatches.set(edgeId, {
              path: path as SVGPathElement,
              label: null,
            });
          }
        }
      }
    } else if (doc.model.kind === "sequence") {
      const m = doc.model;
      if (ast.kind === "n") {
        const p = m.participants.find((x) => x.id === ast.name);
        if (p) {
          const host = nearest(el, isG);
          if (host) map.nodes.set(p.id, host as SVGGElement);
        }
      } else if (ast.kind === "m") {
        // one DOM message group per model message, consumed in order (the
        // group's text carries only a data-id, so only the `g` counts)
        if (el.tagName.toLowerCase() !== "g") continue;
        const itemKey = edgeQueues.get(ast.name)?.shift();
        if (!itemKey || edgeMatches.has(itemKey)) continue;
        // the message's line (half-arrows may draw a path) is a CHILD of the
        // tagged group
        const line = el.querySelector("line, path");
        if (line) {
          edgeMatches.set(itemKey, {
            path: line as SVGPathElement,
            label: null,
          });
        }
      }
    } else if (doc.model.kind === "class") {
      const m = doc.model;
      if (ast.kind === "n" && m.entities.some((e) => e.id === ast.name)) {
        const host = nearest(el, (e) => isG(e) && /classGroup/i.test(e.getAttribute("class") ?? "")) ?? nearest(el, isG);
        if (host) map.nodes.set(ast.name, host as SVGGElement);
      } else if (ast.kind === "e") {
        mapRoutedEdge(el, ast.name, edgeQueues, edgeMatches);
      }
    } else if (doc.model.kind === "state") {
      const m = doc.model;
      if (ast.kind === "n" && m.entities.some((e) => e.id === ast.name)) {
        const host = nearest(el, (e) => isG(e) && /stateGroup/i.test(e.getAttribute("class") ?? "")) ?? nearest(el, isG);
        if (host) map.nodes.set(ast.name, host as SVGGElement);
      } else if (ast.kind === "e") {
        mapRoutedEdge(el, ast.name, edgeQueues, edgeMatches);
      }
    } else if (doc.model.kind === "er") {
      const m = doc.model;
      if (ast.kind === "n" && m.entities.some((e) => e.id === ast.name)) {
        const host = nearest(el, (e) => isG(e) && /entity/i.test(e.getAttribute("class") ?? "")) ?? nearest(el, isG);
        if (host) map.nodes.set(ast.name, host as SVGGElement);
      } else if (ast.kind === "e") {
        mapRoutedEdge(el, ast.name, edgeQueues, edgeMatches);
      }
    } else if (doc.model.kind === "quadrant") {
      // The token sits on the point's own group (dot and label); one DOM
      // occurrence per model point of that name, consumed in order.
      if (ast.kind !== "pt" || !isG(el)) continue;
      const key = edgeQueues.get(`pt:${ast.name}`)?.shift();
      if (key && !map.nodes.has(key)) map.nodes.set(key, el as SVGGElement);
    } else if (doc.model.kind === "timeline") {
      // `per:N` is the period's wrapper, `ev:N.M` the event's, `sec:N` the
      // section's - each one occurrence per model item.
      const queue = edgeQueues.get(`${ast.kind}:${ast.name}`);
      const key = queue?.shift();
      if (key && ast.kind !== "sec" && isG(el) && !map.nodes.has(key)) {
        map.nodes.set(key, el as SVGGElement);
      } else if (key && ast.kind === "sec" && isG(el) && !map.groups.has(key)) {
        map.groups.set(key, el as SVGGElement);
      }
    } else if (doc.model.kind === "gantt") {
      // `t:<id>` on the task's bar rect (its label text shares the id),
      // `s:<name>` on the section's title text.
      const queue = edgeQueues.get(`gt:${ast.name}`);
      const key = queue?.shift();
      if (ast.kind === "t" && key && !map.nodes.has(key)) {
        const boxEl = el.querySelector("rect") ?? el;
        const text = [...svg.querySelectorAll("text.taskText")].find(
          (t) => t.getAttribute("data-id") === ast.name,
        );
        try {
          const union = unionBox(rootRect(boxEl, svg), rootRect(text ?? boxEl, svg));
          map.nodes.set(key, el as SVGGElement);
          map.nodeHitBoxes.set(key, union);
        } catch {
          /* not measurable */
        }
      } else if (ast.kind === "s") {
        const key2 = edgeQueues.get(`gs:${ast.name}`)?.shift();
        if (key2 && isG(el) && !map.groups.has(key2)) {
          map.groups.set(key2, el as SVGGElement);
        }
      }
    } else if (doc.model.kind === "block") {
      // Blocks and composites are tagged `block:<id>` (mermaid draws a
      // merged block once and the composite box around its items), edges
      // `edge:<a>-><b>`.
      if (ast.kind === "block" && isG(el)) {
        const composite = blockStatements(doc.model.items).find(
          (s) => s.kind === "composite" && s.id === ast.name,
        );
        if (composite && composite.kind === "composite") {
          if (!map.groups.has(composite.key)) map.groups.set(composite.key, el as SVGGElement);
        } else if (blockMentionOf(doc.model, ast.name) && !map.nodes.has(ast.name)) {
          map.nodes.set(ast.name, el as SVGGElement);
        }
      } else if (ast.kind === "edge") {
        const id = edgeQueues.get(ast.name)?.shift();
        if (id && !edgeMatches.has(id)) {
          const path =
            el.tagName.toLowerCase() === "path"
              ? el
              : (el.querySelector("path") ?? nearest(el, (e) => e.tagName.toLowerCase() === "path"));
          if (path) {
            edgeMatches.set(id, { path: path as SVGPathElement, label: null });
          }
        }
      }
    }
  }

  // Mindmap branches: `path.edge[data-id="edge:n:<child text>"]` from the
  // parent to the child. Mermaid keys them by node TEXT, the model by
  // position keys (m0.1 ...): match by text first, else consume the
  // rendered paths in tree order.
  if (doc.model.kind === "mindmap") {
    const paths = [...svg.querySelectorAll("g.mindmap-edges > path.edge")] as SVGPathElement[];
    let cursor = 0;
    const byText = new Map(paths.map((p) => [p.getAttribute("data-id") ?? "", p]));
    const walk = (n: { key: string; text: string; children: unknown[] }): void => {
      for (const c of n.children as { key: string; text: string; children: unknown[] }[]) {
        const key = `edge:n:${c.key}`;
        const direct = byText.get(`edge:n:${c.text}`);
        const path = direct ?? paths[cursor] ?? null;
        if (direct) byText.delete(`edge:n:${c.text}`);
        else cursor += 1;
        if (path && !edgeMatches.has(key)) {
          edgeMatches.set(key, { path, label: null });
        }
        walk(c);
      }
    };
    walk(doc.model.root);
  }

  // Fill gaps with label-text fallbacks (skip flowchart: data-ast is complete
  // there by contract).
  if (doc.model.kind === "sequence") {
    for (const p of doc.model.participants) {
      if (!map.nodes.has(p.id)) {
        const host = findByLabel(svg, p.label, isG) ?? findByLabel(svg, p.id, isG);
        if (host && isG(host)) map.nodes.set(p.id, host as SVGGElement);
      }
    }
    // Frames: mermaid tags them `f:<kind>#<n>` (n = the kind's occurrence
    // in document order); match the model's frames of each kind in
    // document order. The label box is the frame's hit/selection area, so
    // the messages inside stay clickable.
    const domFrames = [...svg.querySelectorAll('g.fragment[data-ast^="f:"]')] as SVGGElement[];
    if (domFrames.length > 0) {
      const modelFrames = allItems(doc.model.items).filter((i): i is SeqFrame => "kind" in i);
      const used = new Set<Element>();
      for (const frame of modelFrames) {
        const el = domFrames.find(
          (e) => !used.has(e) && (e.getAttribute("data-ast") ?? "").startsWith(`f:${frame.kind}#`),
        );
        if (!el) continue;
        used.add(el);
        map.groups.set(frame.key, el);
        const labelBox = el.querySelector("polygon.labelBox");
        try {
          map.groupHitBoxes.set(frame.key, rootRect(labelBox ?? el, svg));
        } catch {
          /* no measurable box */
        }
      }
    }
  } else if (doc.model.kind === "mindmap") {
    const walk = (node: { key: string; text: string; children: unknown[] }): void => {
      if (!map.nodes.has(node.key)) {
        const host = findByLabel(
          svg,
          node.text,
          (e) => isG(e) && e.querySelector("rect, circle, path, polygon") !== null,
        );
        if (host && isG(host)) map.nodes.set(node.key, host as SVGGElement);
      }
      for (const child of node.children as { key: string; text: string; children: unknown[] }[]) {
        walk(child);
      }
    };
    walk(doc.model.root);
  } else if (doc.model.kind === "pie") {
    const slices = svg.querySelectorAll(".pieCircle, path.pieSlice");
    doc.model.slices.forEach((s, i) => {
      const el = slices[i];
      if (el) {
        const host = positionalContainer(el);
        if (isG(host)) map.nodes.set(s.key, host as SVGGElement);
      }
    });
  } else if (doc.model.kind === "class") {
    for (const e of doc.model.entities) {
      if (!map.nodes.has(e.id)) {
        const host = findByLabel(svg, e.id, (x) => isG(x) && /classGroup/i.test(x.getAttribute("class") ?? ""));
        if (host && isG(host)) map.nodes.set(e.id, host as SVGGElement);
      }
    }
  } else if (doc.model.kind === "state") {
    for (const e of doc.model.entities) {
      if (!map.nodes.has(e.id)) {
        const want = e.label ?? e.id;
        const host = findByLabel(svg, want, (x) => isG(x) && /stateGroup|state/i.test(x.getAttribute("class") ?? ""));
        if (host && isG(host)) map.nodes.set(e.id, host as SVGGElement);
      }
    }
  } else if (doc.model.kind === "er") {
    for (const e of doc.model.entities) {
      if (!map.nodes.has(e.id)) {
        const host = findByLabel(svg, e.id, (x) => isG(x) && /entity/i.test(x.getAttribute("class") ?? ""));
        if (host && isG(host)) map.nodes.set(e.id, host as SVGGElement);
      }
    }
  } else if (doc.model.kind === "quadrant") {
    mapQuadrantLabels(doc.model, svg, map);
  } else if (doc.model.kind === "timeline") {
    mapTimelineLabels(doc.model, svg, map);
  } else if (doc.model.kind === "gantt") {
    mapGanttLabels(doc.model, svg, map);
  }

  // Edge labels: match by data-id where mermaid provides one, else zip the
  // LABELLED model edges in document order with the rendered label groups
  // (mermaid renders a group only for labeled edges in most families).
  map.edgeOrder = [...edgeMatches.keys()];
  const labelsOf = (key: string): string | null | undefined => {
    const m = doc.model;
    if (m.kind === "flowchart") return m.edges.find((e) => e.id === key)?.label;
    if (m.kind === "class" || m.kind === "state" || m.kind === "er")
      return m.rels.find((r) => r.key === key)?.label;
    if (m.kind === "block") return blockLinkOf(m, key)?.link.label?.text ?? null;
    return undefined;
  };
  if (labelsOf(map.edgeOrder[0] ?? "") !== undefined) {
    const labels = [...svg.querySelectorAll("g.edgeLabels > g.edgeLabel, g.edgeLabel")] as SVGGElement[];
    const byId = new Map(labels.map((l) => [l.getAttribute("data-id") ?? "", l]));
    const rest: string[] = [];
    for (const key of map.edgeOrder) {
      const direct = byId.get(key);
      if (direct) {
        const entry = edgeMatches.get(key);
        if (entry) entry.label = direct;
      } else {
        rest.push(key);
      }
    }
    const labeled = rest.filter((key) => labelsOf(key) !== null && labelsOf(key) !== undefined);
    const free = labels.filter((l) => !map.edgeOrder.includes(l.getAttribute("data-id") ?? ""));
    if (labeled.length === free.length) {
      labeled.forEach((key, i) => {
        const entry = edgeMatches.get(key);
        if (entry) entry.label = free[i] ?? null;
      });
    }
  }
  map.edges = edgeMatches;
  return map;
}

/** Map one data-ast edge occurrence to the next queued model edge: the
 *  edge's own path (never its arrowhead sibling `path.marker`). */
function mapRoutedEdge(
  el: Element,
  pair: string,
  queues: Map<string, string[]>,
  out: Map<string, EdgeElements>,
): void {
  const id = queues.get(pair)?.shift();
  if (!id || out.has(id)) return;
  const path = el.querySelector(":scope > path:not(.marker)");
  if (path) out.set(id, { path: path as SVGPathElement, label: null });
}

/** Every period of a timeline, wherever the document groups it. */
function timelinePeriods(m: TimelineModel): TlPeriod[] {
  return m.items.flatMap((i) => (i.kind === "section" ? i.periods : i.kind === "period" ? [i] : []));
}

/**
 * The labels of a gantt chart as selectable groups, hit by their drawn
 * text: the title (`text.titleText` - mermaid tags no id on it) and each
 * section name (its `text.sectionTitle` carries `s:<name>`). Tasks are
 * mapped as nodes.
 */
function mapGanttLabels(m: GanttModel, svg: SVGSVGElement, map: EntityMap): void {
  const add = (key: string, el: Element | null): void => {
    if (!el) return;
    try {
      const box = rootRect(el, svg);
      if (box.w <= 0 || box.h <= 0) return;
      map.groups.set(key, el as unknown as SVGGElement);
      map.groupHitBoxes.set(key, box);
    } catch {
      /* not measurable */
    }
  };
  if (m.statements.some((s) => s.kind === "title")) {
    add("title", svg.querySelector("text.titleText"));
  }
  for (const s of m.statements) {
    if (s.kind !== "section") continue;
    const el = [...svg.querySelectorAll("text.sectionTitle")].find(
      (t) => t.getAttribute("data-id") === s.name,
    );
    add(s.key, el ?? null);
  }
}

/**
 * The labels of a timeline as selectable groups, hit by their drawn text:
 * the title (a `text.timeline-title` - mermaid tags no id on it) and each
 * section name. Periods and events are mapped as nodes.
 */
function mapTimelineLabels(m: TimelineModel, svg: SVGSVGElement, map: EntityMap): void {
  const add = (key: string, el: Element | null): void => {
    if (!el || !isG(el)) return;
    try {
      const box = rootRect(el.querySelector("text") ?? el, svg);
      if (box.w <= 0 || box.h <= 0) return;
      map.groups.set(key, el as SVGGElement);
      map.groupHitBoxes.set(key, box);
    } catch {
      /* not measurable */
    }
  };
  if (m.title !== null) {
    const title = svg.querySelector("text.timeline-title");
    if (title) {
      try {
        const box = rootRect(title, svg);
        if (box.w > 0 && box.h > 0) {
          map.groups.set("title", title as unknown as SVGGElement);
          map.groupHitBoxes.set("title", box);
        }
      } catch {
        /* not measurable */
      }
    }
  }
  let sections = 0;
  for (const item of m.items) {
    if (item.kind !== "section") continue;
    sections += 1;
    add(item.key, svg.querySelector(`[data-ast="sec:${sections}"]`));
  }
}

/**
 * The labels of a quadrant chart as selectable groups, hit by their drawn
 * text: the title, the four quadrant labels, and each axis label (an axis
 * end label has its own key, `<axis>/end`, as in mermaid's own id). Only
 * the statement that draws is mapped (the last `title`, the last
 * `quadrant-N`). Also reads the plot square the four quadrant rects tile:
 * a point's chart coordinates are measured against it. mermaid tags points
 * by `data-ast` and everything else here by `data-id`.
 */
function mapQuadrantLabels(m: QuadrantModel, svg: SVGSVGElement, map: EntityMap): void {
  const add = (key: string, el: Element | null, hit: Element | null): void => {
    if (!el || !isG(el) || !hit) return;
    try {
      const box = rootRect(hit, svg);
      if (box.w <= 0 || box.h <= 0) return;
      map.groups.set(key, el as SVGGElement);
      map.groupHitBoxes.set(key, box);
    } catch {
      /* not measurable */
    }
  };
  const byId = (id: string): Element | null => svg.querySelector(`[data-id="${id}"]`);
  const textIn = (el: Element | null): Element | null => el?.querySelector("text") ?? null;
  // the title and the axis labels are text-only groups: their own box is
  // the text's. A quadrant's group also holds its rect: only the label's
  // text is hit, so the plot stays free for panning and for its points.
  if (quadTitle(m)) add("title", byId("title"), byId("title"));
  for (const n of [1, 2, 3, 4] as const) {
    const group = byId(`quadrant-${n}`);
    if (quadQuadrant(m, n)) add(`q${n}`, group, textIn(group));
  }
  for (const axis of ["x", "y"] as const) {
    if (quadAxisStart(m, axis)) add(axis, byId(`${axis}-axis-start`), byId(`${axis}-axis-start`));
    if (quadAxisEnd(m, axis)) add(`${axis}/end`, byId(`${axis}-axis-end`), byId(`${axis}-axis-end`));
  }
  const rects = [...svg.querySelectorAll('g.quadrant[data-id^="quadrant-"] > rect')] as SVGRectElement[];
  if (rects.length !== 4) return;
  try {
    const first = rootRect(rects[0] as SVGRectElement, svg);
    map.plotBox = rects.slice(1).reduce((acc, r) => unionBox(acc, rootRect(r, svg)), first);
  } catch {
    /* no measurable plot */
  }
}
