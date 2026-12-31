import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, mkdir, writeFile, unlink } from "node:fs/promises";
import { repository, until } from "../fixture.mjs";
import {
  agent,
  setup,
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
  const page = await newPage(t, {
    viewport: { width: 1100, height: 780 },
  });
  page.setDefaultTimeout(7500);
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
  assert.equal(await page.locator("#editor").evaluate((el) => el.scrollTop), 0);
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
  await page.waitForFunction(() => {
    const dialog = document.querySelector("#modal");
    return (
      !dialog.open &&
      !dialog.contains(document.activeElement) &&
      document.activeElement !== document.body
    );
  });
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
  await click(peer, "Set Participant");
  assert.equal((await changed).status(), 200);
  allowApiFailure(page, "inherit", 409);
  const conflict = apiResponse(page, "inherit");
  await role.selectOption("-1");
  await click(page, "Set Inherit");
  assert.equal((await conflict).status(), 409);
  await page.getByText(/Access changed/).waitFor();
  assert.equal(await role.inputValue(), "2");
  await api(admin.token, { op: "state", id: 3, name: "presence" });
  const accepted = apiResponse(page, "inherit");
  await role.selectOption("-1");
  await click(page, "Set Inherit");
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

test("Changes only shows the tidy desk after a complete checkout read", async (t) => {
  const { page, folder } = await ownerPage(t);
  const git = await repository(folder);
  git("reset", "--hard", "HEAD");
  await unlink(join(folder, "extra.txt"));
  const panel = page.locator("#panel");
  const scene = panel.locator(".scene");
  await page.keyboard.press("Control+k");
  await page.locator("#query").fill("> show changes");
  await page.getByRole("option", { selected: true }).click();
  await panel.getByText("No changes", { exact: true }).waitFor();
  await scene.waitFor();
  assert.equal(await scene.getAttribute("aria-hidden"), "true");
  await writeFile(join(folder, ".env"), "private");
  await click(panel, "Refresh");
  await panel.getByText("Review incomplete").waitFor();
  assert.ok(await scene.isHidden());
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "changes")
      return route.continue();
    await route.fulfill({ json: { files: [], history: [] } });
  });
  await click(panel, "Refresh");
  await panel.getByText("Review incomplete").waitFor();
  assert.ok(await scene.isHidden());
  await page.unroute("**/api");
  await writeFile(join(folder, "new.txt"), "A real result");
  await click(panel, "Refresh");
  await panel.getByText("new.txt").waitFor();
  assert.ok(await scene.isHidden());
});

test("Changes carries line references across hunks without sending the draft", async (t) => {
  const { page, folder } = await ownerPage(t);
  const git = await repository(folder);
  const file = join(folder, "note.txt");
  const lines = Array.from({ length: 24 }, (_, i) => "Line " + (i + 1));
  await writeFile(file, lines.join("\n") + "\n");
  git("add", "note.txt");
  git(
    "-c",
    "user.email=test@example.org",
    "-c",
    "user.name=Test",
    "commit",
    "-qm",
    "Initial",
  );
  lines.splice(2, 1, "First", "Second");
  await writeFile(file, lines.join("\n") + "\n");
  git("add", "note.txt");
  lines[19] = "Changed";
  await writeFile(file, lines.join("\n") + "\n");
  const prompt = page.locator("#prompt");
  await prompt.fill("Review this");
  const mutations = [];
  page.on("request", (r) => {
    if (!r.url().endsWith("/api")) return;
    const { op } = r.postDataJSON();
    if (!["state", "changes", "files"].includes(op)) mutations.push(op);
  });
  await click(page, "Files");
  await click(page, "Changes");
  const panel = page.locator("#panel");
  const patch = panel.locator('[data-act="patch"][data-id="note.txt"]');
  assert.match(await patch.innerText(), /Staged.*Unstaged/i);
  await patch.click();
  await panel.getByText("Working tree vs. HEAD").waitFor();
  assert.equal(await panel.getByText("Reading repository…").count(), 0);
  const old = panel.getByRole("button", { name: "Old line 3 · -Line 3" });
  await old.waitFor();
  await panel
    .getByRole("button", { name: "Old line 4, new line 5 ·  Line 4" })
    .waitFor();
  await click(panel, "Next hunk");
  const changed = panel.getByRole("button", { name: "New line 20 · +Changed" });
  await changed.waitFor();
  const hunk = panel.locator(".hunk").last();
  assert.ok(
    await hunk.evaluate(
      (el) =>
        el.getBoundingClientRect().top >=
        el.closest("#panelbody").getBoundingClientRect().top,
    ),
  );
  await changed.press("Enter");
  await click(panel, "Insert reference");
  await until(async () => (await prompt.inputValue()).includes("note.txt"));
  assert.equal(
    await prompt.inputValue(),
    "Review this\nnote.txt · new line 20",
  );
  await btn(page, "Ask agent").waitFor();
  assert.deepEqual(mutations, []);
  await click(panel, "Previous hunk");
  await old.click();
  await click(panel, "Back");
  await click(panel, "Browse files");
  await panel.getByText("Staged · Unstaged").waitFor();
});

