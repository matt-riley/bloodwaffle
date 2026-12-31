import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { until } from "../fixture.mjs";
import {
  agent,
  browserName,
  btn,
  click,
  saveDocument,
  toolReview,
  allowApiFailure,
  newPage,
  capture,
  ownerPage,
  dropAttachment,
  browserToken,
  anotherDevice,
  apiResponse,
  nextState,
  pairedTurn,
} from "./helpers.mjs";

test("inline session rename stays with its pinned row, preserves the full title and respects composition", async (t) => {
  const { call, base, token } = await agent(t);
  const name = "Review design notes ".repeat(6).trim();
  const create = () => call("create", { id: 2, kind: "session", name });
  const { id } = await create();
  const duplicate = await create();
  await call("pin", { id, flag: true });
  const page = await newPage(t);
  page.setDefaultTimeout(5000);
  await page.addInitScript(
    (value) => localStorage.setItem("bloodwaffle.auth", value),
    token,
  );
  await page.goto(base + "/#2");
  const pinned = page.locator(".pins");
  const row = pinned.locator(".item");
  const field = pinned.getByRole("textbox", { name: "Rename session " + name });
  const rename = async () => {
    await row.press("Shift+F10");
    await btn(page, "Rename").press("Enter");
    await field.waitFor();
  };
  await rename();
  assert.deepEqual(
    await field.evaluate((el) => [
      el.value,
      el.selectionStart,
      el.selectionEnd,
      el === document.activeElement,
    ]),
    [name, 0, name.length, true],
  );
  await field.fill("Interim");
  await field.dispatchEvent("compositionstart");
  await field.press("Enter");
  await field.press("Escape");
  await field.dispatchEvent("compositionend");
  await field.press("Escape");
  await btn(pinned, name).waitFor();
  assert(
    await pinned
      .locator(".more")
      .evaluate((el) => el === document.activeElement),
  );
  await rename();
  await field.fill("é".repeat(81));
  await field.press("Enter");
  await pinned.getByRole("alert").waitFor();
  assert.equal(await field.inputValue(), "é".repeat(81));
  await field.fill("Updated notes");
  await call("rename", { id: duplicate.id, name: "Other notes" });
  await btn(page, "Other notes").waitFor();
  assert.equal(await field.inputValue(), "Updated notes");
  const saved = apiResponse(page, "rename");
  await field.press("Enter");
  assert.equal((await saved).request().postDataJSON().text, name);
  await btn(pinned, "Updated notes").waitFor();
  assert(
    await pinned
      .locator(".more")
      .evaluate((el) => el === document.activeElement),
  );
  assert.equal(await btn(page, "Other notes").count(), 1);
});

test("inline session rename retires a stale edit on remote rename, role loss and archive", async (t) => {
  const { page: owner, api, base } = await ownerPage(t);
  const token = await browserToken(owner);
  const call = (op, body) => api(token, { op, ...body });
  const { id } = await call("create", { id: 2, kind: "session", name: "Old" });
  const guest = await api("", {
    op: "join",
    name: "Ren",
    token: (await call("invite", { id: 2, role: 3 })).token,
  });
  const page = await anotherDevice(t, owner, base + "/#2", guest.token);
  const tree = page.locator(".canonical");
  const edit = async (name) => {
    await btn(tree, name).press("Shift+F10");
    await click(page, "Rename");
    const field = tree.getByRole("textbox");
    await field.fill("Do not save");
    return field;
  };
  const first = await edit("Old");
  await call("rename", { id, name: "Remote" });
  await first.waitFor({ state: "detached" });
  await btn(tree, "Remote").waitFor();
  const second = await edit("Remote");
  await call("grant", { id: 2, role: 2, subject: guest.id });
  await second.waitFor({ state: "detached" });
  await btn(tree, "Remote").press("Shift+F10");
  assert.equal(await btn(page, "Rename").count(), 0);
  await page.keyboard.press("Escape");
  await call("grant", { id: 2, role: 3, subject: guest.id });
  await page.reload();
  const third = await edit("Remote");
  await call("archive", { id, flag: true });
  await third.waitFor({ state: "detached" });
  assert.equal(await btn(tree, "Remote").count(), 0);
  const state = await call("state", { id: 2 });
  assert.equal(state.rows.find((row) => row.id === id).name, "Remote");
});

