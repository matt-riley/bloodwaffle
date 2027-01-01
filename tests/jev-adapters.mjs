import test from "node:test";
import assert from "node:assert/strict";
import { agent, until } from "./fixture.mjs";
import { jevFixture } from "./jev-fixture.mjs";

const model = "jev-1.14.0";
const name = "typesafe_ask";
const batch = {
  state: "The test returned a missing-file error.",
  questions: {
    clear: { type: "noul", instructions: "Is the symptom clear?" },
    repeatable: { type: "noul", instructions: "Is recurrence likely?" },
  },
};
const advisory = {
  model,
  answers: {
    clear: { type: "noul", noul: 0.9 },
    repeatable: { type: "noul", noul: 0.4 },
  },
  usage: { input_tokens: 70, output_tokens: 28 },
};

function primaryEvents(responses, ask, id) {
  const usage = { input_tokens: ask ? 40 : 60, output_tokens: ask ? 5 : 8 };
  const text = "Returned to primary.";
  if (responses) {
    const item = ask
      ? {
          type: "function_call",
          id: "fc_" + id,
          call_id: id,
          name,
          arguments: JSON.stringify(batch),
        }
      : { type: "message", content: [{ type: "output_text", text }] };
    return [
      {
        type: "response.completed",
        response: { status: "completed", output: [item], usage },
      },
    ];
  }
  const content_block = ask
    ? { type: "tool_use", id, name, input: batch }
    : { type: "text", text };
  return [
    {
      type: "message_start",
      message: {
        role: "assistant",
        content: [],
        usage: { input_tokens: usage.input_tokens },
      },
    },
    { type: "content_block_start", index: 0, content_block },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: ask ? "tool_use" : "end_turn" },
      usage: { output_tokens: usage.output_tokens },
    },
    { type: "message_stop" },
  ];
}

for (const retry of [true, false]) {
  test(
    "direct Jev stays stable through a three-request " +
      (retry ? "retry" : "Messages continuation"),
    async (t) => {
      const bodies = [];
      let disclosures = 0;
      const { call, folder, done, providerBase } = await agent(t, {
        ...(await jevFixture()),
        blank: true,
        onJev({ res }) {
          disclosures++;
          res.end(JSON.stringify(advisory));
        },
        onModel({ res, body, turn }) {
          bodies.push(body);
          if (retry && turn === 1) {
            res.writeHead(503, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ error: { message: "Busy" } }));
          }
          const events = primaryEvents(false, !retry && turn <= 2, "c" + turn);
          if (!retry && turn === 1) {
            events[1].content_block = {
              type: "tool_use",
              id: "c1",
              name: "read",
              input: { path: "note.txt" },
            };
            events[1].index = events[2].index = 1;
            events.splice(
              1,
              0,
              {
                type: "content_block_start",
                index: 0,
                content_block: {
                  type: "thinking",
                  thinking: "",
                  signature: "before-read",
                },
              },
              { type: "content_block_stop", index: 0 },
            );
          }
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.end(
            events
              .map((event) => "data: " + JSON.stringify(event) + "\n\n")
              .join(""),
          );
        },
      });
      await call("add-provider", {
        kind: "anthropic-messages",
        name: "lab",
        folder: providerBase,
        model: "claude-sonnet-4-6",
        flag: true,
        contextWindow: 16384,
        maxTokens: 2048,
      });
      await call("defaults", { id: 2, folder, flag: true });
      const project = await call("state", { id: 2 });
      await call("jev-settings", {
        id: 2,
        folder: project.folder,
        token: project.jev.stamp,
        name: model,
        jev: { direct: true },
      });
      await call("run-limits", { id: 2, limits: { requests: 3 } });
      const { id } = await call("prompt", {
        id: 2,
        text: "Check this locally",
        thinking: "medium",
        jevClient: true,
      });
      const result = await done(id);
      assert.ok(bodies[0].tools.some((tool) => tool.name === name));
      assert.equal(bodies.length, retry ? 2 : 3, result.events.at(-1).text);
      if (retry) assert.deepEqual(bodies[1], bodies[0]);
      else {
        assert.deepEqual(bodies[1].tools, bodies[0].tools);
        assert.equal(
          bodies[1].messages.find((m) => m.role === "assistant").content[0]
            .signature,
          "before-read",
        );
        assert.match(
          bodies[2].messages.at(-1).content.at(-1).content,
          /request/i,
        );
      }
      assert.equal(result.events.at(-1).text, "Returned to primary.");
      assert.equal(disclosures, 0);
      assert.equal(result.usage.jev.requests, 0);
    },
  );
}

