import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agent, repository, until } from "./fixture.mjs";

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
