// Render comparison for the headless tests: normalize two renders of the
// same drawing, describe a drawing as a multiset of tags and texts, and say
// how strictly two drawings may be compared (mermaid jitters some layouts).
// Shared by the render-parity gate (tests/parity.test.mjs) and the link-form
// gate (tests/links.test.mjs).

import mermaid from "mermaid";

/** Strip render-specific ids so two renders of the same drawing compare
 *  equal: the svg id, element ids and every url(#...) / #id reference. */
export function normalize(svg, renderId) {
  return svg
    .replaceAll(renderId, "RID")
    .replace(/\s(id|aria-labelledby|aria-describedby)="[^"]*"/g, "")
    .replace(/url\(#[^)]*\)/g, "url(#X)")
    .replace(/#[A-Za-z_][\w-]*\s+(\{|>)/g, "#X $1")
    .replace(/<style>[\s\S]*?<\/style>/g, "<style/>")
    // occurrence counters (`n:Idle@2`) depend on how often a name is
    // written, not on what is drawn
    .replace(/data-ast="([^"]*)@\d+"/g, 'data-ast="$1"');
}

/** The drawing as a multiset: every opening tag with its geometry (sorted,
 *  so DOM order does not matter) plus every text run, and the viewBox. */
export function signature(svg) {
  const tags = (svg.match(/<[a-zA-Z][^>]*>/g) ?? [])
    // mermaid's cynefin boundary is drawn with random jitter - two stock
    // renders of the same text differ - so it is not part of the drawing.
    .filter((t) => !t.includes("cynefinBoundary"))
    .map((t) => t.replace(/\s+/g, " ").trim())
    .sort();
  const texts = (svg.match(/>[^<]*<\/(text|tspan|title)>/g) ?? []).map((t) => t.replace(/\s+/g, " ").trim()).sort();
  const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1] ?? "";
  return { tags, texts, viewBox };
}

export function firstDifference(a, b) {
  if (a.viewBox !== b.viewBox) return `viewBox ${a.viewBox} -> ${b.viewBox}`;
  const count = (arr) => arr.reduce((m, s) => m.set(s, (m.get(s) ?? 0) + 1), new Map());
  const ta = count(a.tags);
  const tb = count(b.tags);
  for (const [s, n] of ta) if ((tb.get(s) ?? 0) !== n) return `tag count differs (${n} vs ${tb.get(s) ?? 0}): ${s.slice(0, 160)}`;
  for (const [s, n] of tb) if ((ta.get(s) ?? 0) !== n) return `extra tag (${n}): ${s.slice(0, 160)}`;
  const xa = count(a.texts);
  const xb = count(b.texts);
  for (const [s, n] of xa) if ((xb.get(s) ?? 0) !== n) return `text count differs: ${s.slice(0, 120)}`;
  for (const [s, n] of xb) if ((xa.get(s) ?? 0) !== n) return `extra text: ${s.slice(0, 120)}`;
  return "identical";
}

/** Structure only (for diagrams whose layout mermaid draws with random
 *  jitter): how many elements of each tag/class, and every text run. */
export function coarseSignature(svg) {
  const counts = new Map();
  for (const t of svg.match(/<[a-zA-Z][^>]*>/g) ?? []) {
    if (t.includes("cynefinBoundary")) continue;
    const name = /^<([a-zA-Z]+)/.exec(t)?.[1] ?? "?";
    const cls = /class="([^"]*)"/.exec(t)?.[1]?.split(/\s+/)[0] ?? "";
    const key = `${name}.${cls}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const texts = (svg.match(/>[^<]*<\/(text|tspan|title)>/g) ?? []).map((t) => t.replace(/\s+/g, " ").trim()).sort();
  return { counts: [...counts.entries()].sort(), texts };
}

/**
 * The live renderer's own reproducibility decides how strictly the two
 * drawings compare: when two stock renders of the original are identical
 * the round-trip must be identical too; when mermaid itself jitters
 * (cynefin boundaries, state layouts) the structure must still match -
 * same elements, same texts. The signatures are plain data: compared
 * field by field, never by object identity (which made the exact branch
 * dead code once).
 */
export function compare(originalA, originalB, roundTrip) {
  const sa = signature(originalA);
  const same = JSON.stringify(signature(originalB)) === JSON.stringify(sa);
  if (same) {
    const diff = firstDifference(sa, signature(roundTrip));
    return diff === "identical" ? "identical" : `exact drawing differs - ${diff}`;
  }
  const ca = coarseSignature(originalA);
  const cb = coarseSignature(roundTrip);
  const diff = firstDifference(
    { tags: ca.counts.map(([k, n]) => `${k} x${n}`), texts: ca.texts, viewBox: "" },
    { tags: cb.counts.map(([k, n]) => `${k} x${n}`), texts: cb.texts, viewBox: "" },
  );
  return diff === "identical" ? "identical" : `structure differs (mermaid jitters this layout) - ${diff}`;
}

export async function renderNormalized(id, text) {
  const r = await mermaid.render(id, text);
  return { svg: normalize(r.svg, id), warnings: (r.warnings ?? []).map((w) => w.code) };
}
