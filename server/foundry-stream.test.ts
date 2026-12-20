import assert from "node:assert/strict";
import { test } from "node:test";
import { readFoundryStream } from "./index.ts";

const encode = (text: string) => new TextEncoder().encode(text);
const event = (value: unknown) => `data: ${JSON.stringify(value)}\r\n\r\n`;
const delta = (content: string) => event({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });
const stop = event({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
const done = "data: [DONE]\r\n\r\n";

function streamResponse(bytes: Uint8Array, size = bytes.length): Response {
  let position = 0;
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (position === bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(position, position + size));
      position = Math.min(position + size, bytes.length);
    },
  }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

test("Foundry stream reconstructs fragmented UTF-8 events and waits for completion", async () => {
  const raw = JSON.stringify({ type: "answer", text: "Build a tower 🌿" });
  const body = event({ choices: [], prompt_filter_results: [] }) + delta(raw.slice(0, 12)) + delta(raw.slice(12)) + stop + done;
  assert.equal(await readFoundryStream(streamResponse(encode(body), 1)), raw);
});

test("Foundry stream rejects malformed, filtered, interrupted and oversized streams", async () => {
  const invalid = [
    "data: nope\n\n",
    event({ error: { message: "failed" } }),
    event({ choices: [], prompt_filter_results: [{ content_filter_results: { violence: { filtered: true } } }] }),
    event({ choices: [{ index: 0, delta: {}, finish_reason: "content_filter" }] }) + done,
    event({ choices: [{ index: 0, delta: {}, finish_reason: "length" }] }) + done,
    delta("partial") + done,
    delta("partial") + stop,
    delta("partial") + stop + done + delta("extra"),
    `data: ${"x".repeat(128 * 1024)}\n\n`,
  ];
  for (const body of invalid) {
    await assert.rejects(readFoundryStream(streamResponse(encode(body), 4096)));
  }
  await assert.rejects(readFoundryStream(new Response("not an event stream")));
  await assert.rejects(readFoundryStream(streamResponse(new Uint8Array([0xff]))));
});

test("Foundry stream cancels its reader when a response is malformed", async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encode("data: not-json\n\n"));
    },
    cancel() {
      cancelled = true;
    },
  }), { headers: { "content-type": "text/event-stream" } });
  await assert.rejects(readFoundryStream(response));
  assert.equal(cancelled, true);
});
