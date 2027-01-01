import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { agent, until } from "./fixture.mjs";
import { jevFixture } from "./jev-fixture.mjs";

const model = "jev-1.14.0";
const categories = ["skills", "failure", "claims", "context"];
const direct = {
  state: "fixture-only direct input",
  questions: { clear: { type: "noul", instructions: "Is the issue clear?" } },
};
function reply(body) {
  const answers = {};
  for (const [id, q] of Object.entries(body.questions))
    answers[id] =
      q.type === "choice"
        ? { type: q.type, choice: Object.keys(q.criteria)[0], confidence: 0.3 }
        : { type: q.type, noul: 0.51 };
  return JSON.stringify({
    model,
    answers,
    usage: { input_tokens: 7, output_tokens: 2 },
    reasoning: "never store provider reasoning",
  });
}

test("Jev binds automatic, specialist and direct requests to one turn and one six-attempt ceiling", async (t) => {
  const sent = [];
  let mode = "normal",
    held,
    directTool = false;
  const f = await agent(t, {
    ...(await jevFixture({ triggers: true })),
    operationalEvents: true,
    onJev({ body, res, json }) {
      sent.push({ body, json });
      if (mode === "hold") {
        held = () => res.end(reply(body));
        return;
      }
      if (mode === "partial")
        return res.end(
          JSON.stringify({ model, answers: {}, usage: { input_tokens: 3 } }),
        );
      if (mode === "fail") {
        res.writeHead(429);
        return res.end("never store provider errors");
      }
      res.end(reply(body));
    },
    respond(body) {
      if (directTool && body.messages.at(-1).role !== "tool")
        return { calls: [{ name: "typesafe_ask", args: direct }] };
      return { text: "Local result." };
    },
  });
  const { call, folder, api, token, done, requests } = f;
  await call("defaults", { id: 2, folder, flag: true });
  const session = async (id = 2) =>
    (await call("create", { id, kind: "session", name: "Jev policy" })).id;
  const id = await session();
  const state = (idToRead = id) => call("state", { id: idToRead });
  const { catalog } = (await state(2)).jev;
  assert.deepEqual((await state()).jev.catalog, []);
  assert.deepEqual(
    catalog.map((entry) => entry.key),
    categories,
  );
  const guide = await readFile("docs/jev.md", "utf8");
  for (const { title, disclosure } of catalog) {
    assert.ok(guide.includes(`| ${title} | ${disclosure} |`), title);
  }
  const setting = async (jev) => {
    const s = await state(2);
    return {
      op: "jev-settings",
      id: 2,
      name: model,
      folder: s.folder,
      token: s.jev.stamp,
      jev,
    };
  };
  const set = async (jev) => api(token, await setting(jev));
  const prompt = async (text, extra = {}) => {
    const target = extra.id ?? id;
    const s = await state(target);
    return call("prompt", {
      id: target,
      text,
      purpose: "code",
      jevClient: true,
      jevStamp: s.jev.stamp,
      ...extra,
    });
  };
  const review = async () => {
    const { live } = await until(async () => {
      const s = await state();
      return s.live.dialogs.length && s;
    });
    const [dialog] = live.dialogs;
    assert.equal(dialog.method, "disclosure");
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
  const jevs = (s) => s.events.filter((e) => e.kind === "jev");
  const noSend = async (text, extra = {}) => {
    const before = sent.length;
    await prompt(text, extra);
    const s = await done(extra.id ?? id);
    assert.equal(sent.length, before, text);
    assert.equal(s.usage.jev.requests, 0, text);
    return s;
  };
  const staleDirect = await setting({ direct: true });
  const old = await setting({ categories: ["skills"] });
  await noSend("Default off");
  for (const bad of [
    ["skills", "skills"],
    ["direct"],
    ["automatic"],
    ["specialist"],
    ["claims", "bogus"],
  ])
    await api(token, await setting({ categories: bad }), 400);
  // Same path, different directory between preview and Save.
  await rename(folder, folder + "-original");
  await mkdir(folder);
  await api(token, old, 409);
  await rename(folder, folder + "-replacement");
  await rename(folder + "-original", folder);
  const oldStamp = (await state()).jev.stamp;
  await set({ categories: ["skills"] });
  await api(token, old, 409);
  await api(token, staleDirect, 409);
  await noSend("Old policy", { jevStamp: oldStamp });
  await noSend("Legacy composer", { jevStamp: "", jevClient: false });
  await noSend("Direct-only composer", { jevStamp: "" });
  await noSend("Opt out", { jevOptOut: true });
  await noSend("Read only", { purpose: "inspect" });
  await noSend("Unsafe criterion");
  await noSend("Do not disclose .env");
  await noSend("Change the source");
  await noSend("With attachment", {
    files: [
      { name: "note.txt", data: Buffer.from("do not send").toString("base64") },
    ],
  });
  const other = (
    await call("create", { id: 1, kind: "project", name: "Independent" })
  ).id;
  await call("defaults", { id: other, folder, flag: true });
  await noSend("Different project", { id: await session(other) });
  const invite = await call("invite", { id: 2, role: 4 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Visitor",
  });
  await api(guest.token, await setting({ categories }), 403);
  await api(
    guest.token,
    {
      op: "prompt",
      id,
      jevClient: true,
      jevStamp: (await state()).jev.stamp,
      text: "Guest",
    },
    403,
  );
  await api(
    token,
    {
      op: "ask-jev",
      id,
      jevClient: true,
      purpose: "failure",
      text: JSON.stringify(direct),
    },
    403,
  );
  const relayed = await api(guest.token, {
    op: "request",
    id,
    text: "A guest supplied this task",
  });
  const approval = (await state()).approval;
  await call("approve", {
    id,
    subject: relayed.id,
    kind: "reviewed-model",
    token: approval.catalog,
    name: approval.model,
    cursor: approval.thinking,
    folder: approval.folder,
    flag: approval.planning,
    serial: approval.document,
    version: approval.version,
    jevClient: true,
    jevStamp: (await state()).jev.stamp,
  });
  assert.equal((await done(id)).usage.jev.requests, 0);
  await call("jev-settings", { id, jev: { disabled: true } });
  await noSend("Locally disabled");
  await call("jev-settings", {
    id,
    jev: { disabled: false },
    token: (await state()).jev.stamp,
  });
  assert.equal(sent.length, 0);

  for (let turn = 0; turn < 2; turn++) {
    await prompt("Choose a skill");
    const s = await done(id);
    assert.equal(sent.length, turn + 1);
    assert.equal(s.usage.jev.requests, 1);
    assert.deepEqual(sent.at(-1).body.state, { task: "Choose a skill" });
    assert.match(jevs(s).at(-1).detail, /skills.*owner opt-in.*revision/);
    assert.match(jevs(s).at(-1).text, /uncertain.*|not used/);
  }
  await call("run-limits", { id: 2, limits: { requests: 1 } });
  const tight = await noSend("Keep the last request");
  assert.equal(tight.usage.turn.requests, 1);
  assert.match(jevs(tight).at(-1).text, /request limit/);
  await call("run-limits", { id: 2, limits: { requests: 80 } });
  await set({ direct: true });
  await call("run-limits", { id: 2, limits: { requests: 2 } });
  directTool = true;
  const noRoom = await noSend("No room for a billed call and continuation");
  assert.match(jevs(noRoom).at(-1).text, /request limit/);
  directTool = false;
  await call("run-limits", { id: 2, limits: { requests: 80 } });
  // One optional reservation remains before the required primary. Hold a
  // real automatic transfer while two clients compete for that same session.
  await set({ categories: ["skills"], specialist: true, direct: true });
  assert.deepEqual((await state()).jev.catalog, [
    { ...catalog.find((item) => item.key === "skills"), disclosure: "" },
  ]);
  await call("run-limits", { id: 2, limits: { requests: 2 } });
  mode = "hold";
  const prior = sent.length;
  await prompt("Last optional attempt");
  await until(() => held);
  await Promise.all(
    ["", "fixture-snapshot"].map((name) =>
      api(
        token,
        {
          op: "ask-jev",
          id,
          purpose: "code",
          jevClient: true,
          name,
          text: JSON.stringify(direct),
        },
        409,
      ),
    ),
  );
  held();
  held = null;
  const race = await done(id);
  assert.equal(sent.length, prior + 1);
  assert.equal(race.usage.jev.requests, 1);
  assert.equal(race.usage.jev.inputTokens, 7);
  assert.equal(race.usage.jev.outputTokens, 2);
  assert.equal(race.usage.turn.requests, 1);
  assert.equal(jevs(race).at(-1).purpose, "skills");
  mode = "normal";
  await call("run-limits", { id: 2, limits: { requests: 80 } });
  await set({ categories, specialist: true, direct: true });

  directTool = true;
  const first = sent.length;
  await prompt("Specialist plus direct");
  const specialist = await review();
  assert.equal(sent.length, first + 4);
  assert.equal(
    JSON.parse(specialist.text).state,
    "fixture-only reviewed selection",
  );
  await api(token, { ...specialist, text: specialist.text + " " }, 409);
  await api(token, specialist);
  const manual = await review();
  assert.equal(sent.length, first + 5);
  assert.deepEqual(JSON.parse(manual.text), { model, ...direct });
  const outcomes = await Promise.all(
    [manual, manual].map(async (body) => {
      const res = await fetch(f.base + "/api", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
          Origin: f.base,
        },
        body: JSON.stringify(body),
      });
      await res.text();
      return res.status;
    }),
  );
  assert.equal(
    outcomes.filter((n) => n === 200).length,
    1,
    JSON.stringify(outcomes),
  );
  assert.equal(
    outcomes.filter((n) => n === 404 || n === 409 || n === 403).length,
    1,
  );
  const all = await done(id);
  assert.equal(sent.length, first + 6);
  assert.deepEqual(
    sent.slice(-2).map((x) => x.json),
    [specialist.text, manual.text],
  );
  const entries = jevs(all).slice(-6);
  assert.deepEqual(
    entries.map((e) => e.purpose),
    [...categories, "specialist", "direct"],
  );
  for (const entry of entries) {
    assert.ok(Buffer.byteLength(JSON.stringify(entry)) <= 2048);
    assert.match(entry.detail, /jev-1.14.0.*revision [0-9a-f]{16}/);
    assert.match(entry.text, /input 7 · output 2/);
  }
  assert.equal(all.usage.jev.requests, 6);
  assert.equal(all.usage.jev.inputTokens, 42);
  assert.equal(all.usage.jev.outputTokens, 12);
  assert.equal(all.usage.turn.requests, 2);
  assert.match(entries.at(-1).text, /sent to coding model/);
  assert.doesNotMatch(JSON.stringify(requests), /fixture-only/);
  assert.doesNotMatch(
    JSON.stringify(await api(guest.token, { op: "state", id })),
    /owner opt-in|fixture-only|jev-1.14.0/,
  );
  assert.deepEqual(await call("search", { text: "owner opt-in" }), []);
  directTool = false;
  await set({ specialist: true });
  await prompt("Specialist cancelled");
  await api(token, {
    ...(await review()),
    kind: "cancel",
    flag: false,
    text: "",
  });
  assert.equal((await done(id)).usage.jev.requests, 0);
  assert.equal(sent.length, first + 6);
  const primaryBefore = requests.length;
  await call("ask-jev", {
    id,
    jevClient: true,
    purpose: "code",
    name: "fixture-snapshot",
    text: JSON.stringify(direct),
  });
  const snapshot = await review();
  assert.equal(sent.length, first + 6);
  await api(token, snapshot);
  const standalone = await done(id);
  assert.equal(standalone.usage.jev.requests, 1);
  assert.equal(requests.length, primaryBefore);
  assert.equal(jevs(standalone).at(-1).purpose, "specialist");
  assert.match(jevs(standalone).at(-1).detail, /selected plan/);
  await set({ categories: ["skills"] });
  mode = "fail";
  await prompt("Classifier unavailable");
  const failed = await done(id);
  assert.match(failed.events.at(-1).text, /Local result/);
  assert.match(jevs(failed).at(-1).text, /429.*Possible charge/);
  mode = "partial";
  await prompt("Usage missing");
  const partial = await done(id);
  assert.equal(partial.usage.jev.inputReports, 1);
  assert.equal(partial.usage.jev.outputReports, 0);
  assert.match(jevs(partial).at(-1).text, /output unknown/);
  mode = "hold";
  await prompt("Unrelated project");
  await until(() => held);
  await call("jev-settings", { id: other, jev: {} });
  held();
  held = null;
  assert.match(jevs(await done(id)).at(-1).text, /input 7 · output 2/);
  await prompt("Revoke after dispatch");
  await until(() => held);
  await set({});
  const revoked = await done(id);
  assert.match(jevs(revoked).at(-1).text, /discarded.*Possible charge/);
  assert.equal(revoked.usage.jev.requests, 1);
  held();
  held = null;
  await noSend("Disabled");
  await set({ categories });
  const beforeDeadline = sent.length;
  await prompt("Aggregate wait");
  const expired = await done(id);
  assert.equal(sent.length, beforeDeadline + 1);
  assert.equal(expired.usage.jev.requests, 1);
  assert.match(jevs(expired).slice(-4)[0].text, /timed out.*Possible charge/);
  assert.match(jevs(expired).at(-1).text, /wait limit/);
  held();
  held = null;
  await call("work", { subject: guest.id, flag: true });
  const guestState = await api(guest.token, { op: "state", id });
  await api(guest.token, {
    op: "prompt",
    id,
    text: "Participant loses machine access",
    purpose: "code",
    jevClient: true,
    jevStamp: guestState.jev.stamp,
  });
  await until(() => held);
  await call("work", { subject: guest.id, flag: false });
  const lost = await done(id);
  held();
  held = null;
  assert.equal(lost.usage.jev.requests, 1);
  assert.match(jevs(lost).at(-1).text, /possible charge.*unknown/i);
  assert.ok(
    !(await api(guest.token, { op: "state", id })).events.some(
      (e) => e.kind === "jev",
    ),
  );
  await prompt("Stop in flight");
  await until(() => held);
  await call("abort", { id, token: (await state()).live.turn });
  const stopped = await done(id);
  held();
  held = null;
  assert.equal(stopped.usage.jev.requests, 1);
  assert.match(jevs(stopped).at(-1).text, /possible charge.*unknown/i);
  await prompt("No retry on restart");
  await until(() => held);
  const count = sent.length;
  await f.crash();
  await f.start();
  const after = await state();
  assert.equal(after.usage.jev.requests, 1);
  assert.match(jevs(after).at(-1).text, /possible charge.*unknown/i);
  assert.equal(sent.length, count);
  for (const file of ["site.json", "operations.json"])
    assert.doesNotMatch(
      await readFile(join(f.dir, file), "utf8"),
      /fixture-only|stub-only|never store provider/,
    );
});
