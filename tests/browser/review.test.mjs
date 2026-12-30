import { test } from "node:test";
import assert from "node:assert/strict";
import * as pw from "playwright";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { agent, setup, repository, until } from "../fixture.mjs";
import {
  browserName,
  btn,
  click,
  toolReview,
  allowApiFailure,
  newPage,
  snap,
  ownerPage,
  browserToken,
  anotherDevice,
  apiResponse,
  prepareProjectChange,
} from "./helpers.mjs";

test("reviewing a shared plan request flags a changed draft and binds the fresh revision", async (t) => {
  const draft =
    "# Shared plan\n\nOriginal instructions\n\n## Verification\nTest once.";
  const { page, api, requests } = await ownerPage(t, {
    reasoning: true,
    respond(_, turn) {
      return {
        text: turn === 1 ? draft : draft.replace("Original", "Revised"),
      };
    },
  });
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "plan",
    id: 2,
    text: "Shared planning",
  });
  await click(page, "Shared planning");
  await btn(page, "Review plan").waitFor();
  const invitation = await api(token, { op: "invite", id, role: 2 });
  const guest = await api("", {
    op: "join",
    token: invitation.token,
    name: "Team member",
  });
  const state = await api(token, { op: "state", id });
  const doc = state.actions.find((a) => a.op === "open").id;
  await api(guest.token, {
    op: "request",
    id,
    text: "/plan Revise <initial> notes",
  });
  await click(page, "Review request");
  const review = page.getByRole("dialog");
  await review.getByText(/Original instructions/).waitFor();
  const text = await review.innerText();
  assert.ok(text.includes("/plan Revise <initial> notes"));
  assert.ok(
    text.includes("localtest/test-model") && text.includes(state.folder),
  );
  assert.match(text, /Read-only/);
  assert.match(text, /draft v1/i);
  await api(guest.token, {
    op: "edit",
    id: doc,
    version: 1,
    text: draft.replace("Original", "Collaborative"),
  });
  await review.getByText(/changed.*review again/i).waitFor();
  assert.ok(await btn(review, "Run plan request").isDisabled());
  await click(review, "Review later");
  await click(page, "Review request");
  await review.getByText(/Collaborative instructions/).waitFor();
  assert.equal(requests.length, 1);
  const response = apiResponse(page, "approve");
  await click(review, "Run plan request");
  const body = (await response).request().postDataJSON();
  assert.equal(body.serial, doc);
  assert.equal(body.version, 2);
  assert.equal(body.kind, "reviewed-model");
  assert.ok(!("model" in body) && !("thinking" in body));
  await page.locator(".entry.assistant").nth(1).waitFor();
  assert.equal(requests.length, 2);
  assert.match(requests[1].at(-1).content, /Collaborative instructions/);
  await api(token, { op: "defaults", id: doc, thinking: "high" });
  await click(page, "Review plan");
  await click(page, "Review v3");
  assert.match(await review.innerText(), /Thinking · Provider default/);
  assert.ok((await review.innerText()).includes(state.folder));
  await api(token, { op: "defaults", id: 2, thinking: "low" });
  await review.getByText(/changed.*review again/i).waitFor();
  assert.ok(await btn(review, "Approve v3 and implement").isDisabled());
  await click(review, "Review later");
  await click(page.locator("#panel"), "Refresh");
  await click(page, "Review v3");
  assert.match(await review.innerText(), /Thinking · low/);
  assert.equal(requests.length, 2);
  const approved = apiResponse(page, "approve-plan");
  await click(review, "Approve v3 and implement");
  const command = (await approved).request().postDataJSON();
  assert.equal(command.cursor, "low");
  assert.equal(command.id, id);
  assert.equal(command.version, 3);
  await page.locator(".entry.assistant").nth(2).waitFor();
  assert.ok(
    requests[2].at(-1).content.endsWith(draft.replace("Original", "Revised")),
  );
});

