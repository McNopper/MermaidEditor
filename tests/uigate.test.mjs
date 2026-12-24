// The UI phase verdict (tools/ui-verdict.mjs): a phase's exit code AND its
// printed FAIL lines must agree before a run counts as green. Negative
// controls assert each failure branch can actually fail the run.

import { test } from "node:test";
import assert from "node:assert/strict";
import { uiPhaseFailed } from "../tools/ui-verdict.mjs";

test("uiPhaseFailed passes only a zero-exit run with no FAIL lines", () => {
  assert.equal(uiPhaseFailed(0, "PASS  boot\nPASS  drag\nDRAGTEST DONE\ndriver exit: 0\n"), false);
});

test("uiPhaseFailed negative controls: exit 0 with FAIL lines fails (LF and CRLF)", () => {
  assert.equal(uiPhaseFailed(0, "PASS  a\nFAIL  b - wrong tip\nDRAGTEST DONE\n"), true);
  assert.equal(uiPhaseFailed(0, "PASS  a\r\nFAIL  b - wrong tip\r\n"), true);
  assert.equal(uiPhaseFailed(0, "FAIL  first line fails\n"), true);
});

test("uiPhaseFailed negative controls: non-zero exit or signal-kill fails even with no FAIL lines", () => {
  assert.equal(uiPhaseFailed(1, "PASS  a\n"), true);
  assert.equal(uiPhaseFailed(5, "unknown phase: nope\n"), true);
  assert.equal(uiPhaseFailed(null, "partial output\n"), true);
  assert.equal(uiPhaseFailed(undefined, ""), true);
});
