import test from "node:test";
import assert from "node:assert/strict";
import { readFile, symlink, writeFile, stat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setup, until, repository } from "./fixture.mjs";

test("Git review compares a mixed worktree with HEAD and shows committed patches", async (t) => {
  const { link, api, folder } = await setup(t);
  const { token: owner } = await api("", {
    op: "join",
    kind: "owner",
    token: link,
  });
  const { token } = await api(owner, { op: "invite", id: 2, role: 3 });
  const { token: guest } = await api("", { op: "join", token, name: "Editor" });
  const review = { op: "changes", id: 2 };
  await api(guest, review, 403);
  await repository(folder);
  const diff = await api(owner, { ...review, text: "note.txt" });
  assert.equal(diff.history[0].subject, "First note");
  assert.equal(diff.files.find((r) => r.path === "note.txt").status, "MM");
  assert.match(diff.patch, /-Old line\n\+New line\n\+Another/);
  const other = await api(owner, { ...review, text: "extra.txt" });
  assert.match(other.patch, /\+Untracked/);
  const commit = await api(owner, {
    ...review,
    name: diff.history[0].oid,
    text: "note.txt",
  });
  assert.match(commit.patch, /\+Old line/);
  assert.equal(
    (await api(owner, { ...review, text: "../data/site.json" })).patch,
    "",
  );
});

test("HTTP sign-in, shared places, edits, permission changes and restart", async (t) => {
  const { link, api, dir, folder, start, stop } = await setup(t);
  await api("", { op: "state" }, 401);
  await api("", { op: "join", kind: "owner", token: link }, 403, {
    Origin: "https://wrong.example",
  });
  const { token: owner } = await api("", {
    op: "join",
    kind: "owner",
    token: link,
  });
  await api("", { op: "join", kind: "owner", token: link }, 410);
  const { token } = await api(owner, { op: "invite", id: 2, role: 1 });
  const { token: guest, id: subject } = await api("", {
    op: "join",
    token,
    name: "Guest",
  });
  await api("", { op: "join", token, name: "Again" }, 410);
  const state = await api(guest, { op: "state", id: 3 });
  assert.deepEqual(
    state.rows.map((r) => r.id),
    [2, 3],
  );
  assert.equal(state.folder, "");
  assert(!JSON.stringify(state).includes(folder));
  await api(guest, { op: "grant", subject, id: 2, role: 4 }, 403);
  await api(guest, { op: "edit", id: 3, version: 1, text: "new" }, 403);
  await api(owner, { op: "grant", subject, id: 2, role: 3 });
  await api(guest, {
    op: "edit",
    id: 3,
    version: 1,
    text: "Shared **note** <script>bad()</script>",
  });
  await api(owner, { op: "edit", id: 3, version: 1, text: "lost" }, 409);
  const changed = await api(owner, { op: "state", id: 3 });
  assert.match(changed.html, /<strong>note<\/strong>/);
  assert(!changed.html.includes("<script>"));
  await api(guest, { op: "files", id: 2 }, 403);
  await api(guest, { op: "prompt", id: 2, text: "hello" }, 403);
  await symlink(dir, join(folder, "outside"));
  await api(owner, { op: "files", id: 2, text: "outside/site.json" }, 403);
  await api(owner, { op: "files", id: 2, text: "../data/site.json" }, 403);
  assert(!(await readFile(join(dir, "site.json"), "utf8")).includes(guest));
  await stop();
  await start();
  assert.equal((await api(guest, { op: "state", id: 3 })).text, changed.text);
  await api(owner, { op: "grant", id: 2, role: 0, subject });
  assert.equal((await api(guest, { op: "state", id: 3 })).rows.length, 0);
  assert.deepEqual(await api(guest, { op: "search", text: "Shared" }), []);
  await api(owner, { op: "block", subject, flag: true });
  await api(guest, { op: "state" }, 401);
});

