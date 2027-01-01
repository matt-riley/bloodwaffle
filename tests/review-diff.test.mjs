import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { agent, until } from "./fixture.mjs";

const apis = ["openai-completions", "openai-responses", "anthropic-messages"];
const TOOL = "review_changes";

// Read each provider's wire format into one shape without hiding any field
// from the raw request assertions.
const toolNames = (body) =>
  (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
function lastResult(body) {
  const last = (body.messages ?? body.input).at(-1);
  if (last.role === "tool") return last.content;
  if (last.type === "function_call_output") return last.output;
  const block = Array.isArray(last.content)
    ? last.content.find((part) => part.type === "tool_result")
    : null;
  if (!block) return null;
  return typeof block.content === "string"
    ? block.content
    : block.content.map((part) => part.text).join("");
}

function reply(api, res, turn, calls, text) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (data) =>
    res.write(
      (data.type ? "event: " + data.type + "\n" : "") +
        "data: " +
        JSON.stringify(data) +
        "\n\n",
    );
  const list = (calls ?? []).map((call, i) => ({
    ...call,
    id: "call_" + turn + "_" + i,
    args: JSON.stringify(call.args),
  }));
  if (api === "openai-completions") {
    const delta = calls
      ? {
          tool_calls: list.map((call, index) => ({
            index,
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.args },
          })),
        }
      : { content: text };
    send({ choices: [{ index: 0, delta, finish_reason: null }] });
    send({
      choices: [
        { index: 0, delta: {}, finish_reason: calls ? "tool_calls" : "stop" },
      ],
    });
    return res.end("data: [DONE]\n\n");
  }
  if (api === "openai-responses") {
    for (const [output_index, call] of list.entries()) {
      const item = {
        type: "function_call",
        id: "fc_" + call.id,
        call_id: call.id,
        name: call.name,
      };
      send({
        type: "response.output_item.added",
        output_index,
        item: { ...item, arguments: "" },
      });
      send({
        type: "response.output_item.done",
        output_index,
        item: { ...item, arguments: call.args },
      });
    }
    if (!calls) {
      send({
        type: "response.output_item.added",
        output_index: 0,
        item: { type: "message", id: "m", role: "assistant", content: [] },
      });
      send({
        type: "response.output_text.delta",
        output_index: 0,
        content_index: 0,
        delta: text,
      });
    }
    send({
      type: "response.completed",
      response: { status: "completed", usage: {} },
    });
    return res.end();
  }
  send({
    type: "message_start",
    message: { id: "m", role: "assistant", usage: { input_tokens: 1 } },
  });
  for (const [index, call] of list.entries()) {
    send({
      type: "content_block_start",
      index,
      content_block: {
        type: "tool_use",
        id: call.id,
        name: call.name,
        input: {},
      },
    });
    send({
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: call.args },
    });
    send({ type: "content_block_stop", index });
  }
  if (!calls) {
    send({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    });
    send({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    });
    send({ type: "content_block_stop", index: 0 });
  }
  send({
    type: "message_delta",
    delta: { stop_reason: calls ? "tool_use" : "end_turn" },
    usage: { output_tokens: 1 },
  });
  send({ type: "message_stop" });
  res.end();
}

const call = (args = {}, name = TOOL) => ({ name, args });
const listing = (text) => {
  const cursor = text?.match(/^listing cursor: (\S+)$/m)?.[1];
  assert.ok(cursor, "Expected a listing, received: " + text);
  return cursor;
};
const nextPage = (text) => text?.match(/next page cursor: (\S+)$/m)?.[1];

