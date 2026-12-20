// Headless smoke render of every New-diagram template through mermaid v13
// (v13 renders in Node without a browser). A template that mermaid rejects
// fails the gate here - never in front of the user.

import { test } from "node:test";
import assert from "node:assert/strict";
import mermaid from "mermaid";
import { DIAGRAM_TYPES, parseDiagram, serializeDiagram } from "../.gate/engine.mjs";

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
