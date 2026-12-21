// Link forms: every link mermaid documents must be MODELLED - the engine
// holds as many edges as mermaid draws links, in mermaid's own numbering
// (what `linkStyle <n>` counts), with the right line, ends, length and
// label - and must round-trip to text that mermaid draws identically.
//
// Why this gate exists: an open link `A --- B` used to come back from the
// serializer as the invalid `A -- B`, `B -- Yes --- C` was read as a chain
// through a new node named "Yes", and `B -. No .-> D` was not modelled at
// all - in documents mermaid itself renders fine. No fixture used those
// forms, so the fixture parity gate never saw them. This gate enumerates
// the forms instead of relying on what a fixture happens to contain.

import { test } from "node:test";
import assert from "node:assert/strict";
import mermaid from "mermaid";
import { applyOp, parseDiagram, serializeDiagram } from "../.gate/engine.mjs";
import { compare, renderNormalized } from "./render.mjs";

mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { useMaxWidth: false } });

/** Parse, serialize, re-parse, re-serialize: both serializations must be
 *  equal (the stability every engine test relies on). Returns the doc. */
function stable(text) {
  const p1 = parseDiagram(text);
  assert.equal(p1.ok, true, `parse failed: ${p1.ok ? "" : p1.error.message}`);
  const t1 = serializeDiagram(p1.doc);
  const p2 = parseDiagram(t1);
  assert.equal(p2.ok, true);
  assert.equal(serializeDiagram(p2.doc), t1, "round trip is stable");
  return p1.doc;
}

