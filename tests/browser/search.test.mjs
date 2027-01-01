import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import {
  agent,
  allowApiFailure,
  setup,
  browserName,
  btn,
  click,
  newPage,
  snap,
  ownerPage,
  browserToken,
} from "./helpers.mjs";

test("the empty tray follows only a completed search with no hits", async (t) => {
  const { page } = await ownerPage(t);
  await page.keyboard.press("Control+k");
  const query = page.locator("#query");
  const scene = page.locator("#modal .scene");
  await query.fill("absent");
  await page.getByText(/No results/).waitFor();
  await scene.waitFor();
  assert.equal(await scene.getAttribute("aria-hidden"), "true");
  assert.ok(await query.evaluate((el) => document.activeElement === el));
  await query.fill("Welcome");
  await page.getByText("Searching…").waitFor();
  assert.ok(await scene.isHidden());
  await page.getByRole("option", { selected: true }).waitFor();
  assert.ok(await scene.isHidden());
  allowApiFailure(page, "search", 400);
  await query.fill("x".repeat(300));
  await page
    .locator("#searchHint")
    .getByText(/long|256/i)
    .waitFor();
  assert.ok(await scene.isHidden());
});

test("search keeps drafts safe and opens only the selected current result", async (t) => {
  const { base, link } = await setup(t);
  const p = await newPage(t, {
    viewport: { width: 1024, height: 768 },
  });
  p.setDefaultTimeout(6500);
  await p.goto(base + "/#owner=" + link);
  const prompt = p.locator("#prompt");
  await prompt.fill("Keep this draft");
  assert.equal(p.url(), base + "/#2");
  assert.equal(await p.title(), "Workspace · Bloodwaffle");
  await p.keyboard.press("Control+k");
  const query = p.getByRole("combobox", { name: "Search", exact: true });
  const selected = p.getByRole("option", { selected: true });
  await selected.waitFor();
  assert(await query.evaluate((el) => document.activeElement === el));
  await p.keyboard.press("ArrowUp");
  assert.match(await selected.innerText(), /Welcome/);
  await snap(p, "search");
  assert.equal(
    await query.getAttribute("aria-activedescendant"),
    await selected.getAttribute("id"),
  );
  await p.keyboard.press("ArrowDown");
  assert.doesNotMatch(await selected.innerText(), /Welcome/);
  await p.keyboard.press("Escape");
  assert(await prompt.evaluate((el) => document.activeElement === el));
  assert.equal(await prompt.inputValue(), "Keep this draft");

  await p.getByRole("button", { name: "Settings", exact: true }).click();
  const name = p.getByLabel("Display name");
  await name.fill("Unsaved");
  await p.keyboard.press("Control+k");
  assert.equal(await name.inputValue(), "Unsaved");
  await p.keyboard.press("Escape");
  await click(p, "Discard");
  // The discard dialog resolves before Settings has closed. Wait for both
  // before resizing and sending the next workspace shortcut.
  await p.locator("#modal").waitFor({ state: "hidden" });
  assert.equal(await prompt.inputValue(), "Keep this draft");

  await p.setViewportSize({ width: 360, height: 690 });
  await p.keyboard.press("Meta+k");
  await selected.waitFor();
  const delay = Promise.withResolvers();
  await p.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "search" && body.text === "no-match") await delay.promise;
    await route.continue();
  });
  try {
    const pending = p.waitForRequest(
      (r) => r.url() === base + "/api" && r.postDataJSON()?.text === "no-match",
    );
    await query.fill("no-match");
    await pending;
    await query.press("Enter");
    assert.equal(await selected.count(), 0);
  } finally {
    delay.resolve();
  }
  await p.getByText(/No results/).waitFor();
  await query.fill("Welcome");
  await query.press("Enter");
  await p.locator("#document h2").waitFor();
});