test("a session rename checks its target after the last refresh", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Original",
  });
  const tree = page.locator(".canonical");
  await btn(tree, "Original options").click();
  await click(page, "Rename");
  const field = tree.getByRole("textbox");
  await field.fill("Local");
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op === "rename")
      await api(token, { op: "rename", id, name: "Remote" });
    await route.continue();
  });
  allowApiFailure(page, "rename", 409);
  const saved = apiResponse(page, "rename");
  await click(tree, "Save");
  assert.equal((await saved).status(), 409);
  await btn(tree, "Remote").waitFor();
  assert.equal(await field.count(), 0);
});

test("desktop workspace geometry stays stable across the former magnification threshold", async (t) => {
  const { base, call, done, token } = await agent(t, {
    respond: () => ({
      text:
        "Checks complete.\n\n| Check | Result |\n| --- | --- |\n| Build | Passed |\n\n```\ngit status\n```\n\n" +
        "Details.\n\n".repeat(20),
    }),
  });
  const { id } = await call("prompt", { id: 2, text: "Check the build" });
  await done(id);
  const title = "Build verification and release notes ".repeat(3).trim();
  await call("rename", { id, name: title });
  const page = await newPage(t, { reducedMotion: "reduce" });
  page.setDefaultTimeout(6500);
  await page.addInitScript(
    (token) => localStorage.setItem("bloodwaffle.auth", token),
    token,
  );
  await page.goto(base + "/#" + id);
  await page.locator(".entry .prose table").waitFor();
  const prompt = page.locator("#prompt");
  assert.equal(await prompt.inputValue(), "");
  const measure = async (width, height) => {
    await page.setViewportSize({ width, height });
    const result = await page.evaluate(() => {
      const box = (selector) =>
        document.querySelector(selector).getBoundingClientRect();
      const type = (selector) => {
        const { fontSize, lineHeight } = getComputedStyle(
          document.querySelector(selector),
        );
        return [parseFloat(fontSize), Math.round(parseFloat(lineHeight))];
      };
      const transcript = document.querySelector("#transcript");
      const field = getComputedStyle(document.querySelector("#prompt"));
      return {
        left: box(".prose").left,
        promptLeft: box("#prompt").left + parseFloat(field.paddingLeft),
        width: box(".prose").width,
        height: transcript.clientHeight,
        content: transcript.scrollHeight,
        overflow: document.documentElement.scrollWidth > innerWidth,
        sizes: {
          bar: box("#bar").height,
          title: type("#currentPlace"),
          control: box("#bar .outline").height,
          row: box(".branch.selected .item").height,
          send: box("#actions .primary").width,
          composer: box("#composer").height,
          prose: type(".prose"),
          prompt: type("#prompt"),
          code: type(".prose pre"),
          metadata: type(".entry small"),
        },
      };
    });
    assert(!result.overflow);
    assert(Math.abs(result.left - result.promptLeft) <= 1);
    assert(result.width <= 720);
    return result;
  };
  const empty = await measure(1419, 819);
  assert(empty.sizes.composer <= 96);
  assert.equal(empty.sizes.bar, 48);
  assert.equal(empty.sizes.control, 32);
  assert.equal(empty.sizes.row, 30);
  assert.equal(empty.sizes.send, 36);
  assert.deepEqual(empty.sizes.prose, [15, 24]);
  assert.deepEqual(empty.sizes.prompt, [15, 24]);
  assert.deepEqual(empty.sizes.code, [13, 20]);
  assert.deepEqual(empty.sizes.metadata, [12, 16]);
  await prompt.fill("First line\nSecond line\nThird line");
  const draft = await measure(1419, 819);
  assert(draft.height < empty.height);
  assert(draft.content > draft.height);
  for (const width of [1419, 1420, 1421, 2560]) {
    for (const height of [819, 820, 821]) {
      const current = await measure(width, height);
      assert.deepEqual(current.sizes, draft.sizes);
      assert.equal(current.height - draft.height, height - 819);
      assert.equal(current.content, draft.content);
    }
  }
  for (const width of [320, 390, 820, 1440]) {
    const current = await measure(width, width < 500 ? 844 : 900);
    assert.deepEqual(current.sizes.prose, width < 1000 ? [16, 25] : [15, 24]);
    await capture(page, "geometry-" + width);
  }
  await page.keyboard.press("Tab");
  // macOS WebKit can skip buttons in Tab order with keyboard navigation off.
  await page.locator(".branch.selected .item").focus();
  const focus = await page.locator(".branch.selected .item").evaluate((el) => {
    const style = getComputedStyle(el);
    return [
      el.matches(":focus-visible"),
      style.outlineWidth,
      style.outlineOffset,
    ];
  });
  assert.deepEqual(focus, [true, "2px", "2px"]);
  if (browserName === "chromium") {
    await page.emulateMedia({ forcedColors: "active" });
    assert.equal(
      await page
        .locator(".branch.selected .item")
        .evaluate((el) => getComputedStyle(el).outlineStyle),
      "solid",
    );
  }
  await page.addStyleTag({ content: ":root { font-size: 200% }" });
  assert.equal(
    await prompt.evaluate((el) => getComputedStyle(el).fontSize),
    "30px",
  );
});

