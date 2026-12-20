// Headless smoke render of every New-diagram template through mermaid v13
// (v13 renders in Node without a browser). A template that mermaid rejects
// fails the gate here - never in front of the user.

import { test } from "node:test";
import assert from "node:assert/strict";
import mermaid from "mermaid";
import { DIAGRAM_TYPES, parseDiagram, serializeDiagram, applyOp, NAMED_SHAPES, FC_SHAPE_INFO } from "../.gate/engine.mjs";

mermaid.initialize({ startOnLoad: false });

test("every New-diagram template renders with mermaid 13", async (t) => {
  const templated = DIAGRAM_TYPES.filter((m) => m.template !== null);
  assert.ok(templated.length >= 25, `expected >=25 templated types, got ${templated.length}`);
  const failures = [];
  for (const meta of templated) {
    await t.test(`template renders: ${meta.type}`, async () => {
      try {
        await mermaid.render(`smoke-${meta.type}`, meta.template);
      } catch (e) {
        failures.push(meta.type);
        const msg = e && e.shortMessage ? e.shortMessage : String(e);
        throw new Error(`${meta.type}: ${msg}`, { cause: e });
      }
    });
    await t.test(`template round-trips: ${meta.type}`, () => {
      const parsed = parseDiagram(meta.template);
      assert.equal(parsed.ok, true, `parse failed for ${meta.type}`);
      const text1 = serializeDiagram(parsed.doc);
      const reparsed = parseDiagram(text1);
      assert.equal(reparsed.ok, true, `re-parse failed for ${meta.type}`);
      // Canonical-form stability: serialize(parse(serialize(t))) === serialize(t).
      const text2 = serializeDiagram(reparsed.doc);
      assert.equal(text2, text1, `round-trip drift for ${meta.type}`);
    });
  }
});

test("every shape the palette offers renders with mermaid 13 under its official name", async (t) => {
  // Classic shapes through their classic syntax, named shapes through
  // `@{ shape: <short> }` - a short name mermaid rejects fails here, never
  // in front of the user.
  const quote = (s) => s.replace(/"/g, "#quot;");
  const base = parseDiagram("flowchart TD\n  A[Note]").doc;
  for (const s of FC_SHAPE_INFO) {
    await t.test(`classic shape renders: ${s.name}`, async () => {
      const body = serializeDiagram(applyOp(base, { op: "setShape", key: "A", shape: s.shape }));
      await mermaid.render(`shape-c-${s.short}`, body);
    });
  }
  for (const n of NAMED_SHAPES) {
    await t.test(`named shape renders: ${n.name}`, async () => {
      await mermaid.render(
        `shape-n-${n.short.replace(/[^\w-]/g, "-")}`,
        `flowchart TD\n  A@{ shape: ${n.short}, label: ${JSON.stringify(quote(n.name))} }\n  A --> B[End]`,
      );
    });
  }
});

test("comment pins never break mermaid rendering in any family", async (t) => {
  // The persistence design for non-flowchart families relies on mermaid
  // ignoring `%%` comment lines everywhere; guard that assumption per
  // family the editor drags in.
  const carriers = ["sequence", "class", "state", "er", "mindmap", "flowchart"];
  for (const type of carriers) {
    const meta = DIAGRAM_TYPES.find((m) => m.type === type);
    if (!meta || meta.template === null) continue;
    await t.test(`renders with a me-pin comment: ${type}`, async () => {
      await mermaid.render(`pin-${type}`, `${meta.template}\n%% me-pin X@{ x: 10, y: 20 }\n`);
    });
  }
});