test("workspace search separates places and messages, highlights literal matches and rejects stale results", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const post = async (op, options) => api(token, { op, ...options });
  const label = "Guide <b> & notes";
  for (const name of ["Design reviews", "Distribution"]) {
    const { id } = await post("create", { id: 1, kind: "project", name });
    await post("message", {
      id,
      kind: "session",
      requestId: crypto.randomUUID(),
      text: label,
    });
  }
  await page.getByText("Design reviews", { exact: true }).first().waitFor();
  await page.getByText("Distribution", { exact: true }).first().waitFor();
  await click(page, "Search");
  const query = page.locator("#query");
  const results = page.locator("#results");
  const delay = Promise.withResolvers();
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "search" && body.text === "Welcome") await delay.promise;
    await route.continue();
  });
  const first = page.waitForRequest(
    (r) => r.url().endsWith("/api") && r.postDataJSON().text === "Welcome",
  );
  try {
    await query.fill("Welcome");
    await first;
    await query.fill("<b>");
    await results.locator('[role="option"]').nth(3).waitFor();
    assert.equal(await results.locator("b").count(), 0);
    assert.ok((await results.locator("mark").count()) >= 4);
    const places = results.getByRole("group", { name: "Places" });
    assert.equal(await places.getByRole("option").count(), 2);
    assert.match(await places.innerText(), /Design reviews/);
    assert.match(await places.innerText(), /Distribution/);
  } finally {
    delay.resolve();
  }
  await click(page, "Messages");
  await results
    .getByRole("group", { name: "Messages" })
    .getByRole("option")
    .nth(1)
    .waitFor();
  assert.equal(await results.getByRole("option").count(), 2);
  assert.doesNotMatch(await results.innerText(), /Welcome/);
  await query.press("ArrowDown");
  await query.press("Enter");
  await page
    .locator("#transcript .body")
    .getByText(label, { exact: true })
    .waitFor();
});

test("search keeps the input and current result in view at double text size", async (t) => {
  const { page } = await ownerPage(t);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addStyleTag({ content: ":root { font-size: 200% }" });
  await page.keyboard.press("Control+k");
  const query = page.locator("#query");
  await query.fill(">");
  await query.press("ArrowUp");
  const selected = page.getByRole("option", { selected: true });
  await selected.waitFor();
  for (const element of [query, selected]) {
    const box = await element.boundingBox();
    assert.ok(box.y >= -1 && box.y + box.height <= 569, JSON.stringify(box));
  }
  await query.fill("");
  await query.press("ArrowUp");
  assert.ok(await query.evaluate((el) => el.getBoundingClientRect().top >= 0));
  assert.ok(
    await selected.evaluate(
      (el) => el.getBoundingClientRect().bottom <= innerHeight + 1,
    ),
  );
  assert.equal(
    await page
      .locator("#modal")
      .evaluate((el) => el.scrollWidth - el.clientWidth),
    0,
  );
  await page.emulateMedia({ forcedColors: "active" });
  if (
    await page.evaluate(() => matchMedia("(forced-colors: active)").matches)
  ) {
    await query.fill("Welcome");
    await selected.waitFor();
    await query.press("ArrowUp");
    const active = await selected.boundingBox();
    const results = await page.locator("#results").boundingBox();
    assert.ok(
      active.y >= results.y - 1 &&
        active.y + active.height <= results.y + results.height + 1,
      JSON.stringify({ active, results }),
    );
    assert.equal(
      await selected.evaluate((el) => getComputedStyle(el).outlineStyle),
      "solid",
    );
  }
  await page.emulateMedia({ forcedColors: "none" });
  await query.fill("");
  await page.setViewportSize({ width: 568, height: 320 });
  await query.fill("Welcome");
  await selected.waitFor();
  await query.press("ArrowUp");
  const bounds = await selected.boundingBox();
  const list = await page.locator("#results").boundingBox();
  assert.ok(
    bounds.y >= list.y - 1 &&
      bounds.y + bounds.height <= Math.min(320, list.y + list.height) + 1,
    JSON.stringify({ bounds, list }),
  );
  assert.ok(await query.evaluate((el) => el.getBoundingClientRect().top >= 0));
});

