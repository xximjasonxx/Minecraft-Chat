const assert = require("node:assert/strict");
const { mkdtemp, mkdir, readFile, realpath, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { createLocalCli } = require("./local-cli.cjs");
const { commandProposal, createLocalCliAgent } = require("./local-cli-agent.cjs");

function response(proposal) {
  return {
    status: 200,
    contentType: "text/event-stream",
    body: `data: ${JSON.stringify({ type: "done", localCommandProposed: proposal })}\n\n`,
  };
}

test("a model proposal runs in the selected folder and only approved results reach the model", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-cli-agent-")));
  const selected = join(root, "selected");
  let commandApproval = "cancel";
  let outputApproval = "cancel";
  const requests = [];
  try {
    await mkdir(selected);
    const cli = createLocalCli({
      folderStore: { load: async () => ({ path: selected, available: true }) },
      approvalFile: join(root, "settings.json"),
      confirmCommand: async () => commandApproval,
      confirmDisclosure: async () => outputApproval,
    });
    const agent = createLocalCliAgent({
      cli,
      request: async (path, method, body) => {
        requests.push({ path, method, body: JSON.parse(body) });
        return response({ command: "cat result.txt", explanation: "Read the result." });
      },
    });
    const first = { command: "printf hello > result.txt; cat result.txt", explanation: "Create and read a file." };
    const body = JSON.stringify({ content: "Create and read a file", localTools: true });
    assert.equal(agent.register("conversation", body, response(first)), true);
    assert.deepEqual(await agent.run("conversation"), { status: "cancelled" });
    await assert.rejects(readFile(join(selected, "result.txt")), { code: "ENOENT" });
    agent.register("conversation", body, response(first));
    commandApproval = "once";
    const ran = await agent.run("conversation");
    assert.equal(Object.hasOwn(ran, "output"), false);
    assert.equal(await readFile(join(selected, "result.txt"), "utf8"), "hello");
    assert.deepEqual(await agent.share("conversation", ran.id), { status: "cancelled" });
    assert.equal(requests.length, 0);
    outputApproval = "once";
    assert.equal((await agent.share("conversation", ran.id)).status, "shared");
    assert.deepEqual(requests[0].body.localCommandResult, {
      command: first.command, output: "hello", exitCode: 0,
    });
    const next = await agent.run("conversation");
    assert.equal(next.status, "completed");
    assert.equal(Object.hasOwn(next, "exitCode"), false);
    await assert.rejects(agent.run("conversation"), /No current/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("proposals must be complete, opted in, current and bound to their conversation", async () => {
  const proposal = { command: "pwd", explanation: "Show location." };
  assert.equal(commandProposal("{}", response(proposal)), null);
  assert.equal(commandProposal('{"localTools":true}', response({ ...proposal, scope: "app" })), null);
  assert.equal(commandProposal('{"localTools":true}', { ...response(proposal), body: "data: {broken}\n\n" }), null);
  const agent = createLocalCliAgent({ cli: {}, request: async () => response(proposal) });
  agent.register("first", '{"localTools":true}', response(proposal));
  await assert.rejects(agent.run("second"), /No current/);
  agent.clear();
  await assert.rejects(agent.run("first"), /No current/);
});

test("clearing a proposal while approval is open prevents execution and standing approval", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-cli-stale-")));
  let release;
  let entered;
  const gate = new Promise((resolve) => { release = resolve; });
  const prompted = new Promise((resolve) => { entered = resolve; });
  try {
    const cli = createLocalCli({
      folderStore: { load: async () => ({ path: root, available: true }) },
      approvalFile: join(root, "approval.json"),
      confirmCommand: async () => { entered(); await gate; return "app"; },
      confirmDisclosure: async () => "cancel",
    });
    const agent = createLocalCliAgent({ cli, request: async () => { throw new Error("unexpected request"); } });
    agent.register("first", '{"localTools":true}', response({
      command: "printf test > file", explanation: "Create a test file.",
    }));
    const pending = agent.run("first");
    await prompted;
    agent.clear();
    release();
    await assert.rejects(pending, /conversation changed/);
    await assert.rejects(readFile(join(root, "file")), { code: "ENOENT" });
    assert.equal(await cli.scope("command"), "ask");
  } finally {
    release();
    await rm(root, { recursive: true, force: true });
  }
});

test("clearing a result while disclosure is open prevents sharing and standing approval", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-cli-stale-share-")));
  let release;
  let entered;
  const gate = new Promise((resolve) => { release = resolve; });
  const prompted = new Promise((resolve) => { entered = resolve; });
  let requests = 0;
  try {
    const cli = createLocalCli({
      folderStore: { load: async () => ({ path: root, available: true }) },
      approvalFile: join(root, "approval.json"),
      confirmCommand: async () => "once",
      confirmDisclosure: async () => { entered(); await gate; return "app"; },
    });
    const agent = createLocalCliAgent({ cli, request: async () => { requests++; return response(null); } });
    agent.register("first", '{"localTools":true}', response({ command: "printf test", explanation: "Test output." }));
    const result = await agent.run("first");
    const pending = agent.share("first", result.id);
    await prompted;
    agent.clear();
    release();
    await assert.rejects(pending, /conversation changed/);
    assert.equal(requests, 0);
    assert.equal(await cli.scope("disclosure"), "ask");
  } finally {
    release();
    await rm(root, { recursive: true, force: true });
  }
});
