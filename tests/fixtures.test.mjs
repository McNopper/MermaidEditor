// Fixture corpus test: every diagram file in testdata/diagrams/ must
// (a) render with mermaid 13 headlessly, (b) be detected as a known type
// (not the generic fallback), (c) survive the engine round-trip stably.
// The corpus is generated and render-validated by testdata/diagrams/README.md.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import mermaid from "mermaid";
import {
  parseDiagram,
  serializeDiagram,
  detectType,
} from "../.gate/engine.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dir = join(root, "testdata", "diagrams");
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".mmd"))
  .sort();

mermaid.initialize({ startOnLoad: false });

test("fixture corpus covers the mermaid 13 diagram families", () => {
  assert.ok(files.length >= 34, `expected >=34 fixtures, found ${files.length}`);
});

for (const file of files) {
  const text = readFileSync(join(dir, file), "utf8");

  test(`fixture renders: ${file}`, async () => {
    await mermaid.render(`fx-${file.replace(/[^\w-]/g, "-")}`, text);
  });

  test(`fixture detects as a known type: ${file}`, () => {
    assert.notEqual(detectType(text), "generic", `detectType fell back to generic for ${file}`);
  });

  test(`fixture round-trips stably: ${file}`, () => {
    const p1 = parseDiagram(text);
    assert.equal(p1.ok, true, `parse failed: ${p1.ok ? "" : p1.error.message}`);
    const t1 = serializeDiagram(p1.doc);
    const p2 = parseDiagram(t1);
    assert.equal(p2.ok, true);
    assert.equal(serializeDiagram(p2.doc), t1);
  });
}
