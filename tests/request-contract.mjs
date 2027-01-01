import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { agent, until } from "./fixture.mjs";

// Run these exact inputs through the JavaScript builders and the Swift binary.
// Invalid input must be rejected before the client creates a network request.
export async function contracts(t, encode, executable) {
  const cases = JSON.parse(
    await readFile(new URL("request-contract.json", import.meta.url)),
  );
  const inputs = cases.map((entry) => entry.input);
  const goldens = encode(inputs);
  assert.equal(goldens.length, cases.length);
  for (const [index, entry] of cases.entries())
    assert.deepEqual(goldens[index], entry.expected, entry.case);
  const maximum = {
    ...inputs[0],
    text: "🧇".repeat(16384),
    requestId: "x".repeat(100),
  };
  const [accepted, largeText, longKey, tooManyFiles] = encode([
    maximum,
    { ...maximum, text: maximum.text + "x" },
    { ...maximum, requestId: maximum.requestId + "x" },
    { ...inputs[0], files: Array(9).fill({ document: 3, version: 1 }) },
  ]);
  assert.equal(accepted.text, maximum.text);
  assert.deepEqual([largeText, longKey, tooManyFiles], [null, null, null]);

  const { call, api, token, done, requests } = await agent(t, {
    executable,
    reasoning: true,
    respond(body) {
      const last = body.messages.at(-1);
      if (last.content === "Wait" || last.content === "More")
        return { text: "Running", hold: true };
      if (last.content === "Ask")
        return {
          calls: [
            {
              name: "write",
              args: { path: "decision.txt", content: "proposed" },
            },
          ],
        };
      return { text: "# Plan\n\n## Verification\nCheck once." };
    },
  });
  const build = (input) => {
    const [request] = encode([input]);
    assert.ok(request, "Expected a valid " + input.op);
    return request;
  };
  const send = (input, status) => api(token, build(input), status);
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Contract",
  });
  const state = () => call("state", { id });
  const first = await state();
  const target = {
    catalog: first.modelCatalog,
    model: first.models[0],
    thinking: "",
    folder: first.folder,
  };
  const prompt = {
    op: "prompt",
    id,
    target,
    requestId: "first",
    text: "Hello",
  };
  await send({ ...prompt, target: { ...target, catalog: "stale" } }, 409);
  await send(prompt);
  await done(id);
  await send(prompt);
  await send({ ...prompt, model: "" }, 409);
  assert.equal(requests.length, 1);
  const review = {
    ...prompt,
    requestId: "review",
    text: "Review",
    purpose: "inspect",
    review: "changes",
  };
  await send(review);
  await done(id);
  await send(review);
  // Omitting the activation changes the request, so it is not a retry.
  await api(token, { ...build(review), review: undefined }, 409);
  const reviewed = (await state()).events.findLast((e) => e.kind === "prompt");
  assert.equal(reviewed.detail, "Reviewing HEAD to working tree");
  assert.equal(reviewed.purpose, "inspect");
  // The chosen command is part of the request. Its retry must repeat it.
  const listed = await call("suggestions", { id });
  const chosen = {
    ...prompt,
    requestId: "chosen",
    text: "/debug the crash",
    command: listed.find((c) => c.name === "debug").command,
  };
  await send({ ...chosen, command: "builtin:debug:0" }, 409);
  await send(chosen);
  await done(id);
  await send(chosen);
  await send({ ...chosen, command: undefined }, 409);
  const expanded = (await state()).events.findLast((e) => e.kind === "prompt");
  assert.equal(expanded.text, chosen.text);
  assert.equal(expanded.detail, "Expanded built-in /debug");
  // No catalogue field is required on a legacy prompt.
  await call("prompt", { id, text: "Prior client" });
  await done(id);
  await send({
    ...prompt,
    op: "plan",
    requestId: "draft",
    text: "Draft",
    model: "",
    thinking: "",
  });
  const document = (await done(id)).actions.find(
    (action) => action.op === "open",
  ).id;
  const plan = (await call("state", { id: document })).approval;
  const revision = { subject: plan.document, version: plan.version };
  const revise = {
    ...prompt,
    op: "plan",
    requestId: "revise",
    text: "Change",
    revision,
  };
  await send(
    { ...revise, revision: { ...revision, version: plan.version + 1 } },
    409,
  );
  await send(revise);
  await done(id);
  const updated = (await call("state", { id: document })).approval;
  assert.ok(updated.version > plan.version);
  await send({ op: "approve-plan", approval: plan }, 409);
  await send({ op: "approve-plan", approval: updated });
  await done(id);

  const stamp = async (id = 1) => (await call("share", { id })).stamp;
  const directory = await stamp();
  const group = await send({ op: "group", name: "Team", stamp: directory });
  await send({ op: "group", name: "Stale", stamp: directory }, 409);
  const invite = await send({
    op: "invite",
    id,
    role: 2,
    stamp: await stamp(id),
  });
  const guest = await api("", {
    op: "join",
    kind: "invite",
    token: invite.token,
    name: "Visitor",
  });
  const subject = (await api(guest.token, { op: "state", id })).who;
  const request = await api(guest.token, { op: "request", id, text: "Run" });
  await send({
    op: "approve",
    approval: (await state()).approval,
    subject: request.id,
  });
  await done(id);
  await send({
    op: "member",
    id: group.id,
    subject,
    flag: true,
    stamp: await stamp(),
  });
  await send({
    op: "grant",
    id,
    subject: group.id,
    role: 1,
    stamp: await stamp(id),
  });
  await send({ op: "inherit", id, subject: group.id, stamp: await stamp(id) });
  const pending = await send({
    op: "invite",
    id,
    role: 1,
    stamp: await stamp(id),
  });
  await send({
    op: "withdraw",
    id,
    subject: pending.id,
    stamp: await stamp(id),
  });
  await send({ op: "privacy", id, flag: true, stamp: await stamp(id) });
  await send({ op: "pair", subject, stamp: await stamp() });
  await send({ op: "work", subject, flag: true, stamp: await stamp() });
  await send({ op: "block", subject, flag: true, stamp: await stamp() });
  await send({
    op: "member",
    id: group.id,
    subject,
    flag: false,
    stamp: await stamp(),
  });
  await send({
    op: "retire",
    subject: group.id,
    kind: "group",
    name: "Team",
    stamp: await stamp(),
  });

  await call("coding", { id, coding: { own: true, confirm: true } });
  await send({ ...prompt, text: "Ask", requestId: "ask" });
  const { turn, dialogs } = await until(async () => {
    const { live } = await state();
    return live.dialogs.length && live;
  });
  await send({ op: "dialog", id, turn, name: dialogs[0].id, flag: false });
  await done(id);
  await send({ ...prompt, text: "Wait", requestId: "waiting" });
  const active = await until(async () => {
    const { live } = await state();
    return live.partial && live.turn;
  });
  for (const op of ["abort", "dialog", "follow_up", "steer"])
    await send(
      { op, id, turn, name: "old", flag: true, text: "Stale", requestId: op },
      409,
    );
  for (const op of ["follow_up", "steer"]) {
    const queue = { op, id, turn: active, text: "More", requestId: op };
    await send(queue);
    await send(queue);
  }
  await send({ op: "abort", id, turn: active });
  const final = await done(id);
  assert.equal(final.events.filter((event) => event.text === "More").length, 2);
}
