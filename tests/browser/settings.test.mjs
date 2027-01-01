import { test } from "node:test";
import assert from "node:assert/strict";
import {
  btn,
  click,
  ownerPage,
  apiResponse,
  anotherDevice,
  browserToken,
  allowApiFailure,
} from "./helpers.mjs";

test("settings keep a pending account edit across section changes and Escape", async (t) => {
  const { page } = await ownerPage(t);
  const name = page.getByLabel("Display name");
  const save = btn(page, "Save name");
  await click(page, "Settings");
  assert(await save.isDisabled());
  await name.fill("  ");
  assert(await save.isDisabled());
  await name.fill("é".repeat(81));
  assert(await save.isDisabled());
  await name.fill("Renamed");
  await click(page, "Providers");
  await click(page, "Keep editing");
  assert.equal(await name.inputValue(), "Renamed");
  await page.keyboard.press("Escape");
  await click(page, "Keep editing");
  assert.equal(await name.inputValue(), "Renamed");
  const delay = Promise.withResolvers();
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op === "profile") await delay.promise;
    await route.continue();
  });
  const response = apiResponse(page, "profile");
  await save.click();
  try {
    assert(await save.isDisabled());
    await page.keyboard.press("Escape");
    assert(await name.isVisible());
  } finally {
    delay.resolve();
  }
  assert.equal((await response).status(), 200);
  await page.getByText("Name saved", { exact: true }).waitFor();
  assert(await save.isDisabled());
  await click(page, "Providers");
  await click(page, "Back");
  assert.equal(await name.inputValue(), "Renamed");
  assert(await save.isDisabled());
});

test("a failed name change stays editable without disclosing server diagnostics", async (t) => {
  const { page } = await ownerPage(t);
  await click(page, "Settings");
  const name = page.getByLabel("Display name");
  await name.fill("New name");
  await page.route("**/api", (route) =>
    route.request().postDataJSON().op === "profile"
      ? route.fulfill({ status: 503, json: { error: "Private diagnostic" } })
      : route.continue(),
  );
  allowApiFailure(page, "profile", 503);
  await click(page, "Save name");
  const error = page
    .getByRole("alert")
    .filter({ hasText: "Could not save your name." });
  await error.waitFor();
  assert.match(await error.innerText(), /Check your name and try again/);
  assert.doesNotMatch(
    await page.getByRole("dialog").innerText(),
    /Private diagnostic/,
  );
  assert.equal(await name.inputValue(), "New name");
  assert.equal(await btn(page, "Save name").isEnabled(), true);
});

test("a direct guest sees personal device states only and loses the panel on revocation", async (t) => {
  const { page, api, base } = await ownerPage(t);
  const owner = await browserToken(page);
  const { token } = await api(owner, { op: "invite", id: 2, role: 2 });
  const guest = await api("", { op: "join", name: "Guest", token });
  const peer = await anotherDevice(t, page, base + "/#2", guest.token);
  const pending = Promise.withResolvers();
  let requests = 0;
  await peer.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "devices")
      return route.continue();
    if (++requests === 1) {
      await pending.promise;
      return route.fulfill({ json: [] });
    }
    if (requests === 2)
      return route.fulfill({ status: 503, json: { error: "Unavailable" } });
    return route.continue();
  });
  await click(peer, "Settings");
  const nav = peer.getByRole("navigation", { name: "Settings sections" });
  assert.deepEqual(await nav.getByRole("button").allTextContents(), [
    "Account",
    "Devices",
  ]);
  await click(peer, "Devices");
  try {
    await peer.getByText("Loading devices…").waitFor();
  } finally {
    pending.resolve();
  }
  await peer.getByText("No devices or sign-in links to show.").waitFor();
  await click(peer, "Back");
  allowApiFailure(peer, "devices", 503);
  await click(peer, "Devices");
  await peer.getByText("Could not load devices.").waitFor();
  await click(peer, "Retry");
  await peer.getByText(/This device/).waitFor();
  const device = (await api(guest.token, { op: "devices" })).find(
    (d) => d.current,
  );
  allowApiFailure(peer, "state", 401);
  await api(guest.token, { op: "revoke", id: device.id });
  await peer.locator("#gate").waitFor();
  assert.equal(await peer.getByRole("dialog").count(), 0);
  assert.equal(await peer.locator("#modal").textContent(), "");
});

test("phone settings return to the section list without dropping provider edits", async (t) => {
  const { page } = await ownerPage(t);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator("#bar .collapse").click();
  await click(page, "Settings");
  await click(page, "Account");
  await click(page, "Back");
  await click(page, "Providers");
  await click(page, "Add provider");
  const key = page.getByLabel("API key or");
  await key.fill("disposable-value");
  await page.getByLabel("Provider name").fill("demo");
  await page.getByLabel("Model IDs").fill("local");
  await page.getByLabel("Context window").fill("1");
  await click(page, "Save provider");
  assert(
    await page
      .getByLabel("Context window")
      .evaluate((el) => !el.validity.valid),
  );
  await click(page, "Back");
  await click(page, "Keep editing");
  assert.equal(await key.inputValue(), "disposable-value");
  assert.equal(await page.getByRole("dialog").count(), 1);
  await click(page, "Back");
  await click(page, "Discard");
  await page
    .getByRole("dialog")
    .getByText("localtest/test-model", { exact: true })
    .last()
    .waitFor();
  assert.equal(await key.count(), 0);
  await click(page, "Back");
  await click(page, "Account");
  const dialog = page.getByRole("dialog");
  assert(
    await dialog.evaluate(
      (e) =>
        e.scrollWidth <= e.clientWidth &&
        e.querySelector("form").scrollWidth <=
          e.querySelector("form").clientWidth,
    ),
  );
});

