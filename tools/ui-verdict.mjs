// Pure verdict for a real-pointer UI phase run: the driver exit code AND
// its captured output decide together, so a phase script that exits 0
// after printing `FAIL  ...` lines can never report a green run.
// Tested headlessly (with negative controls) in tests/uigate.test.mjs.

export function uiPhaseFailed(driverCode, output) {
  if (driverCode !== 0) return true; // non-zero exit, null (signal) or undefined all fail
  return /(?:^|\r?\n)FAIL[ \t]+/.test(String(output ?? ""));
}
