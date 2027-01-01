import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import {
  agent,
  setup,
  browserName,
  btn,
  click,
  toolReview,
  allowApiFailure,
  newPage,
  capture,
  snap,
  ownerPage,
  readingPage,
  browserToken,
  anotherDevice,
  apiResponse,
  nextState,
  runningSession,
  pairedTurn,
  prepareProjectChange,
} from "./helpers.mjs";
import { repository } from "../fixture.mjs";

test("blank server setup, project prompts, machine tool approval and device management", async (t) => {
  const { base, link, providerBase, folder, requests } = await setup(t, {
    blank: true,
  });
  await mkdir(join(folder, ".bloodwaffle/prompts"), { recursive: true });
  await writeFile(
    join(folder, ".bloodwaffle/prompts/exercise.md"),
    "Run the write test for $1.",
  );
  const p = await newPage(t, {
    viewport: { width: 1320, height: 868 },
  });
  p.setDefaultTimeout(6200);
  try {
    await p.goto(base + "/#owner=" + link);
    await btn(p, "Add provider").waitFor();
    assert.equal(await p.getByText("Agent ready").count(), 0);
    assert.equal(await btn(p, "Plan").count(), 0);
    await snap(p, "setup");
    for (const width of [320, 1586]) {
      await p.setViewportSize({ width, height: 900 });
      assert(
        await p
          .locator("#actions .setup .ellipsis")
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
        "Provider button fits at " + width + "px",
      );
    }
    await p.setViewportSize({ width: 1320, height: 868 });
    await p.locator("#prompt").fill("Keep this while connecting");
    await p.keyboard.press("Enter");
    await p.getByRole("dialog").waitFor();
    assert.equal(
      await p
        .getByRole("heading", { name: "Add model provider" })
        .textContent(),
      "Add model provider",
    );
    await p.keyboard.press("Escape");
    await click(p, "Add provider");
    await p.getByLabel("Provider name").fill("localtest");
    await p.getByLabel("Base URL").fill(providerBase);
    await p.getByLabel("Model IDs").fill("test-model");
    await p.getByLabel("Maximum output tokens").fill("4096");
    await p.getByLabel("Context window").fill("16384");
    await click(p, "Save provider");
    await p.getByText("Provider added").waitFor();
    await btn(p, "localtest/test-model").waitFor();
    assert.equal(
      await p.locator("#prompt").inputValue(),
      "Keep this while connecting",
    );
    await click(p, "Settings");
    await click(p, "Providers");
    await p
      .getByRole("dialog")
      .getByText("localtest/test-model", { exact: true })
      .first()
      .waitFor();
    await click(p, "Limits");
    assert.equal(
      await p.getByLabel("Maximum output tokens").inputValue(),
      "4096",
    );
    assert.equal(await p.getByLabel("Context window").inputValue(), "16384");
    await p.getByLabel("Maximum output tokens").fill("2048");
    await click(p, "Save limits");
    await p.getByText("Model limits updated").waitFor();
    await click(p, "Workspace options");
    await click(p.locator("#chooser"), "Settings");
    await p.getByLabel("Load project instructions").check();
    await click(p, "Save settings");
    await click(p, "Workspace options");
    await click(p, "Coding tools");
    await p.getByLabel("Override inherited settings").check();
    await p.getByLabel("Review every write").check();
    assert.match(
      await p.getByRole("dialog").innerText(),
      /Even when off.*control files/,
    );
    await snap(p, "policy");
    await click(p, "Save tools");
    await p.getByText("Coding tools updated").waitFor();
    await p.locator("#prompt").fill("/exe");
    assert.equal(await p.locator("#prompt").inputValue(), "/exe");
    await p.getByRole("option", { name: /exercise/ }).waitFor();
    await p.keyboard.press("Tab");
    assert.equal(await p.locator("#prompt").inputValue(), "/exercise ");
    await p.keyboard.type("team @Wel");
    await p.getByRole("option", { name: /Welcome/ }).click();
    await p
      .locator("#attachment button")
      .filter({ hasText: "Welcome" })
      .waitFor();
    await click(p, "Send");
    // Saving provider limits changed the catalogue while the draft was open.
    await click(p, "Use current settings");
    assert.equal(requests.length, 0);
    await click(p, "Send");
    await toolReview(p, "Write this file?").waitFor();
    assert.match(
      await p.locator("#updates").textContent(),
      /Approval required/,
    );
    await toolReview(p, "Write this file?").click();
    await p.locator("pre.review").filter({ hasText: "proof.txt" }).waitFor();
    await snap(p, "approval");
    await click(p, "Allow once");
    await p.locator("article.entry.assistant").waitFor();
    assert.match(await p.locator("#updates").textContent(), /Reply complete/);
    assert.equal(
      await p.locator("#transcript").getAttribute("aria-live"),
      "off",
    );
    const first = JSON.stringify(requests[0]);
    assert(first.includes("Run the write test for team."));
    assert(first.includes("Welcome to Bloodwaffle"));
    assert.equal(
      await readFile(join(folder, "proof.txt"), "utf8"),
      "Bloodwaffle wrote this file.\n",
    );
    await click(p, "Settings");
    await click(p, "Devices");
    await click(p, "Sign in on another device");
    const login = await p.getByLabel("Device sign-in link").inputValue();
    await click(p, "Close");
    const mobile = await newPage(t, {
      viewport: { width: 375, height: 812 },
    });
    await mobile.goto(login);
    await click(mobile, "Sign in on this device");
    await mobile.getByText("What shall we build?").waitFor();
    await click(p, "Settings");
    await click(p, "Devices");
    allowApiFailure(mobile, "state", 401);
    await click(p, "Sign out device");
    await mobile.locator("#gate").waitFor({ state: "visible", timeout: 5400 });
  } catch (e) {
    await capture(p, "failure-setup").catch(() => {});
    throw e;
  }
});