test("Changes distinguishes binary, empty, incomplete and replaced patches", async (t) => {
  const { page, folder } = await ownerPage(t);
  await repository(folder);
  const panel = page.locator("#panel");
  const open = async () => {
    await click(panel, "Changes");
    await panel.locator('[data-act="patch"][data-id="note.txt"]').click();
  };
  const first =
    "diff --git a/note.txt b/note.txt\r\n@@ -4,3 +4,4 @@\r\n context\r\n-old\r\n+new\r\n";
  const tail = "+é\r\n next\r\n";
  let patch = "Binary files a/note.txt and b/note.txt differ\n";
  let replace = false;
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "changes" || !body.text) return route.continue();
    if (body.after) {
      assert.equal(body.after, Buffer.byteLength(first));
      assert.equal(body.cursor, "version");
      if (replace)
        return route.fulfill({
          status: 409,
          json: { error: "Patch replaced" },
        });
      return route.fulfill({ json: { patch: tail } });
    }
    await route.fulfill({
      json: {
        patch,
        files: [{ path: "note.txt", status: "MM" }],
        ...(patch === first
          ? {
              patchTruncated: true,
              patchCursor: "version",
              nextOffset: Buffer.byteLength(first),
            }
          : {}),
      },
    });
  });
  await click(page, "Files");
  await open();
  await panel.getByText("Binary file · No text comparison.").waitFor();
  await panel.getByText("Raw patch and metadata").click();
  assert.equal(await panel.locator("pre").textContent(), patch);
  assert.equal(await btn(panel, "Insert reference").count(), 0);
  patch = "";
  await open();
  await panel.getByText("This file no longer has changes.").waitFor();
  patch = "@@ malformed @@\n+unproved\n";
  await open();
  await panel.getByText(/Unknown line numbers/).waitFor();
  assert.equal(
    await panel.getByRole("button", { name: /unproved/ }).count(),
    0,
  );
  patch = first;
  await open();
  await page.setViewportSize({ width: 320, height: 568 });
  await click(panel, "Next page");
  await panel.getByRole("button", { name: "New line 6 · +é" }).waitFor();
  await panel
    .getByRole("button", { name: "Old line 6, new line 7 ·  next" })
    .click();
  await panel.getByLabel("Reference side").selectOption("old");
  assert.equal(
    await panel.getByText("Old line 6", { exact: true }).isVisible(),
    true,
  );
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 1440, height: 900 });
  await open();
  replace = true;
  allowApiFailure(page, "changes", 409);
  await click(panel, "Next page");
  await panel.getByText(/patch changed or is unavailable/).waitFor();
  await panel.getByRole("button", { name: "Old line 5 · -old" }).click();
  assert.equal(await btn(panel, "Insert reference").count(), 0);
  await panel.getByText("Raw patch and metadata").click();
  assert.equal(await panel.locator(".rawPatch pre").textContent(), first);
});