test("Responses and Messages require exact one-shot Jev disclosure and keep service usage separate", async (t) => {
  const fixture = await jevFixture();
  for (const kind of ["openai-responses", "anthropic-messages"]) {
    await t.test(kind, async (t) => {
      const responses = kind === "openai-responses";
      const primary = [],
        sent = [];
      const { call, api, token, folder, providerBase, done } = await agent(t, {
        ...fixture,
        blank: true,
        onJev({ json, req, res }) {
          sent.push({
            json,
            auth: req.headers.authorization,
            bytes: Number(req.headers["content-length"]),
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(advisory));
        },
        onModel({ req, res, body, turn }) {
          primary.push({
            body,
            url: req.url,
            bytes: Number(req.headers["content-length"]),
          });
          const events = primaryEvents(
            responses,
            turn % 2 === 1,
            "call_" + Math.ceil(turn / 2),
          );
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.end(
            events
              .map((event) => "data: " + JSON.stringify(event) + "\n\n")
              .join(""),
          );
        },
      });
      await call("add-provider", {
        name: "primary",
        kind,
        model: "coder",
        folder: providerBase,
      });
      await call("defaults", { id: 2, folder, flag: true });
      const { id } = await call("create", {
        id: 2,
        kind: "session",
        name: "Adapter fixture",
      });
      const prompt = (purpose) =>
        call("prompt", {
          id,
          purpose,
          text: "Check this locally",
          jevClient: true,
        });
      const state = () => call("state", { id });
      const enabled = (at) =>
        primary[at].body.tools.some((tool) => tool.name === name);
      const result = (at) => {
        const { body } = primary[at];
        return responses
          ? body.input.at(-1)
          : body.messages.at(-1).content.at(-1);
      };

      // The stub fabricates a tool request even when the schema is absent.
      await prompt("code");
      const disabled = await done(id);
      assert.equal(primary.length, 2);
      assert(!enabled(0));
      assert.equal(disabled.usage.jev.requests, 0);
      assert.equal(sent.length, 0);
      await call("jev-settings", {
        id: 2,
        folder: (await state()).folder,
        token: (await call("state", { id: 2 })).jev.stamp,
        name: model,
        jev: { direct: true },
      });
      await prompt("inspect");
      const inspect = await done(id);
      assert.equal(primary.length, 4);
      assert(!enabled(2));
      assert.equal(inspect.usage.jev.requests, 0);
      assert.equal(sent.length, 0);

      await call("run-limits", { id, limits: { requests: 3, tokens: 200000 } });
      await prompt("code");
      const { live } = await until(async () => {
        const s = await state();
        return s.live.dialogs.length && s;
      });
      assert.equal(primary.length, 5);
      assert(enabled(4));
      assert.equal(live.dialogs.length, 1);
      const [dialog] = live.dialogs;
      assert.equal(dialog.method, "disclosure");
      assert.deepEqual(JSON.parse(dialog.message), { model, ...batch });
      assert.equal(sent.length, 0);
      const approve = {
        op: "dialog",
        id,
        token: live.turn,
        name: dialog.id,
        flag: true,
        kind: "send-once",
        text: dialog.message,
      };
      await api(token, { ...approve, text: approve.text + " " }, 409);
      assert.equal(sent.length, 0);
      await api(token, approve);
      const finished = await done(id);
      assert.deepEqual(sent, [
        {
          json: dialog.message,
          auth: "Bearer stub-only",
          bytes: Buffer.byteLength(dialog.message),
        },
      ]);
      assert.equal(primary.length, 6);
      assert(!enabled(5));
      assert(
        primary.every(
          (request) =>
            request.url === (responses ? "/v1/responses" : "/v1/messages") &&
            request.bytes > 0,
        ),
      );
      const returned = result(5);
      assert.equal(
        returned.type,
        responses ? "function_call_output" : "tool_result",
      );
      assert.equal(
        responses ? returned.call_id : returned.tool_use_id,
        "call_3",
      );
      assert.match(
        responses ? returned.output : returned.content,
        /Advisory only/,
      );
      assert.equal(finished.events.at(-1).text, "Returned to primary.");
      assert.equal(finished.usage.turn.requests, 2);
      assert.equal(finished.usage.turn.inputTokens, 100);
      assert.equal(finished.usage.turn.outputTokens, 13);
      assert.equal(finished.usage.jev.requests, 1);
      assert.equal(finished.usage.jev.inputTokens, 70);
      assert.equal(finished.usage.jev.outputTokens, 28);
      assert.equal(finished.usage.session.requests, 6);
      await api(token, approve, 409);
      assert.equal(sent.length, 1);
    });
  }
});
