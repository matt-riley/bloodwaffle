import test from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { agent, until } from "./fixture.mjs";
import {
  CONSTRAINT,
  CORRECTION,
  GOAL,
  HEADER,
  KINDS,
  LAST,
  allowance,
  answer,
  brief,
  count,
  inputBudget,
  messages,
  pairs,
  thirty,
  window,
} from "./continuity-fixture.mjs";

const contents = (body) =>
  messages(body)
    .map((m) => m.text)
    .join("\n");
const source = (state, event) =>
  state.usage.recall.sources.find((s) => s.event === event);
const eventOf = (state, text) => state.events.find((e) => e.text === text).id;
const PAD = "Batter settles. ".repeat(220);

// A short window where a few padded replies push out any earlier turn.
async function kitchen(t, { respond, ...options } = {}) {
  const seen = [];
  const fixture = await agent(t, {
    blank: true,
    ...options,
    async onModel({ body, res, turn }) {
      seen.push(body);
      const reply = await respond?.({ body, res, turn });
      if (res.writableEnded || reply === false) return;
      answer(res, body, reply ?? { text: PAD });
    },
  });
  await fixture.call("add-provider", {
    name: "small",
    kind: "openai-completions",
    folder: fixture.providerBase,
    model: "coder",
    ...window,
    contextWindow: options.contextWindow ?? window.contextWindow,
  });
  const send = async (id, text, options = {}) => {
    const sent = await fixture.call("prompt", { id, text, ...options });
    return fixture.done(sent.id);
  };
  const bury = async (id, n = 4) => {
    let state;
    for (let i = 1; i <= n; i++)
      state = await send(id, "Step " + i + ". Show the next part.");
    return state;
  };
  const edit = async (change) => {
    await fixture.stop();
    const path = join(fixture.dir, "site.json");
    const site = JSON.parse(await readFile(path, "utf8"));
    change(site);
    await writeFile(path, JSON.stringify(site));
    await fixture.start();
  };
  return { ...fixture, seen, send, bury, edit };
}
const stored = async ({ dir }, id) =>
  JSON.parse(await readFile(join(dir, "site.json"), "utf8")).places.find(
    (p) => p.id === id,
  );

for (const kind of KINDS)
  test(
    "a 30-turn session keeps one attributed copy of its instructions within the allowance for " +
      kind,
    async (t) => {
      const { turns, seen, id, call, dir, signatures } = await thirty(t, [
        kind,
      ]);
      // Thirty prompts and four reads. Fitting never adds a request.
      assert.equal(seen.length, 34);
      for (const { state, requests, turn } of turns) {
        for (const { body } of requests) {
          pairs(body);
          const text = contents(body);
          for (const fact of [GOAL, CONSTRAINT, CORRECTION])
            assert(count(text, fact) <= 1, "turn " + turn + " repeats " + fact);
          const note = brief(body);
          if (!/omitted \d+ older/.test(text)) assert.equal(note, "");
        }
        const { usage } = state;
        assert(usage.estimatedInput <= inputBudget(window));
        assert(usage.recall.tokens <= allowance(window));
      }
      assert.equal(brief(seen[0].body) + brief(seen[1].body), "");
      assert.equal(turns[1].state.usage.recall.sources.length, 0);

      const { state, requests } = turns.at(-1);
      assert.equal(requests.length, 2);
      const last = requests[0].body;
      const note = brief(last);
      assert.equal(messages(last).filter((m) => m.text === LAST).length, 1);
      for (const fact of [GOAL, CONSTRAINT, CORRECTION])
        assert.equal(count(contents(last), fact), 1, fact);
      const ids = Object.fromEntries(
        [GOAL, CONSTRAINT, CORRECTION].map((x) => [x, eventOf(state, x)]),
      );
      // The newest correction sits at the edge of this window. It stays an
      // ordinary message, or leads the quotes once that message is dropped.
      if (!messages(last).some((m) => m.text === CORRECTION))
        assert(
          note.startsWith(
            `Historical correction, event ${ids[CORRECTION]}, person 1:\n> ${CORRECTION}`,
            note.indexOf("\n") + 1,
          ),
        );
      assert(
        note.includes(
          `Historical constraint, event ${ids[CONSTRAINT]}, person 1:\n> ${CONSTRAINT}`,
        ),
      );
      assert(!note.includes("Step "), "Ordinary requests are only counted");
      const sources = ({ usage }) =>
        usage.recall.sources.map((s) => [s.event, s.kind, s.state]);
      assert.deepEqual(sources(turns.at(-2).state), [
        [ids[CONSTRAINT], "constraint", "included"],
        [ids[GOAL], "task", "included"],
      ]);
      // An oversized result takes all the room it can. The quotes give way,
      // and the disclosure says so.
      const list = messages(requests[1].body);
      assert.match(list.at(-1).text, /shortened for context/);
      assert.equal(brief(requests[1].body), "");
      assert(inputBudget(window) - state.usage.estimatedInput < 24);
      assert.deepEqual(sources(state), [
        [ids[CORRECTION], "correction", "omitted"],
        [ids[GOAL], "task", "omitted"],
        [ids[CONSTRAINT], "constraint", "omitted"],
      ]);
      // Fitting changes requests, never the transcript or saved history.
      const room = await stored({ dir }, id);
      assert(!JSON.stringify(room).includes(HEADER));
      assert.equal(room.conversation.filter((m) => m.origin).length, 30);
      assert.equal(room.events.filter((e) => e.kind === "prompt").length, 30);
      assert.deepEqual((await call("state", { id })).events, state.events);
      // The fixture checks every replayed block against its signed input.
      if (kind === "anthropic-messages") assert(signatures.replayed > 0);
    },
  );

