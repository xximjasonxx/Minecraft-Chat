import assert from "node:assert/strict";
import { test } from "node:test";
import { isLocalDiagnosticPrompt } from "./local-diagnostic.ts";

test("local diagnostic accepts the fixed prompt with or without punctuation", () => {
  assert.equal(isLocalDiagnosticPrompt("Run the Blocktalk local command test."), true);
  assert.equal(isLocalDiagnosticPrompt(" run the blocktalk local command test "), true);
  assert.equal(isLocalDiagnosticPrompt("Run the Blocktalk local command test!"), true);
  assert.equal(isLocalDiagnosticPrompt("Run the Blocktalk local command test and install a mod"), false);
  assert.equal(isLocalDiagnosticPrompt("Run a local command"), false);
});
