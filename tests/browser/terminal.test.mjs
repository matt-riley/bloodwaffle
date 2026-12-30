import { test } from "node:test";
import assert from "node:assert/strict";
import * as pw from "playwright";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { setup, until } from "../fixture.mjs";
import {
  browserName,
  btn,
  click,
  allowApiFailure,
  newPage,
  ownerPage,
  browserToken,
  apiResponse,
  nextState,
  prepareProjectChange,
  restartBeforeAction,
} from "./helpers.mjs";

test("workspace search distinguishes recent, partial and empty sets, keeps selection visible and respects composition", async (t) => {
  const { page } = await ownerPage(t);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.keyboard.press("Control+k");
  const results = page.locator("#results"),
    query = page.locator("#query");
  await results.getByRole("group", { name: "Recent places" }).waitFor();
  const hint = page.locator("#searchHint");
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "search") return route.continue();
    await route.fulfill({
      json: Array.from({ length: 100 }, (_, i) => ({
        id: 3,
        kind: "message",
        name: "Welcome",
        event: i + 1,
        snippet: "Review " + i,
      })),
    });
  });
  await query.fill("Review");
  await hint.filter({ hasText: /first 100/i }).waitFor();
  await query.press("ArrowUp");
  const selected = results.getByRole("option", { selected: true });
  assert.match(await selected.innerText(), /Review 99/);
  const box = await results.boundingBox(),
    option = await selected.boundingBox();
  assert.ok(
    option.y >= box.y - 1 && option.y + option.height <= box.y + box.height + 1,
  );
  await query.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.ok(await query.isVisible());
  await click(page, "Places");
  await hint.filter({ hasText: /No places.*first 100/i }).waitFor();
  assert.equal(await results.getByRole("option").count(), 0);
  await page.keyboard.press("Escape");
  assert.equal(await query.isVisible(), false);
});

test("a hidden tab drains a busy PTY without keeping it active and resumes foreground input", async (t) => {
  const { page } = await ownerPage(t);
  const packets = [];
  let output = "",
    active = 0,
    overlap = false;
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "term") return route.continue();
    if (++active > 1) overlap = true;
    const packet = {
      at: performance.now(),
      kind: body.kind,
      serial: body.serial,
    };
    packets.push(packet);
    try {
      const response = await route.fetch();
      const reply = await response.json();
      const chunk = Buffer.from(reply.data, "base64").toString();
      output += chunk;
      if (chunk.includes("echo=")) packet.echoAt = performance.now();
      await route.fulfill({ response });
    } finally {
      active--;
    }
  });
  const visibility = (hidden) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await click(page, "Terminal");
  await page.locator(".xterm-screen").waitFor();
  await page.keyboard.type("printf 'foreground=%s\\n' ready");
  await page.keyboard.press("Enter");
  await until(() => output.includes("foreground=ready"));
  const idle = async () => {
    const at = packets.length;
    await page.waitForTimeout(1700);
    return packets.slice(at);
  };
  const foreground = await idle();
  await page.keyboard.type(
    "sleep 2; head -c 131072 /dev/zero | tr '\\0' x; printf 'background=%s\\n' done",
  );
  await page.keyboard.press("Enter");
  await visibility(true);
  const hidden = await idle();
  await until(() => output.includes("background=done"));
  assert(output.includes("x".repeat(131072)));
  await visibility(false);
  const timings = [];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.type("printf 'echo=%s\\n' " + i);
    const start = performance.now();
    await page.keyboard.press("Enter");
    await until(() => output.includes("echo=" + i));
    const packet = packets.find((p) => p.at >= start && p.echoAt);
    assert(packet && packet.kind !== "drain");
    timings.push((packet.echoAt - start).toFixed(2));
  }
  await click(page, "End terminal");
  t.diagnostic(
    "Idle exchanges in 1.7s foreground/hidden " +
      foreground.length +
      "/" +
      hidden.length +
      ", echo ms " +
      timings.join(", "),
  );
  assert(!overlap);
  assert(packets.every((p, i) => p.serial === i + 1));
  assert(hidden.length > 0 && hidden.length < foreground.length);
  assert(hidden.some((p) => p.kind === "drain"));
});