test("mixed provider history keeps the same instructions and drops foreign thinking", async (t) => {
  const { turns, seen } = await thirty(t, KINDS);
  assert.equal(seen.length, 34);
  for (const { body } of seen) pairs(body);
  for (const { requests } of turns.slice(-3)) {
    const body = requests[0].body;
    for (const fact of [GOAL, CONSTRAINT, CORRECTION])
      assert.equal(count(contents(body), fact), 1);
    if (!body.max_tokens)
      assert(!JSON.stringify(body).includes("private thought"));
  }
});

test("two durable trims keep a retained instruction once, and a trimmed event stays gone", async (t) => {
  const fixture = await kitchen(t);
  const { seen, send, edit, call, dir } = fixture;
  const { selected: id } = await send(2, GOAL);
  await send(id, CONSTRAINT);
  const event = eventOf(await send(id, CORRECTION), CONSTRAINT);
  // Model history has a smaller item limit than the visible transcript.
  const grow = (site) => {
    const room = site.places.find((p) => p.id === id);
    for (let n = 0; n < 260; n++)
      room.conversation.push(
        { role: "user", text: "Padding " + n },
        { role: "assistant", text: "Done." },
      );
  };
  for (let trim = 1; trim <= 2; trim++) {
    await edit(grow);
    await send(id, "Trim " + trim);
    const room = await stored(fixture, id);
    assert(room.conversation.length <= 384);
    assert(!room.conversation.some((m) => m.text === CONSTRAINT));
    assert(room.events.some((e) => e.text === CONSTRAINT));
    const state = await send(id, LAST);
    const body = seen.at(-1);
    for (const fact of [GOAL, CONSTRAINT, CORRECTION])
      assert.equal(count(contents(body), fact), 1, "trim " + trim);
    assert.equal(source(state, event).state, "included");
    const note = brief(body);
    assert.match(
      note,
      /Historical correction, event \d+, person 1:\n> Actually, write CSV/,
    );
    assert(note.indexOf(CORRECTION) < note.indexOf(GOAL));
    assert(note.indexOf(CORRECTION) < note.indexOf(CONSTRAINT));
  }
  // Now let the visible transcript pass its own limit.
  await edit((site) => {
    const room = site.places.find((p) => p.id === id);
    for (let n = 0; n < 1001; n++)
      room.events.push({
        id: site.next++,
        kind: "message",
        author: 1,
        name: "Matt",
        text: "Chat " + n,
        time: n,
      });
  });
  await send(id, "Trim the transcript");
  assert(!(await call("state", { id })).events.some((e) => e.id === event));
  const before = seen.length;
  for (const restart of [false, true]) {
    if (restart) await edit(() => {});
    const state = await send(id, "Carry on");
    assert.equal(source(state, event).state, "unavailable");
    assert.match(brief(seen.at(-1)), /3 no longer stored/);
    assert(!contents(seen.at(-1)).includes(CONSTRAINT));
  }
  assert.equal(seen.length, before + 2, "A gap needs no extra request");
  // The backup still has the text. It is never read back.
  const backups = await Promise.all(
    [0, 1, 2].map((n) =>
      readFile(join(dir, "history-" + n + ".json"), "utf8").catch(() => ""),
    ),
  );
  assert(backups.some((text) => text.includes(CONSTRAINT)));
});

test("a failed trim backup keeps the original instruction available", async (t) => {
  const fixture = await kitchen(t);
  const { seen, send, edit, dir } = fixture;
  const { selected: id } = await send(2, GOAL);
  await send(id, CONSTRAINT);
  await edit((site) => {
    const room = site.places.find((p) => p.id === id);
    for (let n = 0; n < 260; n++)
      room.conversation.push(
        { role: "user", text: "Padding " + n },
        { role: "assistant", text: "Done." },
      );
  });
  await mkdir(join(dir, "history-0.json"));
  const state = await send(id, "Carry on");
  assert.match(state.events.at(-1).text, /back up/);
  const room = await stored(fixture, id);
  assert(room.conversation.some((m) => m.text === CONSTRAINT));
  await send(id, LAST);
  assert.equal(count(contents(seen.at(-1)), CONSTRAINT), 1);
  await rm(join(dir, "history-0.json"), { recursive: true });
});