// `script` is a list of steps for the next prompt. A step receives the last
// tool result and returns calls, or undefined to finish the turn.
async function review(
  t,
  { api = "openai-completions", context = 200000 } = {},
) {
  const bodies = [];
  const raw = [];
  let steps = [];
  const fx = await agent(t, {
    blank: true,
    async onModel({ body, res, turn }) {
      bodies.push(body);
      raw.push(JSON.stringify(body));
      const step = steps.shift();
      const calls = await step?.(lastResult(body), body);
      if (res.destroyed) return;
      reply(api, res, turn, calls?.length ? calls : undefined, "Reviewed.");
    },
  });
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
              contextWindow: context,
              maxTokens: 4096,
            },
          ],
        },
      },
    }),
  );
  await fx.call("models");
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: fx.folder,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: fx.folder,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.org",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.org",
      },
    });
  const put = async (path, text) => {
    await mkdir(join(fx.folder, path, ".."), { recursive: true });
    await writeFile(join(fx.folder, path), text);
  };
  const begin = (script, fields = {}, token = fx.token) => {
    steps = [...script];
    return fx.api(token, {
      op: "prompt",
      id: 2,
      text: "Review these files",
      purpose: "inspect",
      review: "changes",
      ...fields,
    });
  };
  const run = async (script, fields) => {
    const from = bodies.length;
    const { id } = await begin(script, fields);
    const state = await fx.done(id);
    return {
      id,
      state,
      bodies: bodies.slice(from),
      raw: raw.slice(from),
      results: bodies
        .slice(from)
        .map(lastResult)
        .filter((text) => text !== null),
      tools: state.events.filter((e) => /^tool/.test(e.kind)),
    };
  };
  // List, then read every page of the named path.
  const patch = async (path, fields) => {
    const pages = [];
    const follow = (text) => {
      pages.push(text);
      const cursor = nextPage(text);
      return cursor ? [call({ path, cursor })] : undefined;
    };
    const out = await run(
      [
        () => [call()],
        (text) => [call({ path, cursor: listing(text) })],
        ...Array(40).fill(follow),
      ],
      fields,
    );
    return { ...out, pages };
  };
  const coding = (fields) =>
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
  return {
    ...fx,
    api,
    apiCall: fx.api,
    git,
    put,
    begin,
    run,
    patch,
    coding,
    bodies,
    raw,
  };
}

const guard = "  if (!user.admin) throw new Error('denied');\n";
const source = (body) =>
  "export function remove(user) {\n" + body + "  return erase(user);\n}\n";
const SECRET = "synthetic-private-value-9431";

async function dirtyProject({ git, put, folder }) {
  git("init", "--quiet", "--initial-branch=main");
  await put(".gitignore", "generated/\nlocal.txt\n");
  await put("src/guard.js", source(guard));
  await put("src/gone.js", "export const retired = true;\n");
  await put("src/config.yml", `name: demo\npassword: ${SECRET}\nport: 80\n`);
  await put(".env", "TOKEN=" + SECRET + "\n");
  await put("generated/out.js", "const before = 1;\n");
  git("add", "-f", ".");
  git("commit", "-q", "-m", "Base");
  // Staged and unstaged edits of one file belong to one comparison.
  await put("src/guard.js", source("  audit(user);\n" + guard));
  git("add", "src/guard.js");
  await put("src/guard.js", source("  audit(user);\n"));
  await rm(join(folder, "src/gone.js"));
  await put("src/config.yml", "name: demo\nport: 8080\n");
  await put("src/new.js", "export const fresh = 'untracked';\n");
  await put(".env", "TOKEN=" + SECRET + "-changed\n");
  await put("generated/out.js", "const after = 2;\n");
  await put("local.txt", "ignored private note\n");
  await put("secrets.json", '{"key":"' + SECRET + '"}\n');
}

const digest = (value) => createHash("sha256").update(value).digest("hex");
async function checkout({ folder, git }) {
  const index = join(folder, ".git/index");
  const info = await stat(index);
  return {
    index: digest(await readFile(index)),
    touched: info.mtimeMs,
    // Avoid refreshing the index while recording what it contains.
    status: execFileSync(
      "git",
      ["--no-optional-locks", "status", "--porcelain=v1", "--ignored"],
      { cwd: folder, encoding: "utf8" },
    ),
    head: git("rev-parse", "HEAD"),
    guard: await readFile(join(folder, "src/guard.js"), "utf8"),
  };
}

