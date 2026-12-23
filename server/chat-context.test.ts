import assert from "node:assert/strict";
import { test } from "node:test";
import { titleFromPrompt } from "./chat-context.ts";

test("titles normalize whitespace and unsafe display controls with an empty fallback", () => {
  assert.equal(titleFromPrompt(" \n How do I build\n a secret base? \t"), "How do I build a secret base?");
  assert.equal(titleFromPrompt("\t\u202e\u0000"), "New chat");
});

test("titles preserve Unicode graphemes and bound long prompts", () => {
  const emoji = "👨‍👩‍👧‍👦";
  assert.equal(titleFromPrompt(`日本語の城 ${emoji}`), `日本語の城 ${emoji}`);
  assert.equal(titleFromPrompt(emoji.repeat(61)), `${emoji.repeat(59)}\u2026`);
  assert.equal(titleFromPrompt("e\u0301".repeat(60)), "e\u0301".repeat(60));
});
