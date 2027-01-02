import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { agent, until } from "./fixture.mjs";

// Exercise the earlier writer, current reader and earlier restore command.
// All people, credentials, files, attachments and model responses are local
// to this disposable workspace. No stored sample can expire between runs.
test("upgrade and recover a workspace created by a previous release", async (t) => {
  const prior = resolve(process.env.BW_OLD_BINARY);
  const current = resolve(process.env.BW_BINARY || "bloodwaffle");
  const plan = "# Plan\n\nReview the note.\n\n## Verification\nRead it back.";
  const { dir, folder, requests, call, api, token, done, start, stop, crash } =
    await agent(t, {
      executable: prior,
      respond(_, turn) {
        if (turn === 1) return { text: plan };
        if (turn === 2)
          return { calls: [{ name: "read", args: { path: "note.txt" } }] };
        return { text: "In progress", hold: true };
      },
    });
  const site = join(dir, "site.json");
  const note = join(folder, "note.txt");
  await writeFile(note, "Original content");
  const invite = await call("invite", { id: 2, role: 2 });
  const guest = await api("", {
    op: "join",
    name: "Guest",
    token: invite.token,
  });
  const ticket = await call("pair", { subject: 1 });
  const planned = await call("plan", { id: 2, text: "Review" });
  await done(planned.id);
  const prompt = {
    op: "prompt",
    id: 2,
    requestId: "upgrade-prompt",
    text: "Read note.txt",
    files: [
      {
        name: "memo.md",
        data: Buffer.from("Attachment body").toString("base64"),
      },
    ],
  };
  const { id } = await api(token, prompt);
  await until(() => requests.length === 3);
  await call("follow_up", { id, text: "Keep for review" });
  await crash();
  const original = await readFile(site);
  const before = JSON.parse(original);
  const session = (db) => db.places.find((p) => p.id === id);
  assert(session(before).running);
  assert(session(before).observed.length);
  assert(session(before).conversation[0].text.includes("Attachment body"));
  const content = (db) => ({
    people: db.people,
    grants: db.grants,
    plan: db.places.find((p) => p.id === planned.id).plan,
    text: db.places.find((p) => p.text === plan)?.text,
    // Older releases stored no event origin. Only the unknown origin (0)
    // preserves that history without attributing it to a newer request.
    conversation: session(db).conversation.map(
      ({ readId, origin = 0, ...message }) => ({ ...message, origin }),
    ),
  });
  assert.equal(content(before).text, plan);
  const backups = async () =>
    (await readdir(dir)).filter((name) => name.startsWith("pre-upgrade-"));
  const verify = async () => {
    const db = JSON.parse(await readFile(site, "utf8"));
    assert.deepEqual(content(db), content(before));
    const p = session(db);
    assert(!p.running && !p.journal.active);
    assert.equal(p.events.filter((e) => e.kind === "recovery").length, 1);
    assert.equal(
      p.events.find((e) => e.kind === "follow_up").delivery,
      "unsent",
    );
    assert.equal(requests.length, 3);
    assert.equal(await readFile(note, "utf8"), "Changed after crash");
    return db;
  };
  await writeFile(note, "Changed after crash");
  await start(current);
  const saved = await backups();
  assert.equal(saved.length, 1);
  const backup = join(dir, saved[0]);
  assert.equal((await stat(backup)).mode & 0o777, 0o600);
  assert.deepEqual(await readFile(backup), original);
  const upgraded = await verify();
  assert.deepEqual(upgraded.logins, before.logins);
  assert.deepEqual(upgraded.sends, before.sends);
  assert.equal(upgraded.tickets[0].digest, before.tickets[0].digest);
  assert.equal((await api(guest.token, { op: "state", id: 2 })).selected, 2);
  assert.equal((await api(token, prompt)).id, id);
  await api(
    token,
    { ...prompt, files: [{ ...prompt.files[0], version: 1 }] },
    409,
  );
  await api(token, { ...prompt, files: [] }, 409);
  await api("", { op: "join", kind: "login", token: ticket.token });
  await stop();
  await start(current);
  await verify();
  assert.deepEqual(await backups(), saved);
  await stop();

  // Restore with the older binary into a new private directory. Keep the
  // upgraded site intact and use the same test project for the rehearsal.
  const restored = join(dir, "..", "restored");
  execFileSync(prior, ["restore", "--from", backup, "--dir", restored], {
    cwd: folder,
    env: { HOME: join(dir, ".."), PATH: "/usr/bin:/bin" },
  });
  await rename(dir, join(dir, "..", "upgraded"));
  await rename(restored, dir);
  await assert.rejects(stat(join(dir, "models.json")), { code: "ENOENT" });
  const restoredLink = await start();
  const recovered = await verify();
  for (const key of ["logins", "tickets", "sends"])
    assert.deepEqual(recovered[key], []);
  await api(token, { op: "state" }, 401);
  await api("", { op: "join", kind: "owner", token: restoredLink });
  await stop();
  const second = await readFile(site);
  await start(current);
  await verify();
  const copies = await backups();
  assert.equal(copies.length, 1);
  assert.deepEqual(await readFile(join(dir, copies[0])), second);
  await stop();
  await start(current);
  await verify();
  assert.deepEqual(await backups(), copies);
});