test("resend restores unsent text for review without sending or losing a new draft", async (t) => {
  const { base, link, requests, api } = await setup(t, {
    respond: (_, turn) =>
      turn === 1 ? { text: "Waiting", hold: true } : { text: "Received." },
  });
  const page = await newPage(t, {
    viewport: { width: 375, height: 760 },
  });
  page.setDefaultTimeout(6000);
  await page.goto(base + "/#owner=" + link);
  const prompt = page.locator("#prompt");
  await prompt.fill("Start");
  await click(page, "Send");
  await page.getByText("Waiting", { exact: true }).waitFor();
  await click(page, "Queue follow-up");
  await click(page.getByRole("menu"), "Queue follow-up");
  await prompt.fill("Review the patch");
  await click(page, "Send");
  const entry = page.locator(".entry.follow_up");
  await entry.waitFor();
  assert.match(await entry.innerText(), /queued/i);
  const delivery = page.getByRole("button", { name: /· 1 in view/ });
  await delivery.waitFor({ timeout: 2000 });
  const token = await browserToken(page);
  const guest = await api("", {
    op: "join",
    name: "Guest",
    token: (await api(token, { op: "invite", id: 2, role: 2 })).token,
  });
  const peer = await anotherDevice(t, page, page.url(), guest.token);
  await peer.getByRole("button", { name: /· 1 in view/ }).click();
  const peerList = peer.getByRole("dialog", { name: "Message delivery" });
  assert.match(await peerList.innerText(), /Review the patch/);
  await api(token, {
    op: "privacy",
    id: Number(new URL(page.url()).hash.slice(1)),
    flag: true,
  });
  await peerList.waitFor({ state: "hidden" });
  await peer.locator("#transcript").waitFor({ state: "hidden" });
  assert.doesNotMatch(
    await peer.locator("body").textContent(),
    /Review the patch/,
  );
  await delivery.press("Enter");
  const list = page.getByRole("dialog", { name: "Message delivery" });
  await list.waitFor();
  assert.match(await list.innerText(), /Follow-up · Queued/);
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "hidden" });
  assert(await delivery.evaluate((node) => node === document.activeElement));
  await click(page, "Stop agent");
  await btn(entry, "Edit and resend").waitFor();
  assert.match(await entry.innerText(), /unsent/i);
  await page.reload();
  await prompt.fill("Keep my draft");
  await delivery.click();
  assert.match(await list.innerText(), /Follow-up · Unsent/);
  await list.getByRole("button", { name: /Review the patch/ }).press("Enter");
  assert(await entry.evaluate((node) => node === document.activeElement));
  assert.equal(await prompt.inputValue(), "Keep my draft");
  await click(entry, "Edit and resend");
  assert.equal(await prompt.inputValue(), "Keep my draft");
  await prompt.fill("");
  await click(entry, "Edit and resend");
  assert.equal(await prompt.inputValue(), "Review the patch");
  assert.equal(requests.length, 1);
  await prompt.fill("Review the patch carefully");
  await click(page, "Send");
  await page.getByText("Received.", { exact: true }).waitFor();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].at(-1).content, "Review the patch carefully");
  assert(!requests[1].some((m) => m.content === "Review the patch"));
});

