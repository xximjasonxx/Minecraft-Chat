const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createLocalDiagnostic } = require("./local-diagnostic.cjs");

test("local diagnostic runs only after confirmation and reports cancellation", async () => {
  let runs = 0;
  const cancelled = createLocalDiagnostic({ confirm: async () => false, run: async () => { runs++; } });
  assert.equal(await cancelled(), false);
  assert.equal(runs, 0);

  const accepted = createLocalDiagnostic({ confirm: async () => true, run: async () => { runs++; } });
  assert.equal(await accepted(), true);
  assert.equal(runs, 1);
});

test("local diagnostic rejects overlapping requests and recovers after failure", async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const diagnostic = createLocalDiagnostic({ confirm: async () => true, run: async () => pending });
  const first = diagnostic();
  await assert.rejects(diagnostic(), /already running/);
  finish();
  assert.equal(await first, true);

  let attempt = 0;
  const failing = createLocalDiagnostic({
    confirm: async () => true,
    run: async () => { if (++attempt === 1) throw new Error("Companion failed."); },
  });
  await assert.rejects(failing(), /Companion failed/);
  assert.equal(await failing(), true);
});