test("Blood agent lists models, writes a file, resumes after restart, streams and aborts in a clean environment", async (t) => {
  const { link, api, folder, requests, start, stop } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const call = (op, opts = {}) => api(token, { op, ...opts });
  await call("models");
  const ready = await until(async () => {
    const r = await call("state");
    return !r.loading && r;
  });
  assert.deepEqual(ready.models, ["localtest/test-model"], ready.modelError);
  const { id } = await call("prompt", {
    id: 2,
    text: "write test",
    model: "localtest/test-model",
  });
  const done = () =>
    until(async () => {
      const r = await call("state", { id });
      return !r.rows.find((row) => row.id === id).running && r;
    });
  const first = await done();
  assert.equal(first.events.at(-1).name, "Bloodwaffle");
  assert.match(requests[0][0].content, /^You are Bloodwaffle,/);
  assert.equal(
    first.events.at(-1).text,
    "Hello **from Bloodwaffle**.",
    JSON.stringify(first.events).slice(0, 1000),
  );
  assert.equal(
    await readFile(join(folder, "proof.txt"), "utf8"),
    "Bloodwaffle wrote this file.\n",
  );
  assert(first.events.some((e) => e.kind === "tool" && e.name === "write"));
  assert.match(requests[1].at(-1).content, /bytes to proof\.txt$/);
  assert(!JSON.stringify(requests).includes(folder));
  await stop();
  await start();
  await call("prompt", { id, text: "continue this" });
  await done();
  assert(
    JSON.stringify(requests.at(-1)).includes("write test"),
    "previous prompt must reach the model on resume",
  );
  await call("prompt", { id, text: "wait here" });
  await until(
    async () => (await call("state", { id })).live.partial === "Hello ",
  );
  await call("abort", { id });
  assert.equal((await done()).events.at(-1).kind, "notice");
});

test("PTY is scoped to a person and closes on machine revocation", async (t) => {
  const { link, api } = await setup(t);
  const { token: owner } = await api("", {
    op: "join",
    kind: "owner",
    token: link,
  });
  const { token } = await api(owner, { op: "invite", id: 2, role: 2 });
  const { token: guest, id: subject } = await api("", {
    op: "join",
    token,
    name: "Dev",
  });
  await api(guest, { op: "term-open", id: 2 }, 403);
  await api(owner, { op: "work", subject, flag: true });
  const { token: key } = await api(guest, { op: "term-open", id: 2 });
  const read = { op: "term", id: 2, subject: 80, version: 24, token: key };
  await api(owner, read, 404);
  let out = "";
  let text =
    "printf 'answer=%d,provider=%s\\n' $((23+19)) \"${BW_TEST_PROVIDER_KEY-unset}\"\r";
  await until(async () => {
    const r = await api(guest, { ...read, text });
    text = "";
    out += Buffer.from(r.data, "base64").toString();
    return out.includes("answer=42,provider=");
  });
  assert.match(out, /answer=42,provider=unset/);
  assert(!out.includes("disposable-server-only"));
  await api(owner, { op: "work", subject, flag: false });
  await api(guest, read, 403);
});

test("sign-in links pair only the right account, can be withdrawn and expire on sign-out", async (t) => {
  const { api, link } = await setup(t);
  const { token: owner } = await api("", {
    op: "join",
    kind: "owner",
    token: link,
  });
  const { token } = await api(owner, { op: "invite", id: 3, role: 1 });
  const {
    token: guest,
    id: subject,
    destination,
  } = await api("", { op: "join", token, name: "Guest" });
  assert.equal(destination, 3);
  await api(guest, { op: "pair", subject: 1 }, 403);
  const denied = await api(guest, { op: "pair", subject });
  await api(guest, { op: "revoke", id: denied.id });
  await api("", { op: "join", kind: "login", token: denied.token }, 410);
  const pair = await api(guest, { op: "pair", subject });
  const newDevice = {
    op: "join",
    kind: "login",
    token: pair.token,
    text: "My phone",
  };
  await api("", { ...newDevice, kind: "invite" }, 400);
  const { token: phone, id } = await api("", newDevice);
  assert.equal(id, subject);
  await api("", newDevice, 410);
  const list = await api(guest, { op: "devices" });
  assert.equal(list.length, 2);
  assert(!JSON.stringify(list).includes(phone));
  assert(list.every((d) => !Object.hasOwn(d, "digest")));
  assert.equal(list.find((d) => !d.current).name, "My phone");
  const thief = await api(guest, {
    op: "revoke",
    id: (await api(owner, { op: "devices" }))[0].id,
  });
  assert.equal(thief.token, "");
  await api(owner, { op: "state" });
  await api(guest, { op: "revoke", id: list.find((d) => !d.current).id });
  await api(phone, { op: "state" }, 401);
  const outstanding = await api(owner, { op: "pair", subject });
  await api(guest, { op: "logoutAll" });
  await api(guest, { op: "state" }, 401);
  await api("", { op: "join", kind: "login", token: outstanding.token }, 410);
});