test("the composer reviews a lost team message before retrying without creating a second session", async (t) => {
  const { base, api, link } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const invite = await api(token, { op: "invite", id: 2, role: 2 });
  const page = await newPage(t);
  page.setDefaultTimeout(5000);
  let dropped,
    posts = 0,
    creates = 0;
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "create") creates++;
    if (body.op === "message") {
      posts++;
      if (!dropped) {
        dropped = body;
        allowApiFailure(page, "message");
        await route.fetch();
        return route.abort("failed");
      }
      assert.deepEqual(body, dropped);
    }
    return route.continue();
  });
  await page.goto(base + "/#invite=" + invite.token);
  await page.getByLabel("Your name").fill("Taylor");
  await click(page, "Accept invitation");
  await page.locator("#prompt").fill("One room only");
  await click(page, "Send");
  await click(page, "Review message");
  assert.equal(posts, 1);
  assert.match(await page.getByRole("dialog").innerText(), /One room only/);
  await click(page, "Retry original send");
  await page.locator(".entry.message").waitFor();
  assert.equal(creates, 0);
  assert.equal(posts, 2);
  const sessions = (await api(token, { op: "state" })).rows.filter(
    (p) => p.kind === "session",
  );
  assert.equal(sessions.length, 1);
  assert.equal(
    (await api(token, { op: "state", id: sessions[0].id })).events.length,
    1,
  );
});

test("the participant audience explains delivery and later provider history", async (t) => {
  const { page, base, api, requests } = await ownerPage(t);
  const owner = await browserToken(page);
  const { id } = await api(owner, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Team",
  });
  const guest = await api("", {
    op: "join",
    token: (await api(owner, { op: "invite", id, role: 2 })).token,
    name: "Alex",
  });
  const peer = await anotherDevice(t, page, base + "/#" + id, guest.token);
  const audience = peer.locator("#audience button");
  for (const [label, consequence] of [
    ["Message team", "Session history may reach the provider later."],
    ["Request a run", "Someone with machine access must approve it."],
    [
      "Request a plan",
      "Someone with machine access must approve read-only planning.",
    ],
  ]) {
    await audience.press("Enter");
    const menu = peer.getByRole("menu");
    assert.equal(await btn(menu, "Ask agent").count(), 0);
    await click(menu, label);
    assert.equal(await audience.innerText(), label);
    const hint = await peer.locator("#audienceHint").innerText();
    assert.ok(hint.includes(consequence), hint);
  }
  await audience.press("Enter");
  await click(peer.getByRole("menu"), "Message team");
  await peer.locator("#prompt").fill("Read this first.");
  await click(peer, "Send");
  const message = peer.locator(".entry.message");
  await message.getByText("Read this first.").waitFor();
  assert.match(await message.innerText(), /Team message/);
  assert.equal(
    await message.locator(".avatar").getAttribute("aria-hidden"),
    "true",
  );
  assert.equal(requests.length, 0);
});

test("manual skills are offered as leading commands and show their expansion in the transcript", async (t) => {
  const { page, folder, api } = await ownerPage(t);
  const token = await browserToken(page);
  const path = join(folder, ".agents/skills/manual");
  await mkdir(path, { recursive: true });
  await writeFile(
    join(path, "SKILL.md"),
    "---\ndescription: Check the project\ndisable-model-invocation: true\n---\nRun the test suite.",
  );
  await api(token, { op: "defaults", id: 2, folder, flag: true });
  const prompt = page.locator("#prompt");
  await prompt.fill("Discuss @");
  await page.getByRole("option", { name: /Welcome/ }).waitFor();
  assert.equal(await page.getByRole("option", { name: /manual/ }).count(), 0);
  await prompt.fill("@man");
  await page.getByRole("option", { name: /manual/ }).click();
  assert.equal(await prompt.inputValue(), "@manual ");
  await click(page, "Send");
  await page.getByText(/Expanded @manual/).waitFor();
  assert.equal(await page.getByText("Run the test suite.").count(), 0);
});