test("Changes limits references to local copy in a team draft", async (t) => {
  const { page, folder } = await ownerPage(t);
  await repository(folder);
  await click(page, "Ask agent");
  await click(page, "Message team");
  await page.locator("#prompt").fill("For the team");
  await click(page, "Files");
  await click(page, "Changes");
  const panel = page.locator("#panel");
  await panel.locator('[data-act="patch"][data-id="note.txt"]').click();
  await panel.getByRole("button", { name: "Old line 1 · -Old line" }).click();
  await btn(panel, "Copy reference").waitFor();
  assert.equal(await btn(panel, "Insert reference").count(), 0);
  assert.equal(await page.locator("#prompt").inputValue(), "For the team");
});

test("Files keeps the loaded tree, filter and draft across a source preview", async (t) => {
  const { page, folder } = await ownerPage(t);
  await repository(folder);
  await mkdir(join(folder, "src", "utils"), { recursive: true });
  const source = '{"value":"<img src=x>' + "あ".repeat(900) + '"}\r\n';
  await writeFile(join(folder, "src", "utils", "note.json"), source);
  await writeFile(join(folder, "note.json"), "{}");
  await writeFile(join(folder, "data.bin"), Buffer.from([0]));
  const calls = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "files")
      calls.push(r.postDataJSON().text);
  });
  const panel = page.locator("#panel");
  const prompt = page.locator("#prompt");
  await prompt.fill("Review the release");
  await click(page, "Files");
  await page.setViewportSize({ width: 320, height: 568 });
  const tree = panel.getByRole("tree");
  const src = tree.getByRole("treeitem", { name: "src" });
  await src.press("ArrowRight");
  await tree.getByRole("treeitem", { name: "utils" }).press("ArrowRight");
  const filter = panel.getByLabel("Filter loaded names");
  await filter.fill("note.json");
  const matches = tree.getByRole("treeitem", { name: "note.json" });
  await matches.nth(1).waitFor();
  assert.equal(await matches.count(), 2);
  assert.equal(await tree.getByText(".git").count(), 0);
  await matches.first().press("Enter");
  await panel.getByText("src / utils / note.json", { exact: true }).waitFor();
  const code = panel.locator("pre");
  assert.equal(await code.textContent(), source);
  assert.equal(await code.locator("img").count(), 0);
  assert.ok(await code.evaluate((el) => el.scrollWidth > el.clientWidth));
  assert.ok(await panel.evaluate((el) => el.scrollWidth === el.clientWidth));
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (s) => (window.copied = s) },
    });
  });
  await click(panel, "Copy code");
  assert.equal(await page.evaluate(() => window.copied), source);
  await click(panel, "Back");
  assert.equal(await filter.inputValue(), "note.json");
  assert.equal(await matches.first().getAttribute("aria-current"), "true");
  assert.ok(
    await matches.first().evaluate((el) => el === document.activeElement),
  );
  assert.deepEqual(calls, ["", "src", "src/utils", "src/utils/note.json"]);
  await filter.fill("missing");
  await panel.getByText(/No matching loaded names/).waitFor();
  await filter.fill("");
  await click(panel, "data.bin");
  await panel.getByText("Binary file").waitFor();
  await click(panel, "Back");
  await page.setViewportSize({ width: 1440, height: 900 });
  await click(panel, "note.txt");
  await panel.locator("pre").waitFor();
  assert.ok(await tree.isVisible());
  const browserBox = await panel.locator(".fileBrowser").boundingBox();
  const previewBox = await panel.locator(".filePreview").boundingBox();
  assert.equal(browserBox.y, previewBox.y);
  assert.ok(browserBox.x + browserBox.width <= previewBox.x);
  await click(panel, "Close panel");
  assert.equal(await prompt.inputValue(), "Review the release");
});

