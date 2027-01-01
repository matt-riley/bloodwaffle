import test from "node:test";
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { agent, until } from "./fixture.mjs";

test("a single request blocks a retry and survives restart", async (t) => {
  const { call, done, requests, stop, start } = await agent(t, {
    respond: () => ({ status: 429 }),
  });
  const limits = { requests: 1, minutes: 2, tokens: 0 };
  await call("run-limits", { id: 2, limits });
  const { id } = await call("prompt", { id: 2, text: "Try once" });
  const result = await done(id);
  assert.equal(requests.length, 1);
  assert.equal(result.usage.turn.requests, 1);
  assert.deepEqual(result.usage.run.limits, limits);
  assert.match(result.usage.run.reason, /1-request limit/);
  await stop();
  await start();
  assert.deepEqual((await call("state", { id })).usage, result.usage);
  assert.equal(requests.length, 1);
});

test("exhaustion preserves the last complete answer and skips further work", async (t) => {
  const { call, done, folder, requests } = await agent(t, {
    respond: (_, turn) =>
      turn === 1 || turn === 2
        ? {
            calls: [
              {
                name: "write",
                args: { path: "work.js", content: "const ready = true" },
              },
            ],
          }
        : { text: "Last complete answer." },
  });
  await call("run-limits", { id: 2, limits: { requests: 1 } });
  const { id } = await call("prompt", { id: 2, text: "Write once" });
  const denied = await done(id);
  assert.equal(requests.length, 1);
  assert.match(denied.usage.run.reason, /1-request limit/);
  await assert.rejects(access(join(folder, "work.js")), { code: "ENOENT" });
  await call("run-limits", { id: 2, limits: { requests: 2 } });
  await call("prompt", { id, text: "Write and verify" });
  const finished = await done(id);
  assert.equal(requests.length, 3);
  assert.equal(finished.usage.turn.requests, 2);
  assert.match(finished.usage.run.reason, /2-request limit/);
  assert.equal(
    finished.events.filter((e) => e.kind === "assistant").at(-1).text,
    "Last complete answer.",
  );
  assert(
    finished.events.some(
      (e) =>
        e.kind === "verification" ||
        e.text.includes("Verification was interrupted"),
    ),
  );
});

test("incomplete reports stop a continuation only with a token threshold", async (t) => {
  const { call, done, requests } = await agent(t, {
    respond: (_, turn) =>
      turn === 1 || turn === 2
        ? { calls: [{ name: "read", args: { path: "missing.txt" } }] }
        : { text: "Finished" },
  });
  await call("run-limits", { id: 2, limits: { tokens: 1 } });
  const { id } = await call("prompt", { id: 2, text: "Over budget" });
  const denied = await done(id);
  assert.equal(requests.length, 0);
  assert.equal(denied.usage.turn.requests, 0);
  assert.match(denied.usage.run.reason, /threshold/);
  await call("run-limits", { id: 2, limits: { tokens: 100000 } });
  await call("prompt", { id, text: "Read without usage" });
  const partial = await done(id);
  assert.equal(requests.length, 1);
  assert.match(partial.usage.run.reason, /incomplete/);
  await call("run-limits", { id: 2, limits: { tokens: 0 } });
  await call("prompt", { id, text: "Read again" });
  const finished = await done(id);
  assert.equal(requests.length, 3);
  assert.equal(finished.events.at(-1).text, "Finished");
});