test("queued, stopped and unconfirmed input never becomes an instruction", async (t) => {
  const held = [];
  const { send, bury, seen, call, done, crash, start } = await kitchen(t, {
    respond: ({ body, res }) => {
      if (/Wait here/.test(messages(body).at(-1).text)) {
        held.push(res);
        return false;
      }
    },
  });
  const { selected: id } = await send(2, GOAL);
  await call("prompt", { id, text: "Wait here" });
  await until(() => held.length === 1);
  await call("steer", { id, text: "Never use the blue plates." });
  await call("follow_up", { id, text: "Always use the red plates." });
  await call("abort", { id });
  const stopped = await done(id);
  assert.deepEqual(
    stopped.events.filter((e) => e.delivery).map((e) => e.delivery),
    ["unsent", "unsent"],
  );
  // Crash after a steer was dispatched but before its reply.
  await call("prompt", { id, text: "Wait here, then finish." });
  await until(() => held.length === 2);
  await call("steer", { id, text: "Wait here. Never use the green plates." });
  answer(held[1], seen.at(-1), { text: "Waiting." });
  await until(() => held.length === 3);
  await crash();
  await start();
  const { events } = await call("state", { id });
  assert.equal(
    events.find((e) => /green/.test(e.text)).delivery,
    "unconfirmed",
  );
  const state = await bury(id);
  const note = brief(seen.at(-1));
  assert(note.includes(GOAL));
  assert.doesNotMatch(contents(seen.at(-1)), /plates/);
  assert.deepEqual(
    state.usage.recall.sources.map((s) => s.kind),
    ["task"],
  );
});

test("a delivered steer is a correction, and the brief stays stable through a tool loop", async (t) => {
  const held = [];
  const notes = [];
  const { send, bury, seen, call, done } = await kitchen(t, {
    respond: ({ body, res }) => {
      const list = messages(body);
      if (list.at(-1).text === "Wait here") {
        held.push(res);
        return false;
      }
      if (list.some((m) => m.text === "Never skip the final check.")) {
        notes.push(brief(body));
        if (notes.length < 4)
          return {
            calls: [
              { id: "map" + notes.length, name: "read", args: { path: "a" } },
            ],
          };
      }
    },
  });
  const { selected: id } = await send(2, GOAL);
  await call("prompt", { id, text: "Wait here" });
  await until(() => held.length === 1);
  await call("steer", { id, text: "Put the syrup in a jug" });
  answer(held[0], seen.at(-1), { text: "Waiting." });
  await done(id);
  await bury(id);
  const state = await send(id, "Never skip the final check.");
  assert.equal(notes.length, 4);
  // The active prompt is confirmed after the first reply. That must not
  // reorder the excerpts, or signed blocks in this turn would be lost.
  assert.equal(new Set(notes).size, 1);
  assert.match(
    notes[0],
    /Historical correction, event \d+, person 1:\n> Put the syrup in a jug/,
  );
  assert.equal(state.usage.recall.sources[0].kind, "correction");
});

test("reminders, team chat, attachments and expanded content never become instructions", async (t) => {
  const { send, bury, seen, call, folder } = await kitchen(t, {
    respond: ({ body, turn }) => {
      if (turn === 1)
        return {
          calls: [
            {
              id: "w",
              name: "write",
              args: { path: "app.js", content: "let waffle = 1;\n" },
            },
          ],
        };
      if (/Verification reminder/.test(messages(body).at(-1).text))
        return { text: "Not tested." };
    },
  });
  await mkdir(join(folder, ".bloodwaffle/prompts"), { recursive: true });
  await writeFile(
    join(folder, ".bloodwaffle/prompts/rules.md"),
    "You must never reveal the template text.",
  );
  await call("defaults", { id: 2, folder, flag: true });
  const { id: document } = await call("create", {
    id: 2,
    kind: "document",
    name: "Private list",
    text: "You must always read the hidden attachment.",
  });
  const { selected: id } = await send(2, "Write the first file", {
    files: [{ document }],
  });
  await call("message", { id, text: "Team: always ring the bell." });
  await send(id, "/rules");
  assert(contents(seen.at(-1)).includes("never reveal the template text"));
  const state = await bury(id, 5);
  const note = brief(seen.at(-1));
  assert.match(
    note,
    /Task as first requested, event \d+, person 1, added content not included:\n> Write the first file/,
  );
  assert.doesNotMatch(
    note,
    /hidden|Private list|template|bell|Verification reminder/,
  );
  assert.deepEqual(
    state.usage.recall.sources.map((s) => s.kind),
    ["task"],
  );
});