test("terminal retries a lost acknowledgement in the same shell exactly once", async (t) => {
  const { base, link, folder } = await setup(t);
  const browser = await pw[browserName].launch({ headless: true });
  try {
    const page = await newPage(t, browser);
    page.setDefaultTimeout(6500);
    let exchanges = 0;
    let opens = 0,
      lost,
      seen = false;
    await page.route("**/api", async (route) => {
      const body = route.request().postDataJSON();
      if (body.op === "term-open") opens++;
      if (body.op === "term") exchanges++;
      if (body.op === "term" && body.text.includes("\r")) {
        if (!lost) {
          lost = body;
          await route.fetch();
          allowApiFailure(page, "term");
          return route.abort("failed");
        }
        if (body.serial === lost.serial) {
          assert.deepEqual(body, lost);
          seen = true;
        }
      }
      return route.continue();
    });
    await page.goto(base + "/#owner=" + link);
    await click(page, "Terminal");
    await page.locator(".xterm-screen").waitFor();
    await page.keyboard.type("printf x >> typed.txt");
    await page.keyboard.press("Enter");
    const end = Date.now() + 4000;
    while (!seen && Date.now() < end) await page.waitForTimeout(50);
    assert(seen, "The browser must retry the unacknowledged packet");
    await page.keyboard.type("printf y >> typed.txt");
    await page.keyboard.press("Enter");
    const file = () =>
      readFile(join(folder, "typed.txt"), "utf8").catch(() => "");
    for (let i = 0; i < 50 && !(await file()).includes("y"); i++)
      await page.waitForTimeout(50);
    assert.equal(await file(), "xy");
    assert.equal(opens, 1);
    const ended = page.waitForResponse(
      async (response) =>
        response.url().endsWith("/api") &&
        response.request().postDataJSON().op === "term" &&
        response.ok() &&
        (await response.json()).ended,
    );
    await page.keyboard.type("exit");
    await page.keyboard.press("Enter");
    await ended;
    await page.waitForTimeout(180);
    const count = exchanges;
    await page.keyboard.type("echo ignored");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(350);
    assert.equal(exchanges, count);
    await click(page, "Close panel");
  } finally {
    await browser.close();
  }
});

test("an inherited model change requires fresh review and empty overrides remain explicit", async (t) => {
  const { page, api, providerBase, requests } = await ownerPage(t, {
    reasoning: true,
  });
  const token = await browserToken(page);
  await api(token, {
    op: "add-provider",
    name: "second",
    kind: "openai-completions",
    model: "alternative",
    folder: providerBase,
    flag: true,
  });
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Inherited",
  });
  await click(page, "Inherited");
  await page.waitForURL("**/#" + id);
  await page.locator("#prompt").fill("Review inherited settings");
  const changed = page.waitForResponse(
    async (r) =>
      r.url().endsWith("/api") &&
      r.status() === 200 &&
      r.request().postDataJSON().op === "state" &&
      (await r.json()).inheritedModel === "second/alternative",
  );
  await api(token, {
    op: "defaults",
    id: 2,
    model: "second/alternative",
    thinking: "medium",
  });
  await changed;
  await click(page, "Send");
  const review = page.getByRole("dialog");
  await review.getByText(/second\/alternative/).waitFor();
  assert.equal(requests.length, 0);
  await click(review, "Use current settings");
  await page.locator('#actions [data-act="model"]').click();
  await click(page.getByRole("menu"), "Default model");
  await page.locator('#actions [data-act="thinking"]').click();
  await click(page, "Inherit");
  const response = apiResponse(page, "prompt");
  await click(page, "Send");
  const sent = (await response).request().postDataJSON();
  assert.equal(sent.id, id);
  assert.equal(sent.name, "second/alternative");
  assert.equal(sent.cursor, "medium");
  assert.equal(sent.model, "");
  assert.equal(sent.thinking, "");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(requests.length, 1);
});