for (const api of apis) {
  test(`a requested review shows a removed guard through ${api} without Bash, a process or a write`, async (t) => {
    const fx = await review(t, { api });
    await dirtyProject(fx);
    // Any Git subprocess that looks at the tree would run this program.
    const marker = join(fx.dir, "marker.sh");
    const ran = join(fx.dir, "ran");
    await writeFile(marker, "#!/bin/sh\ntouch '" + ran + "'\n");
    const arm = () => {
      fx.git("config", "core.fsmonitor", "/bin/sh '" + marker + "'");
      fx.git("config", "diff.external", "/bin/sh '" + marker + "'");
    };
    const disarm = () => {
      fx.git("config", "--unset", "core.fsmonitor");
      fx.git("config", "--unset", "diff.external");
    };
    arm();
    fx.git("status", "--porcelain");
    await stat(ran); // The trap works when Git does run.
    disarm();

    const plain = await fx.run([], { review: undefined, purpose: undefined });
    const inspect = await fx.run([], { review: undefined });
    const before = await checkout(fx);
    arm();
    await rm(ran, { force: true });

    const seen = {};
    const wanted = [
      "src/guard.js",
      "src/gone.js",
      "src/new.js",
      "src/config.yml",
    ];
    let cursor;
    const result = await fx.run([
      () => [call()],
      (text) => {
        seen.list = text;
        cursor = listing(text);
        return wanted.map((path) => call({ path, cursor }));
      },
      () => [call({ command: "git diff" }, "bash")],
    ]);
    await assert.rejects(stat(ran), { code: "ENOENT" });
    disarm();
    assert.deepEqual(await checkout(fx), before);

    // One schema is added. Everything else matches ordinary inspection.
    const ordinary = [
      "read",
      "repo_map",
      "code_search",
      "file_outline",
      "find_definition",
      "find_references",
    ];
    assert.deepEqual(toolNames(inspect.bodies[0]), ordinary);
    assert.deepEqual(toolNames(plain.bodies[0]), [
      ...ordinary,
      "edit",
      "write",
      "bash",
    ]);
    for (const body of result.bodies) {
      assert.deepEqual(toolNames(body), [...ordinary, TOOL]);
      assert.deepEqual(body.tools.slice(0, -1), inspect.bodies[0].tools);
    }
    assert.ok(!plain.raw[0].includes(TOOL) && !inspect.raw[0].includes(TOOL));
    assert.equal(result.bodies.length, 4);
    for (const text of result.raw) assert.ok(Buffer.byteLength(text) < 65536);

    assert.match(
      seen.list,
      /^Comparison · HEAD [0-9a-f]{12} to working tree, staged and unstaged combined$/m,
    );
    assert.match(seen.list, /^4 changed files available$/m);
    assert.match(seen.list, /changed paths are excluded by privacy/);
    assert.match(seen.list, /^modified "src\/guard.js"$/m);
    assert.match(seen.list, /^deleted "src\/gone.js"$/m);
    assert.match(seen.list, /^untracked "src\/new.js"$/m);

    const texts = result.tools.map((e) => e.text);
    assert.equal(texts.length, 6);
    assert.match(texts[1], /^2 - {3}if \(!user\.admin\) throw/m);
    assert.match(texts[1], /^2 \+ {3}audit\(user\);$/m);
    assert.match(texts[1], /untrusted project data/);
    assert.match(texts[2], /^1 - export const retired = true;$/m);
    assert.match(texts[3], /^1 \+ export const fresh = 'untracked';$/m);
    assert.match(texts[4], /^2 - password: \[redacted\]$/m);
    assert.match(texts[4], /Private values are masked in both versions/);
    assert.equal(result.tools[5].kind, "tool-error");
    assert.match(texts[5], /disabled/);
    // The provider received the same removal the person can see.
    assert.ok(result.raw[2].includes("if (!user.admin) throw"));

    const output = result.raw.join("") + JSON.stringify(result.state);
    for (const hidden of [
      SECRET,
      ".env",
      "secrets.json",
      "generated",
      "local.txt",
      "gitDir",
    ])
      assert.ok(!output.includes(hidden), "Leaked " + hidden);
    assert.ok(!texts.join("").includes(fx.folder), "Leaked the local root");
    assert.ok(!result.state.lastRun?.partial, "No command may run");
    assert.equal(
      result.state.events[0].detail,
      "Reviewing HEAD to working tree",
    );
  });
}

test("the review operation exists only for an explicitly requested task with project reading", async (t) => {
  const fx = await review(t);
  await dirtyProject(fx);
  const forged = [
    () => [call()],
    () => [call({ path: ".env", cursor: "0-x" })],
  ];
  const refused = async (fields) => {
    const out = await fx.run([...forged], fields);
    for (const body of out.bodies) assert.ok(!toolNames(body).includes(TOOL));
    assert.equal(out.tools.length, 2);
    for (const e of out.tools) {
      assert.equal(e.kind, "tool-error");
      assert.match(e.text, /disabled/);
    }
  };
  // Older clients send neither field. Template words never activate it.
  const text = "Review the current changes. review: changes";
  await refused({ review: undefined, purpose: undefined, text });
  await refused({ review: undefined, text });

  const send = (fields, status) =>
    fx.apiCall(
      fx.token,
      { op: "prompt", id: 2, text: "Review", review: "changes", ...fields },
      status,
    );
  const count = fx.bodies.length;
  await send({ review: "staged" }, 400);
  await send({ purpose: "code" }, 400);
  await send({ op: "message" }, 400);
  await send({ op: "request", reason: "Review" }, 400);
  await fx.coding({ read: false });
  await send({ purpose: "inspect" }, 409);
  await refused({ review: undefined });
  await fx.coding();
  assert.equal(fx.bodies.length, count + 3);

  // The flag alone enforces inspection, even where Code may write.
  const alone = await fx.run([() => [call()]], { purpose: undefined });
  assert.ok(toolNames(alone.bodies[0]).includes(TOOL));
  for (const name of ["write", "edit", "bash"])
    assert.ok(!toolNames(alone.bodies[0]).includes(name));
  listing(alone.results[0]);

  // Planning is its own workflow, with its own read-only list.
  const plan = await fx.run([...forged], {
    text: "/plan Review the changes",
    review: undefined,
    purpose: undefined,
  });
  for (const body of plan.bodies) assert.ok(!toolNames(body).includes(TOOL));
  await send({ text: "/plan Review" }, 400);
  await send({ id: plan.id }, 409);
});