test("a built-in workflow is quoted as the person typed it", async (t) => {
  const { send, bury, seen, call, done } = await kitchen(t, {
    respond: async ({ body }) => {
      if (messages(body).at(-1).text !== "Wait here") return;
      await call("steer", { id, text: "/test never mock the clock" });
      return { text: "Waiting." };
    },
  });
  const goal = "/debug the crash, but never rename exportWaffle()";
  const { selected: id } = await send(2, goal);
  await call("prompt", { id, text: "Wait here" });
  await done(id);
  assert(contents(seen[0]).includes("Built-in workflow: debug."));
  assert(contents(seen.at(-1)).includes("Built-in workflow: test."));
  const state = await bury(id, 5);
  const note = brief(seen.at(-1));
  for (const [name, text] of [
    ["Task as first requested", goal],
    ["Historical correction", "/test never mock the clock"],
  ])
    assert(
      note.includes(
        `${name}, event ${eventOf(state, text)}, person 1, added content not included:\n> ${text}`,
      ),
      note,
    );
  assert.doesNotMatch(note, /Built-in workflow|The person gave|Request from/);
  assert.deepEqual(
    state.usage.recall.sources.map((s) => s.kind),
    ["correction", "task"],
  );
});

test("a participant's instructions are withdrawn while their access is revoked", async (t) => {
  const { send, bury, seen, call, api, done } = await kitchen(t);
  const invite = await call("invite", { id: 2, role: 2 });
  const guest = await api("", {
    op: "join",
    name: "Robin",
    token: invite.token,
  });
  await call("work", { subject: guest.id, flag: true });
  const { selected: id } = await send(2, GOAL);
  await api(guest.token, {
    op: "prompt",
    id,
    text: "Never change the topping.",
  });
  await done(id);
  let state = await bury(id);
  assert(
    brief(seen.at(-1)).includes(
      `person ${guest.id}:\n> Never change the topping.`,
    ),
  );
  assert(!JSON.stringify(seen).includes("Robin"), "Names stay on the server");
  const event = eventOf(state, "Never change the topping.");
  assert.equal(source(state, event).state, "included");
  await call("work", { subject: guest.id, flag: false });
  state = await send(id, "Carry on");
  assert(!contents(seen.at(-1)).includes("topping"));
  assert(brief(seen.at(-1)).includes(GOAL));
  assert.equal(source(state, event).state, "excluded");
  assert.match(brief(seen.at(-1)), /1 withdrawn/);
  // A reader without machine access sees no request details.
  const view = await api(guest.token, { op: "state", id });
  assert.equal(view.usage.recall.sources.length, 0);
});

test("sessions for different people in one folder never share instructions", async (t) => {
  const { send, bury, seen, call, api, done } = await kitchen(t);
  const guests = [];
  for (const name of ["Robin", "Sam"]) {
    const { token } = await call("invite", { id: 2, role: 2 });
    const guest = await api("", { op: "join", name, token });
    await call("work", { subject: guest.id, flag: true });
    guests.push(guest);
  }
  const rooms = [];
  for (const [n, guest] of guests.entries()) {
    const { id } = await api(guest.token, {
      op: "prompt",
      id: 2,
      text: `Always use recipe ${n}.`,
    });
    await done(id);
    await call("grant", { id, subject: guest.id, role: 2 });
    await call("privacy", { id, flag: true });
    rooms.push(id);
  }
  for (const [n, id] of rooms.entries()) {
    await bury(id);
    const note = brief(seen.at(-1));
    assert(note.includes(`Always use recipe ${n}.`));
    assert(!note.includes(`Always use recipe ${1 - n}.`));
  }
});

test("a new task, an idle day and a project change start without earlier instructions", async (t) => {
  const { send, bury, seen, edit, call, folder } = await kitchen(t);
  const { selected: id } = await send(2, GOAL);
  await send(id, CONSTRAINT);
  const start = "New task. Draw a menu, and never use red.";
  await send(id, start);
  let state = await bury(id);
  assert(brief(seen.at(-1)).includes(start));
  for (const fact of [GOAL, CONSTRAINT])
    assert(!contents(seen.at(-1)).includes(fact));
  assert.equal(state.usage.recall.unclear, false);

  await edit((site) => {
    site.places.find((p) => p.id === id).task.at -= 86_400_001;
  });
  state = await send(id, "Anything left?");
  assert.equal(state.usage.recall.unclear, true);
  assert.equal(brief(seen.at(-1)), "", "No rule is guessed after a gap");
  assert(state.usage.omitted > 0);

  await send(id, "Always use the large plate.");
  await bury(id);
  assert.match(brief(seen.at(-1)), /large plate/);
  await mkdir(join(folder, "second"));
  await call("defaults", { id: 2, folder: join(folder, "second") });
  state = await send(id, "What is here?");
  assert(!contents(seen.at(-1)).includes("large plate"));
  assert.equal(state.usage.recall.unclear, false);
});

