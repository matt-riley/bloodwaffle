import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agent, repository, until } from "./fixture.mjs";

const coverage = (state) =>
  state.events.filter(
    (e) => e.kind === "verification" && /Partial scan/.test(e.text),
  );

test("incomplete Git comparisons warn privately without inventing file changes or asking the model again", async (t) => {
  const { call, api, folder, done, requests, stop, start } = await agent(t);
  await repository(folder);
  const oversized = join(folder, "oversized.ts");
  await writeFile(oversized, "x".repeat(1048577));
  const { id } = await call("prompt", { id: 2, text: "First inspection" });
  assert.equal(coverage(await done(id)).length, 1);
  await stop();
  await writeFile(join(folder, "added.js"), "const value = 42;\n");
  await start();
  await call("prompt", { id, text: "Check again" });
  const state = await done(id);
  assert.equal(coverage(state).length, 1);
  assert(!state.events.some((e) => e.kind === "drift"));
  assert.doesNotMatch(
    coverage(state)[0].text,
    /added\.js|oversized\.ts|passed|failed/i,
  );
  const invite = await call("invite", { id, role: 2 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Reader",
  });
  assert.equal(coverage(await api(guest.token, { op: "state", id })).length, 0);
  await call("prompt", { id, text: "One more inspection" });
  assert.equal(coverage(await done(id)).length, 1);
  assert.equal(requests.length, 3);
  assert.doesNotMatch(
    JSON.stringify(requests),
    /Verification reminder|Partial scan|Files changed outside this session/,
  );
});

test("comparison and final sample limits remain visible when coverage changes mid-turn", async (t) => {
  const { call, folder, done, requests } = await agent(t, {
    respond: async (_body, n) => {
      if (n === 2) await writeFile(file, original);
      if (n === 3) await writeFile(file, "x".repeat(1048577));
      return { text: "Finished" };
    },
  });
  await repository(folder);
  const file = join(folder, "existing.ts"),
    original = "const value = 42;\n";
  await writeFile(file, original);
  const { id } = await call("prompt", { id: 2, text: "First inspection" });
  assert.equal(coverage(await done(id)).length, 0);
  await writeFile(file, "x".repeat(1048577));
  await call("prompt", { id, text: "Check again" });
  const state = await done(id);
  assert.equal(coverage(state).length, 1);
  assert(!state.events.some((e) => e.kind === "drift"));
  assert.equal(requests.length, 2);
  assert.doesNotMatch(
    JSON.stringify(requests),
    /Verification reminder|Partial scan|Files changed outside this session/,
  );
  // A real, complete drift report does not cover a later truncated sample.
  await writeFile(join(folder, "note.txt"), "External change\n");
  await call("prompt", { id, text: "Inspect the change" });
  const changed = await done(id);
  assert.match(
    changed.events.find((e) => e.kind === "drift").text,
    /note\.txt/,
  );
  assert.equal(coverage(changed).length, 2);
  assert.equal(requests.length, 3);
});

test("the final Git sample can qualify a verification report without adding a reminder", async (t) => {
  const { call, folder, done, requests } = await agent(t, {
    respond: (_body, n) =>
      n === 1
        ? {
            calls: [
              {
                name: "write",
                args: { path: "current.ts", content: "const value = 42;\n" },
              },
            ],
          }
        : { text: "Finished" },
  });
  await repository(folder);
  await writeFile(join(folder, "oversized.ts"), "x".repeat(1048577));
  const { id } = await call("prompt", { id: 2, text: "Write one declaration" });
  const state = await done(id);
  const reports = state.events.filter((e) => e.kind === "verification");
  assert.equal(reports.length, 1);
  assert.match(reports[0].text, /No recognised check.*current\.ts/);
  assert.match(reports[0].text, /Partial scan/);
  assert.equal(requests.length, 2);
});

for (const limited of [false, true]) {
  test(
    "shell-only scan with " +
      (limited ? "oversized code" : "known binary and ignored code"),
    async (t) => {
      const { call, folder, done, requests } = await agent(t, {
        respond: (_body, n) =>
          n === 1
            ? { calls: [{ name: "bash", args: { command: "pwd" } }] }
            : { text: "Finished" },
      });
      await writeFile(join(folder, "binary.ts"), Buffer.from([255, 0]));
      await writeFile(join(folder, ".ignore"), "ignored.ts\n");
      await writeFile(
        join(folder, limited ? "large.ts" : "ignored.ts"),
        "x".repeat(1048577),
      );
      const { id } = await call("prompt", {
        id: 2,
        text: "Show the working directory",
      });
      const state = await done(id);
      assert.ok(
        state.events.some((e) => e.kind === "tool" && e.name === "bash"),
      );
      assert.equal(coverage(state).length, limited ? 1 : 0);
      assert(!state.events.some((e) => e.kind === "drift"));
      assert.equal(requests.length, 2);
    },
  );
}

// Approval is a stable point for the HTTP client. The Blood worker barrier
// also exercises revocation after approval while a completed sample is held.
test("revoking a pending shell leaves the project untouched and saves a final sample", async (t) => {
  const { call, dir, folder, done, stop } = await agent(t, {
    respond: (_body, n) =>
      n === 1
        ? {
            calls: [
              { name: "bash", args: { command: "echo ran > proof.txt" } },
            ],
          }
        : { text: "Finished" },
  });
  await repository(folder);
  await writeFile(join(folder, "sample.js"), "const value = 42;\n");
  const { id } = await call("prompt", { id: 2, text: "try a shell" });
  const approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  assert.match(approval.message, /proof\.txt/);
  await call("coding", { id: 2, coding: { own: true, bash: false } });
  const result = await done(id);
  assert.ok(
    result.events.some(
      (e) => e.kind === "tool-error" && /disabled/.test(e.text),
    ),
  );
  await assert.rejects(stat(join(folder, "proof.txt")), { code: "ENOENT" });
  await stop();
  const room = JSON.parse(
    await readFile(join(dir, "site.json"), "utf8"),
  ).places.find((p) => p.id === id);
  assert.ok(room.baseline.files.some((f) => f.path === "sample.js"));
});
