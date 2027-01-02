import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agent, until } from "./fixture.mjs";

const command = "node --test item.test.mjs";
const check = { name: "bash", args: { command, timeout: 20 } };

async function fixture(
  t,
  calls = [check, check, check, check],
  hold = false,
  options = {},
) {
  const f = await agent(t, {
    toolPath: true,
    ...options,
    respond: (_, turn) => (turn === 1 ? { calls } : { text: "Done" }),
  });
  const tools = join(f.dir, "../tools");
  await mkdir(tools);
  const wait = hold ? "while [ ! -e ../release ]; do sleep 0.02; done\n" : "";
  await writeFile(
    join(tools, "node"),
    "#!/bin/sh\ncat item.test.mjs >> ../starts\n" +
      wait +
      'printf "# tests 1\\n# pass 1\\n"\n',
    { mode: 0o700 },
  );
  await writeFile(join(f.folder, "item.test.mjs"), "first\n");
  await writeFile(join(f.folder, "package.json"), "{}");
  await f.call("defaults", {
    id: 2,
    folder: f.folder,
    flag: true,
  });
  await f.call("checks", { id: 2, checks: [{ command, repeatable: true }] });
  const starts = async () =>
    (await readFile(join(f.folder, "../starts"), "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean);
  return { ...f, starts };
}

async function begin(f, repeatChecks = true) {
  const { id } = await f.call("prompt", {
    id: 2,
    text: "Check the project",
    repeatChecks,
  });
  const pending = async () =>
    until(async () => {
      const { live } = await f.call("state", { id });
      return live.dialogs[0] && { dialog: live.dialogs[0], token: live.turn };
    });
  const { dialog, token } = await pending();
  const approval = { op: "dialog", id, name: dialog.id, token, flag: true };
  return { id, pending, dialog, approval, token };
}

test("a repeat choice covers exactly three requested starts and cannot be replayed", async (t) => {
  const f = await fixture(t);
  const { id, pending, dialog, approval } = await begin(f);
  assert.match(dialog.repeatCheck, /changed/i);
  assert.match(dialog.repeatCheck, /20/);
  const choice = { ...approval, kind: "repeat" };
  await f.api(f.token, choice);
  await f.api(f.token, choice, 404);
  const fourth = await pending();
  assert.notEqual(fourth.dialog.id, dialog.id);
  assert.deepEqual(await f.starts(), ["first", "first", "first"]);
  await f.call("dialog", { ...approval, name: fourth.dialog.id, flag: false });
  const { events } = await f.done(id);
  const uses = events.filter(
    (event) => event.kind === "notice" && event.text.includes("remaining"),
  );
  assert.deepEqual(
    uses.map((event) => event.author),
    [1, 1, 1],
  );
  assert.deepEqual(
    uses.map((event) => event.text.match(/(\d) remaining/)[1]),
    ["2", "1", "0"],
  );
  assert.equal(f.requests.length, 2);
  assert.deepEqual(await f.starts(), ["first", "first", "first"]);
});

test("repeat checks stay secondary to one-shot review and confirmation policy", async (t) => {
  const f = await fixture(t, [check, check]);
  const { id, pending, dialog, approval } = await begin(f);
  assert.ok(dialog.repeatCheck);
  await f.api(f.token, approval);
  const next = await pending();
  assert.notEqual(next.dialog.id, dialog.id);
  assert.deepEqual(await f.starts(), ["first"]);
  await f.call("dialog", { ...approval, name: next.dialog.id, flag: false });
  await f.done(id);
  await f.call("coding", { id: 2, coding: { own: true, confirm: true } });
  f.requests.length = 0;
  const strict = await begin(f);
  assert.equal(strict.dialog.repeatCheck, "");
  await f.api(f.token, { ...strict.approval, kind: "repeat" }, 409);
  await f.api(f.token, strict.approval);
  const second = await strict.pending();
  assert.equal(second.dialog.repeatCheck, "");
  assert.deepEqual(await f.starts(), ["first", "first"]);
  await f.call("abort", { id: strict.id });
});

test("only the starting device can approve repeats, and stale controls invalidate the offer", async (t) => {
  const f = await fixture(t);
  const { id, approval } = await begin(f);
  const { token } = await f.api("", {
    op: "join",
    kind: "owner",
    token: f.cli("login").split("#owner=")[1],
  });
  assert.equal(
    (await f.api(token, { op: "state", id })).live.dialogs[0].repeatCheck,
    "",
  );
  const choice = { ...approval, kind: "repeat" };
  await f.api(token, choice, 409);
  await writeFile(join(f.folder, "package.json"), '{"type":"module"}');
  await f.api(f.token, choice, 409);
  assert.equal((await f.call("state", { id })).live.dialogs[0].repeatCheck, "");
  assert.deepEqual(await f.starts(), []);
  await f.call("abort", { id });
});

test("changed test code can run, changed controls require a fresh decision", async (t) => {
  const f = await fixture(t, [check, check, check]);
  await writeFile(
    join(f.dir, "../tools/node"),
    `#!/bin/sh
cat item.test.mjs >> ../starts
if grep -q first item.test.mjs; then
  echo second > item.test.mjs
else
  echo '{"type":"module"}' > package.json
fi
`,
  );
  const { id, pending, approval } = await begin(f);
  await f.api(f.token, { ...approval, kind: "repeat" });
  const next = await pending();
  assert.notEqual(next.dialog.id, approval.name);
  assert.deepEqual(await f.starts(), ["first", "second"]);
  assert.equal((await f.call("state", { id })).live.repeatGrant, null);
  await f.call("abort", { id });
});

for (const [label, args] of [
  ["changed timeout", { command, timeout: 21 }],
  ["combined command", { command: command + " && echo done" }],
  ["wrapper", { command: "env " + command }],
  ["extra argument", { ...check.args, other: true }],
  ["invalid timeout", { command, timeout: "20" }],
]) {
  test("repeat consent does not cover " + label, async (t) => {
    const f = await fixture(t, [check, { name: "bash", args }]);
    const { id, approval, pending } = await begin(f);
    await f.api(f.token, { ...approval, kind: "repeat" });
    const next = await pending();
    assert.notEqual(next.dialog.id, approval.name);
    assert.deepEqual(await f.starts(), ["first"]);
    assert.equal((await f.call("state", { id })).live.repeatGrant, null);
    await f.call("abort", { id });
  });
}

test("a legacy client only receives one-shot approval", async (t) => {
  const f = await fixture(t);
  const { id, dialog, approval } = await begin(f, false);
  assert.equal(dialog.repeatCheck, "");
  await f.api(f.token, { ...approval, kind: "repeat" }, 409);
  assert.deepEqual(await f.starts(), []);
  await f.call("abort", { id });
});

test("a sibling's access and settings leave the offer, running result and grant intact", async (t) => {
  const f = await fixture(t, [check, check], true);
  const sibling = await f.call("create", {
    id: 1,
    kind: "project",
    name: "Other",
  });
  const run = await begin(f);
  await f.call("privacy", { id: sibling.id, flag: true });
  const offered = await f.call("state", { id: run.id });
  assert.ok(offered.live.dialogs[0].repeatCheck);
  await f.api(f.token, { ...run.approval, kind: "repeat" });
  await until(async () => (await f.starts()).length === 1);
  await f.call("checks", { id: sibling.id, checks: [{ command }] });
  await f.call("coding", {
    id: sibling.id,
    coding: { own: true, confirm: true },
  });
  const running = await f.call("state", { id: run.id });
  assert.equal(running.live.repeatGrant?.remaining, 2);
  await writeFile(join(f.folder, "../release"), "");
  const { events } = await f.done(run.id);
  assert.deepEqual(await f.starts(), ["first", "first"]);
  assert.equal(
    events.filter((e) => e.kind === "tool" && e.text.includes("# pass 1"))
      .length,
    2,
  );
});

for (const op of [
  "revoke_repeat",
  "follow_up",
  "coding",
  "checks",
  "checks restored",
  "abort",
  "restart",
]) {
  test("live repeat authority ends on " + op, async (t) => {
    const f = await fixture(t, [check, check], true);
    const run = await begin(f);
    await f.api(f.token, { ...run.approval, kind: "repeat" });
    await until(async () => (await f.starts()).length === 1);
    const state = await f.call("state", { id: run.id });
    assert.equal(state.live.repeatGrant.remaining, 2);
    assert.equal(state.live.repeatGrant.reviewer, "Matt");
    assert.ok(state.live.repeatGrant.expiresMs <= 600000);
    if (op === "restart") {
      await f.crash();
      await f.start();
    } else if (op === "coding") {
      await f.call("coding", { id: 2, coding: { own: true, confirm: true } });
    } else if (op === "checks" || op === "checks restored") {
      await f.call("checks", { id: 2, checks: [{ command }] });
      if (op === "checks restored")
        await f.call("checks", {
          id: 2,
          checks: [{ command, repeatable: true }],
        });
    } else if (op === "follow_up") {
      await f.call(op, { id: run.id, token: run.token, text: "More input" });
    } else {
      await f.call(op, {
        id: run.id,
        token: run.token,
        name: run.approval.name,
      });
    }
    await writeFile(join(f.folder, "../release"), "");
    if (op === "restart" || op === "abort") await f.done(run.id);
    else await run.pending();
    const after = await f.call("state", { id: run.id });
    assert.equal(after.live.repeatGrant, null);
    if (op === "follow_up") {
      assert.ok(
        after.events.some(
          (e) => e.kind === "tool" && e.text.includes("# pass 1"),
        ),
      );
      assert.equal(after.live.dialogs[0].repeatCheck, "");
    }
    if (op === "checks restored")
      assert.ok(
        after.events.some(
          (e) =>
            e.kind === "tool-error" &&
            e.text.includes("Check result discarded"),
        ),
      );
    assert.deepEqual(await f.starts(), ["first"]);
    if (op !== "restart" && op !== "abort")
      await f.call("abort", { id: run.id });
  });
}

test("owner eligibility accepts only an exact direct local test on a trusted root", async (t) => {
  const f = await fixture(t);
  for (const repeatCheck of [
    "node --test",
    "node --test ../item.test.mjs",
    "node --test tests/*",
    "node --test --watch item.test.mjs",
    "node --test .env/item.test.mjs",
    "node --test item.test.mjs && echo ok",
    "node --test item.test.mjs; echo ok",
    "npm test",
    "npx node --test item.test.mjs",
    "node --test item.mjs",
    "node --test item.test.mjs extra.mjs",
  ]) {
    await f.api(
      f.token,
      {
        op: "checks",
        id: 2,
        checks: [{ command: repeatCheck, repeatable: true }],
      },
      400,
    );
  }
  await f.api(
    f.token,
    {
      op: "checks",
      id: 2,
      checks: [{ command, kind: "build", repeatable: true }],
    },
    400,
  );
  await f.call("defaults", { id: 2, folder: f.folder, flag: false });
  await f.api(
    f.token,
    { op: "checks", id: 2, checks: [{ command, repeatable: true }] },
    400,
  );
  await f.call("defaults", { id: 2, folder: f.folder, flag: true });
  assert.equal((await f.call("share", { id: 2 })).checks[0].repeatable, false);
  const { id, dialog } = await begin(f);
  assert.equal(dialog.repeatCheck, "");
  await f.call("abort", { id });
});

test("a tighter run limit stops the granted batch before another check", async (t) => {
  const f = await fixture(t, [check, check], true);
  const { id, approval } = await begin(f);
  await f.api(f.token, { ...approval, kind: "repeat" });
  await until(async () => (await f.starts()).length === 1);
  await f.call("run-limits", { id, limits: { requests: 1 } });
  await writeFile(join(f.folder, "../release"), "");
  const state = await f.done(id);
  assert.match(state.usage.run.reason, /1-request limit/);
  assert.equal(state.live.repeatGrant, null);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(await f.starts(), ["first"]);
});

test("loss of machine rights discards a running result and ends all repeats", async (t) => {
  const f = await fixture(t, [check, check], true);
  const invite = await f.call("invite", { id: 2, role: 2 });
  const guest = await f.api("", {
    op: "join",
    token: invite.token,
    name: "Runner",
  });
  await f.call("work", { flag: true, subject: guest.id });
  const run = await begin({
    ...f,
    call: (op, body) => f.api(guest.token, { op, ...body }),
  });
  await f.api(guest.token, { ...run.approval, kind: "repeat" });
  await until(async () => (await f.starts()).length === 1);
  await f.call("work", { flag: false, subject: guest.id });
  await writeFile(join(f.folder, "../release"), "");
  const state = await f.done(run.id);
  assert.equal(state.live.repeatGrant, null);
  assert.deepEqual(await f.starts(), ["first"]);
  assert.equal(f.requests.length, 1);
});

test("journal publication failure never starts or replays an approved check", async (t) => {
  const f = await fixture(t, [check, check], true);
  const { id, approval } = await begin(f);
  await f.api(f.token, { ...approval, kind: "repeat" });
  await until(async () => (await f.starts()).length === 1);
  const site = join(f.dir, "site.json");
  await rename(site, site + ".saved");
  await mkdir(site);
  await writeFile(join(f.folder, "../release"), "");
  const state = await f.done(id);
  assert.equal(state.live.repeatGrant, null);
  assert.deepEqual(await f.starts(), ["first"]);
  await f.crash();
  await rmdir(site);
  await rename(site + ".saved", site);
  await f.start();
  assert.equal((await f.done(id)).live.repeatGrant, null);
  assert.deepEqual(await f.starts(), ["first"]);
});

function providerStream(kind, turn, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const event = (type, fields = {}) =>
    res.write("data: " + JSON.stringify({ type, ...fields }) + "\n\n");
  const calls = turn === 1 ? [0, 1, 2] : [];
  if (kind === "openai-completions") {
    const delta = calls.length
      ? {
          tool_calls: calls.map((index) => ({
            index,
            id: "c" + index,
            type: "function",
            function: { name: "bash", arguments: JSON.stringify(check.args) },
          })),
        }
      : { content: "Done" };
    event("chat.completion.chunk", {
      choices: [
        {
          index: 0,
          delta,
          finish_reason: calls.length ? "tool_calls" : "stop",
        },
      ],
    });
    res.end("data: [DONE]\n\n");
  } else if (kind === "openai-responses") {
    const output = calls.map((index) => ({
      type: "function_call",
      id: "fc_" + index,
      call_id: "c" + index,
      name: "bash",
      arguments: JSON.stringify(check.args),
    }));
    for (const [output_index, item] of output.entries()) {
      event("response.output_item.added", {
        output_index,
        item: { ...item, arguments: "" },
      });
      event("response.function_call_arguments.delta", {
        output_index,
        delta: item.arguments,
      });
      event("response.output_item.done", { output_index, item });
    }
    if (!calls.length) event("response.output_text.delta", { delta: "Done" });
    event("response.completed", { response: { status: "completed", output } });
    res.end();
  } else {
    event("message_start", { message: { role: "assistant", content: [] } });
    for (const index of calls) {
      event("content_block_start", {
        index,
        content_block: {
          type: "tool_use",
          id: "c" + index,
          name: "bash",
          input: {},
        },
      });
      event("content_block_delta", {
        index,
        delta: {
          type: "input_json_delta",
          partial_json: JSON.stringify(check.args),
        },
      });
      event("content_block_stop", { index });
    }
    if (!calls.length) {
      event("content_block_start", {
        index: 0,
        content_block: { type: "text", text: "" },
      });
      event("content_block_delta", {
        index: 0,
        delta: { type: "text_delta", text: "Done" },
      });
      event("content_block_stop", { index: 0 });
    }
    event("message_delta", {
      delta: { stop_reason: calls.length ? "tool_use" : "end_turn" },
    });
    event("message_stop");
    res.end();
  }
}

for (const kind of [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
]) {
  test(
    "repeat consent adds no provider request or payload bytes for " + kind,
    async (t) => {
      const captures = [];
      const f = await fixture(t, [], false, {
        blank: true,
        onModel({ req, body, res }) {
          captures.push({ bytes: Number(req.headers["content-length"]), body });
          providerStream(kind, captures.length, res);
        },
      });
      await f.call("add-provider", {
        name: "lab",
        kind,
        model: "coder",
        text: "local-only",
        folder: f.providerBase,
      });
      const { approval, id } = await begin(f);
      await f.api(f.token, { ...approval, kind: "repeat" });
      await f.done(id);
      assert.deepEqual(await f.starts(), ["first", "first", "first"]);
      assert.equal(captures.length, 2);
      for (const { body, bytes } of captures) {
        assert.ok(bytes > 0);
        assert.doesNotMatch(
          JSON.stringify(body),
          /\b\d+ remaining\b|repeatGrant|repeatCheck|host account’s authority|Approved check start/,
        );
      }
      t.diagnostic(
        kind +
          " request bytes " +
          captures.map((capture) => capture.bytes).join(", "),
      );
    },
  );
}

test("revoking a named approval while dispatch is pending cannot start a second request", async (t) => {
  const f = await fixture(t, [check, check], true);
  const { id, approval, token, pending } = await begin(f);
  await f.api(f.token, { ...approval, kind: "repeat" });
  await until(async () => (await f.starts()).length === 1);
  const revoke = { op: "revoke_repeat", id, name: approval.name, token };
  await f.api(f.token, { ...revoke, token: "old-turn" }, 409);
  await f.api(f.token, { ...revoke, name: "old-grant" }, 404);
  await Promise.all([
    f.api(f.token, revoke),
    writeFile(join(f.folder, "../release"), ""),
  ]);
  await pending();
  await f.api(f.token, revoke, 404);
  assert.deepEqual(await f.starts(), ["first"]);
  await f.call("abort", { id });
});

test("a refusal ends the grant before even a matching request can start", async (t) => {
  const f = await fixture(t, [
    check,
    { name: "bash", args: { command: "cat .env" } },
    check,
  ]);
  const { id, approval, pending } = await begin(f);
  await f.api(f.token, { ...approval, kind: "repeat" });
  const next = await pending();
  assert.notEqual(next.dialog.id, approval.name);
  const state = await f.call("state", { id });
  assert.equal(state.live.repeatGrant, null);
  assert.ok(
    state.events.some(
      (event) => event.kind === "tool-error" && event.text.includes("Blocked."),
    ),
  );
  assert.deepEqual(await f.starts(), ["first"]);
  await f.call("abort", { id });
});

for (const [label, commandBody, continues] of [
  ["timeout", "sleep 12", false],
  ["signal", "kill -TERM $$", false],
  ["test failure", "exit 1", true],
]) {
  test(
    "a repeat " +
      label +
      (continues ? " keeps" : " revokes") +
      " the remaining allowance",
    async (t) => {
      const short = {
        name: "bash",
        args: { command, timeout: label === "timeout" ? 4 : 20 },
      };
      const f = await fixture(t, [short, short, short, short]);
      await writeFile(
        join(f.dir, "../tools/node"),
        `#!/bin/sh
cat item.test.mjs >> ../starts
if [ "$(wc -l < ../starts)" -eq 2 ]; then
  ${commandBody}
fi
`,
      );
      const { id, approval, pending } = await begin(f);
      await f.api(f.token, { ...approval, kind: "repeat" });
      await pending();
      const state = await f.call("state", { id });
      assert.equal(state.live.repeatGrant, null);
      assert.ok(state.events.some((event) => event.kind === "tool-error"));
      assert.equal((await f.starts()).length, continues ? 3 : 2);
      await f.call("abort", { id });
    },
  );
}

test("an intervening one-shot decision ends earlier repeat authority", async (t) => {
  const intervention = {
    name: "write",
    args: { path: "package.json", content: "{}" },
  };
  const f = await fixture(t, [check, intervention, check]);
  const { id, approval, pending } = await begin(f);
  await f.api(f.token, { ...approval, kind: "repeat" });
  const unrelated = await pending();
  assert.match(unrelated.dialog.message, /package.json/);
  assert.equal(unrelated.dialog.repeatCheck, "");
  await f.api(f.token, { ...approval, name: unrelated.dialog.id });
  const next = await pending();
  assert.notEqual(next.dialog.id, unrelated.dialog.id);
  assert.deepEqual(await f.starts(), ["first"]);
  assert.equal((await f.call("state", { id })).live.repeatGrant, null);
  await f.call("abort", { id });
});
