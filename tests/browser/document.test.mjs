import { test } from "node:test";
import assert from "node:assert/strict";
import {
  btn,
  click,
  saveDocument,
  ownerPage,
  browserToken,
  anotherDevice,
  allowApiFailure,
  apiResponse,
} from "./helpers.mjs";

test("the local preview keeps source selection and never sends the draft", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "document",
    name: "Preview fixture",
  });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(page.url().split("#")[0] + "#" + id);
  await click(page, "Edit");
  const source = page.getByLabel("Edit document");
  const requests = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api")) requests.push(r.postDataJSON());
  });
  const draft =
    "# Private notes\n\n**Important**\n\n<img src=x onerror=alert(1)>\n\n[Bad](javascript:alert(1))";
  await source.fill(draft);
  await source.evaluate((el) => el.setSelectionRange(2, 9));
  await page.getByRole("tab", { name: "Preview" }).press("Enter");
  const preview = page.getByRole("region", { name: "Draft preview" });
  await preview.getByRole("heading", { name: "Private notes" }).waitFor();
  assert.equal(await preview.locator("strong").textContent(), "Important");
  assert.match(await preview.innerText(), /<img src=x/);
  assert.match(await preview.innerText(), /javascript:alert/);
  assert.equal(await preview.locator("a,img,script").count(), 0);
  assert.equal(
    requests.filter(
      (r) => r.op === "edit" || JSON.stringify(r).includes("Private notes"),
    ).length,
    0,
  );
  await page.getByRole("tab", { name: "Edit" }).press("Enter");
  assert.equal(await source.inputValue(), draft);
  assert.deepEqual(
    await source.evaluate((el) => [el.selectionStart, el.selectionEnd]),
    [2, 9],
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await source.evaluate((el) => el.setSelectionRange(15, 15));
  await source.pressSequentially(" revised");
  await preview
    .getByRole("heading", { name: "Private notes revised" })
    .waitFor();
  assert(await source.isVisible());
  assert.equal(
    requests.filter(
      (r) => r.op === "edit" || JSON.stringify(r).includes("Private notes"),
    ).length,
    0,
  );
});

test("two browsers compare exact draft and shared text before adopting a new base", async (t) => {
  const { page, api, base } = await ownerPage(t);
  const token = await browserToken(page);
  const login = await api("", {
    op: "join",
    kind: "login",
    token: (await api(token, { op: "pair", subject: 1 })).token,
  });
  const peer = await anotherDevice(t, page, base + "/#3", login.token);
  await click(page, "Welcome");
  await click(page, "Edit");
  await click(peer, "Edit");
  const source = page.getByLabel("Edit document");
  const draft = "Local text\n\n# Section\n";
  await source.fill(draft);
  await peer.getByLabel("Edit document").fill("Remote text\n\n**Shared**");
  await saveDocument(peer);
  await peer.getByText("Remote text", { exact: true }).waitFor();
  await page.getByText(/Newer revision/).waitFor();
  allowApiFailure(page, "edit", 409);
  await click(page, "Save");
  await page.getByRole("tab", { name: "Shared v2" }).waitFor();
  assert.equal(await source.inputValue(), draft);
  assert.equal(
    await page.getByLabel("Shared v2", { exact: true }).inputValue(),
    "Remote text\n\n**Shared**",
  );
  await click(page, "Use the shared version");
  await click(page, "Keep editing");
  assert.equal(await source.inputValue(), draft);
  await click(page, "Continue editing my draft");
  assert.equal(await source.inputValue(), draft);
  assert.equal(
    (await api(token, { op: "history", id: 3 })).versions.at(-1).version,
    2,
  );
  await saveDocument(page);
  await page.getByRole("heading", { name: "Section" }).waitFor();
  assert.equal(
    (await api(token, { op: "history", id: 3 })).versions.at(-1).version,
    3,
  );
  await click(page, "Version history");
  await page.getByRole("button", { name: /Revision 2 ·/ }).click();
  assert.equal(
    await page.getByLabel("Previous version").inputValue(),
    "Remote text\n\n**Shared**",
  );
  await click(page, "Restore as new revision");
  await page.getByText("Remote text", { exact: true }).waitFor();
  assert.equal(
    (await api(token, { op: "history", id: 3 })).versions.at(-1).version,
    4,
  );
});

test("a delayed history response cannot replace a different document", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  await api(token, {
    op: "create",
    id: 2,
    kind: "document",
    name: "Other notes",
  });
  await click(page, "Welcome");
  const gate = Promise.withResolvers();
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "history")
      return route.continue();
    const response = await route.fetch();
    await gate.promise;
    await route.fulfill({ response });
  });
  const received = apiResponse(page, "history");
  const pending = page.waitForRequest(
    (r) => r.url().endsWith("/api") && r.postDataJSON().op === "history",
  );
  await click(page, "Version history");
  await pending;
  try {
    await click(page, "Other notes");
    await page.getByText("This document is empty.").waitFor();
  } finally {
    gate.resolve();
  }
  await received;
  assert.equal(
    await page.getByRole("region", { name: "Version history" }).count(),
    0,
  );
  assert.equal(await btn(page, "Restore as new revision").count(), 0);
  await click(page, "Edit");
  assert.equal(await page.getByLabel("Edit document").inputValue(), "");
});

test("an archive disables a reviewed restore and leaves the unsaved draft intact", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  await api(token, { op: "edit", id: 3, version: 1, text: "Previously saved" });
  await click(page, "Welcome");
  await click(page, "Edit");
  const source = page.getByLabel("Edit document");
  await source.fill("Keep these notes");
  await click(page, "Version history");
  await page.getByRole("button", { name: /Revision 1 ·/ }).click();
  await click(page, "Restore as new revision");
  await click(page, "Keep editing");
  assert.equal(await source.inputValue(), "Keep these notes");
  await api(token, { op: "archive", id: 3, flag: true });
  await page.locator("#editor[readonly]").waitFor();
  assert.equal(await btn(page, "Restore as new revision").count(), 0);
  assert(await btn(page, "Save").isDisabled());
  assert.equal(await source.inputValue(), "Keep these notes");
  assert.equal(
    (await api(token, { op: "history", id: 3 })).versions.at(-1).version,
    2,
  );
});

test("switching preview preserves native undo for typed text", async (t) => {
  const { page } = await ownerPage(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#bar .collapse").click();
  await click(page, "Welcome");
  await click(page, "Edit");
  const source = page.getByLabel("Edit document");
  const original = await source.inputValue();
  await source.pressSequentially("X");
  assert.notEqual(await source.inputValue(), original);
  await page.getByRole("tab", { name: "Preview" }).press("Enter");
  await page.getByRole("tab", { name: "Edit" }).press("Enter");
  await source.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  assert.equal(await source.inputValue(), original);
});