test("a person can plan, review, revise and approve from the workspace", async (t) => {
  const { base, link, folder } = await setup(t, {
    respond: (_, turn) => {
      if (turn === 1)
        return {
          text: "# Project conventions\n\nGive contributors a short checklist for changes to the shared workspace.\n\n1. Read the existing project guidance.\n2. Add a section to **AGENTS.md** with the local test commands.\n3. Keep the current build instructions intact.\n\n## Verification\n\nCompare the diff with the existing guide and run each documented check.",
        };
      if (turn === 2)
        return {
          calls: [
            {
              name: "write",
              args: { path: "AGENTS.md", content: "Check before committing." },
            },
          ],
        };
      if (turn === 3) return { text: "Saved the guidance in **AGENTS.md**." };
      if (turn === 4)
        return {
          calls: [
            { name: "write", args: { path: "check.sh", content: "echo OK\n" } },
            { name: "bash", args: { command: "bash -n check.sh" } },
          ],
        };
      if (turn === 5) return { text: "The shell syntax check passed." };
    },
  });
  const browser = await pw[browserName].launch({ headless: true });
  const page = await newPage(t, browser, {
    viewport: { width: 1100, height: 780 },
  });
  page.setDefaultTimeout(7500);
  try {
    await page.goto(base + "/#owner=" + link);
    await page.getByText("What shall we build?").waitFor();
    await click(page, "Plan");
    const prompt = page.locator("#prompt");
    assert.equal(await prompt.inputValue(), "/plan ");
    await prompt.pressSequentially("Add project conventions");
    await click(page, "Send");
    await btn(page, "Review plan").waitFor();
    await snap(page, "planning");
    await click(page, "Review plan");
    await click(page, "Revise plan");
    assert.equal(await prompt.inputValue(), "/plan ");
    await prompt.fill("");
    await click(page, "Review plan");
    await page.setViewportSize({ width: 320, height: 640 });
    await click(page, "Open plan document");
    await click(page, "Edit");
    await snap(page, "mobile-editor");
    assert(
      await page
        .locator("#document")
        .evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.querySelector('[data-act="save-doc"]').getBoundingClientRect()
              .right <= el.getBoundingClientRect().right,
        ),
      "Editor toolbar, including Save, fits the narrowest screen",
    );
    assert.equal(
      await page.locator("#editor").evaluate((el) => el.scrollTop),
      0,
    );
    assert.equal(await btn(page, "Review v1").count(), 0);
    await page
      .getByLabel("Edit document")
      .fill(
        "# Team conventions\n\nCheck before committing.\n\n## Verification\n\nRead the file.",
      );
    await click(page, "Save");
    await btn(page, "Review v2").waitFor();
    await page.setViewportSize({ width: 360, height: 690 });
    await snap(page, "review-plan");
    await click(page, "Review v2");
    const d = page.getByRole("dialog");
    await d.getByText(/Check before committing/).waitFor();
    await click(d, "Approve v2 and implement");
    await toolReview(page, "Write this file?").click();
    await d.getByText(/control file/).waitFor();
    await snap(page, "guardrail");
    await click(d, "Allow once");
    await page.locator("details.tool").waitFor();
    assert.equal(
      await readFile(join(folder, "AGENTS.md"), "utf8"),
      "Check before committing.",
    );
    await click(page, "Ask agent");
    await btn(page.getByRole("menu"), "Plan").waitFor();
    await page.keyboard.press("Escape");
    await prompt.fill("Make a check script and check its syntax");
    await click(page, "Send");
    const report = page.locator(".entry.verification");
    await report.waitFor();
    assert.match(await report.innerText(), /Passed.*bash -n check\.sh/);
    await page.locator("#toast").waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 320, height: 640 });
    const actions = page.locator("#actions");
    assert(
      await actions.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.querySelector("button[type=submit]").offsetHeight === 36 &&
          el.clientHeight <= 42,
      ),
      "Session controls should fit on one line",
    );
    await click(page, "Ask agent");
    await page
      .getByRole("menu")
      .getByText(/Project folder/)
      .waitFor();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => {
      const log = document.querySelector("#transcript");
      return log.scrollHeight - log.clientHeight - log.scrollTop < 4;
    });
    await snap(page, "verified");
  } finally {
    await browser.close();
  }
});