test("the lowest live request limit survives a later increase and returns steering unsent", async (t) => {
  const pending = Promise.withResolvers();
  const { call, done, requests } = await agent(t, {
    onModel({ res, turn }) {
      if (turn > 1) return res.end("Unexpected restart");
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      pending.resolve(res);
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Hold a response" });
  const res = await pending.promise;
  await call("steer", { id, text: "Continue with this" });
  await call("run-limits", { id: 2, limits: { requests: 1 } });
  await call("run-limits", { id: 2, limits: { requests: 2 } });
  res.end(
    'data: {"choices":[{"delta":{"content":"Saved answer"},"finish_reason":"stop"}]}\n\n',
  );
  const result = await done(id);
  assert.equal(requests.length, 1);
  assert.equal(result.usage.run.limits.requests, 1);
  assert.equal(
    result.events.find((e) => e.kind === "steer").delivery,
    "unsent",
  );
  assert.equal(
    result.events.find((e) => e.kind === "assistant").text,
    "Saved answer",
  );
});

test("an interrupted transport is counted on restart without a new dispatch", async (t) => {
  const { call, crash, start, requests } = await agent(t, {
    respond: () => ({ text: "Partial", hold: true }),
  });
  const { id } = await call("prompt", { id: 2, text: "Start" });
  await until(
    async () => (await call("state", { id })).live.partial === "Partial",
  );
  await crash();
  await start();
  const state = await call("state", { id });
  assert.equal(requests.length, 1);
  assert.equal(state.usage.turn.requests, 1);
  assert.equal(state.usage.turn.outputReports, 0);
  assert.match(state.usage.run.reason, /server stopped/i);
});

test("owner policy validation rejects invalid numbers and keeps details private", async (t) => {
  const { call, api, token } = await agent(t);
  const invite = await call("invite", { id: 2, role: 4 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Guest",
  });
  await api(
    guest.token,
    { op: "run-limits", id: 2, limits: { requests: 1 } },
    403,
  );
  for (const limits of [
    { requests: -1 },
    { requests: 0 },
    { requests: 1.5 },
    { requests: 81 },
    { minutes: 0 },
    { minutes: 61 },
    { minutes: true },
    { tokens: -1 },
    { tokens: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    await api(token, { op: "run-limits", id: 2, limits }, 400);
  }
  await call("run-limits", {
    id: 2,
    limits: { requests: 2, minutes: 5, tokens: 1000 },
  });
  assert.equal((await api(guest.token, { op: "share", id: 2 })).limits, null);
  assert.equal((await api(guest.token, { op: "state", id: 2 })).limits, null);
  await call("coding", { id: 2, coding: { own: true, confirm: true } });
  assert.deepEqual((await call("share", { id: 2 })).effectiveLimits, {
    requests: 2,
    minutes: 5,
    tokens: 1000,
  });
});

test("each model adapter fits before dispatch and counts repeated usage once", async (t) => {
  const sent = [];
  const { call, done, providerBase } = await agent(t, {
    blank: true,
    onModel({ body, res, req }) {
      sent.push({ url: req.url, bytes: Number(req.headers["content-length"]) });
      const report = { input_tokens: 80, output_tokens: 7 };
      let events;
      if (body.input) {
        const response = {
          status: "completed",
          usage: { ...report, input_tokens_details: { cached_tokens: 5 } },
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: "Done." }],
            },
          ],
        };
        events = [{ type: "response.completed", response }];
      } else if (body.max_tokens) {
        events = [
          {
            type: "message_start",
            message: {
              usage: {
                input_tokens: 70,
                cache_read_input_tokens: 5,
                cache_creation_input_tokens: 5,
              },
            },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "Done." },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 7 },
          },
          { type: "message_stop" },
        ];
      } else {
        const trailer = {
          choices: [],
          usage: {
            prompt_tokens: 80,
            completion_tokens: 7,
            prompt_tokens_details: { cached_tokens: 5 },
          },
        };
        events = [
          { choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] },
          trailer,
          trailer,
        ];
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
      );
    },
  });
  for (const kind of [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
  ]) {
    await call("add-provider", {
      name: kind,
      kind,
      folder: providerBase,
      model: "model",
    });
    await call("run-limits", { id: 2, limits: { tokens: 1 } });
    const before = sent.length;
    const { id } = await call("prompt", {
      id: 2,
      model: kind + "/model",
      text: "Count this",
    });
    assert.match((await done(id)).usage.run.reason, /threshold/);
    assert.equal(sent.length, before);
    await call("run-limits", { id: 2, limits: { tokens: 100000 } });
    await call("prompt", { id, text: "Try again" });
    const state = await done(id);
    assert.equal(state.events.at(-1).text, "Done.");
    assert.equal(sent.length, before + 1);
    assert.equal(state.usage.turn.requests, 1);
    assert.equal(state.usage.turn.inputTokens, 80);
    assert.equal(state.usage.turn.outputTokens, 7);
    assert.equal(state.usage.turn.cachedTokens, 5);
  }
  assert.deepEqual(
    sent.map((s) => s.url.split("/").at(-1)),
    ["completions", "responses", "messages"],
  );
  assert(sent.every((s) => s.bytes > 0));
});