const EDGE_RE = /<g class="edge flowchart-link[^"]*"[^>]*data-ast="e:([^"]+)"[^>]*>/g;
/** The drawn links' `from>to` in DOM order (= mermaid's link numbering). */
const drawnAsts = (svg) =>
  [...svg.matchAll(EDGE_RE)].map((m) => (m[1] ?? "").replace(/&gt;/g, ">").replace(/#\d+$/, ""));

let seq = 0;
const nextId = (name) => `links_${name.replace(/[^\w]/g, "_")}_${++seq}`;

/** One link form through every check. `edges` is the expected edge list as
 *  [from, to, label]; `props` the expected properties of each edge;
 *  `classes` the classes attached to nodes (`:::`). The `linkStyle` probe
 *  is skipped where no stroke is drawn (invisible links). */
async function checkForm(name, body, edges, props = [], probe = true, classes = {}) {
  const original = `flowchart TD\n    ${body}\n`;
  const a = await renderNormalized(nextId(name), original);
  const b = await renderNormalized(nextId(name), original);
  const drawn = drawnAsts(a.svg);

  const parsed = parseDiagram(original);
  assert.equal(parsed.ok, true, `${name}: parses (${parsed.ok ? "" : parsed.error.message})`);
  const model = parsed.doc.model;
  assert.deepEqual(
    model.edges.map((e) => [e.from, e.to, e.label ?? null]),
    edges,
    `${name}: modelled edges`,
  );
  assert.equal(model.edges.length, drawn.length, `${name}: every drawn link is modelled (${drawn.join(" ")})`);
  assert.deepEqual(
    model.edges.map((e) => `${e.from}>${e.to}`),
    drawn,
    `${name}: the engine's edge order is mermaid's link numbering`,
  );
  for (const [i, want] of props.entries()) {
    const e = model.edges[i];
    assert.deepEqual(
      {
        line: e.line,
        head: e.head,
        headStart: e.headStart,
        headStartSym: e.headStartSym,
        invisible: e.invisible,
        minLen: e.minLen ?? 1,
      },
      want,
      `${name}: edge ${i} properties`,
    );
  }

  const out = serializeDiagram(parsed.doc);
  for (const [id, want] of Object.entries(classes)) {
    const node = model.nodes.find((x) => x.id === id);
    assert.deepEqual(node?.classes ?? [], want, `${name}: classes of ${id}`);
  }
  const r = await renderNormalized(nextId(name), out);
  assert.equal(compare(a.svg, b.svg, r.svg), "identical", `${name}: the round-trip text draws the same\n${out}`);

  const again = parseDiagram(out);
  assert.equal(again.ok, true, `${name}: the round-trip text parses`);
  assert.equal(serializeDiagram(again.doc), out, `${name}: round trip is stable`);

  // mermaid numbers links in DOM order: the last link, styled, is DOM edge k.
  if (probe && drawn.length > 0) {
    const k = drawn.length - 1;
    const color = "#0a0b0c";
    const styled = await mermaid.render(nextId(name), `${original}    linkStyle ${k} stroke:${color},stroke-width:4px\n`);
    const groups = [...styled.svg.matchAll(/<g class="edge flowchart-link[^"]*"[^>]*>[\s\S]*?<\/g>/g)];
    const hit = groups.findIndex((g) => (g[0] ?? "").toLowerCase().includes(color));
    assert.equal(hit, k, `${name}: linkStyle ${k} styles drawn link ${k} (got ${hit})`);
  }
}

// --------------------------------------------------------- single links

/**
 * Every link token mermaid 13 accepts: `<start><line><end>` with the start
 * in {none, o, x, <}, the end in {open, >, o, x} - except that a dotted
 * link has no circle/cross end - and the open link one dash/equals longer.
 * [token, line, head, headStart, headStartSym, minLen]
 */
const STARTS = [
  ["", false, null],
  ["o", true, "o"],
  ["x", true, "x"],
  ["<", true, null],
];
const ENDS = [
  ["", "open"],
  [">", "arrow"],
  ["o", "circle"],
  ["x", "cross"],
];
const SINGLE = [];
for (const style of ["solid", "thick", "dotted"]) {
  for (const [start, headStart, headStartSym] of STARTS) {
    for (const [end, head] of ENDS) {
      if (style === "dotted" && (head === "circle" || head === "cross")) continue;
      const token =
        style === "dotted"
          ? `${start}-.${head === "arrow" ? "->" : "-"}`
          : `${start}${style === "thick" ? "==" : "--"}${head === "open" ? (style === "thick" ? "=" : "-") : end}`;
      SINGLE.push([token, style, head, headStart, headStartSym, 1]);
    }
  }
}
// the length table, one style per row
for (const [token, line, head, minLen] of [
  ["----", "solid", "open", 2], ["-----", "solid", "open", 3],
  ["--->", "solid", "arrow", 2], ["---->", "solid", "arrow", 3],
  ["====", "thick", "open", 2], ["=====", "thick", "open", 3],
  ["===>", "thick", "arrow", 2], ["====>", "thick", "arrow", 3],
  ["-..-", "dotted", "open", 2], ["-...-", "dotted", "open", 3],
  ["-..->", "dotted", "arrow", 2], ["-...->", "dotted", "arrow", 3],
]) {
  SINGLE.push([token, line, head, false, null, minLen]);
}
SINGLE.push(["~~~", "solid", "open", false, null, 1, true]);

test("the token table is mermaid's: 40 combinations, every one modelled and drawn identically", async () => {
  assert.equal(SINGLE.length, 53, "40 combinations + 12 longer + the invisible link");
});

for (const [token, line, head, headStart, headStartSym, minLen, invisible] of SINGLE) {
  test(`single link \`${token}\` is modelled, numbered and drawn identically`, async () => {
    await checkForm(
      `single_${token}`,
      `A ${token} B`,
      [["A", "B", null]],
      [{ line, head, headStart, headStartSym, minLen, invisible: invisible === true }],
      invisible !== true,
    );
  });
}

// Forms that look like links but that mermaid 13 rejects. The engine must
// not model them (a document containing one stays as written, for mermaid's
// own error), and must never write one.
const REJECTED = ["-.o-", "-.x-", "-.o", "-.x", "o--", "x--", "<--", "--", "A:::a:::b --> B"];
test("links mermaid rejects stay verbatim and are never written", async () => {
  for (const form of REJECTED) {
    const token = form.split(" ")[0];
    const body = form.includes(" ") ? form : `A ${form} B`;
    const original = `flowchart TD\n    ${body}\n`;
    await assert.rejects(mermaid.render(`links_rejected_${form.replace(/\W/g, "_")}`, original), `\`${form}\` is rejected by mermaid`);
    const parsed = parseDiagram(original);
    assert.equal(parsed.ok, true, `\`${form}\`: the document still parses`);
    assert.equal(parsed.doc.model.edges.length, 0, `\`${form}\` is not modelled as a link`);
    assert.equal(serializeDiagram(parsed.doc).includes(body), true, `\`${form}\` stays as written`);
    void token;
  }
  // and no model state can make the serializer write one: a dotted link
  // with a circle or cross end becomes an arrow
  const dotted = applyOp(parseDiagram("flowchart TD\n    A --> B\n").doc, { op: "setEdgeStyle", key: "E1", head: "circle", line: "dotted" });
  assert.ok(serializeDiagram(dotted).includes("\nA -.-> B"), serializeDiagram(dotted));
  const switched = applyOp(parseDiagram("flowchart TD\n    A --o B\n").doc, { op: "setEdgeStyle", key: "E1", line: "dotted" });
  assert.ok(serializeDiagram(switched).includes("\nA -.-> B"), serializeDiagram(switched));
});

// ------------------------------------------------------ labels on links

const LABELLED = [
  ["A -->|Yes| B", "-->", "Yes", 1],
  ["A ---|plain| B", "---", "plain", 1],
  ["A -.->|no| B", "-.->", "no", 1],
  ["A ==>|fast| B", "==>", "fast", 1],
  ["A --Yes--> B", "-->", "Yes", 1],
  ["A -- Yes --> B", "-->", "Yes", 1],
  ["A -- Yes --- B", "---", "Yes", 1],
  ["A-. text .->B", "-.->", "text", 1],
  ["A -. text .-> B", "-.->", "text", 1],
  ["A == fast ==> B", "==>", "fast", 1],
  ["A == fast === B", "===", "fast", 1],
  ["A -- long ---> B", "-->", "long", 2],
  ["A -- long ----> B", "-->", "long", 3],
  ["A == long ===> B", "==>", "long", 2],
  ["A -. slow ..-> B", "-.->", "slow", 2],
];
for (const [body, token, label, minLen] of LABELLED) {
  test(`labelled link \`${body}\` carries its label, length and style`, async () => {
    const [line, head] = token.includes("==") ? ["thick", token.endsWith(">") ? "arrow" : "open"] : token.includes(".") ? ["dotted", token.endsWith(">") ? "arrow" : "open"] : ["solid", token.endsWith(">") ? "arrow" : "open"];
    await checkForm(`label_${label}_${minLen}_${token}`, body, [["A", "B", label]], [{ line, head, headStart: false, headStartSym: null, minLen, invisible: false }]);
  });
}

// ------------------------------------------------- chains and id groups

const CHAINS = [
  ["A --> B --> C", [["A", "B", null], ["B", "C", null]]],
  ["A --- B --- C", [["A", "B", null], ["B", "C", null]]],
  ["A --> B --- C", [["A", "B", null], ["B", "C", null]]],
  ["A & B --> C & D", [["A", "C", null], ["A", "D", null], ["B", "C", null], ["B", "D", null]]],
  ["a --> b & c--> d", [["a", "b", null], ["a", "c", null], ["b", "d", null], ["c", "d", null]]],
  ["A & B --- C", [["A", "C", null], ["B", "C", null]]],
  ["A --> B & C --> D", [["A", "B", null], ["A", "C", null], ["B", "D", null], ["C", "D", null]]],
  ["A -->|x| B -->|y| C", [["A", "B", "x"], ["B", "C", "y"]]],
  ["A --> B & C", [["A", "B", null], ["A", "C", null]]],
  ["A[Start] --> B{Choice} -->|Yes| C[Ok]", [["A", "B", null], ["B", "C", "Yes"]]],
];
for (const [body, edges] of CHAINS) {
  test(`chain \`${body}\` expands to mermaid's links in order`, async () => {
    await checkForm(`chain_${edges.length}_${body.replace(/[^\w]/g, "_").slice(0, 30)}`, body, edges);
  });
}

// ------------------------------------------------- classes on link ends

// `:::class` attaches a class to the node it follows. The engine's pattern
// used to match two colons (`rect::x`, a syntax mermaid does not have) and
// never mermaid's three, so no link with a `:::` was ever modelled.
const CLASSED = [
  ["A:::x --> B", [["A", "B", null]], { A: ["x"] }],
  ["A[Label]:::x --> B", [["A", "B", null]], { A: ["x"] }],
  ["A --> B:::x", [["A", "B", null]], { B: ["x"] }],
  ["A:::foo & B:::bar --> C:::foobar", [["A", "C", null], ["B", "C", null]], { A: ["foo"], B: ["bar"], C: ["foobar"] }],
  ["rect:::emphasized --- openlink[Open link]", [["rect", "openlink", null]], { rect: ["emphasized"] }],
  ["A:::x\n    A --> B", [["A", "B", null]], { A: ["x"] }],
  ["A[Label]:::x\n    A --> B", [["A", "B", null]], { A: ["x"] }],
];
for (const [body, edges, classes] of CLASSED) {
  test(`a class on a link end is attached to its node: \`${body.replace(/\n\s*/g, " / ")}\``, async () => {
    await checkForm(`classed_${edges.length}_${body.replace(/[^\w]/g, "_").slice(0, 36)}`, body, edges, [], true, classes);
  });
}

// -------------------------------------------------------- subgraph ends

const SUBGRAPHS = [
  ["subgraph one\n        a1-->a2\n    end\n    outside --> one", [["a1", "a2", null], ["outside", "one", null]]],
  ["subgraph one\n        a1-->a2\n    end\n    one --> outside", [["a1", "a2", null], ["one", "outside", null]]],
];
for (const [body, edges] of SUBGRAPHS) {
  test(`a link to or from a subgraph is modelled (${edges.map((e) => e.slice(0, 2).join(">").replace(/\n/g, " ")).join(", ")})`, async () => {
    await checkForm(`subgraph_${edges[1][0]}_${edges[1][1]}`, body, edges);
  });
}

test("linkStyle reaches the drawn link it names - before and after the round trip (through real mermaid)", async () => {
  // Three links; styles on the second, through a list on two, and a default.
  const original =
    "flowchart TD\n    A --> B\n    B --> C\n    A --> C\n" +
    "    linkStyle 1 stroke:#f66,stroke-width:4px\n    linkStyle 0,2 color:blue\n    linkStyle default stroke:#333\n";
  const doc = parseDiagram(original).doc;
  const out = serializeDiagram(doc);
  const colorOf = (svg) =>
    [...svg.matchAll(/<g class="edge flowchart-link[^"]*"[^>]*data-ast="e:([^"]+)"[^>]*>[\s\S]*?<\/g>/g)].map((g) =>
      (/stroke="([^"]+)"/.exec(g[0])?.[1] ?? /stroke:([^;"]+)/.exec(g[0])?.[1] ?? "?").toLowerCase(),
    );
  const a = await mermaid.render("ls_rt_original", original);
  const b = await mermaid.render("ls_rt_roundtrip", out);
  assert.deepEqual(colorOf(b.svg), colorOf(a.svg), "the same links carry the same colours");
  // setting a link's style from the panel lands on that link
  const second = doc.model.edges[1].id;
  const styled = applyOp(doc, { op: "setLinkStyle", key: second, styleText: "stroke:#0a0b0c" });
  const c = await mermaid.render("ls_rt_op", serializeDiagram(styled));
  const colours = colorOf(c.svg);
  assert.ok(colours[1] === "#0a0b0c", `the second link is restyled: ${JSON.stringify(colours)}`);
  // the round trip still draws like the original document
  const parity = compare(
    (await renderNormalized("ls_rt_p1", original)).svg,
    (await renderNormalized("ls_rt_p2", original)).svg,
    (await renderNormalized("ls_rt_p3", out)).svg,
  );
  assert.equal(parity, "identical");
});

// ------------------------------------------------------------ regression

test("linkStyle is structured per edge, in mermaid's numbering", () => {
  const base = "flowchart TD\n    A --> B\n    B --> C\n    A --> C\n";
  // one number, a list, default; the last statement for a link wins
  const doc = stable(
    base + "    linkStyle 1 stroke:#f66,stroke-width:2px\n    linkStyle 0,2 color:blue\n    linkStyle default stroke:#333\n    linkStyle 2 color:red\n",
  );
  const m = doc.model;
  assert.equal(m.defaultLinkStyle, "stroke:#333");
  assert.deepEqual(
    m.edges.map((e) => e.styleText),
    ["color:blue", "stroke:#f66,stroke-width:2px", "color:red"],
  );
  assert.equal(m.extras.length, 0, "nothing verbatim");
  const text = serializeDiagram(doc);
  assert.ok(text.includes("\nlinkStyle default stroke:#333\nlinkStyle 0 color:blue\nlinkStyle 1 stroke:#f66,stroke-width:2px\nlinkStyle 2 color:red"), text);
  // the number follows the edge: deleting the first edge renumbers the rest
  const first = m.edges[0].id;
  const after = applyOp(doc, { op: "delete", key: first }).model;
  assert.deepEqual(
    after.edges.map((e) => e.styleText),
    ["stroke:#f66,stroke-width:2px", "color:red"],
  );
  const renumbered = serializeDiagram(parseDiagram(serializeDiagram(applyOp(doc, { op: "delete", key: first }))).doc);
  assert.ok(renumbered.includes("\nlinkStyle 0 stroke:#f66,stroke-width:2px\nlinkStyle 1 color:red"), renumbered);
  // the op sets and clears a link's own style
  let d = applyOp(doc, { op: "setLinkStyle", key: m.edges[1].id, styleText: "stroke:#0f0" });
  assert.equal(d.model.edges[1].styleText, "stroke:#0f0");
  d = applyOp(d, { op: "setLinkStyle", key: m.edges[1].id, styleText: "   " });
  assert.equal(d.model.edges[1].styleText, null, "an emptied style removes the statement");
  assert.equal(serializeDiagram(d).includes("linkStyle 1"), false, "and its statement with it");
  // a number beyond the last link styles nothing (mermaid ignores it too)
  const beyond = stable(base + "    linkStyle 9 stroke:#f66\n").model;
  assert.deepEqual(beyond.edges.map((e) => e.styleText), [null, null, null]);
});

test("linkStyle stays verbatim when a verbatim line might be a link mermaid counts", () => {
  // the labelled link with a start head is not modelled: mermaid counts it
  // as link 0, so `linkStyle 1` would otherwise land on the wrong edge
  const text = "flowchart TD\n    A o-- Yes --> B\n    B --> C\n    linkStyle 1 stroke:#f66\n";
  const p1 = parseDiagram(text);
  assert.equal(p1.ok, true);
  assert.equal(p1.doc.model.edges.length, 1, "only the plain link is modelled");
  assert.ok(
    p1.doc.model.extras.some((l) => l.trim() === "linkStyle 1 stroke:#f66"),
    "the statement stays as written",
  );
  assert.equal(p1.doc.model.edges[0].styleText, null, "and is not resolved onto an edge");
  const t1 = serializeDiagram(p1.doc);
  assert.equal(serializeDiagram(parseDiagram(t1).doc), t1, "stable");
  // a comment mentioning dashes is no link: the statement is resolved
  const commented = parseDiagram("flowchart TD\n    %% A ---> B is not written here\n    A --> B\n    linkStyle 0 stroke:#f66\n").doc;
  assert.equal(commented.model.edges[0].styleText, "stroke:#f66");
});

test("regression: the documents that used to be corrupted", () => {
  // `A --- B` came back as the invalid `A -- B`
  const open = serializeDiagram(parseDiagram("flowchart TD\n    A --- B\n").doc);
  assert.equal(open, "flowchart TD\nA[A]\nB[B]\nA --- B");
  // `B -- Yes --- C` was read as a chain through a new node named "Yes"
  const labelled = parseDiagram("flowchart TD\n    B -- Yes --- C\n").doc;
  assert.deepEqual(labelled.model.nodes.map((n) => n.id), ["B", "C"]);
  assert.deepEqual(labelled.model.edges.map((e) => [e.from, e.to, e.label]), [["B", "C", "Yes"]]);
  // (labels are written in the pipe form, which mermaid reads the same)
  assert.ok(serializeDiagram(labelled).includes("B ---|Yes| C"), serializeDiagram(labelled));
  // `B -. No .-> D` was not modelled at all
  const dotted = parseDiagram("flowchart TD\n    B -. No .-> D\n").doc;
  assert.deepEqual(dotted.model.edges.map((e) => [e.from, e.to, e.label, e.line]), [["B", "D", "No", "dotted"]]);
  assert.equal(dotted.model.extras.length, 0);
  // `A <-.-> B` and `A <==> B` lost their start arrowhead (drawn, then not)
  for (const token of ["<-.->", "<==>"]) {
    const doc = parseDiagram(`flowchart TD\n    A ${token} B\n`).doc;
    assert.equal(doc.model.edges[0].headStart, true, `${token}: start head kept`);
    assert.ok(serializeDiagram(doc).includes(`A ${token} B`), `${token}: written back`);
  }
});