test("workspace commands use normal review and creation routes and honour direct grants and revocation", async (t) => {
  const { page, api, base, folder } = await ownerPage(t);
  await repository(folder);
  const token = await browserToken(page);
  await page.locator("#prompt").fill("Keep my draft");
  await click(page, "Search");
  const query = page.locator("#query");
  await query.fill("> new session");
  await query.press("Enter");
  await page.getByRole("dialog", { name: "New session" }).waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await query.fill(">changes");
  await query.press("Enter");
  await page.locator("#panel .checkoutNote").waitFor();
  await click(page, "Close panel");
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#prompt").inputValue(), "Keep my draft");
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Direct notebook",
  });
  const invite = await api(token, { op: "invite", id, role: 1 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Visitor",
  });
  const peer = await anotherDevice(t, page, base + "/#" + id, guest.token);
  await click(peer, "Search");
  const hits = peer.locator("#results"),
    q = peer.locator("#query");
  await q.fill(">");
  await hits.getByRole("option", { name: /Settings/ }).waitFor();
  assert.doesNotMatch(await hits.innerText(), /Files|Changes|New session/);
  await q.fill("notebook");
  await hits
    .getByText(/Direct notebook/)
    .first()
    .waitFor();
  assert.doesNotMatch(await hits.innerText(), /Workspace/);
  await api(token, { op: "grant", id, subject: guest.id, role: 0 });
  await q.waitFor({ state: "detached" });
  assert.doesNotMatch(
    await peer.locator("body").innerText(),
    /Direct notebook/,
  );
});

test("revoking a reviewer's machine access removes private evidence even with a review open", async (t) => {
  const { page, base, api } = await ownerPage(t, {
    respond: () => ({
      calls: [
        {
          name: "write",
          args: { path: "note.txt", content: "Reviewer-only evidence" },
        },
      ],
    }),
  });
  const owner = await browserToken(page);
  const { id } = await api(owner, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Project check",
  });
  const guest = await api("", {
    op: "join",
    name: "Reader",
    token: (await api(owner, { op: "invite", id, role: 2 })).token,
  });
  await api(owner, { op: "work", subject: guest.id, flag: true });
  await api(owner, {
    op: "coding",
    id: 2,
    coding: { own: true, confirm: true },
  });
  const peer = await anotherDevice(t, page, base + "/#" + id, guest.token);
  await api(owner, { op: "prompt", id, text: "Review this" });
  const pending = peer.locator("#pendingReview");
  await toolReview(peer, "Write this file?").click();
  await peer.getByText("Reviewer-only evidence").waitFor();
  const old = await btn(peer, "Allow once").elementHandle();
  await api(owner, { op: "work", subject: guest.id, flag: false });
  await pending.waitFor({ state: "hidden" });
  assert.equal(await peer.locator("#modal").textContent(), "");
  assert.equal(await pending.textContent(), "");
  assert.doesNotMatch(
    await peer.locator("body").textContent(),
    /Reviewer-only evidence|note\.txt/,
  );
  await old.evaluate((el) => el.click());
  const state = await api(owner, { op: "state", id });
  assert.equal(state.live.dialogs.length, 1);
  await api(owner, { op: "abort", id });
});

