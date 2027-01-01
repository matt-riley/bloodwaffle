import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ownerPage } from "./helpers.mjs";

test("current activity details show the diagnosis advisory while keeping tool failures visible", async (t) => {
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const scripted = [
    [{ id: "c1", name: "read", args: { path: "app.sh" } }],
    [
      {
        id: "c2",
        name: "edit",
        args: {
          path: "app.sh",
          edits: [{ oldText: "echo ok", newText: "if then" }],
        },
      },
      { id: "c3", name: "bash", args: { command: "bash -n app.sh" } },
    ],
    [
      {
        id: "c4",
        name: "edit",
        args: {
          path: "app.sh",
          edits: [{ oldText: "if then", newText: "for in" }],
        },
      },
      { id: "c5", name: "bash", args: { command: "bash -n app.sh" } },
    ],
  ];
  const { page, folder } = await ownerPage(t, {
    async respond(_body, turn) {
      if (turn === 4) {
        await hold;
      }
      if (turn >= 4) {
        return { text: "Checked." };
      }
      return { calls: scripted[turn - 1] };
    },
  });
  await writeFile(join(folder, "app.sh"), "echo ok\n");
  await page.locator("#prompt").fill("Fix app.sh");
  await page.getByRole("button", { name: "Send" }).click();

  const advisory = page.locator(".liveAdvisory");
  await advisory.filter({ hasText: /Two revised fixes failed/ }).waitFor();
  assert.equal(await page.locator("dialog[open]").count(), 0);
  assert.ok((await page.locator("details.tool.error").count()) >= 2);

  release();
  await advisory.waitFor({ state: "hidden" });
  await page.getByText("Checked.", { exact: true }).waitFor();
});
