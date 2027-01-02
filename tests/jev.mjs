import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { agent, setup, until } from "./fixture.mjs";
import { jevFixture } from "./jev-fixture.mjs";

const model = "jev-1.14.0";
const batch = {
  state: { symptom: "unrelated-private-sample" },
  questions: {
    plausible: { type: "noul", instructions: "Is the symptom clear?" },
    cause: {
      type: "choice",
      instructions: "Best explanation?",
      criteria: { slow: "Slow network", unknown: "Insufficient evidence" },
    },
    impact: {
      type: "score",
      instructions: "How severe?",
      criteria: ["Cosmetic", "Blocking"],
    },
  },
};
const reply = {
  model,
  answers: {
    plausible: { type: "noul", noul: 0.51 },
    cause: {
      type: "choice",
      choice: "slow",
      confidence: 0.3,
      probabilities: { slow: 0.7, unknown: 0.3 },
    },
    impact: {
      type: "score",
      score: 0.85,
      confidence: 0.45,
      probabilities: { 0: 0.15, 1: 0.85 },
    },
  },
  usage: { input_tokens: 70, output_tokens: 28 },
};

test("Jev uses one reviewed request with no hidden context, side effects or replay", async (t) => {
  const captured = [];
  const tools = [];
  let status = 200,
    response = JSON.stringify(reply),
    hold = false;
  const fixture = await jevFixture();
  const f = await agent(t, {
    ...fixture,
    operationalEvents: true,
    onJev({ json, req, res }) {
      assert.equal(req.headers.authorization, "Bearer stub-only");
      captured.push(json);
      if (hold) return;
      res.writeHead(status, {
        "Content-Type": "application/json",
        Location: "/v1/systemone",
      });
      res.end(response);
    },
    respond(body) {
      tools.push(body.tools.map((tool) => tool.function.name));
      if (body.messages.at(-1).role === "tool")
        return { text: "Returned to primary." };
      return { calls: [{ name: "typesafe_ask", args: batch }] };
    },
  });
  const { call, folder, api, token, done, requests, dir } = f;
  await call("defaults", { id: 2, folder, flag: true });
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Jev fixture",
  });
  const ask = {
    op: "ask-jev",
    id,
    jevClient: true,
    purpose: "code",
    text: JSON.stringify(batch),
  };
  const state = () => call("state", { id });
  const policy = async (direct) =>
    call("jev-settings", {
      id: 2,
      folder: (await state()).folder,
      token: (await call("state", { id: 2 })).jev.stamp,
      name: model,
      jev: { direct },
    });
  const review = async () => {
    const { live } = await until(async () => {
      const s = await state();
      return s.live.dialogs.length && s;
    });
    const [dialog] = live.dialogs;
    assert.equal(dialog.method, "disclosure");
    assert.deepEqual(JSON.parse(dialog.message), { model, ...batch });
    return {
      op: "dialog",
      id,
      token: live.turn,
      name: dialog.id,
      kind: "send-once",
      flag: true,
      text: dialog.message,
    };
  };
  await api(token, ask, 403);
  await policy(true);
  for (const purpose of ["inspect", "plan", ""])
    await api(token, { ...ask, purpose }, 403);
  for (const text of [
    ask.text.replace(
      "Best explanation?",
      "Authorization: Bearer sk-012345678901234567890123456789",
    ),
    ask.text.replace("symptom", "☕".repeat(12000)),
  ])
    await api(token, { ...ask, text }, 400);
  await api(token, ask);
  const deny = await review();
  await api(token, { ...deny, flag: false, kind: "cancel", text: "" });
  await done(id);
  assert.equal(captured.length, 0);
  await api(token, ask);
  const send = await review();
  await api(token, { ...send, text: send.text + " " }, 409);
  await api(token, send);
  const s = await done(id);
  assert.equal(requests.length, 0);
  assert.deepEqual(captured, [send.text]);
  assert.equal(s.usage.jev.inputTokens, 70);
  assert.match(s.events.at(-1).text, /uncertain.*|probability of yes/);
  assert.match(s.events.at(-1).text, /Score/);
  await api(token, send, 409);
  await call("prompt", { id, text: "Ask one question", jevClient: true });
  const tool = await review();
  await api(token, tool);
  const result = await done(id);
  assert.equal(requests.length, 2);
  assert.equal(captured.length, 2);
  assert.equal(result.usage.jev.requests, 1);
  assert.equal(result.usage.turn.requests, 2);
  assert.match(requests.at(-1).at(-1).content, /Advisory only/);
  // Built-in Review is read-only, so it withdraws a batch that still waits for
  // approval and never offers one of its own.
  const offered = () => tools.at(-1).includes("typesafe_ask");
  await call("prompt", { id, text: "Ask again", jevClient: true });
  const late = await review();
  assert.ok(offered());
  await call("steer", { id, text: "/builtin:review this" });
  await done(id);
  await api(token, late, 409);
  assert.equal(captured.length, 2);
  assert.ok(!offered());
  await call("prompt", { id, text: "/builtin:review this", jevClient: true });
  await done(id);
  assert.ok(!offered());
  assert.equal(captured.length, 2);
  const [command] = (await call("suggestions", { id })).map((c) => c.command);
  await api(token, { ...ask, command }, 403);
  // The live, authorised view can show distributions too large for the
  // durable receipt. Retain at most 2 KiB in the parent activity history.
  const criteria = Object.fromEntries(
    Array.from({ length: 16 }, (_, i) => [
      "choice_identifier_with_a_long_name_" + i,
      "Option " + i,
    ]),
  );
  const probabilities = Object.fromEntries(
    Object.keys(criteria).map((key) => [key, 1 / 16]),
  );
  const questions = {},
    answers = {};
  for (let i = 0; i < 8; ++i) {
    questions["q" + i] = {
      type: "choice",
      instructions: "Choose an option.",
      criteria,
    };
    answers["q" + i] = {
      type: "choice",
      choice: Object.keys(criteria)[0],
      confidence: 0.25,
      probabilities,
    };
  }
  response = JSON.stringify({ model, answers });
  await api(token, {
    ...ask,
    text: JSON.stringify({ state: "fixture-only large state", questions }),
  });
  const large = await until(async () => {
    const { live } = await state();
    return live.dialogs.length && live;
  });
  const [dialog] = large.dialogs;
  await api(token, {
    ...send,
    name: dialog.id,
    token: large.turn,
    text: dialog.message,
  });
  const expanded = (await done(id)).events.at(-1);
  assert.match(
    expanded.text,
    /q7:.*choice_identifier_with_a_long_name_15 0.0625/,
  );
  const stored = JSON.parse(await readFile(join(dir, "site.json"), "utf8"));
  const summary = stored.places
    .find((p) => p.id === id)
    .events.find((e) => e.id === expanded.id);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 2048);
  assert.match(summary.text, /abbreviated distribution/);
  assert.ok(!JSON.stringify(stored).includes("fixture-only large state"));
  response = JSON.stringify(reply);
  for (status of [401, 429, 529, 307, 200, 200]) {
    if (status === 200) response = response === "{" ? "X".repeat(65537) : "{";
    const before = captured.length;
    await api(token, ask);
    await api(token, await review());
    const failed = await done(id);
    assert.equal(captured.length, before + 1);
    assert.match(failed.events.at(-1).text, /No retry/);
  }
  response = JSON.stringify({
    model,
    answers: { plausible: { type: "noul", noul: 42 } },
    usage: { input_tokens: 22 },
  });
  await api(token, ask);
  await api(token, await review());
  const invalid = await done(id);
  assert.match(
    invalid.events.at(-1).text,
    /Invalid TypeSafe answer.*[\s\S]*input 22 · output unknown/,
  );
  assert.equal(invalid.usage.jev.inputTokens, 22);
  assert.equal(invalid.usage.jev.outputReports, 0);
  const receipts = invalid.events.filter((e) => e.kind === "jev").length;
  hold = true;
  const before = captured.length;
  await api(token, ask);
  await api(token, await review());
  await until(() => captured.length > before);
  await call("abort", { id, token: (await state()).live.turn });
  const stopped = await done(id);
  assert.equal(
    stopped.events.filter((e) => e.kind === "jev").length,
    receipts + 1,
  );
  assert.match(
    stopped.events.at(-1).text,
    /Stopped.*ms.*possible charge.*unknown/,
  );
  await f.stop();
  await f.start();
  assert.equal((await state()).usage.jev.requests, 1);
  assert.equal(captured.length, before + 1);
  for (const file of ["site.json", "operations.json"]) {
    const saved = await readFile(join(dir, file), "utf8");
    assert.doesNotMatch(saved, /stub-only|unrelated-private-sample/);
  }
});

if (process.platform === "darwin" && process.env.BW_JEV_NATIVE) {
  test("Mac sends the same reviewed example once and keeps the coding draft", async (t) => {
    const captured = [];
    const f = await setup(t, {
      ...(await jevFixture()),
      onJev({ body, res }) {
        captured.push(body);
        res.end(JSON.stringify(reply));
      },
    });
    const proc = spawn(process.env.BW_JEV_NATIVE, ["--jev"], {
      stdio: ["pipe", "inherit", "inherit"],
      timeout: 40000,
    });
    proc.stdin.end(
      [f.base + "/#owner=" + f.link, f.folder, JSON.stringify(batch), ""].join(
        "\n",
      ),
    );
    assert.deepEqual(await once(proc, "exit"), [0, null]);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(captured, [{ model, ...batch }]);
  });
}