test("the model picker searches providers and blocks unsupported inherited thinking", async (t) => {
  const { page, dir, api, requests } = await ownerPage(t, { reasoning: true });
  const token = await browserToken(page);
  const path = join(dir, "models.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.providers.alternate = {
    ...config.providers.localtest,
    models: Array.from({ length: 32 }, (_, i) => ({ id: "plain-" + i })),
  };
  await writeFile(path, JSON.stringify(config));
  await api(token, { op: "defaults", id: 2, thinking: "high" });
  await btn(page, "high").waitFor();
  await page.locator("#prompt").fill("Check this");
  await page.setViewportSize({ width: 320, height: 568 });
  await click(page, "Ask agent");
  await click(page.getByRole("menu"), "Model · localtest/test-model");
  const menu = page.getByRole("menu", { name: "Choose a model" });
  const search = menu.getByRole("searchbox", { name: "Search models" });
  await search.fill("unknown");
  await menu.getByText("No matching models").waitFor();
  await search.fill("plain-31");
  assert.equal(await menu.getByRole("menuitemradio").count(), 1);
  await menu.getByText("alternate", { exact: true }).waitFor();
  await search.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.getByText(/does not support high/i).waitFor();
  assert.equal(await btn(page, "Send").isDisabled(), true);
  await page.locator("#prompt").press("Enter");
  assert.equal(requests.length, 0);
  await click(page, "Ask agent");
  await click(page.getByRole("menu"), "Thinking · high");
  await click(page.getByRole("menu"), "Provider default");
  assert.equal(await btn(page, "Send").isDisabled(), false);
  assert.equal(await page.locator("#prompt").inputValue(), "Check this");
});

test("the keyboard skip path stays short with two or 200 messages and reaches links and message actions", async (t) => {
  const { base, token, call, done } = await agent(t, {
    respond: () => ({
      text: "# Notes\n\n[Read more](https://example.org/notes)",
    }),
  });
  const { id } = await call("prompt", { id: 2, text: "Collect the notes" });
  const snapshot = await done(id);
  for (const count of [2, 200]) {
    const page = await newPage(t);
    page.setDefaultTimeout(6500);
    await page.addInitScript(
      (tok) => localStorage.setItem("bloodwaffle.auth", tok),
      token,
    );
    await page.route("**/api", async (route) => {
      const request = route.request().postDataJSON();
      if (request.op !== "state") return route.continue();
      if (request.after) return route.fulfill({ status: 204 });
      const events = Array.from({ length: count }, (_, i) => ({
        ...snapshot.events[i % 2],
        id: i + 1,
      }));
      return route.fulfill({ json: { ...snapshot, events } });
    });
    await page.goto(base + "/#" + id);
    const transcript = page.locator("#transcript");
    await transcript
      .locator("[data-event]")
      .nth(count - 1)
      .waitFor();
    assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
    const skip = btn(page, "Skip to navigation");
    await skip.focus();
    const tab =
      browserName === "webkit" && process.platform === "darwin"
        ? "Alt+Tab"
        : "Tab";
    await page.keyboard.press(tab);
    assert.ok(
      await btn(page, "Skip to content").evaluate(
        (el) => el === document.activeElement,
      ),
    );
    await page.keyboard.press(tab);
    await page.keyboard.press("Enter");
    assert.ok(
      await page
        .locator("#prompt")
        .evaluate((el) => el === document.activeElement),
    );
    await btn(page, "Skip to content").press("Enter");
    assert.ok(await transcript.evaluate((el) => el === document.activeElement));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Home");
    const copy = transcript.locator("[data-act=copy-event]");
    assert.ok(
      await copy.first().evaluate((el) => el === document.activeElement),
    );
    await page.keyboard.press("ArrowDown");
    assert.ok(
      await copy.nth(1).evaluate((el) => el === document.activeElement),
    );
    await page.keyboard.press(tab);
    assert.ok(
      await transcript
        .locator("a")
        .first()
        .evaluate((el) => el === document.activeElement),
    );
    await page.keyboard.press("Escape");
    assert.ok(await transcript.evaluate((el) => el === document.activeElement));
    assert.equal(
      await copy.evaluateAll(
        (rows) => rows.filter((el) => el.tabIndex === 0).length,
      ),
      1,
    );
    await page.close();
  }
});

