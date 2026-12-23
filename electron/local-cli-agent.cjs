const { validCommand } = require("./local-cli.cjs");

function commandProposal(body, response) {
  if (typeof body !== "string" || response?.status !== 200 || response.contentType !== "text/event-stream"
    || typeof response.body !== "string") return null;
  try {
    const request = JSON.parse(body);
    if (request?.localTools !== true) return null;
    const events = response.body.trimEnd().split(/\r?\n\r?\n/);
    const line = events.at(-1)?.split(/\r?\n/).find((item) => item.startsWith("data: "));
    const event = JSON.parse(line.slice(6));
    const proposal = event?.type === "done" ? event.localCommandProposed : null;
    if (!proposal || Object.keys(proposal).sort().join(",") !== "command,explanation"
      || !validCommand(proposal.command) || typeof proposal.explanation !== "string"
      || !proposal.explanation.trim() || proposal.explanation.length > 300
      || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(proposal.explanation)) return null;
    return { command: proposal.command, explanation: proposal.explanation };
  } catch {
    return null;
  }
}

function createLocalCliAgent({ cli, request }) {
  let pending = null;
  let completed = null;
  let generation = 0;

  function clear() {
    generation++;
    pending = null;
    completed = null;
  }

  function register(conversationId, body, response) {
    const proposal = commandProposal(body, response);
    pending = proposal ? { conversationId, ...proposal } : null;
    return Boolean(pending);
  }

  async function run(conversationId) {
    if (!pending || pending.conversationId !== conversationId) throw new Error("No current local command proposal is available.");
    const current = pending;
    const requestGeneration = generation;
    pending = null;
    completed = null;
    const result = await cli.run(current.command, current.explanation, () => generation === requestGeneration);
    if (result.status === "completed" && generation === requestGeneration) {
      completed = { conversationId, id: result.id };
    }
    if (result.status !== "completed") return result;
    return { status: result.status, id: result.id, command: result.command };
  }

  async function share(conversationId, id) {
    if (!completed || completed.conversationId !== conversationId || completed.id !== id) {
      throw new Error("No current local command result is available.");
    }
    const requestGeneration = generation;
    const output = await cli.disclose(id, () => generation === requestGeneration);
    if (!output) return { status: "cancelled" };
    if (generation !== requestGeneration) throw new Error("The conversation changed; the result was not sent.");
    completed = null;
    const body = JSON.stringify({ localTools: true, localCommandResult: output });
    const response = await request(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, "POST", body);
    if (generation === requestGeneration) register(conversationId, body, response);
    return { status: "shared", response };
  }

  return { clear, register, run, share };
}

module.exports = { createLocalCliAgent, commandProposal };
