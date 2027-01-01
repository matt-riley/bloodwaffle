import test from "node:test";
import assert from "node:assert/strict";
import { agent } from "./fixture.mjs";
import { newPage } from "./browser/helpers.mjs";
import { jevFixture } from "./jev-fixture.mjs";

test("Ask Jev preserves the coding draft and sends exactly one reviewed batch", async (t) => {
  const captured = [];
  const f = await agent(t, {
    ...(await jevFixture()),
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
  for (const name of [
    "Skill ranking",
    "Failure triage",
    "Completion claims",
    "Context ranking",
    "Specialist actions",
  ])
    assert(await page.getByLabel(name, { exact: true }).isDisabled());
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
  const prompt = page.waitForRequest(
    (req) => req.url().endsWith("/api") && req.postDataJSON()?.op === "prompt",
  );
  await page.locator("#prompt").fill("/summarize changes");
  await click("Send");
  const submitted = (await prompt).postDataJSON();
  assert.equal(submitted.jevClient, true);
  assert.equal(submitted.jevStamp, undefined);
  await page.locator(".entry.assistant").waitFor();
  assert.equal(captured.length, 1);
});

test("owner permissions and per-turn opt-out bind the displayed Jev policy", async (t) => {
  const captured = [];
  const f = await agent(t, {
    ...(await jevFixture({ triggers: true })),
    onJev({ body, res }) {
      captured.push(body);
      res.end(
        JSON.stringify({
          model: body.model,
          answers: { rank: { type: "choice", choice: "x", confidence: 0.3 } },
          usage: { input_tokens: 40, output_tokens: 5 },
        }),
      );
    },
  });
  await f.call("defaults", { id: 2, folder: f.folder, flag: true });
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
  const dialog = page.getByRole("dialog");
  const { catalog } = (await f.call("state", { id: 2 })).jev;
  for (const { title, disclosure } of catalog) {
    assert.ok(await dialog.getByLabel(title, { exact: true }).isEnabled());
    await dialog.getByText(disclosure, { exact: true }).waitFor();
  }
  assert.match(
    await dialog.innerText(),
    /task.*skill names and descriptions/is,
  );
  await page.getByLabel("Skill ranking", { exact: true }).check();
  await page.getByLabel("Specialist actions", { exact: true }).check();
  await click("Save Jev settings");
  await dialog.waitFor({ state: "hidden" });
  const { jev } = await f.call("state", { id: 2 });
  assert.deepEqual(jev.categories, ["skills"]);
  assert.equal(jev.specialist, true);
  assert.equal(jev.direct, false);

  const prompts = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api") && req.postDataJSON()?.op === "prompt")
      prompts.push(req.postDataJSON());
  });
  const optOut = page.getByLabel("Skip automatic Jev for this turn");
  await optOut.check();
  await page.locator("#prompt").fill("First task");
  await click("Send");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].jevStamp, jev.stamp);
  assert.equal(prompts[0].jevClient, true);
  assert.equal(prompts[0].jevOptOut, true);
  assert.equal(captured.length, 0);
  await optOut.waitFor();
  assert.equal(await optOut.isChecked(), false);
  await page.locator("#prompt").fill("Next task");
  await click("Send");
  await page.locator(".entry.assistant").nth(1).waitFor();
  assert.equal(prompts.length, 2);
  assert.equal(prompts[1].jevOptOut, false);
  assert.equal(
    prompts[1].jevStamp,
    (await f.call("state", { id: prompts[1].id })).jev.stamp,
  );
  assert.equal(f.requests.length, 2);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].state.task, "Next task");
  const advisory = page.locator(".entry.jev");
  await advisory.waitFor();
  assert.match(
    await advisory.innerText(),
    /Advisory.*skills.*owner opt-in.*revision.*uncertain.*input 40.*output 5.*not used/is,
  );
  await page.locator("#prompt").fill("/summarize changes");
  await click("Send");
  await page.locator(".entry.assistant").nth(2).waitFor();
  assert.equal(prompts[2].jevOptOut, true);
  assert.equal(captured.length, 1);
  const invite = await f.call("invite", { id: 2, role: 2 });
  const guest = await f.api("", {
    op: "join",
    name: "Reader",
    token: invite.token,
  });
  const guestPage = await newPage(t);
  await guestPage.addInitScript(
    (token) => localStorage.setItem("bloodwaffle.auth", token),
    guest.token,
  );
  await guestPage.goto(f.base + "/#" + prompts[1].id);
  await guestPage.locator(".entry.assistant").nth(1).waitFor();
  assert.equal(await guestPage.locator(".entry.jev").count(), 0);
  assert.equal(
    await guestPage.getByLabel("Skip automatic Jev for this turn").count(),
    0,
  );
  await page.goto(f.base + "/#2");
  await click("Settings");
  await click("Providers");
  await click("TypeSafe · Ask Jev · On");
  await click("Disable Jev");
  await dialog.waitFor({ state: "hidden" });
  const disabled = (await f.call("state", { id: 2 })).jev;
  assert.deepEqual(disabled.categories, []);
  assert.equal(disabled.specialist, false);
});
