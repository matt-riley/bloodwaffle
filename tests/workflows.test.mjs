import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { agent, repository, until } from "./fixture.mjs";

const NAMES = ["review", "debug", "test", "init"];
const APIS = ["openai-completions", "openai-responses", "anthropic-messages"];
const CHECK =
  "Before finishing, compare the requested outcomes with relevant changes, affected callers, tests, documentation and open findings. For larger tasks, give concise progress at meaningful changes. Separate remaining work from verified results. Do not start a review, plan or follow-up for this check.\n";
const TITLE = (name) => `Built-in workflow: ${name}.`;
const WRITERS = ["write", "edit", "bash"];

const systemText = (body) =>
  body.instructions ??
  (body.system
    ? typeof body.system === "string"
      ? body.system
      : body.system.map((part) => part.text).join("")
    : body.messages[0].content);
const toolNames = (body) =>
  (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
function lastUser(body) {
  const { content } = (body.messages ?? body.input).findLast(
    (m) => m.role === "user",
  );
  return typeof content === "string"
    ? content
    : content.map((part) => part.text ?? "").join("");
}

function finish(res, api, text) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const events = {
    "openai-completions": [
      { choices: [{ index: 0, delta: { content: text } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ],
    "openai-responses": [
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { type: "message", id: "m", role: "assistant", content: [] },
      },
      {
        type: "response.output_text.delta",
        output_index: 0,
        content_index: 0,
        delta: text,
      },
      {
        type: "response.completed",
        response: { status: "completed", usage: {} },
      },
    ],
    "anthropic-messages": [
      {
        type: "message_start",
        message: { id: "m", role: "assistant", usage: { input_tokens: 1 } },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ],
  }[api];
  for (const data of events)
    res.write(
      (data.type ? "event: " + data.type + "\n" : "") +
        "data: " +
        JSON.stringify(data) +
        "\n\n",
    );
  res.end(api === "openai-completions" ? "data: [DONE]\n\n" : undefined);
}

// Keep each raw provider request. `hold` lists the requests to pause.
async function project(t, { api = APIS[0], hold = [], ...options } = {}) {
  const sent = [];
  const gates = new Map();
  const fx = await agent(t, {
    blank: true,
    async onModel({ body, req, res }) {
      sent.push({ body, bytes: Number(req.headers["content-length"]) });
      const n = sent.length;
      if (hold.includes(n))
        await new Promise((resolve) => gates.set(n, resolve));
      if (!res.destroyed) finish(res, api, "Done.");
    },
    ...options,
  });
  t.after(() => gates.forEach((open) => open()));
  await writeFile(
    join(fx.dir, "models.json"),
    JSON.stringify({
      defaultModel: "localtest/test-model",
      providers: {
        localtest: {
          baseUrl: fx.providerBase,
          api,
          apiKey: "local-only",
          models: [
            {
              id: "test-model",
              name: "Test",
              reasoning: false,
              input: ["text"],
              contextWindow: 200000,
              maxTokens: 4096,
            },
          ],
        },
      },
    }),
  );
  await fx.call("models");
  const prompts = join(fx.folder, ".bloodwaffle/prompts");
  const template = async (name, text) => {
    await mkdir(prompts, { recursive: true });
    await writeFile(join(prompts, name + ".md"), text);
  };
  const trust = (flag) =>
    fx.call("defaults", { id: 2, folder: fx.folder, flag });
  const coding = (fields = {}) =>
    fx.call("coding", {
      id: 2,
      coding: {
        own: true,
        read: true,
        write: true,
        edit: true,
        bash: true,
        confirm: false,
        maxBytes: 51200,
        maxLines: 2000,
        ...fields,
      },
    });
  const list = async () => {
    const rows = await fx.call("suggestions", { id: 2 });
    return Object.fromEntries(rows.map((row) => [row.name, row]));
  };
  const ask = async (text, fields = {}) => {
    const from = sent.length;
    const { id } = await fx.call("prompt", { id: 2, text, ...fields });
    const state = await fx.done(id);
    return {
      id,
      state,
      sent: sent.slice(from),
      body: sent[from]?.body,
      event: state.events.find((e) => e.kind === "prompt"),
    };
  };
  return {
    ...fx,
    apiCall: fx.api,
    sent,
    template,
    trust,
    coding,
    list,
    ask,
    prompts,
    waiting: (n) => until(() => gates.has(n)),
    release: (n) => gates.get(n)(),
  };
}

test("four built-ins resolve only when chosen, in untrusted and trusted folders", async (t) => {
  const fx = await project(t);
  const offered = await fx.call("suggestions", { id: 2 });
  assert.deepEqual(
    offered.map(({ name, source, kind, path, mode }) => ({
      name,
      source,
      kind,
      path,
      mode,
    })),
    [
      ["review", "review"],
      ["debug", ""],
      ["test", ""],
      ["init", "inspect"],
    ].map(([name, mode]) => ({
      name,
      source: "builtin",
      kind: "template",
      path: "",
      mode,
    })),
  );
  for (const row of offered) {
    assert.ok(row.description.length > 10);
    assert.match(row.command, new RegExp(`^builtin:${row.name}:[0-9a-f]+$`));
  }
  assert.ok(!JSON.stringify(offered).includes("Built-in workflow"));
  for (const trusted of [false, true]) {
    await fx.trust(trusted);
    const plain = await fx.ask("Say hello");
    assert.ok(!JSON.stringify(plain.body).includes("Built-in workflow"));
    for (const name of NAMES) {
      const args = 'the $1 "$@" case {{x}} and\n/debug quoted';
      const run = await fx.ask(`/${name} ${args}`);
      const text = lastUser(run.body);
      assert.ok(text.startsWith(TITLE(name)));
      assert.ok(text.endsWith("\nRequest from the person:\n" + args));
      assert.ok(Buffer.byteLength(text) <= 3072 + args.length + 40);
      assert.equal(text.split("Built-in workflow").length, 2);
      assert.ok(!systemText(run.body).includes("Built-in workflow"));
      assert.equal(run.event.text, `/${name} ${args}`);
      assert.equal(run.event.detail, `Expanded built-in /${name}`);
      // One prompt and one answer, with no request for the workflow itself.
      assert.equal(run.sent.length, 1);
      assert.equal(run.state.rows.filter((r) => r.running).length, 0);
    }
  }
  // A quoted or later name is an example, not a choice.
  for (const text of ["Explain `/review`", '"/debug it"', "/reviews", "/x:y"])
    assert.equal(lastUser((await fx.ask(text)).body), text);
});

test("explicit built-in Review is read-only on the server whatever the client sends", async (t) => {
  const fx = await project(t);
  await repository(fx.folder);
  await fx.coding();
  await fx.template("review", "Project review of $@.");
  const { command } = (await fx.list()).review;
  const narrow = async (text, fields) => {
    const run = await fx.ask(text, fields);
    assert.equal(run.event.purpose, "inspect", text);
    for (const name of WRITERS) assert.ok(!toolNames(run.body).includes(name));
    assert.match(systemText(run.body), /Inspect/);
    assert.ok(lastUser(run.body).startsWith(TITLE("review")));
    return run;
  };
  for (const fields of [{}, { purpose: "code" }, { purpose: "code", command }])
    assert.ok(
      !toolNames((await narrow("/review", fields)).body).includes(
        "review_changes",
      ),
    );
  const changes = { purpose: "inspect", review: "changes", command };
  const compared = await narrow("/review", changes);
  assert.ok(toolNames(compared.body).includes("review_changes"));
  assert.match(compared.event.detail, /Reviewing HEAD to working tree/);
  // The other workflows keep the mode the person selected.
  for (const name of ["debug", "test", "init"]) {
    const run = await fx.ask("/" + name);
    assert.ok(toolNames(run.body).includes("write"));
    const inspected = await fx.ask("/" + name, { purpose: "inspect" });
    assert.ok(!toolNames(inspected.body).includes("write"));
  }
  // A trusted project command of the same name never changes the mode.
  await fx.trust(true);
  const own = await fx.ask("/review files");
  assert.equal(lastUser(own.body), "Project review of files.");
  assert.ok(toolNames(own.body).includes("write"));
  await narrow("/builtin:review", { purpose: "code" });
  // /plan stays reserved and wins over the name that follows it.
  const plan = await fx.ask("/plan /review something");
  assert.ok(!lastUser(plan.body).includes("Built-in workflow"));
});

test("a trusted project keeps its plain name and cannot take the built-in one", async (t) => {
  const fx = await project(t);
  await fx.template("review", "---\ndescription: House rules\n---\nOurs $1.");
  await fx.template("builtin:debug", "Impostor.");
  let rows = await fx.list();
  assert.deepEqual(Object.keys(rows), NAMES);
  assert.ok(
    lastUser((await fx.ask("/review x")).body).startsWith(TITLE("review")),
  );
  await fx.trust(true);
  rows = await fx.list();
  assert.deepEqual(Object.keys(rows), [
    "review",
    "builtin:review",
    "debug",
    "test",
    "init",
  ]);
  assert.equal(rows.review.source, "project");
  assert.equal(rows.review.description, "House rules");
  assert.match(rows.review.command, /^project:review:/);
  assert.equal(rows["builtin:review"].source, "builtin");
  for (const [row, expected] of [
    [rows.review, /^Ours x\.$/],
    [rows["builtin:review"], /^Built-in workflow: review\./],
  ])
    for (const command of [undefined, row.command]) {
      const run = await fx.ask(`/${row.name} x`, { command });
      assert.match(lastUser(run.body), expected);
    }
  assert.ok(
    lastUser((await fx.ask("/builtin:debug")).body).startsWith(TITLE("debug")),
  );
  // An identity cannot be moved to another name or another source.
  for (const [text, command] of [
    ["/review x", rows["builtin:review"].command],
    ["/builtin:review x", rows.review.command],
    ["/debug x", rows.test.command],
    ["No command", rows.debug.command],
    ["/debug x", "builtin:debug:0"],
  ])
    await fx.apiCall(
      fx.token,
      { op: "prompt", id: 2, text, command, requestId: text + command },
      409,
    );
  // Malformed or empty project templates stay project text. They never fall
  // through to another source.
  for (const text of ["", "---\ndescription: broken", "---\n---\n"]) {
    await fx.template("test", text);
    const body = lastUser((await fx.ask("/test x")).body);
    const listed = (await fx.list()).test;
    if (listed.source === "project")
      assert.ok(!body.includes("Built-in workflow"), JSON.stringify(text));
    assert.ok(
      lastUser((await fx.ask("/builtin:test x")).body).startsWith(
        TITLE("test"),
      ),
    );
  }
});

test("an approved request that names built-in Review stays read-only and unexpanded", async (t) => {
  const fx = await project(t);
  await fx.coding();
  const { token: invite } = await fx.call("invite", { id: 2, role: 2 });
  const mate = await fx.apiCall("", {
    op: "join",
    token: invite,
    name: "Mate",
  });
  const text = "/builtin:review the parser";
  const { id } = await fx.call("create", {
    id: 2,
    kind: "session",
    name: "Shared",
  });
  await fx.apiCall(mate.token, { op: "request", id, text });
  const shared = await fx.call("state", { id });
  const event = shared.events.find((e) => e.kind === "request");
  const target = shared.approval;
  await fx.call("approve", {
    id,
    subject: event.id,
    kind: "reviewed-model",
    token: target.catalog,
    name: target.model,
    cursor: target.thinking,
    folder: target.folder,
    serial: target.document,
    version: target.version,
    flag: target.planning,
  });
  await fx.done(id);
  assert.equal(lastUser(fx.sent[0].body), text);
  for (const name of WRITERS)
    assert.ok(!toolNames(fx.sent[0].body).includes(name));
});

test("a stale choice needs a fresh one, while receipts and old clients keep working", async (t) => {
  const fx = await project(t);
  await fx.template("debug", "Ours $1.");
  await fx.trust(true);
  const before = await fx.list();
  const send = (fields, status) =>
    fx.apiCall(
      fx.token,
      { op: "prompt", id: 2, text: "/debug x", ...fields },
      status,
    );
  const first = { command: before.debug.command, requestId: "first" };
  const { id } = await send(first);
  await fx.done(id);
  // Changed content, then removal, then loss of trust.
  await fx.template("debug", "Theirs $1.");
  await send({ command: before.debug.command, requestId: "edited" }, 409);
  await rm(join(fx.prompts, "debug.md"));
  await send({ command: before.debug.command, requestId: "gone" }, 409);
  const builtin = (await fx.list()).debug;
  await fx.template("debug", "Back $1.");
  await send({ command: builtin.command, requestId: "appeared" }, 409);
  await fx.trust(false);
  await send({ command: before.debug.command, requestId: "untrusted" }, 409);
  assert.equal(fx.sent.length, 1);
  // A confirmed send replays from its receipt, and only with its own choice.
  assert.equal((await send(first)).id, id);
  await send({ requestId: "first" }, 409);
  await send({ requestId: "first", command: builtin.command }, 409);
  assert.equal(fx.sent.length, 1);
  await fx.stop();
  await fx.start();
  assert.equal((await send(first)).id, id);
  // An older client sends the same text without the new field.
  const old = await send({ requestId: "old" });
  await fx.done(old.id);
  assert.ok(lastUser(fx.sent.at(-1).body).startsWith(TITLE("debug")));
  assert.equal((await send({ requestId: "old" })).id, old.id);
  await send({ requestId: "old", command: builtin.command }, 409);
  for (const op of ["message", "request", "plan", "abort"])
    await fx.apiCall(
      fx.token,
      { op, id, text: "/debug x", command: builtin.command },
      400,
    );
});

test("queued commands never turn into another source", async (t) => {
  const fx = await project(t, { hold: [1, 3, 5] });
  const project_ = "Ours $1.";
  await fx.template("review", project_);
  await fx.trust(true);
  const rows = await fx.list();
  const statuses = (state) =>
    state.events
      .filter((e) => ["steer", "follow_up"].includes(e.kind))
      .map((e) => [e.text, e.delivery]);
  const last = (state) =>
    state.events.filter((e) => e.kind === "notice").at(-1)?.text ?? "";

  const { id } = await fx.call("prompt", { id: 2, text: "Wait" });
  await fx.waiting(1);
  await fx.call("follow_up", {
    id,
    text: "/builtin:review later",
    command: rows["builtin:review"].command,
  });
  await fx.apiCall(
    fx.token,
    { op: "steer", id, text: "/review x", command: "project:review:0" },
    409,
  );
  fx.release(1);
  let state = await fx.done(id);
  assert.equal(fx.sent.length, 2);
  assert.ok(lastUser(fx.sent[1].body).startsWith(TITLE("review")));
  for (const name of WRITERS)
    assert.ok(!toolNames(fx.sent[1].body).includes(name));
  const delivered = state.events.find((e) => e.kind === "follow_up");
  assert.equal(delivered.text, "/builtin:review later");
  assert.equal(delivered.detail, "Expanded built-in /review");
  assert.equal(delivered.purpose, "inspect");

  // Losing trust would make plain /review mean the built-in. Hold it back.
  await fx.call("prompt", { id, text: "Wait again" });
  await fx.waiting(3);
  await fx.call("steer", { id, text: "/review typed" });
  await fx.call("follow_up", { id, text: "Then continue" });
  await fx.trust(false);
  fx.release(3);
  state = await fx.done(id);
  assert.equal(fx.sent.length, 4);
  assert.equal(lastUser(fx.sent[3].body), "Then continue");
  assert.deepEqual(statuses(state).slice(-2), [
    ["/review typed", "unsent"],
    ["Then continue", "sent"],
  ]);
  assert.match(last(state), /^\/review changed while this message waited/);

  // Only stale input was waiting, so the turn ends without another request.
  await fx.call("prompt", { id, text: "Once more" });
  await fx.waiting(5);
  await fx.call("follow_up", { id, text: "/review typed" });
  await fx.trust(true);
  fx.release(5);
  state = await fx.done(id);
  assert.equal(fx.sent.length, 5);
  assert.deepEqual(statuses(state).at(-1), ["/review typed", "unsent"]);
  assert.ok(!state.events.some((e) => e.kind === "error"));
});

test("a withheld command never changes the task or its sources", async (t) => {
  const fx = await project(t, { hold: [1, 3, 5] });
  await fx.template("review", "Ours $1.");
  await fx.trust(true);
  const stored = async (id) => {
    const site = JSON.parse(await readFile(join(fx.dir, "site.json"), "utf8"));
    return site.places.find((p) => p.id === id);
  };
  const eventOf = (place, text) => place.events.find((e) => e.text === text);

  // Losing trust would turn the project's /review into the built-in one.
  const goal = "Fix the parser";
  const { id } = await fx.call("prompt", { id: 2, text: goal });
  await fx.waiting(1);
  await fx.call("follow_up", { id, text: "Keep the public API" });
  await fx.call("steer", { id, text: "/review never touch the lexer" });
  await fx.trust(false);
  fx.release(1);
  await fx.done(id);
  let place = await stored(id);
  assert.equal(
    eventOf(place, "/review never touch the lexer").delivery,
    "unsent",
  );
  assert.equal(place.task.id, eventOf(place, goal).id);
  assert.deepEqual(
    place.task.sources.map((s) => [s.event, s.kind]),
    [
      [eventOf(place, goal).id, "task"],
      [eventOf(place, "Keep the public API").id, "constraint"],
    ],
  );

  // Withheld before or after the message that changes the task.
  for (const [n, queue] of [
    [3, ["/review first", "New task: write the docs"]],
    [5, ["New task: bake waffles", "/review last"]],
  ]) {
    await fx.trust(true);
    await fx.call("prompt", { id, text: "Wait " + n });
    await fx.waiting(n);
    for (const text of queue) await fx.call("follow_up", { id, text });
    await fx.trust(false);
    fx.release(n);
    await fx.done(id);
    assert.equal(fx.sent.length, n + 1);
    place = await stored(id);
    const fresh = queue.find((text) => text.startsWith("New task"));
    const command = queue.find((text) => text !== fresh);
    assert.equal(lastUser(fx.sent[n].body), fresh);
    assert.equal(eventOf(place, command).delivery, "unsent");
    const event = eventOf(place, fresh);
    assert.equal(event.delivery, "sent");
    assert.equal(place.task.id, event.id);
    assert.deepEqual(
      place.task.sources.map((s) => [s.event, s.kind]),
      [[event.id, "task"]],
    );
    assert.deepEqual(
      place.conversation.filter((m) => m.origin).map((m) => [m.origin, m.text]),
      [[event.id, fresh]],
    );
  }
});

test("a withheld command spends no request from the run limit", async (t) => {
  const fx = await project(t, { hold: [1, 2] });
  await fx.template("debug", "Ours $1.");
  await fx.trust(true);
  await fx.call("run-limits", { id: 2, limits: { requests: 1 } });
  const { id } = await fx.call("prompt", { id: 2, text: "Wait" });
  const queue = async (n, version) => {
    await fx.waiting(n);
    const { debug } = await fx.list();
    await fx.call("follow_up", {
      id,
      text: "/debug x",
      command: debug.command,
    });
    if (version) await fx.template("debug", version);
    fx.release(n);
    return fx.done(id);
  };
  const withheld = await queue(1, "Theirs $1.");
  assert.equal(withheld.usage.run.reason, "");
  assert.ok(!withheld.events.some((e) => e.kind === "error"));
  // The same message still needs a request when its command is current.
  await fx.call("prompt", { id, text: "Wait" });
  const limited = await queue(2);
  assert.match(limited.usage.run.reason, /1-request limit/);
  assert.equal(fx.sent.length, 2);
  assert.deepEqual(
    limited.events.filter((e) => e.kind === "follow_up").map((e) => e.delivery),
    ["unsent", "unsent"],
  );
});

test("built-in Review offers no questions, and a choice keeps its client settings in the receipt", async (t) => {
  const fx = await project(t);
  const rows = await fx.list();
  const offers = async (text, fields) =>
    toolNames(
      (await fx.ask(text, { decisions: true, ...fields })).body,
    ).includes("clarify");
  assert.equal(await offers("/debug x", { command: rows.debug.command }), true);
  for (const fields of [{}, { purpose: "code" }])
    assert.equal(
      await offers("/review x", { command: rows.review.command, ...fields }),
      false,
    );
  const body = {
    op: "prompt",
    id: 2,
    text: "/review x",
    purpose: "inspect",
    review: "changes",
    decisions: true,
    jevClient: true,
    command: rows.review.command,
    requestId: "combined",
  };
  const { id } = await fx.apiCall(fx.token, body);
  await fx.done(id);
  const count = fx.sent.length;
  await fx.stop();
  await fx.start();
  assert.equal((await fx.apiCall(fx.token, body)).id, id);
  for (const change of [
    { command: "" },
    { command: rows.debug.command },
    { review: "" },
    { decisions: false },
    { jevClient: false },
  ])
    await fx.apiCall(fx.token, { ...body, ...change }, 409);
  assert.equal(fx.sent.length, count);
});

test("queued workflows respect Stop, role loss and restart", async (t) => {
  const fx = await project(t, { hold: [1, 2, 3] });
  const { token: invite } = await fx.call("invite", { id: 2, role: 2 });
  const mate = await fx.apiCall("", {
    op: "join",
    token: invite,
    name: "Mate",
  });
  await fx.call("work", { subject: mate.id, flag: true });
  const deliveries = async (id) =>
    (await fx.call("state", { id })).events
      .filter((e) => e.kind === "follow_up")
      .map((e) => e.delivery);
  const { id } = await fx.call("prompt", { id: 2, text: "Wait" });
  await fx.waiting(1);
  await fx.call("follow_up", { id, text: "/debug it" });
  await fx.call("abort", { id });
  await fx.done(id);
  assert.deepEqual(await deliveries(id), ["unsent"]);
  assert.equal(fx.sent.length, 1);

  await fx.call("prompt", { id, text: "Wait" });
  await fx.waiting(2);
  await fx.apiCall(mate.token, { op: "follow_up", id, text: "/test it" });
  await fx.call("work", { subject: mate.id, flag: false });
  fx.release(2);
  await fx.done(id);
  assert.equal(fx.sent.length, 2);
  assert.deepEqual(await deliveries(id), ["unsent", "unsent"]);

  await fx.call("prompt", { id, text: "Wait" });
  await fx.waiting(3);
  await fx.call("follow_up", { id, text: "/init" });
  await fx.crash();
  await fx.start();
  assert.ok(!(await fx.done(id)).events.some((e) => e.detail.includes("init")));
  assert.equal((await deliveries(id)).at(-1), "unsent");
  assert.equal(fx.sent.length, 3);
});

test("the completion check is the only addition to an ordinary coding request", async (t) => {
  for (const api of APIS) {
    const fx = await project(t, { api });
    await fx.coding();
    const coded = await fx.ask("Change note.txt");
    const system = systemText(coded.body);
    assert.equal(system.split(CHECK).length, 2);
    assert.ok(JSON.stringify(CHECK).length - 2 <= 320);
    assert.equal(coded.sent.length, 1);
    assert.equal(
      coded.sent[0].bytes,
      Buffer.byteLength(JSON.stringify(coded.body)),
    );
    for (const text of ["/plan a change", "/inspect note.txt", "/review"])
      assert.ok(!systemText((await fx.ask(text)).body).includes(CHECK), text);
    // Each workflow costs one body in one message and no extra request.
    const base = lastUser((await fx.ask("x")).body).length;
    for (const name of NAMES) {
      const run = await fx.ask(`/${name} x`);
      assert.equal(run.sent.length, 1);
      const added = Buffer.byteLength(lastUser(run.body)) - base;
      assert.ok(added > 500 && added <= 3072 + 40, `${api} ${name} ${added}`);
    }
    await fx.coding({ read: false, write: false, edit: false, bash: false });
    const chat = await fx.ask("Hello");
    assert.ok(!systemText(chat.body).includes("Before finishing"));
    assert.deepEqual(toolNames(chat.body), []);
  }
});

test("init changes no file and debug without Bash offers no command", async (t) => {
  const fx = await project(t);
  await writeFile(join(fx.folder, "AGENTS.md"), "Keep this rule.\n");
  await fx.coding({ bash: false });
  const debug = await fx.ask("/debug the crash");
  assert.ok(!toolNames(debug.body).includes("bash"));
  assert.match(
    lastUser(debug.body),
    /do not claim a reproduction\. State what you inspected.*leave reproduction open/s,
  );
  const init = (await fx.list()).init;
  const run = await fx.ask("/init", {
    purpose: "inspect",
    command: init.command,
  });
  for (const name of WRITERS) assert.ok(!toolNames(run.body).includes(name));
  assert.match(
    lastUser(run.body),
    /If instructions already exist, preserve them\./,
  );
  assert.equal(
    await readFile(join(fx.folder, "AGENTS.md"), "utf8"),
    "Keep this rule.\n",
  );
});

test("a write during init still passes the normal instruction-file gate", async (t) => {
  const fx = await agent(t, {
    respond: (body) =>
      body.messages.at(-1).role === "user"
        ? {
            calls: [
              { name: "write", args: { path: "AGENTS.md", content: "New" } },
            ],
          }
        : { text: "Stopped." },
  });
  const { id } = await fx.call("prompt", {
    id: 2,
    text: "/init and write AGENTS.md",
  });
  const waiting = await until(async () => {
    const state = await fx.call("state", { id });
    return state.live?.dialogs?.length && state;
  });
  assert.equal(waiting.live.dialogs.length, 1);
  await assert.rejects(readFile(join(fx.folder, "AGENTS.md")));
  await fx.call("abort", { id });
  await fx.done(id);
});

test("a clean checkout gives a built-in Review nothing to report", async (t) => {
  const results = [];
  const fx = await agent(t, {
    respond: (body) => {
      const last = body.messages.at(-1);
      if (last.role !== "tool")
        return { calls: [{ name: "review_changes", args: {} }] };
      results.push(last.content);
      return { text: "No changes." };
    },
  });
  await repository(fx.folder);
  execFileSync("git", ["reset", "--hard", "-q"], { cwd: fx.folder });
  await rm(join(fx.folder, "extra.txt"));
  const [row] = await fx.call("suggestions", { id: 2 });
  const { id } = await fx.call("prompt", {
    id: 2,
    text: "/review",
    purpose: "inspect",
    review: "changes",
    command: row.command,
  });
  await fx.done(id);
  assert.match(results[0], /^0 changed files available$/m);
  assert.match(
    fx.requests[0].at(-1).content,
    /If it lists no changed files, say there is nothing to review and stop\./,
  );
});