test("project transfers never overwrite, and the agent gets authorized documents, files and images", async (t) => {
  const { api, link, folder, requests } = await setup(t);
  const { token: owner } = await api("", {
    op: "join",
    kind: "owner",
    token: link,
  });
  const { token } = await api(owner, { op: "invite", id: 2, role: 2 });
  const { token: guest, id: subject } = await api("", {
    op: "join",
    token,
    name: "Guest",
  });
  const encode = (text) => Buffer.from(text).toString("base64");
  const photo =
    "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVQI12P8z8DwnwEJMDGgAcICAIPRAgYt167zAAAAAElFTkSuQmCC";
  const upload = {
    op: "upload",
    name: "scratch.txt",
    id: 2,
    text: encode("The answer is 42."),
  };
  await api(guest, upload, 403);
  await api(owner, { ...upload, name: "../outside" }, 400);
  await api(owner, upload);
  await api(owner, { ...upload, text: encode("oops") }, 409);
  assert.equal(
    await readFile(join(folder, upload.name), "utf8"),
    "The answer is 42.",
  );
  assert.equal(
    (await api(owner, { op: "download", id: 2, folder: upload.name })).data,
    upload.text,
  );
  const { id: doc } = await api(owner, {
    op: "create",
    kind: "document",
    id: 1,
    name: "Private",
    text: "Secret",
  });
  await api(owner, { op: "work", subject, flag: true });
  await api(
    guest,
    { op: "prompt", id: 2, text: "test", files: [{ document: doc }] },
    404,
  );
  await api(
    owner,
    {
      op: "prompt",
      id: 2,
      text: "test",
      files: [{ path: "../data/site.json" }],
    },
    403,
  );
  const { id } = await api(owner, {
    op: "prompt",
    id: 2,
    text: "check",
    files: [
      { document: 3 },
      { path: upload.name },
      { name: "memo.md", data: encode("Memo body") },
      { name: "pixel.png", data: photo },
    ],
  });
  const r = await until(async () => {
    const s = await api(owner, { op: "state", id });
    return !s.rows.find((r) => r.id === id).running && s;
  });
  assert.equal(r.events.at(-1).kind, "assistant", r.events.at(-1).text);
  assert.match(r.events.find((e) => e.kind === "prompt").detail, /scratch.txt/);
  await api(owner, { op: "work", subject, flag: false });
  const shared = await api(guest, { op: "state", id });
  assert.equal(shared.events.find((e) => e.kind === "prompt").text, "check");
  assert.doesNotMatch(
    JSON.stringify(shared),
    /scratch\.txt|memo\.md|pixel\.png/,
  );
  const messages = JSON.stringify(requests);
  for (const text of [
    "Welcome to Bloodwaffle",
    "The answer is 42.",
    "Memo body",
    "data:image/png;base64,",
  ])
    assert(
      messages.includes(text),
      "The model should receive " + text + "\n" + messages.slice(-480),
    );
});

test("CLI finds trusted assets from another working directory, serializes starts, issues proxy links and stops", async (t) => {
  const { base, cli, link, start, api } = await setup(t, {
    quiet: true,
    host: "workspace.example.org",
  });
  assert.match(await (await fetch(base + "/")).text(), /Bloodwaffle/);
  assert(cli("status").includes(base));
  assert.throws(() => cli("server", "--port", "18783"), /already owns/);
  assert.throws(
    () => cli("login", "--public-host", "other.example.org"),
    /not configured/,
  );
  const external = new URL(
    cli("login", "--public-host", "workspace.example.org"),
  );
  assert.equal(external.origin, "https://workspace.example.org");
  await api("", { op: "join", kind: "owner", token: link }, 410);
  const { token } = await api("", {
    op: "join",
    kind: "owner",
    token: external.hash.split("=")[1],
  });
  assert.equal((await api(token, { op: "state" })).publicHost, external.host);
  const stale = cli("login").split("#owner=")[1];
  cli("stop");
  await until(() => {
    try {
      cli("status");
      return false;
    } catch {
      return true;
    }
  });
  await start();
  await api("", { op: "join", kind: "owner", token: stale }, 410);
});