test("tool history separates edits, errors, withheld inputs, team messages and unfamiliar boundaries", async (t) => {
  const events = [];
  const add = (kind, name, text = "", detail = "", author = 0) => {
    events.push({
      id: events.length + 1,
      kind,
      name,
      text,
      detail,
      author,
      time: 1000,
    });
  };
  const read = () => add("tool", "read", "file text", '{"path":"data.md"}');
  const start = () => add("prompt", "Alex", "Review work.", "", 1);
  start();
  read();
  read();
  add("message", "Jo", "I am reviewing this.", "", 2);
  read();
  read();
  add(
    "tool-error",
    "read",
    "Permission denied\nDetailed reason",
    '{"path":"notes.md"}',
  );
  add(
    "tool",
    "edit",
    "Updated.",
    JSON.stringify({
      path: "data.md",
      edits: [{ oldText: "\nline one\nline two", newText: "<b>literal</b>" }],
    }),
  );
  read();
  add(
    "tool",
    "read",
    "Only the result.",
    '{"withheld":true,"path":"never-show-this"}',
  );
  add("tool", "read", "Result.", '{"path":"<img src=x>"');
  read();
  start();
  read();
  add("tool", "code_search", "First match", '{"query":"count"}');
  add("tool", "code_search", "Next match", '{"query":"other"}');
  add("unknown", "Other", "Marker");
  read();
  read();
  add(
    "notice",
    "Alex",
    "Exited planning without implementing the plan.",
    "",
    1,
  );
  read();
  read();
  add("notice", "Alex", "Approved bash.", "", 1);
  read();
  read();
  add("notice", "Alex", "Approved the request to run the agent.", "", 1);
  read();
  read();
  const { page } = await readingPage(t, events);
  const log = page.locator("#transcript");
  assert.deepEqual(
    await log.locator("details.toolGroup > summary").allTextContents(),
    ["2 reads", "2 reads", "2 searches", "2 reads"],
  );
  assert.deepEqual(
    await log
      .locator("[data-event]")
      .evaluateAll((nodes) => nodes.map((el) => Number(el.dataset.event))),
    events.map((e) => e.id),
  );
  const failed = log.locator(".tool.error");
  assert.match(await failed.innerText(), /Permission denied/);
  assert.doesNotMatch(await failed.innerText(), /Detailed reason/);
  const edit = log.locator('[data-event="8"]');
  await edit.locator("summary").press("Enter");
  assert.equal(
    await edit.getByRole("region", { name: /Old text/ }).textContent(),
    "\nline one\nline two",
  );
  assert.equal(
    await edit.getByRole("region", { name: /New text/ }).textContent(),
    "<b>literal</b>",
  );
  assert.equal(await edit.locator("b").count(), 0);
  assert.doesNotMatch(await log.textContent(), /never-show-this/);
  assert.equal(await log.locator("img[src=x]").count(), 0);
  await log.locator('[data-event="11"] summary').press("Enter");
  assert.match(
    await log.locator('[data-event="11"]').innerText(),
    /Incomplete|unavailable/,
  );
  await page.setViewportSize({ width: 320, height: 568 });
  assert.ok(await log.evaluate((el) => el.scrollWidth <= el.clientWidth));
});

test("prompt navigation reaches adjacent questions even when the last ones fit together", async (t) => {
  const events = [1, 2, 3].map((id) => ({
    id,
    time: 1000,
    kind: "prompt",
    name: "Alex",
    author: 1,
    text: "Question " + id,
  }));
  const { page } = await readingPage(t, events);
  const previous = btn(page, "Previous prompt"),
    next = btn(page, "Next prompt");
  const current = () =>
    page.evaluate(() => document.activeElement.dataset.event);
  assert.ok(await previous.isEnabled());
  assert.ok(await next.isDisabled());
  await previous.press("Enter");
  assert.equal(await current(), "3");
  await previous.press("Enter");
  assert.equal(await current(), "2");
  await previous.press("Enter");
  assert.equal(await current(), "1");
  assert.ok(await previous.isDisabled());
  await next.press("Enter");
  assert.equal(await current(), "2");
  await next.press("Enter");
  assert.equal(await current(), "3");
  assert.ok(await next.isDisabled());
});