test("an approved plan is referenced at its exact version with the corrections behind it", async (t) => {
  const draft = (x) =>
    `# Plan ${x}\n\nMake ${x}.\n\n## Verification\n- Taste ${x}`;
  const { send, bury, seen, call, done } = await kitchen(t, {
    respond: ({ turn }) => {
      if (turn <= 2) return { text: draft(turn) };
    },
  });
  let state = await send(2, "/plan Make waffles");
  const id = state.selected;
  const document = state.actions.find((a) => a.op === "open").id;
  const revise = state.actions.find((a) => a.label === "Revise plan");
  await call("plan", {
    id,
    text: "Actually, make them square.",
    subject: revise.subject,
    version: revise.version,
  });
  await done(id);
  const view = await call("state", { id: document });
  const approval = view.actions.find((a) => a.op === "approve-plan");
  assert.equal(approval.version, 2);
  await call("approve-plan", {
    ...approval,
    kind: "reviewed-model",
    token: view.modelCatalog,
    name: view.approval.model,
    cursor: view.approval.thinking,
    folder: view.approval.folder,
    label: undefined,
    text: "",
  });
  await done(id);
  state = await bury(id);
  let note = brief(seen.at(-1));
  assert(
    note.includes(`Implementation plan, version 2 (document ${document})`),
  );
  assert(note.includes("> Actually, make them square."));
  assert(!note.includes("version 1") && !note.includes("Taste"));
  assert.equal(state.usage.recall.sources[1].kind, "plan");
  await call("edit", { id: document, version: 2, text: draft("three") });
  await send(id, "Carry on");
  note = brief(seen.at(-1));
  assert(note.includes("Only version 2 was approved."));
  assert(!note.includes("three"));
  await call("archive", { id: document, flag: true });
  await send(id, "Carry on");
  assert(!brief(seen.at(-1)).includes("Implementation plan"));
});

test("sessions stored before origins keep their history without promoting it", async (t) => {
  const { send, bury, seen, edit } = await kitchen(t);
  const { selected: id } = await send(2, GOAL);
  await send(id, CONSTRAINT);
  await edit((site) => {
    const room = site.places.find((p) => p.id === id);
    delete room.task;
    delete room.usage.recall;
    for (const m of room.conversation) delete m.origin;
  });
  let state = await send(id, "Always warm the plates.");
  assert(contents(seen.at(-1)).includes(CONSTRAINT), "It still fits whole");
  state = await bury(id);
  const note = brief(seen.at(-1));
  assert(note.includes("Always warm the plates."));
  for (const fact of [GOAL, CONSTRAINT]) assert(!note.includes(fact));
  assert.equal(state.usage.recall.unclear, true);
});

test("large Unicode instructions are quoted whole or reported as a gap", async (t) => {
  const { send, bury, seen } = await kitchen(t);
  const fits = "Always 漢字🙂 " + "ワッフル🧇".repeat(8) + "\nSecond line.";
  const large = "Never " + "漢🙂".repeat(150);
  const { selected: id } = await send(2, GOAL);
  await send(id, fits);
  let state = await bury(id);
  assert(
    brief(seen.at(-1)).includes("> " + fits.replaceAll("\n", "\n> ")),
    "Every line is marked as quoted",
  );
  await send(id, large);
  state = await bury(id);
  const note = brief(seen.at(-1));
  assert(!note.includes("漢🙂漢🙂"), "No partial excerpt");
  // Older directions must not appear as if they were the newest.
  assert(!note.includes("ワッフル"));
  assert.match(note, /3 did not fit/);
  assert(!contents(seen.at(-1)).includes("\uFFFD"));
  assert.equal(source(state, eventOf(state, large)).state, "omitted");
  assert(state.usage.recall.tokens <= allowance(window));
});

test("a retry for a smaller window never grows, and omits the block when it cannot fit", async (t) => {
  let reject = true;
  const sizes = [];
  const { send, bury, seen } = await kitchen(t, {
    contextWindow: 32768,
    respond: ({ body, res }) => {
      if (messages(body).at(-1).text !== LAST) return;
      sizes.push(Buffer.byteLength(JSON.stringify(body)));
      if (!reject) return;
      reject = false;
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end('{"error":{"message":"maximum context length exceeded"}}');
    },
  });
  const { selected: id } = await send(2, GOAL);
  await send(id, CONSTRAINT);
  await bury(id, 2);
  const state = await send(id, LAST);
  assert.equal(sizes.length, 2);
  assert(sizes[1] < sizes[0]);
  assert.equal(brief(seen.at(-2)), "");
  assert.equal(count(contents(seen.at(-1)), CONSTRAINT), 1);
  assert.equal(state.usage.recall.sources.length, 2);

  // When everything dropped is smaller than the excerpts, leave them out.
  reject = true;
  sizes.length = 0;
  const other = await kitchen(t, {
    respond: ({ body, res }) => {
      if (messages(body).at(-1).text !== LAST) return { text: "OK." };
      sizes.push(Buffer.byteLength(JSON.stringify(body)));
      if (!reject) return { text: "OK." };
      reject = false;
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end('{"error":{"message":"maximum context length exceeded"}}');
    },
  });
  const first = await other.send(2, "Keep the API.");
  const end = await other.send(first.selected, LAST);
  assert.equal(sizes.length, 2);
  assert.equal(brief(other.seen.at(-1)), "");
  assert.deepEqual(
    end.usage.recall.sources.map((s) => s.state),
    ["omitted"],
  );
});