async function agent(t, options) {
  const fixture = await setup(t, options);
  const { api, link } = fixture;
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const call = (op, opts = {}) => api(token, { op, ...opts });
  const done = (id) =>
    until(async () => {
      const s = await call("state", { id });
      return !s.rows.find((r) => r.id === id)?.running && s;
    });
  return { ...fixture, call, token, done };
}

test("coding tools read a line range, preserve modes and CRLF on edit, reject a partial batch and block outside reads", async (t) => {
  const specs = [];
  const path = "script.sh";
  const { folder, dir, requests, call, done } = await agent(t, {
    respond: (body, turn) => {
      specs.push(body.tools.map((t) => t.function.name));
      if (turn === 1)
        return {
          calls: [{ name: "read", args: { path, offset: 2, limit: 1 } }],
        };
      if (turn === 2)
        return {
          calls: [
            {
              name: "edit",
              args: {
                path,
                edits: [
                  { oldText: "beta", newText: "two" },
                  { oldText: "alpha", newText: "one" },
                ],
              },
            },
          ],
        };
      if (turn === 3)
        return {
          calls: [
            {
              name: "edit",
              args: {
                path,
                edits: [
                  { oldText: "one", newText: "wrong" },
                  { oldText: "missing", newText: "bad" },
                ],
              },
            },
            { name: "read", args: { path: "leak/site.json" } },
          ],
        };
    },
  });
  await writeFile(join(folder, path), "alpha\r\nbeta\r\ngamma\r\n", {
    mode: 0o755,
  });
  await symlink(dir, join(folder, "leak"));
  const { id } = await call("prompt", { id: 2, text: "Update the script" });
  const result = await done(id);
  assert.equal(requests.length, 4);
  assert(specs[0].includes("read") && specs[0].includes("edit"));
  assert.equal(requests[1].at(-1).content.trim(), "beta");
  assert.equal(requests[1].at(-1).tool_call_id, "call_1_0");
  assert.equal(requests[2].at(-1).content, "Edited script.sh");
  assert(!JSON.stringify(requests).includes(folder));
  assert.equal(
    await readFile(join(folder, path), "utf8"),
    "one\r\ntwo\r\ngamma\r\n",
  );
  assert(
    (await stat(join(folder, path))).mode & 0o100,
    "executable bit must survive a replacement",
  );
  assert.deepEqual(
    result.events.filter((e) => e.kind.startsWith("tool")).map((e) => e.kind),
    ["tool", "tool", "tool-error", "tool-error"],
  );
  assert(!JSON.stringify(requests).includes('"logins"'));
});

test("bash returns output, reports nonzero exits and cancels a process group without blocking another session", async (t) => {
  const commands = [
    "printf 'live output\\n'; sleep 1; printf 'finished\\n'",
    "echo problem >&2; exit 7",
    "echo wait; sleep 20; touch unexpected",
  ];
  const { call, done, requests, folder } = await agent(t, {
    respond: ({ messages }) => {
      const m = messages.at(-1);
      if (m.role === "user" && m.content === "shell")
        return {
          calls: commands.map((command) => ({
            name: "bash",
            args: { command },
          })),
        };
    },
  });
  const { id } = await call("prompt", { id: 2, text: "shell" });
  await until(async () => {
    const s = await call("state", { id });
    return (
      s.live.progress.includes("live output") ||
      !s.rows.find((r) => r.id === id).running
    );
  });
  const { id: side } = await call("prompt", { id: 2, text: "other" });
  assert.equal((await done(side)).events.at(-1).kind, "assistant");
  const active = await until(async () => {
    const s = await call("state", { id });
    return (
      (s.live.progress.includes("wait") ||
        !s.rows.find((r) => r.id === id).running) &&
      s
    );
  });
  assert.equal(active.live.tool, "bash");
  const tools = active.events.filter((e) => e.kind.startsWith("tool"));
  assert.equal(tools.length, 2);
  assert.match(tools[0].text, /finished/);
  assert.equal(tools[1].kind, "tool-error");
  assert.match(tools[1].text, /problem.*7/s);
  await call("abort", { id });
  assert.equal((await done(id)).events.at(-1).kind, "notice");
  await call("prompt", { id, text: "What happened?" });
  await done(id);
  assert.match(JSON.stringify(requests.at(-1)), /Interrupted/);
  await assert.rejects(stat(join(folder, "unexpected")), { code: "ENOENT" });
});