test("Files distinguishes unavailable folders, hidden entries and unsupported previews", async (t) => {
  const { page, folder } = await ownerPage(t);
  await mkdir(join(folder, "empty"));
  await mkdir(join(folder, "gone"));
  await writeFile(join(folder, "large.txt"), "a".repeat(512 * 1024 + 1));
  await writeFile(join(folder, "missing.txt"), "Will disappear");
  const panel = page.locator("#panel");
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "files") return route.continue();
    if (body.text === "gone") {
      allowApiFailure(page, "files", 404);
      return route.fulfill({
        status: 404,
        json: { error: "Folder disappeared" },
      });
    }
    if (body.text) return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    json.files.push({ name: ".git", directory: true });
    await route.fulfill({ response, json });
  });
  await click(page, "Files");
  await panel.getByText("Git internals hidden.").waitFor();
  assert.equal(await panel.getByText(".git", { exact: true }).count(), 0);
  await click(panel, "empty");
  await panel.getByText("Empty folder").waitFor();
  assert.equal(
    await panel
      .getByRole("treeitem", { name: "empty" })
      .getAttribute("aria-expanded"),
    null,
  );
  await click(panel, "gone");
  await panel.getByText(/Cannot list this folder/).waitFor();
  await panel.getByText("Details", { exact: true }).click();
  await panel.getByText("Folder disappeared").waitFor();
  await click(panel, "large.txt");
  await panel.getByText(/preview limit is 512 KiB/).waitFor();
  await click(panel, "Back");
  await unlink(join(folder, "missing.txt"));
  allowApiFailure(page, "files", 400);
  await click(panel, "missing.txt");
  await panel.getByText(/Cannot open this file/).waitFor();
  assert.equal(await btn(panel, "Download").count(), 0);
});

test("Files discards a delayed preview after a project switch", async (t) => {
  const fixture = await ownerPage(t);
  const { page, folder } = fixture;
  const { change } = await prepareProjectChange(t, fixture);
  await writeFile(join(folder, "secret.txt"), "Old project contents");
  const { promise, resolve } = Promise.withResolvers();
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "files" || !body.text) return route.continue();
    const response = await route.fetch();
    resolve();
    await change();
    await route.fulfill({ response });
  });
  await click(page, "Files");
  await click(page, "secret.txt");
  await promise;
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#panel").textContent(), "");
});

test("keyboard help follows live workspace and machine permissions", async (t) => {
  const { page, base, api } = await ownerPage(t);
  const owner = await browserToken(page);
  const { id } = await api(owner, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Shortcut fixture",
  });
  const guest = await api("", {
    op: "join",
    name: "Reader",
    token: (await api(owner, { op: "invite", id, role: 1 })).token,
  });
  const peer = await anotherDevice(t, page, base + "/#" + id, guest.token);
  const help = peer.getByRole("dialog", { name: "Keyboard shortcuts" });
  await click(peer, "Keyboard shortcuts");
  await help.waitFor();
  assert.match(await help.innerText(), /Search/);
  assert.doesNotMatch(await help.innerText(), /Composing|Terminal|Editing/i);
  await api(owner, { op: "grant", id, subject: guest.id, role: 2 });
  await api(owner, { op: "work", subject: guest.id, flag: true });
  await help.getByText("Composing").waitFor();
  await help.getByText("F6").waitFor();
  await api(owner, { op: "work", subject: guest.id, flag: false });
  await help.waitFor({ state: "hidden" });
  await click(peer, "Keyboard shortcuts");
  await help.getByText("Composing").waitFor();
  assert.doesNotMatch(await help.innerText(), /Terminal|F6/);
  await api(owner, { op: "grant", id, subject: guest.id, role: 1 });
  await help.waitFor({ state: "hidden" });
  await click(peer, "Keyboard shortcuts");
  await help.waitFor();
  assert.doesNotMatch(await help.innerText(), /Composing|Terminal|Editing/i);
});