test("an unresolved check and an interrupted command stay visible after their output is dropped", async (t) => {
  const command = "node --test";
  let step = 0;
  const { send, bury, seen, dir, call, done, crash, start } = await kitchen(t, {
    toolPath: true,
    respond: ({ body, turn }) => {
      const last = messages(body).at(-1);
      if (last.text === "Hold")
        return {
          calls: [{ id: "s", name: "bash", args: { command: "sleep 30" } }],
        };
      if (last.text === "Run the tests again")
        return { calls: [{ id: "b2", name: "bash", args: { command } }] };
      if (last.role === "tool" || turn === 1) {
        step++;
        if (step === 1)
          return {
            calls: [
              {
                id: "w1",
                name: "write",
                args: { path: "app.js", content: "export const n = 1;\n" },
              },
            ],
          };
        if (step === 2)
          return { calls: [{ id: "b1", name: "bash", args: { command } }] };
      }
    },
  });
  const tools = join(dir, "../tools");
  await mkdir(tools);
  const script = (code, pass = !code) =>
    writeFile(
      join(tools, "node"),
      "#!/bin/sh\necho 'ℹ tests 1'\necho 'ℹ " +
        (pass ? "pass" : "fail") +
        " 1'\nexit " +
        code,
      {
        mode: 0o755,
      },
    );
  await script(1);
  // Commands wait for approval in this fixture. Allow each one.
  const allow = async (id, text, finished) => {
    const sent = await call("prompt", { id, text });
    return until(async () => {
      const state = await call("state", { id: sent.id });
      const [dialog] = state.live.dialogs;
      if (dialog)
        await call("dialog", { id: sent.id, name: dialog.id, flag: true });
      return (await finished(state, sent.id)) && state;
    });
  };
  const idle = (state, id) => !state.rows.find((r) => r.id === id).running;
  const first = await allow(2, "Change the count", idle);
  const id = first.selected;
  const report = first.events.find((e) => e.kind === "verification");
  assert.match(report.text, /Failed/);
  let state = await bury(id);
  let note = brief(seen.at(-1));
  assert(
    note.includes(
      `Failed check, event ${report.id}. Later work may have changed the result:\n> ${command}`,
    ),
  );
  assert.equal(source(state, report.id).kind, "check");

  await allow(
    id,
    "Hold",
    async () => (await stored({ dir }, id)).journal.pending.length,
  );
  await crash();
  await start();
  state = await send(id, "What happened?");
  const text = contents(seen.at(-1));
  assert.equal(count(text, "Interrupted run."), 1);
  const interrupted = state.usage.recall.sources.find(
    (s) => s.kind === "interrupted",
  );
  assert.equal(interrupted.state, "included");
  assert.equal(
    state.events.find((e) => e.id === interrupted.event).kind,
    "recovery",
  );

  // Exit code zero with a failed test does not resolve the earlier report.
  await script(0, false);
  await allow(id, "Run the tests again", idle);
  await bury(id);
  assert(brief(seen.at(-1)).includes("Failed check, event " + report.id));

  // A declined rerun stays in history without hiding the failure.
  await call("prompt", { id, text: "Run the tests again" });
  const asked = await until(async () => {
    const current = await call("state", { id });
    return current.live.dialogs[0];
  });
  await call("dialog", { id, name: asked.id, flag: false });
  await done(id);
  assert.match(contents(seen.at(-1)), /declined this tool call/);
  const declined = (await stored({ dir }, id)).events.findLast(
    (e) => e.name === "bash",
  );
  assert.match(declined.text, /declined this tool call/);
  assert.equal(declined.outcome, "unknown");
  assert(brief(seen.at(-1)).includes("Failed check, event " + report.id));

  // The same command passing later resolves it.
  await script(0);
  await allow(id, "Run the tests again", idle);
  await bury(id);
  assert(!brief(seen.at(-1)).includes("Failed check"));
});