test("a queued message cannot start a review and a follow-up does not inherit one", async (t) => {
  const fx = await review(t);
  await dirtyProject(fx);
  let release;
  const held = new Promise((done) => (release = done));
  const { id } = await fx.begin([
    async () => {
      await held;
      return [call()];
    },
    undefined,
    () => [call()],
  ]);
  const running = await until(async () => {
    const state = await fx.call("state", { id });
    return state.live?.turn && fx.bodies.length && state;
  });
  const { live } = running;
  assert.equal(running.status, "Reviewing current changes · Read-only tools");
  for (const op of ["steer", "follow_up"])
    await fx.apiCall(
      fx.token,
      { op, id, text: "More", review: "changes", target: live.turn },
      400,
    );
  await fx.call("follow_up", { id, text: "And then?", target: live.turn });
  release();
  const state = await fx.done(id);
  assert.deepEqual(
    fx.bodies.map((body) => toolNames(body).includes(TOOL)),
    [true, true, false, false],
  );
  const tools = state.events.filter((e) => /^tool/.test(e.kind));
  assert.equal(tools[1].kind, "tool-error");
  assert.match(tools[1].text, /disabled/);
});

test("a retried review keeps its activation and cannot be changed into another request", async (t) => {
  const fx = await review(t);
  await dirtyProject(fx);
  const request = {
    op: "prompt",
    id: 2,
    text: "Review",
    purpose: "inspect",
    review: "changes",
    decisions: true,
    requestId: "review-request-1",
  };
  const first = await fx.call("prompt", request);
  await fx.done(first.id);
  const count = fx.bodies.length;
  assert.ok(toolNames(fx.bodies[0]).includes(TOOL));
  assert.ok(!toolNames(fx.bodies[0]).includes("clarify"));
  assert.equal((await fx.call("prompt", request)).id, first.id);
  for (const change of [
    { review: undefined },
    { decisions: undefined },
    { jevClient: true },
    { purpose: undefined },
    { text: "Other" },
  ])
    await fx.apiCall(fx.token, { ...request, ...change }, 409);
  const plain = {
    ...request,
    review: undefined,
    requestId: "review-request-2",
  };
  await fx.done((await fx.call("prompt", plain)).id);
  await fx.apiCall(fx.token, { ...plain, review: "changes" }, 409);
  const capable = {
    ...request,
    jevClient: true,
    jevStamp: "reviewed-policy",
    repeatChecks: true,
    requestId: "review-request-3",
  };
  const inspected = await fx.call("prompt", capable);
  await fx.done(inspected.id);
  assert.ok(toolNames(fx.bodies.at(-1)).includes(TOOL));
  assert.ok(!toolNames(fx.bodies.at(-1)).includes("typesafe_ask"));
  await fx.stop();
  await fx.start();
  assert.equal((await fx.call("prompt", capable)).id, inspected.id);
  await fx.apiCall(fx.token, { ...capable, review: undefined }, 409);
  await fx.apiCall(fx.token, { ...capable, jevClient: false }, 409);
  await fx.apiCall(fx.token, { ...capable, jevStamp: "different-policy" }, 409);
  await fx.apiCall(fx.token, { ...capable, jevOptOut: true }, 409);
  await fx.apiCall(fx.token, { ...capable, repeatChecks: false }, 409);
  assert.equal((await fx.call("prompt", request)).id, first.id);
  await fx.apiCall(fx.token, { ...request, review: undefined }, 409);
  await fx.apiCall(fx.token, { ...request, decisions: false }, 409);
  assert.equal(fx.bodies.length, count + 2);
});