test("two admins must review a concurrent grant before removing it", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const join = async (name, role) =>
    api("", {
      op: "join",
      token: (await api(token, { op: "invite", id: 2, role })).token,
      name,
    });
  const admin = await join("Admin", 4);
  await join("Reader", 1);
  const peer = await anotherDevice(t, page, page.url(), admin.token);
  const role = page.getByLabel("Role for Reader");
  await click(page, "Share");
  assert.equal(await role.inputValue(), "1");
  await click(peer, "Share");
  const changed = apiResponse(peer, "grant");
  await peer.getByLabel("Role for Reader").selectOption("2");
  assert.equal((await changed).status(), 200);
  allowApiFailure(page, "inherit", 409);
  const conflict = apiResponse(page, "inherit");
  await role.selectOption("-1");
  assert.equal((await conflict).status(), 409);
  await page.getByText(/Access changed/).waitFor();
  assert.equal(await role.inputValue(), "2");
  await api(admin.token, { op: "state", id: 3, name: "presence" });
  const accepted = apiResponse(page, "inherit");
  await role.selectOption("-1");
  assert.equal((await accepted).status(), 200);
  await page.locator("#modalError").waitFor({ state: "hidden" });
  assert.equal(await role.inputValue(), "-1");
  assert.ok(await role.evaluate((el) => el === document.activeElement));
});

test("review sizing keeps both columns usable and offers non-drag controls", async (t) => {
  const { page } = await ownerPage(t);
  const width = async (selector) =>
    Math.round((await page.locator(selector).boundingBox()).width);
  const rail = page.getByRole("separator", { name: "Navigation width" });
  const review = page.getByRole("separator", { name: "Review width" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await click(page, "Files");
  assert.equal(await width("#rail"), 248);
  assert.equal(await width("#panel"), 524);
  assert.equal(await width("#room"), 667);
  await rail.press("End");
  assert.equal(await width("#rail"), 320);
  await review.press("End");
  assert.equal(await width("#room"), 448);
  await review.press("ArrowRight");
  assert.equal(await width("#panel"), 655);
  await page.reload();
  await click(page, "Files");
  assert.equal(await width("#panel"), 655);
  await page.setViewportSize({ width: 1200, height: 680 });
  await page.waitForFunction(
    () => document.querySelector("#room").clientWidth === 448,
  );
  assert.equal(await width("#panel"), 431);
  await review.press("Enter");
  await click(page, "Smaller");
  assert.equal(await width("#panel"), 415);
  await click(page, "Larger");
  assert.equal(await width("#panel"), 431);
  await click(page, "Reset width");
  assert.equal(await width("#panel"), 387);
  await rail.press("Home");
  assert.equal(await width("#rail"), 208);
  const grip = await rail.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 100);
  await page.mouse.down();
  await page.mouse.move(350, grip.y + 100);
  await page.mouse.up();
  assert.equal(await width("#rail"), 320);
  await rail.dblclick();
  assert.equal(await width("#rail"), 248);
  await review.press("Home");
  assert.equal(await width("#panel"), 360);
  assert.equal(await review.getAttribute("aria-valuenow"), "360");
});

test("review history returns to the draft and only restores a safe root in the current project", async (t) => {
  const fixture = await ownerPage(t);
  const { page, folder } = fixture;
  await repository(folder);
  const { change } = await prepareProjectChange(t, fixture);
  const url = page.url();
  await page.locator("#prompt").fill("Private prompt");
  await click(page, "Files");
  await click(page, "note.txt");
  await btn(page, "Download").waitFor();
  assert.equal(page.url(), url);
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify(history.state)),
    /note\.txt|Private prompt|project/,
  );
  await page.goBack();
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.equal(page.url(), url);
  assert.equal(await page.locator("#prompt").inputValue(), "Private prompt");
  await page.goForward();
  await btn(page, "Upload here").waitFor();
  assert.equal(await btn(page, "Download").count(), 0);
  await click(page, "Changes");
  await page.locator("#panelbody .checkoutNote").waitFor();
  await page.goBack();
  await page.locator("#panel").waitFor({ state: "hidden" });
  await change();
  await page.goForward();
  await page.getByText(/Review unavailable/).waitFor();
  assert.equal(await page.locator("#panel").isVisible(), false);
  assert.equal(await page.locator("#prompt").inputValue(), "Private prompt");
});