test("project settings edit scoped checks and show their effective source", async (t) => {
  const { page, api, folder } = await ownerPage(t);
  const token = await browserToken(page);
  await api(token, { op: "defaults", id: 2, folder, flag: true });
  await click(page, "Workspace options");
  await click(page.locator("#chooser"), "Settings");
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Project checks", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Add check" }).click();
  const repeat = dialog.getByRole("checkbox", {
    name: "Offer repeat approval for this test",
  });
  assert.equal(await repeat.isDisabled(), true);
  await dialog.getByLabel("Command").fill("node --test item.test.mjs");
  await repeat.check();
  await dialog.getByLabel("Command").fill("npm test");
  assert.equal(await repeat.isChecked(), false);
  await dialog.getByLabel("Path prefix").fill("tests");
  await click(page, "Save settings");
  await dialog.waitFor({ state: "hidden" });
  const share = await api(token, { op: "share", id: 2 });
  assert.deepEqual(share.checks, [
    {
      command: "npm test",
      directory: "",
      prefix: "tests",
      kind: "test",
      repeatable: false,
    },
  ]);
  assert.equal(share.checksActive, true);
  assert.equal(share.effectiveChecks.length, 1);
  assert.equal(share.effectiveChecks[0].source, "configured");
  await click(page, "Workspace options");
  await click(page.locator("#chooser"), "Settings");
  await dialog.getByText("Effective checks", { exact: true }).waitFor();
  assert.match(await dialog.innerText(), /npm test.*Source: configured/is);
  assert.match(await dialog.innerText(), /Path prefix: tests/is);
  await dialog.getByLabel("Path prefix").fill("../outside");
  allowApiFailure(page, "checks", 400);
  await click(page, "Save settings");
  await dialog
    .getByRole("alert")
    .filter({ hasText: /project-relative/ })
    .waitFor();
  assert.equal(
    (await api(token, { op: "share", id: 2 })).checks[0].prefix,
    "tests",
  );
});

test("workspace settings distinguish the server default and an item override", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  await click(page, "Settings");
  await click(page, "Workspace defaults");
  const model = page.getByLabel("Default model");
  await model.waitFor();
  const dialog = page.getByRole("dialog");
  assert.match(
    await dialog.innerText(),
    /Server default.*Test model.*localtest\/test-model/is,
  );
  await click(page, "Agent");
  await page.getByLabel("Instructions").fill("Workspace instructions");
  await click(page, "Save settings");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(
    (await api(token, { op: "share", id: 1 })).instructions,
    "Workspace instructions",
  );
  await click(page, "Workspace options");
  await click(page.locator("#chooser"), "Settings");
  await model.waitFor();
  assert.match(await dialog.innerText(), /Inherited.*localtest\/test-model/is);
  await model.selectOption("localtest/test-model");
  assert.match(await dialog.innerText(), /Override.*localtest\/test-model/is);
  await click(page, "Save settings");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(
    (await api(token, { op: "share", id: 2 })).model,
    "localtest/test-model",
  );
  await click(page, "Settings");
  await click(page, "Coding tools");
  await page.getByLabel("Run Bash commands").waitFor();
  assert.match(await dialog.innerText(), /Bash.*outside the project/s);
});

test("run limits inherit into sessions and show a denied first dispatch", async (t) => {
  const { page, requests } = await ownerPage(t);
  await click(page, "Settings");
  await click(page, "Run limits");
  await page.getByLabel("Maximum requests").fill("2");
  await page.getByLabel("Active minutes").fill("5");
  await page.getByLabel("Token threshold").fill("1");
  await click(page, "Save limits");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await click(page, "Workspace options");
  await click(page.locator("#chooser"), "Run limits");
  await page.getByLabel("Maximum requests").waitFor();
  assert.match(
    await page.getByRole("dialog").innerText(),
    /Inherited.*2 requests.*5 active minutes.*1 token/,
  );
  await page.keyboard.press("Escape");
  await page.locator("#prompt").fill("Too large");
  await click(page, "Send");
  await page
    .getByText(/next request would exceed/)
    .first()
    .waitFor();
  assert.equal(requests.length, 0);
  await page.locator('#actions [data-act="model"]').click();
  const menu = page.getByRole("menu");
  await menu.getByText(/Estimated input/).waitFor();
  const usage = await menu.innerText();
  assert.match(usage, /0 of 2 requests/);
  assert.match(usage, /1-token stopping threshold/);
  assert.match(usage, /Estimated input/);
});