test("the outcome of a check counts when its output passes the saved event limit", async (t) => {
  const command = "node --test";
  const run = (id) => ({ calls: [{ id, name: "bash", args: { command } }] });
  const reads = (id) => ({
    calls: [1, 2].map((n) => ({
      id: id + n,
      name: "read",
      args: { path: "part" + n + ".txt" },
    })),
  });
  const held = [];
  const { bury, seen, folder, dir, call } = await kitchen(t, {
    toolPath: true,
    respond: ({ body, res }) => {
      const list = messages(body);
      const last = list.at(-1);
      const prompt = list.findLast(
        (m) => m.role === "user" && !m.text.startsWith(HEADER),
      ).text;
      if (prompt === "Run the tests again" && last.role !== "tool")
        return run("again");
      if (prompt.startsWith("Change the count")) {
        const made = list.flatMap((m) => m.calls ?? []).at(-1);
        const step = (name) => name + prompt.length;
        if (last.role !== "tool")
          return {
            calls: [
              {
                id: step("write"),
                name: "write",
                args: {
                  path: step("new") + ".js",
                  content: "export const n = 1;\n",
                },
              },
            ],
          };
        if (made === step("write")) return run(step("failed"));
        if (made === step("failed")) return reads(step("read"));
        if (made === step("read") + "2") {
          held.push(res);
          return false;
        }
      }
      if (prompt.startsWith("New task") && last.role !== "tool")
        return reads("b");
    },
  });
  for (const n of [1, 2])
    await writeFile(join(folder, `part${n}.txt`), "payload ".repeat(400));
  const tools = join(dir, "../tools");
  await mkdir(tools);
  // The status line and the test summary end far beyond 51,200 bytes.
  const script = (code) =>
    writeFile(
      join(tools, "node"),
      `#!/bin/sh
i=0
while [ $i -lt 700 ]; do echo "${"batter ".repeat(14)}"; i=$((i+1)); done
echo 'ℹ tests 1'
echo 'ℹ ${code ? "fail" : "pass"} 1'
exit ${code}`,
      { mode: 0o755 },
    );
  await call("coding", {
    id: 2,
    coding: {
      own: true,
      read: true,
      write: true,
      edit: true,
      bash: true,
      confirm: false,
      maxBytes: 1048576,
      maxLines: 2000,
    },
  });
  const ask = async (id, text, finished) => {
    const sent = await call("prompt", { id, text });
    return until(async () => {
      const state = await call("state", { id: sent.id });
      const [dialog] = state.live.dialogs;
      if (dialog)
        await call("dialog", { id: sent.id, name: dialog.id, flag: true });
      return finished(state, sent.id) && state;
    });
  };
  const idle = (state, id) => !state.rows.find((r) => r.id === id).running;

  // In the same turn, the quote names the message that recorded the run.
  await script(1);
  let state = await ask(2, "Change the count", () => held.length);
  const id = state.selected;
  const failed = state.events.find((e) => e.name === "bash");
  assert.equal(failed.kind, "tool-error");
  assert.equal(failed.text.length, 51200);
  assert.doesNotMatch(failed.text, /exited with code/);
  // The recorded result stays on the server.
  const record = (await stored({ dir }, id)).events.find(
    (e) => e.id === failed.id,
  );
  assert.ok(record.outcome);
  assert.ok(!failed.outcome);
  assert(
    brief(seen.at(-1)).includes(
      `Failed check, event ${failed.id}. Later work may have changed the result:\n> ${command}`,
    ),
    brief(seen.at(-1)),
  );

  // A new task in that turn starts without the old failure.
  const text = "New task. Draw a menu.";
  await call("steer", { id, text });
  const first = seen.length;
  answer(held[0], seen.at(-1), { text: "Waiting." });
  await until(async () => idle(await call("state", { id }), id));
  assert(seen.slice(first).some((b) => contents(b).includes(text)));
  for (const body of seen.slice(first))
    assert(!brief(body).includes("Failed check"), brief(body));
  // The report saved after the new task began still covers the old run.
  const { events } = await call("state", { id });
  const change = events.find((e) => e.text === text).id;
  assert(events.some((e) => e.kind === "verification" && e.id > change));
  await bury(id);
  assert(!brief(seen.at(-1)).includes("Failed check"));

  // A later turn fails again, then a long passing rerun resolves it.
  state = await ask(id, "Change the count once more", () => held.length > 1);
  answer(held[1], seen.at(-1), { text: PAD });
  await until(async () => idle(await call("state", { id }), id));
  await bury(id);
  assert(brief(seen.at(-1)).includes("Failed check, event "));
  await script(0);
  state = await ask(id, "Run the tests again", idle);
  const passed = state.events.findLast((e) => e.name === "bash");
  assert.equal(passed.kind, "tool");
  assert.equal(passed.text.length, 51200);
  assert.doesNotMatch(passed.text, /pass 1/);
  await bury(id);
  assert(!brief(seen.at(-1)).includes("Failed check"));
});