test("coding switches inherit, can be overridden, and are rechecked before a confirmed write", async (t) => {
  const offered = [];
  const { api, token, call, folder, done } = await agent(t, {
    respond: ({ messages, tools = [] }) => {
      if (messages.at(-1).role === "user") {
        offered.push(tools.map((t) => t.function.name));
        return {
          calls: [
            {
              name: "write",
              args: { path: "approved.txt", content: "accepted" },
            },
          ],
        };
      }
    },
  });
  const root = { own: true, bash: false, edit: false, confirm: true };
  await call("coding", { id: 1, coding: root });
  const invite = await call("invite", { id: 2, role: 4 });
  const { token: admin } = await api("", {
    op: "join",
    token: invite.token,
    name: "Admin",
  });
  await api(admin, { op: "coding", id: 2, coding: { own: true } }, 403);
  const { id } = await call("prompt", { id: 2, text: "create approved" });
  const pending = () =>
    until(async () => {
      const s = await call("state", { id });
      return (
        s.live.dialogs[0] ||
        (!s.rows.find((r) => r.id === id).running && { failed: true })
      );
    });
  const prompt = await pending();
  assert.match(prompt.message, /approved.txt/);
  assert.deepEqual(offered[0].sort(), ["read", "write"]);
  await assert.rejects(stat(join(folder, "approved.txt")), { code: "ENOENT" });
  await api(admin, { op: "dialog", id, name: prompt.id, flag: true }, 403);
  await api(token, { op: "dialog", id, name: "wrong", flag: true }, 404);
  await call("coding", { id: 2, coding: { own: true, write: false } });
  const denied = await done(id);
  assert(denied.events.some((e) => e.kind === "tool-error"));
  await assert.rejects(stat(join(folder, "approved.txt")), { code: "ENOENT" });
  await call("coding", { id: 2, coding: { own: false } });
  await call("prompt", { id, text: "try once more" });
  await call("dialog", { id, name: (await pending()).id, flag: true });
  await done(id);
  assert.equal(
    await readFile(join(folder, "approved.txt"), "utf8"),
    "accepted",
  );
});

async function pendingWrite(t) {
  const fixture = await agent(t);
  const { call } = fixture;
  await call("coding", { id: 2, coding: { own: true, confirm: true } });
  const { id } = await call("prompt", { id: 2, text: "write test" });
  const dialog = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  assert.equal(dialog.title, "Allow write?");
  return { ...fixture, id, dialog };
}

test("turning off future confirmations leaves an existing write pending", async (t) => {
  const { call, done, id, dialog, folder } = await pendingWrite(t);
  await call("coding", { id: 2, coding: { own: true, confirm: false } });
  // Let the worker advance while a second session completes.
  const other = await call("prompt", { id: 2, text: "Hello" });
  await done(other.id);
  const state = await call("state", { id });
  assert.deepEqual(state.live.dialogs, [dialog]);
  await assert.rejects(stat(join(folder, "proof.txt")), { code: "ENOENT" });
  await call("dialog", { id, name: dialog.id, flag: false });
  const result = await done(id);
  assert(result.events.some((e) => e.kind === "tool-error"));
  await assert.rejects(stat(join(folder, "proof.txt")), { code: "ENOENT" });
});

test("a running session cannot be redirected to a different project folder", async (t) => {
  const { api, token, call, done, id, dialog, folder } = await pendingWrite(t);
  const next = join(folder, "..", "alternate");
  await mkdir(next);
  const changeFolder = { op: "defaults", id: 2, folder: next };
  await api(token, changeFolder, 409);
  const sibling = await call("create", {
    id: 2,
    kind: "project",
    name: "Other",
  });
  await api(token, { ...changeFolder, id: sibling.id });
  await call("defaults", { id: 2, folder, text: "Keep changes focused." });
  await call("dialog", { id, name: dialog.id, flag: true });
  await done(id);
  assert.match(
    await readFile(join(folder, "proof.txt"), "utf8"),
    /Bloodwaffle/,
  );
  await assert.rejects(stat(join(next, "proof.txt")), { code: "ENOENT" });
  await api(token, changeFolder);
  assert((await call("state", { id })).folder.endsWith("/alternate"));
});