test("private text stays masked across page boundaries, deleted lines and both versions", async (t) => {
  const fx = await review(t);
  fx.git("init", "--quiet", "--initial-branch=main");
  const filler = (word, count) =>
    Array.from({ length: count }, (_, i) => `const ${word}${i} = ${i};`).join(
      "\n",
    ) + "\n";
  const body = Array.from(
    { length: 60 },
    (_, i) => "QUJD" + String(i).padStart(4, "0") + "x".repeat(56),
  );
  const key =
    ["-----BEGIN PRIVATE KEY-----", ...body, "-----END PRIVATE KEY-----"].join(
      "\n",
    ) + "\n";
  // The key falls on the boundary between two 100-line pages.
  await fx.put("src/long.js", filler("old", 60) + key + filler("tail", 90));
  await fx.put("src/moved.yml", `password: ${SECRET}\nname: a\n`);
  // Context lines alone never show that this block is a private key.
  await fx.put("src/inner.txt", "start\n" + key + "end\n");
  await fx.put("src/only.yml", `password: ${SECRET}\n`);
  fx.git("add", ".");
  fx.git("commit", "-q", "-m", "Base");
  await fx.put("src/long.js", filler("new", 3));
  await fx.put("src/moved.yml", `name: b\nnote ${SECRET} kept\n`);
  await fx.put(
    "src/inner.txt",
    "start\n" + key.replace(body[30], "CHANGED" + body[30]) + "end\n",
  );
  await fx.put("src/only.yml", `password: ${SECRET}-two\n`);
  await fx.coding({ maxLines: 100 });

  const long = await fx.patch("src/long.js");
  assert.ok(long.pages.length >= 3);
  const all = long.pages.join("\n");
  assert.match(all, /\[redacted\]/);
  for (let i = 0; i < 90; i++)
    assert.ok(all.includes(`- const tail${i} = ${i};`));
  for (const text of long.pages) {
    assert.ok(text.split("\n").length <= 100, "A page exceeded the line limit");
    assert.match(text, /untrusted project data/);
  }
  const moved = await fx.patch("src/moved.yml");
  assert.match(moved.pages[0], /^2 \+ name: b$|^1 \+ name: b$/m);
  const inner = await fx.patch("src/inner.txt");
  const only = await fx.patch("src/only.yml");
  for (const out of [inner, only])
    assert.match(out.pages[0], /Incomplete patch/);

  const output =
    fx.raw.join("") + JSON.stringify(await fx.call("state", { id: long.id }));
  for (const line of body) assert.ok(!output.includes(line.slice(0, 20)));
  assert.ok(!output.includes(SECRET));
});

test("a page is stale after HEAD, the file, the index or the output policy changes", async (t) => {
  const fx = await review(t);
  fx.git("init", "--quiet", "--initial-branch=main");
  const lines = (word) =>
    Array.from({ length: 400 }, (_, i) => `const ${word}${i} = ${i};`).join(
      "\n",
    ) + "\n";
  await fx.put("src/big.js", lines("before"));
  await fx.put("src/other.js", "export const a = 1;\n");
  fx.git("add", ".");
  fx.git("commit", "-q", "-m", "Base");
  await fx.coding({ maxLines: 100 });
  const change = {
    head: async () => fx.git("commit", "-q", "--allow-empty", "-m", "Moved"),
    save: async () => appendFile(join(fx.folder, "src/big.js"), "// saved\n"),
    other: async () =>
      appendFile(join(fx.folder, "src/other.js"), "// saved\n"),
    index: async () => fx.git("add", "src/big.js"),
    policy: async () => fx.coding({ maxLines: 101 }),
  };
  for (const [name, apply] of Object.entries(change)) {
    await fx.put("src/big.js", lines("after" + name));
    const path = "src/big.js";
    let list;
    const out = await fx.run([
      () => [call()],
      (text) => [call({ path, cursor: (list = listing(text)) })],
      async (text) => {
        const cursor = nextPage(text);
        assert.ok(cursor, text);
        await apply();
        return [call({ path, cursor })];
      },
      // The old listing cannot authorise another first page either.
      () => [call({ path, cursor: list })],
      () => [call()],
      (text) => [call({ path, cursor: listing(text) })],
    ]);
    const kinds = out.tools.map((e) => e.kind);
    assert.deepEqual(
      kinds,
      ["tool", "tool", "tool-error", "tool-error", "tool", "tool"],
      name,
    );
    for (const e of out.tools.slice(2, 4)) {
      assert.match(e.text, /Stale comparison/);
      assert.ok(!e.text.includes("const "));
    }
    assert.match(out.tools[5].text, /page 1 of/);
    // A cursor belongs to one task, even if nothing else changed.
    const reuse = await fx.run([
      () => [call({ path, cursor: listing(out.tools[4].text) })],
    ]);
    assert.match(reuse.tools[0].text, /Stale comparison/);
  }
});