test("the chooser stays anchored and preserves drafts on dismissal", async (t) => {
  const { page, requests } = await ownerPage(t);
  const trigger = page.locator('#actions [data-act="model"]');
  const menu = page.getByRole("menu", { name: "Choose a model" });
  await page.locator("#prompt").fill("Keep this draft");
  await trigger.press("Enter");
  await menu.getByRole("menuitemradio", { checked: true }).waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  assert.equal(
    await trigger.getAttribute("aria-controls"),
    await menu.getAttribute("id"),
  );
  const fullyVisible = () =>
    menu.evaluate((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return (
        left >= 8 &&
        top >= 8 &&
        right <= innerWidth - 8 &&
        bottom <= innerHeight - 8
      );
    });
  assert(await fullyVisible());
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  assert.equal(
    await page.evaluate(() => document.activeElement.textContent),
    "Default model",
  );
  await page.keyboard.press("End");
  assert.equal(
    await page.evaluate(() => document.activeElement.textContent),
    "Model providers",
  );
  await page.keyboard.press("Escape");
  assert(await trigger.evaluate((el) => el === document.activeElement));
  await trigger.press("Enter");
  await menu.getByRole("menuitemradio").first().waitFor();
  await page.mouse.click(10, 10);
  await menu.waitFor({ state: "hidden" });
  assert(await trigger.evaluate((el) => el === document.activeElement));
  assert.equal(await page.locator("#prompt").inputValue(), "Keep this draft");
  assert.equal(requests.length, 0);
  await trigger.press("Enter");
  await menu.getByRole("menuitemradio").first().waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await btn(page, "localtest/test-model").waitFor();
  assert.equal(requests.length, 0);
});

