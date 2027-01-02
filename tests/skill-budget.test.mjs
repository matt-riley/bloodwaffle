import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { agent, until } from "./fixture.mjs";

const BUDGET = 2048;
const pad = (n) => String(n).padStart(3, "0");

async function skill(folder, name, description, options = {}) {
  const {
    root = ".agents/skills",
    body = "Body of " + name + ".",
    flag,
  } = options;
  const path = join(folder, root, options.dir ?? name);
  await mkdir(path, { recursive: true });
  await writeFile(
    join(path, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n` +
      (flag ? "disable-model-invocation: true\n" : "") +
      `---\n${body}`,
  );
}

// The same library feeds the before and after measurements. Entry 1 is the
// relevant one, and the larger sizes only add unrelated descriptions.
async function library(folder, count) {
  await skill(
    folder,
    "zz-migrate",
    "Plan and check a database migration with a rollback",
  );
  for (let n = 1; n < count; n++)
    await skill(
      folder,
      "routine-" + pad(n),
      `Follow the house checklist for everyday chore number ${n} and tidy up`,
    );
}

const line = (name, description, root = ".agents/skills") =>
  `\nAvailable skill ${name} (description only): ${JSON.stringify(description)}. Read ${root}/${name}/SKILL.md before using it.`;

const systemText = (body) =>
  typeof body.instructions === "string"
    ? body.instructions
    : body.system
      ? typeof body.system === "string"
        ? body.system
        : body.system.map((part) => part.text).join("")
      : body.messages[0].content;

// Everything from the first descriptor onwards is skill metadata here. The
// fixture adds no later instructions.
const section = (text) => {
  const at = text.indexOf("\nAvailable skill ");
  return at < 0 ? "" : text.slice(at);
};
const names = (text) =>
  [...text.matchAll(/\nAvailable skill (\S+) /g)].map((match) => match[1]);

// Built-in workflows sit outside the project list and its limit.
const entries = async (call) =>
  (await call("suggestions", { id: 2 })).filter((c) => c.source !== "builtin");

function reply(res, api, call) {
  const args = call && JSON.stringify(call.args);
  let events;
  if (api === "openai-responses") {
    const item = call
      ? {
          type: "function_call",
          id: "fc_" + call.id,
          call_id: call.id,
          name: call.name,
          arguments: args,
          status: "completed",
        }
      : {
          type: "message",
          id: "msg_1",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Done.", annotations: [] }],
        };
    events = [
      {
        type: "response.output_item.added",
        output_index: 0,
        item: call ? { ...item, arguments: "" } : { ...item, content: [] },
      },
      call
        ? {
            type: "response.function_call_arguments.delta",
            output_index: 0,
            item_id: item.id,
            delta: args,
          }
        : {
            type: "response.output_text.delta",
            output_index: 0,
            content_index: 0,
            item_id: item.id,
            delta: "Done.",
          },
      { type: "response.output_item.done", output_index: 0, item },
      {
        type: "response.completed",
        response: { id: "r", status: "completed", output: [item] },
      },
    ];
  } else if (api === "anthropic-messages") {
    events = [
      {
        type: "message_start",
        message: {
          id: "m",
          type: "message",
          role: "assistant",
          content: [],
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: call
          ? { type: "tool_use", id: call.id, name: call.name, input: {} }
          : { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: call
          ? { type: "input_json_delta", partial_json: args }
          : { type: "text_delta", text: "Done." },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: call ? "tool_use" : "end_turn" },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ];
  } else {
    events = [
      {
        choices: [
          {
            index: 0,
            delta: call
              ? {
                  tool_calls: [
                    {
                      index: 0,
                      id: call.id,
                      type: "function",
                      function: { name: call.name, arguments: args },
                    },
                  ],
                }
              : { content: "Done." },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [
          { index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" },
        ],
      },
    ];
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const event of events)
    res.write(
      (event.type ? "event: " + event.type + "\n" : "") +
        "data: " +
        JSON.stringify(event) +
        "\n\n",
    );
  res.end(api === "openai-completions" ? "data: [DONE]\n\n" : "");
}

// Hold each scripted round until the test releases it, so files, trust and
// steering change at a known point in the turn.
async function project(
  t,
  { api = "openai-completions", rounds = 1, gate } = {},
) {
  const sent = [];
  const fixture = await agent(t, {
    async onModel({ body, req, res }) {
      const turn = sent.push({
        system: systemText(body),
        body,
        bytes: Number(req.headers["content-length"]),
      });
      await gate?.(turn);
      reply(
        res,
        api,
        turn < rounds && {
          id: "call_" + turn,
          name: "read",
          args: { path: "note.txt" },
        },
      );
    },
  });
  await writeFile(join(fixture.folder, "note.txt"), "A note\n");
  if (api !== "openai-completions") {
    await writeFile(
      join(fixture.dir, "models.json"),
      JSON.stringify({
        defaultModel: "localtest/test-model",
        providers: {
          localtest: {
            baseUrl: fixture.providerBase,
            api,
            apiKey: "local-only",
            models: [
              {
                id: "test-model",
                name: "Test",
                input: ["text"],
                contextWindow: 32768,
                maxTokens: 4096,
              },
            ],
          },
        },
      }),
    );
    await fixture.call("models");
  }
  const trust = (flag) =>
    fixture.call("defaults", { id: 2, folder: fixture.folder, flag });
  const ask = async (text) => {
    const { id } = await fixture.call("prompt", { id: 2, text });
    const state = await fixture.done(id);
    assert.deepEqual(
      state.events.filter((e) => e.kind === "error"),
      [],
    );
    return { id, state, last: sent.at(-1) };
  };
  return { ...fixture, sent, trust, ask };
}

const gates = () => {
  const open = new Map();
  const at = (turn) => {
    if (!open.has(turn)) open.set(turn, Promise.withResolvers());
    return open.get(turn);
  };
  return {
    wait: (turn) => at(turn).promise,
    release: (turn) => at(turn).resolve(),
  };
};

for (const api of [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
]) {
  test(`1, 10 and 100 skills send bounded metadata and no extra requests on ${api}`, async (t) => {
    for (const count of [1, 10, 100]) {
      const { folder, trust, ask, sent } = await project(t, {
        api,
        rounds: 2,
      });
      await library(folder, count);
      await trust(true);
      await ask("Write the migration for the orders table");
      const text = section(sent[0].system);
      t.diagnostic(
        JSON.stringify({
          api,
          count,
          requests: sent.length,
          bytes: sent.map((request) => request.bytes),
          metadata: Buffer.byteLength(text),
          selected: names(text),
        }),
      );
      assert.equal(sent.length, 2);
      assert.ok(Buffer.byteLength(text) <= BUDGET);
      assert.equal(sent[1].system, sent[0].system);
      assert.ok(names(text).includes("zz-migrate"));
      assert.ok(!JSON.stringify(sent.map((s) => s.body)).includes("Body of"));
      if (count < 100) {
        // A small library is sent complete, in source order, as before.
        const expected = [];
        for (let n = 1; n < count; n++)
          expected.push(
            line(
              "routine-" + pad(n),
              `Follow the house checklist for everyday chore number ${n} and tidy up`,
            ),
          );
        expected.push(
          line(
            "zz-migrate",
            "Plan and check a database migration with a rollback",
          ),
        );
        assert.equal(text, expected.join(""));
      } else {
        assert.equal(names(text)[0], "zz-migrate");
        assert.match(text, /partial skill list, closest to the current task/);
        assert.doesNotMatch(text, /stopped at 100/);
      }
    }
  });
}

test("a large library ranks exact names first and never offers or leaks a manual skill", async (t) => {
  const { folder, trust, ask, call } = await project(t);
  await library(folder, 97);
  const wide = "🧇 数据库 café ".repeat(30);
  await skill(folder, "wide", wide);
  await skill(folder, "release.notes", "Unrelated words entirely");
  await skill(folder, "secret-step", "Write the orders migration", {
    flag: true,
    body: "Hidden body.",
  });
  await trust(true);
  const shown = async (text) => {
    const { last } = await ask(text);
    const text_ = section(last.system);
    assert.ok(Buffer.byteLength(text_) <= BUDGET, text);
    assert.doesNotMatch(text_, /secret-step/);
    assert.doesNotMatch(JSON.stringify(last.body), /Hidden body|Body of/);
    return text_;
  };
  // Exact names win over a better description match, whatever surrounds them.
  for (const text of [
    "Use “release.notes”, then write the database migration.",
    "Write a database migration with a rollback (RELEASE.NOTES).",
  ])
    assert.deepEqual(names(await shown(text)).slice(0, 2), [
      "release.notes",
      "zz-migrate",
    ]);
  // A path that contains the name is not an exact match.
  assert.equal(
    names(
      await shown(
        "Database migration with a rollback, see /srv/release.notes/x",
      ),
    )[0],
    "zz-migrate",
  );
  const multibyte = await shown("更新 “数据库”。");
  assert.equal(names(multibyte)[0], "wide");
  assert.match(multibyte, /…"\. Read/);
  assert.doesNotMatch(multibyte, /\uFFFD/);
  const unsure = await shown("Hmm… zzz?");
  assert.match(unsure, /None clearly matches the current task/);
  assert.equal(names(unsure)[0], "release.notes");
  assert.equal(await shown("Hmm… zzz?"), unsure);

  // Every entry stays listed and the explicit choice expands exactly once.
  const offered = await entries(call);
  assert.equal(offered.length, 100);
  for (const name of ["secret-step", "routine-096"]) {
    const { last, state } = await ask(`@${name} go`);
    const input = last.body.messages.at(-1).content;
    const body = name === "secret-step" ? "Hidden body." : `Body of ${name}.`;
    assert.equal(input.split(body).length, 2);
    const event = state.events.findLast((e) => e.kind === "prompt");
    assert.equal(event.text, `@${name} go`);
    assert.equal(event.detail, `Expanded @${name}`);
  }
});

test("duplicate roots resolve before ranking and overflow is reported only past 100 entries", async (t) => {
  const { folder, trust, ask, call } = await project(t);
  await library(folder, 99);
  await skill(folder, "orders", "First source", {
    root: ".bloodwaffle/skills",
    body: "First body.",
  });
  await skill(folder, "orders", "Second source orders table orders", {
    body: "Second body.",
  });
  assert.deepEqual(await entries(call), []);
  await trust(true);
  const full = await entries(call);
  assert.equal(full.length, 100);
  assert.ok(full.every((entry) => !entry.capped && entry.source === "project"));
  // Fields that released clients require stay present with the same types.
  for (const key of ["name", "kind", "description", "path", "version"])
    assert.equal(typeof full[0][key], "string");
  assert.equal(full.filter((entry) => entry.name === "orders").length, 1);
  const { last } = await ask("@orders now");
  const text = section(last.system);
  assert.equal(names(text)[0], "orders");
  assert.match(text, /First source/);
  assert.doesNotMatch(text, /Second source|stopped at 100/);
  assert.match(JSON.stringify(last.body), /First body/);
  assert.doesNotMatch(JSON.stringify(last.body), /Second body/);

  await skill(folder, "zzz-late", "Beyond the ceiling");
  const capped = await entries(call);
  assert.equal(capped.length, 100);
  assert.deepEqual(
    capped.filter((entry) => entry.capped).map((entry) => entry.name),
    [capped.at(-1).name],
  );
  const over = section((await ask("zzz-late please")).last.system);
  assert.match(over, /stopped at 100 project entries/);
  assert.ok(Buffer.byteLength(over) <= BUDGET);
  assert.ok(!names(over).includes("zzz-late"));
});

test("the shortlist holds across tool rounds and follows steering, edits and trust", async (t) => {
  const gate = gates();
  const { folder, trust, call, done, sent } = await project(t, {
    rounds: 6,
    gate: gate.wait,
  });
  await library(folder, 97);
  await skill(folder, "invoice", "Prepare a customer invoice");
  await trust(true);
  const { id } = await call("prompt", { id: 2, text: "Write the migration" });
  const turn = (n) => until(() => sent.length >= n);
  const list = (n) => section(sent[n - 1].system);
  await turn(1);
  assert.equal(names(list(1))[0], "zz-migrate");
  // A new unlisted skill must not reorder the request between tool rounds.
  await skill(folder, "migration", "Write the migration");
  gate.release(1);
  await turn(2);
  assert.equal(list(2), list(1));
  await call("steer", { id, text: "Prepare the invoice instead" });
  gate.release(2);
  await turn(3);
  assert.equal(names(list(3))[0], "invoice");
  assert.ok(names(list(3)).includes("migration"));
  // Withdrawing a listed skill removes it on the very next request.
  await skill(folder, "invoice", "Prepare a customer invoice", { flag: true });
  gate.release(3);
  await turn(4);
  assert.ok(!names(list(4)).includes("invoice"));
  await trust(false);
  await call("steer", { id, text: "@invoice /srv/data" });
  gate.release(4);
  await turn(5);
  assert.equal(list(5), "");
  assert.equal(sent[4].body.messages.at(-1).content, "@invoice /srv/data");
  await trust(true);
  gate.release(5);
  await turn(6);
  assert.equal(names(list(6))[0], "migration");
  gate.release(6);
  const state = await done(id);
  assert.equal(sent.length, 6);
  const steered = state.events.filter((event) => event.kind === "steer");
  assert.equal(steered[1].text, "@invoice /srv/data");
  assert.equal(steered[1].detail, "");
});

test("a missing file or an unknown command sends the original text without expansion", async (t) => {
  const { folder, trust, ask, call } = await project(t);
  await skill(folder, "check", "Inspect changes");
  await mkdir(join(folder, ".bloodwaffle/prompts"), { recursive: true });
  const template = join(folder, ".bloodwaffle/prompts/survey.md");
  await writeFile(template, "Review $1.");
  await trust(true);
  assert.equal((await entries(call)).length, 2);
  await rm(template);
  await rm(join(folder, ".agents"), { recursive: true });
  for (const text of [
    "/survey plan",
    "@check plan",
    "/survye plan",
    "/usr/bin/env",
  ]) {
    const { last, state } = await ask(text);
    assert.equal(last.body.messages.at(-1).content, text);
    assert.equal(section(last.system), "");
    const event = state.events.find((e) => e.kind === "prompt");
    assert.equal(event.text, text);
    assert.equal(event.detail, "");
  }
});

test("a full catalogue stops probing invalid files after a fixed number of reads", async (t) => {
  const { folder, trust, call } = await project(t);
  await library(folder, 100);
  const invalid = async (n) => {
    const path = join(folder, ".agents/skills", "zzz-" + pad(n));
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "SKILL.md"), "No description.");
  };
  for (let n = 0; n < 100; n++) await invalid(n);
  await trust(true);
  const capped = async () => {
    // The built-in workflows follow the project list, outside its limit.
    const list = (await call("suggestions", { id: 2 })).filter(
      (item) => item.source === "project",
    );
    assert.equal(list.length, 100);
    return list.at(-1).capped;
  };
  // The whole folder fits in the allowance, so the catalogue is complete.
  assert.equal(await capped(), false);
  await invalid(100);
  assert.equal(await capped(), true);
});
