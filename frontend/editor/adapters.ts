// Adapters: map rendered SVG elements to model entity keys, using mermaid
// v13's official `data-ast` attributes ("n:A", "e:A>B", "s:one",
// "m:Alice>Bob") with label-text fallbacks for renderers that do not tag a
// construct. Pure DOM reading - no mutation here.

import { parseAstId } from "../engine/astmap";
import type { MeDoc } from "../engine/types";

export interface EdgeElements {
  path: SVGPathElement | SVGLineElement | null;
  label: SVGGElement | null;
}

export interface EntityMap {
  nodes: Map<string, SVGGElement>;
  edges: Map<string, EdgeElements>;
  groups: Map<string, SVGGElement>;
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
    edgeOrder: [],
  };
  const tagged = svg.querySelectorAll("[data-ast]");
  const edgeMatches = new Map<string, EdgeElements>();
  // Parallel edges (the same from/to twice) produce identical data-ast
  // tokens; consume model edges per DOM occurrence in order, so every
  // parallel instance maps to its own path (first-match-by-pair would
  // collapse them and silently drop the extras from drag/hit mapping).
  const edgeQueues = new Map<string, string[]>();
  if (doc.model.kind === "flowchart") {
    for (const e of doc.model.edges) {
      const k = `${e.from}>${e.to}`;
      const q = edgeQueues.get(k) ?? [];
      q.push(e.id);
      edgeQueues.set(k, q);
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
        const [from, to] = ast.name.split(">");
        const item = m.items.find(
          (i) => "arrow" in i && i.from === from && i.to === to,
        );
        if (item) {
          const line = nearest(
            el,
            (e) => e.tagName.toLowerCase() === "line" || e.tagName.toLowerCase() === "path",
          );
          if (line && !edgeMatches.has(item.key)) {
            edgeMatches.set(item.key, {
              path: line as SVGPathElement,
              label: null,
            });
          }
        }
      }
    } else if (doc.model.kind === "class") {
      const m = doc.model;
      if (ast.kind === "n" && m.entities.some((e) => e.id === ast.name)) {
        const host = nearest(el, (e) => isG(e) && /classGroup/i.test(e.getAttribute("class") ?? "")) ?? nearest(el, isG);
        if (host) map.nodes.set(ast.name, host as SVGGElement);
      } else if (ast.kind === "e") {
        const [from, to] = ast.name.split(">");
        const rel = m.rels.find((r) => r.from === from && r.to === to);
        if (rel) {
          const path = nearest(el, (e) => e.tagName.toLowerCase() === "path");
          if (path && !edgeMatches.has(rel.key)) {
            edgeMatches.set(rel.key, { path: path as SVGPathElement, label: null });
          }
        }
      }
    } else if (doc.model.kind === "state") {
      const m = doc.model;
      if (ast.kind === "n" && m.entities.some((e) => e.id === ast.name)) {
        const host = nearest(el, (e) => isG(e) && /stateGroup/i.test(e.getAttribute("class") ?? "")) ?? nearest(el, isG);
        if (host) map.nodes.set(ast.name, host as SVGGElement);
      } else if (ast.kind === "e") {
        const [from, to] = ast.name.split(">");
        const rel = m.rels.find((r) => r.from === from && r.to === to);
        if (rel) {
          const path = nearest(el, (e) => e.tagName.toLowerCase() === "path");
          if (path && !edgeMatches.has(rel.key)) {
            edgeMatches.set(rel.key, { path: path as SVGPathElement, label: null });
          }
        }
      }
    } else if (doc.model.kind === "er") {
      const m = doc.model;
      if (ast.kind === "n" && m.entities.some((e) => e.id === ast.name)) {
        const host = nearest(el, (e) => isG(e) && /entity/i.test(e.getAttribute("class") ?? "")) ?? nearest(el, isG);
        if (host) map.nodes.set(ast.name, host as SVGGElement);
      }
    }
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
  }

  // Edge labels zip in document order when the counts line up.
  map.edgeOrder = [...edgeMatches.keys()];
  if (
    doc.model.kind === "flowchart" &&
    map.edgeOrder.length === doc.model.edges.length
  ) {
    const labels = svg.querySelectorAll("g.edgeLabels > g.edgeLabel, g.edgeLabel");
    if (labels.length === doc.model.edges.length) {
      doc.model.edges.forEach((edge, i) => {
        const entry = edgeMatches.get(edge.id);
        if (entry) entry.label = (labels[i] as SVGGElement) ?? null;
      });
    }
  }
  map.edges = edgeMatches;
  return map;
}
