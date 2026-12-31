import { test } from "node:test";
import assert from "node:assert/strict";
import {
  btn,
  click,
  readingPage,
  ownerPage,
  browserToken,
  allowApiFailure,
} from "./helpers.mjs";

test("copy feedback stays on the action and each success renews its lifetime", async (t) => {
  const { page } = await readingPage(
    t,
    undefined,
    "~~~text\nSample result\n~~~",
  );
  const button = btn(page, "Copy code");
  const feedback = button.getByText("Copied", { exact: true });
  const geometry = () =>
    button.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [
        x,
        y,
        width,
        height,
        document.querySelector("#transcript").scrollTop,
      ];
    });
  await button.focus();
  const before = await geometry();
  await page.clock.install();
  await button.press("Enter");
  await feedback.waitFor();
  assert.equal(await page.locator("#toast").isVisible(), false);
  assert.deepEqual(await geometry(), before);
  assert.ok(await button.evaluate((el) => document.activeElement === el));
  await page.clock.fastForward(1100);
  await button.press("Enter");
  await page.clock.fastForward(600);
  assert.ok(await feedback.isVisible());
  await page.clock.fastForward(900);
  assert.equal(await feedback.isVisible(), false);
  assert.deepEqual(await geometry(), before);
});

test("a denied retry replaces success with selectable text and ignores an earlier pending write", async (t) => {
  const { page } = await readingPage(
    t,
    undefined,
    "~~~text\nSample result\n~~~",
  );
  const button = btn(page, "Copy code");
  await button.press("Enter");
  await page.getByText("Copied", { exact: true }).waitFor();
  await page.evaluate(() => {
    navigator.clipboard.writeText = () =>
      new Promise((resolve) => {
        window.finishCopy = resolve;
      });
  });
  await button.press("Enter");
  await page.waitForFunction(() => window.finishCopy);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("Denied");
    };
  });
  await button.press("Enter");
  const dialog = page.getByRole("dialog");
  const field = dialog.getByRole("textbox");
  await field.waitFor();
  await page.evaluate(() => window.finishCopy());
  assert.equal(await page.getByText("Copied", { exact: true }).count(), 0);
  assert.ok(
    await field.evaluate(
      (el) =>
        el.readOnly &&
        el.selectionStart === 0 &&
        el.selectionEnd === el.value.length,
    ),
  );
  assert.equal(await field.inputValue(), "Sample result");
  await page.keyboard.press("Escape");
  assert.ok(await button.evaluate((el) => document.activeElement === el));
});

test("navigation retires local feedback and a late clipboard rejection", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  await api(token, {
    op: "message",
    kind: "session",
    id: 2,
    text: "First post",
    requestId: "first",
  });
  await click(page, "First post");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => {} },
    });
  });
  const button = btn(page, "Copy message");
  await button.press("Enter");
  await page.getByText("Copied", { exact: true }).waitFor();
  await page.evaluate(() => {
    navigator.clipboard.writeText = () =>
      new Promise((_, reject) => {
        window.denyCopy = reject;
      });
  });
  await button.press("Enter");
  await page.waitForFunction(() => window.denyCopy);
  await click(page, "Welcome");
  await btn(page, "Edit").waitFor();
  await page.evaluate(() => window.denyCopy(new Error("Denied")));
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await page.getByText("Copied", { exact: true }).count(), 0);
});

test("reversing a menu keeps a single focus owner and changing the motion preference settles it", async (t) => {
  const { page } = await ownerPage(t);
  const trigger = btn(page, "Item options");
  const menu = page.getByRole("menu");
  await trigger.press("Enter");
  await menu.waitFor();
  const duration = () =>
    menu.evaluate(
      (el) => getComputedStyle(el).transitionDuration.split(",")[0],
    );
  assert.equal(await duration(), "0.14s");
  await page.keyboard.press("Escape");
  assert.ok(await trigger.evaluate((el) => document.activeElement === el));
  await trigger.press("Enter");
  await menu.waitFor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await duration(), "0s");
  assert.ok(
    await menu.evaluate(
      (el) =>
        el.contains(document.activeElement) && el.getAnimations().length === 0,
    ),
  );
  await page.keyboard.press("Escape");
  assert.ok(await trigger.evaluate((el) => document.activeElement === el));
  assert.equal(await page.getByRole("menu").count(), 0);
});

test("only a live working-to-finished transition animates the selected activity mark", async (t) => {
  const { page, update, original } = await readingPage(t);
  const badge = page.locator("#bar .activity");
  await page.evaluate(() => {
    window.completions = [];
    document.addEventListener("animationstart", (e) => {
      if (e.target.closest("#bar .activity"))
        window.completions.push(e.elapsedTime);
    });
  });
  const running = original.rows.map((row) =>
    row.id === original.selected ? { ...row, running: true } : row,
  );
  const events = original.events.filter((e) => e.kind !== "assistant");
  await update({
    rows: running,
    events,
    live: { ...original.live, turn: "one", partial: "Writing" },
  });
  await update({
    live: { ...original.live, turn: "one", partial: "Writing more" },
  });
  assert.equal(await badge.innerText(), "Working");
  await update({
    rows: original.rows,
    events: original.events,
    live: original.live,
  });
  assert.equal(await badge.innerText(), "Finished");
  await page.setViewportSize({ width: 810, height: 620 });
  await update({});
  assert.deepEqual(await page.evaluate(() => window.completions), [0]);
  await update({
    rows: running,
    events,
    live: { ...original.live, turn: "interrupted" },
  });
  const outage = async (route) => {
    if (route.request().postDataJSON().op !== "state") return route.continue();
    allowApiFailure(page, "state", 503);
    await route.fulfill({ status: 503, json: { error: "Offline" } });
  };
  await page.route("**/api", outage);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.locator("#app.offline").waitFor();
  await page.unroute("**/api", outage);
  await update({
    rows: original.rows,
    events: original.events,
    live: original.live,
  });
  assert.equal(await badge.innerText(), "Finished");
  assert.deepEqual(await page.evaluate(() => window.completions), [0]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await update({
    rows: running,
    events,
    live: { ...original.live, turn: "two" },
  });
  await update({
    rows: original.rows,
    events: original.events,
    live: original.live,
  });
  assert.equal(await badge.innerText(), "Finished");
  assert.deepEqual(await page.evaluate(() => window.completions), [0]);
});

test("a denied link copy keeps the link selected and the explanation available", async (t) => {
  const { page } = await ownerPage(t);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => {} },
    });
  });
  await click(page, "Settings");
  await click(page, "Devices");
  await click(page, "Sign in on another device");
  const button = btn(page, "Copy link");
  const field = page.getByLabel("Device sign-in link");
  const before = await button.boundingBox();
  await button.press("Enter");
  await page.getByText("Copied", { exact: true }).waitFor();
  assert.deepEqual(await button.boundingBox(), before);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("Denied");
    };
  });
  await button.press("Enter");
  const error = page.getByRole("alert");
  await error.waitFor();
  await page.clock.install();
  await page.clock.fastForward(5000);
  assert.match(await error.innerText(), /Copy the selected link manually/);
  assert.equal(await page.getByText("Copied", { exact: true }).count(), 0);
  assert.ok(
    await field.evaluate(
      (el) =>
        el === document.activeElement &&
        el.selectionStart === 0 &&
        el.selectionEnd === el.value.length,
    ),
  );
});