test("a draft typed during a turn requires a new choice after replacement", async (t) => {
  const { page, replace, snapshot } = await pairedTurn(t);
  const prompt = page.locator("#prompt");
  await prompt.fill("For the first run");
  const live = await replace();
  await page.getByText("Working 2", { exact: true }).waitFor();
  await click(page, "Queue text");
  await page.getByText(/Choose a message mode for your draft/).waitFor();
  assert.equal(await prompt.inputValue(), "For the first run");
  assert.ok(
    !(await snapshot()).events.some((e) => e.text === "For the first run"),
  );
  await click(page, "Queue follow-up");
  await click(page.getByRole("menu"), "Queue follow-up");
  const response = apiResponse(page, "follow_up");
  await click(page, "Send");
  const result = await response;
  assert.equal(result.status(), 200);
  assert.equal(result.request().postDataJSON().token, live.turn);
  await page.waitForFunction(() => !document.querySelector("#prompt").value);
  await click(page, "Stop agent");
  await btn(page, "Attach files").waitFor();
  await prompt.fill("My next task");
  const sent = apiResponse(page, "prompt");
  await click(page, "Send");
  assert.equal((await sent).status(), 200);
});

test("an ambiguous queue response keeps the original body for an explicit retry after a replacement starts", async (t) => {
  const { page, replace, snapshot, first } = await pairedTurn(t);
  const bodies = [];
  let release, committed;
  const hold = new Promise((resolve) => (release = resolve));
  const ready = new Promise((resolve) => (committed = resolve));
  await page.route("**/api", async (route) => {
    const request = route.request();
    if (request.postDataJSON().op !== "follow_up") return route.continue();
    bodies.push(request.postData());
    if (bodies.length > 1) return route.continue();
    const result = await route.fetch();
    committed(result.status());
    await hold;
    allowApiFailure(page, "follow_up", 504);
    return route.fulfill({
      status: 504,
      json: { error: "Lost acknowledgement" },
    });
  });
  await click(page, "Queue follow-up");
  await click(page.getByRole("menu"), "Queue follow-up");
  await page.locator("#prompt").fill("Original queue");
  let replacement;
  try {
    await click(page, "Send");
    assert.equal(await ready, 200);
    replacement = await replace();
    await page.getByText("Working 2", { exact: true }).waitFor();
  } finally {
    release();
  }
  await click(page, "Review message");
  assert.equal(bodies.length, 1);
  await click(page, "Retry original send");
  await page.waitForFunction(() => !document.querySelector("#prompt").value);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
  const request = JSON.parse(bodies[0]);
  assert.ok(request.requestId);
  assert.equal(request.token, first.turn);
  const after = await snapshot();
  assert.equal(after.live.turn, replacement.turn);
  assert.equal(
    after.events.filter((e) => e.text === "Original queue").length,
    1,
  );
});

test("an idle draft needs explicit review before joining a run on a different model", async (t) => {
  const { page, base, api, providerBase, requests } = await ownerPage(t, {
    respond: () => ({ text: "Holding the second model", hold: true }),
  });
  const token = await browserToken(page);
  await api(token, {
    op: "add-provider",
    name: "second",
    kind: "openai-completions",
    model: "alternative",
    folder: providerBase,
  });
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Queue target",
  });
  const url = base + "/#" + id;
  await page.goto(url);
  await page.locator('#actions [data-act="model"]').click();
  await click(page.getByRole("menu"), "localtest/test-model");
  const prompt = page.locator("#prompt");
  await prompt.fill("For my first model");
  const login = await api("", {
    op: "join",
    kind: "login",
    token: (await api(token, { op: "pair", subject: 1 })).token,
  });
  const peer = await anotherDevice(t, page, url, login.token);
  await peer.locator('#actions [data-act="model"]').click();
  await click(peer, "second/alternative");
  await peer.locator("#prompt").fill("Start a different run");
  await click(peer, "Send");
  await peer.getByText("Holding the second model", { exact: true }).waitFor();
  // Saved settings can change again while the running job retains its model.
  const reset = page.waitForResponse(
    async (r) =>
      r.url().endsWith("/api") &&
      r.status() === 200 &&
      r.request().postDataJSON().op === "state" &&
      (await r.json()).model === "localtest/test-model",
  );
  await api(token, { op: "defaults", id, model: "localtest/test-model" });
  await page.bringToFront();
  await reset;
  await page.getByText("Holding the second model", { exact: true }).waitFor();
  const sent = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "follow_up")
      sent.push(r.postDataJSON());
  });
  await prompt.press("Enter");
  await page
    .locator("#modal[open] #dialogForm, .entry.follow_up")
    .first()
    .waitFor();
  assert.equal(sent.length, 0);
  assert.equal(await prompt.inputValue(), "For my first model");
  assert.equal(requests.length, 1);
  const snapshot = () => api(token, { op: "state", id });
  const waiting = await snapshot();
  assert.equal(waiting.live.model, "second/alternative");
  assert(!waiting.events.some((e) => e.kind === "follow_up"));
  const review = page.getByRole("dialog");
  await review.getByText(/second\/alternative/).waitFor();
  await click(review, "Queue follow-up");
  const response = apiResponse(page, "follow_up");
  await click(page, "Send");
  assert.equal((await response).status(), 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].token, waiting.live.turn);
  assert.equal(sent[0].text, "For my first model");
  assert.equal(
    (await snapshot()).events.filter((e) => e.kind === "follow_up").length,
    1,
  );
  await click(page, "Stop agent");
});