test("a nested project, private names and ignored paths expose nothing about the larger repository", async (t) => {
  const fx = await review(t);
  const top = join(fx.folder, "..");
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=T", "-c", "user.email=t@example.org", ...args],
      { cwd: top, encoding: "utf8" },
    );
  git("init", "--quiet", "--initial-branch=main");
  await writeFile(join(top, ".gitignore"), "data/\n.bash*\nproject/ignored/\n");
  await writeFile(join(top, "outsidefile.js"), "const outsidevalue = 1;\n");
  await fx.put(".gitignore", "once.js\n");
  await fx.put("app.js", "const app = 1;\n");
  await fx.put("once.js", "const oncevalue = 1;\n");
  await fx.put("ignored/kept.js", "const ignoredvalue = 1;\n");
  await fx.put(".env.production", "PLAIN=privatevalue\n");
  git(
    "add",
    ".gitignore",
    "outsidefile.js",
    "project/app.js",
    "project/.gitignore",
  );
  git(
    "add",
    "-f",
    "project/once.js",
    "project/ignored/kept.js",
    "project/.env.production",
  );
  git("commit", "-q", "-m", "Base");
  await writeFile(join(top, "outsidefile.js"), "const outsidevalue = 2;\n");
  await fx.put("app.js", "const app = 2;\n");
  await fx.put("once.js", "const oncevalue = 2;\n");
  await fx.put("ignored/kept.js", "const ignoredvalue = 2;\n");
  await fx.put(".env.production", "PLAIN=privatevalue2\n");
  await symlink("../outsidefile.js", join(fx.folder, "linked.js"));
  // Dropping the working rule must not reveal what HEAD ignored.
  await fx.put(".gitignore", "\n");

  const hidden = [
    "once.js",
    "ignored/kept.js",
    ".env.production",
    "linked.js",
    "../outsidefile.js",
    "outsidefile.js",
    "/etc/hosts",
    "missing.js",
  ];
  const out = await fx.run([
    () => [call()],
    (text) => hidden.map((path) => call({ path, cursor: listing(text) })),
    () => [call({ path: "app.js" })],
  ]);
  const list = out.tools[0].text;
  assert.match(list, /^modified "app.js"$/m);
  assert.match(list, /Only this project folder is compared/);
  // The count covers this project alone and never hints at changes outside.
  assert.match(list, /^4 changed paths are excluded/m);
  for (const name of ["once", "ignored/", ".env", "linked", "outside"])
    assert.ok(!list.includes(name), "Listed " + name);
  // Every unavailable path gets one indistinguishable answer.
  const answers = new Set(out.tools.slice(1, 9).map((e) => e.text));
  assert.equal(answers.size, 1);
  assert.match([...answers][0], /not available in the current listing/);
  assert.match(out.tools[9].text, /List the changes first/);
  const output = out.raw.join("");
  for (const value of [
    "outsidevalue",
    "oncevalue",
    "ignoredvalue",
    "privatevalue",
  ])
    assert.ok(!output.includes(value), "Leaked " + value);
});

test("unsupported and incomplete comparisons are explicit and never fall back", async (t) => {
  const fx = await review(t);
  const plain = await fx.run([() => [call()]]);
  assert.match(
    plain.tools[0].text,
    /^Comparison unavailable · .*not in a Git worktree/,
  );

  fx.git("init", "--quiet", "--initial-branch=main");
  await fx.put("first.js", "export const first = 1;\n");
  const empty = await fx.patch("first.js");
  assert.match(empty.tools[0].text, /no commits yet \(missing HEAD\)/);
  assert.match(empty.pages[0], /^1 \+ export const first = 1;$/m);

  await fx.put("image.bin", Buffer.from([1, 0, 2, 3]));
  await fx.put("latin.txt", Buffer.from([0x63, 0xe9, 0x0a]));
  await fx.put("large.txt", "a\n");
  await fx.put("wide.txt", "a\n");
  await fx.put("mode.sh", "echo ok\n");
  await fx.put("lost.txt", "only in HEAD\n");
  fx.git("add", ".");
  fx.git("commit", "-q", "-m", "Base");
  const lost = fx.git("rev-parse", "HEAD:lost.txt").trim();
  await fx.put("image.bin", Buffer.from([1, 0, 2, 4]));
  await fx.put("latin.txt", Buffer.from([0x63, 0xe8, 0x0a]));
  await fx.put("large.txt", "secretless\n".repeat(30000));
  await fx.put("wide.txt", "w".repeat(60000) + "\n");
  await fx.put("lost.txt", "replacement\n");
  await rm(join(fx.folder, ".git/objects", lost.slice(0, 2), lost.slice(2)), {
    force: true,
  });
  execFileSync("chmod", ["+x", join(fx.folder, "mode.sh")]);
  for (const [path, reason] of [
    ["image.bin", /^Patch unavailable · .*binary/],
    ["latin.txt", /^Patch unavailable · .*UTF-8/],
    ["large.txt", /^Patch unavailable · .*256 KiB/],
    ["wide.txt", /^Patch unavailable · .*output limit/],
    ["lost.txt", /^Patch unavailable · .*not in this checkout/],
    ["mode.sh", /mode regular to executable[\s\S]*No combined text difference/],
  ]) {
    const out = await fx.patch(path);
    assert.match(out.tools[1].text, reason);
    assert.equal(out.tools[1].kind, path === "mode.sh" ? "tool" : "tool-error");
    assert.ok(out.bodies.length === 3);
  }
});