test("owner sets up a provider on a blank install without revealing keys to the UI or transcript", async (t) => {
  let auth;
  const { api, dir, call, done, providerBase, start, stop } = await agent(t, {
    blank: true,
    respond: (body, n, req) => {
      auth = req.headers.authorization;
    },
  });
  const { token } = await call("invite", { id: 2, role: 4 });
  const { token: guest } = await api("", { op: "join", token, name: "Guest" });
  const key = "private-fixture-key";
  const provider = {
    op: "add-provider",
    kind: "openai-completions",
    name: "lab",
    model: "coder,other",
    folder: providerBase,
    text: key,
  };
  assert.deepEqual((await call("state")).models, []);
  await api(guest, provider, 403);
  await api(guest, { op: "providers" }, 403);
  await assert.rejects(
    call("add-provider", { ...provider, folder: "http://other.test" }),
    /HTTPS/,
  );
  await call("add-provider", provider);
  assert.deepEqual((await call("state")).models, ["lab/coder", "lab/other"]);
  assert(!JSON.stringify(await call("providers")).includes(key));
  assert.equal((await stat(join(dir, "providers.json"))).mode & 0o077, 0);
  await stop();
  await start();
  const { id } = await call("prompt", { id: 2, text: "hello" });
  const state = await done(id);
  assert.equal(state.events.at(-1).kind, "assistant");
  assert.equal(auth, "Bearer " + key);
  assert(!JSON.stringify(state).includes(key));
  assert(!(await readFile(join(dir, "site.json"), "utf8")).includes(key));
  await call("remove-provider", { name: "lab" });
  assert.deepEqual((await call("state")).models, []);
});

test("Responses streams a function call once and sends its output back with the correct call ID", async (t) => {
  const seen = [];
  const { call, providerBase, done, folder } = await agent(t, {
    blank: true,
    onModel: ({ req, res, body, turn }) => {
      seen.push({ url: req.url, body });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      function event(type, data = {}) {
        res.write(
          "event: " +
            type +
            "\ndata: " +
            JSON.stringify({ type, ...data }) +
            "\n\n",
        );
      }
      const item = {
        type: "function_call",
        id: "fc_1",
        call_id: "c1",
        name: "write",
        arguments: JSON.stringify({ path: "response.md", content: "Yes" }),
      };
      if (turn === 1) {
        event("response.output_item.added", {
          output_index: 1,
          item: { ...item, arguments: "" },
        });
        event("response.function_call_arguments.delta", {
          output_index: 1,
          delta: item.arguments,
        });
        event("response.output_item.done", { output_index: 1, item });
      } else {
        event("response.output_text.delta", { delta: "Written" });
        event("response.output_text.delta", { delta: "." });
      }
      event("response.completed", {
        response: { status: "completed", output: turn === 1 ? [item] : [] },
      });
      res.end();
    },
  });
  await call("add-provider", {
    name: "lab",
    kind: "openai-responses",
    model: "coder",
    folder: providerBase,
    flag: true,
  });
  const { id } = await call("prompt", {
    id: 2,
    text: "Use responses",
    thinking: "high",
  });
  const r = await done(id);
  assert.equal(r.events.at(-1).text, "Written.");
  assert.equal(seen.length, 2);
  assert.equal(seen[0].url, "/v1/responses");
  assert.equal(seen[0].body.store, false);
  assert.equal(seen[0].body.reasoning.effort, "high");
  assert(
    seen[0].body.tools.some((t) => t.type === "function" && t.name === "write"),
  );
  assert.equal(
    seen[1].body.input.filter((i) => i.type === "function_call").length,
    1,
  );
  assert.equal(seen[1].body.input.at(-1).type, "function_call_output");
  assert.equal(seen[1].body.input.at(-1).call_id, "c1");
  assert.equal(await readFile(join(folder, "response.md"), "utf8"), "Yes");
});