test("the chooser wraps long names and stays reachable across keyboard-sized viewports", async (t) => {
  const { base, link, dir } = await setup(t);
  const page = await newPage(t, {
    viewport: { width: 820, height: 768 },
    hasTouch: true,
  });
  page.setDefaultTimeout(6500);
  await page.goto(base + "/#owner=" + link);
  const trigger = page.locator('#actions [data-act="model"]');
  await trigger.waitFor();
  const path = join(dir, "models.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  const name = "long-" + "model".repeat(12);
  config.providers.localtest.models[0].id = name;
  config.defaultModel = "localtest/" + name;
  await writeFile(path, JSON.stringify(config));
  await trigger.tap();
  const menu = page.getByRole("menu", { name: "Choose a model" });
  await menu.getByRole("menuitemradio").first().waitFor();
  const option = menu.getByRole("menuitemradio", { name: "localtest/" + name });
  await option.waitFor();
  for (const viewport of [
    { width: 390, height: 320 },
    { width: 320, height: 255 },
  ]) {
    await page.setViewportSize(viewport);
    await page.waitForFunction(() => {
      const el = document.getElementById("chooser");
      const { top, left, bottom, right } = el.getBoundingClientRect();
      return (
        top >= 7 &&
        left >= 7 &&
        bottom <= innerHeight - 7 &&
        right <= innerWidth - 7 &&
        el.scrollWidth <= el.clientWidth
      );
    });
    assert((await option.boundingBox()).height >= 44);
  }
  await option.tap();
  assert.equal(await menu.count(), 0);
  assert.equal(await page.locator("#prompt").inputValue(), "");
});

test("row shortcuts and context clicks open the same chooser and return focus", async (t) => {
  const { page } = await ownerPage(t);
  const row = btn(page, "Welcome");
  const menu = page.getByRole("menu", { name: "Welcome" });
  for (const open of [
    () => row.press("Shift+F10"),
    () => row.click({ button: "right" }),
    () => btn(page, "Welcome options").click(),
  ]) {
    await open();
    await menu.getByRole("menuitem", { name: "Rename" }).waitFor();
    await page.keyboard.press("Escape");
    assert(
      await btn(page, "Welcome options").evaluate(
        (el) => el === document.activeElement,
      ),
    );
  }
  await page.locator("#prompt").click({ button: "right" });
  assert.equal(await menu.count(), 0);
});

test("a superseded item menu cannot act on a newly archived row", async (t) => {
  const { page, api } = await ownerPage(t);
  await click(page, "Welcome options");
  await btn(page, "Rename").waitFor();
  await api(await browserToken(page), { op: "archive", id: 3, flag: true });
  await page
    .locator('#tree [data-id="3"]')
    .first()
    .waitFor({ state: "detached" });
  await page.getByText("This item has changed. Reopen its options.").waitFor();
  assert.equal(await btn(page, "Rename").count(), 0);
  assert(
    await btn(page, "Hide sidebar").evaluate(
      (el) => el === document.activeElement,
    ),
  );
  assert.equal(await page.getByRole("dialog").count(), 0);
});

test("the navigator reveals a deep path on navigation and respects manual disclosure on refresh", async (t) => {
  const { page, api, base } = await ownerPage(t);
  const token = await browserToken(page);
  let parent = 2;
  for (let n = 1; n <= 10; n++)
    parent = (
      await api(token, {
        op: "create",
        id: parent,
        kind: "project",
        name: "Level " + n,
      })
    ).id;
  const deep = (
    await api(token, {
      op: "create",
      id: parent,
      kind: "session",
      name: "Duplicate",
    })
  ).id;
  const other = (
    await api(token, {
      op: "create",
      id: 2,
      kind: "session",
      name: "Duplicate",
    })
  ).id;
  const row = (id) =>
    page.locator('#tree [data-act="open"][data-id="' + id + '"]');
  await row(deep).waitFor();
  await row(deep).click();
  await page.waitForURL(base + "/#" + deep);
  assert.match(
    await row(deep).getAttribute("title"),
    /Level 1.*Level 10.*Duplicate/,
  );
  assert.match(
    await page.locator("#currentPlace").getAttribute("title"),
    /Level 1.*Level 10.*Duplicate/,
  );
  assert.notEqual(
    await row(deep).getAttribute("title"),
    await row(other).getAttribute("title"),
  );
  assert.equal(
    await row(deep).evaluate((el) =>
      el.closest(".branch").style.getPropertyValue("--level"),
    ),
    "3",
  );
  await row(parent).press("ArrowLeft");
  await row(deep).waitFor({ state: "hidden" });
  await api(token, { op: "message", id: other, text: "Refresh" });
  await click(page, "Recent");
  await row(other).waitFor();
  await click(page, "Recent");
  assert.equal(await row(deep).count(), 0);
  await row(parent).press("ArrowRight");
  await row(deep).waitFor();
  await row(parent).press("ArrowRight");
  assert(await row(deep).evaluate((el) => el === document.activeElement));
  await row(deep).press("ArrowLeft");
  assert(await row(parent).evaluate((el) => el === document.activeElement));
  await row(other).click();
  await page.waitForURL(base + "/#" + other);
  await row(parent).press("ArrowLeft");
  await page.goBack();
  await row(deep).waitFor();
  assert.equal(await row(deep).getAttribute("aria-current"), "page");
});

test("sidebar refresh retains keyboard focus on the same action", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  await btn(page, "Welcome options").focus();
  await api(token, {
    op: "create",
    id: 2,
    kind: "document",
    name: "A new sibling",
  });
  await btn(page, "A new sibling").waitFor();
  assert(
    await btn(page, "Welcome options").evaluate(
      (el) => document.activeElement === el,
    ),
  );
  await page.keyboard.press("Enter");
  await page.getByRole("menu", { name: "Welcome" }).waitFor();
});

test("keyboard help opens from the workspace and command search and returns to the opener", async (t) => {
  const { page } = await ownerPage(t);
  const help = btn(page, "Keyboard shortcuts");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await help.press("Enter");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(await help.evaluate((el) => el === document.activeElement));

  const prompt = page.locator("#prompt");
  await prompt.fill("My draft");
  await prompt.press("Control+k");
  const query = page.locator("#query");
  await query.fill(">keyboard");
  await page.getByRole("option", { name: "Keyboard shortcuts" }).waitFor();
  await query.press("Enter");
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /Search.*(?:Ctrl |⌘)K/s);
  assert.match(await dialog.innerText(), /Send.*Enter/s);
  assert.match(await dialog.innerText(), /Terminal.*F6/is);
  await click(dialog, "Close");
  assert(await prompt.evaluate((el) => el === document.activeElement));
  assert.equal(await prompt.inputValue(), "My draft");
});