test("the review overlay leaves one active reading surface and preserves a dirty document", async (t) => {
  const { page } = await ownerPage(t);
  await click(page, "Welcome");
  await click(page, "Edit");
  await page.locator("#editor").fill("Keep this edit");
  await click(page, "Files");
  for (const width of [320, 760, 1024, 1199, 1200]) {
    await page.setViewportSize({ width, height: 568 });
    await page.waitForFunction(
      (width) =>
        document.querySelector("#room").inert === width < 1200 &&
        !!document.querySelector("#rail").clientWidth === width >= 1024,
      width,
    );
    const box = await btn(page, "Close panel").boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width);
  }
  await page.goBack();
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#editor").inputValue(), "Keep this edit");
  await page.goForward();
  await btn(page, "Close panel").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#editor").inputValue(), "Keep this edit");
  assert.equal(
    await btn(page, "Files").evaluate((el) => el === document.activeElement),
    true,
  );
});

test("review destinations keep the session draft while reading the current plan", async (t) => {
  const { page, api, requests } = await ownerPage(t, {
    respond: () => ({
      text: "# Release\n\nRead the new guide.\n\n## Verification\nCheck it.",
    }),
  });
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "plan",
    id: 2,
    text: "Prepare release",
  });
  await click(page, "Prepare release");
  await btn(page, "Review plan").waitFor();
  await page.locator("#prompt").fill("My feedback");
  await click(page, "Files");
  await click(page.locator("#panel"), "Plan");
  await page
    .locator("#panel article")
    .getByText("Read the new guide.")
    .waitFor();
  assert.equal(
    await page.locator(".destinations [aria-current]").textContent(),
    "Plan",
  );
  await page.goBack();
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#prompt").inputValue(), "My feedback");
  assert.equal(new URL(page.url()).hash, "#" + id);
  await page.goForward();
  await page
    .locator("#panel article")
    .getByText("Read the new guide.")
    .waitFor();
  assert.equal(requests.length, 1);
});

test("review leaves the same message in view and ignores late file reads after switching", async (t) => {
  const { page, api, folder } = await ownerPage(t);
  const token = await browserToken(page);
  await repository(folder);
  const { destination: id } = await api(token, {
    op: "message",
    id: 2,
    kind: "session",
    requestId: "start",
    text: "Read from here",
  });
  for (let i = 0; i < 20; i++)
    await api(token, {
      op: "message",
      id,
      requestId: "note" + i,
      text:
        "Message " +
        i +
        " · " +
        "The release checklist will need a second look. ".repeat(6),
    });
  await page.setViewportSize({ width: 1280, height: 768 });
  await click(page, "Read from here");
  const message = page.locator("[data-event]").nth(6);
  // Let the initial scroll to the latest message finish before choosing
  // an earlier reading position.
  await message.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await message.evaluate((el) => el.scrollIntoView({ block: "start" }));
  const y = async () => Math.round((await message.boundingBox()).y);
  await until(async () => (await y()) >= 0);
  const start = await y();
  const { promise, resolve } = Promise.withResolvers();
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op === "files") await promise;
    await route.continue();
  });
  const loaded = apiResponse(page, "files");
  await click(page, "Files");
  try {
    await click(page, "Changes");
    await page.locator("#panelbody .checkoutNote").waitFor();
    const split = await y();
    assert.ok(
      Math.abs(split - start) <= 1,
      "Split moved message from " + start + " to " + split,
    );
  } finally {
    resolve();
  }
  await loaded;
  assert.equal(await btn(page, "Upload here").count(), 0);
  await page.goBack();
  await page.locator("#panel").waitFor({ state: "hidden" });
  const restored = await y();
  assert.ok(
    Math.abs(restored - start) <= 1,
    "Back moved message from " + start + " to " + restored,
  );
});