test("a reviewed patch never grants or refreshes the right to replace a file", async (t) => {
  const fx = await review(t);
  await dirtyProject(fx);
  const path = "src/guard.js";
  const code = { review: undefined, purpose: "code" };
  await fx.coding();
  await fx.run([() => [call({ path }, "read")]], code);
  const changed = source("  audit(user, 'again');\n");
  await fx.put(path, changed);
  const shown = await fx.patch(path);
  assert.match(shown.pages[0], /audit\(user, 'again'\)/);
  const out = await fx.run(
    [() => [call({ path, content: "replaced\n" }, "write")]],
    code,
  );
  assert.equal(out.tools.at(-1).kind, "tool-error");
  assert.equal(await readFile(join(fx.folder, path), "utf8"), changed);
});

test("Stop, settings, role loss and restart discard a review without resuming it", async (t) => {
  const fx = await review(t);
  await dirtyProject(fx);
  // Settings change after the listing and before the next call is handled.
  const off = await fx.run([
    () => [call()],
    async (text) => {
      await fx.coding({ read: false });
      return [call({ path: "src/guard.js", cursor: listing(text) })];
    },
  ]);
  assert.equal(off.tools[1].kind, "tool-error");
  assert.match(off.tools[1].text, /disabled/);
  assert.ok(!toolNames(off.bodies[2]).includes(TOOL));
  await fx.coding();

  const held = async (token = fx.token) => {
    const count = fx.bodies.length;
    let release;
    const wait = new Promise((done) => (release = done));
    const steps = [
      () => [call()],
      async (text) => {
        await wait;
        return [call({ path: "src/guard.js", cursor: listing(text) })];
      },
    ];
    const { id } = await fx.begin(steps, {}, token);
    await until(() => fx.bodies.length === count + 2);
    return { id, release, count };
  };
  const finish = async ({ id, release, count }) => {
    release();
    const state = await fx.done(id);
    assert.equal(fx.bodies.length, count + 2);
    assert.ok(!JSON.stringify(state).includes("if (!user.admin)"));
    return state;
  };
  const stopped = await held();
  const live = (await fx.call("state", { id: stopped.id })).live;
  await fx.call("abort", { id: stopped.id, target: live.turn });
  await finish(stopped);

  const { token } = await fx.call("invite", { id: 2, role: 3 });
  const guest = await fx.apiCall("", {
    op: "join",
    kind: "invite",
    name: "Guest",
    token,
  });
  const subject = guest.id;
  await fx.call("work", { subject, flag: true });
  const lost = await held(guest.token);
  await fx.call("grant", { id: lost.id, subject, role: 1 });
  await finish(lost);
  const revoked = await held(guest.token);
  await fx.call("work", { subject, flag: false });
  await finish(revoked);

  const interrupted = await held();
  await fx.crash();
  await fx.start();
  const after = await finish(interrupted);
  assert.ok(!after.live?.turn);
  const next = await fx.run([() => [call()]], { review: undefined });
  assert.match(next.tools[0].text, /disabled/);
});

test("every page fits the transcript, whatever the output limit", async (t) => {
  const fx = await review(t);
  fx.git("init", "--quiet", "--initial-branch=main");
  await fx.put(
    "big.js",
    "const wide = '0123456789012345678901234567890';\n".repeat(3000),
  );
  await fx.coding({ maxBytes: 1048576, maxLines: 100000 });
  const out = await fx.patch("big.js");
  assert.ok(out.pages.length >= 3);
  for (const [i, page] of out.pages.entries()) {
    assert.ok(Buffer.byteLength(page) <= 51200);
    assert.equal(out.tools[i + 1].text, page);
  }
});