test("a definitive rejection releases the send identity when a turn ends", async (t) => {
  const { page, api, token, id } = await runningSession(t);
  const sent = [];
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (["prompt", "follow_up"].includes(body.op)) {
      sent.push(body);
      if (body.op === "follow_up")
        return route.fulfill({ status: 409, json: { error: "Turn finished" } });
    }
    await route.continue();
  });
  allowApiFailure(page, "follow_up", 409);
  await page.locator("#prompt").press("Enter");
  await page.getByText("Turn finished").waitFor();
  await api(token, { op: "abort", id });
  await btn(page, "Stop agent").waitFor({ state: "detached" });
  await click(page, "Send");
  await page.getByText("Finished.", { exact: true }).waitFor();
  assert.deepEqual(
    sent.map((s) => s.op),
    ["follow_up", "prompt"],
  );
  assert.notEqual(sent[0].requestId, sent[1].requestId);
});

test("the prompt distinguishes composing, accepting suggestions and sending", async (t) => {
  const { page, requests } = await ownerPage(t);
  const input = page.locator("#prompt");
  await input.fill("@unmatched-mention");
  await page.getByText("No matching mentions").waitFor();
  await input.press("Escape");
  await input.fill("/missing-template");
  await page.getByText("No matching commands").waitFor();
  await input.press("Escape");
  await input.fill("One");
  await input.press("Shift+Enter");
  await input.pressSequentially("Two");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229 });
  await input.dispatchEvent("keydown", { key: "Enter", repeat: true });
  assert.equal(await input.inputValue(), "One\nTwo");
  assert.equal(requests.length, 0);
  await input.press("Enter");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].at(-1).content, "One\nTwo");
});

test("panel toggles and prompt combobox follow keyboard selection and dismissal", async (t) => {
  const { page, api } = await ownerPage(t);
  await api(await browserToken(page), {
    op: "create",
    id: 2,
    kind: "document",
    name: "Welcome notes",
  });
  await btn(page, "Welcome notes").waitFor();
  const files = btn(page, "Files");
  assert.equal(await files.getAttribute("aria-expanded"), "false");
  await files.press("Enter");
  await btn(page, "Close panel").waitFor();
  assert.equal(await files.getAttribute("aria-expanded"), "true");
  assert.equal(
    await btn(page, "Terminal").getAttribute("aria-expanded"),
    "false",
  );
  await page.keyboard.press("Escape");
  // Escape goes back through history. Wait for the popstate handler to
  // dismiss the panel before reading its trigger's accessibility state.
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.equal(await files.getAttribute("aria-expanded"), "false");
  await page.locator('#actions [data-act="model"]').press("Enter");
  const active = page.locator("#chooser [aria-checked=true]");
  await active.waitFor();
  assert.equal(await active.getAttribute("aria-checked"), "true");
  await page.keyboard.press("Escape");
  await page.locator('#actions [data-act="thinking"]').press("Enter");
  await active.waitFor();
  assert.equal(await active.getAttribute("aria-checked"), "true");
  await page.keyboard.press("Escape");
  const input = page.getByRole("combobox", { name: "Message", exact: true });
  await input.fill("@Wel");
  const selected = page.getByRole("option", { selected: true });
  await selected.waitFor();
  assert.equal(await input.getAttribute("aria-expanded"), "true");
  assert.equal(await input.getAttribute("aria-activedescendant"), "pick0");
  assert.equal(await selected.getAttribute("id"), "pick0");
  await input.press("ArrowDown");
  assert.equal(await input.getAttribute("aria-activedescendant"), "pick1");
  assert.equal(await selected.getAttribute("id"), "pick1");
  await input.press("Escape");
  assert.equal(await input.getAttribute("aria-expanded"), "false");
  assert.equal(await input.getAttribute("aria-activedescendant"), null);
  await input.fill("@Welco");
  await selected.waitFor();
  await input.press("Enter");
  assert.equal(await input.getAttribute("aria-expanded"), "false");
  assert.equal(await input.getAttribute("aria-activedescendant"), null);
  assert.match(await input.inputValue(), /^@Welcome/);
});