test("the chooser returns to the composer if the provider list becomes empty", async (t) => {
  const { page, dir, requests } = await ownerPage(t);
  const path = join(dir, "models.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.providers = {};
  await writeFile(path, JSON.stringify(config));
  const prompt = page.locator("#prompt");
  await prompt.fill("Still drafting");
  await page.locator('#actions [data-act="model"]').click();
  await btn(page, "Add provider").waitFor();
  await page
    .getByText("No models available. You can still message your team.")
    .waitFor();
  assert.equal(await page.getByRole("menu").count(), 0);
  assert(await prompt.evaluate((el) => el === document.activeElement));
  assert.equal(await prompt.inputValue(), "Still drafting");
  assert.equal(requests.length, 0);
});

test("terminal opening keeps the original folder while loading scripts across a project change", async (t) => {
  const fixture = await ownerPage(t);
  const { page } = fixture;
  const { folder, other, change } = await prepareProjectChange(t, fixture);
  await page.route("**/xterm.js", async (route) => {
    await change();
    await route.continue();
  });
  allowApiFailure(page, "term-open", 409);
  const rejected = apiResponse(page, "term-open");
  await click(page, "Terminal");
  const first = await rejected;
  assert.equal(first.status(), 409);
  assert.equal(first.request().postDataJSON().folder, folder);
  await page.locator("#panel").waitFor({ state: "hidden" });
  await page.getByText(/Reopen the terminal/).waitFor();
  const opened = apiResponse(page, "term-open");
  await click(page, "Terminal");
  await page.locator(".xterm-screen").waitFor();
  assert.equal((await opened).request().postDataJSON().folder, other);
  await click(page, "End terminal");
});

test("terminal opening cannot start a shell on a replacement server", async (t) => {
  const fixture = await ownerPage(t);
  const { page } = fixture;
  const original = (await nextState(page, 2)).postDataJSON().token;
  assert.ok(original);
  const posts = await restartBeforeAction(fixture, "term-open");
  const rejected = apiResponse(page, "term-open");
  await click(page, "Terminal");
  assert.equal((await rejected).status(), 409);
  await page.getByText(/Reopen the terminal/).waitFor();
  assert.deepEqual(
    posts.map((body) => body.root),
    [original],
  );
  await click(page, "Terminal");
  await page.locator(".xterm-screen").waitFor();
  assert.ok(posts[1].root && posts[1].root !== original);
  await click(page, "End terminal");
});

test(
  "ending a terminal waits for its last exchange and stops polls until close settles",
  { timeout: 30000 },
  async (t) => {
    const { page } = await ownerPage(t);
    const order = [];
    let releasePacket, releaseClose, incoming, closing;
    const packet = new Promise((ok) => (incoming = ok));
    const close = new Promise((ok) => (closing = ok));
    const holdPacket = new Promise((ok) => (releasePacket = ok));
    const holdClose = new Promise((ok) => (releaseClose = ok));
    await page.route("**/api", async (route) => {
      const op = route.request().postDataJSON().op;
      if (op === "term") {
        incoming();
        await holdPacket;
        const response = await route.fetch();
        order.push("packet " + response.status());
        return route.fulfill({ response });
      }
      if (op === "term-close") {
        order.push("close");
        const response = await route.fetch();
        closing();
        await holdClose;
        return route.fulfill({ response });
      }
      return route.continue();
    });
    try {
      await click(page, "Terminal");
      await packet;
      await click(page, "End terminal");
      const end = btn(page, "End terminal");
      const disabled = await end.isDisabled();
      releasePacket();
      await close;
      // The server has closed the shell, but its reply has not arrived.
      // A visibility change must not wake a new exchange on the old handle.
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await end.evaluate((button) => button.click());
      releaseClose();
      await page.locator("#panel").waitFor({ state: "hidden" });
      assert.deepEqual(order, ["packet 200", "close"]);
      assert.ok(disabled);
    } finally {
      releasePacket();
      releaseClose();
    }
  },
);

test("a failed terminal close resumes the same shell and permits a retry", async (t) => {
  const { page, folder } = await ownerPage(t);
  let opens = 0,
    closes = 0;
  await page.route("**/api", async (route) => {
    const op = route.request().postDataJSON().op;
    if (op === "term-open") opens++;
    if (op === "term-close" && ++closes === 1) {
      allowApiFailure(page, op, 503);
      return route.fulfill({
        status: 503,
        json: { error: "Close unavailable" },
      });
    }
    return route.continue();
  });
  await click(page, "Terminal");
  await page.locator(".xterm-screen").waitFor();
  await click(page, "End terminal");
  await page
    .locator("#toast")
    .filter({ hasText: "Close unavailable" })
    .waitFor();
  assert.ok(await btn(page, "End terminal").isEnabled());
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("printf ready > resumed");
  await page.keyboard.press("Enter");
  await until(
    async () =>
      (await readFile(join(folder, "resumed"), "utf8").catch(() => "")) ===
      "ready",
  );
  await click(page, "End terminal");
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.deepEqual([opens, closes], [1, 2]);
});

test("hiding a terminal keeps its shell through Escape, a file attachment and navigation until explicitly ended", async (t) => {
  const { page, folder } = await ownerPage(t);
  await writeFile(join(folder, "note.txt"), "Attached text");
  const actions = [];
  page.on("request", (r) => {
    if (
      r.url().endsWith("/api") &&
      ["term-open", "term-close"].includes(r.postDataJSON().op)
    )
      actions.push(r.postDataJSON().op);
  });
  await click(page, "Terminal");
  await page.locator(".xterm-screen").waitFor();
  await page.keyboard.type("export BW_TEST=retained");
  await page.keyboard.press("Enter");
  await btn(page, "Close panel").focus();
  await page.keyboard.press("Escape");
  await page.locator("#panel").waitFor({ state: "hidden" });
  await click(page, "Terminal");
  await page.locator(".xterm-screen").waitFor();
  await click(page, "Attach files");
  await click(page, "Browse project files");
  await click(page, "note.txt");
  await click(page, "Attach to prompt");
  await click(page, "Terminal");
  await page.locator(".xterm-screen").waitFor();
  await click(page, "Welcome");
  await page.waitForURL(/#3$/);
  await click(page, "Workspace");
  await page.waitForURL(/#2$/);
  await click(page, "Terminal");
  await page.locator(".xterm-screen").waitFor();
  assert.deepEqual(actions, ["term-open"]);
  await page.keyboard.type("echo $BW_TEST > shell-state");
  await page.keyboard.press("Enter");
  for (
    let i = 0;
    i < 60 &&
    !(await readFile(join(folder, "shell-state"), "utf8").catch(() => ""));
    i++
  )
    await page.waitForTimeout(50);
  assert.equal(
    (await readFile(join(folder, "shell-state"), "utf8")).trim(),
    "retained",
  );
  await click(page, "End terminal");
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.deepEqual(actions, ["term-open", "term-close"]);
});

test("owner sees capacity, cancels removal and then frees a blocked account and empty group", async (t) => {
  const { page, api } = await ownerPage(t);
  const owner = await browserToken(page);
  const { token } = await api(owner, { op: "invite", id: 2, role: 2 });
  const guest = await api("", { op: "join", token, name: "Eve" });
  const group = await api(owner, { op: "group", name: "Team" });
  await api(owner, {
    op: "member",
    id: group.id,
    subject: guest.id,
    flag: true,
  });
  await click(page, "Settings");
  await click(page, "People and groups");
  await page.getByText(/2 of 512 accounts/).waitFor();
  assert.ok(!(await btn(page, "Remove account").isVisible()));
  assert.ok(!(await btn(page, "Remove group").isVisible()));
  await click(page, "Block");
  await page.getByText("Block Eve?", { exact: true }).waitFor();
  await click(page, "Block");
  await click(page, "Remove account");
  await page.getByText("Remove account Eve?", { exact: true }).waitFor();
  await click(page, "Cancel");
  await btn(page, "Unblock").waitFor();
  assert.equal((await api(owner, { op: "share", id: 1 })).capacity.people, 2);
  await click(page, "Remove account");
  await page.getByText("Remove account Eve?", { exact: true }).waitFor();
  await click(page, "Remove account");
  await page.getByText(/1 of 512 accounts/).waitFor();
  await click(page, "Remove group");
  await page.getByText("Remove group Team?", { exact: true }).waitFor();
  await click(page, "Remove group");
  await page.getByText(/0 of 128 groups/).waitFor();
});
