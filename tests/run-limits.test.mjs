import test from "node:test";
import assert from "node:assert/strict";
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