test("pending routes suppress both send audiences and stop actions", async (t) => {
  const { page, api, token, id } = await runningSession(t);
  const sent = [];
  for (const audience of ["agent", "people"]) {
    if (audience === "people") {
      await click(page, "Queue follow-up");
      await click(page, "Message team");
    }
    let release;
    const hold = new Promise((r) => (release = r));
    await page.route("**/api", async (route) => {
      const body = route.request().postDataJSON();
      if (body.op !== "state") sent.push(body.op);
      if (body.op === "state" && body.id === 3) {
        await hold;
        allowApiFailure(page, "state", 503);
        return route.fulfill({
          status: 503,
          json: { error: "Offline " + audience },
        });
      }
      return route.continue();
    });
    try {
      await Promise.all([nextState(page, 3), click(page, "Welcome")]);
      await page.evaluate(() => {
        document.querySelector("#composer").requestSubmit();
        document
          .querySelector("#prompt")
          .dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          );
        document.querySelector('[data-act="abort"]').click();
      });
    } finally {
      release();
    }
    await page.getByText(/Couldn’t open Welcome/).waitFor();
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      new RegExp("Offline " + audience),
    );
    assert.equal(await page.locator("#prompt").inputValue(), "My next prompt");
    assert.deepEqual(sent, []);
    await page.unroute("**/api");
    await click(page, "Stay here");
    await page.locator("#warning").waitFor({ state: "hidden" });
  }
  await api(token, { op: "abort", id });
});

test("the audience menu discards an out-of-date destination when a peer switches projects", async (t) => {
  const fixture = await ownerPage(t);
  const { page } = fixture;
  const { folder, other, change } = await prepareProjectChange(t, fixture);
  const trigger = btn(page, "Ask agent");
  await trigger.click();
  const menu = page.getByRole("menu", { name: "Audience" });
  await menu.getByText("Project folder · " + folder, { exact: true }).waitFor();
  await change();
  await menu.waitFor({ state: "hidden" });
  await trigger.click();
  await menu.getByText("Project folder · " + other, { exact: true }).waitFor();
});

