import test from "node:test";
import assert from "node:assert/strict";
import { agent } from "./fixture.mjs";
import { newPage } from "./browser/helpers.mjs";
import { jevFixture } from "./jev-fixture.mjs";

test("Ask Jev preserves the coding draft and sends exactly one reviewed batch", async (t) => {
  const captured = [];
  const f = await agent(t, {
    ...(await jevFixture(t)),
    onJev({ body, json, res }) {
      captured.push(json);
      res.end(
        JSON.stringify({
          model: body.model,
          answers: { plausible: { type: "noul", noul: 0.51 } },
          usage: { input_tokens: 43 },
        }),
      );
    },
  });
  await f.call("defaults", { id: 2, folder: f.folder, flag: true });
  const { id } = await f.call("create", {
    id: 2,
    name: "Jev questions",
    kind: "session",
  });
  const page = await newPage(t);
  page.setDefaultTimeout(7500);
  await page.addInitScript(
    (token) => localStorage.setItem("bloodwaffle.auth", token),
    f.token,
  );
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.goto(f.base + "/#2");
  await click("Settings");
  await click("Providers");
  await click("TypeSafe · Ask Jev · Off");
  await page.getByLabel("Enable direct questions for this project").check();
  await click("Save Jev settings");
  await page.goto(f.base + "/#" + id);
  await page.locator("#prompt").fill("Private coding draft");
  await click("Ask Jev");
  const field = page.getByLabel("State and named questions");
  const batch = await field.inputValue();
  await field.fill(batch.replace("response arrives", "response returns"));
  await click("Review disclosure");
  await page.getByText("Exact outbound JSON", { exact: true }).waitFor();
  await click("Cancel");
  await click("Ask Jev");
  assert.match(await field.inputValue(), /response returns/);
  assert.equal(captured.length, 0);
  await click("Review disclosure");
  const preview = await page
    .getByRole("region", { name: "Exact outbound JSON" })
    .innerText();
  await click("Send once");
  await page.getByText(/probability of yes 0.51/).waitFor();
  assert.deepEqual(captured, [preview]);
  assert.equal(f.requests.length, 0);
  assert.equal(
    await page.locator("#prompt").inputValue(),
    "Private coding draft",
  );
});