test("text size preflight preserves a draft, an attached document and permitted images", async (t) => {
  const { page, api, folder } = await ownerPage(t);
  const limit = 256 * 1024;
  const token = await browserToken(page);
  await api(token, {
    op: "edit",
    id: 3,
    version: 1,
    text: "é".repeat(limit / 2),
  });
  await page.reload();
  const prompt = page.locator("#prompt");
  await prompt.fill("Review this");
  await click(page, "Attach files");
  const dialog = page.getByRole("menu");
  assert.match(await dialog.innerText(), /256 KiB/);
  assert.match(await dialog.innerText(), /4 MiB/);
  await click(dialog, "Welcome");
  const chips = page.locator("#attachment button");
  await chips.first().waitFor();
  await dropAttachment(page, "below.txt", limit - 1);
  await chips.nth(1).waitFor();
  await dropAttachment(page, "exact.txt", limit);
  await chips.nth(2).waitFor();
  await dropAttachment(page, "image.txt", limit + 1, true);
  await chips.nth(3).waitFor();
  await dropAttachment(page, "text.png", limit + 1);
  await page
    .locator("#attachmentStatus")
    .filter({ hasText: "256 KiB" })
    .waitFor();
  assert.equal(await prompt.inputValue(), "Review this");
  const expected = ["Welcome · v2", "below.txt", "exact.txt", "image.txt"];
  assert.deepEqual(
    await chips.locator(".ellipsis").allTextContents(),
    expected,
  );
  await writeFile(join(folder, "oversize.png"), "a".repeat(limit + 1));
  await click(page, "Files");
  await click(page, "oversize.png");
  await page
    .locator("#panel")
    .getByText(/256 KiB/)
    .waitFor();
  assert.ok(await btn(page, "Attach to prompt").isDisabled());
  await click(page, "Close panel");
  assert.deepEqual(
    await chips.locator(".ellipsis").allTextContents(),
    expected,
  );
  assert.equal(await prompt.inputValue(), "Review this");
});

test("opening a document during a draft resize preserves the draft without a resize loop", async (t) => {
  const { page, base } = await ownerPage(t);
  const prompt = page.locator("#prompt");
  const draft = "First line\nSecond line\nThird line";
  await prompt.fill(draft);
  // Deliver the destination while WebKit is reporting the prompt's size.
  // Switching to the document hides that same prompt.
  await page.evaluate(() => {
    const json = Response.prototype.json;
    Response.prototype.json = async function () {
      const state = await json.call(this);
      if (state.selected !== 3) return state;
      Response.prototype.json = json;
      await new Promise((resolve) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          resolve();
        });
        observer.observe(document.querySelector("#prompt"));
      });
      return state;
    };
  });
  await click(page, "Welcome");
  await page.waitForURL(base + "/#3");
  await btn(page, "Edit").waitFor();
  await page.goBack();
  await prompt.waitFor();
  assert.equal(await prompt.inputValue(), draft);
});