test("Anthropic Messages combines parallel tool results and streams text after image and tool inputs", async (t) => {
  const seen = [];
  const { call, providerBase, done, folder } = await agent(t, {
    blank: true,
    onModel: ({ req, res, body, turn }) => {
      seen.push({ url: req.url, headers: req.headers, body });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const event = (type, data = {}) =>
        res.write(
          "event: " +
            type +
            "\ndata: " +
            JSON.stringify({ type, ...data }) +
            "\n\n",
        );
      event("message_start", { message: { role: "assistant", content: [] } });
      if (turn === 1) {
        for (const index of [0, 1]) {
          event("content_block_start", {
            index,
            content_block: {
              type: "tool_use",
              name: "read",
              id: "toolu_" + index,
              input: {},
            },
          });
          for (const part of ['{"path":"file', index + '.txt"}'])
            event("content_block_delta", {
              index,
              delta: { type: "input_json_delta", partial_json: part },
            });
          event("content_block_stop", { index });
        }
      } else {
        event("content_block_start", {
          index: 0,
          content_block: { type: "text", text: "" },
        });
        event("content_block_delta", {
          index: 0,
          delta: { type: "text_delta", text: "Both read." },
        });
        event("content_block_stop", { index: 0 });
      }
      event("message_delta", {
        delta: { stop_reason: turn === 1 ? "tool_use" : "end_turn" },
      });
      event("message_stop");
      res.end();
    },
  });
  for (const i of [0, 1])
    await writeFile(join(folder, "file" + i + ".txt"), "value" + i);
  await call("add-provider", {
    name: "lab",
    kind: "anthropic-messages",
    model: "coder",
    text: "test-only",
    folder: providerBase,
  });
  const { id } = await call("prompt", {
    id: 2,
    text: "Read both",
    files: [
      {
        name: "test.png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVQI12P8z8DwnwEJMDGgAcICAIPRAgYt167zAAAAAElFTkSuQmCC",
      },
    ],
  });
  const s = await done(id);
  assert.equal(s.events.at(-1).text, "Both read.");
  assert.equal(seen[0].url, "/v1/messages");
  assert.equal(seen[0].headers["x-api-key"], "test-only");
  assert(seen[0].body.tools.some((t) => t.name === "read" && t.input_schema));
  assert(
    seen[0].body.messages[0].content.some(
      (c) => c.type === "image" && c.source.media_type === "image/png",
    ),
  );
  const last = seen[1].body.messages.at(-1);
  assert.equal(last.role, "user");
  assert.deepEqual(
    last.content.map((c) => [c.type, c.tool_use_id, c.content]),
    [
      ["tool_result", "toolu_0", "value0"],
      ["tool_result", "toolu_1", "value1"],
    ],
  );
});

test("project trust loads only that folder's instructions, skills and parameterized templates", async (t) => {
  const { api, token, call, done, requests, folder } = await agent(t);
  await mkdir(join(folder, ".agents/skills/check"), { recursive: true });
  await mkdir(join(folder, ".bloodwaffle/prompts"), { recursive: true });
  await writeFile(join(folder, "AGENTS.md"), "Prefer local fixtures.");
  await writeFile(join(folder, "../AGENTS.md"), "Untrusted parent file.");
  await writeFile(
    join(folder, ".agents/skills/check/SKILL.md"),
    "---\nname: check\ndescription: Inspect changes\n---\nRun the regression suite.",
  );
  await writeFile(
    join(folder, ".bloodwaffle/prompts/review.md"),
    "---\ndescription: Review files\n---\nReview $1. Notes $@.",
  );
  const { id } = await call("prompt", { id: 2, text: "/review plan @check" });
  await done(id);
  assert(!JSON.stringify(requests.at(-1)).includes("Prefer local fixtures"));
  assert(JSON.stringify(requests.at(-1)).includes("/review plan @check"));
  const enable = {
    op: "defaults",
    id: 2,
    folder,
    text: "Test the app.",
    flag: true,
  };
  const { token: invite } = await call("invite", { id: 2, role: 4 });
  const { token: guest } = await api("", {
    op: "join",
    token: invite,
    name: "Guest",
  });
  await api(guest, enable, 400);
  await api(token, enable);
  const { id: trusted } = await call("prompt", {
    id: 2,
    text: "/review plan @check",
  });
  await done(trusted);
  const messages = requests.at(-1);
  assert(messages[0].content.includes("Prefer local fixtures."));
  assert(messages[0].content.includes("Test the app."));
  assert(messages[0].content.includes("Inspect changes"));
  assert(!messages[0].content.includes("Untrusted parent file."));
  assert(messages[1].content.includes("Review plan. Notes plan @check."));
  assert(messages[1].content.includes("Run the regression suite."));
  const options = await call("suggestions", { id: trusted });
  assert.deepEqual(options.map((s) => s.name).sort(), ["check", "review"]);
  assert(!JSON.stringify(options).includes("Run the regression suite."));
  await api(guest, { op: "suggestions", id: trusted }, 403);
});