test("keyboard help preserves literal action names on open and refresh", async (t) => {
  const { page } = await ownerPage(t);
  const send = page.locator("#sendActions [type=submit]");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  const setLabel = (label) =>
    send.evaluate(
      (button, text) => button.setAttribute("aria-label", text),
      label,
    );
  const readLabel = async (prefix) => {
    const term = help.locator("dt").filter({ hasText: prefix });
    await term.waitFor();
    return term.evaluate((el) => [el.textContent, el.childElementCount]);
  };

  const initial = "Send <draft> & review";
  const updated = "Queue <b>next</b> &amp; later";
  await setLabel(initial);
  await click(page, "Keyboard shortcuts");
  const opened = await readLabel("Send");

  await setLabel(updated);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const refreshed = await readLabel("Queue");
  assert.deepEqual(
    [opened, refreshed],
    [
      [initial, 0],
      [updated, 0],
    ],
  );
});

test("workspace keys respect modifiers, repeat, IME, suggestions and menus", async (t) => {
  const { page, requests } = await ownerPage(t);
  const prompt = page.locator("#prompt");
  const modal = page.locator("#modal");
  await prompt.fill("Draft");
  const reserved = [
    { key: "ArrowLeft", altKey: true },
    { key: "k", ctrlKey: true, shiftKey: true },
    { key: "k", metaKey: true, altKey: true },
    { key: "ArrowLeft", metaKey: true },
    ...["l", "r", "t", "w", "Tab"].map((key) => ({ key, ctrlKey: true })),
  ];
  for (const chord of reserved) {
    assert(
      await prompt.evaluate(
        (el, init) =>
          el.dispatchEvent(
            new KeyboardEvent("keydown", {
              bubbles: true,
              cancelable: true,
              ...init,
            }),
          ),
        chord,
      ),
    );
    assert.equal(await modal.isVisible(), false);
  }
  await prompt.dispatchEvent("compositionstart");
  await prompt.press("Control+k");
  assert.equal(await modal.isVisible(), false);
  await prompt.dispatchEvent("compositionend");
  for (const flags of [
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
    { metaKey: true },
  ]) {
    await prompt.dispatchEvent("keydown", {
      key: "k",
      ctrlKey: true,
      ...flags,
    });
    assert.equal(await modal.isVisible(), false);
  }
  await prompt.fill("@Wel");
  const suggestion = page.getByRole("option", { selected: true });
  await suggestion.waitFor();
  await prompt.press("Control+k");
  assert.equal(await modal.isVisible(), false);
  await prompt.press("Control+Tab");
  await suggestion.waitFor();
  await prompt.press("Enter");
  await suggestion.waitFor({ state: "hidden" });
  assert.equal(requests.length, 0);
  await page.locator('#actions [data-act="model"]').press("Enter");
  const menu = page.getByRole("menu");
  await menu.waitFor();
  await page.keyboard.press("Control+k");
  assert.equal(await modal.isVisible(), false);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
});

test("shortcut hints appear on keyboard focus and Escape dismisses only the hint", async (t) => {
  const { page } = await ownerPage(t);
  const search = btn(page, "Search");
  await page.keyboard.press("Tab");
  await search.focus();
  assert(await search.evaluate((el) => el.matches(":focus-visible")));
  const tooltip = page.getByRole("tooltip");
  await tooltip.waitFor();
  assert.match(await tooltip.innerText(), /Search.*(?:Ctrl |⌘)K/s);
  await page.keyboard.press("Escape");
  await tooltip.waitFor({ state: "hidden" });
  assert(await search.evaluate((el) => el === document.activeElement));
});

test("document save keys belong only to the current editor", async (t) => {
  const { page } = await ownerPage(t);
  await click(page, "Welcome");
  await click(page, "Edit");
  const editor = page.locator("#editor");
  await editor.fill("Unsaved work");
  const invalid = [
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
    { metaKey: true },
    { shiftKey: true },
    { altKey: true },
  ];
  for (const flags of invalid) {
    await editor.dispatchEvent("keydown", {
      key: "s",
      ctrlKey: true,
      ...flags,
    });
    assert.equal(await editor.inputValue(), "Unsaved work");
  }
  await editor.press("Control+k");
  assert.equal(await page.locator("#modal").isVisible(), false);
  await btn(page, "Search").press("Control+s");
  assert.equal(await editor.inputValue(), "Unsaved work");
  await editor.press("Meta+s");
  await editor.waitFor({ state: "detached" });
});