test("only a loaded destination can receive edits, sends or stop actions", async (t) => {
  const { page, api, base } = await ownerPage(t);
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    kind: "document",
    id: 2,
    name: "Another note",
    text: "Original B",
  });
  await click(page, "Welcome");
  await btn(page, "Edit").waitFor();
  const previous = page.url();
  const sent = [];
  let release;
  const hold = new Promise((r) => (release = r));
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "state") sent.push(body.op);
    if (body.op !== "state" || body.id !== id) return route.continue();
    await hold;
    allowApiFailure(page, "state", 503);
    return route.fulfill({ status: 503, json: { error: "Interrupted load" } });
  });
  try {
    await Promise.all([nextState(page, id), click(page, "Another note")]);
    assert.equal(page.url(), previous);
    assert.equal(await page.locator("#work").isVisible(), false);
    await page.locator("#opening").getByText("Opening…").waitFor();
    await page
      .locator("#opening")
      .getByText(/Still waiting for Another note/)
      .waitFor();
    await page.evaluate(() =>
      document.querySelector('[data-act="edit"]').click(),
    );
    assert.equal(await page.locator("#editor").count(), 0);
  } finally {
    release();
  }
  await page.getByText(/Couldn’t open Another note/).waitFor();
  assert.equal(page.url(), previous);
  await click(page, "Stay here");
  await page.locator("#warning").waitFor({ state: "hidden" });
  await click(page, "Edit");
  await page.locator("#editor").fill("Recovered A");
  await saveDocument(page);
  await page.getByText("Recovered A").waitFor();
  assert.equal((await api(token, { op: "state", id })).text, "Original B");
  assert.deepEqual(sent, ["edit"]);
  await page.unroute("**/api");
  await click(page, "Another note");
  await page.getByText("Original B").waitFor();
  assert.equal(page.url(), base + "/#" + id);
});

for (const [label, op] of [
  ["Steer agent", "steer"],
  ["Queue text", "follow_up"],
  ["Stop agent", "abort"],
  ["Allow once", "dialog"],
  ["Decline", "dialog"],
])
  test(
    label + " stays bound to its displayed turn during replacement",
    async (t) => {
      const { page, first, id, snapshot, replace, requests } = await pairedTurn(
        t,
        op === "dialog",
        op === "abort",
      );
      if (op === "dialog") await toolReview(page, "Write this file?").click();
      if (op === "steer") {
        await click(page, "Queue follow-up");
        await click(page.getByRole("menu"), label);
      }
      if (op === "steer" || op === "follow_up")
        await page.locator("#prompt").fill("Old instruction");
      let release;
      const hold = new Promise((resolve) => (release = resolve));
      await page.route("**/api", async (route) => {
        if (route.request().postDataJSON().op === op) await hold;
        return route.fallback();
      });
      allowApiFailure(page, op, 409);
      let replacement;
      let response;
      try {
        const sent = page.waitForRequest(
          (r) => r.url().endsWith("/api") && r.postDataJSON().op === op,
        );
        await click(page, op === "steer" ? "Send" : label);
        await sent;
        replacement = await replace();
        response = apiResponse(page, op);
      } finally {
        release();
      }
      const result = await response;
      assert.equal(result.status(), 409);
      const body = result.request().postDataJSON();
      assert.equal(body.id, id);
      assert.equal(body.token, first.turn);
      if (op === "dialog") {
        assert.equal(body.name, first.dialogs[0].id);
        assert.equal(!!body.flag, label === "Allow once");
      }
      const after = await snapshot();
      assert.equal(after.live.turn, replacement.turn);
      assert.deepEqual(after.live.dialogs, replacement.dialogs);
      assert.ok(
        !after.events.some((event) => event.text === "Old instruction"),
      );
      assert.equal(requests.length, 2);
    },
  );

test("a delayed denial cannot erase a newer device login", async (t) => {
  const { page, api } = await ownerPage(t);
  const owner = await browserToken(page);
  const link = await api(owner, { op: "pair", subject: 1 });
  const next = await api("", { op: "join", kind: "login", token: link.token });
  let release;
  const hold = new Promise((r) => (release = r));
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "state") return route.continue();
    await hold;
    await route.fulfill({
      status: 401,
      json: { error: "Old credential expired" },
    });
  });
  allowApiFailure(page, "state", 401);
  const denied = page.waitForResponse((r) => r.status() === 401);
  await nextState(page, 2);
  // Model the point after another tab writes storage but before this tab
  // receives its queued storage event.
  await page.evaluate(
    (value) => localStorage.setItem("bloodwaffle.auth", value),
    next.token,
  );
  release();
  await (await denied).finished();
  await page.evaluate(
    () =>
      new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  assert.equal((await browserToken(page)) === next.token, true);
});

