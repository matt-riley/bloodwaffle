import test from "node:test";
import assert from "node:assert/strict";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agent, repository, until } from "./fixture.mjs";

// This test must observe two short-lived states and change policy between
// them. Give it its own event loop so synchronous Git fixtures in other
// cases cannot block the polling client while the server keeps running.
test("project samples yield before a shell launch and recheck policy before delivery", async (t) => {
  const { call, folder, done } = await agent(t, {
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
  for (let n = 0; n < 12; n++)
    await writeFile(
      join(folder, n + ".js"),
      "const value = 'plain text';\n".repeat(15000),
    );
  const { id } = await call("prompt", { id: 2, text: "try a shell" });
  const approval = await until(
    async () => (await call("state", { id })).live.dialogs[0],
  );
  await call("dialog", { id, name: approval.id, flag: true });
  async function waitForStep(label) {
    const end = Date.now() + 10000;
    while (true) {
      const state = await call("state", { id });
      assert.ok(
        Date.now() < end && state.rows.find((r) => r.id === id).running,
        "missed " + label,
      );
      if (state.live.progress === label) return;
      await new Promise((resolve) => setTimeout(resolve, 4));
    }
  }
  await waitForStep("Sampling project before command…");
  await call("coding", { id: 2, coding: { own: true, bash: false } });
  await waitForStep("Checking project changes…");
  const result = await done(id);
  assert.ok(
    result.events.some(
      (e) => e.kind === "tool-error" && /disabled/.test(e.text),
    ),
  );
  await assert.rejects(stat(join(folder, "proof.txt")), { code: "ENOENT" });
});