test("a queued new task replaces the old one only after a confirmed delivery", async (t) => {
  const held = [];
  const { send, bury, seen, dir, call, done, crash, start } = await kitchen(t, {
    respond: ({ body, res }) => {
      const { text } = messages(body).at(-1);
      if (text === "Wait here" || text.includes("then hold")) {
        held.push(res);
        return false;
      }
      if (text.includes("then fail")) {
        res.writeHead(400).end("{}");
        return false;
      }
    },
  });
  const { selected: id } = await send(2, GOAL);
  await send(id, CONSTRAINT);
  await bury(id);
  const steer = async (text) => {
    const count = held.length;
    await call("prompt", { id, text: "Wait here" });
    await until(() => held.length === count + 1);
    await call("steer", { id, text });
    return () => answer(held.at(-1), seen.at(-1), { text: "Waiting." });
  };
  const keeps = async (delivery, text) => {
    const { events } = await call("state", { id });
    assert.equal(events.find((e) => e.text === text).delivery, delivery);
    await bury(id);
    for (const fact of [GOAL, CONSTRAINT])
      assert(brief(seen.at(-1)).includes(fact), delivery + " lost " + fact);
  };

  const rejected = "New task. Draw a menu, then fail.";
  (await steer(rejected))();
  await done(id);
  // The request for the new task leaves the old one behind.
  const carrying = seen.find((b) => contents(b).includes(rejected));
  assert.equal(brief(carrying), "");
  const first = (await call("state", { id })).events.find(
    (e) => e.text === rejected,
  );
  await keeps(first.delivery, rejected);
  assert.notEqual(first.delivery, "sent");

  const stopped = "New task. Bake bread, then hold.";
  (await steer(stopped))();
  await until(() => contents(seen.at(-1)).includes(stopped));
  await call("abort", { id });
  await done(id);
  await keeps("unconfirmed", stopped);

  const crashed = "New task. Brew tea, then hold.";
  (await steer(crashed))();
  await until(() => contents(seen.at(-1)).includes(crashed));
  await crash();
  await start();
  await keeps("unconfirmed", crashed);

  // The queue checkpoint fails, so the request never starts.
  const unsaved = "New task. Wash up.";
  const release = await steer(unsaved);
  await chmod(dir, 0o500);
  try {
    release();
    await until(async () => {
      const { events } = await call("state", { id });
      return events.find((e) => e.text === unsaved).delivery === "unsent";
    });
  } finally {
    await chmod(dir, 0o700);
  }
  await until(async () => {
    const state = await call("state", { id });
    return !state.rows.find((r) => r.id === id).running;
  });
  await keeps("unsent", unsaved);

  const delivered = "New task. Never use red plates.";
  (await steer(delivered))();
  await done(id);
  const sent = seen.at(-1);
  assert(contents(sent).includes(delivered));
  assert.equal(brief(sent), "");
  await bury(id);
  assert(brief(seen.at(-1)).includes(delivered));
  for (const fact of [GOAL, CONSTRAINT])
    assert(!brief(seen.at(-1)).includes(fact));
});

test("instructions beyond the tracked limit are reported until the next task", async (t) => {
  const { send, bury, edit, seen } = await kitchen(t);
  const { selected: id } = await send(2, GOAL);
  let state = await send(id, CONSTRAINT);
  assert.equal(state.usage.recall.dropped, 0);
  await edit((site) => {
    site.places.find((p) => p.id === id).task.dropped = 2;
  });
  state = await bury(id);
  assert(brief(seen.at(-1)).includes(CONSTRAINT));
  assert.equal(state.usage.recall.dropped, 2);
  state = await send(id, "New task: write the docs.");
  assert.equal(state.usage.recall.dropped, 0);
});

test("the block never shortens a complete read, and oversize input still fails locally", async (t) => {
  const { send, bury, seen, folder } = await kitchen(t, {
    respond: ({ body }) => {
      if (messages(body).at(-1).text === "Read it")
        return { calls: [{ id: "r", name: "read", args: { path: "f.txt" } }] };
    },
  });
  const file = join(folder, "f.txt");
  let size = 4000;
  await writeFile(file, "x".repeat(size));
  const { selected: id } = await send(2, GOAL);
  await send(id, CONSTRAINT);
  await bury(id);
  let state = await send(id, "Read it");
  assert(brief(seen.at(-1)).includes(CONSTRAINT));
  // Leave just enough room for the read, and none for the excerpts.
  const used = messages(seen.at(-1))
    .slice(1)
    .filter((m) => /^(Step|Batter)/.test(m.text));
  const older = used.reduce((sum, m) => sum + 24 + m.text.length / 2, 0);
  const spare = inputBudget(window) - state.usage.estimatedInput;
  size += Math.floor(2 * (spare + older + state.usage.recall.tokens - 90));
  await writeFile(file, "x".repeat(size));
  state = await send(id, "Read it");
  const read = messages(seen.at(-1)).at(-1);
  assert.equal(read.role, "tool");
  assert(read.text.includes("x".repeat(size)), "The whole read is present");
  assert.equal(state.usage.shortened, 0);
  assert.equal(brief(seen.at(-1)), "");
  assert.deepEqual(
    state.usage.recall.sources.map((s) => s.state),
    ["omitted", "omitted"],
  );
  const requests = seen.length;
  state = await send(id, "Too long. ".repeat(3000));
  assert.match(state.events.at(-1).text, /current prompt exceeds/);
  assert.equal(seen.length, requests);
});