test("a zeroed index checksum and ignored file modes still allow a patch", async (t) => {
  const fx = await review(t);
  fx.git("init", "--quiet", "--initial-branch=main");
  await fx.put("run.sh", "echo one\n");
  fx.git("add", ".");
  fx.git("commit", "-q", "-m", "Base");
  fx.git("config", "core.filemode", "false");
  fx.git("config", "index.skipHash", "true");
  fx.git("update-index", "--chmod=+x", "run.sh");
  const index = await readFile(join(fx.folder, ".git/index"));
  assert.ok(index.subarray(-20).every((byte) => byte === 0));
  await fx.put("run.sh", "echo two\n");
  const out = await fx.patch("run.sh");
  assert.match(
    out.pages[0],
    /^modified "run.sh" · mode regular to executable$/m,
  );
  assert.match(out.pages[0], /^1 \+ echo two$/m);
});

test("added and deleted files state their mode", async (t) => {
  const fx = await review(t);
  fx.git("init", "--quiet", "--initial-branch=main");
  await fx.put("old.sh", "echo old\n");
  await chmod(join(fx.folder, "old.sh"), 0o755);
  fx.git("add", ".");
  fx.git("commit", "-q", "-m", "Base");
  await rm(join(fx.folder, "old.sh"));
  await fx.put("new.sh", "echo new\n");
  await chmod(join(fx.folder, "new.sh"), 0o755);
  await fx.put("plain.txt", "plain\n");
  for (const [path, line] of [
    ["old.sh", /^deleted "old.sh" · mode executable$/m],
    ["new.sh", /^untracked "new.sh" · mode executable$/m],
    ["plain.txt", /^untracked "plain.txt" · mode regular$/m],
  ])
    assert.match((await fx.patch(path)).pages[0], line);
});

test("submodules stay private and merge conflicts are labelled", async (t) => {
  const fx = await review(t);
  fx.git("init", "--quiet", "--initial-branch=main");
  await fx.put("both.txt", "base\n");
  await fx.put("nested/inner.txt", "innervalue\n");
  fx.git("-C", "nested", "init", "--quiet", "--initial-branch=main");
  fx.git("-C", "nested", "add", ".");
  fx.git("-C", "nested", "commit", "-q", "-m", "Inner");
  fx.git("add", "both.txt", "nested");
  assert.match(fx.git("ls-files", "--stage", "nested"), /^160000 /);
  fx.git("commit", "-q", "-m", "Base");
  fx.git("checkout", "-q", "-b", "side");
  await fx.put("both.txt", "side\n");
  fx.git("commit", "-q", "-am", "Side");
  fx.git("checkout", "-q", "main");
  await fx.put("both.txt", "main\n");
  fx.git("commit", "-q", "-am", "Main");
  assert.throws(() => fx.git("merge", "-q", "side"));
  await fx.put("nested/inner.txt", "innervalue changed\n");
  fx.git("-C", "nested", "commit", "-q", "-am", "Moved");
  fx.git("add", "nested");
  assert.match(fx.git("status", "--porcelain"), /^M. nested$/m);
  const out = await fx.run([
    () => [call()],
    (text) =>
      ["both.txt", "nested", "nested/inner.txt"].map((path) =>
        call({ path, cursor: listing(text) }),
      ),
  ]);
  const texts = out.tools.map((e) => e.text);
  assert.match(texts[0], /^modified, unresolved conflict "both.txt"$/m);
  assert.match(texts[0], /^1 changed path is excluded/m);
  assert.match(texts[1], /^\d+ \+ <<<<<<< HEAD$/m);
  for (const text of texts.slice(2))
    assert.match(text, /not available in the current listing/);
  assert.ok(!out.raw.join("").includes("innervalue"));
});

test("a listing stops at 2000 files and says so", async (t) => {
  const fx = await review(t);
  fx.git("init", "--quiet", "--initial-branch=main");
  await fx.put("many/0.txt", "x\n");
  await Promise.all(
    Array.from({ length: 2001 }, (_, i) =>
      writeFile(join(fx.folder, "many", i + ".txt"), "x\n"),
    ),
  );
  const out = await fx.run([
    () => [call()],
    (text) => [
      call({ cursor: text.match(/^next listing page cursor: (\S+)$/m)?.[1] }),
    ],
  ]);
  for (const e of out.tools) {
    assert.equal(e.kind, "tool");
    assert.match(e.text, /^Incomplete listing\. Only the first 2000/m);
    assert.match(e.text, /^2000 changed files available · showing/m);
  }
  const names = out.tools.map((e) => e.text.match(/^untracked .*$/gm));
  assert.equal(new Set(names.flat()).size, names.flat().length);
});
