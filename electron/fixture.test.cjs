const assert = require("node:assert/strict");
const { test } = require("node:test");
const { proposedFixtureWrite, runFixtureWrite } = require("./fixture.cjs");

test("only a successful terminal SSE action can authorize the temporary diagnostic", () => {
  const event = (value) => `data: ${JSON.stringify(value)}\n\n`;
  const proposal = event({ type: "done", fixtureWriteProposed: true });
  const response = { status: 200, contentType: "text/event-stream", body: proposal };
  const request = JSON.stringify({ content: "Run the Blocktalk Minecraft mod install test." });
  assert.equal(proposedFixtureWrite(request, response), true);
  assert.equal(proposedFixtureWrite(JSON.stringify({ content: "Find Sodium" }), response), false);
  assert.equal(proposedFixtureWrite("{", response), false);
  assert.equal(proposedFixtureWrite(request, { ...response, body: proposal + event({ type: "error" }) }), false);
  assert.equal(proposedFixtureWrite(request, { ...response, body: event({ type: "token", delta: proposal }) }), false);
  assert.equal(proposedFixtureWrite(request, { ...response, status: 403 }), false);
  assert.equal(proposedFixtureWrite(request, { ...response, contentType: "application/json" }), false);
});

test("declining makes no requests, and substituted metadata cannot trigger a CDN download", async () => {
  let requests = 0;
  const selectedFolder = { load: async () => ({ path: "/chosen", available: true }) };
  const fetchImpl = async (url, options) => {
    requests++;
    assert.equal(new URL(url).origin, "https://api.modrinth.com");
    assert.equal(options.redirect, "error");
    return Response.json({ id: "unexpected-version" });
  };
  assert.equal(await runFixtureWrite(async () => false, fetchImpl, selectedFolder), false);
  assert.equal(requests, 0);
  await assert.rejects(runFixtureWrite(async () => true, fetchImpl, selectedFolder), /did not match the pinned/);
  assert.equal(requests, 1);
});

test("local file diagnostics require a selected, available Minecraft folder", async () => {
  let confirms = 0;
  let requests = 0;
  const confirm = async () => { confirms++; return true; };
  const fetchImpl = async () => { requests++; throw new Error("must not fetch"); };
  for (const folder of [null, { path: "/missing", available: false }]) {
    await assert.rejects(runFixtureWrite(confirm, fetchImpl, { load: async () => folder }), /Select an available Minecraft folder/);
  }
  await assert.rejects(runFixtureWrite(confirm, fetchImpl), /Select an available Minecraft folder/);
  assert.equal(confirms, 0);
  assert.equal(requests, 0);
});
