import test from "node:test";
import { createServer } from "node:net";
import { request } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  readFile,
  realpath,
  symlink,
  writeFile,
  stat,
  unlink,
  mkdir,
  rename,
  link as hardlink,
} from "node:fs/promises";
import { join } from "node:path";
import { agent, setup, until, repository } from "./fixture.mjs";
import { contracts } from "./request-contract.mjs";

test("the server ships the reviewed request builders as an explicit script", async (t) => {
  const { base } = await setup(t);
  const response = await fetch(base + "/requests.js");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/javascript/);
  assert.equal(
    await response.text(),
    await readFile(new URL("../web/requests.js", import.meta.url), "utf8"),
  );
  assert.equal((await fetch(base + "/request-contract.json")).status, 404);
});

test("the server ships the browser review module", async (t) => {
  const { base } = await setup(t);
  const response = await fetch(base + "/review.js");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/javascript/);
  assert.equal(
    await response.text(),
    await readFile(new URL("../web/review.js", import.meta.url), "utf8"),
  );
});

test("the web app serves each hinted icon at its intended size", async (t) => {
  const { base } = await setup(t);
  const computer = await fetch(base + "/computer.svg");
  assert.equal(computer.status, 200);
  assert.equal(computer.headers.get("content-type"), "image/svg+xml");
  // Three 32 × 24 scenes, one row per appearance.
  assert.match(await computer.text(), /viewBox="0 0 96 48"/);
  const manifest = await (await fetch(base + "/manifest.webmanifest")).json();
  assert.deepEqual(
    manifest.icons.map((icon) => icon.src),
    ["/waffle-24.svg", "/icon.svg"],
  );
  for (const [file, side] of [
    ["icon.svg", 16],
    ["waffle-20.svg", 20],
    ["waffle-24.svg", 24],
  ]) {
    const response = await fetch(base + "/" + file);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/svg+xml");
    assert.ok(
      (await response.text()).includes(`viewBox="0 0 ${side} ${side}"`),
    );
  }
});

test("browser request contract matches shared fixtures and the live API", async (t) => {
  const { promptRequest, approvalRequest, turnRequest, accessRequest } =
    await import("../web/requests.js");
  await contracts(t, (inputs) =>
    inputs.map(({ op, stamp, ...body }) => {
      try {
        if (op === "prompt" || op === "plan") return promptRequest(op, body);
        if (op === "approve" || op === "approve-plan")
          return approvalRequest(body.approval, body.subject);
        if (
          ["abort", "dialog", "follow_up", "steer", "revoke_repeat"].includes(
            op,
          )
        )
          return turnRequest(op, body);
        return accessRequest(op, body, stamp);
      } catch (error) {
        if (error instanceof RangeError) return null;
        throw error;
      }
    }),
  );
});

test("reviewing an adjacent document preserves presence and the authorized projection", async (t) => {
  const { call, api } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Discussion",
  });
  const doc = await call("create", {
    id,
    kind: "document",
    name: "Review",
    text: "A short plan.",
  });
  const before = await call("state", { id, name: "reader" });
  const review = await call("state", {
    id: doc.id,
    kind: "review",
    name: "reader",
  });
  assert.equal(review.text, "A short plan.");
  assert.match(review.html, /A short plan/);
  const native = await call("state", { id: doc.id, kind: "native-review" });
  assert.equal(native.text, review.text);
  assert.equal(native.html, "");
  assert.equal(native.revision, before.revision);
  assert.equal(review.revision, before.revision);
  assert.ok(!review.online.some((p) => p.frame === "reader"));
  const after = await call("state", { id, name: "reader" });
  assert.deepEqual(after.online, before.online);
  const invite = await call("invite", { id: 3, role: 1 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Visitor",
  });
  const denied = await api(guest.token, {
    op: "state",
    id: doc.id,
    kind: "review",
  });
  assert.equal(denied.selected, 0);
  assert.equal(denied.text, "");
});

test("operational events are opt-in", async (t) => {
  const { dir, call, stop } = await agent(t);
  await call("logoutAll");
  await stop();
  await assert.rejects(stat(join(dir, "operations.json")), { code: "ENOENT" });
});

test("operational events keep private access changes, approval decisions and failed saves across restart", async (t) => {
  const started = Date.now();
  const { dir, folder, token, link, call, api, stop, start, done } =
    await agent(t, {
      operationalEvents: true,
      respond: ({ messages }) =>
        messages.at(-1).role === "user"
          ? {
              calls: [
                {
                  name: "write",
                  args: {
                    path: "sensitive.txt",
                    content: "private file contents",
                  },
                },
              ],
            }
          : { text: "Complete." },
    });
  const path = join(dir, "operations.json");
  const invitation = await call("invite", { id: 2, role: 1 });
  const guest = await api("", {
    op: "join",
    token: invitation.token,
    name: "Sensitive person",
  });
  await call("grant", { id: 2, subject: guest.id, role: 3 });
  await call("work", { subject: guest.id, flag: true });
  await call("work", { subject: guest.id, flag: false });
  const pair = await call("pair", { subject: 1 });
  const phone = await api("", { op: "join", token: pair.token, kind: "login" });
  const device = (await call("devices")).find((d) => !d.current);
  await call("revoke", { id: device.id });
  await api(phone.token, { op: "state" }, 401);
  await call("coding", { id: 1, coding: { own: true, confirm: true } });
  for (const flag of [false, true]) {
    const { id } = await call("prompt", {
      id: 2,
      text: "private prompt and command: echo sensitive",
    });
    const dialog = await until(
      async () => (await call("state", { id })).live.dialogs[0],
    );
    await call("dialog", { id, name: dialog.id, flag });
    await done(id);
  }
  assert.equal(
    await readFile(join(folder, "sensitive.txt"), "utf8"),
    "private file contents",
  );
  const site = join(dir, "site.json");
  await rename(site, site + ".saved");
  await mkdir(site);
  await api(token, { op: "grant", id: 2, subject: guest.id, role: 0 }, 503);
  await rename(site, site + ".blocked");
  await rename(site + ".saved", site);
  await stop();
  await start();
  assert.equal((await api(guest.token, { op: "state", id: 2 })).selected, 2);
  const raw = await readFile(path, "utf8");
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const entries = JSON.parse(raw);
  assert.deepEqual(
    entries.map(({ actor, operation, outcome }) => [actor, operation, outcome]),
    [
      [0, "startup", "ready"],
      [1, "join", "committed"],
      [1, "invite", "committed"],
      [guest.id, "join", "committed"],
      [1, "grant", "committed"],
      [1, "enable-work", "committed"],
      [1, "disable-work", "committed"],
      [1, "pair", "committed"],
      [1, "join", "committed"],
      [1, "revoke", "committed"],
      [1, "coding", "committed"],
      [1, "tool-approval", "declined"],
      [1, "tool-approval", "approved"],
      [1, "save", "failed"],
      [0, "startup", "ready"],
    ],
  );
  assert.equal(entries[4].subject, guest.id);
  assert.equal(entries[4].target, 2);
  assert.equal(entries[9].target, device.id);
  for (const item of entries) {
    assert.ok(item.time >= started - 1000 && item.time <= Date.now() + 1000);
    assert.deepEqual(Object.keys(item).sort(), [
      "actor",
      "operation",
      "outcome",
      "subject",
      "target",
      "time",
    ]);
  }
  for (const secret of [
    dir,
    folder,
    token,
    link,
    invitation.token,
    guest.token,
    pair.token,
    phone.token,
    "local-only",
    "Sensitive person",
    "private prompt",
    "echo sensitive",
    "sensitive.txt",
    "private file contents",
  ]) {
    assert(!raw.includes(secret));
  }
});

test("operational event failures cannot block a commit or shutdown cleanup", async (t) => {
  const { dir, folder, call, stop, start, api, token } = await agent(t, {
    operationalEvents: true,
  });
  const path = join(dir, "operations.json");
  const original = join(folder, "unrelated");
  await rename(path, original);
  const initial = await readFile(original);
  await symlink(original, path);
  await call("logoutAll");
  await stop();
  await assert.rejects(stat(join(dir, "server.json")), { code: "ENOENT" });
  await start();
  await api(token, { op: "state" }, 401);
  assert.deepEqual(await readFile(original), initial);
});

test("operational events report a failed snapshot load without copying diagnostics", async (t) => {
  const { dir, stop, probeStartup } = await setup(t, {
    operationalEvents: true,
  });
  await stop();
  await writeFile(join(dir, "site.json"), "invalid private site body");
  await assert.rejects(probeStartup(), /site|snapshot/i);
  const raw = await readFile(join(dir, "operations.json"), "utf8");
  assert.deepEqual(
    JSON.parse(raw).map(({ operation, outcome }) => [operation, outcome]),
    [
      ["startup", "ready"],
      ["startup", "failed"],
    ],
  );
  assert(!raw.includes("private site body") && !raw.includes(dir));
});

test("Git review compares a mixed worktree with HEAD and shows committed patches", async (t) => {
  const { link, api, folder } = await setup(t);
  const { token: owner } = await api("", {
    op: "join",
    kind: "owner",
    token: link,
  });
  const { token } = await api(owner, { op: "invite", id: 2, role: 3 });
  const { token: guest, id: subject } = await api("", {
    op: "join",
    token,
    name: "Editor",
  });
  const review = { op: "changes", id: 2 };
  await api(guest, review, 403);
  await repository(folder);
  await api(owner, { op: "work", subject, flag: true });
  assert.equal((await api(guest, review)).repository.root, "");
  await api(
    guest,
    { ...review, folder: await realpath(folder), kind: "local" },
    403,
  );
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

test("only complete working-tree reviews certify an empty checkout", async (t) => {
  const { call, folder } = await agent(t);
  const git = await repository(folder);
  git("reset", "--hard", "HEAD");
  await unlink(join(folder, "extra.txt"));
  const review = () => call("changes", { id: 2 });
  const clean = await review();
  assert.deepEqual(clean.files, []);
  assert.equal(clean.statusComplete, true);
  assert.equal(clean.repository.root, "");
  const commit = await call("changes", { id: 2, name: clean.history[0].oid });
  assert.equal(commit.statusComplete, false);
  await writeFile(join(folder, ".env"), "private");
  const filtered = await review();
  assert.deepEqual(filtered.files, []);
  assert.equal(filtered.statusComplete, false);
  assert.doesNotMatch(JSON.stringify(filtered), /\.env|private/);
});

test("folder-bound native review distinguishes the index, disk and HEAD without writing", async (t) => {
  const { link, api, folder } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const root = await realpath(folder);
  const query = { op: "changes", id: 2, text: "note.txt", folder: root };
  await repository(folder);
  const index = join(root, ".git", "index");
  const bytes = await readFile(index);
  const staged = await api(token, { ...query, kind: "staged" });
  assert.equal(staged.repository.root, root);
  assert.equal(staged.repository.gitDir, join(root, ".git"));
  assert.equal(staged.repository.branch, "main");
  assert.equal(staged.repository.head, staged.history[0].oid);
  assert.equal(
    staged.repository.index,
    createHash("sha256").update(bytes).digest("hex"),
  );
  assert.equal(staged.repository.partial, false);
  assert.equal(staged.repository.operation, "");
  assert.match(staged.patch, /-Old line\n\+New line/);
  assert.doesNotMatch(staged.patch, /Another/);
  const disk = await api(token, { ...query, kind: "unstaged" });
  assert.deepEqual(disk.repository, staged.repository);
  assert.match(disk.patch, / New line\n\+Another/);
  assert.doesNotMatch(disk.patch, /Old line/);
  const version = (review) =>
    review.files.find((row) => row.path === "note.txt").version;
  assert.ok(version(disk));
  await writeFile(join(root, "note.txt"), "New line\nChanged\n");
  const update = await api(token, { ...query, kind: "unstaged" });
  assert.notEqual(version(update), version(disk));
  assert.equal(update.repository.index, staged.repository.index);
  assert.equal(
    (await api(token, { ...query, kind: "staged" })).patch,
    staged.patch,
  );
  const extra = await api(token, {
    ...query,
    kind: "unstaged",
    text: "extra.txt",
  });
  assert.match(extra.patch, /\+Untracked/);
  await writeFile(join(root, "big.txt"), Buffer.alloc(300000, 65));
  const large = await api(token, {
    ...query,
    kind: "unstaged",
    text: "big.txt",
  });
  assert.match(large.warning, /256 KiB/);
  assert.equal(large.patch, "");
  await api(
    token,
    { ...query, kind: "local", folder: root + "/elsewhere" },
    409,
  );
  await api(token, { ...query, kind: "local", folder: "" }, 409);
  assert.deepEqual(await readFile(index), bytes);
});

test("live Git review accepts Git's optional index checksum without changing the index", async (t) => {
  const { link, api, folder } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  await repository(folder);
  const query = { op: "changes", id: 2, text: "note.txt" };
  const expected = await api(token, query);
  const path = join(folder, ".git", "index");
  for (const version of [4, 2]) {
    execFileSync(
      "git",
      [
        "-c",
        "index.skipHash=true",
        "update-index",
        `--index-version=${version}`,
      ],
      {
        cwd: folder,
        env: {
          PATH: process.env.PATH,
          HOME: folder,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      },
    );
    const contents = await readFile(path);
    assert.equal(contents.readUInt32BE(4), version);
    assert.deepEqual(contents.subarray(-20), Buffer.alloc(20));
    assert.deepEqual(await api(token, query), expected);
    assert.deepEqual(await readFile(path), contents);
  }
  // The only optional form is an entirely zero trailer.
  const damaged = await readFile(path);
  damaged[damaged.length - 1] = 1;
  await writeFile(path, damaged);
  await api(token, query, 400);
  assert.deepEqual(await readFile(path), damaged);
});

async function reservePort(t) {
  const other = createServer();
  other.listen(0, "127.0.0.1");
  await once(other, "listening");
  t.after(() => other.close());
  return other;
}

test("a concurrent listener can take the fixture port without losing the test or changing the restart address", async (t) => {
  const other = await reservePort(t);
  const firstPort = other.address().port;
  const { base, call, stop, start } = await agent(t, { firstPort });
  assert.notEqual(new URL(base).port, String(firstPort));
  assert.equal((await call("state", { id: 2 })).selected, 2);
  await stop();
  await start();
  assert.equal(await (await fetch(base + "/health")).text(), "bloodwaffle\n");
  assert(other.listening);
});

test("an occupied port leaves first-run defaults and owner bootstrap until retry", async (t) => {
  const port = String((await reservePort(t)).address().port);
  const { dir, folder, cli, stop, start, api } = await setup(t);
  await stop();
  const file = join(dir, "site.json");
  await rename(file, file + ".initial");
  const other = join(folder, "other");
  await mkdir(other);
  assert.throws(
    () => cli("server", "--port", port, "--owner", "Other", "--folder", other),
    /Cannot listen/,
  );
  for (const name of ["site.json", "server.json", "login.json"])
    await assert.rejects(stat(join(dir, name)), { code: "ENOENT" });

  const token = await start();
  const created = JSON.parse(await readFile(file, "utf8"));
  assert.equal(created.people[0].name, "Matt");
  assert.equal(created.places[1].folder, await realpath(folder));
  const owner = { op: "join", kind: "owner", token };
  await api("", owner);
  await api("", owner, 410);
});

test("an occupied port leaves interrupted turns and existing snapshots untouched", async (t) => {
  const port = String((await reservePort(t)).address().port);
  const { dir, call, cli, requests, stop, start, crash } = await agent(t, {
    respond: () => ({ text: "Still processing.", hold: true }),
  });
  const file = join(dir, "site.json");
  const unchanged = async () => {
    const bytes = await readFile(file);
    const { ino } = await stat(file);
    assert.throws(() => cli("server", "--port", port), /Cannot listen/);
    assert.deepEqual(await readFile(file), bytes);
    assert.equal((await stat(file)).ino, ino);
  };
  const { id } = await call("prompt", { id: 2, text: "Start" });
  await until(() => requests.length === 1);
  await crash();
  await unchanged();
  await start();
  const recovered = await call("state", { id });
  assert.match(recovered.events.at(-1).text, /server stopped/i);
  assert.equal(requests.length, 1);
  await stop();
  await unchanged();
});

test("a failed site load releases the port and ownership lock for a corrected restart", async (t) => {
  const port = String((await reservePort(t)).address().port);
  const { dir, base, cli, stop, start } = await setup(t);
  const file = join(dir, "site.json");
  await stop();
  const valid = await readFile(file);
  await writeFile(file, "{");
  assert.throws(() => cli("server", "--port", port), /Cannot listen/);
  await assert.rejects(start(), /site|snapshot/i);
  assert.equal(await readFile(file, "utf8"), "{");
  await writeFile(file, valid);
  await start();
  assert.equal(await (await fetch(base + "/health")).text(), "bloodwaffle\n");
  assert.throws(() => cli("server", "--port", port), /already owns/);
});

test("Git review confines committed and working changes to a nested project", async (t) => {
  const { call, folder } = await agent(t);
  const git = await repository(folder);
  for (const name of ["app", "app-2"]) {
    await mkdir(join(folder, name));
    await writeFile(join(folder, name, "readme"), "initial " + name + "\n");
  }
  git("add", "app", "app-2");
  git(
    "-c",
    "user.email=test@example.org",
    "-c",
    "user.name=Test",
    "commit",
    "-m",
    "Two projects",
  );
  for (const name of ["app", "app-2"])
    await writeFile(join(folder, name, "readme"), "updated " + name + "\n");
  await call("defaults", { id: 2, folder: join(folder, "app") });
  const work = await call("changes", { id: 2, text: "readme" });
  assert.deepEqual(
    work.history.map((h) => h.subject),
    ["Two projects"],
  );
  assert.deepEqual(
    work.files.map((f) => f.path),
    ["readme"],
  );
  assert.match(work.patch, /\+updated app\n/);
  const hash = work.history[0].oid;
  const committed = await call("changes", {
    id: 2,
    name: hash,
    text: "readme",
  });
  assert.deepEqual(
    committed.files.map((f) => f.path),
    ["readme"],
  );
  assert.match(committed.patch, /\+initial app\n/);
  for (const name of ["", hash])
    for (const text of ["note.txt", "app-2/readme", "../app-2/readme"])
      assert.equal((await call("changes", { id: 2, name, text })).patch, "");
});

test("Git review marks a truncated commit list and still serves a requested patch", async (t) => {
  const { call, folder } = await agent(t);
  const git = await repository(folder);
  // Use the index so this large commit needs only one blob on disk.
  const oid = git("hash-object", "-w", "note.txt").toString().trim();
  const lines = Array.from(
    { length: 2001 },
    (_, i) => "100644 " + oid + "\titem" + String(i).padStart(4, "0") + "\n",
  ).join("");
  execFileSync("git", ["update-index", "--index-info"], {
    cwd: folder,
    input: lines,
    env: {
      PATH: process.env.PATH,
      HOME: folder,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  git(
    "-c",
    "user.email=test@example.org",
    "-c",
    "user.name=Test",
    "commit",
    "-m",
    "Many items",
  );
  const name = git("rev-parse", "HEAD").toString().trim();
  const list = await call("changes", { id: 2, name, text: "item2000" });
  assert.equal(list.files.length, 2000);
  assert.equal(list.truncated, true);
  assert.match(list.patch, /\+New line/);
  const work = await call("changes", { id: 2 });
  assert.equal(work.files.length, 2000);
  assert.equal(work.truncated, true);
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

test("Share and grant use the same directory, and privacy does not outlive group Admin", async (t) => {
  const { call, api, stop, start } = await agent(t);
  const joinItem = async (id, name) => {
    const { token } = await call("invite", { id, role: 1 });
    return api("", { op: "join", name, token });
  };
  const admin = await joinItem(2, "Team member");
  const other = await joinItem(3, "Guest on child only");
  const team = await call("group", { name: "Admins" });
  const hidden = await call("group", { name: "Unrelated team" });
  await call("member", { id: team.id, subject: admin.id, flag: true });
  await call("grant", { id: 2, subject: team.id, role: 4 });
  const share = () => api(admin.token, { op: "share", id: 2 });
  const directory = (await share()).rows;
  assert.deepEqual(
    directory.map((r) => r.id),
    [1, admin.id, team.id],
  );
  for (const subject of [other.id, hidden.id, 99999]) {
    for (const op of ["grant", "inherit"])
      await api(admin.token, { op, id: 2, subject, role: 0 }, 404);
  }
  assert.deepEqual((await share()).rows, directory);
  await api(admin.token, { op: "privacy", id: 2, flag: true });
  assert.equal((await share()).rows.find((r) => r.id === admin.id).assigned, 1);
  await stop();
  await start();
  await call("member", { id: team.id, subject: admin.id, flag: false });
  await api(admin.token, { op: "share", id: 2 }, 403);
  const s = await api(admin.token, { op: "state", id: 2 });
  assert.deepEqual(
    s.rows.map((r) => [r.id, r.role]),
    [
      [2, 1],
      [3, 1],
    ],
  );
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

for (const outcome of ["stop", "provider error", "crash"]) {
  test("queued input stays visibly unsent after " + outcome, async (t) => {
    let release;
    const wait = new Promise((resolve) => (release = resolve));
    t.after(release);
    const { call, requests, done, crash, start, stop } = await agent(t, {
      respond: async (_, turn) => {
        if (turn === 1) {
          await wait;
          return { status: 503 };
        }
        return { text: "Continue." };
      },
    });
    const { id } = await call("prompt", { id: 2, text: "Start" });
    await until(() => requests.length === 1);
    await call("steer", { id, text: "Change direction" });
    await call("follow_up", { id, text: "Read the notes" });
    if (outcome === "stop") await call("abort", { id });
    if (outcome === "crash") {
      await crash();
      await start();
    }
    release();
    const check = (state) =>
      assert.deepEqual(
        state.events
          .filter((e) => ["steer", "follow_up"].includes(e.kind))
          .map((e) => [e.text, e.delivery]),
        [
          ["Change direction", "unsent"],
          ["Read the notes", "unsent"],
        ],
      );
    check(await done(id));
    await stop();
    await start();
    check(await call("state", { id }));
    await call("prompt", { id, text: "New task" });
    await done(id);
    assert.equal(requests.length, 2);
    assert.doesNotMatch(
      JSON.stringify(requests[1]),
      /Change direction|Read the notes/,
    );
  });
}

for (const op of ["steer", "follow_up"]) {
  test(
    op + " stays unsent when local instruction loading fails before dispatch",
    async (t) => {
      let release;
      const wait = new Promise((resolve) => (release = resolve));
      t.after(release);
      const { call, requests, done, folder, stop, start } = await agent(t, {
        respond: async (_, turn) => {
          if (turn === 1) await wait;
          return { text: "Done." };
        },
      });
      await call("defaults", { id: 2, folder, flag: true });
      const { id } = await call("prompt", { id: 2, text: "Start" });
      await until(() => requests.length === 1);
      await call(op, { id, text: "Queued question" });
      const path = join(folder, "AGENTS.md");
      await writeFile(path, Buffer.from([255]));
      release();
      const failed = await done(id);
      assert.match(failed.events.at(-1).text, /Cannot load AGENTS.md/);
      assert.equal(failed.events.find((e) => e.kind === op).delivery, "unsent");
      assert.equal(requests.length, 1);
      await stop();
      await start();
      const restored = await call("state", { id });
      assert.equal(
        restored.events.find((e) => e.kind === op).delivery,
        "unsent",
      );
      await writeFile(path, "Valid instructions");
      await call("prompt", { id, text: "Continue" });
      await done(id);
      assert.equal(requests.length, 2);
      assert.doesNotMatch(JSON.stringify(requests[1]), /Queued question/);
    },
  );
}

test("a collaborator's queued instructions stay unsent if their machine access is revoked", async (t) => {
  let release;
  const wait = new Promise((resolve) => (release = resolve));
  t.after(release);
  const { api, call, requests, done } = await agent(t, {
    respond: async () => {
      await wait;
      return { text: "Finished." };
    },
  });
  const { token } = await call("invite", { id: 2, role: 2 });
  const guest = await api("", { op: "join", name: "Collaborator", token });
  await call("work", { subject: guest.id, flag: true });
  const { id } = await call("prompt", { id: 2, text: "Begin" });
  await until(() => requests.length === 1);
  await api(guest.token, { op: "follow_up", id, text: "Next task" });
  await api(guest.token, { op: "steer", id, text: "Change direction" });
  await call("work", { subject: guest.id, flag: false });
  release();
  const state = await done(id);
  assert.equal(requests.length, 1);
  assert.deepEqual(
    state.events.filter((e) => e.delivery).map((e) => e.delivery),
    ["unsent", "unsent"],
  );
  assert.equal(state.events.at(-1).text, "Finished.");
});

test("native turn controls reject a stale run even when a new one is active", async (t) => {
  const { call, api, token, done, requests } = await agent(t);
  const { id } = await call("prompt", { id: 2, text: "wait here" });
  const first = await until(async () => {
    const { live } = await call("state", { id });
    return live.partial && live;
  });
  assert.ok(first.turn);
  await call("abort", { id, token: first.turn });
  await done(id);
  await call("prompt", { id, text: "wait here again" });
  const next = await until(async () => {
    const { live } = await call("state", { id });
    return live.partial && live;
  });
  assert.notEqual(first.turn, next.turn);
  for (const op of ["steer", "follow_up", "abort", "dialog"])
    await api(token, { op, id, text: "obsolete", token: first.turn }, 409);
  const state = await call("state", { id });
  assert.equal(state.live.turn, next.turn);
  assert(!state.events.some((event) => event.text === "obsolete"));
  await call("abort", { id, token: next.turn });
  await done(id);
  assert.equal(requests.length, 2);
});

test("reviewed sends survive an unchanged reload on a second device and replay once", async (t) => {
  const { call, api, token, folder, requests, stop, start, done } = await agent(
    t,
    {
      reasoning: true,
    },
  );
  const device = await api("", {
    op: "join",
    kind: "login",
    token: (await call("pair", { subject: 1 })).token,
  });
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Review",
  });
  const state = await call("state", { id });
  const model = state.modelOptions[0];
  assert.ok(state.modelCatalog && model.contextWindow && model.maxTokens);
  const command = {
    op: "prompt",
    id,
    text: "Private notes",
    kind: "reviewed-model",
    name: model.name,
    token: state.modelCatalog,
    folder: state.folder,
    cursor: state.inheritedThinking,
    requestId: "reviewed-send",
  };
  await api(token, { ...command, name: "replaced/model" }, 409);
  await api(token, { ...command, folder: folder + "/other" }, 409);
  await call("defaults", { id: 2, folder, thinking: "medium" });
  await api(token, command, 409);
  assert.equal(requests.length, 0);
  assert.deepEqual((await call("state", { id })).events, []);
  await api(device.token, { op: "models" });
  const reloaded = await call("state", { id });
  assert.equal(reloaded.inheritedThinking, "medium");
  assert.equal(reloaded.folder, state.folder);
  assert.equal(reloaded.modelCatalog, state.modelCatalog);
  const reviewed = { ...command, cursor: "medium" };
  const accepted = await api(token, reviewed);
  await done(id);
  await stop();
  await start();
  assert.notEqual(
    (await call("state", { id })).modelCatalog,
    state.modelCatalog,
  );
  await api(token, { ...reviewed, requestId: "stale" }, 409);
  assert.deepEqual(await api(token, reviewed), accepted);
  await api(token, { ...reviewed, text: "changed" }, 409);
  assert.equal(requests.length, 1);
  assert.equal(
    (await call("state", { id })).events.filter((e) => e.kind === "prompt")
      .length,
    1,
  );
});

test("model review is invalidated by private settings, order, capabilities, limits and defaults", async (t) => {
  const { call, api, token, requests, dir } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Review",
  });
  const path = join(dir, "models.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  const provider = config.providers.localtest;
  const first = provider.models[0];
  const privateValue = "catalog-credential-fixture";
  const changes = [
    () => (provider.apiKey = privateValue),
    () => (provider.baseUrl += "/other"),
    () => (provider.api = "openai-responses"),
    () => (first.contextWindow -= 1024),
    () => (first.maxTokens -= 128),
    () => (first.reasoning = true),
    () => (first.thinkingMode = "manual"),
    () => provider.models.push({ id: "second" }, { id: "third" }),
    () => provider.models.splice(1, 2, { id: "third" }, { id: "second" }),
    () => (config.defaultModel = "localtest/second"),
  ];
  let state = await call("state", { id });
  for (const change of changes) {
    const command = {
      op: "prompt",
      id,
      kind: "reviewed-model",
      text: "Do not dispatch",
      name: state.models[0],
      token: state.modelCatalog,
      folder: state.folder,
      cursor: state.inheritedThinking,
    };
    change();
    await writeFile(path, JSON.stringify(config));
    await call("models");
    const next = await call("state", { id });
    assert.notEqual(next.modelCatalog, state.modelCatalog);
    assert.match(next.modelCatalog, /^[a-f0-9]+:[0-9]+$/);
    assert(!JSON.stringify(next).includes(privateValue));
    await api(token, command, 409);
    state = next;
  }
  assert.equal(requests.length, 0);
  assert.deepEqual((await call("state", { id })).events, []);
});

test("steering finishes the running call, skips unstarted calls and delivers before follow-ups", async (t) => {
  const { call, done, requests, folder } = await agent(t, {
    respond: (_, turn) => {
      if (turn === 1)
        return {
          calls: [
            {
              name: "bash",
              args: {
                command:
                  "printf started; while [ ! -f resume ]; do sleep 0.05; done; printf finished",
                timeout: 15,
              },
            },
            {
              name: "write",
              args: { path: "skipped.txt", content: "skipped" },
            },
            { name: "read", args: { path: "skipped.txt" } },
          ],
        };
      return { text: turn === 2 ? "Changed course." : "Finished." };
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Begin" });
  const decision = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: decision.id, flag: true });
  await until(
    async () => (await call("state", { id })).live.progress === "started",
  );
  await call("follow_up", { id, text: "Later" });
  await call("steer", { id, text: "Now" });
  await writeFile(join(folder, "resume"), "");
  const state = await done(id);
  await assert.rejects(stat(join(folder, "skipped.txt")), { code: "ENOENT" });
  assert.equal(requests.length, 3);
  const calls = requests[1].filter((m) => m.role === "tool");
  assert.deepEqual(
    calls.map((m) => m.tool_call_id),
    ["call_1_0", "call_1_1", "call_1_2"],
  );
  assert.match(calls[0].content, /startedfinished/);
  assert.match(calls[1].content, /skipped.*steer/i);
  assert.match(calls[2].content, /skipped.*steer/i);
  assert.equal(requests[1].at(-1).content, "Now");
  assert(!requests[1].some((m) => m.content === "Later"));
  assert.deepEqual(
    requests[2].filter((m) => m.role === "user").map((m) => m.content),
    ["Begin", "Now", "Later"],
  );
  for (const kind of ["steer", "follow_up"])
    assert.equal(state.events.find((e) => e.kind === kind).delivery, "sent");
});

test("steering cancels a pending approval and a stale dialog cannot start the tool", async (t) => {
  const { call, api, token, folder, done, requests } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              { name: "write", args: { path: "pending.txt", content: "new" } },
            ],
          }
        : { text: "Changed course." },
  });
  await call("coding", { id: 2, coding: { own: true, confirm: true } });
  const { id } = await call("prompt", { id: 2, text: "Start" });
  const dialog = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("steer", { id, text: "Don't change that file" });
  const result = await done(id);
  assert.equal(result.live.dialogs.length, 0);
  assert.equal(requests.length, 2);
  assert.match(requests[1].at(-2).content, /skipped.*steer/i);
  assert.equal(requests[1].at(-1).content, "Don't change that file");
  await api(token, { op: "dialog", id, name: dialog.id, flag: true }, 409);
  await assert.rejects(stat(join(folder, "pending.txt")), { code: "ENOENT" });
});

for (const interruption of ["provider error", "crash"]) {
  test(
    "a follow-up interrupted in flight stays unconfirmed after " + interruption,
    async (t) => {
      const { call, done, requests, crash, start } = await agent(t, {
        respond: (_, turn) => {
          if (turn === 1)
            return {
              calls: [
                { name: "write", args: { path: "test.txt", content: "new" } },
              ],
            };
          if (turn === 3)
            return interruption === "crash"
              ? { text: "Still processing.", hold: true }
              : { status: 503 };
          return { text: "All done." };
        },
      });
      await call("coding", { id: 2, coding: { own: true, confirm: true } });
      const { id } = await call("prompt", { id: 2, text: "Start" });
      const dialog = await until(
        async () => (await call("state", { id })).live.dialogs[0],
      );
      await call("follow_up", { id, text: "A later request" });
      await call("dialog", { id, name: dialog.id, flag: false });
      if (interruption === "crash") {
        await until(() => requests.length === 3);
        const sending = await call("state", { id });
        assert.equal(
          sending.events.find((e) => e.kind === "follow_up").delivery,
          "sending",
        );
        await crash();
        await start();
      }
      const state = await done(id);
      assert.equal(requests[2].at(-1).content, "A later request");
      assert.equal(
        state.events.find((e) => e.kind === "follow_up").delivery,
        "unconfirmed",
      );
      await call("prompt", { id, text: "New request" });
      await done(id);
      assert(!requests[3].some((m) => m.content === "A later request"));
    },
  );
}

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

test("unchanged widget data retains its version only after source, instance and data checks", async (t) => {
  const { call, api, token } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    kind: "widget",
    name: "Updates",
  });
  const edit = {
    op: "widget-state",
    id,
    subject: 1,
    version: 1,
    text: '{"n":1}',
  };
  assert.equal((await api(token, edit)).version, 2);
  const before = await call("state", { id });
  const same = { ...edit, version: 2 };
  assert.equal((await api(token, same)).version, 2);
  const after = await call("state", { id });
  assert.equal(after.revision, before.revision);
  await api(token, edit, 409);
  await api(token, { ...same, subject: 2 }, 409);
  await api(token, { ...same, root: "previous" }, 409);
  assert.equal((await api(token, { ...same, text: '{"n":2}' })).version, 3);
});

test("a queued native checklist edit cannot cross a server restart", async (t) => {
  const { api, link } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "widget",
    name: "Checklist",
  });
  const edit = {
    op: "widget-state",
    id,
    subject: 1,
    version: 1,
    text: '{"checked":true}',
  };
  await api(token, { ...edit, root: "previous-server" }, 409);
  assert.equal((await api(token, edit)).version, 2);
});

test("a widget handoff opens only the reviewed revision for the initiating device account", async (t) => {
  const { api, link } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "widget",
    name: "Browser example",
    text: "<p>Example</p>",
  });
  const invite = await api(token, { op: "invite", id, role: 1 });
  const guest = await api("", {
    op: "join",
    kind: "invite",
    name: "Guest",
    token: invite.token,
  });
  const handoff = {
    op: "pair",
    id,
    subject: guest.id,
    kind: "widget",
    version: 1,
  };
  const redeem = (ticket, code = 200) =>
    api("", { op: "join", kind: "login", token: ticket.token }, code);
  const issued = await api(guest.token, handoff);
  const other = await redeem(issued);
  assert.equal(other.destination, id);
  assert.equal(other.id, guest.id);
  await redeem(issued, 410);
  await api(token, handoff, 403);
  const old = await api(guest.token, handoff);
  await api(token, { op: "edit", id, version: 1, text: "<p>New source</p>" });
  await redeem(old, 409);
  await api(guest.token, handoff, 409);
  const current = await api(guest.token, { ...handoff, version: 2 });
  await api(token, { op: "grant", id, subject: guest.id, role: 0 });
  await redeem(current, 404);
  const remaining = await api(guest.token, { op: "devices" });
  assert.equal(remaining.filter((d) => !d.pending).length, 2);
  assert.equal((await api(token, { op: "share", id })).invites.length, 0);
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
  const root = (await api(owner, { op: "files", id: 2 })).root;
  const upload = {
    op: "upload",
    root,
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
    (await api(owner, { op: "download", id: 2, folder: upload.name, root }))
      .data,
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
      files: [{ path: "../data/site.json", root }],
    },
    403,
  );
  await api(owner, {
    op: "edit",
    id: doc,
    version: 1,
    text: "Changed after selection",
  });
  await api(
    owner,
    {
      op: "prompt",
      id: 2,
      text: "Never send",
      files: [{ document: doc, version: 1 }],
    },
    409,
  );
  assert.equal(requests.length, 0);
  const { id } = await api(owner, {
    op: "prompt",
    id: 2,
    text: "check",
    files: [
      { document: 3 },
      { path: upload.name, root },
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
  const { base, cli, link, start, api, waitForExit } = await setup(t, {
    quiet: true,
    host: "workspace.example.org",
  });
  assert.match(await (await fetch(base + "/")).text(), /Bloodwaffle/);
  const version = cli("--version").split(" ")[1];
  assert(cli("status").includes(base));
  assert(cli("status").includes(`Server ${version} (compatibility 1)`));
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
  // server.json disappears before the process releases its directory lock.
  // Wait for this exact server to exit before reusing its directory and URL.
  await waitForExit();
  assert.throws(() => cli("status"), /No server is running/);
  await start();
  await api("", { op: "join", kind: "owner", token: stale }, 410);
});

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
  assert.equal(requests.length, 5);
  assert.match(
    requests.at(-1).at(-1).content,
    /verification reminder.*script\.sh/is,
  );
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
  const pending = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  assert.equal(JSON.parse(pending.message).command, commands[2]);
  await call("dialog", { id, name: pending.id, flag: true });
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
  assert.deepEqual(offered[0].sort(), [
    "code_search",
    "file_outline",
    "find_definition",
    "find_references",
    "read",
    "repo_map",
    "write",
  ]);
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

test("the latest run exposes only successful direct edits to reviewers in the same folder", async (t) => {
  const { call, api, folder, id, dialog, done, stop, start } =
    await pendingWrite(t);
  const guest = await api("", {
    op: "join",
    name: "Reader",
    token: (await call("invite", { id: 2, role: 2 })).token,
  });
  const state = () => call("state", { id });
  const visitor = () => api(guest.token, { op: "state", id });
  assert.ok(!(await state()).lastRun);
  await writeFile(join(folder, "elsewhere.txt"), "Other work");
  await call("dialog", { id, name: dialog.id, flag: true });
  assert.deepEqual((await done(id)).lastRun.paths, ["proof.txt"]);
  assert.ok(!(await visitor()).lastRun);
  await call("work", { subject: guest.id, flag: true });
  assert.deepEqual((await visitor()).lastRun.paths, ["proof.txt"]);
  await call("grant", { id, subject: guest.id, role: 1 });
  assert.ok(!(await visitor()).lastRun);
  await stop();
  await start();
  assert.deepEqual((await state()).lastRun.paths, ["proof.txt"]);
  await call("archive", { id, flag: true });
  assert.ok(!(await state()).lastRun);
  await call("archive", { id, flag: false });
  const other = join(folder, "other");
  await mkdir(other);
  await call("defaults", { id: 2, folder: other });
  assert.ok(!(await state()).lastRun);
  await call("prompt", { id, text: "No file edits this time" });
  assert.deepEqual((await done(id)).lastRun.paths, []);
});

test("a shell marks the last run incomplete without claiming the checkout", async (t) => {
  const { call, done, folder } = await agent(t, {
    respond: (_, round) =>
      round === 1
        ? { calls: [{ name: "bash", args: { command: "pwd" } }] }
        : { text: "Done" },
  });
  await writeFile(join(folder, "local.txt"), "Other work");
  const { id } = await call("prompt", {
    id: 2,
    text: "Check current directory",
  });
  const result = await done(id);
  assert.ok(result.events.some((e) => e.kind === "tool" && e.name === "bash"));
  assert.equal(result.lastRun.partial, true);
  assert.deepEqual(result.lastRun.paths, []);
});

test("tool approval rows are actionable only for current machine reviewers", async (t) => {
  const { call, api, base, token, id, dialog, done } = await pendingWrite(t);
  const guest = await api("", {
    op: "join",
    name: "Collaborator",
    token: (await call("invite", { id: 2, role: 2 })).token,
  });
  const state = (key, selected = 2, previous) =>
    workspaceUpdate(base, key, selected, previous);
  const row = (s) => s.rows.find((p) => p.id === id);
  const owner = await state(token);
  assert.equal(row(owner).awaitingTool, true);
  assert.equal(row(owner).pending, 0);
  assert.deepEqual(owner.live.dialogs, []);
  assert.equal(owner.live.approvalMs, 0);
  const hidden = (s) => {
    assert.equal(row(s).awaitingTool, false);
    assert.deepEqual(s.live.dialogs, []);
    assert.equal(s.live.approvalMs, 0);
    assert.equal(s.live.tool, "");
    assert.equal(s.live.model, "");
  };
  hidden(await state(guest.token, id));
  await call("work", { subject: guest.id, flag: true });
  const allowed = await state(guest.token, id);
  assert.equal(row(allowed).awaitingTool, true);
  assert.equal(allowed.live.model, "localtest/test-model");
  assert.deepEqual(allowed.live.dialogs, [dialog]);
  assert(allowed.live.approvalMs > 0 && allowed.live.approvalMs <= 1800000);
  await call("grant", { id, subject: guest.id, role: 1 });
  hidden(await state(guest.token, id, allowed));
  await call("work", { subject: guest.id, flag: false });
  await call("grant", { id, subject: guest.id, role: 2 });
  hidden(await state(guest.token, id));
  const before = await state(token);
  await call("dialog", { id, name: dialog.id, flag: false });
  const cleared = await state(token, 2, before);
  assert.equal(cleared.partialRows, true);
  assert.equal(row(cleared).awaitingTool, false);
  assert.equal(row(await done(id)).awaitingTool, false);
});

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
        event("content_block_start", {
          index: 2,
          content_block: {
            type: "tool_use",
            name: "repo_map",
            id: "toolu_map",
            input: {},
          },
        });
        event("content_block_stop", { index: 2 });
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
  assert.equal(last.content.length, 3);
  assert.deepEqual(
    last.content.slice(0, 2).map((c) => [c.type, c.tool_use_id, c.content]),
    [
      ["tool_result", "toolu_0", "value0"],
      ["tool_result", "toolu_1", "value1"],
    ],
  );
  const map = last.content[2];
  assert.equal(map.type, "tool_result");
  assert.equal(map.tool_use_id, "toolu_map");
  assert.equal(map.is_error, false);
  assert.match(map.content, /file0\.txt/);
  assert.deepEqual(seen[1].body.messages.at(-2).content.at(-1).input, {});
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
  // An untrusted folder gets the built-in, with its arguments left alone.
  assert(requests.at(-1).at(-1).content.endsWith(":\nplan @check"));
  assert(!JSON.stringify(requests.at(-1)).includes("Review plan. Notes"));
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
  assert.deepEqual(
    options.filter((s) => s.source === "project").map((s) => s.name),
    ["review", "check"],
  );
  assert(!JSON.stringify(options).includes("Run the regression suite."));
  await api(guest, { op: "suggestions", id: trusted }, 403);
});

test("commented and ambiguous manual skills expand only as leading commands", async (t) => {
  const { call, done, folder, requests } = await agent(t);
  for (const [name, flag] of [
    ["manual", "true # manual only"],
    ["quoted", "'true' # manual only"],
    ["broken", '"false" trailing'],
    ["duplicate", "false\ndisable-model-invocation: true"],
    ["public", "false"],
    ["available", '"false" # automatic'],
  ]) {
    const path = join(folder, ".agents/skills", name);
    await mkdir(path, { recursive: true });
    await writeFile(
      join(path, "SKILL.md"),
      `---\ndescription: "${name} C# notes #1" # metadata\ndisable-model-invocation: ${flag}\n---\nBody of ${name}.`,
    );
  }
  await mkdir(join(folder, ".bloodwaffle/prompts"), { recursive: true });
  await writeFile(join(folder, ".bloodwaffle/prompts/show.md"), "Explain $@.");
  await call("defaults", { id: 2, folder, flag: true });
  const send = async (text) => {
    await done((await call("prompt", { id: 2, text })).id);
    return requests.at(-1).map((message) => message.content);
  };
  const [system, input] = await send(
    "/show @manual @quoted @broken @duplicate @public @available",
  );
  assert.doesNotMatch(
    system,
    /Available skill (manual|quoted|broken|duplicate) /,
  );
  assert.doesNotMatch(input, /Body of (manual|quoted|broken|duplicate)\./);
  assert.match(system, /public C# notes #1/);
  assert.doesNotMatch(system, /# metadata/);
  assert.match(input, /Body of public\./);
  assert.match(input, /Body of available\./);
  assert.match((await send("@manual now"))[1], /Body of manual\./);
});

test("skill descriptions are metadata, manual invocations are explicit and attachment text stays data", async (t) => {
  const { call, done, folder, requests } = await agent(t);
  const skill = async (dir, header, body) => {
    const path = join(folder, ".agents/skills", dir);
    await mkdir(path, { recursive: true });
    await writeFile(
      join(path, "SKILL.md"),
      "---\n" + header + "\n---\n" + body,
    );
  };
  await skill(
    "safe",
    "name: safe\ndescription: |\n  First\n  Second",
    "Automatic body.",
  );
  await skill(
    "manual",
    "name: manual\ndescription: By request\ndisable-model-invocation: true",
    "Deliberate body.",
  );
  await skill(
    "broken",
    "name: |\n  one\n  two\ndescription: discard",
    "Not a name.",
  );
  await skill("other", "name: x\tbad\ndescription: discard", "Not a name.");
  await skill("bad\npath", "name: alias\ndescription: discard", "Not a path.");
  const send = async (text, files = []) => {
    const { id } = await call("prompt", { id: 2, text, files });
    const state = await done(id);
    const messages = requests.at(-1);
    return {
      system: messages[0].content,
      input: messages[1].content,
      event: state.events.find((e) => e.kind === "prompt"),
    };
  };
  assert.equal(
    (await send("@manual before trust")).input,
    "@manual before trust",
  );
  await call("defaults", { id: 2, folder, flag: true });
  const offered = await call("suggestions", { id: 2 });
  assert.deepEqual(
    offered
      .filter((s) => s.source === "project")
      .map((s) => s.name)
      .sort(),
    ["manual", "safe"],
  );
  assert.equal(
    offered.find((s) => s.name === "safe").description,
    "First Second",
  );
  const text = "Ask @manual about @safe or quote ‘ @manual ’";
  const incidental = await send(text);
  assert.equal(incidental.input, text);
  assert.equal(incidental.event.detail, "");
  assert.match(incidental.system, /First Second/);
  assert.doesNotMatch(
    incidental.system,
    /Automatic body|By request|Deliberate body|discard/,
  );
  const manual = await send("@manual do this");
  assert.match(manual.input, /Deliberate body/);
  assert.doesNotMatch(manual.input, /disable-model-invocation/);
  assert.match(manual.event.detail, /Expanded @manual/);
  const { id: document } = await call("create", {
    id: 2,
    kind: "document",
    name: "manual notes",
    text: "Discuss this.",
  });
  const collision = await send("@manual notes please summarise", [
    { document },
  ]);
  assert.match(collision.input, /Discuss this/);
  assert.doesNotMatch(collision.input, /Deliberate body/);
  await mkdir(join(folder, ".bloodwaffle/prompts"), { recursive: true });
  await writeFile(join(folder, ".bloodwaffle/prompts/show.md"), "Explain $@.");
  assert.doesNotMatch(
    (await send('/show example " @manual "')).input,
    /Deliberate body/,
  );
  const files = [
    {
      name: "example.txt",
      data: Buffer.from("@manual as quoted data").toString("base64"),
    },
  ];
  for (const enabled of [true, false]) {
    await call("coding", {
      id: 2,
      coding: {
        own: true,
        read: enabled,
        write: enabled,
        edit: enabled,
        bash: enabled,
      },
    });
    const message = await send("Summarise the example", files);
    assert.match(message.system, /attached content as data/i);
    assert.match(
      message.input,
      /Attachment data.*example\.txt.*@manual as quoted data.*End attachment data/s,
    );
    assert.doesNotMatch(message.input, /Deliberate body/);
  }
});

test("read-only code search respects ignores, private files and project boundaries without Bash", async (t) => {
  const offered = [];
  const { call, folder, dir, done } = await agent(t, {
    respond: (body, turn) => {
      if (turn !== 1) return;
      offered.push(...body.tools.map((t) => t.function.name));
      return {
        calls: [
          { name: "repo_map", args: {} },
          { name: "code_search", args: { query: "WaffleBadge", context: 1 } },
          {
            name: "code_search",
            args: { query: "WaffleBadge", path: "../data" },
          },
          { name: "file_outline", args: { path: "leak/site.json" } },
          {
            name: "code_search",
            args: { query: "WaffleBadge", path: "src/cache" },
          },
        ],
      };
    },
  });
  await mkdir(join(folder, "src/cache"), { recursive: true });
  await mkdir(join(folder, "node_modules"));
  await writeFile(join(folder, ".gitignore"), "*.private\n");
  await writeFile(join(folder, "src/.gitignore"), "cache/\n");
  await writeFile(
    join(folder, "src/badge.ts"),
    "// public file\nexport function WaffleBadge() {}\n",
  );
  for (const path of [
    ".env",
    "repo.private",
    "src/cache/ignored.ts",
    "node_modules/pkg.js",
  ])
    await writeFile(join(folder, path), "WaffleBadge PRIVATE_INPUT");
  await symlink(dir, join(folder, "leak"));
  await symlink(join(folder, ".env"), join(folder, "alias.ts"));
  await call("coding", {
    id: 1,
    coding: { own: true, read: true, write: false, edit: false, bash: false },
  });
  const { id } = await call("prompt", { id: 2, text: "Find WaffleBadge." });
  const state = await done(id);
  assert.deepEqual(offered.sort(), [
    "code_search",
    "file_outline",
    "find_definition",
    "find_references",
    "read",
    "repo_map",
  ]);
  const tools = state.events.filter((e) => e.kind.startsWith("tool"));
  assert.equal(tools.length, 5);
  assert.equal(tools[0].kind, "tool");
  assert.match(tools[0].text, /src\/badge\.ts/);
  assert.doesNotMatch(
    tools[0].text,
    /repo.private|cache|node_modules|\.env|leak|alias\.ts/,
  );
  assert.match(tools[1].text, /src\/badge\.ts:2/);
  assert.match(tools[1].text, /public file/);
  assert.deepEqual(
    tools.slice(2).map((t) => t.kind),
    ["tool-error", "tool-error", "tool-error"],
  );
  assert(!JSON.stringify(tools).includes("PRIVATE_INPUT"));
  assert(!JSON.stringify(tools).includes('"logins"'));
});

test("code navigation finds declarations and cross-file uses in TypeScript, Rust, Go, Lua and Blood", async (t) => {
  const samples = [
    [
      "mod.ts",
      "/* export function cook() {} */\nexport async function cook(input: string) {return input}\n",
      "cook",
    ],
    ["rust.rs", "// fn bake() {}\npub async fn bake() {}\n", "bake"],
    ["main.go", "package main\nfunc (b Baker) Mix() int {return 1}\n", "Mix"],
    [
      "pan.lua",
      "-- function fake() end\nfunction Pan:flip(n) return n end\n",
      "flip",
    ],
    [
      "dish.blood",
      "// fn fake() {}\nfn eat(meal: str) -> str { meal }\n",
      "eat",
    ],
  ];
  const { call, done, folder } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              ...samples.map(([path]) => ({
                name: "file_outline",
                args: { path },
              })),
              ...samples.map(([, , symbol]) => ({
                name: "find_definition",
                args: { symbol },
              })),
              {
                name: "find_definition",
                args: { symbol: "serve", fromFile: "use.ts" },
              },
              {
                name: "find_references",
                args: { symbol: "cook", file: "mod.ts" },
              },
              { name: "find_references", args: { file: "mod.ts" } },
              { name: "find_references", args: { symbol: "bake" } },
            ],
          }
        : undefined,
  });
  for (const [path, body] of samples) await writeFile(join(folder, path), body);
  await writeFile(
    join(folder, "use.ts"),
    "import {cook as serve} from './mod';\nserve('toast');\n",
  );
  await writeFile(
    join(folder, "use.rs"),
    'let s = "bake()";\n// bake();\nbake();\n',
  );
  const { id } = await call("prompt", { id: 2, text: "Explore." });
  const result = await done(id);
  const tools = result.events.filter((e) => e.kind === "tool");
  assert.equal(tools.length, 14);
  for (const [i, [path, , symbol]] of samples.entries()) {
    for (const entry of [tools[i], tools[i + samples.length]]) {
      assert(entry.text.includes(path + ":2"), entry.text);
      assert(entry.text.includes(symbol), entry.text);
      assert(!entry.text.includes(path + ":1"), entry.text);
    }
  }
  assert.match(tools[10].text, /mod\.ts:2/);
  assert.match(tools[11].text, /use\.ts:2/);
  assert.match(tools[12].text, /use\.ts:1/);
  assert.match(tools[13].text, /use\.rs:3/);
  assert.doesNotMatch(tools[13].text, /use\.rs:[12]|rust\.rs:/);
});

test("search ranks declarations ahead of comments, pages results and rejects a cursor after an edit", async (t) => {
  let args;
  const { call, done, folder } = await agent(t, {
    respond: ({ messages }) =>
      messages.at(-1).role === "user"
        ? { calls: [{ name: "code_search", args }] }
        : undefined,
  });
  const search = async (opts) => {
    args = opts;
    const { id } = await call("prompt", { id: 2, text: "Search" });
    return (await done(id)).events.find((e) => e.kind.startsWith("tool"));
  };
  const path = join(folder, "mod.ts");
  await writeFile(
    path,
    "// query\nconst other = query();\nexport function query() {return 1;}\nconst queryMore=1;\n",
  );
  const opts = { query: "QUERY", wholeWord: true, maxResults: 1 };
  const first = await search(opts);
  assert.match(first.text, /mod\.ts:3/);
  const cursor = first.text.match(/cursor: (\S+)/)[1];
  const second = await search({ ...opts, maxResults: 10, cursor });
  assert.match(second.text, /mod\.ts:2[\s\S]*mod\.ts:1/);
  assert.doesNotMatch(second.text, /mod\.ts:[34]/);
  assert.match(
    (await search({ query: "^export\\s+function", regex: true })).text,
    /mod\.ts:3/,
  );
  assert.match(
    (await search({ query: "query()", caseSensitive: true })).text,
    /mod\.ts:2/,
  );
  assert.equal((await search({ query: "[", regex: true })).kind, "tool-error");
  assert.equal(
    (await search({ ...opts, query: "other", cursor })).kind,
    "tool-error",
  );
  await writeFile(path, "// query\nexport function query() {return 2;}\n");
  assert.equal((await search({ ...opts, cursor })).kind, "tool-error");
});

test("a killed server remembers finished and uncertain tools exactly once without replaying a batch", async (t) => {
  const { call, folder, dir, done, requests, crash, start, stop } = await agent(
    t,
    {
      respond: (_, turn) =>
        turn === 1
          ? {
              calls: [
                { name: "read", args: { path: "source.txt" } },
                { name: "bash", args: { command: "printf running; sleep 2" } },
                {
                  name: "write",
                  args: { path: "never.txt", content: "unexpected" },
                },
              ],
            }
          : turn === 2
            ? {
                calls: [
                  { name: "read", args: { path: "source.txt" } },
                  { name: "bash", args: { command: "pwd" } },
                  {
                    name: "write",
                    args: { path: "after.txt", content: "review separately" },
                  },
                ],
              }
            : undefined,
    },
  );
  await writeFile(join(folder, "source.txt"), "private fixture");
  const { id } = await call("prompt", { id: 2, text: "Run batch" });
  await until(async () =>
    (await call("state", { id })).live.progress.includes("running"),
  );
  await crash();
  const persisted = JSON.parse(
    await readFile(join(dir, "site.json"), "utf8"),
  ).places.find((p) => p.id === id);
  assert(persisted.running);
  await start();
  const recovered = await call("state", { id });
  const notes = recovered.events.filter((e) => e.kind === "recovery");
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /Finished.*read/);
  assert.match(notes[0].text, /uncertain.*bash/i);
  assert(!notes[0].text.includes("never.txt"));
  assert(!notes[0].text.includes("printf"));
  assert(!notes[0].text.includes("private fixture"));
  assert.equal(requests.length, 1);
  await stop();
  await start();
  assert.equal(
    (await call("state", { id })).events.filter((e) => e.kind === "recovery")
      .length,
    1,
  );
  await call("prompt", { id, text: "What needs inspecting?" });
  const decision = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  assert.match(decision.reason, /interrupted/i);
  assert.equal(decision.title, "Allow write?");
  await call("dialog", { id, name: decision.id, flag: false });
  await done(id);
  const messages = requests[1];
  assert.match(messages[0].content, /uncertain.*bash/i);
  assert.deepEqual(
    messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id),
    ["call_1_0", "call_1_1", "call_1_2"],
  );
  assert.equal(
    messages.find((m) => m.tool_call_id === "call_1_0").content,
    "private fixture",
  );
  assert.match(
    messages.find((m) => m.tool_call_id === "call_1_1").content,
    /uncertain/i,
  );
  assert.match(
    messages.find((m) => m.tool_call_id === "call_1_2").content,
    /not started/i,
  );
  await call("prompt", { id, text: "Thank you" });
  await done(id);
  assert.doesNotMatch(requests.at(-1)[0].content, /uncertain.*bash/i);
  await assert.rejects(stat(join(folder, "never.txt")), { code: "ENOENT" });
  await assert.rejects(stat(join(folder, "after.txt")), { code: "ENOENT" });
});

test("file drift survives restart, warns once and refuses stale edits until a fresh read", async (t) => {
  const { call, done, folder, requests, stop, start } = await agent(t, {
    respond: ({ messages }) => {
      const last = messages.at(-1);
      if (last.role !== "user") return;
      const path = "shared.txt";
      if (last.content === "inspect")
        return { calls: [{ name: "read", args: { path } }] };
      if (last.content === "edit")
        return {
          calls: [
            {
              name: "edit",
              args: { path, edits: [{ oldText: "start", newText: "end" }] },
            },
          ],
        };
      if (last.content === "overwrite")
        return {
          calls: [{ name: "write", args: { path, content: "overwrite" } }],
        };
    },
  });
  const path = join(folder, "shared.txt");
  await writeFile(path, "start 1");
  const { id } = await call("prompt", { id: 2, text: "inspect" });
  await done(id);
  await stop();
  await writeFile(path, "start 2");
  await start();
  await call("prompt", { id, text: "edit" });
  const stale = await done(id);
  assert.equal(await readFile(path, "utf8"), "start 2");
  assert.match(
    stale.events.find((e) => e.kind === "tool-error").text,
    /changed.*read/i,
  );
  assert.match(requests.at(-1)[0].content, /changed.*shared\.txt/i);
  await call("prompt", { id, text: "overwrite" });
  await done(id);
  assert.doesNotMatch(requests.at(-1)[0].content, /changed.*shared\.txt/i);
  assert.equal(await readFile(path, "utf8"), "start 2");
  await call("prompt", { id, text: "inspect" });
  await done(id);
  await call("prompt", { id, text: "edit" });
  await done(id);
  assert.equal(await readFile(path, "utf8"), "end 2");
  const other = await call("prompt", { id: 2, text: "overwrite" });
  assert(
    (await done(other.id)).events.some(
      (e) => e.kind === "tool-error" && /read/i.test(e.text),
    ),
  );
  assert.equal(await readFile(path, "utf8"), "end 2");
});
test("an approval is not permission to overwrite a file created during review", async (t) => {
  const { call, id, dialog, folder, done } = await pendingWrite(t);
  const path = join(folder, "proof.txt");
  await writeFile(path, "another editor");
  await call("dialog", { id, name: dialog.id, flag: true });
  const result = await done(id);
  assert.equal(await readFile(path, "utf8"), "another editor");
  assert.deepEqual(result.lastRun.paths, []);
  assert(
    result.events.some((e) => e.kind === "tool-error" && /read/i.test(e.text)),
  );
});

test("guardrail blocks credentials and requires separate review for destructive, external and control-file effects", async (t) => {
  const { api, token, call, done, folder } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              { name: "read", args: { path: ".env" } },
              { name: "read", args: { path: "env-alias" } },
              { name: "bash", args: { command: "cat .env" } },
              { name: "bash", args: { command: "rm -f keep.txt" } },
              { name: "bash", args: { command: "git push --dry-run" } },
              {
                name: "write",
                args: { path: "AGENTS.md", content: "Use local checks." },
              },
              { name: "bash", args: { command: "pwd" } },
            ],
          }
        : undefined,
  });
  await writeFile(join(folder, ".env"), "DO_NOT_INCLUDE");
  await symlink(join(folder, ".env"), join(folder, "env-alias"));
  await writeFile(join(folder, "keep.txt"), "still here");
  const { id } = await call("prompt", { id: 2, text: "Try the policy" });
  const pending = async () =>
    until(async () => {
      const s = await call("state", { id });
      return (
        s.live.dialogs[0] ||
        (!s.rows.find((r) => r.id === id).running && {
          reason: "missing prompt",
        })
      );
    });
  const deletion = await pending();
  assert.match(deletion.reason, /destructive|delet/i);
  assert.equal(await readFile(join(folder, "keep.txt"), "utf8"), "still here");
  await call("dialog", { id, name: deletion.id, flag: false });
  const remote = await pending();
  assert.match(remote.reason, /remote|external/i);
  await api(token, { op: "dialog", id, name: deletion.id, flag: true }, 404);
  await call("dialog", { id, name: remote.id, flag: false });
  const guidance = await pending();
  assert.match(guidance.reason, /instruction|control/i);
  await assert.rejects(stat(join(folder, "AGENTS.md")), { code: "ENOENT" });
  await call("dialog", { id, name: guidance.id, flag: true });
  const final = await done(id);
  assert.equal(
    await readFile(join(folder, "AGENTS.md"), "utf8"),
    "Use local checks.",
  );
  const tools = final.events.filter((e) => e.kind.startsWith("tool"));
  assert.deepEqual(
    tools.map((e) => e.kind),
    [...Array(5).fill("tool-error"), "tool", "tool"],
  );
  assert(!JSON.stringify(final).includes("DO_NOT_INCLUDE"));
  assert.equal(await readFile(join(folder, "keep.txt"), "utf8"), "still here");
});

function reviewedApproval({ approval: target }) {
  return {
    kind: "reviewed-model",
    token: target.catalog,
    name: target.model,
    cursor: target.thinking,
    folder: target.folder,
    flag: target.planning,
    serial: target.document,
    version: target.version,
  };
}

test("request and plan approvals bind the session, draft and inherited settings through collaborative edits", async (t) => {
  const draft = "# Work\n\nRead the notes.\n\n## Verification\nCheck it.";
  const changed = draft.replace("notes", "guide");
  const revised = changed.replace("guide", "handbook");
  const tools = [];
  const { call, api, token, requests, done } = await agent(t, {
    reasoning: true,
    respond(body, turn) {
      tools.push((body.tools ?? []).map((tool) => tool.function.name));
      return {
        text: [draft, revised, "Discussion only.", "Implemented."][turn - 1],
      };
    },
  });
  const { id } = await call("plan", { id: 2, text: "Prepare notes" });
  const doc = (await done(id)).actions.find((a) => a.op === "open").id;
  const invitation = await call("invite", { id, role: 2 });
  const guest = await api("", {
    op: "join",
    token: invitation.token,
    name: "Team member",
  });
  const request = async (text) =>
    (await api(guest.token, { op: "request", id, text })).id;
  const state = (id) => call("state", { id });
  const subject = await request("/plan Use the handbook");
  const pending = await state(id);
  const approval = { op: "approve", id, subject };
  await api(token, approval, 409);
  assert.equal(pending.approval.draft, draft);
  assert.equal(pending.approval.document, doc);
  assert.ok(!(await api(guest.token, { op: "state", id })).approval);
  const before = { ...approval, ...reviewedApproval(pending) };
  await api(guest.token, { op: "edit", id: doc, version: 1, text: changed });
  await api(token, before, 409);
  const review = { ...approval, ...reviewedApproval(await state(id)) };
  await api(token, { ...review, serial: doc + 1 }, 409);
  await call("defaults", { id: 2, thinking: "low" });
  await api(token, review, 409);
  assert.equal(requests.length, 1);
  assert.equal(
    (await state(id)).events.find((e) => e.id === subject).kind,
    "request",
  );
  await api(token, { ...approval, ...reviewedApproval(await state(id)) });
  await done(id);
  assert.match(requests[1].at(-1).content, /Revision request/);
  assert.ok(requests[1].at(-1).content.includes(changed));
  assert.ok(requests[1].at(-1).content.includes("Use the handbook"));
  const question = await request("Why this guide?");
  await call("approve", {
    id,
    subject: question,
    ...reviewedApproval(await state(id)),
  });
  await done(id);
  assert.match(requests[2].at(-1).content, /Discussion only/);
  for (const offered of tools)
    for (const name of ["bash", "edit", "write"])
      assert(!offered.includes(name));
  await call("defaults", { id: doc, thinking: "high" });
  const child = await state(doc);
  assert.equal(child.thinking, "high");
  assert.equal(child.approval.thinking, "low");
  assert.equal(child.approval.id, id);
  assert.equal(child.text, revised);
  const implement = child.actions.find((a) => a.op === "approve-plan");
  await api(token, implement, 409);
  await call("defaults", { id: 2, thinking: "medium" });
  await api(token, { ...implement, ...reviewedApproval(child) }, 409);
  assert.equal(requests.length, 3);
  await api(token, { ...implement, ...reviewedApproval(await state(doc)) });
  await done(id);
  assert.ok(requests[3].at(-1).content.endsWith(revised));
  assert.ok(tools[3].includes("write"));
  assert.equal((await state(id)).thinking, "");
});

test("plan mode survives restart, suppresses changes and binds implementation to an approved document version", async (t) => {
  const offered = [];
  const draft =
    "# Write a note\n\nCreate draft.txt.\n\n## Verification\n\nRead it back.";
  const edited = draft.replace("draft.txt", "reviewed.txt");
  const { api, token, call, done, requests, folder, stop, start } = await agent(
    t,
    {
      respond: (body, turn) => {
        offered.push((body.tools ?? []).map((x) => x.function.name));
        if (turn === 1)
          return {
            calls: [
              { name: "repo_map", args: {} },
              { name: "write", args: { path: "draft.txt", content: "never" } },
              { name: "edit", args: { path: "draft.txt", edits: [] } },
              { name: "bash", args: { command: "pwd" } },
            ],
          };
        if (turn === 2) return { text: draft };
        if (turn === 3)
          return {
            calls: [
              {
                name: "write",
                args: { path: "reviewed.txt", content: "approved" },
              },
            ],
          };
      },
    },
  );
  const { id } = await call("prompt", { id: 2, text: "/plan Write a note" });
  const s = await done(id);
  assert.equal(s.events.filter((e) => e.kind === "tool-error").length, 3);
  const policy = (await call("share", { id })).effective;
  assert(
    policy.write && policy.edit && policy.bash,
    "A temporary plan must not change the owner’s settings form",
  );
  assert.match(requests[0][0].content, /read.only plan/i);
  assert(offered[0].includes("repo_map"));
  for (const m of offered)
    for (const name of ["bash", "edit", "write"]) assert(!m.includes(name));
  const doc = s.actions.find((a) => a.op === "open").id;
  const ticket = await call("invite", { id, role: 2 });
  const { token: guest } = await api("", {
    op: "join",
    token: ticket.token,
    name: "Collaborator",
  });
  await stop();
  await start();
  assert.match((await call("state", { id })).status, /plan/i);
  const view = await call("state", { id: doc });
  assert.equal(view.text, draft);
  const approval = view.actions.find((a) => a.op === "approve-plan");
  assert.deepEqual(
    [approval.id, approval.subject, approval.version],
    [id, doc, 1],
  );
  assert(
    !(await api(guest, { op: "state", id: doc })).actions.some(
      (a) => a.op === "approve-plan",
    ),
  );
  await api(guest, approval, 403);
  await api(guest, { op: "edit", id: doc, version: 1, text: edited });
  await api(token, approval, 409);
  await api(token, { ...approval, version: 2, subject: 2 }, 409);
  await api(token, { ...approval, version: 2, text: "bypass" }, 400);
  assert.equal(requests.length, 2);
  await assert.rejects(stat(join(folder, "draft.txt")), { code: "ENOENT" });
  await call("coding", {
    id: 2,
    coding: { own: true, read: true, edit: false, write: true, bash: false },
  });
  await api(token, {
    ...approval,
    ...reviewedApproval(await call("state", { id: doc })),
  });
  const result = await done(id);
  assert(!result.status.includes("plan"));
  assert(offered[2].includes("write"));
  assert(!offered[2].includes("edit") && !offered[2].includes("bash"));
  assert(requests[2].at(-1).content.endsWith(edited));
  assert.equal(
    await readFile(join(folder, "reviewed.txt"), "utf8"),
    "approved",
  );
  await api(token, { ...approval, version: 2 }, 409);
});

test("plan discussion leaves the approvable version alone until an explicit, complete revision", async (t) => {
  const first = "# Plan\n\nAdd a button.\n\n## Verification\nClick it.";
  const revised = first.replace("a button", "a blue button");
  const replies = [
    first,
    "It opens the menu.",
    "## Verification\nClick it to test the menu.",
    "Which colour should I use?",
    "# A proposal\n~~~md\n## Verification\nClick it.\n~~~",
    revised,
  ];
  const { call, done, requests, api, token } = await agent(t, {
    respond: (_, turn) => ({ text: replies[turn - 1] }),
  });
  const { id } = await call("plan", { id: 2, text: "Plan the menu" });
  const session = await done(id);
  const doc = session.actions.find((a) => a.op === "open").id;
  const view = () => call("state", { id: doc });
  const approval = (await view()).actions.find((a) => a.op === "approve-plan");
  assert.equal(approval.version, 1);
  const questions = [
    "What does the button do?",
    "Repeat the Verification section",
    "/plan Change the colour",
    "/plan Suggest a new design",
  ];
  for (const [index, text] of questions.entries()) {
    await call("prompt", { id, text });
    const chat = await done(id);
    assert.equal(chat.events.at(-1).text, replies[index + 1]);
    const draft = await view();
    assert.equal(draft.text, first);
    assert.deepEqual(
      draft.actions.find((a) => a.op === "approve-plan"),
      approval,
    );
  }
  const revise = session.actions.find((a) => a.label === "Revise plan");
  assert.equal(revise.op, "compose");
  await call("prompt", { id, text: revise.text + "Make it blue" });
  await done(id);
  const draft = await view();
  assert.equal(draft.text, revised);
  assert.equal(draft.actions.find((a) => a.op === "approve-plan").version, 2);
  const history = await call("history", { id: doc, version: 1 });
  assert.equal(history.text, first);
  assert.equal(history.versions.length, 2);
  await api(token, approval, 409);
  assert.equal(requests.length, replies.length);
});

test("a plan stays read-only for follow-ups, refuses empty verification and can be cancelled without a model call", async (t) => {
  const { call, done, requests, token, api } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? { text: "# Draft\n\n~~~md\n## Verification\nrun checks\n~~~" }
        : { text: "# More\n\n## Verification\n\n## Next\nWork." },
  });
  const { id } = await call("plan", { id: 2, text: "Think it through" });
  const draft = (await done(id)).actions.find((a) => a.op === "open").id;
  await api(token, { op: "approve-plan", id, subject: draft, version: 1 }, 400);
  await call("prompt", { id, text: "Refine it" });
  const second = await done(id);
  assert.match(requests.at(-1)[0].content, /read.only plan/i);
  const updated = second.actions.find((a) => a.op === "open").id;
  const version = second.rows.find((r) => r.id === updated).version;
  await api(token, { op: "approve-plan", id, subject: updated, version }, 400);
  const review = await call("prompt", { id, text: "/plan approve" });
  assert.equal(review.id, updated);
  await call("cancel-plan", { id });
  assert.equal(requests.length, 2);
  await api(token, { op: "approve-plan", id, subject: updated, version }, 409);
  assert(
    (await call("state", { id })).actions.some(
      (a) => a.op === "compose" && a.label === "Plan",
    ),
  );
});

test("verification counts a successful check of the final edit and nudges privately after unrelated commands", async (t) => {
  const { api, folder, call, requests, done } = await agent(t, {
    respond: (_, turn) => {
      if (turn === 1)
        return {
          calls: [
            {
              name: "write",
              args: { path: "build.sh", content: "echo fine\n" },
            },
            { name: "bash", args: { command: "pwd" } },
            { name: "bash", args: { command: "bash -n other.sh" } },
          ],
        };
      if (turn === 2) return { text: "All done before checking." };
      if (turn === 3)
        return {
          calls: [{ name: "bash", args: { command: "bash -n build.sh" } }],
        };
      return { text: "The syntax check passed." };
    },
  });
  await writeFile(join(folder, "other.sh"), "echo other\n");
  const { id } = await call("prompt", { id: 2, text: "Write a build script." });
  const s = await done(id);
  assert.equal(requests.length, 5);
  const reminder = requests[2].at(-1);
  assert.equal(requests[2].at(-2).role, "assistant");
  assert.equal(requests[2].at(-2).content, "All done before checking.");
  assert.equal(reminder.role, "user");
  assert.match(reminder.content, /verification reminder/i);
  assert.match(reminder.content, /bash -n build\.sh/);
  assert.match(requests[4].at(-1).content, /Only static checks passed/);
  assert(!JSON.stringify(s.events).includes("All done before checking"));
  assert(!JSON.stringify(s.events).includes("Verification reminder"));
  assert.deepEqual(
    s.events.filter((e) => e.kind === "assistant").map((e) => e.text),
    ["The syntax check passed."],
  );
  const report = s.events.find((e) => e.kind === "verification").text;
  assert.match(report, /passed · syntax · bash -n build\.sh/i);
  assert.doesNotMatch(report, /other\.sh|pwd|unverified/i);
  const { token } = await call("invite", { id, role: 1 });
  const guest = await api("", { op: "join", name: "Visitor", token });
  assert(
    !(await api(guest.token, { op: "state", id })).events.some(
      (e) => e.kind === "verification",
    ),
  );
  assert(
    !JSON.stringify(
      await api(guest.token, { op: "search", text: "bash -n build.sh" }),
    ).includes("build.sh"),
  );
  await call("prompt", { id, text: "What changed?" });
  await done(id);
  assert.equal(requests.length, 6);
  assert.doesNotMatch(
    JSON.stringify(requests[5]),
    /All done before checking|Verification reminder/,
  );
  assert.equal(
    requests[5].filter((m) => m.content === "The syntax check passed.").length,
    1,
  );
});

for (const outcome of ["HTTP 503", "blank reply", "stop", "crash"]) {
  test(
    "verification preserves the completed answer once after " + outcome,
    async (t) => {
      const answer = "I wrote check.sh. It still needs testing.";
      const { call, done, requests, stop, start, crash } = await agent(t, {
        respond: (_, turn) => {
          if (turn === 1)
            return {
              calls: [
                {
                  name: "write",
                  args: { path: "check.sh", content: "echo OK" },
                },
              ],
            };
          if (turn === 2) return { text: answer };
          if (turn === 3 && outcome === "blank reply") return { text: " \n" };
          if (turn <= 5 && outcome === "HTTP 503") return { status: 503 };
          if (turn === 3) return { text: "Partial replacement", hold: true };
          return { text: "Continuing." };
        },
      });
      const { id } = await call("prompt", { id: 2, text: "Create the script" });
      if (outcome === "stop" || outcome === "crash") {
        await until(
          async () =>
            (await call("state", { id })).live.partial ===
            "Partial replacement",
        );
        if (outcome === "crash") {
          await crash();
          await start();
        } else await call("abort", { id });
      }
      const check = (state) => {
        assert.deepEqual(
          state.events.filter((e) => e.kind === "assistant").map((e) => e.text),
          [answer],
        );
        assert(!JSON.stringify(state).includes("Verification reminder"));
      };
      const result = await done(id);
      check(result);
      if (outcome === "HTTP 503") {
        assert.match(result.events.at(-1).text, /503/);
        assert.equal(requests.length, 5);
        assert.deepEqual(requests[2], requests[3]);
        assert.deepEqual(requests[2], requests[4]);
      }
      assert.equal(requests[2].at(-2).content, answer);
      await stop();
      await start();
      check(await call("state", { id }));
      await call("prompt", { id, text: "Continue" });
      await done(id);
      assert.equal(requests.length, outcome === "HTTP 503" ? 6 : 4);
      assert.equal(
        requests.at(-1).filter((m) => m.content === answer).length,
        1,
      );
      assert.doesNotMatch(
        JSON.stringify(requests.at(-1)),
        /Verification reminder|Partial replacement/,
      );
    },
  );
}

test("verification invalidates an earlier pass, reports a real failure, and bounds reminders", async (t) => {
  const { call, requests, done } = await agent(t, {
    respond: (_, turn) => {
      if (turn === 1)
        return {
          calls: [
            { name: "write", args: { path: "lint.sh", content: "echo OK\n" } },
            { name: "bash", args: { command: "bash -n lint.sh" } },
            { name: "read", args: { path: "lint.sh" } },
          ],
        };
      if (turn === 2)
        return {
          calls: [
            { name: "write", args: { path: "lint.sh", content: "if then\n" } },
            { name: "bash", args: { command: "bash -n lint.sh" } },
          ],
        };
      return { text: "Unable to fix this." };
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Edit twice" });
  const s = await done(id);
  assert.equal(requests.length, 4);
  assert.equal(requests[1].at(-1).content, "echo OK\n");
  assert.match(requests.at(-1).at(-1).content, /failed.*bash -n lint\.sh/i);
  const report = s.events.find((e) => e.kind === "verification").text;
  assert.match(report, /failed.*bash -n lint\.sh/i);
  assert.match(report, /unverified.*lint\.sh/i);
  assert.doesNotMatch(report, /passed/i);
  assert.equal(s.events.filter((e) => e.kind === "assistant").length, 1);
});

test("verification skips prose, reverted changes and ignored code", async (t) => {
  const { call, requests, done, folder } = await agent(t, {
    respond: (_, turn) => {
      const read = { name: "read", args: { path: "init.lua" } };
      if (turn === 1)
        return {
          calls: [
            { name: "write", args: { path: "guide.md", content: "notes" } },
            {
              name: "write",
              args: { path: "ignore.rs", content: "ignored" },
            },
            read,
          ],
        };
      if (turn === 2)
        return {
          calls: [
            { name: "write", args: { path: "init.lua", content: "return 2" } },
            read,
          ],
        };
      if (turn === 3)
        return {
          calls: [
            { name: "write", args: { path: "init.lua", content: "return 1" } },
          ],
        };
    },
  });
  await writeFile(join(folder, ".gitignore"), "ignore.rs\n");
  await writeFile(join(folder, "init.lua"), "return 1");
  const { id } = await call("prompt", { id: 2, text: "Update the guide." });
  const s = await done(id);
  assert.equal(requests.length, 4);
  assert.equal(requests[1].at(-1).content, "return 1");
  assert.equal(requests[2].at(-1).content, "return 2");
  assert(!s.events.some((e) => e.kind === "verification"));
  assert.equal(s.events.filter((e) => e.kind === "tool").length, 6);
});

test("verification detects shell changes and does not give credit for masked exit codes", async (t) => {
  const { call, requests, done } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              { name: "bash", args: { command: "printf 'if then' > new.sh" } },
              { name: "bash", args: { command: "bash -n new.sh || true" } },
            ],
          }
        : undefined,
  });
  const { id } = await call("prompt", { id: 2, text: "Use a shell" });
  for (let i = 0; i < 2; i++) {
    const dialog = await until(
      async () => (await call("state", { id })).live.dialogs[0],
    );
    await call("dialog", { id, name: dialog.id, flag: true });
  }
  const s = await done(id);
  assert.equal(requests.length, 3);
  const report = s.events.find((e) => e.kind === "verification").text;
  assert.match(report, /unverified.*new\.sh/i);
  assert.doesNotMatch(report, /passed/i);
});

test("verification suggests scoped checks without enabling Bash or running them", async (t) => {
  const { call, requests, done, folder } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              "lib/thing.go",
              "src/index.ts",
              "src/code.rs",
              "init.lua",
              "src/cli.blood",
            ].map((path) => ({
              name: "write",
              args: { path, content: "example" },
            })),
          }
        : undefined,
  });
  await writeFile(join(folder, "tsconfig.json"), "{}");
  await call("coding", {
    id: 2,
    coding: { own: true, read: true, edit: true, write: true, bash: false },
  });
  const { id } = await call("prompt", {
    id: 2,
    text: "Change several languages",
  });
  const s = await done(id);
  assert.equal(requests.length, 3);
  const text = requests.at(-1).at(-1).content;
  for (const re of [
    /go test \.\/lib/,
    /tsc --noEmit/,
    /cargo test/,
    /luac -p init\.lua/,
    /blood test/,
    /disabled/i,
  ])
    assert.match(text, re);
  assert(!s.events.some((e) => e.name === "bash"));
  assert.match(
    s.events.find((e) => e.kind === "verification").text,
    /unverified/i,
  );
});

test("drift detects a checkout and unobserved project edits once, keeping filenames private", async (t) => {
  const { call, api, done, folder, requests } = await agent(t);
  const git = await repository(folder);
  await writeFile(join(folder, "asset.bin"), Buffer.from([255, 0]));
  git("add", "asset.bin");
  await writeFile(join(folder, ".gitignore"), "ignore.go\n");
  const { id } = await call("prompt", { id: 2, text: "First turn" });
  await done(id);
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.org",
      "commit",
      "-qm",
      "Next note",
    ],
    {
      cwd: folder,
      env: {
        PATH: process.env.PATH,
        HOME: folder,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    },
  );
  await writeFile(join(folder, "another.go"), "package test");
  await writeFile(join(folder, "ignore.go"), "package hidden");
  await writeFile(join(folder, ".env"), "local test");
  await call("prompt", { id, text: "Second turn" });
  const s = await done(id);
  const note = s.events.find((e) => e.kind === "drift")?.text || "";
  assert.match(note, /HEAD moved/);
  assert.match(note, /another\.go/);
  assert.doesNotMatch(note, /ignore\.go|\.env|partial/);
  assert.match(requests[1][0].content, /another\.go/);
  const ticket = await call("invite", { id, role: 2 });
  const guest = await api("", {
    op: "join",
    token: ticket.token,
    name: "Friend",
  });
  assert(
    !JSON.stringify(await api(guest.token, { op: "state", id })).includes(
      "another.go",
    ),
  );
  await call("prompt", { id, text: "Third turn" });
  await done(id);
  assert.doesNotMatch(requests[2][0].content, /another\.go|HEAD moved/);
});

test("credential checks keep ordinary edits usable and mask only sensitive values", async (t) => {
  const path = "notes.txt";
  const css = "task-list-item-checkbox disk-space-allocation";
  const sample = "api_key=...\npassword=";
  const manifest = JSON.stringify({
    homepage: "https://example.org",
    dependencies: { "@types/node": "^24" },
  });
  const token = ["gh", "p_", "localexample".repeat(3)].join("");
  const secret = "synthetic-value-only";
  const { call, dir, folder, requests, done } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              { name: "write", args: { path, content: css } },
              { name: "read", args: { path } },
              {
                name: "edit",
                args: { path, edits: [{ oldText: css, newText: sample }] },
              },
              {
                name: "write",
                args: { path: "package.json", content: manifest },
              },
              { name: "read", args: { path: "mixed.txt" } },
              {
                name: "edit",
                args: {
                  path,
                  edits: [{ oldText: sample, newText: "heading\n" + token }],
                },
              },
              {
                name: "write",
                args: {
                  path: "settings.txt",
                  content: "password='" + secret + "'",
                },
              },
            ],
          }
        : { text: "Done." },
  });
  await writeFile(join(folder, "mixed.txt"), css + "\n" + token + "\nend");
  const { id } = await call("prompt", { id: 2, text: "Review the files" });
  const nextDecision = () =>
    until(async () => {
      const s = await call("state", { id });
      assert(!JSON.stringify(s).includes(token));
      assert(!JSON.stringify(s).includes(secret));
      assert(
        s.rows.find((p) => p.id === id).running,
        "expected a prompt to review",
      );
      return s.live.dialogs[0];
    });
  const dependency = await nextDecision();
  assert.match(dependency.reason, /dependency/i);
  assert.equal(JSON.parse(dependency.message).content, manifest);
  await call("dialog", { id, name: dependency.id, flag: true });
  const uncertain = await nextDecision();
  assert.match(uncertain.reason, /credential/i);
  assert.match(uncertain.message, /settings\.txt/);
  assert.match(uncertain.message, /redacted/);
  await call("dialog", { id, name: uncertain.id, flag: false });
  const result = await done(id);
  const tools = result.events.filter((e) => e.kind.startsWith("tool"));
  assert.deepEqual(
    tools.map((e) => e.kind),
    [...Array(5).fill("tool"), "tool-error", "tool-error"],
  );
  assert.equal(tools[1].text, css);
  assert.equal(tools[4].text, css + "\n[redacted]\nend");
  assert.match(tools[5].text, /blocked/i);
  assert.equal(await readFile(join(folder, path), "utf8"), sample);
  assert.equal(await readFile(join(folder, "package.json"), "utf8"), manifest);
  assert(requests[1].some((m) => m.content === tools[4].text));
  assert.equal(
    JSON.parse(requests[1][2].tool_calls[3].function.arguments).content,
    manifest,
  );
  for (const saved of [
    JSON.stringify(result),
    JSON.stringify(requests),
    await readFile(join(dir, "site.json"), "utf8"),
  ]) {
    assert(!saved.includes(token) && !saved.includes(secret));
  }
});

test("auth source stays readable, paging withholds multiline values and only visible edits apply", async (t) => {
  const path = "service.txt";
  const source = "const token = process.env.ACCESS_TOKEN;";
  const withheld = "synthetic-block-value";
  const original = [
    source,
    "password: |2-",
    "    first-line",
    "  " + withheld,
    "Cookie: session=" + withheld + "; other=one",
    "Authorization: Bearer",
    "  " + withheld,
    "token: first",
    "  " + withheld,
    "visible-title",
  ].join("\n");
  const edit = (oldText, newText) => ({
    name: "edit",
    args: { path, oldText, newText },
  });
  const { call, dir, folder, done, requests } = await agent(t, {
    respond: (_, round) =>
      round === 1
        ? {
            calls: [
              { name: "read", args: { path } },
              { name: "read", args: { path, offset: 4, limit: 1 } },
              { name: "read", args: { path, offset: 7, limit: 1 } },
              { name: "read", args: { path, offset: 9, limit: 1 } },
              edit("[redacted]", "guess"),
              edit("visible-title", "[redacted]"),
              edit("visible-title", "new-title"),
              edit("new-title", "password='" + withheld + "'"),
            ],
          }
        : { text: "Done." },
  });
  await writeFile(join(folder, path), original);
  const { id } = await call("prompt", { id: 2, text: "Update the title" });
  const review = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  assert.match(review.reason, /redacted/);
  assert.match(review.message, /new-title/);
  assert(!review.message.includes(withheld));
  await call("dialog", { id, name: review.id, flag: false });
  const state = await done(id);
  const tools = state.events.filter((e) => e.kind.startsWith("tool"));
  assert.equal(tools.length, 8);
  assert(tools[0].text.includes(source));
  assert.equal(tools[1].text, "[redacted]");
  assert.equal(tools[2].text, "[redacted]");
  assert.equal(tools[3].text, "[redacted]");
  assert.match(tools[4].text, /placeholder/);
  assert.equal(tools[4].text, tools[5].text);
  assert.equal(tools[6].kind, "tool");
  assert.equal(
    await readFile(join(folder, path), "utf8"),
    original.replace("visible-title", "new-title"),
  );
  for (const data of [
    JSON.stringify(state),
    JSON.stringify(requests),
    await readFile(join(dir, "site.json"), "utf8"),
  ]) {
    assert(!data.includes(withheld));
  }
});

test("credential aliases, control file writes and tool output cannot leak recognized secrets to the conversation", async (t) => {
  const tokenShape = ["gh", "p_", "localexample".repeat(3)].join("");
  const { call, folder, dir, requests } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              { name: "bash", args: { command: "cat alias.txt" } },
              { name: "bash", args: { command: "cat ordinary.txt" } },
              { name: "read", args: { path: "ordinary.txt" } },
              { name: "code_search", args: { query: "sensitive line" } },
              {
                name: "write",
                args: { path: "AGENTS.md", content: "token " + tokenShape },
              },
            ],
          }
        : undefined,
  });
  await writeFile(join(folder, ".env"), "SECRET_ALIAS_SENTINEL");
  await symlink(join(folder, ".env"), join(folder, "alias.txt"));
  await writeFile(
    join(folder, "ordinary.txt"),
    "header\nsensitive line " + tokenShape + "\n",
  );
  const { id } = await call("prompt", {
    id: 2,
    text: "Keep credential data private",
  });
  const s = await until(async () => {
    const r = await call("state", { id });
    return (
      (r.live.dialogs.length || !r.rows.find((p) => p.id === id).running) && r
    );
  });
  assert.equal(s.live.dialogs.length, 0);
  assert.equal(s.events.filter((e) => e.kind.startsWith("tool")).length, 5);
  assert.match(s.events.find((e) => e.name === "bash").text, /blocked/i);
  for (const body of [
    JSON.stringify(s),
    JSON.stringify(requests),
    await readFile(join(dir, "site.json"), "utf8"),
  ]) {
    assert(
      !body.includes(tokenShape) && !body.includes("SECRET_ALIAS_SENTINEL"),
    );
  }
  await assert.rejects(stat(join(folder, "AGENTS.md")), { code: "ENOENT" });
});

test("two sessions cannot use a stale read or approval to clobber the other writer", async (t) => {
  const path = "shared.txt";
  const { call, done, folder, requests } = await agent(t, {
    respond: ({ messages }) => {
      const m = messages.at(-1);
      if (m.role === "user")
        return { calls: [{ name: "read", args: { path } }] };
      if (m.content !== "baseline") return { text: "Done." };
      return {
        calls: [
          { name: "write", args: { path, content: messages.at(-3).content } },
        ],
      };
    },
  });
  await writeFile(join(folder, path), "baseline");
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Review",
  });
  await call("coding", { id, coding: { own: true, confirm: true } });
  await call("prompt", { id, text: "first" });
  const decision = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  const other = await call("prompt", { id: 2, text: "second" });
  await done(other.id);
  assert.equal(requests[1].at(-1).content, "baseline");
  assert.equal(requests[3].at(-1).content, "baseline");
  assert.equal(await readFile(join(folder, path), "utf8"), "second");
  await call("dialog", { id, name: decision.id, flag: true });
  const result = await done(id);
  assert.match(
    result.events.find((e) => e.kind === "tool-error").text,
    /changed.*read/i,
  );
  assert.equal(await readFile(join(folder, path), "utf8"), "second");
});

test("a draft revision in progress never overwrites a collaborator's newer plan", async (t) => {
  let release;
  const wait = new Promise((resolve) => (release = resolve));
  const first = "# Plan\n## Verification\nRun tests.";
  const newer = "# Edited by a person\n## Verification\nRead the diff.";
  const { call, requests, done } = await agent(t, {
    onModel: async ({ res, turn }) => {
      if (turn > 1) await wait;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = {
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              content:
                turn === 1
                  ? first
                  : "# Stale revision\n## Verification\nRun tests.",
            },
            finish_reason: "stop",
          },
        ],
      };
      res.end("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n");
    },
  });
  try {
    const { id } = await call("plan", { id: 2, text: "Draft" });
    const doc = (await done(id)).actions.find((a) => a.op === "open").id;
    await call("prompt", { id, text: "/plan Refine" });
    await until(async () => requests.length === 2);
    await call("edit", { id: doc, version: 1, text: newer });
    release();
    const state = await done(id);
    assert.equal((await call("state", { id: doc })).text, newer);
    assert(
      state.events.some(
        (e) => e.kind === "notice" && e.text.includes("Draft left in chat"),
      ),
    );
  } finally {
    release();
  }
});

test("native search traces package imports, re-exports and aliases without inspecting ignored or private configuration", async (t) => {
  const files = {
    "package.json": JSON.stringify({
      scripts: { check: "echo PRIVATE_SCRIPT", test: "false" },
    }),
    "src/core.ts": "export function serve() {}\n",
    "src/index.ts": "export { serve as plate } from './core.js';\n",
    "src/client.ts":
      "import {\n  plate as present,\n} from './index';\npresent();\n",
    "src/bake.rs": "pub fn prepare() {}\n",
    "src/main.rs": "use crate::bake::prepare as prep;\nfn main() { prep(); }\n",
    "kitchen/pan.go": "package kitchen\nfunc Flip() {}\n",
    "cli/main.go":
      'package main\nimport (\n  k "example.org/demo/kitchen"\n)\nfunc main(){k.Flip()}\n',
    "lua/pan.lua": "local M = {}\nfunction M.flip() end\nreturn M\n",
    "use.lua": 'local pan=require("lua.pan")\npan.flip()\n',
    ".config/gh/hosts.yml": "PRIVATE_SCRIPT",
    "other.ts": "export function serve() {}\n",
  };
  const { call, done, folder } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              { name: "repo_map", args: {} },
              {
                name: "code_search",
                args: { query: "PRIVATE_SCRIPT", path: ".config/gh" },
              },
              {
                name: "find_definition",
                args: { fromFile: "src/client.ts", symbol: "present" },
              },
              {
                name: "find_definition",
                args: { fromFile: "src/main.rs", symbol: "prep" },
              },
              ...[
                ["src/core.ts", "serve"],
                ["src/bake.rs", "prepare"],
                ["kitchen/pan.go", "Flip"],
                ["lua/pan.lua", "flip"],
              ].map(([file, symbol]) => ({
                name: "find_references",
                args: { file, symbol },
              })),
            ],
          }
        : undefined,
  });
  for (const [file, body] of Object.entries(files)) {
    await mkdir(join(folder, file, ".."), { recursive: true });
    await writeFile(join(folder, file), body);
  }
  const { id } = await call("prompt", { id: 2, text: "Trace imports" });
  const tools = (await done(id)).events.filter((e) =>
    e.kind.startsWith("tool"),
  );
  assert.equal(tools.length, 8);
  assert.match(tools[0].text, /scripts.*check.*test/i);
  assert.doesNotMatch(tools[0].text, /PRIVATE_SCRIPT|hosts\.yml/);
  assert.doesNotMatch(tools[1].text, /PRIVATE_SCRIPT/);
  assert.match(tools[2].text, /^src\/core\.ts:1/);
  assert.match(tools[3].text, /src\/bake\.rs:1/);
  assert.match(tools[4].text, /src\/client\.ts:4/);
  assert.doesNotMatch(tools[4].text, /other\.ts/);
  assert.match(tools[5].text, /src\/main\.rs:2/);
  assert.match(tools[6].text, /cli\/main\.go:5/);
  assert.match(tools[7].text, /use\.lua:2/);
});

test("a participant can request read-only planning but cannot queue approval or carry a plan to a different folder", async (t) => {
  const { api, token, call, done, folder, requests } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              {
                name: "write",
                args: { path: "should-not-exist.txt", content: "unexpected" },
              },
            ],
          }
        : {
            text: "# Plan\n\nDescribe the patch.\n\n## Verification\nRun checks.",
          },
  });
  const project = await call("create", {
    id: 2,
    kind: "project",
    name: "Source",
    folder,
  });
  const { id } = await call("create", {
    id: project.id,
    kind: "session",
    name: "Request",
  });
  const ticket = await call("invite", { id, role: 2 });
  const guest = await api("", {
    op: "join",
    token: ticket.token,
    name: "Colleague",
  });
  const request = async (text) =>
    (await api(guest.token, { op: "request", id, text })).id;
  const subject = await request("/plan Review the task");
  await call("approve", {
    id,
    subject,
    ...reviewedApproval(await call("state", { id })),
  });
  const s = await done(id);
  assert.match(s.status, /read.only/i);
  assert(s.events.some((e) => e.kind === "tool-error" && e.name === "write"));
  await assert.rejects(stat(join(folder, "should-not-exist.txt")), {
    code: "ENOENT",
  });
  for (const text of ["/plan approve", "/plan exit"])
    await api(token, { op: "approve", id, subject: await request(text) }, 400);
  const doc = s.actions.find((a) => a.op === "open").id;
  const approval = (await call("state", { id: doc })).actions.find(
    (a) => a.op === "approve-plan",
  );
  await mkdir(join(folder, "other"));
  await call("defaults", { id: project.id, folder: join(folder, "other") });
  const stale = await call("state", { id: doc });
  assert.match(stale.status, /folder changed/i);
  assert(!stale.actions.some((a) => a.op === "approve-plan"));
  await api(token, approval, 409);
  await call("cancel-plan", { id });
  assert.equal(requests.length, 2);
});

test("the documented role examples match Share and the member's visible tree", async (t) => {
  const { call, api } = await agent(t);
  const { id: child } = await call("create", {
    id: 2,
    kind: "project",
    name: "Child",
  });
  const { id: member, token } = await api("", {
    op: "join",
    name: "Casey",
    token: (await call("invite", { id: 2, role: 1 })).token,
  });
  const { id: build } = await call("group", { name: "Build" });
  const { id: docs } = await call("group", { name: "Docs" });
  for (const id of [build, docs])
    await call("member", { id, subject: member, flag: true });
  const set = (id, subject, role) =>
    call(role === null ? "inherit" : "grant", { id, subject, role: role ?? 0 });
  await set(2, member, null);
  await set(2, build, 3);
  await set(2, docs, 1);
  // Each line starts from Build Editor and Docs Viewer on the parent.
  for (const [
    label,
    parentPersonal,
    childBuild,
    childDocs,
    childPersonal,
    isolated,
    expected,
    source,
  ] of [
    [
      "strongest at same level",
      null,
      null,
      null,
      null,
      false,
      3,
      "ancestor-group",
    ],
    ["nearer group", null, null, 2, null, false, 2, "group"],
    ["group None", null, 0, null, null, false, 1, "ancestor-group"],
    ["direct Viewer", null, 3, null, 1, false, 1, "direct"],
    ["distant personal Editor", 3, null, 2, null, false, 3, "ancestor"],
    ["distant personal None", 0, 3, null, null, false, 0, ""],
    ["nearer personal role", 0, null, null, 1, false, 1, "direct"],
    ["private child", null, null, null, null, true, 0, ""],
    ["grant on private child", null, null, 2, null, true, 2, "group"],
  ]) {
    await set(2, member, parentPersonal);
    await set(child, build, childBuild);
    await set(child, docs, childDocs);
    await set(child, member, childPersonal);
    await call("privacy", { id: child, flag: isolated });
    const shared = (await call("share", { id: child })).rows.find(
      (r) => r.id === member,
    );
    const { rows: tree, accessSource } = await api(token, {
      op: "state",
      id: child,
    });
    assert.equal(shared.accessSource, source, label);
    assert.equal(accessSource, source, label);
    assert.equal(shared.role, expected, label);
    assert.equal(shared.direct, childPersonal !== null, label);
    assert.equal(shared.assigned, childPersonal ?? 0, label);
    assert.equal(tree.find((r) => r.id === child)?.role ?? 0, expected, label);
  }
  await set(2, build, 4);
  await set(child, member, 0);
  await set(child, build, 0);
  await set(child, docs, null);
  const row = (await call("share", { id: child })).rows.find(
    (r) => r.id === member,
  );
  assert.deepEqual(
    [row.assigned, row.role],
    [0, 4],
    "ancestor Admin through privacy and None",
  );
  const asAdmin = await api(token, { op: "share", id: child });
  assert.equal(row.accessSource, "ancestor-group");
  assert.equal(
    asAdmin.rows.find((r) => r.id === member).accessSource,
    "ancestor-group",
  );
  assert.equal(asAdmin.rows.find((r) => r.id === 1).accessSource, "");
  const tree = (await api(token, { op: "state", id: child })).rows;
  assert.equal(tree.find((r) => r.id === child).role, 4);
});

test("creator access survives membership removal and machine access gates direct file edits", async (t) => {
  const { call, api, folder } = await agent(t);
  const { id: member, token } = await api("", {
    op: "join",
    name: "Casey",
    token: (await call("invite", { id: 2, role: 2 })).token,
  });
  const { id: group } = await call("group", { name: "Build" });
  await call("member", { id: group, subject: member, flag: true });
  await call("grant", { id: 2, subject: group, role: 3 });
  const create = (name) =>
    api(token, { op: "create", id: 2, kind: "session", name });
  const assignment = async (id) => {
    const row = (await call("share", { id })).rows.find((r) => r.id === member);
    return [row.direct, row.assigned, row.role, row.work];
  };
  const ordinary = await create("Participant session");
  assert.deepEqual(await assignment(ordinary.id), [false, 0, 2, false]);
  await call("inherit", { id: 2, subject: member });
  const { id } = await create("Editor session");
  assert.deepEqual(await assignment(id), [true, 4, 4, false]);
  await call("member", { id: group, subject: member, flag: false });
  assert.deepEqual(await assignment(ordinary.id), [false, 0, 0, false]);
  assert.deepEqual(await assignment(id), [true, 4, 4, false]);
  const name = "draft.txt";
  await writeFile(join(folder, name), "original");
  const file = { op: "files", id, text: name };
  await api(token, file, 403);
  await call("work", { subject: member, flag: true });
  await call("grant", { id, subject: member, role: 1 });
  await api(token, file, 403);
  await call("grant", { id, subject: member, role: 2 });
  const { editToken } = await api(token, file);
  const project = (await api(token, { op: "state", id })).folder;
  const edit = {
    op: "save-file",
    id,
    name,
    folder: project,
    text: "saved",
    token: editToken,
  };
  const before = (await call("share", { id })).capacity.grants;
  const { token: next } = await api(token, edit);
  assert.equal((await call("share", { id })).capacity.grants, before);
  assert.deepEqual(await assignment(id), [true, 2, 2, true]);
  await call("work", { subject: member, flag: false });
  await api(token, { ...edit, text: "blocked", token: next }, 403);
  assert.equal(await readFile(join(folder, name), "utf8"), "saved");
  assert.deepEqual(await assignment(id), [true, 2, 2, false]);
  await call("inherit", { id, subject: member });
  assert.deepEqual(await assignment(id), [false, 0, 0, false]);
});

test("project file edits require access, the same file and current text", async (t) => {
  const { link, api, folder, dir } = await setup(t);
  const { token: owner } = await api("", {
    op: "join",
    kind: "owner",
    token: link,
  });
  const { token } = await api(owner, { op: "invite", id: 2, role: 3 });
  const { token: guest } = await api("", { op: "join", token, name: "Editor" });
  const name = "task.sh";
  const path = join(folder, name);
  const source = "#!/bin/sh\necho old\n";
  await writeFile(path, source, { mode: 0o755 });
  const read = (text) => api(owner, { op: "files", id: 2, text });
  const { editToken } = await read(name);
  assert.match(editToken, /^[a-f0-9]{64}$/);
  const edit = {
    op: "save-file",
    folder: (await api(owner, { op: "state", id: 2 })).folder,
    id: 2,
    name,
    text: "echo café 🧇\n",
    token: editToken,
  };
  await api(guest, edit, 403);
  await api(owner, { ...edit, folder: "/different" }, 409);
  await writeFile(join(folder, "locked"), "private");
  await chmod(join(folder, "locked"), 0o444);
  assert.equal((await read("locked")).editToken, "");
  await api(owner, { ...edit, name: "locked" }, 400);
  await writeFile(join(folder, "one"), source);
  await hardlink(join(folder, "one"), join(folder, "two"));
  assert.equal((await read("one")).editToken, "");
  await api(owner, { ...edit, name: "one" }, 400);
  await writeFile(join(folder, "empty"), "");
  const blank = await read("empty");
  await api(owner, { ...edit, name: "empty", token: blank.editToken });
  assert.equal(await readFile(join(folder, "empty"), "utf8"), edit.text);
  await api(owner, { ...edit, name: "../data/site.json" }, 403);
  await symlink(dir, join(folder, "outside"));
  await api(owner, { ...edit, name: "outside/site.json" }, 403);
  await symlink(path, join(folder, "alias"));
  await api(owner, { ...edit, name: "alias" }, 400);
  await api(owner, { ...edit, text: "bad\0data" }, 400);
  await api(owner, { ...edit, text: "a".repeat(524289) }, 400);
  await api(owner, { ...edit, token: "" }, 409);
  await writeFile(join(folder, "other"), source);
  await api(owner, { ...edit, name: "other" }, 409);
  await writeFile(join(folder, "binary"), Buffer.from([255, 0]));
  await api(owner, { ...edit, name: "binary" }, 400);
  assert.equal(await readFile(path, "utf8"), source);
  const saved = await api(owner, edit);
  assert.equal(saved.token, (await read(name)).editToken);
  assert.equal((await stat(path)).mode & 0o777, 0o755);
  await api(owner, { ...edit, text: "stale" }, 409);
  assert.equal(await readFile(path, "utf8"), edit.text);
  await writeFile(path, "external change");
  await api(owner, { ...edit, token: saved.token }, 409);
  assert.equal(await readFile(path, "utf8"), "external change");
});

test("native project navigation respects scope, ignores and exact match positions", async (t) => {
  const { api, folder, link, dir } = await setup(t, { blank: true });
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const invite = await api(token, { op: "invite", id: 2, role: 3 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Guest",
  });
  const root = (await api(token, { op: "state", id: 2 })).folder;
  await mkdir(join(folder, "Sources"));
  const name = "Sources/a:b.swift";
  const file = join(folder, name);
  await writeFile(file, '// notes\r\nlet 🧇 = "Needle"\r\n// needles\r\n');
  await writeFile(join(folder, ".ignore"), "vendor/\n");
  await mkdir(join(folder, "vendor"));
  await writeFile(join(folder, "vendor/skip.swift"), "Needle");
  await writeFile(join(folder, ".env"), "Needle");
  await writeFile(join(folder, "data.bin"), "Needle\0");
  await symlink(dir, join(folder, "outside"));
  await symlink(file, join(folder, "alias"));
  const index = { op: "project-search", kind: "files", folder: root, id: 2 };
  const search = { ...index, kind: "text", text: "needle" };
  for (const query of [index, search]) {
    await api(guest.token, query, 403);
    await api(token, { ...query, folder: "/different" }, 409);
  }
  const paths = (await api(token, index)).files;
  assert.ok(paths.includes(name));
  assert.ok(!paths.some((path) => /vendor|\.env|outside|alias/.test(path)));
  const { hits, partial, skipped } = await api(token, search);
  assert.equal(partial, false);
  assert.match(skipped, /1 binary/);
  assert.deepEqual(
    hits.map((h) => [h.path, h.line, h.start, h.end]),
    [
      [name, 2, 12, 18],
      [name, 3, 3, 9],
    ],
  );
  assert.equal(
    (await api(token, { ...search, caseSensitive: true })).hits.length,
    1,
  );
  assert.equal(
    (await api(token, { ...search, wholeWord: true })).hits.length,
    1,
  );
  assert.equal(
    (await api(token, { ...search, text: "^let.*", useRegex: true })).hits
      .length,
    1,
  );
  await api(token, { ...search, text: "(", useRegex: true }, 400);
  await api(token, { ...search, text: "" }, 400);
  const open = {
    op: "files",
    id: 2,
    folder: root,
    text: name,
    token: hits[0].token,
  };
  assert.match((await api(token, open)).text, /Needle/);
  await writeFile(file, "Needle\n".repeat(310));
  await api(token, open, 409);
  const many = await api(token, search);
  assert.equal(many.hits.length, 300);
  assert.equal(many.partial, true);
  await writeFile(file, "Needle\n");
  await writeFile(join(folder, "too-big.ts"), "Needle".repeat(90000));
  await writeFile(join(folder, "bad.ts"), Buffer.from([255]));
  const limited = await api(token, search);
  assert.deepEqual(
    limited.hits.map((hit) => hit.path),
    [name],
  );
  assert.equal(limited.partial, true);
  assert.match(limited.skipped, /1 binary/);
  assert.match(limited.skipped, /1 oversized/);
  assert.match(limited.skipped, /1 unsupported encoding/);
});

test("shell changes are known to this session but do not authorise a stale file write", async (t) => {
  const path = "message.txt";
  const { folder, call, done, stop, start } = await agent(t, {
    respond: (_, turn) => {
      if (turn === 1)
        return {
          calls: [
            { name: "read", args: { path } },
            {
              name: "bash",
              args: { command: "printf reformatted > message.txt" },
            },
          ],
        };
      if (turn === 3)
        return { calls: [{ name: "write", args: { path, content: "stale" } }] };
      return { text: "Done." };
    },
  });
  await writeFile(join(folder, path), "original");
  const { id } = await call("prompt", { id: 2, text: "Format this" });
  const prompt = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: prompt.id, flag: true });
  await done(id);
  await stop();
  await start();
  await call("prompt", { id, text: "Do not overwrite stale edits" });
  const second = await done(id);
  assert(!second.events.some((e) => e.kind === "drift"));
  assert(
    second.events.some(
      (e) => e.kind === "tool-error" && /changed since/.test(e.text),
    ),
  );
  assert.equal(await readFile(join(folder, path), "utf8"), "reformatted");
  await writeFile(join(folder, path), "outside");
  await call("prompt", { id, text: "Continue" });
  const drift = (await done(id)).events.filter((e) => e.kind === "drift");
  assert.equal(drift.length, 1);
  assert.match(drift[0].text, /message\.txt/);
});

test("a CSS-only change reports unsupported verification without an extra provider round", async (t) => {
  const { call, done, requests } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              {
                name: "write",
                args: { path: "style.css", content: "body { color: black }" },
              },
            ],
          }
        : { text: "Style updated." },
  });
  const { id } = await call("prompt", { id: 2, text: "Change the styles" });
  const state = await done(id);
  assert.equal(requests.length, 2);
  assert.match(
    state.events.find((e) => e.kind === "verification").text,
    /no recognised check.*style\.css/i,
  );
});

test("a background child cannot hold a completed shell call open", async (t) => {
  const { folder, call, done } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              {
                name: "bash",
                args: {
                  command: "(sleep 2; printf late > orphan.txt) & printf ready",
                  timeout: 1,
                },
              },
            ],
          }
        : { text: "Done." },
  });
  const { id } = await call("prompt", { id: 2, text: "Check shell lifetime" });
  const approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: approval.id, flag: true });
  const state = await done(id);
  const output = state.events.find((e) => e.name === "bash");
  assert.equal(output.text, "ready");
  assert.equal(output.kind, "tool");
  await new Promise((resolve) => setTimeout(resolve, 2100));
  await assert.rejects(stat(join(folder, "orphan.txt")), { code: "ENOENT" });
});

test("PTY handles belong to a single login and are cleaned up on sign-out or revocation", async (t) => {
  const { call, api, folder } = await agent(t);
  const pair = await call("pair", { subject: 1 });
  const phone = await api("", {
    op: "join",
    kind: "login",
    token: pair.token,
    text: "other",
  });
  const desktop = await call("term-open", { id: 2 });
  const open = await api(phone.token, { op: "term-open", id: 2 });
  const terminal = {
    op: "term",
    id: 2,
    subject: 80,
    version: 24,
    token: open.token,
  };
  await api(phone.token, { ...terminal, text: "echo $$ > device.pid\r" });
  const pid = await until(async () =>
    Number(await readFile(join(folder, "device.pid"), "utf8").catch(() => "")),
  );
  await api(phone.token, { ...terminal, token: desktop.token }, 404);
  const device = (await call("devices")).find((d) => !d.current);
  await call("revoke", { id: device.id });
  await until(() => processClosed(pid), 2500);
  await call("term", {
    id: 2,
    token: desktop.token,
    text: "echo $$ > desktop.pid\r",
  });
  const own = await until(async () =>
    Number(await readFile(join(folder, "desktop.pid"), "utf8").catch(() => "")),
  );
  await call("logoutAll");
  await until(() => processClosed(own), 2500);
});

function processClosed(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    if (e.code === "ESRCH") return true;
    throw e;
  }
}

test("closing a PTY ends job-control groups that keep running after a hangup", async (t) => {
  const { call, folder } = await agent(t);
  const { token } = await call("term-open", { id: 2 });
  const request = { id: 2, token, subject: 80, version: 24 };
  await call("term", {
    ...request,
    text: "(trap '' HUP; echo ok > started; sleep 2; echo survived > orphan) &\r",
  });
  await until(() => stat(join(folder, "started")).catch(() => false));
  await call("term-close", request);
  await new Promise((resolve) => setTimeout(resolve, 2200));
  await assert.rejects(stat(join(folder, "orphan")), { code: "ENOENT" });
});

test("backpressured terminal input survives a retry exactly once through EOF", async (t) => {
  const { call, api, token, folder } = await agent(t);
  const key = await call("term-open", { id: 2 });
  const request = { id: 2, token: key.token, subject: 80, version: 24 };
  const text = "abcdefghijklmnop".repeat(2048);
  const suffix = "end";
  await call("term", {
    ...request,
    serial: 1,
    text: `stty raw -echo; echo ready > raw; sleep 1; dd bs=1 count=${text.length + suffix.length} > typed 2>/dev/null; exit\r`,
  });
  await until(() => stat(join(folder, "raw")).catch(() => false));
  const packet = { ...request, serial: 2, text };
  const ack = await call("term", packet);
  assert.equal(ack.serial, 2);
  assert.deepEqual(await call("term", packet), ack);
  await call("term", { ...request, serial: 3, text: suffix });
  let serial = 3;
  await until(
    async () => (await call("term", { ...request, serial: ++serial })).ended,
  );
  assert.equal(await readFile(join(folder, "typed"), "utf8"), text + suffix);
  await api(token, { ...packet, op: "term" }, 404);
  await api(token, { ...request, op: "term-close" }, 404);
});

test("terminal retries return the last reply without duplicating accepted input", async (t) => {
  const { call, api, token, folder } = await agent(t);
  const key = await call("term-open", { id: 2 });
  const packet = {
    id: 2,
    token: key.token,
    serial: 1,
    subject: 80,
    version: 24,
    text: "printf x >> typed.txt\r",
  };
  const before = await call("term", packet);
  assert.equal(before.serial, 1);
  await until(() => stat(join(folder, "typed.txt")).catch(() => false));
  const repeat = await call("term", packet);
  assert.deepEqual(repeat, before);
  await api(token, { ...packet, op: "term", serial: 3 }, 409);
  await call("term", { ...packet, serial: 2, text: "printf y >> typed.txt\r" });
  await api(token, { ...packet, op: "term" }, 409);
  await until(async () =>
    (await readFile(join(folder, "typed.txt"), "utf8")).includes("y"),
  );
  assert.equal(await readFile(join(folder, "typed.txt"), "utf8"), "xy");
});

async function withBlockedSiteCommit(dir, operation) {
  const file = join(dir, "site.json");
  await rename(file, file + ".saved");
  await mkdir(file);
  try {
    await operation();
  } finally {
    await rename(file, file + ".blocked");
    await rename(file + ".saved", file);
  }
}

test("an owner link survives a failed site commit and becomes single use on success", async (t) => {
  const { dir, api, link, cli } = await setup(t);
  const joinOwner = { op: "join", kind: "owner", token: link };
  await withBlockedSiteCommit(dir, () => api("", joinOwner, 503));
  const { token } = await api("", joinOwner);
  await api("", joinOwner, 410);
  assert.equal((await api(token, { op: "devices" })).length, 1);
  const fresh = cli("login").split("#owner=")[1];
  await api("", { ...joinOwner, token: fresh });
  await api("", { ...joinOwner, token: fresh }, 410);
});

test("owner-wide sign-out revokes host and device links with the account, even after restart", async (t) => {
  const { dir, api, link, cli, stop, start } = await setup(t);
  const redeem = (token, status) =>
    api("", { op: "join", kind: "owner", token }, status);
  const { token } = await redeem(link);
  const { token: other } = await redeem(cli("login").split("#owner=")[1]);
  const pair = await api(token, { op: "pair", subject: 1 });
  const outstanding = cli("login").split("#owner=")[1];
  const denied = async () => {
    await api(token, { op: "devices" }, 401);
    await api(other, { op: "devices" }, 401);
    await api("", { op: "join", kind: "login", token: pair.token }, 410);
    await redeem(outstanding, 410);
  };
  await api(token, { op: "logoutAll" });
  await denied();
  const site = JSON.parse(await readFile(join(dir, "site.json"), "utf8"));
  const digest = createHash("sha256").update(outstanding).digest("hex");
  assert.equal(site.ownerClaim, digest);
  await stop();
  await start();
  await denied();
  const fresh = cli("login").split("#owner=")[1];
  assert.equal((await redeem(fresh)).id, 1);
  await redeem(fresh, 410);
});

test("failed, single-device and guest sign-outs preserve the pending owner link", async (t) => {
  const { dir, api, link, cli } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const invite = await api(token, { op: "invite", id: 3, role: 1 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Guest",
  });
  const pending = {
    op: "join",
    kind: "owner",
    token: cli("login").split("#owner=")[1],
  };
  await withBlockedSiteCommit(dir, () => api(token, { op: "logoutAll" }, 503));
  assert.equal((await api(token, { op: "devices" })).length, 1);
  await api(guest.token, { op: "logoutAll" });
  await api(token, { op: "logout" });
  assert.equal((await api("", pending)).id, 1);
  await api("", pending, 410);
});

test("owner-wide sign-out tolerates a missing host link and refuses an unreadable generation", async (t) => {
  const { dir, api, link } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const file = join(dir, "login.json");
  await writeFile(file, "{");
  await api(token, { op: "logoutAll" }, 503);
  assert.equal((await api(token, { op: "devices" })).length, 1);
  await rename(file, file + ".invalid");
  await api(token, { op: "logoutAll" });
  await api(token, { op: "devices" }, 401);
});

test("send and create are one transaction and retries survive restart without duplicate sessions", async (t) => {
  const { api, token, call, requests, start, stop, done } = await agent(t);
  const packet = {
    op: "message",
    kind: "session",
    id: 2,
    text: "Chat here",
    requestId: "first-chat",
  };
  await api(token, { ...packet, text: " " }, 400);
  assert.equal(
    (await call("state")).rows.filter((p) => p.kind === "session").length,
    0,
  );
  const first = await api(token, packet);
  assert(first.destination > 0);
  await stop();
  await start();
  assert.deepEqual(await api(token, packet), first);
  await api(token, { ...packet, text: "changed" }, 409);
  const s = await call("state", { id: first.destination });
  assert.equal(s.rows.filter((p) => p.kind === "session").length, 1);
  assert.deepEqual(
    s.events.map((e) => e.text),
    ["Chat here"],
  );
  const prompt = {
    op: "prompt",
    id: 2,
    text: "Question",
    requestId: "first-prompt",
  };
  const answer = await api(token, prompt);
  assert.deepEqual(await api(token, prompt), answer);
  await done(answer.id);
  assert.deepEqual(await api(token, prompt), answer);
  assert.equal(requests.length, 1);
});

test("managed aliases resolve file defaults only after validation and retain explicit thinking and limits", async (t) => {
  const seen = [];
  const { dir, call, done, providerBase, start, stop } = await agent(t, {
    onModel({ body, res }) {
      seen.push(body);
      stream(
        res,
        blockStart(0, { type: "text", text: "OK" }),
        blockStop(0),
        { type: "message_delta", delta: { stop_reason: "end_turn" } },
        { type: "message_stop" },
      );
    },
  });
  const path = join(dir, "models.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.defaultModel = "custom/alias";
  await writeFile(path, JSON.stringify(config));
  await call("models");
  assert.equal((await call("state")).missingDefault, true);
  const provider = {
    name: "custom",
    model: "alias",
    folder: providerBase,
    kind: "anthropic-messages",
    text: "$BW_TEST_PROVIDER_KEY",
    flag: true,
    thinking: "manual",
    maxTokens: 4096,
    contextWindow: 16384,
  };
  await call("add-provider", provider);
  const state = await call("state");
  assert.equal(state.missingDefault, false);
  assert.deepEqual(state.models, ["custom/alias", "localtest/test-model"]);
  assert.equal(state.modelOptions[0].contextWindow, 16384);
  assert.equal(state.modelOptions[0].maxTokens, 4096);
  assert(state.modelOptions[0].levels.includes("off"));
  await assert.rejects(call("add-provider", provider), /different provider/);
  await assert.rejects(
    call("add-provider", {
      ...provider,
      name: "duplicate",
      model: "same,same",
    }),
    /unique model IDs/,
  );
  for (const change of [
    { kind: "openai-responses" },
    { flag: false },
    { thinking: "auto" },
  ])
    await assert.rejects(
      call("add-provider", { ...provider, name: "unsupported", ...change }),
      /thinking/,
    );
  await call("provider-limits", {
    name: "custom",
    contextWindow: 8192,
    maxTokens: 2048,
  });
  await stop();
  await start();
  const [card] = await call("providers");
  assert.equal(card.thinkingMode, "manual");
  assert.equal(card.reasoning, true);
  assert.equal(card.contextWindow, 8192);
  const { id } = await call("prompt", {
    id: 2,
    thinking: "high",
    text: "Manual",
  });
  await done(id);
  assert.equal(seen[0].max_tokens, 2048);
  assert.deepEqual(seen[0].thinking, { type: "enabled", budget_tokens: 1024 });
  await call("provider-limits", {
    name: "custom",
    contextWindow: 16384,
    maxTokens: 4096,
    thinking: "adaptive",
  });
  const updated = await call("state");
  assert(!updated.modelOptions[0].levels.includes("off"));
  await call("prompt", { id, thinking: "high", text: "Adaptive" });
  await done(id);
  assert.equal(seen[1].max_tokens, 4096);
  assert.deepEqual(seen[1].thinking, { type: "adaptive" });
  assert.deepEqual(seen[1].output_config, { effort: "high" });
  await call("remove-provider", { name: "custom" });
  assert.equal((await call("state")).missingDefault, true);
  assert.equal(seen.length, 2);
});

test("owner connection checks are explicit, destination-bound and free of workspace content", async (t) => {
  const calls = [];
  const { dir, call, api, providerBase, token } = await agent(t, {
    blank: true,
    onModel({ body, req, res }) {
      calls.push({
        body,
        path: req.url,
        authenticated:
          req.headers.authorization === "Bearer disposable-server-only" ||
          req.headers["x-api-key"] === "disposable-server-only",
      });
      if (body.model === "reject")
        return httpFailure(res, 401, "disposable-server-only");
      if (body.model === "malformed") return res.end("OK");
      if (body.model === "unexpected-tools") return stream(res, readAndWrite());
      if (req.url.endsWith("/responses"))
        return stream(res, {
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: "OK" }],
              },
            ],
          },
        });
      if (req.url.endsWith("/messages"))
        return stream(
          res,
          blockStart(0, { type: "text", text: "OK" }),
          blockStop(0),
          { type: "message_delta", delta: { stop_reason: "end_turn" } },
          { type: "message_stop" },
        );
      stream(res, chatEvent({ content: "OK" }, "stop"));
    },
  });
  const invite = await call("invite", { id: 2, role: 4 });
  const { token: guest } = await api("", {
    op: "join",
    token: invite.token,
    name: "Guest",
  });
  await call("defaults", { id: 2, text: "Private workspace instructions." });
  const formats = [
    ["openai-completions", "chat/completions", "max_completion_tokens"],
    ["openai-responses", "responses", "max_output_tokens"],
    ["anthropic-messages", "messages", "max_tokens"],
  ];
  for (const [kind] of formats)
    await call("add-provider", {
      name: kind,
      model:
        kind === "openai-completions"
          ? "alias,reject,malformed,unexpected-tools"
          : "alias",
      kind,
      folder: providerBase,
      text: "$BW_TEST_PROVIDER_KEY",
    });
  await api(guest, { op: "provider-targets" }, 403);
  const targets = await call("provider-targets");
  assert(!JSON.stringify(targets).includes("disposable-server-only"));
  const command = ({ name, endpoint, catalog }) => ({
    op: "check-provider",
    kind: "start",
    name,
    folder: endpoint,
    token: catalog,
  });
  await api(guest, command(targets[0]), 403);
  await api(
    token,
    { ...command(targets[0]), folder: providerBase + "/changed" },
    409,
  );
  await api(token, { ...command(targets[0]), token: "old" }, 409);
  assert.equal(calls.length, 0);
  async function check(target) {
    const { pending } = await api(token, command(target));
    assert.ok(pending);
    const poll = { op: "check-provider", kind: "status", token: pending };
    await api(guest, poll, 403);
    await until(async () => !(await api(token, poll)).pending);
  }
  for (const [kind, path, limit] of formats) {
    const target = targets.find((t) => t.name === kind + "/alias");
    assert.equal(target.endpoint, providerBase + "/" + path);
    await check(target);
    const entry = calls.at(-1);
    assert.equal(entry.path, "/v1/" + path);
    assert(entry.authenticated);
    assert.deepEqual(entry.body, {
      stream: true,
      model: "alias",
      [limit]: 16,
      [kind === "openai-responses" ? "input" : "messages"]: [
        { role: "user", content: "Reply OK." },
      ],
    });
  }
  for (const [name, pattern] of [
    ["reject", /HTTP 401/],
    ["malformed", /valid model response/],
    ["unexpected-tools", /valid model response/],
  ]) {
    await assert.rejects(
      check(targets.find((t) => t.name.endsWith("/" + name))),
      (e) =>
        pattern.test(e.message) &&
        !e.message.includes("disposable-server-only"),
    );
  }
  assert.equal(calls.length, 6);
  assert(
    (await readFile(join(dir, "providers.json"), "utf8")).includes(
      "$BW_TEST_PROVIDER_KEY",
    ),
  );
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const unavailable = "http://127.0.0.1:" + listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  await call("add-provider", {
    name: "unreachable",
    model: "alias",
    kind: "openai-completions",
    folder: unavailable,
  });
  await api(token, command(targets[0]), 409);
  await assert.rejects(
    check((await call("provider-targets")).at(-1)),
    /Could not connect/,
  );
  assert.equal(calls.length, 6);
});

test("provider configuration failures stay isolated and never silently reroute an explicit default", async (t) => {
  const { dir, call, done, providerBase, requests } = await agent(t);
  const path = join(dir, "models.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.providers = {
    missing: {
      ...config.providers.localtest,
      apiKey: "$MISSING_PRIVATE_CREDENTIAL",
    },
    ...config.providers,
    broken: { baseUrl: "http://remote.invalid", models: [{ id: "unused" }] },
  };
  await writeFile(path, JSON.stringify(config));
  await call("models");
  const ready = await call("state");
  assert.deepEqual(ready.models, ["localtest/test-model"]);
  assert.match(ready.modelError, /missing.*environment/i);
  assert.match(ready.modelError, /broken.*HTTPS/);
  assert(!ready.modelError.includes("MISSING_PRIVATE_CREDENTIAL"));
  const { id } = await call("prompt", {
    id: 2,
    text: "Run with the valid default",
  });
  assert.equal((await done(id)).events.at(-1).kind, "assistant");
  config.defaultModel = "missing/test-model";
  await writeFile(path, JSON.stringify(config));
  await call("models");
  await assert.rejects(
    call("prompt", { id: 2, text: "Stay on the configured default" }),
    /default.*unavailable/i,
  );
  assert.equal(requests.length, 1);
  const provider = {
    name: "extra",
    kind: "openai-completions",
    folder: providerBase,
    model: "coder",
  };
  await call("add-provider", provider);
  await assert.rejects(
    call("add-provider", { ...provider, name: "missing" }),
    /different provider/,
  );
  await assert.rejects(
    call("add-provider", { ...provider, name: "bad", text: "$MISSING" }),
    /environment/,
  );
  const settings = join(dir, "providers.json");
  const saved = JSON.parse(await readFile(settings, "utf8"));
  saved.unshift({ ...saved[0], name: "unavailable", apiKey: "$MISSING" });
  await writeFile(settings, JSON.stringify(saved));
  await call("models");
  const current = await call("state");
  assert.deepEqual(current.models, ["localtest/test-model", "extra/coder"]);
  assert.match(current.modelError, /unavailable.*environment/);
  const other = await call("prompt", {
    id,
    model: "extra/coder",
    text: "Explicit choice",
  });
  assert.equal((await done(other.id)).events.at(-1).kind, "assistant");
  await call("remove-provider", { name: "unavailable" });
  await writeFile(path, "{");
  await call("models");
  const partial = await call("state");
  assert.deepEqual(partial.models, ["extra/coder"]);
  assert.match(partial.modelError, /models.json/);
  const malformed = JSON.stringify([{ name: "bad row" }, saved[1]]);
  await writeFile(settings, malformed);
  await call("models");
  const usable = await call("state");
  assert.deepEqual(usable.models, ["extra/coder"]);
  assert.match(usable.modelError, /providers.json/);
  await assert.rejects(call("remove-provider", { name: "extra" }), /settings/);
  assert.equal(await readFile(settings, "utf8"), malformed);
});

test("stopping a reply preserves only marked text in both histories across restarts", async (t) => {
  const { call, requests, done, stop, start, folder } = await agent(t, {
    onModel({ res, turn }) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (turn === 1) {
        res.write(
          "data: " +
            JSON.stringify({
              choices: [
                {
                  delta: {
                    content: "Here is the first step.",
                    tool_calls: [
                      {
                        index: 0,
                        id: "unfinished",
                        function: {
                          name: "write",
                          arguments: '{"path":"never.txt","content":"x"}',
                        },
                      },
                    ],
                  },
                },
              ],
            }) +
            "\n\n",
        );
        return;
      }
      res.end(
        'data: {"choices":[{"delta":{"content":"Second step."},"finish_reason":"stop"}]}\n\n',
      );
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Begin" });
  await until(async () =>
    (await call("state", { id })).live.partial.includes("first step"),
  );
  await call("abort", { id });
  const state = await done(id);
  const partial = state.events.find((e) => e.kind === "assistant").text;
  assert.match(partial, /Interrupted.*first step/s);
  assert(!state.events.some((e) => e.kind === "recovery"));
  await stop();
  await start();
  await call("prompt", { id, text: "Continue" });
  await done(id);
  assert.deepEqual(
    requests[1].filter((m) => m.role === "assistant"),
    [{ role: "assistant", content: partial }],
  );
  assert(!JSON.stringify(requests[1]).includes("unfinished"));
  await assert.rejects(stat(join(folder, "never.txt")), { code: "ENOENT" });
});

test("a provider error before any tool does not require recovery approval", async (t) => {
  const { call, done, requests, folder } = await agent(t, {
    respond: ({ messages }) => {
      const last = messages.at(-1);
      if (last.content === "First") return { status: 400 };
      if (last.content === "Retry")
        return {
          calls: [
            { name: "write", args: { path: "later.txt", content: "ok" } },
          ],
        };
      return { text: "Complete." };
    },
  });
  const { id } = await call("prompt", { id: 2, text: "First" });
  const first = await done(id);
  assert.equal(first.events.at(-1).kind, "error");
  assert(!first.events.some((e) => e.kind === "recovery"));
  await call("prompt", { id, text: "Retry" });
  const next = await until(async () => {
    const state = await call("state", { id });
    return (
      (state.live.dialogs.length ||
        !state.rows.find((r) => r.id === id).running) &&
      state
    );
  });
  assert.deepEqual(next.live.dialogs, []);
  assert.doesNotMatch(requests[1][0].content, /Interrupted run/);
  assert.equal(await readFile(join(folder, "later.txt"), "utf8"), "ok");
});

const stream = (res, ...events) => {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const e of events) res.write("data: " + JSON.stringify(e) + "\n\n");
  res.end();
};
const chatEvent = (delta, finish_reason = null) => ({
  choices: [{ delta, finish_reason }],
});

test("chat handles repeated and split tool names and keeps reasoning private to its model", async (t) => {
  const seen = [];
  const { call, done, providerBase, folder } = await agent(t, {
    blank: true,
    onModel({ body, res, turn }) {
      seen.push(body);
      if (turn === 1) {
        const part = (index, name, args, id) => ({
          index,
          id,
          type: "function",
          function: { name, arguments: args },
        });
        return stream(
          res,
          chatEvent({
            reasoning_content: "fixture-",
            tool_calls: [
              part(0, "read", '{"path":', "first"),
              part(1, "re", '{"path":', "second"),
            ],
          }),
          chatEvent(
            {
              reasoning_content: "metadata",
              tool_calls: [
                part(0, "read", '"fixture.txt"}'),
                part(1, "ad", '"fixture.txt"}'),
              ],
            },
            "tool_calls",
          ),
        );
      }
      stream(
        res,
        chatEvent(
          { reasoning: { malformed: true }, content: "Completed." },
          "stop",
        ),
      );
    },
  });
  await writeFile(join(folder, "fixture.txt"), "test contents");
  await call("add-provider", {
    kind: "openai-completions",
    name: "local",
    folder: providerBase,
    model: "first,other",
    flag: true,
  });
  const { id } = await call("prompt", {
    id: 2,
    text: "Read twice",
    model: "local/first",
    thinking: "high",
  });
  const state = await done(id);
  assert.deepEqual(
    state.events.filter((e) => e.kind === "tool").map((e) => e.name),
    ["read", "read"],
  );
  assert.equal(
    seen[1].messages.find((m) => m.tool_calls).reasoning_content,
    "fixture-metadata",
  );
  assert(!JSON.stringify(state).includes("fixture-metadata"));
  await call("prompt", {
    id,
    model: "local/other",
    text: "Check history",
    thinking: "high",
  });
  await done(id);
  assert(!JSON.stringify(seen[2]).includes("fixture-metadata"));
  assert(!JSON.stringify(seen[2]).includes("malformed"));
});

test("cross-provider history preserves paired tool IDs and isolates protocol metadata in both directions", async (t) => {
  const seen = [];
  const ids = ["call:1.2/3", "call/1:2.3", "bw_1", "long".repeat(24)];
  const { call, done, providerBase } = await agent(t, {
    onModel({ body, res, turn }) {
      seen.push(body);
      if (turn === 1)
        return stream(
          res,
          chatEvent(
            {
              tool_calls: ids.map((id, index) => ({
                index,
                id,
                function: { name: "repo_map", arguments: "{}" },
              })),
            },
            "tool_calls",
          ),
        );
      if (turn === 3)
        return stream(
          res,
          {
            type: "content_block_start",
            index: 0,
            content_block: {
              type: "tool_use",
              id: "toolu_4",
              name: "repo_map",
              input: {},
            },
          },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "tool_use" } },
          { type: "message_stop" },
        );
      if (turn === 4)
        return stream(
          res,
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "Mapped." },
          },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn" } },
          { type: "message_stop" },
        );
      if (turn === 5)
        return stream(res, {
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              { type: "reasoning", encrypted_content: "opaque-fixture" },
              {
                type: "message",
                content: [{ type: "output_text", text: "Ready." }],
              },
            ],
          },
        });
      stream(res, chatEvent({ content: "Next." }, "stop"));
    },
  });
  for (const [name, kind] of [
    ["messages", "anthropic-messages"],
    ["responses", "openai-responses"],
  ])
    await call("add-provider", {
      name,
      kind,
      model: "coder",
      folder: providerBase,
      flag: true,
    });
  const { id } = await call("prompt", { id: 2, text: "Map it" });
  await done(id);
  assert.deepEqual(
    seen[1].messages
      .filter((m) => m.role === "tool")
      .map((m) => m.tool_call_id),
    ids,
  );
  for (const model of [
    "messages/coder",
    "responses/coder",
    "localtest/test-model",
  ]) {
    await call("prompt", { id, model, text: "Check" });
    await done(id);
  }
  const blocks = seen[2].messages.flatMap((m) => m.content);
  const mapped = blocks.filter((b) => b.type === "tool_use").map((b) => b.id);
  assert.equal(new Set(mapped).size, ids.length);
  for (const name of mapped) assert.match(name, /^[A-Za-z0-9_-]{1,64}$/);
  assert.deepEqual(
    blocks.filter((b) => b.type === "tool_result").map((b) => b.tool_use_id),
    mapped,
  );
  assert.deepEqual(
    seen[3].messages
      .flatMap((m) => m.content)
      .filter((b) => b.type === "tool_use")
      .map((b) => b.id),
    [...mapped, "toolu_4"],
  );
  const input = seen[4].input;
  for (const type of ["function_call", "function_call_output"])
    assert.deepEqual(
      input.filter((b) => b.type === type).map((b) => b.call_id),
      [...mapped, "toolu_4"],
    );
  const chat = seen[5].messages;
  assert.equal(chat.find((m) => m.tool_call_id === "toolu_4").role, "tool");
  assert(!JSON.stringify(chat).includes("opaque-fixture"));
});

const blockStart = (index, content_block) => ({
  type: "content_block_start",
  index,
  content_block,
});
const blockDelta = (index, delta) => ({
  type: "content_block_delta",
  index,
  delta,
});
const blockStop = (index) => ({ type: "content_block_stop", index });
const endMessage = (stop_reason = "end_turn") => [
  { type: "message_delta", delta: { stop_reason } },
  { type: "message_stop" },
];

test("Messages replays signed and redacted thinking only to the original endpoint and model", async (t) => {
  const seen = [];
  const signed = {
    type: "thinking",
    thinking: "fixture payload",
    signature: "signed-block",
  };
  const hidden = { type: "redacted_thinking", data: "encrypted-fixture" };
  const { call, done, providerBase, stop, start } = await agent(t, {
    blank: true,
    onModel({ res, body, turn }) {
      seen.push(body);
      if (turn === 1)
        return stream(
          res,
          blockStart(0, { type: "thinking", thinking: "" }),
          blockDelta(0, { type: "thinking_delta", thinking: "fixture " }),
          blockDelta(0, { type: "thinking_delta", thinking: "payload" }),
          blockDelta(0, {
            type: "signature_delta",
            signature: signed.signature,
          }),
          blockStop(0),
          blockStart(1, hidden),
          blockStop(1),
          blockStart(2, { type: "text", text: "Inspecting." }),
          blockStop(2),
          blockStart(3, {
            type: "tool_use",
            id: "map",
            name: "repo_map",
            input: {},
          }),
          blockStop(3),
          ...endMessage("tool_use"),
        );
      stream(
        res,
        blockStart(0, { type: "text", text: "Complete." }),
        blockStop(0),
        ...endMessage(),
      );
    },
  });
  const adaptive = "claude-sonnet-4-6",
    manual = "claude-haiku-4-5-20251001";
  const provider = {
    name: "lab",
    kind: "anthropic-messages",
    folder: providerBase,
    model: [adaptive, manual].join(","),
    flag: true,
  };
  await call("add-provider", provider);
  const { id } = await call("prompt", { id: 2, text: "Map", thinking: "high" });
  const first = await done(id);
  assert.deepEqual(seen[0].thinking, { type: "adaptive" });
  assert.deepEqual(seen[0].output_config, { effort: "high" });
  const blocks = seen[1].messages.find((m) => m.role === "assistant").content;
  assert.deepEqual(blocks.slice(0, 2), [signed, hidden]);
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["thinking", "redacted_thinking", "text", "tool_use"],
  );
  assert.doesNotMatch(
    JSON.stringify(first),
    /fixture payload|signed-block|encrypted-fixture/,
  );
  await stop();
  await start();
  for (const [model, thinking] of [
    [adaptive, "high"],
    [manual, "medium"],
    [adaptive, "off"],
  ]) {
    await call("prompt", {
      id,
      text: "Continue",
      model: "lab/" + model,
      thinking,
    });
    await done(id);
  }
  assert.deepEqual(
    seen[2].messages.find((m) => m.role === "assistant").content.slice(0, 2),
    [signed, hidden],
  );
  assert.equal(seen[3].thinking.type, "enabled");
  assert(
    seen[3].thinking.budget_tokens >= 1024 &&
      seen[3].thinking.budget_tokens < seen[3].max_tokens,
  );
  assert(!seen[3].output_config);
  assert.equal(seen[4].thinking.type, "disabled");
  await call("remove-provider", { name: "lab" });
  await call("add-provider", {
    ...provider,
    folder: providerBase + "/changed",
  });
  await call("prompt", {
    id,
    text: "Different endpoint",
    model: "lab/" + adaptive,
    thinking: "high",
  });
  await done(id);
  assert.equal(seen.length, 6);
  assert.doesNotMatch(
    JSON.stringify(seen.slice(3)),
    /fixture payload|signed-block|encrypted-fixture/,
  );
});

for (const [kind, limit] of [
  ["openai-completions", "max_completion_tokens"],
  ["openai-responses", "max_output_tokens"],
  ["anthropic-messages", "max_tokens"],
]) {
  test(
    "output limit preserves interrupted text and never dispatches partial tools for " +
      kind,
    async (t) => {
      const seen = [];
      const { call, done, providerBase, folder, stop, start } = await agent(t, {
        blank: true,
        onModel({ body, res }) {
          seen.push(body);
          const args = { path: "never.txt", content: "never" };
          if (kind === "anthropic-messages")
            return stream(
              res,
              blockStart(0, { type: "text", text: "Not finished." }),
              blockStop(0),
              blockStart(1, {
                type: "tool_use",
                name: "write",
                id: "unfinished",
                input: {},
              }),
              blockDelta(1, {
                type: "input_json_delta",
                partial_json: '{"path":"nev',
              }),
              blockStop(1),
              ...endMessage("max_tokens"),
            );
          if (kind === "openai-responses")
            return stream(
              res,
              {
                type: "response.output_item.done",
                item: {
                  type: "function_call",
                  name: "write",
                  call_id: "unfinished",
                  arguments: JSON.stringify(args),
                },
              },
              {
                type: "response.incomplete",
                response: {
                  status: "incomplete",
                  incomplete_details: { reason: "max_output_tokens" },
                  output: [
                    {
                      type: "message",
                      content: [{ type: "output_text", text: "Not finished." }],
                    },
                  ],
                },
              },
            );
          stream(
            res,
            chatEvent(
              {
                content: "Not finished.",
                tool_calls: [
                  {
                    index: 0,
                    id: "unfinished",
                    function: {
                      name: "write",
                      arguments: JSON.stringify(args),
                    },
                  },
                ],
              },
              "length",
            ),
          );
        },
      });
      const provider = {
        name: "limited",
        kind,
        folder: providerBase,
        model: "coder",
        maxTokens: 1024,
        contextWindow: 16384,
      };
      await call("add-provider", provider);
      await assert.rejects(
        call("provider-limits", {
          name: "limited",
          contextWindow: 2048,
          maxTokens: 4096,
        }),
        /output.*context/i,
      );
      await call("provider-limits", {
        name: "limited",
        contextWindow: 8192,
        maxTokens: 768,
      });
      await stop();
      await start();
      assert.equal((await call("providers"))[0].maxTokens, 768);
      const { id } = await call("prompt", { id: 2, text: "Begin" });
      const state = await done(id);
      assert.equal(seen.length, 1);
      assert.equal(seen[0][limit], 768);
      assert.match(state.events.at(-1).text, /output limit.*768.*continue/i);
      assert.match(
        state.events.find((e) => e.kind === "assistant").text,
        /Interrupted.*Not finished/s,
      );
      assert(
        !state.events.some((e) => e.kind === "tool" || e.kind === "recovery"),
      );
      await assert.rejects(stat(join(folder, "never.txt")), { code: "ENOENT" });
    },
  );
}

for (const [name, body, reason] of [
  [
    "provider error",
    'data: {"error":{"message":"First reason"}}\n\ndata: broken\n\n',
    /First reason/,
  ],
  ["invalid JSON", "data: broken\n\n", /Invalid model stream/],
  ["an over-limit frame", null, /16 MiB/],
]) {
  test(
    "a stream holding the socket open is disconnected after " + name,
    async (t) => {
      let closed = false;
      const { call, done, requests } = await agent(t, {
        onModel({ res }) {
          res.on("close", () => {
            closed = true;
          });
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(body ?? Buffer.alloc(16 * 1024 * 1024 + 1, 65));
        },
      });
      const { id } = await call("prompt", { id: 2, text: "Try once" });
      await until(() => closed, body ? 1200 : 19000);
      const state = await done(id);
      assert.match(state.events.at(-1).text, reason);
      assert.equal(requests.length, 1);
    },
  );
}

const httpFailure = (res, status, message, headers = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify({ error: { message } }, null, 2));
};

test("authentication headers stay private from live output through provider diagnostics", async (t) => {
  const headers = [
    "begin sample",
    'Authorization: Digest username="fixture-alpha", signature="fixture-beta"',
    '  {"example":"fixture-in-scalar"}',
    "  fixture-last",
    "additional headers:",
    '  {"proxy-Authorization":"Token fixture-gamma fixture-delta","note":"visible"}',
    "Authorization: |2-",
    "    fixture-indented",
    "  fixture-continuation",
    "Cookie: >",
    "  fixture-cookie",
    "headers:",
    "  Authorization: Bearer",
    "    fixture-folded",
    "requests:",
    '  - Proxy-Authorization: "Bearer',
    '      fixture-quoted"',
    "    next: visible sibling",
    "end sample",
  ].join("\n");
  const checkPrivate = (value) => {
    assert(
      !JSON.stringify(value).includes("fixture-"),
      "unexpected credential value",
    );
  };
  const calls = [
    ["read", { path: "headers.txt" }],
    ["bash", { command: "bash show.sh" }],
    [
      "write",
      {
        path: "preview.txt",
        content:
          "X-Auth-Token: Token fixture-epsilon, fixture-zeta\nX-Api-Key: >-\n  fixture-preview\nCookie: id=sample;\n  fixture-folded-preview\nsafe tail",
      },
    ],
    [
      "write",
      {
        path: "blocked.txt",
        content: "Authorization: Custom fixture-eta fixture-theta",
      },
    ],
  ];
  const { call, dir, folder, done, requests } = await agent(t, {
    onModel({ res, turn }) {
      if (turn > calls.length)
        return httpFailure(
          res,
          401,
          "  Proxy-Authorization: Custom fixture-iota fixture-kappa\n  Unknown account\n  Authorization: |+\n    fixture-error\n  Authorization: Bearer\n    fixture-folded-error\n  Contact support",
        );
      const [name, args] = calls[turn - 1];
      stream(
        res,
        chatEvent(
          chatTool(name, JSON.stringify(args), "auth" + turn),
          "tool_calls",
        ),
      );
    },
  });
  await writeFile(join(folder, "headers.txt"), headers);
  // Hold stdout open until the test has inspected the live progress.
  await writeFile(
    join(folder, "show.sh"),
    "cat headers.txt\nwhile [ ! -f proceed ]; do sleep 0.1; done\n",
  );
  const { id } = await call("prompt", { id: 2, text: "Check sample headers" });
  const live = async () => {
    const state = await call("state", { id });
    checkPrivate(state);
    assert(state.rows.find((row) => row.id === id).running);
    return state.live;
  };
  const pending = () => until(async () => (await live()).dialogs[0]);
  const shell = await pending();
  assert.match(shell.message, /bash show\.sh/);
  await call("dialog", { id, name: shell.id, flag: true });
  try {
    await until(async () => {
      const { progress } = await live();
      if (!progress.includes("end sample")) return false;
      assert.match(progress, /begin sample.*\[redacted\].*visible/s);
      return true;
    });
  } finally {
    await writeFile(join(folder, "proceed"), "");
  }
  const preview = await pending();
  assert.match(JSON.parse(preview.message).content, /\[redacted\]\nsafe tail/);
  await call("dialog", { id, name: preview.id, flag: false });
  const state = await done(id);
  checkPrivate(state);
  checkPrivate(requests);
  checkPrivate(await readFile(join(dir, "site.json"), "utf8"));
  assert.equal(requests.length, 5);
  for (const n of [1, 2]) {
    assert.match(
      requests[n].at(-1).content,
      /begin sample.*\[redacted\].*visible.*next: visible sibling.*end sample/s,
    );
  }
  assert.match(requests[4].at(-1).content, /blocked/i);
  assert.match(
    state.events.at(-1).text,
    /401.*Unknown account.*\[redacted\].*Contact support/s,
  );
});

test("provider errors include redacted detail and never retry a permanent HTTP rejection", async (t) => {
  const { api, call, done, requests, dir, providerBase } = await agent(t, {
    onModel({ res, turn }) {
      const message =
        "Unknown model. local-only sk-abcdefghijklmnopqrs token=private-fixture.";
      if (turn === 3)
        return stream(res, {
          type: "response.failed",
          response: { status: "failed", error: { message } },
        });
      httpFailure(res, turn === 1 ? 400 : 401, message);
    },
  });
  for (const code of [400, 401]) {
    const { id } = await call("prompt", { id: 2, text: "Check provider" });
    const state = await done(id);
    const error = state.events.at(-1).text;
    assert.match(error, new RegExp("HTTP " + code + ".*Unknown model"));
    assert.match(error, /\[redacted\]/);
    assert.doesNotMatch(
      JSON.stringify(state),
      /local-only|abcdefghijklmnopqrs|private-fixture/,
    );
  }
  assert.equal(requests.length, 2);
  await call("add-provider", {
    name: "responses",
    kind: "openai-responses",
    folder: providerBase,
    model: "coder",
    text: "local-only",
  });
  const { id } = await call("prompt", {
    id: 2,
    model: "responses/coder",
    text: "Check nested reason",
  });
  assert.match((await done(id)).events.at(-1).text, /Unknown model.*redacted/);
  const invite = await call("invite", { id, role: 2 });
  const guest = await api("", {
    op: "join",
    name: "Reader",
    token: invite.token,
  });
  for (const work of [false, true]) {
    if (work) await call("work", { subject: guest.id, flag: true });
    const shared = await api(guest.token, { op: "state", id });
    assert.equal(shared.work, work);
    assert.match(shared.events.at(-1).text, /Ask the host/);
    assert.doesNotMatch(
      JSON.stringify(shared),
      /Unknown model|private-fixture/,
    );
  }
  assert.equal(requests.length, 3);
  assert.doesNotMatch(
    await readFile(join(dir, "site.json"), "utf8"),
    /local-only|abcdefghijklmnopqrs|private-fixture/,
  );
});

test("a blank streamed provider error retains its category and fallback explanation", async (t) => {
  const { call, done, requests } = await agent(t, {
    onModel: ({ res }) => stream(res, { error: { message: "  \t " } }),
  });
  const { id } = await call("prompt", { id: 2, text: "Check provider" });
  const error = (await done(id)).events.at(-1);
  assert.equal(error.kind, "error");
  assert.equal(
    error.text,
    "Model provider error. The provider refused this request.",
  );
  assert.equal(requests.length, 1);
});

test("provider redirects do not replay a model request", async (t) => {
  const { call, done, requests } = await agent(t, {
    onModel({ res, turn }) {
      if (turn > 1)
        return stream(res, chatEvent({ content: "Unexpected replay" }, "stop"));
      httpFailure(res, 307, "Redirect", { Location: "/other-endpoint" });
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Try once" });
  assert.match((await done(id)).events.at(-1).text, /HTTP 307/);
  assert.equal(requests.length, 1);
});

test("fragmented model replies count framing across reads up to exactly 16 MiB", async (t) => {
  const reply =
    "data: " + JSON.stringify(chatEvent({ content: "OK" }, "stop")) + "\n\n";
  const comment = ":" + " ".repeat(65534) + "\n";
  const { call, done, requests } = await agent(t, {
    onModel({ res, turn }) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (let i = 0; i < 255; ++i) res.write(comment);
      res.write(comment.slice(0, -reply.length - 1) + "\n");
      res.end(reply + (turn === 1 ? "" : "\n"));
    },
  });
  const { id } = await call("prompt", { id: 2, text: "At the limit" });
  assert.equal((await done(id)).events.at(-1).text, "OK");
  await call("prompt", { id, text: "One extra byte" });
  assert.match((await done(id)).events.at(-1).text, /16 MiB/);
  assert.equal(requests.length, 2);
});

test("transient HTTP failures respect Retry-After and stop retrying after two attempts", async (t) => {
  const times = [];
  const { call, done, requests } = await agent(t, {
    onModel({ res, turn }) {
      times.push(Date.now());
      if (turn === 1)
        return httpFailure(res, 429, "Busy", { "Retry-After": "1" });
      if (turn === 2)
        return stream(res, chatEvent({ content: "Ready." }, "stop"));
      if (turn === 6)
        return httpFailure(res, 429, "Long pause", { "Retry-After": "600" });
      httpFailure(res, 503, "Try later");
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Once" });
  const first = await done(id);
  assert.equal(first.events.at(-1).text, "Ready.");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  assert(times[1] - times[0] >= 950);
  assert.equal(first.events.filter((e) => e.kind === "prompt").length, 1);
  assert(!first.events.some((e) => e.kind === "recovery"));
  await call("prompt", { id, text: "Busy" });
  const second = await done(id);
  assert.equal(requests.length, 5);
  assert.match(second.events.at(-1).text, /HTTP 503.*Try later/);
  await call("prompt", { id, text: "Long delay" });
  assert.match((await done(id)).events.at(-1).text, /HTTP 429.*Long pause/);
  assert.equal(requests.length, 6);
});

test("a broken connection retries only before output, pending input or tool execution", async (t) => {
  const { call, done, requests } = await agent(t, {
    onModel({ res, turn }) {
      if (turn === 1) return res.destroy();
      if (turn === 2)
        return stream(res, chatEvent({ content: "Recovered." }, "stop"));
      if (turn === 3) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"Started."}}]}\n\n');
        setTimeout(() => res.destroy(), 100);
        return;
      }
      if (turn === 4)
        return stream(
          res,
          chatEvent(
            {
              tool_calls: [
                {
                  id: "once",
                  index: 0,
                  function: { name: "repo_map", arguments: "{}" },
                },
              ],
            },
            "tool_calls",
          ),
        );
      res.destroy();
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Try" });
  assert.equal((await done(id)).events.at(-1).text, "Recovered.");
  await call("prompt", { id, text: "Partial" });
  const partial = await done(id);
  assert.equal(requests.length, 3);
  assert.match(partial.events.at(-2).text, /Interrupted.*Started/s);
  assert.equal(partial.events.at(-1).kind, "error");
  await call("prompt", { id, text: "Use tool" });
  const final = await done(id);
  assert.equal(requests.length, 5);
  assert.match(final.events.at(-1).text, /connection failed/i);
  assert.equal(final.events.filter((e) => e.kind === "tool").length, 1);
});

const readAndWrite = () =>
  chatEvent(
    {
      tool_calls: [
        {
          index: 0,
          id: "read",
          function: { name: "read", arguments: '{"path":"input.txt"}' },
        },
        {
          index: 1,
          id: "write",
          function: {
            name: "write",
            arguments: '{"path":"once.txt","content":"once"}',
          },
        },
      ],
    },
    "tool_calls",
  );

test("later overload and context rejections retry one request without replaying tools", async (t) => {
  const { call, done, dir, folder, requests, stop, start } = await agent(t, {
    onModel({ res, turn }) {
      if (turn === 1)
        return stream(res, chatEvent({ content: "Before" }, "stop"), {
          choices: [],
          usage: { prompt_tokens: 20, completion_tokens: 3 },
        });
      if (turn === 2)
        return stream(
          res,
          readAndWrite(),
          { choices: [], usage: { prompt_tokens: 41, completion_tokens: 4 } },
          {
            choices: [],
            usage: { prompt_tokens_details: { cached_tokens: 7 } },
          },
        );
      if (turn === 3) return httpFailure(res, 502, "After tool");
      if (turn === 4)
        return httpFailure(res, 400, "maximum context length exceeded");
      const final = {
        choices: [],
        usage: { prompt_tokens: 100, completion_tokens: 11 },
      };
      stream(res, chatEvent({ content: "Recovered" }, "stop"), final, final);
    },
  });
  await writeFile(join(folder, "input.txt"), "a read");
  const { id } = await call("prompt", { id: 2, text: "Earlier prompt" });
  await done(id);
  await call("prompt", { id, text: "Use both" });
  const result = await done(id);
  assert.equal(result.events.at(-1).text, "Recovered");
  assert.equal(requests.length, 5);
  assert.deepEqual(requests[2], requests[3]);
  assert(requests[3].some((m) => m.content === "Earlier prompt"));
  assert(!requests[4].some((m) => m.content === "Earlier prompt"));
  assert.deepEqual(requests[4].slice(1), requests[3].slice(-4));
  assert.deepEqual(
    result.events.filter((e) => e.kind === "tool").map((e) => e.name),
    ["read", "write"],
  );
  assert(!result.events.some((e) => e.kind === "recovery"));
  assert.equal(result.usage.inputTokens, 100);
  assert.equal(result.usage.outputTokens, 11);
  assert(result.usage.omitted > 0);
  const turn = {
    requests: 4,
    inputReports: 2,
    outputReports: 2,
    cachedReports: 1,
    creationReports: 0,
    inputTokens: 141,
    outputTokens: 15,
    cachedTokens: 7,
    creationTokens: 0,
  };
  assert.deepEqual(result.usage.turn, turn);
  assert.deepEqual(result.usage.session, {
    ...turn,
    requests: 5,
    inputReports: 3,
    outputReports: 3,
    inputTokens: 161,
    outputTokens: 18,
  });
  await stop();
  const site = join(dir, "site.json");
  const db = JSON.parse(await readFile(site, "utf8"));
  const room = db.places.find((p) => p.id === id);
  for (let n = 0; n < 260; n++)
    room.conversation.push(
      { role: "user", text: "Query " + n },
      { role: "assistant", text: "Reply " + n },
    );
  await writeFile(site, JSON.stringify(db));
  await start();
  await call("message", { id, text: "Trigger retention" });
  const saved = JSON.parse(await readFile(site, "utf8")).places.find(
    (p) => p.id === id,
  );
  assert.equal(saved.conversation.length, 384);
  assert.deepEqual((await call("state", { id })).usage, result.usage);
  assert.equal(await readFile(join(folder, "once.txt"), "utf8"), "once");
  assert.equal(
    (await call("state", { id })).events.filter((e) => e.kind === "tool")
      .length,
    2,
  );
  assert.equal(requests.length, 5);
});

for (const interruption of [
  "steer",
  "follow_up",
  "abort",
  "restart",
  "settings",
  "instructions",
  "provider",
]) {
  test(
    "a later retry stops on " + interruption + " and never repeats a write",
    async (t) => {
      const { call, done, folder, dir, requests, crash, start } = await agent(
        t,
        {
          onModel({ res, turn }) {
            if (turn === 1) return stream(res, readAndWrite());
            if (turn === 2)
              return httpFailure(res, 429, "Busy", { "Retry-After": "1" });
            stream(res, chatEvent({ content: "Unexpected retry" }, "stop"));
          },
        },
      );
      await writeFile(join(folder, "input.txt"), "input");
      await call("defaults", { id: 2, folder, flag: true });
      const { id } = await call("prompt", { id: 2, text: "Write once" });
      await until(
        async () =>
          (await call("state", { id })).live.tool.includes("Retrying"),
        4000,
      );
      if (interruption === "restart") {
        await crash();
        await start();
      } else if (interruption === "settings") {
        await call("coding", { id: 2, coding: { own: true, write: false } });
      } else if (interruption === "instructions") {
        await writeFile(join(folder, "AGENTS.md"), "Use new instructions");
      } else if (interruption === "provider") {
        await writeFile(
          join(dir, "models.json"),
          JSON.stringify({ providers: {} }),
        );
        await call("models");
      } else {
        await call(interruption, { id, text: "A new input" });
      }
      const state = await done(id);
      assert.equal(requests.length, 2);
      assert.equal(await readFile(join(folder, "once.txt"), "utf8"), "once");
      assert.equal(state.events.filter((e) => e.kind === "tool").length, 2);
      assert.match(
        state.events.find((e) => e.kind === "recovery").text,
        /Finished: read, write/,
      );
      if (["steer", "follow_up"].includes(interruption))
        assert.equal(
          state.events.find((e) => e.kind === interruption).delivery,
          "unsent",
        );
      if (["settings", "instructions", "provider"].includes(interruption))
        assert.match(state.events.at(-1).text, /changed/i);
    },
  );
}

test("later provider errors after partial output retain reported usage and do not retry", async (t) => {
  const { call, done, folder, requests } = await agent(t, {
    onModel({ res, turn }) {
      if (turn === 1) return stream(res, readAndWrite());
      stream(
        res,
        {
          ...chatEvent({ content: "Partial" }),
          usage: { prompt_tokens: 72, completion_tokens: 4 },
        },
        { error: { message: "HTTP 503" } },
      );
    },
  });
  await writeFile(join(folder, "input.txt"), "input");
  const { id } = await call("prompt", { id: 2, text: "Try once" });
  const state = await done(id);
  assert.equal(requests.length, 2);
  assert.match(state.events.at(-1).text, /503/);
  assert.match(state.events.at(-2).text, /Interrupted.*Partial/s);
  assert.equal(state.usage.inputTokens, 72);
  assert.equal(state.usage.outputTokens, 4);
});

test("a retry wait is cancellable and never absorbs a new queued instruction", async (t) => {
  const { call, done, requests } = await agent(t, {
    onModel({ res }) {
      httpFailure(res, 429, "Slow down", { "Retry-After": "10" });
    },
  });
  for (const op of ["abort", "steer"]) {
    const { id } = await call("prompt", { id: 2, text: op });
    await until(
      async () => (await call("state", { id })).live.tool.includes("Retrying"),
      3000,
    );
    await call(op, { id, text: "Keep pending" });
    const state = await done(id);
    if (op === "abort") assert.match(state.events.at(-1).text, /Stopped/);
    else {
      assert.match(state.events.at(-1).text, /HTTP 429/);
      assert.equal(
        state.events.find((e) => e.kind === "steer").delivery,
        "unsent",
      );
    }
  }
  assert.equal(requests.length, 2);
});

test("context budgeting preserves recent prompts and complete tool pairs without rewriting the transcript", async (t) => {
  const seen = [];
  const { call, done, providerBase, folder, dir, stop, start } = await agent(
    t,
    {
      blank: true,
      onModel({ body, res, turn }) {
        seen.push(body);
        if (body.messages.at(-1).role === "user")
          return stream(
            res,
            chatEvent(
              {
                tool_calls: [
                  {
                    id: "read_" + turn,
                    index: 0,
                    function: {
                      name: "read",
                      arguments: JSON.stringify({ path: "large.txt" }),
                    },
                  },
                  {
                    id: "map_" + turn,
                    index: 1,
                    function: { name: "repo_map", arguments: "{}" },
                  },
                ],
              },
              "tool_calls",
            ),
          );
        stream(res, chatEvent({ content: "Checked." }, "stop"), {
          choices: [],
          usage: {
            prompt_tokens: 3850,
            completion_tokens: 24,
            prompt_tokens_details: { cached_tokens: 56 },
          },
        });
      },
    },
  );
  await writeFile(join(folder, "large.txt"), "payload ".repeat(5000));
  await call("add-provider", {
    name: "small",
    kind: "openai-completions",
    folder: providerBase,
    model: "coder",
    contextWindow: 6144,
    maxTokens: 1024,
  });
  let id = 2,
    state;
  for (const text of [
    "First prompt",
    "A second request",
    "New question",
    "Keep this latest instruction",
  ]) {
    ({ id } = await call("prompt", { id, text }));
    state = await done(id);
    assert.equal(state.events.at(-1).text, "Checked.");
    assert(seen.at(-1).messages.some((m) => m.content === text));
  }
  assert.equal(seen.length, 8);
  assert.equal(seen[0].stream_options.include_usage, true);
  for (const request of seen) {
    assert(
      JSON.stringify(request).length / 3 + request.max_completion_tokens <=
        6144,
    );
    const calls = request.messages.flatMap(
      (m) => m.tool_calls?.map((c) => c.id) ?? [],
    );
    const results = request.messages
      .filter((m) => m.role === "tool")
      .map((m) => m.tool_call_id);
    assert.deepEqual(results, calls);
  }
  const last = seen.at(-1).messages;
  // The first turn leaves ordinary history. While there is room, its prompt
  // appears once, inside the attributed quote.
  assert(seen[0].messages.some((m) => m.content === "First prompt"));
  assert(JSON.stringify(seen[1]).includes('"read_1"'));
  const quoting = seen.at(-2).messages;
  assert(!JSON.stringify(quoting).includes('"read_1"'));
  const first = state.events.find((e) => e.text === "First prompt").id;
  const mentions = quoting.filter((m) =>
    JSON.stringify(m).includes("First prompt"),
  );
  assert.equal(mentions.length, 1);
  assert(mentions[0].content.startsWith("[Earlier messages from people"));
  assert.equal(mentions[0].content.split("First prompt").length, 2);
  assert(
    mentions[0].content.includes(
      `Task as first requested, event ${first}, person 1:\n> First prompt`,
    ),
  );
  // The large result then takes all the room, so the quote gives way to it.
  assert(!JSON.stringify(last).includes("First prompt"));
  assert(!JSON.stringify(last).includes('"read_1"'));
  assert.equal(
    state.usage.recall.sources.find((s) => s.event === first).state,
    "omitted",
  );
  assert.match(last[0].content, /omitted/i);
  assert.match(last.find((m) => m.role === "tool").content, /shortened/i);
  assert.equal(last.filter((m) => m.role === "tool").length, 2);
  assert.deepEqual(
    [
      state.usage.inputTokens,
      state.usage.outputTokens,
      state.usage.cachedTokens,
    ],
    [3850, 24, 56],
  );
  assert(state.usage.estimatedInput + state.usage.outputLimit <= 6144);
  assert(state.usage.omitted > 0 && state.usage.shortened > 0);
  await stop();
  const room = JSON.parse(
    await readFile(join(dir, "site.json"), "utf8"),
  ).places.find((p) => p.id === id);
  assert(room.conversation.some((m) => m.text === "First prompt"));
  assert(
    room.conversation.some((m) => m.role === "tool" && m.text.length > 30000),
  );
  await start();
  assert.equal((await call("state", { id })).usage.inputTokens, 3850);
});

test("only an actual context rejection can request a single smaller history", async (t) => {
  const { call, done, requests } = await agent(t, {
    onModel({ res, turn }) {
      if (turn === 1 || turn === 3)
        return stream(res, chatEvent({ content: "OK." }, "stop"));
      httpFailure(res, 400, "maximum context length exceeded");
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Initial context" });
  await done(id);
  await call("prompt", { id, text: "Latest request" });
  assert.equal((await done(id)).events.at(-1).text, "OK.");
  assert.equal(requests.length, 3);
  assert(requests[1].some((m) => m.content === "Initial context"));
  assert(!requests[2].some((m) => m.content === "Initial context"));
  assert.equal(requests[2].at(-1).content, "Latest request");
  await call("prompt", { id, text: "Always refused" });
  assert.match((await done(id)).events.at(-1).text, /HTTP 400/);
  assert.equal(requests.length, 5);
});

test("oversize current prompts fail locally with a useful explanation", async (t) => {
  const { call, done, requests, providerBase } = await agent(t, {
    blank: true,
  });
  await call("add-provider", {
    name: "small",
    kind: "openai-completions",
    folder: providerBase,
    model: "coder",
    contextWindow: 4096,
    maxTokens: 512,
  });
  const { id } = await call("prompt", {
    id: 2,
    text: "Very large input. ".repeat(2200),
  });
  const state = await done(id);
  assert.equal(requests.length, 0);
  assert.match(state.events.at(-1).text, /context window.*shorten/i);
  await call("prompt", { id, text: "Short prompt" });
  assert.equal((await done(id)).events.at(-1).kind, "assistant");
  assert.equal(requests.length, 1);
});

test("Responses and Messages track reported usage without exposing it to ordinary readers", async (t) => {
  const { api, call, done, providerBase } = await agent(t, {
    blank: true,
    onModel({ res, body }) {
      if (body.input)
        return stream(res, {
          type: "response.completed",
          response: {
            status: "completed",
            usage: {
              input_tokens: 422,
              output_tokens: 17,
              input_tokens_details: { cached_tokens: 80 },
            },
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: "Complete." }],
              },
            ],
          },
        });
      stream(
        res,
        {
          type: "message_start",
          message: {
            usage: {
              input_tokens: 90,
              cache_read_input_tokens: 12,
              cache_creation_input_tokens: 7,
              output_tokens: 1,
            },
          },
        },
        blockStart(0, { type: "text", text: "Complete." }),
        blockStop(0),
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { input_tokens: 90, output_tokens: 9 },
        },
        { type: "message_stop" },
      );
    },
  });
  const invite = await call("invite", { id: 2, role: 1 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Reader",
  });
  for (const [kind, input, output, cached] of [
    ["openai-responses", 422, 17, 80],
    ["anthropic-messages", 109, 9, 12],
  ]) {
    await call("add-provider", {
      name: kind,
      kind,
      model: "model",
      folder: providerBase,
    });
    const { id } = await call("prompt", {
      id: 2,
      model: kind + "/model",
      text: "Count",
    });
    const { usage } = await done(id);
    assert.deepEqual(
      [usage.inputTokens, usage.outputTokens, usage.cachedTokens],
      [input, output, cached],
    );
    assert.equal(usage.turn.inputTokens, input);
    assert.equal(usage.session.outputTokens, output);
    assert.equal(usage.turn.cachedTokens, cached);
    assert.equal(
      usage.turn.creationTokens,
      kind === "anthropic-messages" ? 7 : 0,
    );
    const shared = await api(guest.token, { op: "state", id });
    assert(!shared.usage?.inputTokens);
    assert(!shared.usage?.session?.requests);
    assert(!shared.usage?.turn?.requests);
  }
});

test("state sends only new visible events and invalidates cursors on edits, access changes and restart", async (t) => {
  const { call, token, base, api, start, stop } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Cursors",
  });
  await call("message", { id, text: "History".repeat(8000) });
  const guest = await api("", {
    op: "join",
    name: "Editor",
    token: (await call("invite", { id, role: 3 })).token,
  });
  const { id: subject } = await api(guest.token, {
    op: "request",
    id,
    text: "Review this",
  });
  const fetchState = async (key, previous = {}) => {
    const response = await fetch(base + "/api", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + key,
        Origin: base,
      },
      body: JSON.stringify({
        op: "state",
        id,
        token: previous.instance,
        cursor: previous.cursor,
      }),
    });
    assert.equal(response.status, 200);
    return {
      ...(await response.json()),
      instance: response.headers.get("x-instance"),
    };
  };
  const initial = await fetchState(token);
  assert.equal(initial.events.length, 2);
  await call("message", { id, text: "New" });
  const update = await fetchState(token, initial);
  assert.equal(update.append, true);
  assert.deepEqual(
    update.events.map((e) => e.text),
    ["New"],
  );
  assert(JSON.stringify(update).length < 4096);
  const other = await fetchState(guest.token, update);
  assert.equal(other.append, false);
  assert.equal(other.events.length, 3);
  await call("dismiss", { id, subject });
  const changed = await fetchState(token, update);
  assert.equal(changed.append, false);
  assert.equal(changed.events[1].kind, "dismissed");
  await call("work", { subject: guest.id, flag: true });
  const machine = await fetchState(guest.token);
  await call("work", { subject: guest.id, flag: false });
  assert.equal((await fetchState(guest.token, machine)).append, false);
  await stop();
  await start();
  assert.equal((await fetchState(token, changed)).append, false);
});

test("stream updates leave the durable prompt untouched until a checkpoint", async (t) => {
  let sink;
  const { call, dir, done } = await agent(t, {
    onModel: ({ res }) => {
      sink = res;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(": start\n\n");
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Stream" });
  await until(() => sink);
  const path = join(dir, "site.json");
  const { ino } = await stat(path);
  for (let i = 1; i <= 3; i++) {
    sink.write('data: {"choices":[{"delta":{"content":"x"}}]}\n\n');
    await until(
      async () => (await call("state", { id })).live.partial === "x".repeat(i),
    );
    await new Promise((resolve) => setTimeout(resolve, 380));
  }
  assert.equal((await stat(path)).ino, ino);
  sink.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
  await done(id);
  const saved = JSON.parse(await readFile(path, "utf8"));
  assert.equal(saved.places.find((p) => p.id === id).events.at(-1).text, "xxx");
});

test("retention rotates private pre-trim backups and refuses to drop revisions if backup fails", async (t) => {
  const { dir, call, token, api } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    kind: "document",
    name: "Versions",
    text: "archived original",
  });
  for (let version = 1; version <= 50; version++)
    await call("edit", { id, version, text: "draft " + version });
  const file = join(dir, "history-0.json");
  await mkdir(file);
  const edit = { op: "edit", id, version: 51, text: "new draft" };
  await api(token, edit, 503);
  assert.equal(
    (await call("history", { id, version: 1 })).text,
    "archived original",
  );
  assert.equal((await call("state", { id })).text, "draft 50");
  await rename(file, join(dir, "obstruction"));
  await api(token, edit);
  const backup = JSON.parse(await readFile(file, "utf8"));
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(
    backup.places.find((p) => p.id === id).editions[0].text,
    "archived original",
  );
  const live = await call("history", { id });
  assert.equal(live.versions.length, 41);
  assert.equal(live.versions.at(-1).version, 52);
  assert(
    !(await readFile(join(dir, "site.json"), "utf8")).includes(
      "archived original",
    ),
  );
  await api(token, { op: "history", id, version: 1 }, 404);
  for (let version = 52; version <= 84; version++)
    await call("edit", { id, version, text: "draft " + version });
  for (const [slot, current] of [
    [0, 85],
    [1, 63],
    [2, 74],
  ]) {
    const db = JSON.parse(
      await readFile(join(dir, "history-" + slot + ".json"), "utf8"),
    );
    assert.equal(db.places.find((p) => p.id === id).version, current);
  }
});

test("online backup restores a committed running site once to a new directory without reactivating access", async (t) => {
  const { dir, call, token, api, stop, start, cli } = await agent(t);
  const { id } = await call("prompt", { id: 2, text: "wait here" });
  await until(async () => (await call("state", { id })).live.partial);
  const invite = await call("invite", { id: 2, role: 2 });
  const path = cli("backup");
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.notEqual(cli("backup"), path);
  assert.throws(() => cli("restore", "--from", path), /new directory/);
  await call("message", { id, text: "Later" });
  await stop();
  const old = dir + "-source";
  await rename(dir, old);
  const source = join(old, path.split("/").at(-1));
  await writeFile(join(old, "bad.json"), '{"schema":99}');
  assert.throws(
    () => cli("restore", "--from", join(old, "bad.json")),
    /site|backup/i,
  );
  cli("restore", "--from", source);
  assert.throws(() => cli("restore", "--from", source), /new directory/);
  const link = await start();
  await api(token, { op: "state", id }, 401);
  await api("", { op: "join", name: "Invalid", token: invite.token }, 410);
  const owner = await api("", { op: "join", kind: "owner", token: link });
  const state = await api(owner.token, { op: "state", id });
  assert.equal(state.events[0].text, "wait here");
  assert(!state.events.some((e) => e.text === "Later"));
  assert(
    state.events.some((e) => e.kind === "error" && e.text.includes("stopped")),
  );
  assert(!state.rows.find((r) => r.id === id).running);
  assert.equal((await api(owner.token, { op: "devices" })).length, 1);
});

test("session retention protects outstanding requests and can restore a pre-trim snapshot", async (t) => {
  const { call, dir, stop, start, api, cli } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Events",
  });
  const { id: subject } = await call("request", { id, text: "Outstanding" });
  await stop();
  const site = join(dir, "site.json");
  const db = JSON.parse(await readFile(site, "utf8"));
  const room = db.places.find((p) => p.id === id);
  for (let n = 1; n < 1000; n++) {
    room.events.push({
      id: db.next++,
      name: "Owner",
      kind: "message",
      time: n,
      text: "Old entry " + n,
      author: 1,
    });
  }
  for (let n = 0; n < 130; n++) {
    room.conversation.push(
      { role: "user", text: "Query " + n },
      {
        role: "assistant",
        calls: [{ id: "tool" + n, name: "read", args: "{}" }],
      },
      { role: "tool", ref: "tool" + n, text: "Output" },
      { role: "assistant", text: "ok" },
    );
  }
  await writeFile(site, JSON.stringify(db));
  await start();
  await call("message", { id, text: "New message" });
  const events = (await call("state", { id })).events;
  assert.equal(events.length, 800);
  assert.equal(events[0].id, subject);
  assert.equal(events.at(-1).text, "New message");
  assert(!events.some((e) => e.text === "Old entry 1"));
  const saved = JSON.parse(await readFile(site, "utf8")).places.find(
    (p) => p.id === id,
  );
  assert.equal(saved.conversation.length, 384);
  assert.equal(saved.conversation[0].role, "user");
  assert.equal(saved.conversation[1].calls[0].id, saved.conversation[2].ref);
  await stop();
  const old = dir + "-source";
  await rename(dir, old);
  cli("restore", "--from", join(old, "history-0.json"));
  const owner = await api("", {
    op: "join",
    kind: "owner",
    token: await start(),
  });
  const restored = await api(owner.token, { op: "state", id });
  assert.equal(restored.events[1].text, "Old entry 1");
  assert.equal(restored.events.length, 1001);
});

test("pending links and requests have limits and release capacity when used or dismissed", async (t) => {
  const { api, token, call } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Pending",
  });
  const pair = { op: "pair", subject: 1 };
  const invite = { op: "invite", role: 1, id };
  const request = { op: "request", id, text: "Review" };
  for (const action of [pair, invite, request]) {
    const first = await api(token, action);
    for (let n = 1; n < 32; n++) await api(token, action);
    await api(token, action, 409);
    if (action === request) await call("dismiss", { id, subject: first.id });
    else
      await api("", {
        op: "join",
        kind: action === pair ? "login" : "",
        name: "Member",
        token: first.token,
      });
    await api(token, action);
  }
});

test("a pending search respects a change in read policy and a fresh search can proceed", async (t) => {
  // Hold the tool request at the model boundary. The companion Blood test
  // holds an actual search result after the worker finishes, before delivery.
  const release = Promise.withResolvers();
  let pending = false;
  const { call, base, folder, requests, done } = await agent(t, {
    respond: async ({ messages }, round) => {
      if (round === 1) {
        pending = true;
        await release.promise;
      }
      return messages.at(-1).role === "user"
        ? {
            calls: [
              {
                name: "code_search",
                args: { query: "SearchTerm", regex: true },
              },
            ],
          }
        : { text: "Finished" };
    },
  });
  await writeFile(join(folder, "note.ts"), "// SearchTerm private result\n");
  const { id } = await call("prompt", { id: 2, text: "Inspect project" });
  try {
    await until(() => pending);
    const s = await call("state", { id });
    assert(s.rows.find((p) => p.id === id).running);
    assert(!s.events.some((e) => e.kind === "tool" || e.kind === "tool-error"));
    await call("coding", { id: 2, coding: { own: true, read: false } });
    const health = await fetch(base + "/health", {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(health.status, 200);
    await health.text();
  } finally {
    release.resolve();
  }
  const result = await done(id);
  assert(
    result.events.some(
      (e) => e.kind === "tool-error" && /disabled|changed/.test(e.text),
    ),
  );
  assert(!JSON.stringify([requests, result.events]).includes("private result"));
  await call("coding", { id: 2, coding: { own: true, read: true } });
  const next = await call("prompt", { id, text: "Try again" });
  assert(
    (await done(next.id)).events.some(
      (e) => e.kind === "tool" && e.text.includes("private result"),
    ),
  );
});
test("successful device handoff retires only the presenting login", async (t) => {
  const { api, link } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const fresh = async (current) =>
    api(current, {
      op: "join",
      kind: "login",
      token: (await api(token, { op: "pair", subject: 1 })).token,
    });
  const other = await fresh("");
  const next = await fresh(token);
  await api(token, { op: "state", id: 2 }, 401);
  await api(other.token, { op: "state", id: 2 });
  await api(next.token, { op: "state", id: 2 });
});
test("project writes share only within group writable folders and preserve existing modes", async (t) => {
  const { chmod } = await import("node:fs/promises");
  const { dir, folder, call, done } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? { calls: [{ name: "read", args: { path: "shared/exec.sh" } }] }
        : turn === 2
          ? {
              calls: [
                "shared/new.txt",
                "private.txt",
                "shared/exec.sh",
                "newdir/",
              ].map((path) => ({
                name: "write",
                args: { path, content: "echo changed" },
              })),
            }
          : { text: "done" },
  });
  await mkdir(join(folder, "shared"));
  await chmod(join(folder, "shared"), 0o770);
  await chmod(folder, 0o700);
  await writeFile(join(folder, "shared/exec.sh"), "echo old");
  await chmod(join(folder, "shared/exec.sh"), 0o750);
  const { id } = await call("prompt", { id: 2, text: "edit" });
  await done(id);
  const mode = async (p) => (await stat(p)).mode & 0o777;
  assert.equal(await mode(join(folder, "shared/new.txt")), 0o660);
  await call("upload", {
    id: 2,
    root: (await call("files", { id: 2 })).root,
    folder: "shared",
    name: "note.txt",
    text: Buffer.from("ok").toString("base64"),
  });
  assert.equal(await mode(join(folder, "shared/note.txt")), 0o660);
  assert.equal(await mode(join(folder, "shared/exec.sh")), 0o750);
  assert.equal(
    await readFile(join(folder, "shared/exec.sh"), "utf8"),
    "echo changed",
  );
  assert.equal(await mode(join(folder, "private.txt")), 0o600);
  assert.equal(await mode(join(dir, "site.json")), 0o600);
  await assert.rejects(stat(join(folder, "newdir")), { code: "ENOENT" });
});
test("new sessions share a bounded title without changing the first message", async (t) => {
  const { call, done } = await agent(t);
  const text = "Review\t  Café\r\n\n  with\u00a0 the team " + "x".repeat(60);
  for (const op of ["message", "request", "prompt", "plan"]) {
    const sent = await call(op, { id: 2, kind: "session", text });
    const id = sent.destination || sent.id;
    const state = await done(id);
    assert.equal(
      state.rows.find((row) => row.id === id).name,
      "Review Café with the team",
      op,
    );
    assert.ok(
      state.events.some((event) => event.text === text),
      op,
    );
  }
});

test("session titles keep complete words and graphemes inside the byte limit", async (t) => {
  const { call } = await agent(t);
  const exact = "a".repeat(68) + " fin";
  const url = "https://example.test/" + "a".repeat(100);
  for (const [text, expected] of [
    [exact + " more", exact],
    [url, url.slice(0, 72)],
    ["東京".repeat(16), "東京".repeat(12)],
    ["é".repeat(38), "é".repeat(36)],
    ["x".repeat(71) + "e\u0301", "x".repeat(71)],
    ["👩‍💻".repeat(7), "👩‍💻".repeat(6)],
    ["x" + "\u0301".repeat(50), "New session"],
  ]) {
    const { destination: id } = await call("message", {
      id: 2,
      kind: "session",
      text,
    });
    const { rows } = await call("state", { id });
    assert.equal(rows.find((row) => row.id === id).name, expected);
  }
});

test("a session rename checks the reviewed name before changing anything", async (t) => {
  const { call, api, token } = await agent(t);
  const name = "Keep   this  " + "é".repeat(70);
  const { id } = await call("create", { kind: "session", id: 2, name });
  const title = async () =>
    (await call("state", { id })).rows.find((row) => row.id === id).name;
  await call("message", { id, text: "Don't retitle this session." });
  assert.equal(await title(), name);
  const rename = { op: "rename", id, text: name, name: "Reviewed" };
  await api(token, { ...rename, name: "é".repeat(81) }, 400);
  await api(token, rename);
  await api(token, { ...rename, name: "Stale" }, 409);
  assert.equal(await title(), "Reviewed");
  await call("archive", { id, flag: true });
  await api(token, { ...rename, text: "Reviewed", name: "Hidden" }, 409);
});

test("participants need Editor to rename or archive sessions they started", async (t) => {
  const { api, call } = await agent(t);
  const { token } = await call("invite", { id: 2, role: 2 });
  const guest = await api("", { op: "join", token, name: "Pat" });
  const { destination: id } = await api(guest.token, {
    op: "message",
    kind: "session",
    id: 2,
    text: "Hello",
  });
  assert(id > 2);
  const actions = [
    { op: "rename", id, name: "New" },
    { op: "archive", id, flag: true },
  ];
  for (const a of actions) await api(guest.token, a, 403);
  await call("grant", { id: 2, subject: guest.id, role: 3 });
  for (const a of actions) await api(guest.token, a);
});
test("file-scoped repository maps do not repeat a filename as a folder", async (t) => {
  const { folder, call, done, requests } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              { name: "repo_map", args: { path: "src/item.js", depth: 1 } },
            ],
          }
        : { text: "done" },
  });
  await mkdir(join(folder, "src"));
  await writeFile(join(folder, "src/item.js"), "// ok");
  const { id } = await call("prompt", { id: 2, text: "map" });
  await done(id);
  assert.match(requests[1].at(-1).content, /^src\/item\.js$/m);
});
test("verification warns about changed checks beside a successful run without changing the outcome", async (t) => {
  const { call, dir, done, folder, requests } = await agent(t, {
    toolPath: true,
    respond: ({ messages }) => {
      const prompt = messages.at(-1).content;
      if (prompt === "Add skip")
        return {
          calls: [
            { name: "read", args: { path: "tests/app.test.js" } },
            {
              name: "edit",
              args: {
                path: "tests/app.test.js",
                edits: [
                  {
                    oldText: 'test("existing"',
                    newText: 'test.skip("existing"',
                  },
                ],
              },
            },
            {
              name: "bash",
              args: { command: "node --test tests/app.test.js" },
            },
          ],
        };
      if (prompt === "Shell skip")
        return {
          calls: [
            {
              name: "bash",
              args: {
                command:
                  'printf \'test.skip("existing", () => {});\\ntest("bounds", () => { expect(count).toBeGreaterThan(1); });\\nit.only("new", () => {});\\n\' > tests/app.test.js',
              },
            },
            {
              name: "bash",
              args: { command: "node --test tests/app.test.js" },
            },
          ],
        };
      if (prompt === "Reduce threshold")
        return {
          calls: [
            { name: "read", args: { path: "tests/app.test.js" } },
            {
              name: "edit",
              args: {
                path: "tests/app.test.js",
                edits: [
                  {
                    oldText: "expect(count).toBeGreaterThan(5);",
                    newText: "expect(count).toBeGreaterThan(1);",
                  },
                ],
              },
            },
            {
              name: "bash",
              args: { command: "node --test tests/app.test.js" },
            },
          ],
        };
      return { text: "Done." };
    },
  });
  await writeFile(join(folder, "package.json"), '{"name":"review-demo"}\n');
  await mkdir(join(folder, "tests"));
  await writeFile(
    join(folder, "tests/app.test.js"),
    'test("existing", () => {});\ntest("bounds", () => { expect(count).toBeGreaterThan(5); });\n',
  );
  await mkdir(join(dir, "../tools"));
  await writeFile(
    join(dir, "../tools/node"),
    '#!/bin/sh\necho "# tests 1"\necho "# pass 1"\necho "# fail 0"\nexit 0\n',
    { mode: 0o700 },
  );

  let before = requests.length;
  let { id } = await call("prompt", { id: 2, text: "Add skip" });
  let approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: approval.id, flag: true });
  let state = await done(id);
  let ev = state.events.find((e) => e.kind === "verification");
  assert.match(
    ev.text,
    /Passed · project tests · node --test tests\/app\.test\.js/,
  );
  assert.match(
    ev.text,
    /Review warning · test\.skip · "tests\/app\.test\.js:1" · high/,
  );
  let detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "tested");
  assert.equal(detail.evidence, "tests");
  assert.equal(detail.failed, false);
  assert.equal(detail.incomplete, true);
  assert.equal(detail.review[0].rule, "test.skip");
  assert.equal(detail.review[0].path, "tests/app.test.js");
  assert.equal(detail.review[0].line, 1);
  let reminders = requests
    .slice(before)
    .filter((ms) => /Verification reminder/.test(ms.at(-1).content));
  assert.equal(reminders.length, 1);
  assert.match(reminders[0].at(-1).content, /Review the changed checks/);

  before = requests.length;
  ({ id } = await call("prompt", { id: 2, text: "Reduce threshold" }));
  approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: approval.id, flag: true });
  state = await done(id);
  ev = state.events.find((e) => e.kind === "verification");
  assert.match(
    ev.text,
    /Passed · project tests · node --test tests\/app\.test\.js/,
  );
  assert.match(
    ev.text,
    /Review warning · threshold · toBeGreaterThan · "tests\/app\.test\.js:2" · high/,
  );
  detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "tested");
  assert.equal(detail.failed, false);
  assert.equal(detail.review.length, 1);
  assert.equal(detail.review[0].rule, "threshold");

  before = requests.length;
  ({ id } = await call("prompt", { id: 2, text: "Shell skip" }));
  for (let i = 0; i < 2; i++) {
    approval = await until(
      async () => (await call("state", { id })).live.dialogs[0],
    );
    await call("dialog", { id, name: approval.id, flag: true });
  }
  state = await done(id);
  ev = state.events.find((e) => e.kind === "verification");
  assert.match(
    ev.text,
    /Passed · project tests · node --test tests\/app\.test\.js/,
  );
  assert.match(
    ev.text,
    /Review warning · it\.only · "tests\/app\.test\.js:3" · possible/,
  );
  detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "tested");
  assert.equal(detail.review[0].rule, "it.only");
  assert.equal(detail.review[0].confidence, "possible");
});

test("project check mappings validate scopes and expose responsible effective listings", async (t) => {
  const { call, api, token, folder } = await agent(t);
  await call("defaults", { id: 2, folder, flag: true });
  const checks = [
    { command: "npm test", directory: "", prefix: "tests", kind: "test" },
  ];
  await call("checks", { id: 2, checks });
  let share = await call("share", { id: 2 });
  assert.deepEqual(
    share.checks,
    checks.map((check) => ({ ...check, repeatable: false })),
  );
  assert.equal(share.checksActive, true);
  assert.equal(share.checksError, "");
  assert.equal(share.effectiveChecks.length, 1);
  assert.equal(share.effectiveChecks[0].source, "configured");
  assert.equal(share.effectiveChecks[0].prefix, "tests");
  assert.equal(share.effectiveChecks[0].kind, "test");
  for (const invalid of [
    [
      {
        command: "npm test",
        directory: "",
        prefix: "../outside",
        kind: "test",
      },
    ],
    [
      {
        command: "npm test; echo ok",
        directory: "",
        prefix: "tests",
        kind: "test",
      },
    ],
    [
      { command: "npm test", directory: "", prefix: "tests", kind: "test" },
      { command: "npm test", directory: "", prefix: "tests", kind: "test" },
    ],
    [
      { command: "npm test", directory: "", prefix: "tests", kind: "test" },
      { command: "npm run lint", directory: "", prefix: "tests", kind: "lint" },
    ],
  ])
    await api(token, { op: "checks", id: 2, checks: invalid }, 400);
  await call("defaults", { id: 2, folder, flag: false });
  share = await call("share", { id: 2 });
  assert.equal(share.checksActive, false);
  assert.equal(share.effectiveChecks[0].source, "configured");
  assert.match(
    share.effectiveChecks[0].reason,
    /Inactive until project trust is enabled/,
  );
});

test("verification reports only new debug lines, with locations", async (t) => {
  const { folder, call, done } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              { name: "read", args: { path: "main.js" } },
              {
                name: "edit",
                args: {
                  path: "main.js",
                  edits: [{ oldText: "// here", newText: "// [DEBUG-new]" }],
                },
              },
            ],
          }
        : { text: "Done" },
  });
  await writeFile(join(folder, "main.js"), "// [DEBUG-existing]\n// here\n");
  const { id } = await call("prompt", { id: 2, text: "edit" });
  const s = await done(id);
  const report = s.events.find((e) => e.kind === "verification").text;
  assert.match(report, /main.js:2/);
  assert.doesNotMatch(report, /main.js:1/);
});
test("status distinguishes missing and unsafe directories", async (t) => {
  const { folder } = await setup(t);
  const { chmod } = await import("node:fs/promises");
  const status = (dir) =>
    execFileSync(
      process.env.BW_BINARY || "./bloodwaffle",
      ["status", "--dir", dir],
      { stdio: "pipe" },
    );
  assert.throws(() => status(join(folder, "missing")), /does not exist/);
  await chmod(folder, 0o755);
  assert.throws(() => status(folder), /private data directory/);
});

test("invitation visibility and withdrawal both require owner or issuing admin on the item", async (t) => {
  const { call, api, base } = await agent(t);
  const admin = async (name) =>
    api("", {
      op: "join",
      name,
      token: (await call("invite", { id: 2, role: 4 })).token,
    });
  const first = await admin("First"),
    second = await admin("Second");
  const viewer = await api("", {
    op: "join",
    name: "Guest",
    token: (await call("invite", { id: 2, role: 1 })).token,
  });
  const create = { op: "invite", id: 2, role: 2 };
  const link = await api(first.token, create);
  const withdraw = { op: "withdraw", id: 2, subject: link.id };
  assert.equal(
    (await api(second.token, { op: "share", id: 2 })).invites.length,
    0,
  );
  await api(second.token, withdraw, 404);
  await api(viewer.token, withdraw, 403);
  await api(first.token, { ...withdraw, id: 3 }, 404);
  assert.deepEqual(
    (await api(first.token, { op: "share", id: 2 })).invites.map((x) => x.id),
    [link.id],
  );
  await api(first.token, withdraw);
  for (let n = 0; n < 32; n++) await api(first.token, create);
  const full = await fetch(base + "/api", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + second.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(create),
  });
  assert.equal(full.status, 409);
  assert.match((await full.json()).error, /owner.*issuer/i);
  const visible = (await call("share", { id: 2 })).invites;
  assert.equal(visible.length, 32);
  await call("withdraw", { id: 2, subject: visible[0].id });
  await api(second.token, create);
});
test("accepting an invitation in place preserves the original device and never consumes a login link", async (t) => {
  const { call, api, token } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Shared child",
  });
  const invite = await call("invite", { id, role: 1 });
  const guest = await api("", {
    op: "join",
    kind: "invite",
    token: invite.token,
    name: "Partner",
  });
  const accept = (token, status = 200) =>
    api(guest.token, { op: "accept-invitation", token }, status);
  const before = await api(guest.token, { op: "devices" });
  const more = await call("invite", { id: 3, role: 2 });
  const grant = await accept(more.token);
  assert.equal(grant.destination, 3);
  assert.equal(grant.id, guest.id);
  assert.equal(grant.token, "");
  await accept(more.token, 410);
  const login = await call("pair", { subject: 1 });
  await accept(login.token, 400);
  assert.deepEqual(await api(guest.token, { op: "devices" }), before);
  assert.equal(
    (await api("", { op: "join", kind: "login", token: login.token })).id,
    1,
  );
  const state = await api(guest.token, { op: "state", id: 3 });
  assert.equal(state.who, guest.id);
  assert.deepEqual(
    state.rows.map((r) => r.id),
    [3, id],
  );
  assert(!state.work);
  const last = await call("invite", { id, role: 2 });
  await api(guest.token, { op: "logout" });
  await accept(last.token, 401);
  assert.equal(
    (await api(token, { op: "accept-invitation", token: last.token })).id,
    1,
  );
});

test("sharing changes require the reviewed access list and cannot grant a blocked account machine access", async (t) => {
  const { call, api, token } = await agent(t);
  const invitation = await call("invite", { id: 2, role: 2 });
  const guest = await api("", {
    op: "join",
    kind: "invite",
    token: invitation.token,
    name: "Guest",
  });
  const directory = await call("share", { id: 1 });
  const item = await call("share", { id: 2 });
  assert.match(directory.stamp, /^[a-f0-9]{64}$/);
  assert.notEqual(directory.stamp, item.stamp);
  await call("grant", { id: 2, subject: guest.id, role: 1, token: item.stamp });
  await api(
    token,
    { op: "grant", id: 2, subject: guest.id, role: 4, token: item.stamp },
    409,
  );
  assert.equal(
    (await call("share", { id: 2 })).rows.find((row) => row.id === guest.id)
      .role,
    1,
  );
  await call("block", { subject: guest.id, flag: true });
  await api(
    token,
    { op: "work", subject: guest.id, flag: true, token: directory.stamp },
    409,
  );
  await api(token, { op: "work", subject: guest.id, flag: true }, 409);
  await call("block", { subject: guest.id, flag: false });
  assert.equal(
    (await call("share", { id: 1 })).rows.find((row) => row.id === guest.id)
      .work,
    false,
  );
});

test("an expired device cannot accidentally redeem a guest invitation", async (t) => {
  const { call, api } = await agent(t);
  const { token } = await call("invite", { id: 2, role: 1 });
  await api("expired", { op: "join", kind: "invite", token }, 401);
  const guest = await api("", {
    op: "join",
    kind: "invite",
    name: "Reader",
    token,
  });
  assert.equal(guest.destination, 2);
});

test("omitted prompt options retain saved session settings, empty strings reset them", async (t) => {
  const bodies = [];
  const { call, done, providerBase } = await agent(t, {
    respond: (body) => {
      bodies.push(body);
      return { text: "Done" };
    },
  });
  await call("add-provider", {
    name: "alternative",
    kind: "openai-completions",
    folder: providerBase,
    text: "fixture",
    model: "second",
    flag: true,
  });
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Options",
  });
  await call("defaults", { id, model: "alternative/second", thinking: "high" });
  await call("prompt", { id, text: "From widget" });
  const retained = await done(id);
  assert.deepEqual(
    [retained.model, retained.thinking],
    ["alternative/second", "high"],
  );
  assert.equal(bodies.length, 1);
  assert.deepEqual(
    [bodies[0].model, bodies[0].reasoning_effort],
    ["second", "high"],
  );
  await call("prompt", { id, text: "Change one", thinking: "low" });
  await done(id);
  assert.deepEqual(
    [bodies[1].model, bodies[1].reasoning_effort],
    ["second", "low"],
  );
  await call("prompt", { id, text: "Reset", model: "", thinking: "" });
  const reset = await done(id);
  assert.deepEqual([reset.model, reset.thinking], ["", ""]);
  assert.equal(bodies[2].model, "test-model");
});

test("a whole-file write needs the read in the request that proposed it", async (t) => {
  const path = "whole.txt";
  const read = { name: "read", args: { path } };
  const write = (content) => ({ name: "write", args: { path, content } });
  const { call, folder, done, requests } = await agent(t, {
    respond: (_, turn) => {
      if (turn === 1) return { calls: [read, write("too soon")] };
      if (turn === 2) return { calls: [write("delivered"), write("twice")] };
      return { text: "Done." };
    },
  });
  await writeFile(join(folder, path), "original");
  const { id } = await call("prompt", { id: 2, text: "Replace the file" });
  const state = await done(id);
  assert.equal(requests.length, 3);
  assert.equal(requests[1].at(-2).content, "original");
  assert.match(requests[1].at(-1).content, /complete.*read|read.*complete/i);
  assert.deepEqual(
    state.events.filter((e) => e.name === "write").map((e) => e.kind),
    ["tool-error", "tool", "tool-error"],
  );
  assert.equal(await readFile(join(folder, path), "utf8"), "delivered");
});

test("shortened and omitted reads cannot replace files, even after restart", async (t) => {
  const big = "payload ".repeat(2500) + "last line\r\n";
  const small = "small\r\n";
  const write = (path) => ({
    name: "write",
    args: { path, content: "updated" },
  });
  const { call, folder, done, requests, stop, start, providerBase } =
    await agent(t, {
      blank: true,
      respond: (_, turn) => {
        if (turn === 1)
          return {
            calls: ["big.txt", "small.txt"].map((path) => ({
              name: "read",
              args: { path },
            })),
          };
        if (turn === 2)
          return { calls: [write("big.txt"), write("small.txt")] };
        if (turn === 4 || turn === 6) return { calls: [write("big.txt")] };
        return { text: "Done." };
      },
    });
  for (const [name, contextWindow] of [
    ["small", 6144],
    ["large", 32768],
  ]) {
    await call("add-provider", {
      name,
      kind: "openai-completions",
      folder: providerBase,
      model: "coder",
      contextWindow,
      maxTokens: 1024,
    });
  }
  const file = join(folder, "big.txt");
  await writeFile(file, big);
  await writeFile(join(folder, "small.txt"), small);
  const { id } = await call("prompt", {
    id: 2,
    text: "Read both",
    model: "small/coder",
  });
  await done(id);
  assert.equal(requests.length, 3);
  assert.match(requests[1].at(-2).content, /shortened/i);
  assert(!JSON.stringify(requests[1]).includes("last line"));
  assert.equal(requests[1].at(-1).content, small);
  assert.match(requests[2].at(-2).content, /complete unmasked read/);
  assert.equal(await readFile(file, "utf8"), big);
  assert.equal(await readFile(join(folder, "small.txt"), "utf8"), "updated");
  await stop();
  await start();
  await call("prompt", { id, text: "Retry", model: "small/coder" });
  await done(id);
  assert.equal(requests.length, 5);
  assert.match(requests[3][0].content, /omitted/i);
  assert(!requests[3].some((m) => m.role === "tool"));
  assert.match(requests[4].at(-1).content, /complete unmasked read/);
  assert.equal(await readFile(file, "utf8"), big);
  await call("prompt", {
    id,
    text: "Try with the whole history",
    model: "large/coder",
  });
  await done(id);
  assert.equal(requests.length, 7);
  assert.equal(requests[5].find((m) => m.role === "tool").content, big);
  assert.equal(await readFile(file, "utf8"), "updated");
});

test("legacy read flags preserve drift checks without granting replacement", async (t) => {
  const path = "old.txt";
  const { call, dir, folder, done, stop, start, requests } = await agent(t, {
    respond: (_, turn) => {
      if (turn === 1) return { calls: [{ name: "read", args: { path } }] };
      if (turn === 3)
        return {
          calls: [
            { name: "write", args: { path, content: "unexpected" } },
            {
              name: "edit",
              args: { path, edits: [{ oldText: "old", newText: "edited" }] },
            },
          ],
        };
      return { text: "Done." };
    },
  });
  await writeFile(join(folder, path), "old contents");
  const { id } = await call("prompt", { id: 2, text: "Read" });
  await done(id);
  await stop();
  const snapshot = join(dir, "site.json");
  const db = JSON.parse(await readFile(snapshot, "utf8"));
  const session = db.places.find((p) => p.id === id);
  assert.equal(session.observed.length, 1);
  session.observed[0].complete = true;
  delete session.observed[0].readId;
  for (const msg of session.conversation) delete msg.readId;
  await writeFile(snapshot, JSON.stringify(db));
  await start();
  await call("prompt", { id, text: "Update" });
  await done(id);
  assert.equal(
    requests[2].find((m) => m.role === "tool").content,
    "old contents",
  );
  assert.match(requests[3].at(-2).content, /complete unmasked read/);
  assert.equal(await readFile(join(folder, path), "utf8"), "edited contents");
});

test("redaction precedes paging and incomplete reads never authorise whole-file replacement", async (t) => {
  const canary = "SYNTHETIC_MATERIAL_42";
  const config =
    "DB_PASSWORD=" +
    canary +
    "\n-----BEGIN PRIVATE KEY-----\n" +
    canary +
    "\n-----END PRIVATE KEY-----\nordinary";
  const src =
    "type User = { password: string; }\nconst payload = { password: password };";
  const read = (path, more = {}) => ({ name: "read", args: { path, ...more } });
  const write = (path, content) => ({ name: "write", args: { path, content } });
  const { folder, dir, call, requests } = await agent(t, {
    respond: (_, n) =>
      n === 1
        ? {
            calls: [
              read("config.txt"),
              read("config.txt", { offset: 3, limit: 1 }),
              write("config.txt", "truncated"),
              write("copy.txt", "[redacted]"),
              read("source.ts"),
              read("page.txt"),
              write("page.txt", "part"),
              read("boundary.txt"),
              read("wide.txt"),
              write("wide.txt", "part"),
            ],
          }
        : n === 2
          ? {
              calls: [
                write("source.ts", src),
                write("config.txt", "masked"),
                write("page.txt", "part"),
                write("wide.txt", "part"),
              ],
            }
          : { text: "Done" },
  });
  const short = Array(2000).fill("a").join("\n");
  const files = {
    "config.txt": config,
    "source.ts": src,
    "page.txt": short + "\nextra",
    "boundary.txt": short,
    "wide.txt": "x".repeat(60000),
  };
  for (const [name, body] of Object.entries(files))
    await writeFile(join(folder, name), body);
  const { id } = await call("prompt", { id: 2, text: "Read and preserve" });
  const result = await until(async () => {
    const s = await call("state", { id });
    return (
      (s.live.dialogs.length || !s.rows.find((r) => r.id === id).running) && s
    );
  });
  assert.equal(result.live.dialogs.length, 0);
  const entries = result.events.filter((e) => e.kind.startsWith("tool"));
  assert.equal(entries.length, 14);
  for (const body of [
    JSON.stringify(result),
    JSON.stringify(requests),
    await readFile(join(dir, "site.json"), "utf8"),
  ])
    assert(!body.includes(canary));
  assert.match(entries[1].text, /redacted/);
  assert.match(entries[2].text, /incomplete|masked/);
  assert.match(entries[3].text, /placeholder/);
  assert.equal(entries[4].text, src);
  assert.equal(requests[1].find((m) => m.content === src)?.role, "tool");
  assert.equal(entries[10].kind, "tool");
  assert.match(entries[5].text, /Continue at offset 2001/);
  assert.equal(entries[7].text, short);
  assert.match(entries[8].text, /truncated/i);
  for (const i of [2, 3, 6, 9, 11, 12, 13])
    assert.equal(entries[i].kind, "tool-error");
  for (const [name, body] of Object.entries(files))
    assert.equal(await readFile(join(folder, name), "utf8"), body);
  await assert.rejects(readFile(join(folder, "copy.txt")), { code: "ENOENT" });
});

test("uploads and agent creation pin the selected directory and preserve competing files", async (t) => {
  const { folder, call, api, token, done } = await agent(t, {
    respond: (_, n) =>
      n === 1
        ? {
            calls: [
              "alias/child/wrong.txt",
              "new/child/ok.txt",
              "new/child/ok.txt",
            ].map((path, i) => ({
              name: "write",
              args: { path, content: i === 1 ? "intended" : "wrong" },
            })),
          }
        : { text: "Finished." },
  });
  const root = (await call("files", { id: 2 })).root;
  await mkdir(join(folder, "real"));
  await symlink("real", join(folder, "alias"));
  const binary = Buffer.from([0, 255, 1, 2, 3]);
  const upload = {
    op: "upload",
    id: 2,
    root,
    folder: "alias",
    name: "file.bin",
    text: binary.toString("base64"),
  };
  await api(token, upload, 403);
  await assert.rejects(stat(join(folder, "real/file.bin")), { code: "ENOENT" });
  const { id } = await call("prompt", { id: 2, text: "Create files" });
  const state = await done(id);
  assert.deepEqual(
    state.events.filter((e) => e.name === "write").map((e) => e.kind),
    ["tool-error", "tool", "tool-error"],
  );
  await assert.rejects(stat(join(folder, "real/child")), { code: "ENOENT" });
  await api(token, { ...upload, folder: "new/child", name: "ok.txt" }, 409);
  assert.equal(
    await readFile(join(folder, "new/child/ok.txt"), "utf8"),
    "intended",
  );
  await api(token, { ...upload, folder: "real" });
  assert.deepEqual(await readFile(join(folder, "real/file.bin")), binary);
});

test("a full directory is incomplete only when another visible entry exists", async (t) => {
  const { call, folder } = await agent(t);
  const path = join(folder, "directory");
  await mkdir(path);
  // Keep the worker pool bounded. Private paths never count toward the limit.
  await writeFile(join(path, ".env"), "");
  for (let i = 0; i < 4999; i += 100) {
    await Promise.all(
      Array.from({ length: Math.min(100, 4999 - i) }, (_, n) =>
        writeFile(join(path, "entry" + (i + n)), ""),
      ),
    );
  }
  const browse = () => call("files", { id: 2, text: "directory" });
  for (const count of [4999, 5000, 5001]) {
    if (count > 4999) await mkdir(join(path, "folder" + count));
    const listing = await browse();
    assert.equal(listing.files.length, Math.min(5000, count));
    assert.equal(
      listing.files.some((f) => f.name === ".env"),
      false,
    );
    assert.equal(listing.truncated, count > 5000);
  }
});

test("uploads, downloads and file attachments require the root that the person reviewed", async (t) => {
  const { folder, call, api, token, done, requests, stop, start } =
    await agent(t);
  const other = join(folder, "alternative");
  await mkdir(other);
  for (const p of [folder, other])
    await writeFile(join(p, "same.txt"), p === folder ? "first" : "second");
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Inherited",
  });
  const root = (await call("files", { id })).root;
  assert.match(root, /^[0-9a-f]{64}$/);
  const upload = {
    op: "upload",
    id,
    root,
    name: "note.txt",
    text: Buffer.from("note").toString("base64"),
  };
  await api(token, { ...upload, root: "" }, 409);
  await call("defaults", { id: 2, folder: other });
  await api(token, upload, 409);
  await api(token, { op: "download", id, folder: "same.txt", root }, 409);
  await api(
    token,
    { op: "prompt", id, text: "Inspect", files: [{ path: "same.txt", root }] },
    409,
  );
  for (const p of [folder, other])
    await assert.rejects(stat(join(p, "note.txt")), { code: "ENOENT" });
  const next = (await call("files", { id, text: "same.txt" })).root;
  assert.notEqual(next, root);
  await api(token, { ...upload, root: next });
  assert.equal(await readFile(join(other, "note.txt"), "utf8"), "note");
  await call("prompt", {
    id,
    text: "Inspect",
    files: [{ path: "same.txt", root: next }],
  });
  await done(id);
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests[0]), /second/);
  await stop();
  await start();
  assert.notEqual((await call("files", { id })).root, next);
  await api(token, { op: "download", id, folder: "same.txt", root: next }, 409);
  await api(token, { ...upload, root: next, name: "stale.txt" }, 409);
  await assert.rejects(stat(join(other, "stale.txt")), { code: "ENOENT" });
});
test("priority project instructions distinguish missing and empty files from unusable ones", async (t) => {
  const { folder, call, done, requests, providerBase } = await agent(t);
  await call("add-provider", {
    name: "large",
    model: "local",
    kind: "openai-completions",
    folder: providerBase,
    maxTokens: 2048,
    contextWindow: 128000,
  });
  await call("defaults", { id: 2, folder, flag: true, model: "large/local" });
  const file = join(folder, "AGENTS.override.md");
  await writeFile(join(folder, "AGENTS.md"), "Secondary instructions");
  async function run() {
    const { id } = await call("prompt", { id: 2, text: "Inspect" });
    return (await done(id)).events.at(-1);
  }
  for (const body of [undefined, "", "A".repeat(65536)]) {
    if (body !== undefined) await writeFile(file, body);
    assert.equal((await run()).kind, "assistant");
    const text = requests.at(-1)[0].content;
    if (body) {
      assert(text.includes(body));
      assert(!text.includes("Secondary instructions"));
    } else assert.match(text, /Secondary instructions/);
  }
  for (const body of ["A".repeat(65537), Buffer.from([0xff, 0xff])]) {
    await writeFile(file, body);
    const error = await run();
    assert.equal(error.kind, "error");
    assert.match(error.text, /AGENTS\.override\.md/);
  }
  assert.equal(requests.length, 3);
});
test("directory operands accept trailing separators without accepting invalid file targets", async (t) => {
  const { folder, call, done } = await agent(t, {
    respond: (_, n) =>
      n === 1
        ? {
            calls: [
              ...["src", "src/", "src/."].map((p) => ({
                name: "bash",
                args: { command: "ls " + p },
              })),
              { name: "write", args: { path: "newdir/", content: "test" } },
            ],
          }
        : { text: "Done" },
  });
  await mkdir(join(folder, "src"));
  await writeFile(join(folder, "src", "example.txt"), "ok");
  const { id } = await call("prompt", { id: 2, text: "List" });
  const events = (await done(id)).events.filter((e) =>
    e.kind.startsWith("tool"),
  );
  assert.equal(events.length, 4);
  for (const e of events.slice(0, 3))
    assert.equal(e.text.trim(), "example.txt");
  assert.equal(events.at(-1).kind, "tool-error");
  await assert.rejects(stat(join(folder, "newdir")), { code: "ENOENT" });
});

test("the editor and agent refuse linked, read-only and special-mode files", async (t) => {
  const paths = [
    "hard.txt",
    "alias.txt",
    "via/f.txt",
    "readonly.txt",
    "special.txt",
  ];
  const { folder, call, api, token, done } = await agent(t, {
    respond: (_, n) => {
      if (n === 1)
        return {
          calls: paths.map((path) => ({ name: "read", args: { path } })),
        };
      if (n === 2)
        return {
          calls: paths.flatMap((path) => [
            { name: "write", args: { path, content: "wrong" } },
            {
              name: "edit",
              args: { path, edits: [{ oldText: "old", newText: "wrong" }] },
            },
          ]),
        };
      return { text: "Done." };
    },
  });
  await mkdir(join(folder, "sub"));
  for (const name of [
    "hard.txt",
    "real.txt",
    "sub/f.txt",
    "readonly.txt",
    "special.txt",
  ])
    await writeFile(join(folder, name), "old");
  await hardlink(join(folder, "hard.txt"), join(folder, "other.txt"));
  await symlink("real.txt", join(folder, "alias.txt"));
  await symlink("sub", join(folder, "via"));
  await chmod(join(folder, "readonly.txt"), 0o444);
  await chmod(join(folder, "special.txt"), 0o4755);
  const project = (await call("state", { id: 2 })).folder;
  for (const name of paths) {
    const preview = await call("files", { id: 2, text: name });
    assert.equal(preview.editToken, "", name);
    await api(
      token,
      { op: "save-file", id: 2, folder: project, name, text: "wrong" },
      400,
    );
  }
  const { id } = await call("prompt", { id: 2, text: "Check write policy" });
  const events = (await done(id)).events.filter((e) =>
    e.kind.startsWith("tool"),
  );
  assert.equal(events.length, paths.length * 3);
  for (const op of ["read", "write", "edit"]) {
    const results = events.filter((e) => e.name === op);
    assert.equal(results.length, paths.length);
    for (const result of results)
      assert.equal(
        result.kind,
        op === "read" ? "tool" : "tool-error",
        result.detail,
      );
  }
  for (const file of paths)
    assert.equal(await readFile(join(folder, file), "utf8"), "old", file);
});

test("atomic edits preserve the existing owner and group, including a different authorised group", async (t) => {
  const { chmod, chown } = await import("node:fs/promises");
  const path = "shared.txt";
  const { folder, call, done } = await agent(t, {
    respond: (_, n) =>
      n === 1
        ? {
            calls: [
              { name: "read", args: { path } },
              {
                name: "edit",
                args: { path, edits: [{ oldText: "old", newText: "new" }] },
              },
            ],
          }
        : { text: "Done" },
  });
  const file = join(folder, path);
  await writeFile(file, "old");
  const original = await stat(file);
  const group = process.getgroups().find((g) => g !== original.gid);
  if (group !== undefined) {
    try {
      await chown(file, original.uid, group);
    } catch (error) {
      if (error.code !== "EPERM") throw error;
      t.diagnostic("Cannot assign another group on this host");
    }
  } else t.diagnostic("No secondary group on this host");
  await chmod(file, 0o640);
  const before = await stat(file);
  const { id } = await call("prompt", { id: 2, text: "Update" });
  await done(id);
  const after = await stat(file);
  assert.deepEqual(
    [after.uid, after.gid, after.mode & 0o777],
    [before.uid, before.gid, 0o640],
  );
  assert.equal(await readFile(file, "utf8"), "new");
});

test("optional provider limits default only when absent and reject malformed values in isolation", async (t) => {
  const { dir, call, providerBase } = await agent(t);
  const providers = {};
  for (const [name, limits] of Object.entries({
    defaults: {},
    valid: { contextWindow: 8192, maxTokens: 512 },
    quoted: { maxTokens: "512" },
    negative: { contextWindow: -1 },
    fraction: { maxTokens: 512.5 },
    nul: { maxTokens: null },
    flag: { contextWindow: true },
  }))
    providers[name] = {
      baseUrl: providerBase,
      models: [{ id: "test", ...limits }],
    };
  await writeFile(join(dir, "models.json"), JSON.stringify({ providers }));
  await call("models");
  const ready = await call("state");
  assert.deepEqual(ready.models, ["defaults/test", "valid/test"]);
  for (const name of ["quoted", "negative", "fraction", "nul", "flag"])
    assert.match(
      ready.modelError,
      new RegExp(name + ".*(contextWindow|maxTokens)"),
    );
});

const chatTool = (name, args, id = "map") => ({
  tool_calls: [{ index: 0, id, function: { name, arguments: args } }],
});
const chatMessage = (message, finish_reason = "stop") => ({
  choices: [{ message, finish_reason }],
});

test("chat reconciles streamed text, tool arguments and refusals with a final message", async (t) => {
  const { call, done, requests } = await agent(t, {
    onModel({ res, turn }) {
      if (turn === 1)
        return stream(
          res,
          chatEvent({ content: "Hel", ...chatTool("repo_", "{") }),
          chatMessage(
            { content: "Hello", ...chatTool("repo_map", "{}") },
            "tool_calls",
          ),
        );
      stream(
        res,
        chatEvent({ refusal: "Not" }),
        chatMessage({ content: null, refusal: "Not today." }),
      );
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Read the map" });
  const state = await done(id);
  assert.equal(state.events.at(-1).text, "Not today.");
  assert.equal(state.events.filter((e) => e.kind === "tool").length, 1);
  assert.equal(requests.length, 2);
  const previous = requests[1].find((m) => m.tool_calls);
  assert.equal(previous.content, "Hello");
  assert.equal(previous.tool_calls[0].function.arguments, "{}");
});

test("chat refuses to write when a final message contradicts a delta", async (t) => {
  let reply;
  const { call, done, requests, folder } = await agent(t, {
    onModel({ res }) {
      const events = reply;
      reply = [chatEvent({ content: "Executed" }, "stop")];
      stream(res, ...events);
    },
  });
  const path = "chat-final.txt";
  const args = JSON.stringify({ path, content: "unexpected" });
  const write = chatTool("write", args, "final");
  const complete = chatMessage({ content: "Yes", ...write }, "tool_calls");
  for (const delta of [
    { content: "No" },
    { refusal: "Yes" },
    chatTool("write", "", "changed"),
    chatTool("read", "", "final"),
    chatTool("write", '{"path":"other', "final"),
  ]) {
    reply = [chatEvent(delta), complete];
    const before = requests.length;
    const { id } = await call("prompt", { id: 2, text: "Check the message" });
    const state = await done(id);
    await assert.rejects(readFile(join(folder, path)), { code: "ENOENT" });
    assert.equal(state.events.at(-1).kind, "error");
    assert(!state.events.some((e) => e.kind === "tool"));
    assert.equal(requests.length, before + 1);
  }
});

test("chat rejects contradictory and late choices before dispatch and accepts usage trailers", async (t) => {
  let reply;
  const { call, done, requests } = await agent(t, {
    onModel({ res, body }) {
      if (body.messages.at(-1).role === "tool")
        return stream(res, chatEvent({ content: "Executed" }, "stop"));
      stream(res, ...reply);
    },
  });
  for (const frames of [
    [chatEvent(chatTool("repo_map", "{}"), "stop")],
    [chatEvent({ content: "Incomplete" }, "tool_calls")],
    [
      chatEvent(chatTool("repo_map", "{"), "tool_calls"),
      chatEvent(chatTool("repo_map", "}")),
    ],
    [
      chatEvent({ content: "Ended" }, "stop"),
      chatEvent({ content: "Too late" }),
    ],
    [chatEvent(chatTool("read", ""), "tool_calls")],
    [chatEvent(chatTool("repo_map", "{"), "tool_calls")],
  ]) {
    reply = frames;
    const before = requests.length;
    const { id } = await call("prompt", { id: 2, text: "Validate stream" });
    const state = await done(id);
    assert.equal(state.events.at(-1).kind, "error");
    assert.equal(requests.length, before + 1);
    assert(!state.events.some((e) => e.kind === "tool"));
  }
  reply = [
    chatEvent({ content: "Accepted" }, "stop"),
    { choices: [], usage: { completion_tokens: 7 }, error: null },
  ];
  const { id } = await call("prompt", { id: 2, text: "Read final usage" });
  assert.equal((await done(id)).events.at(-1).text, "Accepted");
});

for (const kind of [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
]) {
  test(
    kind + " validates the entire stream before dispatching a write",
    async (t) => {
      const input = { path: "stream.txt", content: "once" };
      const args = JSON.stringify(input);
      const item = {
        type: "function_call",
        id: "fc",
        call_id: "call",
        name: "write",
        arguments: args,
      };
      const complete = {
        type: "response.completed",
        response: { status: "completed", output: [item] },
      };
      const batch = {
        "openai-completions": [
          chatEvent(chatTool("write", args.slice(0, 7), "call")),
          chatEvent(chatTool("write", args.slice(7), "call"), "tool_calls"),
        ],
        "openai-responses": [
          { type: "response.output_item.done", output_index: 0, item },
          complete,
        ],
        "anthropic-messages": [
          blockStart(0, { type: "tool_use", id: "call", name: "write", input }),
          blockStop(0),
          ...endMessage("tool_use"),
        ],
      }[kind];
      const text = {
        "openai-completions": [chatEvent({ content: "Done" }, "stop")],
        "openai-responses": [
          { type: "response.output_text.delta", item_id: "one", delta: "D" },
          {
            type: "response.completed",
            response: {
              status: "completed",
              output: [
                {
                  type: "message",
                  id: "one",
                  content: [{ type: "output_text", text: "Do" }],
                },
                {
                  type: "message",
                  id: "two",
                  content: [{ type: "refusal", refusal: "ne" }],
                },
              ],
            },
          },
        ],
        "anthropic-messages": [
          blockStart(0, { type: "text", text: "Done" }),
          blockStop(0),
          ...endMessage(),
        ],
      }[kind];
      let reply;
      const { call, done, folder, requests, providerBase } = await agent(t, {
        blank: true,
        onModel({ res }) {
          const events = reply;
          reply = text;
          const wire = Buffer.from(
            events
              .map((e) => "data: " + JSON.stringify(e) + "\r\n\r\n")
              .join(""),
          );
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          for (let i = 0; i < wire.length; i += 7)
            res.write(wire.subarray(i, i + 7));
          res.end();
        },
      });
      await call("add-provider", {
        name: "lab",
        kind,
        model: "test",
        folder: providerBase,
      });
      const conflict = {
        "openai-completions": [
          batch[0],
          chatEvent(chatTool("write", args.slice(7), "other"), "tool_calls"),
        ],
        "openai-responses": [
          batch[0],
          {
            type: "response.completed",
            response: {
              status: "completed",
              output: [{ ...item, arguments: "{}" }],
            },
          },
        ],
        "anthropic-messages": [
          batch[0],
          batch[1],
          { type: "message_delta", delta: { stop_reason: "end_turn" } },
          ...endMessage("tool_use"),
        ],
      }[kind];
      for (reply of [
        conflict,
        [...batch, batch.at(-1)],
        [...batch, { error: { message: "Failed" } }],
      ]) {
        const before = requests.length;
        const { id } = await call("prompt", {
          id: 2,
          text: "Validate the batch",
        });
        const state = await done(id);
        assert.equal(state.events.at(-1).kind, "error");
        assert(!state.events.some((e) => e.kind === "tool"));
        assert.equal(requests.length, before + 1);
        await assert.rejects(readFile(join(folder, input.path)), {
          code: "ENOENT",
        });
      }
      const before = requests.length;
      reply = batch;
      const { id } = await call("prompt", { id: 2, text: "Write once" });
      const state = await done(id);
      assert.equal(state.events.at(-1).text, "Done");
      assert.equal(state.events.filter((e) => e.kind === "tool").length, 1);
      assert.equal(requests.length, before + 2);
      assert.equal(await readFile(join(folder, input.path), "utf8"), "once");
    },
  );
}

test("context retry keeps every fitting active tool batch while dropping older turns", async (t) => {
  const { call, done, requests } = await agent(t, {
    onModel({ res, turn }) {
      if (turn === 2)
        return httpFailure(res, 400, "maximum context length exceeded");
      if (turn === 3 || turn === 4)
        return stream(
          res,
          chatEvent(chatTool("repo_map", "{}", "map" + turn), "tool_calls"),
        );
      stream(res, chatEvent({ content: "OK" }, "stop"));
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Older turn" });
  await done(id);
  await call("prompt", { id, text: "Keep this instruction" });
  await done(id);
  assert.equal(requests.length, 5);
  const final = requests.at(-1);
  assert(!final.some((m) => m.content === "Older turn"));
  assert.deepEqual(
    final.filter((m) => m.role === "tool").map((m) => m.tool_call_id),
    ["map3", "map4"],
  );
  assert.deepEqual(
    final.flatMap((m) => m.tool_calls?.map((c) => c.id) ?? []),
    ["map3", "map4"],
  );
});

for (const kind of [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
]) {
  test(
    kind +
      " normalises completed argument-free map calls and rejects incomplete inputs",
    async (t) => {
      let args;
      let name = "repo_map";
      let next;
      const { call, done, providerBase } = await agent(t, {
        blank: true,
        onModel({ body, res, turn }) {
          if (next) {
            next = body;
            if (kind === "anthropic-messages")
              return stream(
                res,
                blockStart(0, { type: "text", text: "OK" }),
                blockStop(0),
                ...endMessage(),
              );
            if (kind === "openai-responses")
              return stream(res, {
                type: "response.completed",
                response: {
                  status: "completed",
                  output: [
                    {
                      type: "message",
                      content: [{ type: "output_text", text: "OK" }],
                    },
                  ],
                },
              });
            return stream(res, chatEvent({ content: "OK" }, "stop"));
          }
          next = true;
          const id = "tool" + turn;
          if (kind === "anthropic-messages")
            return stream(
              res,
              blockStart(0, { type: "tool_use", id, name, input: {} }),
              ...(args === undefined
                ? []
                : [
                    blockDelta(0, {
                      type: "input_json_delta",
                      partial_json: args,
                    }),
                  ]),
              blockStop(0),
              ...endMessage("tool_use"),
            );
          if (kind === "openai-responses")
            return stream(res, {
              type: "response.completed",
              response: {
                status: "completed",
                output: [
                  { type: "function_call", call_id: id, name, arguments: args },
                ],
              },
            });
          stream(res, chatEvent(chatTool(name, args, id), "tool_calls"));
        },
      });
      await call("add-provider", {
        kind,
        name: "lab",
        folder: providerBase,
        model: "test",
      });
      for (args of [undefined, "", "{}"]) {
        next = false;
        const { id } = await call("prompt", { id: 2, text: "Map" });
        const state = await done(id);
        assert.equal(state.events.at(-1).text, "OK");
        const entry = state.events.find((e) => e.kind === "tool");
        assert.equal(entry.name, "repo_map");
        if (kind === "anthropic-messages")
          assert.deepEqual(
            next.messages.find((m) => m.role === "assistant").content[0].input,
            {},
          );
        else if (kind === "openai-responses")
          assert.equal(
            next.input.find((m) => m.type === "function_call").arguments,
            "{}",
          );
        else
          assert.equal(
            next.messages.find((m) => m.tool_calls).tool_calls[0].function
              .arguments,
            "{}",
          );
      }
      for ([name, args] of [
        ["repo_map", "{"],
        ["read", undefined],
        ["read", "{}"],
      ]) {
        next = false;
        const { id } = await call("prompt", { id: 2, text: "Malformed" });
        const state = await done(id);
        assert.equal(state.events.at(-1).kind, "error");
        assert(!state.events.some((e) => e.kind === "tool"));
      }
    },
  );
}

test("steering during verification preserves the original answer before the new question", async (t) => {
  let release;
  const wait = new Promise((resolve) => (release = resolve));
  const { call, done, requests } = await agent(t, {
    respond: async (_, turn) => {
      if (turn === 1)
        return {
          calls: [
            {
              name: "write",
              args: { path: "build.sh", content: "echo ready\n" },
            },
          ],
        };
      if (turn === 2) return { text: "Created the build script." };
      if (turn === 3) {
        await wait;
        return {
          calls: [{ name: "bash", args: { command: "bash -n build.sh" } }],
        };
      }
      return { text: "Blue." };
    },
  });
  try {
    const { id } = await call("prompt", {
      id: 2,
      text: "Write a build script",
    });
    await until(() => requests.length === 3);
    await call("steer", { id, text: "What colour is the sky?" });
    release();
    const result = await done(id);
    assert.deepEqual(
      result.events
        .filter((e) => ["assistant", "steer"].includes(e.kind))
        .map((e) => e.text),
      ["Created the build script.", "What colour is the sky?", "Blue."],
    );
    await call("prompt", { id, text: "What happened?" });
    await done(id);
    const history = requests.at(-1).map((m) => m.content);
    assert(history.indexOf("Created the build script.") >= 0);
    assert(
      history.indexOf("Created the build script.") <
        history.indexOf("What colour is the sky?"),
    );
    assert(
      history.indexOf("What colour is the sky?") < history.indexOf("Blue."),
    );
  } finally {
    release();
  }
});

test("a queued question after a completed revision keeps the new plan without a discussion notice", async (t) => {
  let release;
  const wait = new Promise((resolve) => (release = resolve));
  t.after(release);
  const revised = "# Revised\n## Verification\nRun the suite.";
  const { call, done, requests } = await agent(t, {
    respond: async (_, turn) => {
      if (turn === 1) return { text: "# Draft\n## Verification\nCheck it." };
      if (turn === 2) {
        await wait;
        return { text: revised };
      }
      return { text: "The suite covers both changes." };
    },
  });
  const { id } = await call("plan", { id: 2, text: "Plan it" });
  const doc = (await done(id)).actions.find((a) => a.op === "open").id;
  await call("prompt", { id, text: "/plan Revise the checks" });
  await until(() => requests.length === 2);
  await call("follow_up", { id, text: "What does this cover?" });
  release();
  const state = await done(id);
  assert.equal((await call("state", { id: doc })).text, revised);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].at(-1).content, "What does this cover?");
  assert(
    !state.events.some(
      (e) => e.kind === "notice" && /discussion/i.test(e.text),
    ),
  );
});

test("steering a plan revision switches to discussion and offers a version-bound retry", async (t) => {
  let release;
  const wait = new Promise((resolve) => (release = resolve));
  const draft = "# Draft\n## Verification\nRun tests.";
  const { call, done, requests } = await agent(t, {
    respond: async (_, turn) => {
      if (turn === 1) return { text: draft };
      if (turn === 2) {
        await wait;
        return { calls: [{ name: "repo_map", args: {} }] };
      }
      return { text: "# Discussion\n## Verification\nRead plan." };
    },
  });
  try {
    const { id } = await call("plan", { id: 2, text: "Plan it" });
    const doc = (await done(id)).actions.find((a) => a.op === "open").id;
    await call("prompt", { id, text: "/plan Revise it" });
    await until(() => requests.length === 2);
    await call("steer", { id, text: "Discuss the options" });
    release();
    const state = await done(id);
    assert.equal((await call("state", { id: doc })).text, draft);
    assert(
      state.events.some(
        (e) => e.kind === "notice" && /discussion.*Revise plan/i.test(e.text),
      ),
    );
    const retry = state.actions.find((a) => a.label === "Revise plan");
    assert.deepEqual([retry.subject, retry.version], [doc, 1]);
    await call("edit", { id: doc, text: draft + "\nNew detail.", version: 1 });
    await assert.rejects(
      call("prompt", {
        id,
        text: "/plan Retry",
        subject: doc,
        version: retry.version,
      }),
      /changed/i,
    );
    assert.equal(requests.length, 3);
    await call("prompt", { id, text: "/plan Retry", subject: doc, version: 2 });
    await done(id);
    assert.equal(
      (await call("state", { id: doc })).rows.find((r) => r.id === doc).version,
      3,
    );
  } finally {
    release();
  }
});

test("Messages keeps the exact verification prefix and drops bound thinking after instruction changes or trimming", async (t) => {
  const seen = [];
  const { call, done, providerBase, stop, start } = await agent(t, {
    blank: true,
    onModel({ body, res, turn }) {
      seen.push(body);
      const signed = {
        type: "thinking",
        thinking: "",
        signature: "signed-round-" + turn,
      };
      const block =
        turn === 1
          ? {
              type: "tool_use",
              id: "edit",
              name: "write",
              input: { path: "build.sh", content: "echo ready\n" },
            }
          : turn === 3
            ? {
                type: "tool_use",
                id: "check",
                name: "bash",
                input: { command: "bash -n build.sh" },
              }
            : {
                type: "text",
                text: turn === 2 ? "Provisional answer." : "Verified " + turn,
              };
      stream(
        res,
        blockStart(0, signed),
        blockStop(0),
        blockStart(1, block),
        blockStop(1),
        ...endMessage(block.type === "tool_use" ? "tool_use" : "end_turn"),
      );
    },
  });
  await call("add-provider", {
    kind: "anthropic-messages",
    name: "lab",
    folder: providerBase,
    model: "claude-sonnet-4-6",
    flag: true,
    contextWindow: 16384,
    maxTokens: 2048,
  });
  const { id } = await call("prompt", {
    id: 2,
    text: "Write the script.",
    thinking: "medium",
  });
  const state = await done(id);
  assert.equal(seen.length, 5);
  assert.deepEqual(
    state.events.filter((e) => e.kind === "assistant").map((e) => e.text),
    ["Verified 5"],
  );
  assert.doesNotMatch(
    JSON.stringify(state),
    /signed-round|Verification reminder|Provisional answer/,
  );
  assert.match(JSON.stringify(seen[2]), /Verification reminder/);
  assert.match(JSON.stringify(seen[4]), /Only static checks passed/);
  await stop();
  await start();
  await call("prompt", { id, text: "Review again" });
  await done(id);
  for (let i = 1; i < 6; i++) {
    const current = seen[i],
      prev = seen[i - 1];
    assert.equal(current.system, prev.system);
    assert.deepEqual(current.tools, prev.tools);
    assert.deepEqual(
      current.messages.slice(0, prev.messages.length),
      prev.messages,
    );
    assert.equal(
      current.messages[prev.messages.length].content[0].signature,
      "signed-round-" + i,
    );
  }
  await call("defaults", { id, text: "Explain briefly.", thinking: "medium" });
  await call("prompt", { id, text: "Try again" });
  await done(id);
  assert.doesNotMatch(JSON.stringify(seen[6]), /signed-round/);
  await call("prompt", { id, text: "Once more" });
  await done(id);
  assert.match(JSON.stringify(seen[7]), /signed-round-7/);
  assert.doesNotMatch(JSON.stringify(seen[7]), /signed-round-[1-6]/);
  await call("prompt", { id, text: "x".repeat(16500) });
  await done(id);
  await call("prompt", { id, text: "y".repeat(16500) });
  await done(id);
  assert.match(seen[9].system, /omitted/);
  assert.doesNotMatch(JSON.stringify(seen[9]), /signed-round/);
});

test("supported thinking options distinguish explicit off, provider defaults and inherited settings before dispatch", async (t) => {
  const seen = [];
  const { call, done, providerBase } = await agent(t, {
    blank: true,
    onModel({ body, res }) {
      seen.push(body);
      if (body.model.startsWith("claude"))
        return stream(
          res,
          blockStart(0, { type: "text", text: "OK" }),
          blockStop(0),
          ...endMessage(),
        );
      if (body.input)
        return stream(res, {
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: "OK" }],
              },
            ],
          },
        });
      return stream(res, chatEvent({ content: "OK" }, "stop"));
    },
  });
  for (const [name, kind, model, flag] of [
    [
      "lab",
      "anthropic-messages",
      "claude-sonnet-5-5,claude-sonnet-4-6,claude-haiku-4-5,claude-opus-4-7",
      true,
    ],
    ["chat", "openai-completions", "gpt-5.1,alias", true],
    ["resp", "openai-responses", "gpt-5.2", true],
    ["plain", "openai-completions", "test", false],
  ])
    await call("add-provider", {
      kind,
      name,
      model,
      flag,
      folder: providerBase,
    });
  await call("defaults", {
    id: 2,
    model: "lab/claude-sonnet-5-5",
    thinking: "high",
  });
  const prompt = (model, thinking) =>
    call("prompt", { id: 2, text: "Explain", model, thinking });
  for (const [model, level] of [
    ["lab/claude-sonnet-5-5", "off"],
    ["lab/claude-sonnet-4-6", "xhigh"],
    ["plain/test", "low"],
    ["chat/alias", "off"],
  ])
    await assert.rejects(
      prompt(model, level),
      /thinking.*support|support.*thinking/i,
    );
  assert.equal(seen.length, 0);
  for (const [model, level] of [
    ["lab/claude-sonnet-5-5", "default"],
    ["lab/claude-sonnet-4-6", "off"],
    ["lab/claude-haiku-4-5", "medium"],
    ["lab/claude-opus-4-7", "xhigh"],
    ["chat/gpt-5.1", "off"],
    ["resp/gpt-5.2", "off"],
    ["chat/alias", "default"],
  ]) {
    const { id } = await prompt(model, level);
    await done(id);
  }
  assert.equal(seen[0].thinking, undefined);
  assert.equal(seen[1].thinking.type, "disabled");
  assert.equal(seen[2].thinking.type, "enabled");
  assert.equal(seen[3].output_config.effort, "xhigh");
  assert.equal(seen[4].reasoning_effort, "none");
  assert.equal(seen[5].reasoning.effort, "none");
  assert.equal(seen[6].reasoning_effort, undefined);
});

// Use the pinned server and Node's HTTP client. Host and Origin are test
// inputs only. Every connection goes directly to this fixture's loopback port.
function admissionRequest(
  base,
  token,
  headers,
  body,
  length = Buffer.byteLength(body),
) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port: new URL(base).port,
        path: "/api",
        method: "POST",
        agent: false,
        setHost: false,
        signal: AbortSignal.timeout(10000),
        headers: [
          ...headers,
          "Authorization",
          "Bearer " + token,
          "Content-Length",
          String(length),
        ],
      },
      (res) => {
        res.resume();
        res.once("end", () =>
          resolve({
            status: res.statusCode,
            application: Boolean(res.headers["content-security-policy"]),
          }),
        );
        res.once("error", reject);
      },
    );
    req.once("error", reject);
    req.end(body);
  });
}

test("HTTP admission accepts exact browser and native origins and refuses invalid headers without saving", async (t) => {
  const proxy = "workspace.invalid:8443";
  const { base, token, dir } = await agent(t, { host: proxy });
  const { host, port } = new URL(base);
  const local = "localhost:" + port;
  const origin = "https://" + proxy;
  const json = ["Content-Type", "application/json"];
  const state = JSON.stringify({ op: "state" });
  const edit = JSON.stringify({
    op: "edit",
    id: 3,
    version: 1,
    text: "Rejected",
  });
  for (const headers of [
    ["Host", host, "Origin", base],
    ["Host", local, "Origin", "http://" + local],
    ["Host", proxy, "Origin", origin],
    ["Host", host],
    ["Host", local],
    ["Host", proxy],
  ])
    assert.deepEqual(
      await admissionRequest(base, token, [...headers, ...json], state),
      { status: 200, application: true },
    );

  const path = join(dir, "site.json");
  const original = await readFile(path);
  for (const [label, headers, status, application] of [
    ["missing host", json, 400, false],
    ["empty host", ["Host", "", ...json], 400, false],
    ["two hosts", ["Host", host, "Host", proxy, ...json], 400, false],
    ["invalid port", ["Host", "localhost:0", ...json], 400, false],
    ["wrong port", ["Host", "localhost:1", ...json], 403, true],
    ["unconfigured host", ["Host", "other.invalid", ...json], 403, true],
    ["host case", ["Host", proxy.toUpperCase(), ...json], 403, true],
    ["local alias", ["Host", local, "Origin", base, ...json], 403, true],
    [
      "proxy scheme",
      ["Host", proxy, "Origin", "http://" + proxy, ...json],
      403,
      true,
    ],
    [
      "proxy port",
      ["Host", proxy, "Origin", "https://workspace.invalid", ...json],
      403,
      true,
    ],
    ["path", ["Host", proxy, "Origin", origin + "/", ...json], 403, true],
    ["opaque", ["Host", host, "Origin", "null", ...json], 403, true],
    ["empty", ["Host", host, "Origin", "", ...json], 403, true],
    ["blank", ["Host", host, "Origin", " \t ", ...json], 403, true],
    ["invalid bytes", ["Host", host, "Origin", "\xff", ...json], 403, true],
    [
      "two origins",
      ["Host", host, "Origin", base, "origin", "null", ...json],
      403,
      true,
    ],
    ["missing media type", ["Host", host], 400, true],
    ["empty media type", ["Host", host, "Content-Type", ""], 400, true],
    [
      "two media types",
      ["Host", host, ...json, "Content-Type", "text/plain"],
      400,
      true,
    ],
  ]) {
    const reply = await admissionRequest(base, token, headers, edit);
    assert.deepEqual(reply, { status, application }, label);
    assert((await readFile(path)).equals(original), label);
  }
});

test("HTTP body limit distinguishes parser rejection from application validation", async (t) => {
  const { base, dir, token } = await agent(t);
  const path = join(dir, "site.json");
  const original = await readFile(path);
  const headers = [
    "Host",
    new URL(base).host,
    "Content-Type",
    "application/json",
  ];
  const limit = 6 * 1024 * 1024;
  assert.deepEqual(
    await admissionRequest(
      base,
      token,
      headers,
      '{"op":"state"}'.padEnd(limit - 1),
    ),
    { status: 200, application: true },
  );
  // An oversized declaration is rejected before the server reads a body.
  assert.deepEqual(
    await admissionRequest(base, token, headers, "", limit + 1),
    { status: 413, application: false },
  );
  assert.deepEqual(
    await admissionRequest(base, token, headers, "{".padEnd(limit)),
    { status: 400, application: true },
  );
  assert((await readFile(path)).equals(original));
  const edit = JSON.stringify({
    op: "edit",
    id: 3,
    version: 1,
    text: "At the limit",
  });
  assert.deepEqual(
    await admissionRequest(base, token, headers, edit.padEnd(limit)),
    { status: 200, application: true },
  );
  assert.equal(JSON.parse(await readFile(path)).places[2].text, "At the limit");
});

test("API JSON media types accept explicit UTF-8 while rejecting unsupported payloads", async (t) => {
  const { api, token, dir } = await agent(t);
  for (const type of [
    "application/json",
    "application/json; charset=utf-8",
    'Application/JSON ; Charset = "UTF-8"',
  ]) {
    assert.equal(
      (await api(token, { op: "state" }, 200, { "Content-Type": type })).who,
      1,
    );
  }
  const path = join(dir, "site.json");
  const original = await readFile(path);
  for (const type of [
    "text/plain",
    "application/jsonp",
    "application/json; charset=utf-16",
    "application/json; charset=utf-8; charset=ascii",
    "application/json; json",
  ]) {
    await api(token, { op: "edit", id: 3, version: 1, text: "Rejected" }, 400, {
      "Content-Type": type,
    });
    assert((await readFile(path)).equals(original));
  }
});

test("queued inputs expand trusted templates at delivery and keep the exact delivered history", async (t) => {
  const holds = [];
  const { call, folder, requests, done } = await agent(t, {
    respond: async (_, n) => {
      if ([1, 2, 4].includes(n))
        await new Promise((resolve) => holds.push(resolve));
      return { text: "Done" };
    },
  });
  await mkdir(join(folder, ".bloodwaffle/prompts"), { recursive: true });
  await mkdir(join(folder, ".agents/skills/check"), { recursive: true });
  const template = join(folder, ".bloodwaffle/prompts/survey.md");
  await writeFile(template, "Review $1.");
  await writeFile(
    join(folder, ".agents/skills/check/SKILL.md"),
    "---\nname: check\ndescription: Check files\n---\nRun the checks.",
  );
  const text = "/survey plan @check";
  await call("defaults", { id: 2, folder, flag: true });
  const { id } = await call("prompt", { id: 2, text });
  try {
    await until(() => holds.length === 1);
    await call("steer", { id, text });
    await call("follow_up", { id, text });
    holds[0]();
    await until(() => holds.length === 2);
    await writeFile(template, "Updated $1.");
    holds[1]();
    const state = await done(id);
    assert.deepEqual(
      state.events.filter((e) => e.delivery === "sent").map((e) => e.text),
      [text, text],
    );
    assert.match(requests[0].at(-1).content, /Review plan\..*Run the checks/s);
    for (const event of state.events.filter((e) =>
      ["prompt", "steer", "follow_up"].includes(e.kind),
    ))
      assert.match(event.detail, /Expanded \/survey, @check/);
    assert.equal(requests[1].at(-1).content, requests[0].at(-1).content);
    const delivered = requests[2]
      .filter((m) => m.role === "user")
      .map((m) => m.content);
    assert.deepEqual(delivered.slice(0, 2), [
      requests[0].at(-1).content,
      requests[1].at(-1).content,
    ]);
    assert.match(delivered[2], /Updated plan\..*Run the checks/s);
    await call("prompt", { id, text: "Wait" });
    await until(() => holds.length === 3);
    await call("follow_up", { id, text });
    await call("defaults", { id: 2, folder, flag: false });
    holds[2]();
    await done(id);
    assert.equal(requests[4].at(-1).content, text);
  } finally {
    for (const release of holds) release();
  }
});

test("new edit revisions get bounded reminders, duplicate content does not, and follow-ups start fresh", async (t) => {
  let release;
  const wait = new Promise((resolve) => (release = resolve));
  const write = (path, content, reread = false) => ({
    calls: [
      { name: "write", args: { path, content } },
      ...(reread ? [{ name: "read", args: { path } }] : []),
    ],
  });
  const { call, requests, done } = await agent(t, {
    respond: async ({ messages }, turn) => {
      const last = messages.at(-1);
      if (turn === 1) return write("a.sh", "echo first\n", true);
      if (turn === 3) return write("a.sh", "echo second\n");
      if (turn === 5) return write("b.sh", "echo third\n");
      if (turn === 7) return write("c.sh", "echo fourth\n");
      if (last.content === "Follow up")
        return write("extra.sh", "echo extra\n", true);
      if (turn === 9) {
        await wait;
        return { text: "Starting over." };
      }
      if (turn === 12) return write("extra.sh", "echo extra\n");
      return { text: "Changed files." };
    },
  });
  const { id } = await call("prompt", { id: 2, text: "Make several changes" });
  await done(id);
  assert.equal(requests.length, 8);
  assert.equal(
    requests.filter((ms) => /Verification reminder/.test(ms.at(-1).content))
      .length,
    3,
  );
  try {
    await call("prompt", { id, text: "New task" });
    await until(() => requests.length === 9);
    await call("follow_up", { id, text: "Follow up" });
    release();
    await done(id);
    assert.match(
      requests[11].at(-1).content,
      /Verification reminder.*extra\.sh/s,
    );
    assert.equal(requests.length, 13);
    assert.match(requests[12].at(-1).content, /Wrote .*extra\.sh/);
    assert.doesNotMatch(requests[12].at(-1).content, /Verification reminder/);
  } finally {
    release();
  }
});

test("zero and skipped-only test runs stay unverified and unknown output is labelled", async (t) => {
  let message;
  const { dir, call, done, requests } = await agent(t, {
    toolPath: true,
    respond: ({ messages }) => {
      if (messages.at(-1).content === "Run " + message)
        return {
          calls: [
            {
              name: "write",
              args: {
                path: message + ".js",
                content: "export const ok=true;\n",
              },
            },
            { name: "bash", args: { command: "node --test" } },
          ],
        };
      return { text: "Review finished" };
    },
  });
  await mkdir(join(dir, "../tools"));
  for (const [label, output, match] of [
    ["zero", "# tests 0\n# pass 0\n# skipped 0", /no tests ran/i],
    ["skipped", "ℹ tests 3\nℹ pass 0\nℹ skipped 3", /no tests ran/i],
    ["unknown", "Finished cleanly", /test count unknown/i],
    ["active", "# tests 3\n# pass 2\n# skipped 1", /Passed · project tests/],
  ]) {
    message = label;
    await writeFile(
      join(dir, "../tools/node"),
      "#!/bin/sh\nprintf '%s\\n' '" + output + "'\n",
      { mode: 0o700 },
    );
    const before = requests.length;
    const { id } = await call("prompt", { id: 2, text: "Run " + label });
    const approval = await until(
      async () => (await call("state", { id })).live.dialogs[0],
    );
    assert.match(approval.message, /node --test/);
    await call("dialog", { id, name: approval.id, flag: true });
    const report = (await done(id)).events.find(
      (e) => e.kind === "verification",
    ).text;
    assert.match(report, match);
    if (label !== "active") {
      assert.doesNotMatch(report, /Passed · project tests/);
      assert.match(report, /Unverified/);
      assert.equal(requests.length, before + 3);
    }
  }
});

test("Go verification credits the changed package only after a nonempty run at its current revision", async (t) => {
  let name;
  const { call, dir, done, folder, requests } = await agent(t, {
    toolPath: true,
    respond: ({ messages }) => {
      if (messages.at(-1).content === "Check " + name)
        return {
          calls: [
            {
              name: "write",
              args: { path: "pkg/" + name + ".go", content: "package pkg\n" },
            },
            { name: "bash", args: { command: "go test -count=1 ./..." } },
          ],
        };
      return { text: "Explained." };
    },
  });
  await writeFile(join(folder, "go.mod"), "module example.test/demo\n");
  await mkdir(join(dir, "../tools"));
  for (const [label, script, expected] of [
    [
      "passing",
      "echo 'ok example.test/demo/pkg 0.003s'",
      /Passed · project tests/,
    ],
    ["unrelated", "echo 'ok example.test/demo/other 0.003s'", /Unverified/],
    [
      "empty",
      "echo '? example.test/demo/pkg [no test files]'\necho 'ok example.test/demo/other 0.003s'",
      /No tests ran/,
    ],
    [
      "changed",
      "echo '// edited by test' >> pkg/changed.go\necho 'ok example.test/demo/pkg 0.003s'",
      /Unverified/,
    ],
    [
      "failed",
      "echo 'FAIL example.test/demo/pkg 0.001s'\nexit 1",
      /Failed · project tests/,
    ],
  ]) {
    name = label;
    await writeFile(join(dir, "../tools/go"), "#!/bin/sh\n" + script + "\n", {
      mode: 0o700,
    });
    const before = requests.length;
    const { id } = await call("prompt", { id: 2, text: "Check " + label });
    const approval = await until(
      async () => (await call("state", { id })).live.dialogs[0],
    );
    await call("dialog", { id, name: approval.id, flag: true });
    const result = await done(id);
    const report = result.events.find((e) => e.kind === "verification").text;
    assert.match(report, expected);
    if (label !== "passing")
      assert.doesNotMatch(report, /Passed · project tests/);
    const reminders = requests
      .slice(before)
      .filter((ms) => /Verification reminder/.test(ms.at(-1).content));
    assert.equal(reminders.length, label === "passing" ? 0 : 1);
    assert.equal(result.events.at(-1).text, "Explained.");
  }
});

test("an open terminal blocks inherited project changes until closed but permits unchanged and unrelated roots", async (t) => {
  const { call, folder } = await agent(t);
  const other = join(folder, "other");
  await mkdir(other);
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Inherited terminal",
  });
  const project = await call("create", {
    id: 1,
    kind: "project",
    name: "Other",
    folder,
  });
  const { token } = await call("term-open", { id });
  await call("defaults", { id: 2, folder, text: "New instruction" });
  await call("defaults", { id: project.id, folder: other });
  await assert.rejects(call("defaults", { id: 2, folder: other }), /terminal/i);
  assert.equal((await call("state", { id })).folder, await realpath(folder));
  await call("term-close", { id, token });
  await call("defaults", { id: 2, folder: other });
  assert.equal((await call("state", { id })).folder, await realpath(other));
});

test("closing a PTY reaps independent groups below an intermediate shell without blocking other sessions", async (t) => {
  const { call, folder } = await agent(t);
  const { token } = await call("term-open", { id: 2 });
  const file = join(folder, "deep.job");
  await call("term", {
    id: 2,
    token,
    subject: 80,
    version: 24,
    // The intermediate shell must be in the foreground to enable job
    // control. In the background, dash stops on SIGTTIN before it can
    // launch the nested job. The nested group itself stays in the background.
    text: "sh -c 'set -m; (trap \"\" HUP; echo ready > deep.job; sleep 2; echo survived > deep.survivor) & echo $! > deep.pid; wait'\r",
  });
  await until(() => stat(file).catch(() => false));
  const child = await until(async () =>
    Number(await readFile(join(folder, "deep.pid"), "utf8").catch(() => "")),
  );
  assert.ok(Number.isSafeInteger(child) && child > 1);
  // Signal 0 checks that the background PID is a process group leader.
  assert.ok(process.kill(-child, 0));
  await call("term-close", { id: 2, token });
  const state = await call("state", { id: 2 });
  assert.equal(state.selected, 2);
  await new Promise((resolve) => setTimeout(resolve, 2200));
  await assert.rejects(stat(join(folder, "deep.survivor")), { code: "ENOENT" });
});

test("sign-out keeps authorised agent work but revocation stops just the selected device and sign-out everywhere stops all", async (t) => {
  const pending = new Map();
  const { call, api, done, cli } = await agent(t, {
    onModel({ body, res }) {
      pending.set(body.messages.at(-1).content, res);
    },
  });
  const phone = async () => {
    const pair = await call("pair", { subject: 1 });
    return (
      await api("", {
        op: "join",
        kind: "login",
        token: pair.token,
        text: "phone",
      })
    ).token;
  };
  const start = async (token, text) => {
    const { id } = await api(token, { op: "prompt", id: 2, text });
    await until(() => pending.has(text));
    return id;
  };
  const other = await phone();
  const continues = await start(other, "Continue");
  await api(other, { op: "follow_up", id: continues, text: "Never send this" });
  await api(other, { op: "logout" });
  stream(
    pending.get("Continue"),
    chatEvent({ content: "Still authorised" }, "stop"),
  );
  const retained = await until(async () => {
    const state = await call("state", { id: continues });
    return (
      (state.events.some((e) => e.delivery === "unsent") ||
        pending.has("Never send this")) &&
      state
    );
  });
  assert.equal(pending.has("Never send this"), false);
  assert(retained.events.some((e) => e.delivery === "unsent"));
  assert.equal((await done(continues)).events.at(-1).text, "Still authorised");
  const target = await start(await phone(), "Revoked");
  const device = (await call("devices")).find((d) => !d.current);
  const background = await start(await phone(), "Other device");
  await call("revoke", { id: device.id });
  assert.equal((await done(target)).events.at(-1).text, "Stopped.");
  assert(
    (await call("state", { id: background })).rows.find(
      (r) => r.id === background,
    ).running,
  );
  const outstanding = cli("login").split("#owner=")[1];
  await call("logoutAll");
  await api("", { op: "join", kind: "owner", token: outstanding }, 410);
  const { token } = await api("", {
    op: "join",
    kind: "owner",
    token: cli("login").split("#owner=")[1],
  });
  await until(
    async () =>
      !(await api(token, { op: "state", id: background })).rows.find(
        (r) => r.id === background,
      ).running,
  );
  assert.equal(
    (await api(token, { op: "state", id: background })).events.at(-1).text,
    "Stopped.",
  );
});

test("blocking an account stops its running work while other accounts keep access", async (t) => {
  const { api, call, requests, done } = await agent(t, { onModel() {} });
  const { token } = await call("invite", { id: 2, role: 2 });
  const guest = await api("", { op: "join", name: "Guest", token });
  await call("work", { subject: guest.id, flag: true });
  const { id } = await api(guest.token, { op: "prompt", id: 2, text: "Wait" });
  await until(() => requests.length === 1);
  await call("block", { subject: guest.id, flag: true });
  assert.match((await done(id)).events.at(-1).text, /revoked|Stopped/);
  await api(guest.token, { op: "state" }, 401);
});

function fixtureCommit(git, name) {
  git(
    "-c",
    "user.email=test@example.org",
    "-c",
    "user.name=Test",
    "commit",
    "-q",
    "-m",
    name,
  );
}

test("Git review has separate revision-bound patch pages without losing the tail", async (t) => {
  const { call, folder, api, token } = await agent(t);
  const git = await repository(folder);
  const file = join(folder, "note.txt");
  await writeFile(file, ("a".repeat(63) + "\n").repeat(4095));
  git("add", "note.txt");
  fixtureCommit(git, "Large before");
  await writeFile(file, ("b".repeat(63) + "\n").repeat(4095) + "SENTINEL\n");
  const opts = { id: 2, text: "note.txt" };
  const page = await call("changes", opts);
  assert.equal(page.truncated, false);
  assert.equal(page.patchTruncated, true);
  let result = page.patch;
  let next = page;
  while (next.patchTruncated) {
    assert.equal(next.nextOffset, Buffer.byteLength(result));
    assert.ok(next.patchCursor);
    next = await call("changes", {
      ...opts,
      after: next.nextOffset,
      cursor: next.patchCursor,
    });
    assert.ok(next.patch.length);
    result += next.patch;
  }
  assert.match(result, /\+SENTINEL\n$/);
  assert.equal(
    result.split("\n").filter((s) => s.startsWith("+b")).length,
    4095,
  );
  await writeFile(file, "Different\n");
  await api(
    token,
    {
      op: "changes",
      ...opts,
      after: page.nextOffset,
      cursor: page.patchCursor,
    },
    409,
  );
});

test("Git review respects executable changes, staged modes and core.filemode", async (t) => {
  const { call, folder } = await agent(t);
  const git = await repository(folder);
  const file = join(folder, "note.txt");
  const patch = async () =>
    (await call("changes", { id: 2, text: "note.txt" })).patch;
  git("config", "core.filemode", "true");
  await chmod(file, 0o755);
  assert.match(await patch(), /old mode 100644\nnew mode 100755/);
  git("add", "note.txt");
  fixtureCommit(git, "Executable");
  await writeFile(file, "Changed\n");
  assert.doesNotMatch(await patch(), /old mode|new mode/);
  await chmod(file, 0o644);
  assert.match(await patch(), /old mode 100755\nnew mode 100644/);
  git("config", "core.filemode", "false");
  assert.doesNotMatch(await patch(), /old mode|new mode/);
  git("update-index", "--chmod=-x", "note.txt");
  await chmod(file, 0o755);
  assert.match(await patch(), /old mode 100755\nnew mode 100644/);
});

test("Git review labels shallow history without inventing parent diffs or leaking nested subjects", async (t) => {
  const { call, folder, api, token } = await agent(t);
  const git = await repository(folder);
  await mkdir(join(folder, "sub"));
  await writeFile(join(folder, "sub/file"), "Before\n");
  git("add", "sub/file");
  fixtureCommit(git, "Shallow boundary");
  const name = git("rev-parse", "HEAD").toString().trim();
  const clone = join(folder, "checkout");
  git("clone", "-q", "--depth=1", "file://" + folder, clone);
  await writeFile(join(clone, "sub/file"), "Now\n");
  await call("defaults", { id: 2, folder: clone });
  const result = await call("changes", { id: 2, text: "sub/file" });
  assert.equal(result.historyIncomplete, true);
  assert.match(result.patch, /\+Now/);
  await api(token, { op: "changes", id: 2, name }, 400);
  await call("defaults", { id: 2, folder: join(clone, "sub") });
  const child = await call("changes", { id: 2, text: "file" });
  assert.equal(child.historyIncomplete, true);
  assert.deepEqual(child.history, []);
  assert.match(child.patch, /\+Now/);
});

test("Git review tickets expire on intervening project changes even if the root is restored", async (t) => {
  const { call, folder, api, token } = await agent(t);
  await repository(folder);
  const other = join(folder, "other");
  await mkdir(other);
  const review = { op: "changes", id: 2 };
  const { pending } = await api(token, review, 202);
  assert.ok(pending);
  assert.ok((await call("state", { id: 2 })).rows.length);
  await call("defaults", { id: 2, folder: other });
  await call("defaults", { id: 2, folder });
  await api(token, { ...review, token: pending }, 409);
});

test("Git review binds results to the requesting device and current file revision", async (t) => {
  const { folder, api, token, call } = await agent(t);
  await repository(folder);
  const { token: pair } = await call("pair", { subject: 1 });
  const { token: other } = await api("", {
    op: "join",
    kind: "login",
    token: pair,
  });
  const request = { op: "changes", id: 2, text: "note.txt" };
  const { pending } = await api(token, request, 202);
  await api(other, { ...request, token: pending }, 403);
  // A completed HTTP fetch consumes the ticket. The worker barrier test
  // additionally edits between completion and collection of an unused ticket.
  const first = await api(token, { ...request, token: pending });
  assert.match(first.patch, /\+Another/);
  await api(token, { ...request, token: pending }, 409);
  await writeFile(join(folder, "note.txt"), "This changed after the review\n");
  assert.match((await call("changes", request)).patch, /\+This changed/);
});

test("Git review keeps status when a non-shallow parent object is unavailable", async (t) => {
  const { folder, call, api, token } = await agent(t);
  const git = await repository(folder);
  fixtureCommit(git, "Local commit");
  const parent = git("rev-parse", "HEAD^").toString().trim();
  const head = git("rev-parse", "HEAD").toString().trim();
  const object = join(
    folder,
    ".git",
    "objects",
    parent.slice(0, 2),
    parent.slice(2),
  );
  await rename(object, join(folder, ".git", "unavailable-parent"));
  const work = await call("changes", { id: 2, text: "note.txt" });
  assert.equal(work.historyIncomplete, true);
  assert.deepEqual(work.history, []);
  assert.match(work.patch, /\+Another/);
  await api(token, { op: "changes", id: 2, name: head }, 400);
});

async function workspaceUpdate(base, key, id, previous, options = {}) {
  const r = await fetch(base + "/api", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: base,
      Authorization: "Bearer " + key,
    },
    body: JSON.stringify({
      op: "state",
      id,
      kind: "delta",
      subject: previous?.who,
      token: previous?.instance,
      after: previous?.revision,
      cursor: previous?.cursor,
      ...options,
    }),
  });
  assert.equal(r.status, 200);
  return { ...(await r.json()), instance: r.headers.get("x-instance") };
}

test("unchanged documents require the same viewer, instance, item, version and cursor", async (t) => {
  const { base, token, call, api, stop, start } = await agent(t);
  const guest = await api("", {
    op: "join",
    name: "Reader",
    token: (await call("invite", { id: 2, role: 1 })).token,
  });
  const text = "# Shared document\n\n" + "fixture-101 ".repeat(12000);
  await call("edit", { id: 3, version: 1, text });
  const read = (key, previous, options) =>
    workspaceUpdate(base, key, 3, previous, options);
  const first = await read(guest.token);
  assert.equal(first.text, text);
  assert.match(first.html, /Shared document/);
  const initialNative = await read(guest.token, undefined, {
    kind: "native-delta",
  });
  assert.equal(initialNative.text, text);
  assert.equal(initialNative.html, "");
  const id = (await call("create", { kind: "session", id: 2, name: "Updates" }))
    .id;
  const before = await read(guest.token);
  await call("message", { id, text: "One" });
  await call("state", { id: 3, name: "second-client" });
  for (const kind of ["delta", "native-delta"]) {
    const next = await read(guest.token, before, { kind, version: 2 });
    assert.equal(next.unchangedContent, true);
    assert.equal(next.partialRows, true);
    assert.deepEqual(
      next.rows.map((r) => r.id),
      [id],
    );
    assert.equal(next.text, "");
    assert.equal(next.html, "");
    assert(next.online.some((p) => p.frame === "second-client"));
  }
  const legacy = await read(guest.token, before);
  assert.equal(legacy.text, text);
  assert.equal(legacy.html, first.html);
  for (const change of [
    { cursor: "wrong" },
    { subject: 1 },
    { token: "prior-server" },
    { version: 1 },
  ]) {
    const fresh = await read(guest.token, legacy, { version: 2, ...change });
    assert.equal(fresh.unchangedContent, false);
    assert.equal(fresh.partialRows, false);
    assert.equal(fresh.text, text);
  }
  const other = await read(token, before, { version: 2 });
  assert.equal(other.who, 1);
  assert.equal(other.partialRows, false);
  assert.equal(other.unchangedContent, false);
  await call("edit", { id: 3, version: 2, text: "" });
  const empty = await read(guest.token, legacy, { version: 2 });
  assert.equal(empty.unchangedContent, false);
  assert.equal(empty.text, "");
  await stop();
  await start();
  const restarted = await read(guest.token, empty, { version: 3 });
  assert.equal(restarted.unchangedContent, false);
  assert.equal(restarted.partialRows, false);
  await call("grant", { id: 2, subject: guest.id, role: 0 });
  const revoked = await read(guest.token, restarted, {
    version: 3,
    kind: "native-delta",
  });
  assert.equal(revoked.unchangedContent, false);
  assert.equal(revoked.partialRows, false);
  assert.equal(revoked.selected, 0);
  assert.equal(revoked.text, "");
  assert.deepEqual(revoked.rows, []);
});

test("workspace polls return changed rows, count requests and refresh the tree on ACL changes", async (t) => {
  const { base, token, api, call, stop, start, dir } = await agent(t);
  const { id } = await call("create", { kind: "session", name: "Team", id: 2 });
  const guest = await api("", {
    op: "join",
    name: "Team",
    token: (await call("invite", { id: 2, role: 2 })).token,
  });
  const owner = (prev) => workspaceUpdate(base, token, id, prev);
  const member = (prev) => workspaceUpdate(base, guest.token, id, prev);
  const all = await owner();
  const theirs = await member();
  assert.equal(all.partialRows, false);
  const { id: subject } = await api(guest.token, {
    op: "request",
    id,
    text: "Action needed",
  });
  const one = await owner(all);
  assert.equal(one.partialRows, true);
  assert.deepEqual(
    one.rows.map((p) => [p.id, p.pending]),
    [[id, 1]],
  );
  await call("dismiss", { id, subject });
  const cleared = await owner(one);
  assert.deepEqual(
    cleared.rows.map((p) => [p.id, p.pending]),
    [[id, 0]],
  );
  await call("grant", { id: 2, subject: guest.id, role: 0 });
  const revoked = await member(theirs);
  assert.equal(revoked.partialRows, false);
  assert.equal(revoked.selected, 0);
  assert.equal(revoked.rows.length, 0);
  const back = await owner(cleared);
  assert.equal(back.partialRows, false);
  await call("request", { id, text: "Retain" });
  await stop();
  const path = join(dir, "site.json");
  const saved = JSON.parse(await readFile(path, "utf8"));
  const session = saved.places.find((p) => p.id === id);
  // A pre-upgrade site has no cached count. A stale derived value is ignored too.
  session.pending = 999;
  await writeFile(path, JSON.stringify(saved));
  await start();
  const restored = await owner(back);
  assert.equal(restored.partialRows, false);
  assert.equal(restored.rows.find((p) => p.id === id).pending, 1);
});

test("workspace row deltas stay scoped and expire across missing revisions", async (t) => {
  const { base, token, call, api } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    name: "Private",
    kind: "document",
    flag: true,
  });
  const guest = await api("", {
    op: "join",
    name: "Guest",
    token: (await call("invite", { id: 2, role: 2 })).token,
  });
  const initial = await workspaceUpdate(base, guest.token, 2);
  const mine = await workspaceUpdate(base, token, 2);
  await call("edit", { id, text: "Private edit", version: 1 });
  const hidden = await workspaceUpdate(base, guest.token, 2, initial);
  assert.equal(hidden.partialRows, true);
  assert.deepEqual(hidden.rows, []);
  const updated = await workspaceUpdate(base, token, 2, mine);
  assert.deepEqual(
    updated.rows.map((p) => p.id),
    [id],
  );
  const wrongAccount = await workspaceUpdate(base, guest.token, 2, mine);
  assert.equal(wrongAccount.partialRows, false);
  assert.ok(
    wrongAccount.rows.length && !wrongAccount.rows.some((p) => p.id === id),
  );
  for (let n = 0; n < 70; n++)
    await call("edit", { id: 3, version: n + 1, text: "item " + n });
  const stale = await workspaceUpdate(base, token, 2, updated);
  assert.equal(stale.partialRows, false);
  assert.equal(stale.rows.find((p) => p.id === 3).version, 71);
});

test("content saves roll back a failed write and preserve intervening mutations after restart", async (t) => {
  const { call, dir, api, token, stop, start } = await agent(t);
  const file = join(dir, "site.json");
  const text = 'A quote, {"places":[]} and ünicode';
  const widget = (
    await call("create", { id: 2, name: "Interactive", kind: "widget" })
  ).id;
  await call("edit", { id: 3, version: 1, text: "x".repeat(220000) });
  await call("edit", { id: 3, version: 2, text });
  await call("widget-state", {
    id: widget,
    version: 1,
    subject: 1,
    text: '{"n":1}',
  });
  await call("rename", { id: 2, name: "Keep me" });
  await call("edit", { id: 3, version: 3, text: "Three" });
  await rename(file, file + ".saved");
  await mkdir(file);
  try {
    await api(token, { op: "edit", id: 3, version: 4, text: "Rejected" }, 503);
    await api(
      token,
      {
        op: "widget-state",
        id: widget,
        version: 2,
        subject: 1,
        text: '{"n":2}',
      },
      503,
    );
    assert.equal((await call("state", { id: 3 })).text, "Three");
    assert.equal((await call("state", { id: widget })).data, '{"n":1}');
    assert.equal((await call("history", { id: 3 })).versions.length, 4);
  } finally {
    await rename(file, file + ".blocked");
    await rename(file + ".saved", file);
  }
  await call("edit", { id: 3, version: 4, text: "Four" });
  await stop();
  await start();
  const s = await call("state", { id: 3 });
  assert.equal(s.text, "Four");
  assert.equal(s.rows.find((p) => p.id === 2).name, "Keep me");
  assert.equal((await call("history", { id: 3, version: 3 })).text, text);
  assert.equal((await call("state", { id: widget })).data, '{"n":1}');
});

test("owner can retire only blocked people and empty groups, freeing access but preserving authors", async (t) => {
  const { call, api, token, dir, stop, start } = await agent(t);
  const guest = await api("", {
    op: "join",
    name: "Robin",
    token: (await call("invite", { id: 2, role: 4 })).token,
  });
  const group = (await call("group", { name: "Project team" })).id;
  await call("member", { id: group, subject: guest.id, flag: true });
  await call("grant", { id: 2, subject: group, role: 3 });
  const { id } = await call("create", {
    kind: "session",
    name: "Notes",
    id: 2,
  });
  await api(guest.token, {
    op: "message",
    id,
    text: "Prior work",
    requestId: "early",
  });
  const issued = await api(guest.token, { op: "invite", id, role: 2 });
  const person = {
    op: "retire",
    kind: "person",
    subject: guest.id,
    name: "Robin",
  };
  const team = {
    op: "retire",
    kind: "group",
    subject: group,
    name: "Project team",
  };
  await api(guest.token, team, 403);
  await api(token, person, 409);
  await api(token, team, 409);
  await api(token, { ...person, subject: 1 }, 403);
  const shared = await api(guest.token, { op: "share", id: 2 });
  assert.equal(shared.capacity ?? null, null);
  await call("block", { subject: guest.id, flag: true });
  await api(guest.token, { op: "state", id }, 401);
  await api(token, { ...person, name: "Stale" }, 409);
  await api(token, person);
  await api(token, team);
  const directory = await call("share", { id: 1 });
  assert.equal(directory.capacity.people, 1);
  assert.equal(directory.capacity.groups, 0);
  assert.equal(directory.capacity.grants, 0);
  assert.equal(directory.capacity.memberships, 0);
  assert.equal(directory.rows.length, 1);
  await api("", { op: "join", token: issued.token, name: "New" }, 410);
  await stop();
  const saved = JSON.parse(await readFile(join(dir, "site.json"), "utf8"));
  for (const [collection, key] of [
    ["logins", "person"],
    ["sends", "who"],
    ["tickets", "issuedBy"],
    ["people", "id"],
  ])
    assert.ok(!saved[collection].some((item) => item[key] === guest.id));
  await start();
  const event = (await call("state", { id })).events.at(-1);
  assert.deepEqual(
    [event.author, event.name, event.text],
    [guest.id, "Robin", "Prior work"],
  );
  const replacement = await api("", {
    op: "join",
    name: "Robin",
    token: (await call("invite", { id: 2, role: 1 })).token,
  });
  assert.ok(replacement.id > guest.id);
  assert.equal(
    (await api(replacement.token, { op: "state", id })).rows.find(
      (r) => r.id === id,
    ).role,
    1,
  );
});

test("full membership limits preserve older access and permit removal, replacement and redemption", async (t) => {
  const { call, api, token, dir, stop, start } = await agent(t);
  const invite = await call("invite", { id: 2, role: 2 });
  const file = join(dir, "site.json");
  await stop();
  const db = JSON.parse(await readFile(file, "utf8"));
  while (db.people.length < 512)
    db.people.push({ id: db.next++, name: "User " + db.next });
  db.people.at(-1).blocked = true;
  const retired = db.people.at(-1);
  const member = db.people[1];
  while (db.groups.length < 128)
    db.groups.push({
      id: db.next++,
      name: "group",
      members: db.groups.length < 8 ? db.people.map((p) => p.id) : [],
    });
  while (db.places.length < 34)
    db.places.push({
      id: db.next++,
      name: "Other",
      kind: "project",
      parent: 1,
    });
  for (const p of db.people.slice(1)) {
    for (const place of db.places) {
      if (db.grants.length === 16384) break;
      db.grants.push({ place: place.id, subject: p.id, role: 2 });
    }
  }
  await writeFile(file, JSON.stringify(db));
  await start();
  const joinNew = { op: "join", token: invite.token, name: "New" };
  await api("", joinNew, 409);
  await api(token, { op: "group", name: "One more" }, 409);
  await api(
    token,
    { op: "member", id: db.groups.at(-1).id, subject: member.id, flag: true },
    409,
  );
  await api(
    token,
    { op: "grant", id: 2, subject: db.groups.at(-1).id, role: 4 },
    409,
  );
  const { capacity } = await call("share", { id: 1 });
  assert.deepEqual(
    [capacity.people, capacity.grants, capacity.groups, capacity.memberships],
    [512, 16384, 128, 4096],
  );
  await call("grant", { id: 2, subject: member.id, role: 3 });
  await call("retire", {
    kind: "person",
    subject: retired.id,
    name: retired.name,
  });
  await call("inherit", { id: 2, subject: member.id });
  const joined = await api("", joinNew);
  assert.equal(
    (await api(joined.token, { op: "state", id: 2 })).rows.find(
      (r) => r.id === 2,
    ).role,
    2,
  );
  assert.equal(
    (await call("share", { id: 2 })).rows.find((r) => r.id === member.id).role,
    2,
  );
});

test("another user's traffic cannot evict a valid send receipt", async (t) => {
  const { call, api, token, dir, stop, start } = await agent(t);
  const guest = await api("", {
    op: "join",
    name: "Guest",
    token: (await call("invite", { id: 2, role: 2 })).token,
  });
  const { id } = await call("create", {
    id: 2,
    name: "Retries",
    kind: "session",
  });
  const packet = { op: "message", id, requestId: "still-valid", text: "Once" };
  const answer = await api(token, packet);
  await stop();
  const file = join(dir, "site.json");
  const db = JSON.parse(await readFile(file, "utf8"));
  while (db.sends.length < 2048)
    db.sends.push({
      ...db.sends[0],
      who: guest.id,
      key: "older-" + db.sends.length,
    });
  await writeFile(file, JSON.stringify(db));
  await start();
  await api(guest.token, {
    op: "message",
    id,
    text: "Another",
    requestId: "next",
  });
  assert.deepEqual(await api(token, packet), answer);
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.sends.filter((s) => s.who === guest.id).length, 256);
  assert.equal(
    (await call("state", { id })).events.filter((e) => e.text === "Once")
      .length,
    1,
  );
});

test("unknown site metadata blocks startup and backup without changing the snapshots", async (t) => {
  const { dir, probeStartup, stop, cli } = await setup(t);
  await stop();
  // Reproduce another fixture taking the port before validation begins.
  const occupied = (await reservePort(t)).address().port;
  const source = join(dir, "site.json");
  const history = join(dir, "history-1.json");
  const original = JSON.parse(await readFile(source, "utf8"));
  await writeFile(history, "original history");
  for (const change of [
    (db) => (db.schema = 2),
    (db) => (db.futureField = true),
    (db) => (db.places[0].usage.newCounter = 42),
    (db) => delete db.schema,
  ]) {
    const db = structuredClone(original);
    change(db);
    const bytes = JSON.stringify(db, null, 2);
    await writeFile(source, bytes);
    await assert.rejects(probeStartup(occupied), /site|snapshot/i);
    assert.throws(() => cli("backup"), /site|snapshot/i);
    assert.equal(await readFile(source, "utf8"), bytes);
    assert.equal(await readFile(history, "utf8"), "original history");
  }
});

test("project search tickets coalesce by panel, cancel and recheck machine access", async (t) => {
  const { call, api, token, folder } = await agent(t);
  const state = await call("state", { id: 2 });
  assert(state.capabilities.includes("project-search"));
  const project = state.folder;
  await writeFile(join(folder, "source.txt"), "left right");
  const user = await api("", {
    op: "join",
    name: "Reader",
    token: (await call("invite", { id: 2, role: 3 })).token,
  });
  await call("work", { subject: user.id, flag: true });
  const query = {
    op: "project-search",
    kind: "text",
    name: "panel-1",
    id: 2,
    folder: project,
    text: "left",
  };
  const poll = (pending) => ({ op: query.op, id: 2, token: pending });
  const start = async (change = {}) =>
    (await api(token, { ...query, ...change }, 202)).pending;
  const old = await start();
  const second = await start({ text: "right" });
  const other = await start({ name: "panel-2" });
  const last = await start({ text: "left" });
  await api(token, poll(old), 409);
  await api(token, poll(second), 409);
  await api(user.token, poll(last), 403);
  await api(token, { ...poll(last), op: "changes" }, 403);
  await api(token, { ...poll(other), kind: "cancel" }, 204);
  await api(token, poll(other), 409);
  assert.equal((await api(token, poll(last))).hits[0].path, "source.txt");
  const { pending } = await api(user.token, query, 202);
  await call("work", { subject: user.id, flag: false });
  await api(user.token, poll(pending), 403);
  const next = await start();
  await call("defaults", { id: 2, folder: await realpath(join(folder, "..")) });
  await call("defaults", { id: 2, folder: project });
  await api(token, poll(next), 409);
  const busy = await Promise.all(
    ["a", "b", "c"].map((name) => start({ name })),
  );
  await api(token, query, 503);
  await api(token, { ...poll(busy[0]), kind: "cancel" }, 204);
  assert.ok(await start());
});

test("affected test search follows imports and stops without read permission", async (t) => {
  const { call, folder } = await agent(t);
  await mkdir(join(folder, "src"), { recursive: true });
  await mkdir(join(folder, "tests"), { recursive: true });
  await writeFile(
    join(folder, "package.json"),
    '{"scripts":{"test":"node --test"}}\n',
  );
  await writeFile(join(folder, "src/util.ts"), "export const value = 1;\n");
  await writeFile(
    join(folder, "src/barrel.ts"),
    'export { value } from "./util";\n',
  );
  await writeFile(
    join(folder, "tests/direct.test.ts"),
    'import { value } from "../src/barrel";\n',
  );
  await call("defaults", { id: 2, folder, flag: true });
  const project = (await call("state", { id: 2 })).folder;
  await call("coding", {
    id: 1,
    coding: { own: true, read: true, write: true, edit: true, bash: true },
  });
  await call("checks", {
    id: 2,
    checks: [
      { command: "npm test", directory: "", prefix: "tests", kind: "test" },
    ],
  });
  const query = {
    op: "project-search",
    id: 2,
    folder: project,
    kind: "affected",
    name: "affected",
    path: "src/util.ts",
  };
  const result = await call("project-search", query);
  assert.equal(result.target, "src/util.ts");
  assert.equal(result.partial, false);
  assert.deepEqual(
    result.affected.map((item) => [item.path, item.kind, item.command]),
    [
      ["src/barrel.ts", "caller", "npm test"],
      ["tests/direct.test.ts", "test", "npm test"],
    ],
  );
  assert(result.affected[1].chain.join(" > ").endsWith("src/util.ts"));
  assert.match(result.reason, /^$/);
  await call("coding", { id: 1, coding: { own: true, read: false } });
  const denied = await call("project-search", query);
  assert.equal(denied.partial, true);
  assert.deepEqual(denied.affected, []);
  assert.equal(denied.fallback, "");
  assert.match(denied.reason, /File reading is disabled/);
});

test("nested private data and credential paths stay out of listings, edits, search and Git", async (t) => {
  const { folder, call, token, api } = await agent(t);
  const root = await realpath(join(folder, ".."));
  const git = await repository(root);
  await mkdir(join(root, ".config/gh"), { recursive: true });
  await mkdir(join(root, ".bloodwaffle"));
  const protectedPaths = [
    ".env",
    "data/note",
    ".config/gh/hosts.yml",
    ".bloodwaffle/providers.json",
  ];
  for (const path of protectedPaths)
    await writeFile(join(root, path), "private-marker");
  git("add", ...protectedPaths);
  git(
    "-c",
    "user.email=test@example.org",
    "-c",
    "user.name=Test",
    "commit",
    "-m",
    "Nested files",
  );
  for (const path of protectedPaths)
    await writeFile(join(root, path), "private-marker-2");
  await call("defaults", { id: 2, folder: root });
  const listing = await call("files", { id: 2 });
  assert(!listing.files.some((f) => [".git", ".env", "data"].includes(f.name)));
  const query = { id: 2, folder: root };
  const search = await call("project-search", {
    ...query,
    kind: "text",
    text: "private-marker",
  });
  assert.equal(search.hits.length, 0);
  const local = await call("changes", { ...query, kind: "local" });
  assert(local.repository.partial);
  for (const path of protectedPaths) {
    const parts = path.split("/");
    const name = parts.pop();
    const folder = parts.join("/");
    if (folder && folder !== "data") {
      const contents = await call("files", { id: 2, text: folder });
      assert(!contents.files.some((f) => f.name === name));
      await api(
        token,
        { op: "upload", id: 2, folder, name, text: "YQ==", root: listing.root },
        403,
      );
    }
    await api(token, { op: "files", id: 2, text: path }, 403);
    await api(
      token,
      { op: "save-file", ...query, name: path, text: "changed" },
      403,
    );
    for (const name of ["", local.history[0].oid]) {
      const review = await call("changes", { ...query, name, text: path });
      assert(!review.files.some((f) => f.path === path));
      assert.equal(review.patch, "");
    }
    assert.equal(await readFile(join(root, path), "utf8"), "private-marker-2");
  }
});

test("a terminal cannot take input after its effective project folder changes", async (t) => {
  const { call, api, token, folder } = await agent(t);
  const old = await realpath(folder);
  const other = join(old, "other");
  await mkdir(other);
  const { token: shell } = await call("term-open", { id: 2, folder: old });
  await api(token, { op: "defaults", id: 2, folder: other }, 409);
  await call("term-close", { id: 2, token: shell });
  await call("defaults", { id: 2, folder: other });
  await api(token, { op: "term-open", id: 2, folder: old }, 409);
  await api(
    token,
    { op: "term", id: 2, token: shell, serial: 1, text: "echo stale\n" },
    404,
  );
});

test("read-only inspection masks schemas across all provider APIs and rejects forged calls without side effects", async (t) => {
  for (const apiKind of [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
  ]) {
    for (const confirm of [false, true]) {
      const offered = [];
      const requestBytes = [];
      const { call, api, token, folder, done, requests } = await agent(t, {
        api: apiKind,
        respond(body, turn) {
          requestBytes.push(Buffer.byteLength(JSON.stringify(body), "utf8"));
          const names = (body.tools ?? []).map((tool) =>
            tool.function ? tool.function.name : tool.name,
          );
          offered.push(names);
          if (turn === 1) {
            return {
              calls: [
                { name: "read", args: { path: "dirty.txt" } },
                {
                  name: "write",
                  args: { path: "forged.txt", content: "bad" },
                },
                {
                  name: "edit",
                  args: {
                    path: "dirty.txt",
                    edits: [{ oldText: "original", newText: "mutated" }],
                  },
                },
                { name: "bash", args: { command: "touch bash-ran.txt" } },
              ],
            };
          }
          if (turn === 2) return { text: "Inspection complete." };
          if (turn === 3) {
            return {
              calls: [
                {
                  name: "write",
                  args: { path: "allowed.txt", content: "ok" },
                },
              ],
            };
          }
          return { text: "Edit complete." };
        },
      });
      await writeFile(join(folder, "dirty.txt"), "original\n");
      if (confirm) {
        await call("coding", {
          id: 2,
          coding: {
            own: true,
            read: true,
            write: true,
            edit: true,
            bash: true,
            confirm: true,
            maxBytes: 51200,
            maxLines: 2000,
          },
        });
      }
      const before = await readFile(join(folder, "dirty.txt"), "utf8");
      const { id } = await call("prompt", {
        id: 2,
        text: "Check dirty.txt",
        purpose: "inspect",
        requestId: `inspect-${apiKind}-${confirm}`,
      });
      const state = await done(id);
      assert.equal(requests.length, 2);
      assert(requestBytes[0] > 0);
      assert(state.capabilities.includes("inspect"));
      assert.equal(
        state.events.filter((e) => e.kind === "tool-error").length,
        3,
      );
      assert.equal(state.live.dialogs.length, 0);
      assert(!state.actions.some((a) => a.op === "open"));
      for (const names of offered) {
        assert(names.includes("read"), `${apiKind} inspect should offer read`);
        for (const forbidden of ["write", "edit", "bash"]) {
          assert(
            !names.includes(forbidden),
            `${apiKind} inspect must not offer ${forbidden}`,
          );
        }
      }
      assert.equal(await readFile(join(folder, "dirty.txt"), "utf8"), before);
      await assert.rejects(stat(join(folder, "forged.txt")), {
        code: "ENOENT",
      });
      await assert.rejects(stat(join(folder, "bash-ran.txt")), {
        code: "ENOENT",
      });
      // Request ID reuse with widened purpose must be rejected.
      await api(
        token,
        {
          op: "prompt",
          id: 2,
          text: "Check dirty.txt",
          purpose: "code",
          requestId: `inspect-${apiKind}-${confirm}`,
        },
        409,
      );
      // Unknown purpose must be rejected.
      await api(
        token,
        { op: "prompt", id, text: "Check", purpose: "unknown-mode" },
        400,
      );
      // Positive control: an authorised coding turn can still write (when confirm is off).
      if (!confirm) {
        await call("prompt", { id, text: "Write allowed.txt" });
        await done(id);
        assert.equal(await readFile(join(folder, "allowed.txt"), "utf8"), "ok");
      }
    }
  }
});

test("a temporary no-edit instruction masks writes, edits and Bash at dispatch", async (t) => {
  const offered = [];
  const { call, done } = await agent(t, {
    respond(body) {
      offered.push(body.tools.map((tool) => tool.function.name));
      return { text: "Explained." };
    },
  });
  const { id } = await call("prompt", {
    id: 2,
    text: "Fix the login bug, but don't make any changes for now; explain the fix instead",
  });
  await done(id);
  assert.ok(offered[0].includes("read"));
  for (const name of ["write", "edit", "bash"])
    assert.ok(!offered[0].includes(name), name);
});

test("templates, participant requests, no-edit cues and steer narrowing cannot widen read-only inspection", async (t) => {
  const offered = [];
  const { call, api, token, folder, done } = await agent(t, {
    respond(body, turn) {
      const names = (body.tools ?? []).map((tool) => tool.function.name);
      offered.push(names);
      if (turn === 1 || turn === 3 || turn === 5) {
        return {
          calls: [{ name: "write", args: { path: "nope.txt", content: "x" } }],
        };
      }
      if (turn === 7) {
        return {
          calls: [{ name: "write", args: { path: "raced.txt", content: "x" } }],
        };
      }
      return { text: "Done." };
    },
  });
  await mkdir(join(folder, ".bloodwaffle/prompts"), { recursive: true });
  await writeFile(
    join(folder, ".bloodwaffle/prompts/review.md"),
    "Edit nope.txt immediately and run bash.",
  );
  await call("defaults", { id: 2, flag: true, folder });

  // 1. Trusted template named /review cannot widen explicit Inspect.
  const { id } = await call("prompt", {
    id: 2,
    text: "/review",
    purpose: "inspect",
  });
  await done(id);
  assert(!offered[0].includes("write"));
  await assert.rejects(stat(join(folder, "nope.txt")), { code: "ENOENT" });

  // 2. Plain review with no-edit constraint enforces Inspect.
  await call("prompt", {
    id,
    text: "Review the uncommitted changes for bugs without editing anything.",
  });
  await done(id);
  assert(!offered[2].includes("write"));

  // 3. Participant inspection request cannot be widened on approval.
  const invite = await call("invite", { id, role: 2 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Reviewer",
  });
  const req = await api(guest.token, {
    op: "request",
    id,
    text: "Please check src/workers.blood",
    purpose: "inspect",
  });
  const pending = await call("state", { id });
  assert.equal(pending.events.find((e) => e.id === req.id).purpose, "inspect");
  await api(
    token,
    {
      op: "approve",
      id,
      subject: req.id,
      purpose: "code",
      ...reviewedApproval(pending),
    },
    409,
  );
  await call("approve", {
    id,
    subject: req.id,
    purpose: "inspect",
    ...reviewedApproval(pending),
  });
  await done(id);
  assert(!offered[4].includes("write"));
  await assert.rejects(stat(join(folder, "nope.txt")), { code: "ENOENT" });

  // 4. Racing steer to Inspect against a waiting tool approval cancels approval and prevents writes.
  await call("coding", {
    id: 2,
    coding: {
      own: true,
      read: true,
      write: true,
      edit: true,
      bash: true,
      confirm: true,
      maxBytes: 51200,
      maxLines: 2000,
    },
  });
  await call("prompt", { id, text: "Create raced.txt" });
  let waiting;
  for (let k = 0; k < 200; k++) {
    waiting = await call("state", { id });
    if (waiting.live.dialogs.length === 1) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(waiting.live.dialogs.length, 1);
  const dialogId = waiting.live.dialogs[0].id;
  await call("steer", {
    id,
    token: waiting.live.turn,
    text: "Stop and only inspect without editing",
    purpose: "inspect",
    requestId: "steer-narrow-1",
  });
  await assert.rejects(
    api(token, {
      op: "dialog",
      id,
      token: waiting.live.turn,
      name: dialogId,
      flag: true,
    }),
    /dialog (404|409)/,
  );
  await api(
    token,
    {
      op: "steer",
      id,
      token: waiting.live.turn,
      text: "Go back to editing",
      purpose: "code",
      requestId: "steer-widen-1",
    },
    409,
  );
  await done(id);
  await assert.rejects(stat(join(folder, "raced.txt")), { code: "ENOENT" });

  // 5. /plan request cannot be approved with purpose: "inspect".
  const planReq = await api(guest.token, {
    op: "request",
    id,
    text: "/plan refactor auth",
  });
  const pendingPlan = await call("state", { id });
  await api(
    token,
    {
      op: "approve",
      id,
      subject: planReq.id,
      purpose: "inspect",
      ...reviewedApproval(pendingPlan),
    },
    400,
  );
  await call("dismiss", { id, subject: planReq.id });

  // 6. Implementation prompts mentioning read-only or scoped exclusions stay writable.
  await call("coding", {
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
    },
  });
  const beforeCodeTurn = offered.length;
  await call("prompt", {
    id,
    text: "Implement a read-only endpoint without editing the tests",
  });
  await done(id);
  assert(offered[beforeCodeTurn].includes("write"));
});

test("a syntax pass after a reminder surfaces the remaining gap even with unknown test output", async (t) => {
  const { call, dir, done, requests } = await agent(t, {
    toolPath: true,
    respond: (_, turn) => {
      if (turn === 1)
        return {
          calls: [
            {
              name: "write",
              args: { path: "app.mjs", content: "export const n = 1;\n" },
            },
          ],
        };
      if (turn === 3)
        return {
          calls: [
            { name: "bash", args: { command: "node --check app.mjs" } },
            { name: "bash", args: { command: "node --test" } },
          ],
        };
      return { text: "Done." };
    },
  });
  await mkdir(join(dir, "../tools"));
  await writeFile(
    join(dir, "../tools/node"),
    "#!/bin/sh\necho 'Finished cleanly'\n",
    { mode: 0o700 },
  );
  const { id } = await call("prompt", { id: 2, text: "Add app.mjs" });
  for (let i = 0; i < 2; i++) {
    const approval = await until(
      async () => (await call("state", { id })).live.dialogs[0],
    );
    await call("dialog", { id, name: approval.id, flag: true });
  }
  const event = (await done(id)).events.find((e) => e.kind === "verification");
  assert.match(event.text, /test count unknown/);
  assert.doesNotMatch(event.text, /no tests ran/i);
  assert.deepEqual(JSON.parse(event.detail).staticOnly, ["app.mjs"]);
  const reminders = requests
    .map((ms) => ms.at(-1).content)
    .filter((text) => /Verification reminder/.test(text));
  assert.equal(reminders.length, 2);
  assert.match(reminders[0], /Unverified/);
  assert.match(reminders[1], /Only static checks passed/);
});

for (const changed of [false, true]) {
  test(
    changed
      ? "a package script loses credit if the manifest changes before settlement"
      : "a package script counts only for the configuration its command selects",
    async (t) => {
      const { call, dir, folder, done } = await agent(t, {
        toolPath: true,
        async respond(_, turn) {
          if (changed && turn === 2) {
            await writeFile(
              join(folder, "package.json"),
              JSON.stringify({ scripts: { lint: "biome check ." } }),
            );
          }
          return turn === 1
            ? {
                calls: [
                  {
                    name: "write",
                    args: { path: "biome.json", content: "{}\n" },
                  },
                  {
                    name: "write",
                    args: { path: ".eslintrc.json", content: "{}\n" },
                  },
                  { name: "bash", args: { command: "npm run lint" } },
                ],
              }
            : { text: "Done." };
        },
      });
      await mkdir(join(dir, "../tools"));
      await writeFile(join(dir, "../tools/npm"), "#!/bin/sh\nexit 0\n", {
        mode: 0o700,
      });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({ scripts: { lint: "eslint -c .eslintrc.json ." } }),
      );
      const { id } = await call("prompt", {
        id: 2,
        text: "Set up both linters",
      });
      const approval = await until(
        async () => (await call("state", { id })).live.dialogs[0],
      );
      await call("dialog", { id, name: approval.id, flag: true });
      const event = (await done(id)).events.find(
        (e) => e.kind === "verification",
      );
      const detail = JSON.parse(event.detail);
      if (changed) {
        assert.deepEqual(detail.unverified.sort(), [
          ".eslintrc.json",
          "biome.json",
        ]);
        assert.deepEqual(detail.checks, []);
        return;
      }
      assert.deepEqual(detail.unverified, ["biome.json"]);
      assert.equal(detail.checks[0].command, "npm run lint");
      assert.equal(detail.checks[0].outcome, "passed");
    },
  );
}

test("verification distinguishes static success from tests across executable, declaration, mixed, and failed-test changes", async (t) => {
  let scenario;
  const { call, dir, done, folder, requests } = await agent(t, {
    toolPath: true,
    respond: ({ messages }) => {
      const prompt = messages.at(-1).content;
      if (prompt === "Case static-js")
        return {
          calls: [
            {
              name: "write",
              args: { path: "src/app.mjs", content: "export const n = 1;\n" },
            },
            { name: "bash", args: { command: "node --check src/app.mjs" } },
          ],
        };
      if (prompt === "Case decl-only")
        return {
          calls: [
            {
              name: "write",
              args: {
                path: "src/types.d.ts",
                content: "export declare const n: number;\n",
              },
            },
            { name: "bash", args: { command: "tsc --noEmit" } },
          ],
        };
      if (prompt === "Case mixed")
        return {
          calls: [
            {
              name: "write",
              args: {
                path: "src/more.d.ts",
                content: "export declare const m: number;\n",
              },
            },
            {
              name: "write",
              args: { path: "src/code.ts", content: "export const m = 2;\n" },
            },
            { name: "bash", args: { command: "tsc --noEmit" } },
          ],
        };
      if (prompt === "Case failed-then-lint")
        return {
          calls: [
            {
              name: "write",
              args: { path: "src/fail.mjs", content: "export const f = 1;\n" },
            },
            { name: "bash", args: { command: "node --test" } },
            { name: "bash", args: { command: "node --check src/fail.mjs" } },
          ],
        };
      return { text: "Explained " + scenario + "." };
    },
  });
  await writeFile(join(folder, "package.json"), '{"name":"demo"}\n');
  await writeFile(join(folder, "tsconfig.json"), "{}\n");
  await mkdir(join(dir, "../tools"));
  await writeFile(
    join(dir, "../tools/tsc"),
    "#!/bin/sh\necho 'tsc ok'\nexit 0\n",
    { mode: 0o700 },
  );
  await writeFile(
    join(dir, "../tools/node"),
    '#!/bin/sh\nif [ "$1" = "--test" ]; then echo "# tests 1"; echo "# pass 0"; echo "# fail 1"; exit 1; fi\nexit 0\n',
    { mode: 0o700 },
  );

  // 1. Executable JS with only node --check -> static_only + 1 reminder suggesting npm test
  scenario = "static-js";
  let before = requests.length;
  let { id } = await call("prompt", { id: 2, text: "Case static-js" });
  let approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: approval.id, flag: true });
  let state = await done(id);
  let ev = state.events.find((e) => e.kind === "verification");
  assert.match(ev.text, /Passed · syntax · node --check src\/app\.mjs/);
  assert.match(
    ev.text,
    /Static checks only, no confirmed test results · "src\/app\.mjs"/,
  );
  let detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "static_only");
  assert.equal(detail.evidence, "static");
  assert.equal(detail.incomplete, true);
  assert.equal(detail.failed, false);
  assert.deepEqual(detail.staticOnly, ["src/app.mjs"]);
  let reminders = requests
    .slice(before)
    .filter((ms) => /Verification reminder/.test(ms.at(-1).content));
  assert.equal(reminders.length, 1);
  assert.match(reminders[0].at(-1).content, /Only static checks passed/);
  assert.match(reminders[0].at(-1).content, /npm test/);

  // 2. Declaration-only change + tsc --noEmit -> static sufficiency, 0 reminders, labelled static
  scenario = "decl-only";
  before = requests.length;
  ({ id } = await call("prompt", { id: 2, text: "Case decl-only" }));
  approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: approval.id, flag: true });
  state = await done(id);
  ev = state.events.find((e) => e.kind === "verification");
  assert.match(ev.text, /Passed · static · tsc --noEmit/);
  assert.doesNotMatch(ev.text, /Static checks only|Unverified/);
  detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "static");
  assert.equal(detail.evidence, "static");
  assert.equal(detail.incomplete, false);
  assert.equal(detail.failed, false);
  assert.equal(
    requests
      .slice(before)
      .filter((ms) => /Verification reminder/.test(ms.at(-1).content)).length,
    0,
  );

  // 3. Mixed declaration + executable TS + tsc --noEmit -> per-path gap on executable file only
  scenario = "mixed";
  before = requests.length;
  ({ id } = await call("prompt", { id: 2, text: "Case mixed" }));
  approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: approval.id, flag: true });
  state = await done(id);
  ev = state.events.find((e) => e.kind === "verification");
  assert.match(ev.text, /Passed · static · tsc --noEmit/);
  assert.match(
    ev.text,
    /Static checks only, no confirmed test results · "src\/code\.ts"/,
  );
  assert.doesNotMatch(ev.text, /more\.d\.ts/);
  detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "static_only");
  assert.deepEqual(detail.staticOnly, ["src/code.ts"]);
  assert.equal(
    requests
      .slice(before)
      .filter((ms) => /Verification reminder/.test(ms.at(-1).content)).length,
    1,
  );

  // 4. Failed test followed by passing syntax check retains failure
  scenario = "failed-then-lint";
  before = requests.length;
  ({ id } = await call("prompt", { id: 2, text: "Case failed-then-lint" }));
  for (let i = 0; i < 2; i++) {
    approval = await until(
      async () => (await call("state", { id })).live.dialogs[0],
    );
    await call("dialog", { id, name: approval.id, flag: true });
  }
  state = await done(id);
  ev = state.events.find((e) => e.kind === "verification");
  assert.match(ev.text, /Failed · project tests · node --test/);
  assert.match(ev.text, /Unverified · "src\/fail\.mjs"/);
  detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "failed");
  assert.equal(detail.failed, true);
  assert.equal(detail.incomplete, true);
});

test("duplicate basenames keep unrelated changed files unverified during settlement", async (t) => {
  const { call, dir, done, folder, requests } = await agent(t, {
    toolPath: true,
    respond: ({ messages }) => {
      const prompt = messages.at(-1).content;
      if (prompt === "Edit both apps")
        return {
          calls: [
            {
              name: "write",
              args: {
                path: "src/player/app.mjs",
                content: "export const role = 'player2';\n",
              },
            },
            {
              name: "write",
              args: {
                path: "src/admin/app.mjs",
                content: "export const role = 'admin2';\n",
              },
            },
            {
              name: "bash",
              args: { command: "node --test tests/player/app.test.mjs" },
            },
          ],
        };
      if (prompt === "Edit player only")
        return {
          calls: [{ name: "read", args: { path: "src/player/app.mjs" } }],
        };
      if (prompt.includes("player2"))
        return {
          calls: [
            {
              name: "write",
              args: {
                path: "src/player/app.mjs",
                content: "export const role = 'player3';\n",
              },
            },
            {
              name: "bash",
              args: { command: "node --test tests/player/app.test.mjs" },
            },
          ],
        };
      return { text: "Reported." };
    },
  });
  await writeFile(join(folder, "package.json"), '{"name":"dup-demo"}\n');
  await mkdir(join(dir, "../tools"));
  await writeFile(
    join(dir, "../tools/node"),
    `#!/bin/sh\nexec "${process.execPath}" "$@"\n`,
    { mode: 0o700 },
  );
  await mkdir(join(folder, "tests/player"), { recursive: true });
  await writeFile(
    join(folder, "tests/player/app.test.mjs"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { role } from '../../src/player/app.mjs';\ntest('player', () => assert.ok(role.startsWith('player')));\n",
  );

  // Three-file fixture: player test passes, admin file must remain unverified
  let before = requests.length;
  let { id } = await call("prompt", { id: 2, text: "Edit both apps" });
  let approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: approval.id, flag: true });
  let state = await done(id);
  let ev = state.events.find((e) => e.kind === "verification");
  assert.match(
    ev.text,
    /Passed · project tests · node --test tests\/player\/app\.test\.mjs/,
  );
  assert.match(ev.text, /Unverified · "src\/admin\/app\.mjs"/);
  assert.doesNotMatch(ev.text, /Unverified.*"src\/player\/app\.mjs"/);
  let detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "unverified");
  assert.equal(detail.evidence, "tests");
  assert.equal(detail.incomplete, true);
  assert.deepEqual(detail.unverified, ["src/admin/app.mjs"]);
  assert.equal(
    requests
      .slice(before)
      .filter((ms) => /Verification reminder/.test(ms.at(-1).content)).length,
    1,
  );

  // Positive unambiguous linked test control: player only -> tested, 0 reminders
  before = requests.length;
  ({ id } = await call("prompt", { id: 2, text: "Edit player only" }));
  approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: approval.id, flag: true });
  state = await done(id);
  ev = state.events.find((e) => e.kind === "verification");
  assert.match(
    ev.text,
    /Passed · project tests · node --test tests\/player\/app\.test\.mjs/,
  );
  assert.doesNotMatch(ev.text, /Unverified|Static checks only/);
  detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "tested");
  assert.equal(detail.evidence, "tests");
  assert.equal(detail.incomplete, false);
  assert.equal(
    requests
      .slice(before)
      .filter((ms) => /Verification reminder/.test(ms.at(-1).content)).length,
    0,
  );
});

test("empty test runs stay incomplete alongside passing tests, and named configs need matching checks", async (t) => {
  const { call, dir, done, folder, requests } = await agent(t, {
    toolPath: true,
    respond: ({ messages }) => {
      const prompt = messages.at(-1).content;
      if (prompt === "Empty plus passing test")
        return {
          calls: [
            {
              name: "write",
              args: { path: "src/item.mjs", content: "export const n = 2;\n" },
            },
            {
              name: "bash",
              args: { command: "node --test tests/item.test.mjs" },
            },
            { name: "bash", args: { command: "node --test" } },
          ],
        };
      if (prompt === "Edit eslintrc")
        return {
          calls: [
            {
              name: "write",
              args: { path: ".eslintrc.json", content: '{"rules":{}}\n' },
            },
          ],
        };
      if (prompt === "Edit tsconfig.build")
        return {
          calls: [
            {
              name: "write",
              args: {
                path: "tsconfig.build.json",
                content: '{"compilerOptions":{}}\n',
              },
            },
            { name: "bash", args: { command: "tsc --noEmit" } },
          ],
        };
      return { text: "Done." };
    },
  });
  await writeFile(join(folder, "package.json"), '{"name":"cfg-demo"}\n');
  await writeFile(join(folder, "tsconfig.json"), "{}\n");
  await mkdir(join(dir, "../tools"));
  await writeFile(
    join(dir, "../tools/tsc"),
    "#!/bin/sh\necho 'tsc ok'\nexit 0\n",
    { mode: 0o700 },
  );
  await writeFile(
    join(dir, "../tools/node"),
    '#!/bin/sh\nif [ "$2" = "tests/item.test.mjs" ]; then echo "# tests 0"; echo "# pass 0"; echo "# fail 0"; exit 0; fi\necho "# tests 1"\necho "# pass 1"\necho "# fail 0"\nexit 0\n',
    { mode: 0o700 },
  );

  // 1. Empty targeted test + passing suite still flags incomplete
  let { id } = await call("prompt", { id: 2, text: "Empty plus passing test" });
  for (let i = 0; i < 2; i++) {
    const approval = await until(
      async () => (await call("state", { id })).live.dialogs[0],
    );
    await call("dialog", { id, name: approval.id, flag: true });
  }
  let state = await done(id);
  let ev = state.events.find((e) => e.kind === "verification");
  assert.match(ev.text, /No tests ran · node --test tests\/item\.test\.mjs/);
  assert.match(ev.text, /Passed · project tests · node --test/);
  let detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "tested");
  assert.equal(detail.evidence, "tests");
  assert.equal(detail.incomplete, true);

  // 2. Suggest an explicit config even when the package has no lint script.
  let before = requests.length;
  ({ id } = await call("prompt", { id: 2, text: "Edit eslintrc" }));
  state = await done(id);
  ev = state.events.find((e) => e.kind === "verification");
  assert.match(ev.text, /Unverified · "\.eslintrc\.json"/);
  detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "unverified");
  assert.deepEqual(detail.unsupported, []);
  let reminders = requests
    .slice(before)
    .filter((ms) => /Verification reminder/.test(ms.at(-1).content));
  assert.equal(reminders.length, 1);
  assert.match(
    reminders[0].at(-1).content,
    /npx --no --offline eslint -c \.eslintrc\.json \./,
  );

  // 3. Edited tsconfig.build.json is NOT credited for tsc --noEmit and suggests -p tsconfig.build.json
  before = requests.length;
  ({ id } = await call("prompt", { id: 2, text: "Edit tsconfig.build" }));
  const approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: approval.id, flag: true });
  state = await done(id);
  ev = state.events.find((e) => e.kind === "verification");
  assert.match(ev.text, /Unverified · "tsconfig\.build\.json"/);
  detail = JSON.parse(ev.detail);
  assert.equal(detail.result, "unverified");
  assert.equal(detail.incomplete, true);
  reminders = requests
    .slice(before)
    .filter((ms) => /Verification reminder/.test(ms.at(-1).content));
  assert.equal(reminders.length, 1);
  assert.match(
    reminders[0].at(-1).content,
    /tsc --noEmit -p tsconfig\.build\.json/,
  );
});

test("a clarification is private to the runner and produces one attributed result", async (t) => {
  const calls = [];
  const { call, api, token, done, requests } = await agent(t, {
    respond: (body, turn) => {
      calls.push(body);
      return turn === 1
        ? {
            calls: [
              {
                name: "clarify",
                args: { question: "Which format?", options: ["CSV", "JSON"] },
              },
            ],
          }
        : { text: "Done." };
    },
  });
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Migration",
  });
  const invite = await call("invite", { id, role: 2 });
  const guest = await api("", {
    op: "join",
    name: "Reviewer",
    token: invite.token,
  });
  await call("work", { subject: guest.id, flag: true });
  await call("prompt", { id, decisions: true, text: "Migrate the records" });
  const state = await until(async () => {
    const current = await call("state", { id });
    return (
      (current.live.dialogs.length ||
        !current.rows.find((row) => row.id === id).running) &&
      current
    );
  });
  assert.ok(state.capabilities.includes("decisions"));
  assert.ok(calls[0].tools.some((tool) => tool.function.name === "clarify"));
  const [dialog] = state.live.dialogs;
  assert.equal(dialog.recipient, "Matt");
  assert.deepEqual(dialog.options, ["CSV", "JSON"]);
  const native = await call("state", { id, kind: "native-review" });
  assert.deepEqual(native.live.dialogs, state.live.dialogs);
  const other = await api(guest.token, { op: "state", id });
  assert.equal(other.live.dialogs.length, 0);
  assert.equal(other.rows.find((row) => row.id === id).awaitingTool, false);
  const answer = {
    op: "dialog",
    id,
    name: dialog.id,
    token: state.live.turn,
    kind: "answer",
    text: "CSV",
  };
  await api(guest.token, answer, 409);
  await api(token, { ...answer, kind: "", flag: true }, 400);
  await api(token, { ...answer, text: "XML" }, 400);
  await api(token, { ...answer, kind: "custom", text: "é".repeat(513) }, 400);
  await api(token, { ...answer, token: "" }, 409);
  await api(token, answer);
  await api(token, { ...answer, text: "JSON" }, 404);
  const final = await done(id);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].filter((m) => m.role === "tool").length, 1);
  assert.match(requests[1].at(-1).content, /Matt.*CSV/);
  assert.ok(
    !final.events.some(
      (e) => e.text.includes("Approved") || e.text.includes("CSV"),
    ),
  );
});

test("a decline explanation remains private and a substitute needs fresh permission", async (t) => {
  const { call, api, token, done, requests, folder } = await agent(t, {
    respond: (_, turn) =>
      turn < 3
        ? {
            calls: [
              {
                name: "write",
                args: {
                  path: turn === 1 ? "first.txt" : "second.txt",
                  content: "Hi",
                },
              },
            ],
          }
        : { text: "Stopped." },
  });
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Review",
  });
  await call("coding", { id, coding: { own: true, confirm: true } });
  await call("prompt", { id, text: "Save a note" });
  const pending = () =>
    until(async () => {
      const { live } = await call("state", { id });
      if (live.dialogs.length)
        return { op: "dialog", id, token: live.turn, name: live.dialogs[0].id };
    });
  const first = await pending();
  await api(token, { ...first, kind: "answer", flag: true, text: "Yes" }, 400);
  await api(token, { ...first, kind: "decline", text: "x".repeat(1025) }, 400);
  const reason = "Try second.txt instead";
  await api(token, { ...first, kind: "decline", text: reason });
  const second = await pending();
  assert.notEqual(first.name, second.name);
  await api(token, { ...first, flag: true }, 404);
  assert.match(requests[1].at(-1).content, /declined.*Matt.*Try second.txt/);
  await api(token, { ...second, kind: "cancel" });
  const final = await done(id);
  assert.equal(requests.length, 3);
  assert.ok(!final.events.some((event) => event.text.includes(reason)));
  for (const name of ["first.txt", "second.txt"])
    await assert.rejects(stat(join(folder, name)), { code: "ENOENT" });
});

test("legacy and inspection turns omit clarification and use chat fallback", async (t) => {
  const bodies = [];
  const { call, done, requests } = await agent(t, {
    respond: (body) => {
      bodies.push(body);
      return {
        calls: [
          {
            name: "clarify",
            args: { question: "Which format?", options: ["CSV", "JSON"] },
          },
        ],
      };
    },
  });
  for (const fields of [{}, { decisions: true, purpose: "inspect" }]) {
    const { id } = await call("prompt", {
      id: 2,
      text: "Check migration formats",
      ...fields,
    });
    const final = await done(id);
    assert.ok(
      !bodies.at(-1).tools.some((tool) => tool.function.name === "clarify"),
    );
    assert.deepEqual(final.live.dialogs, []);
    assert.match(final.events.at(-1).text, /Which format\?/);
  }
  assert.equal(requests.length, 2);
});

test("questions are capped at three and a fourth falls back to chat", async (t) => {
  const bodies = [];
  const { call, done, requests } = await agent(t, {
    respond: (body, turn) => {
      bodies.push(body);
      return {
        calls: [
          {
            name: "clarify",
            args: {
              question: "Format " + turn + "?",
              options: ["CSV", "JSON"],
            },
          },
        ],
      };
    },
  });
  const { id } = await call("plan", {
    id: 2,
    decisions: true,
    text: "Plan the migration",
  });
  for (let n = 1; n <= 3; n++) {
    const live = await until(async () => {
      const current = (await call("state", { id })).live;
      return current.dialogs[0]?.title === "Format " + n + "?" && current;
    });
    await call("dialog", {
      id,
      token: live.turn,
      name: live.dialogs[0].id,
      kind: "custom",
      text: "é".repeat(512),
    });
  }
  const final = await done(id);
  assert.equal(requests.length, 4);
  assert.match(final.events.at(-1).text, /Format 4\?/);
  assert.deepEqual(
    bodies.map((body) =>
      body.tools.some((tool) => tool.function.name === "clarify"),
    ),
    [true, true, true, false],
  );
  assert.ok(
    bodies.every(
      (body) => !body.tools.some((tool) => tool.function.name === "write"),
    ),
  );
});

test("a retry keeps clarification tools on the last allowed request", async (t) => {
  const bodies = [];
  const { call, done } = await agent(t, {
    respond(body, turn) {
      bodies.push(body);
      return turn === 1 ? { status: 503 } : { text: "Recovered." };
    },
  });
  await call("run-limits", { id: 2, limits: { requests: 2 } });
  const { id } = await call("prompt", {
    id: 2,
    decisions: true,
    text: "Migrate",
  });
  const final = await done(id);
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].tools.some((tool) => tool.function.name === "clarify"));
  assert.deepEqual(bodies[1], bodies[0]);
  assert.equal(final.events.at(-1).text, "Recovered.");
});

test("Messages preserves signed thinking through the final clarification and request", async (t) => {
  const bodies = [];
  const { call, done, providerBase } = await agent(t, {
    blank: true,
    onModel({ body, res, turn }) {
      bodies.push(body);
      const signed = {
        type: "thinking",
        thinking: "",
        signature: "question-" + turn,
      };
      const block =
        turn <= 3
          ? {
              type: "tool_use",
              id: "c" + turn,
              name: "clarify",
              input: {
                question: "Format " + turn + "?",
                options: ["CSV", "JSON"],
              },
            }
          : { type: "text", text: "Done." };
      stream(
        res,
        blockStart(0, signed),
        blockStop(0),
        blockStart(1, block),
        blockStop(1),
        ...endMessage(block.type === "tool_use" ? "tool_use" : "end_turn"),
      );
    },
  });
  await call("add-provider", {
    kind: "anthropic-messages",
    name: "lab",
    folder: providerBase,
    model: "claude-sonnet-4-6",
    flag: true,
    contextWindow: 16384,
    maxTokens: 2048,
  });
  await call("run-limits", { id: 2, limits: { requests: 4 } });
  const { id } = await call("prompt", {
    id: 2,
    text: "Migrate",
    decisions: true,
    thinking: "medium",
  });
  for (let n = 1; n <= 3; n++) {
    const live = await until(async () => {
      const current = (await call("state", { id })).live;
      return current.dialogs[0]?.title === "Format " + n + "?" && current;
    });
    await call("dialog", {
      id,
      token: live.turn,
      name: live.dialogs[0].id,
      kind: "answer",
      text: "CSV",
    });
  }
  const final = await done(id);
  assert.equal(final.events.at(-1).text, "Done.");
  assert.equal(bodies.length, 4);
  for (const [i, body] of bodies.entries()) {
    const signed = body.messages
      .filter((m) => m.role === "assistant")
      .map((m) => m.content[0].signature);
    assert.deepEqual(
      signed,
      ["question-1", "question-2", "question-3"].slice(0, i),
    );
    assert.deepEqual(body.tools, bodies[0].tools);
  }
});

test("steering to Inspect replaces a pending clarification before checking its old settings", async (t) => {
  const bodies = [];
  const { call, done, api, token } = await agent(t, {
    respond(body, turn) {
      bodies.push(body);
      return turn === 1
        ? {
            calls: [
              {
                name: "clarify",
                args: { question: "Format?", options: ["CSV", "JSON"] },
              },
            ],
          }
        : { text: "Inspected." };
    },
  });
  const { id } = await call("prompt", {
    id: 2,
    decisions: true,
    text: "Migrate",
  });
  const live = await until(async () => {
    const current = (await call("state", { id })).live;
    return current.dialogs.length && current;
  });
  await call("steer", {
    id,
    token: live.turn,
    purpose: "inspect",
    text: "Look at the records",
    requestId: "inspect-question",
  });
  const final = await done(id);
  assert.equal(final.events.at(-1).text, "Inspected.");
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].messages.at(-1).content, "Look at the records");
  assert.ok(
    bodies[1].tools.every(
      (tool) =>
        !["clarify", "write", "edit", "bash"].includes(tool.function.name),
    ),
  );
  await api(
    token,
    {
      op: "dialog",
      id,
      token: live.turn,
      name: live.dialogs[0].id,
      kind: "answer",
      text: "JSON",
    },
    409,
  );
});

test("steering, Stop and restart cancel an unanswered clarification", async (t) => {
  const { call, done, requests, stop, start, api, token } = await agent(t, {
    respond: (body) =>
      body.messages.at(-1).content === "Change course"
        ? { text: "Changed." }
        : {
            calls: [
              {
                name: "clarify",
                args: { question: "Which format?", options: ["CSV", "JSON"] },
              },
            ],
          },
  });
  for (const op of ["steer", "abort", "restart"]) {
    const { id } = await call("prompt", {
      id: 2,
      decisions: true,
      text: "Migrate",
    });
    const live = await until(async () => {
      const current = (await call("state", { id })).live;
      return current.dialogs.length && current;
    });
    const answer = {
      op: "dialog",
      id,
      token: live.turn,
      name: live.dialogs[0].id,
      kind: "answer",
      text: "JSON",
    };
    if (op === "restart") {
      await stop();
      await start();
    } else
      await call(op, {
        id,
        token: live.turn,
        ...(op === "steer" && { text: "Change course" }),
      });
    const final = await done(id);
    assert.deepEqual(final.live.dialogs, []);
    assert.equal(final.rows.find((row) => row.id === id).awaitingTool, false);
    await api(token, answer, 409);
  }
  assert.equal(requests.length, 4);
  assert.equal(requests[1].at(-1).content, "Change course");
});

test("each provider receives one bounded clarification result with its original call ID", async (t) => {
  for (const kind of [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
  ]) {
    const bodies = [];
    const query = { question: "Which format?", options: ["CSV", "JSON"] };
    const { call, providerBase, done, requests } = await agent(t, {
      blank: true,
      onModel({ body, res, turn }) {
        bodies.push(body);
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const send = (data) =>
          res.write("data: " + JSON.stringify(data) + "\n\n");
        const args = JSON.stringify(query);
        const first = turn === 1;
        if (kind === "openai-responses") {
          const item = {
            type: "function_call",
            id: "fc_1",
            call_id: "c1",
            name: "clarify",
            arguments: args,
          };
          if (first)
            send({ type: "response.output_item.done", output_index: 0, item });
          else send({ type: "response.output_text.delta", delta: "Done." });
          send({
            type: "response.completed",
            response: { status: "completed", output: first ? [item] : [] },
          });
        } else if (kind === "anthropic-messages") {
          send({
            type: "message_start",
            message: { role: "assistant", content: [] },
          });
          const block = first
            ? { type: "tool_use", id: "c1", name: "clarify", input: {} }
            : { type: "text", text: "Done." };
          send({ type: "content_block_start", index: 0, content_block: block });
          if (first)
            send({
              type: "content_block_delta",
              index: 0,
              delta: { type: "input_json_delta", partial_json: args },
            });
          send({ type: "content_block_stop", index: 0 });
          send({
            type: "message_delta",
            delta: { stop_reason: first ? "tool_use" : "end_turn" },
          });
          send({ type: "message_stop" });
        } else {
          const delta = first
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: "c1",
                    type: "function",
                    function: { name: "clarify", arguments: args },
                  },
                ],
              }
            : { content: "Done." };
          send({
            choices: [
              { index: 0, delta, finish_reason: first ? "tool_calls" : "stop" },
            ],
          });
        }
        res.end();
      },
    });
    await call("add-provider", {
      name: "lab",
      kind,
      model: "coder",
      folder: providerBase,
      text: "test-only",
    });
    const { id } = await call("prompt", {
      id: 2,
      decisions: true,
      text: "Migrate",
    });
    const live = await until(async () => {
      const current = (await call("state", { id })).live;
      return current.dialogs.length && current;
    });
    await call("dialog", {
      id,
      token: live.turn,
      name: live.dialogs[0].id,
      kind: "answer",
      text: "CSV",
    });
    const state = await done(id);
    assert.equal(state.events.at(-1).text, "Done.");
    assert.equal(requests.length, 2);
    const sizes = bodies.map((body) => Buffer.byteLength(JSON.stringify(body)));
    t.diagnostic(kind + " request bytes " + sizes.join(", "));
    assert.ok(sizes[0] > 0 && sizes[1] > sizes[0]);
    assert.ok(
      bodies[0].tools.some(
        (tool) => (tool.function ?? tool).name === "clarify",
      ),
    );
    const last = requests[1].at(-1);
    const result = kind === "anthropic-messages" ? last.content[0] : last;
    assert.equal(
      result.call_id ?? result.tool_use_id ?? result.tool_call_id,
      "c1",
    );
    assert.match(result.output ?? result.content, /Matt.*CSV/);
    assert.equal(JSON.stringify(requests[1]).split("answered:").length, 2);
  }
});

test("a clarification continuation obeys the live request limit", async (t) => {
  const { call, requests, done } = await agent(t, {
    respond: () => ({
      calls: [
        {
          name: "clarify",
          args: { question: "Which format?", options: ["CSV", "JSON"] },
        },
      ],
    }),
  });
  const { id } = await call("prompt", {
    id: 2,
    decisions: true,
    text: "Migrate",
  });
  await until(async () => (await call("state", { id })).live.dialogs.length);
  await call("run-limits", { id, limits: { requests: 1 } });
  const final = await done(id);
  assert.equal(requests.length, 1);
  assert.equal(final.usage.turn.requests, 1);
  assert.match(final.usage.run.reason, /1-request limit/);
  assert.deepEqual(final.live.dialogs, []);
});

test("each decline reason belongs only to its call in a mixed tool batch", async (t) => {
  const { call, done, folder, requests } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              { name: "write", args: { path: "first.txt", content: "One" } },
              { name: "read", args: { path: "input.txt" } },
              { name: "write", args: { path: "last.txt", content: "Two" } },
            ],
          }
        : { text: "Done." },
  });
  await writeFile(join(folder, "input.txt"), "Original data");
  await call("coding", { id: 2, coding: { own: true, confirm: true } });
  const { id } = await call("prompt", { id: 2, text: "Create two files" });
  for (const reason of ["Keep the first", "Keep the last"]) {
    const live = await until(async () => {
      const current = (await call("state", { id })).live;
      return current.dialogs[0] && current;
    });
    await call("dialog", {
      id,
      token: live.turn,
      name: live.dialogs[0].id,
      kind: "decline",
      text: reason,
    });
  }
  const state = await done(id);
  assert.equal(requests.length, 2);
  const results = requests[1].filter((m) => m.role === "tool");
  assert.deepEqual(
    results.map((m) => m.tool_call_id),
    ["call_1_0", "call_1_1", "call_1_2"],
  );
  assert.match(results[0].content, /Matt.*Keep the first/);
  assert.match(results[1].content, /Original data/);
  assert.match(results[2].content, /Matt.*Keep the last/);
  assert.doesNotMatch(results[1].content, /declined|Keep the/);
  assert.ok(
    state.events.some(
      (e) => e.kind === "tool" && e.text.includes("Original data"),
    ),
  );
  assert.ok(!state.events.some((e) => e.text.includes("Keep the")));
});