test("a changes review follows its mode, shows unavailable patches and falls back on older servers", async (t) => {
  let listed;
  const { page, folder } = await ownerPage(t, {
    respond(body) {
      const last = body.messages.at(-1);
      if (!body.tools?.some((tool) => tool.function.name === "review_changes"))
        return { text: "Ordinary inspection." };
      if (last.role !== "tool")
        return { calls: [{ name: "review_changes", args: {} }] };
      const cursor = last.content.match(/^listing cursor: (\S+)$/m)?.[1];
      if (!cursor) return { text: "Reviewed the changes." };
      listed = last.content;
      return {
        calls: ["picture.bin", "only.yml"].map((path) => ({
          name: "review_changes",
          args: { path, cursor },
        })),
      };
    },
  });
  await repository(folder);
  await writeFile(join(folder, "picture.bin"), Buffer.from([1, 0, 2]));
  await writeFile(
    join(folder, "only.yml"),
    "password: synthetic-browser-value\n",
  );
  execFileSync("git", ["add", "only.yml"], { cwd: folder });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.org",
      "commit",
      "-qm",
      "Base",
      "--",
      "only.yml",
    ],
    { cwd: folder },
  );
  await writeFile(
    join(folder, "only.yml"),
    "password: synthetic-changed-value\n",
  );
  const note = page.locator("#composeNote");
  const sentBody = async () => {
    const sent = apiResponse(page, "prompt");
    await click(page, "Send");
    return (await sent).request().postDataJSON();
  };
  // Project instructions and the prompt text do not activate a review.
  await click(page, "Review changes");
  await page.locator("#prompt").fill("/plan Review");
  await note.getByText(/Remove \/plan to review changes/).waitFor();
  assert.ok(await btn(page, "Send").isDisabled());
  await page.locator("#prompt").fill("Check these changes");
  await btn(page, "Review · Inspect").click();
  const menu = page.getByRole("menu", { name: "Audience" });
  await click(menu, "Inspect · Read-only");
  assert.equal(Object.hasOwn(await sentBody(), "review"), false);
  await page.getByText("Ordinary inspection.", { exact: true }).waitFor();

  await btn(page, "Ask agent").click();
  await click(menu, "Review changes · Read-only");
  await page.locator("#prompt").fill("Check these changes");
  assert.equal((await sentBody()).review, "changes");
  await page.getByText("Reviewed the changes.", { exact: true }).waitFor();
  assert.match(listed, /picture\.bin/);
  // Each review is chosen for one task.
  await btn(page, "Inspect").waitFor();
  await page
    .locator(".failure")
    .getByText("Patch unavailable · this is a binary file.")
    .first()
    .waitFor();
  await page
    .locator(".failure")
    .getByText("Incomplete patch. The only text differences are masked.")
    .first()
    .waitFor();
  assert.doesNotMatch(
    await page.content(),
    /synthetic-(?:browser|changed)-value/,
  );
  await snap(page, "changes-review");

  // A server without this comparison still gets an ordinary inspection.
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "state") return route.continue();
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response });
    const json = await response.json();
    json.capabilities = ["project-search", "inspect"];
    return route.fulfill({ response, json });
  });
  await page.goto(page.url().replace(/#.*$/, "#2"));
  await page.reload();
  await click(page, "Review changes");
  await btn(page, "Inspect").waitFor();
  const older = await sentBody();
  assert.equal(older.purpose, "inspect");
  assert.equal(Object.hasOwn(older, "review"), false);
});

test("review starters select Inspect mode, enforce read-only tools, and refuse downgrade on older servers", async (t) => {
  const offered = [];
  const { page, api } = await ownerPage(t, {
    respond(body) {
      offered.push((body.tools ?? []).map((tool) => tool.function.name));
      return { text: "Checked without edits." };
    },
  });
  // Simulate an older server without the inspect capability: refuse send and keep draft.
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "state") {
      const response = await route.fetch();
      if (response.status() !== 200) return route.fulfill({ response });
      const json = await response.json();
      json.capabilities = ["project-search"];
      return route.fulfill({ response, json });
    }
    return route.continue();
  });
  await page.reload();
  await btn(page, "Ask agent").click();
  await click(
    page.getByRole("menu", { name: "Audience" }),
    "Inspect · Read-only",
  );
  await page.locator("#prompt").fill("Inspect without edits");
  await page
    .locator("#composeNote")
    .getByText(/does not support read-only inspection/)
    .waitFor();
  assert.ok(await btn(page, "Send").isDisabled());
  assert.equal(
    await page.locator("#prompt").inputValue(),
    "Inspect without edits",
  );
  await page.unroute("**/api");
  await page.reload();

  // The review starter names what is compared and who receives it.
  await click(page, "Review changes");
  await btn(page, "Review · Inspect").waitFor();
  assert.match(
    await page.locator("#composeNote").textContent(),
    /HEAD to working tree · Selected changes may reach localtest\/test-model · Read-only tools/,
  );
  const sent = apiResponse(page, "prompt");
  await click(page, "Send");
  const submitted = (await sent).request().postDataJSON();
  assert.equal(submitted.purpose, "inspect");
  assert.equal(submitted.review, "changes");
  await page.getByText("Checked without edits.", { exact: true }).waitFor();
  assert(!offered[0].includes("write"));
  assert(!offered[0].includes("edit"));
  assert(!offered[0].includes("bash"));

  // Participant inspection request shows read-only wording in confirmation dialog.
  const token = await browserToken(page);
  const id = Number(new URL(page.url()).hash.slice(1));
  const invite = await api(token, { op: "invite", id, role: 2 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Teammate",
  });
  await api(guest.token, {
    op: "request",
    id,
    text: "Check the auth logic",
    purpose: "inspect",
  });
  await click(page, "Review request");
  const dialog = page.getByRole("dialog");
  await dialog
    .getByText(/Read-only inspection\. Writes, edits and Bash are disabled\./)
    .waitFor();
  const approved = apiResponse(page, "approve");
  await click(dialog, "Run inspection");
  assert.equal((await approved).request().postDataJSON().purpose, "inspect");
});