test("owner confirmation uses the original directory while members can still pair their own devices", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const guest = await api("", {
    op: "join",
    name: "Reader",
    token: (await api(token, { op: "invite", id: 2, role: 1 })).token,
  });
  const peer = await anotherDevice(t, page, page.url(), guest.token);
  await click(page, "Settings");
  await click(page, "People and groups");
  await click(page, "Grant machine access");
  await page.getByText("Grant machine access?", { exact: true }).waitFor();
  await api(guest.token, { op: "profile", name: "Renamed" });
  allowApiFailure(page, "work", 409);
  const response = apiResponse(page, "work");
  await click(page, "Grant machine access");
  assert.equal((await response).status(), 409);
  await page.getByText(/Access changed/).waitFor();
  await page
    .getByRole("dialog")
    .getByText("Renamed", { exact: true })
    .waitFor();
  assert.equal((await api(guest.token, { op: "state", id: 2 })).work, false);
  await api(guest.token, { op: "profile", name: "Reader" });
  allowApiFailure(page, "pair", 409);
  const stalePair = apiResponse(page, "pair");
  await click(page, "Create sign-in link for Renamed");
  assert.equal((await stalePair).status(), 409);
  await btn(page, "Create sign-in link for Reader").waitFor();
  assert.equal((await api(guest.token, { op: "devices" })).length, 1);
  await click(peer, "Settings");
  await click(peer, "Devices");
  await click(peer, "Sign in on another device");
  const link = await peer.getByLabel("Device sign-in link").inputValue();
  assert.equal(
    (await api("", { op: "join", kind: "login", token: link.split("=")[1] }))
      .id,
    guest.id,
  );
});

test("effective inherited admin access remains visible beside a direct None", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const guest = await api("", {
    op: "join",
    token: (await api(token, { op: "invite", id: 2, role: 4 })).token,
    name: "Helper",
  });
  await api(token, { op: "privacy", id: 3, flag: true });
  await api(token, { op: "grant", id: 3, subject: guest.id, role: 0 });
  await click(page, "Welcome");
  await click(page, "Share");
  const role = page.getByLabel("Role for Helper");
  assert.equal(await role.inputValue(), "0");
  assert.match(await role.locator("..").innerText(), /Effective.*Admin/);
  await api(guest.token, { op: "share", id: 3 });
});

test("a remote archive preserves authorised edits until restore", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  await click(page, "Welcome");
  await click(page, "Edit");
  const editor = page.locator("#editor");
  await editor.fill("Unsent text");
  await api(token, { op: "archive", id: 3, flag: true });
  await page.locator("#editor[readonly]").waitFor();
  assert.equal(await editor.inputValue(), "Unsent text");
  assert(await btn(page, "Save").isDisabled());
  await api(token, { op: "archive", id: 3, flag: false });
  await page.locator("#editor:not([readonly])").waitFor();
  await saveDocument(page);
  await page.getByText("Unsent text").waitFor();
});

test("dialog copy success is announced as status without a visible alert", async (t) => {
  const { page } = await ownerPage(t);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => {} },
    });
  });
  await click(page, "Settings");
  await click(page, "Devices");
  await click(page, "Sign in on another device");
  await click(page, "Copy link");
  await page.getByText("Copied", { exact: true }).waitFor();
  const modal = page.getByRole("dialog");
  assert.equal(await modal.getByRole("alert").count(), 0);
  assert.equal(await modal.getByRole("status").innerText(), "Copied");
});

test("a trimmed event cannot copy a missing or newer message", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const { destination: id } = await api(token, {
    op: "message",
    kind: "session",
    id: 2,
    text: "First post",
    requestId: "first",
  });
  await click(page, "First post");
  const old = await btn(page, "Copy message").elementHandle();
  await page.evaluate(() => {
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (s) => window.copied.push(s) },
    });
  });
  // Simulate the server returning a replacement projection after retention.
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "state" || body.id !== id) return route.continue();
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response });
    const data = await response.json();
    if (data) {
      data.append = false;
      data.events = data.events.filter((e) => e.text !== "First post");
    }
    await route.fulfill({ response, json: data });
  });
  await api(token, {
    op: "message",
    id,
    text: "Newer post",
    requestId: "newer",
  });
  await page
    .locator(".entry .body")
    .filter({ hasText: "Newer post" })
    .waitFor();
  await old.evaluate((button) => {
    document.body.append(button);
    button.click();
    button.remove();
  });
  await page.getByText("This message is no longer available.").waitFor();
  assert.deepEqual(await page.evaluate(() => window.copied), []);
  await click(page, "Copy message");
  await page.getByText("Copied", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.copied), ["Newer post"]);
});
