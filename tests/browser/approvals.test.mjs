import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import {
  repeatCommand,
  repeatModel,
  repeatRunner,
} from "../repeat-fixture.mjs";
import { repository, until } from "../fixture.mjs";
import {
  agent,
  browserName,
  btn,
  click,
  toolReview,
  newPage,
  snap,
  ownerPage,
  readingPage,
  browserToken,
  anotherDevice,
  apiResponse,
  pairedTurn,
} from "./helpers.mjs";

test("delivery inspection follows the visible records through a lost reply and another turn", async (t) => {
  const fixtures = JSON.parse(
    await readFile(new URL("../delivery.json", import.meta.url), "utf8"),
  );
  const { base, token, call, requests } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    name: "Delivery",
    kind: "session",
  });
  const page = await newPage(t, {
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(7500);
  await page.addInitScript(
    (token) => localStorage.setItem("bloodwaffle.auth", token),
    token,
  );
  let step = 0;
  const sends = [];
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (["steer", "follow_up", "prompt"].includes(body.op)) sends.push(body.op);
    if (body.op !== "state" || body.id !== id) return route.continue();
    // Replace only the selected transcript. Preserve the server's actual
    // selection and permissions, including its response to revocation.
    const response = await route.fetch({
      postData: { ...body, after: 0, cursor: "" },
    });
    const state = await response.json();
    if (state.selected === id) {
      state.events = fixtures[step].events.map((event) => ({
        author: 1,
        name: "Owner",
        detail: "",
        time: 0,
        ...event,
      }));
      const current = state.rows.find((row) => row.id === id);
      current.running = step < 3 || step === 4;
      state.live.turn = current.running ? (step === 4 ? "later" : "first") : "";
    }
    return route.fulfill({ response, json: state });
  });
  await page.goto(base + "/#" + id);
  const summary = page.getByRole("button", { name: /· \d+ in view/ });
  const list = page.getByRole("dialog", { name: "Message delivery" });
  const rows = list.getByRole("listitem");
  const labels = () => rows.locator("strong").allTextContents();
  const show = async (n) => {
    step = n;
    await until(
      async () =>
        JSON.stringify(await labels()) ===
        JSON.stringify(fixtures[step].expected),
    );
    assert.deepEqual(
      await rows
        .locator("button")
        .evaluateAll((buttons) => buttons.map((b) => Number(b.dataset.id))),
      fixtures[step].ids,
    );
  };
  await summary.waitFor();
  assert.match(await summary.innerText(), /3 in view/);
  assert((await summary.boundingBox()).height >= 44);
  await summary.tap();
  await show(0);
  assert.match(await list.innerText(), /Next <step>/);
  assert.equal(await list.locator("step").count(), 0);
  const second = rows.nth(1).getByRole("button");
  await second.focus();
  await show(1);
  await show(2);
  assert(await second.evaluate((node) => node === document.activeElement));
  await show(3);
  assert.match(
    await list.getByRole("status").innerText(),
    /Delivery unconfirmed.*Unsent/,
  );
  assert.match(
    await list.innerText(),
    /Check the session before sending again/,
  );
  assert.equal(
    await list.getByRole("button", { name: /retry|resend/i }).count(),
    0,
  );
  await page.reload();
  await summary.waitFor();
  assert.match(await summary.innerText(), /2 in view/);
  await click(page, "Attach files");
  await click(page.getByRole("menu"), "Welcome");
  const chip = page.locator("#attachment button");
  await chip.waitFor();
  await summary.click();
  await until(async () => (await rows.count()) === 2);
  assert.deepEqual(await labels(), fixtures[3].expected.slice(1));
  await show(4);
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await summary.click();
  await show(4);
  await rows.first().getByRole("button").press("Enter");
  assert.equal(
    await page.evaluate(() => document.activeElement.dataset.event),
    "12",
  );
  await summary.focus();
  step = 5;
  await summary.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement.id), "prompt");
  assert.match(await chip.innerText(), /Welcome/);
  assert.deepEqual(sends, []);
  assert.equal(requests.length, 0);
});

test("a teammate can review their request status while only eligible reviewers see a decision", async (t) => {
  const { page, base, api, requests } = await ownerPage(t);
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Request inbox",
  });
  const guest = await api("", {
    op: "join",
    name: "Sam",
    token: (await api(token, { op: "invite", id, role: 2 })).token,
  });
  const peer = await anotherDevice(t, page, base + "/#" + id, guest.token);
  await page.goto(base + "/#" + id);
  const draft = page.locator("#prompt");
  await draft.fill("Keep writing");
  await api(guest.token, { op: "request", id, text: "Check changes" });
  const strip = page.getByRole("region", { name: "Pending review" });
  await strip.getByText("Sam requested a run").waitFor();
  assert(await draft.evaluate((el) => document.activeElement === el));
  await peer.locator(".entry.request").waitFor();
  assert.equal(await btn(peer, "Review request").count(), 0);
  assert.equal(await peer.getByText(/localtest\/test-model/).count(), 0);
  await click(strip, "Review request");
  const review = page.getByRole("dialog");
  await review.getByText("Check changes").waitFor();
  await click(review, "Review later");
  await click(strip, "Review request");
  const answer = apiResponse(page, "dismiss");
  await click(review, "Decline");
  const body = (await answer).request().postDataJSON();
  assert.equal(body.id, id);
  assert.ok(body.subject);
  await strip.waitFor({ state: "hidden" });
  assert.equal(await draft.inputValue(), "Keep writing");
  assert.equal(requests.length, 0);
});

test("trusting instructions still shows the Git execution reason before running a local query", async (t) => {
  const { page, folder, api } = await ownerPage(t, {
    respond: (_, round) =>
      round === 1
        ? { calls: [{ name: "bash", args: { command: "git status" } }] }
        : { text: "Done." },
  });
  const token = await browserToken(page);
  await api(token, { op: "defaults", id: 2, folder, flag: true });
  await page.locator("#prompt").fill("Check this checkout");
  await click(page, "Send");
  await toolReview(page, "Run this command?").click();
  const review = page.getByRole("dialog");
  await review
    .getByText(/Git may run commands from project configuration/)
    .waitFor();
  await click(review, "Decline");
  await page.getByText("Done.", { exact: true }).waitFor();
});

test("plan approval rechecks the exact document before the next poll and ignores a dismissed read", async (t) => {
  const first = "# Plan\n\nFirst.\n\n## Verification\nRun the tests.";
  const { page, api, requests } = await ownerPage(t, {
    reasoning: true,
    respond: () => ({ text: first }),
  });
  const owner = await browserToken(page);
  const { id } = await api(owner, { op: "plan", id: 2, text: "Preflight" });
  await click(page, "Preflight");
  await btn(page, "Review plan").waitFor();
  const doc = (await api(owner, { op: "state", id })).actions.find(
    (a) => a.op === "open",
  ).id;
  await api(owner, {
    op: "edit",
    id: doc,
    version: 1,
    text: first.replace("First.", "Second."),
  });
  // Force the new revision into the session before pausing normal polling.
  await page.reload();
  await btn(page, "Review plan").waitFor();
  let hold = false,
    posts = 0;
  let resolve;
  const barrier = new Promise((done) => {
    resolve = done;
  });
  t.after(() => resolve());
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "state" && body.kind === "delta")
      return route.fulfill({ status: 204 });
    if (body.op === "history")
      return route.fulfill({
        json: { versions: [{ version: 2, time: 1 }], text: "" },
      });
    if (body.op === "approve-plan") posts++;
    if (hold && body.op === "state" && body.kind === "review") await barrier;
    return route.continue();
  });
  const history = apiResponse(page, "history");
  await click(page, "Review plan");
  await history;
  const pane = page.locator("#panel");
  await btn(pane, "Review v2").waitFor();
  assert.equal(await pane.getByText("Compare revisions").count(), 0);
  assert.doesNotMatch(await pane.innerText(), /First\./);
  await click(pane, "Review v2");
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/Second\./).waitFor();
  const preflight = page.waitForRequest(
    (r) => r.url().endsWith("/api") && r.postDataJSON().kind === "review",
  );
  const checked = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api") && r.request().postDataJSON().kind === "review",
  );
  hold = true;
  await click(dialog, "Approve v2 and implement");
  await preflight;
  await page.keyboard.press("Escape");
  hold = false;
  resolve();
  await checked;
  await click(pane, "Review v2");
  await dialog.getByText(/Second\./).waitFor();
  await api(owner, { op: "defaults", id: 2, thinking: "low" });
  await click(dialog, "Approve v2 and implement");
  await dialog.getByText(/changed.*review again/i).waitFor();
  assert.ok(await btn(dialog, "Approve v2 and implement").isDisabled());
  assert.equal(posts, 0);
  assert.equal(requests.length, 1);
});

test("the local deadline closes an open decision without issuing an answer", async (t) => {
  const { page, id, first, api, snapshot } = await pairedTurn(t, true);
  const decisions = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "dialog")
      decisions.push(r.postDataJSON());
  });
  const review = page.getByRole("dialog");
  await toolReview(page, "Write this file?").click();
  await review.waitFor();
  const button = await btn(review, "Allow once").elementHandle();
  const loaded = Promise.withResolvers();
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "state" || body.id !== id) return route.continue();
    const response = await route.fetch();
    if (response.status() === 204) return route.fulfill({ response });
    const json = await response.json();
    json.live.approvalMs = 90;
    await route.fulfill({ response, json });
    loaded.resolve();
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await loaded.promise;
  await review.waitFor({ state: "hidden" });
  await page
    .getByRole("region", { name: "Pending review" })
    .waitFor({ state: "hidden" });
  await button.evaluate((el) => el.click());
  assert.deepEqual(decisions, []);
  assert.deepEqual((await snapshot()).live.dialogs, first.dialogs);
  await api(await browserToken(page), { op: "abort", id });
  await btn(page, "Stop agent").waitFor({ state: "hidden" });
});

test("a submitted approval stays inert until the next decision has loaded", async (t) => {
  const { page, first } = await pairedTurn(t, true);
  const review = page.getByRole("dialog");
  const previous = await toolReview(page, "Write this file?").elementHandle();
  await toolReview(page, "Write this file?").click();
  await review.getByText("Attempt 1", { exact: true }).waitFor();
  const decisions = [];
  const hold = Promise.withResolvers();
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "dialog") decisions.push(body);
    if (body.op === "state" && decisions.length) await hold.promise;
    await route.continue();
  });
  try {
    const refresh = page.waitForRequest((request) => {
      if (!request.url().endsWith("/api")) return false;
      const body = request.postDataJSON();
      return body.op === "state" && body.after === 0;
    });
    await click(review, "Decline");
    await refresh;
    assert.ok(await review.isVisible(), "A stale approval was exposed");
    assert.ok(await review.locator("form").evaluate((form) => form.inert));
    await review.locator("form").evaluate((form) => {
      form.requestSubmit();
      form.querySelector("[data-act=agent-dialog-cancel]").click();
    });
    await page.keyboard.press("Escape");
    await review.waitFor({ state: "hidden" });
    await toolReview(page, "Write this file?").click();
    await page.getByText("Updating approvals…").waitFor();
    assert.ok(!(await review.isVisible()), "The submitted decision reopened");
  } finally {
    hold.resolve();
  }
  await previous.waitForElementState("hidden");
  await toolReview(page, "Write this file?").click();
  await review.getByText("Attempt 2", { exact: true }).waitFor();
  await click(review, "Decline");
  await page.getByText("Working 3", { exact: true }).waitFor();
  assert.equal(decisions.length, 2);
  assert.equal(decisions[0].name, first.dialogs[0].id);
  assert.notEqual(decisions[1].name, decisions[0].name);
  assert.ok(decisions.every((body) => !body.flag && body.token === first.turn));
});

test("tool previews preserve multiline commands, literal writes, separate edits and redaction", async (t) => {
  const command = "printf '%s' '<b>Hello</b>'\nprintf '%s' 'line two'";
  const content =
    "\n\t<mark>literal</mark> & \\path\r\n" + "  line  \n".repeat(90);
  const edits = [
    { oldText: "before\n\t<em>hi</em>", newText: "after\n   \n" },
    { oldText: "discard", newText: "" },
  ];
  const { page, api } = await ownerPage(t, {
    respond(_, turn) {
      if (turn === 1)
        return {
          calls: [
            { name: "bash", args: { command, timeout: 5 } },
            { name: "write", args: { path: "note.txt", content } },
            { name: "edit", args: { path: "note.txt", edits } },
            {
              name: "write",
              args: {
                path: "config.txt",
                content:
                  "password='synthetic-value-only'\nX-Api-Key: >2-\n    fixture-first\n  fixture-last\nvisible: yes",
              },
            },
          ],
        };
      return { text: "Reviews complete" };
    },
  });
  const token = await browserToken(page);
  await api(token, {
    op: "coding",
    id: 2,
    coding: { own: true, confirm: true },
  });
  const decisions = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "dialog")
      decisions.push(r.postDataJSON());
  });
  await page.locator("#prompt").fill("Preview these changes");
  await click(page, "Send");
  const review = page.getByRole("dialog");
  const block = (name) => review.getByRole("region", { name, exact: true });
  const decline = async (reason = "") => {
    assert.ok(await btn(review, "Allow once").isVisible());
    if (reason) await review.getByLabel("Reason for declining").fill(reason);
    await click(review, "Decline");
    await review.waitFor({ state: "hidden" });
  };
  await toolReview(page, "Run this command?").click();
  await review.getByText(/left$/).waitFor();
  assert.match(await review.innerText(), /multi-line command/);
  assert.equal(await block("Command").textContent(), command);
  assert.match(await review.innerText(), /5 seconds/);
  await decline();
  await toolReview(page, "Write this file?").click();
  const write = block("File contents");
  assert.match(
    await review.innerText(),
    /asks for approval before every write/,
  );
  assert.equal(await write.textContent(), content);
  assert.equal(await block("Path").textContent(), "note.txt");
  assert.equal(await review.locator("mark, b, em").count(), 0);
  await write.focus();
  await page.keyboard.press("PageDown");
  await until(() => write.evaluate((el) => el.scrollTop > 0));
  await decline();
  await toolReview(page, "Apply this edit?").click();
  for (const [index, edit] of edits.entries()) {
    const label = "Replacement " + (index + 1);
    assert.equal(
      await block(label + " · Old text").textContent(),
      edit.oldText,
    );
    assert.equal(
      await block(label + " · New text").textContent(),
      edit.newText,
    );
  }
  assert.equal(await review.locator("em").count(), 0);
  await snap(page, "tool-edits");
  await page.setViewportSize({ width: 360, height: 690 });
  assert.ok(await review.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.ok(
    await btn(review, "Decline").evaluate(
      (el) =>
        el.getBoundingClientRect().bottom <=
        el.closest("dialog").getBoundingClientRect().bottom,
    ),
  );
  await snap(page, "tool-edits-mobile");
  await decline();
  await toolReview(page, "Write this file?").click();
  assert.match(await block("File contents").textContent(), /\[redacted\]/);
  assert.match(await block("File contents").textContent(), /visible: yes/);
  assert.doesNotMatch(await review.innerText(), /fixture-(first|last)/);
  assert.ok(!(await review.innerText()).includes("synthetic-value-only"));
  const reason = "Keep the existing configuration.";
  await decline(reason);
  await page.getByText("Reviews complete", { exact: true }).waitFor();
  assert.equal(decisions.length, 4);
  assert.equal(new Set(decisions.map((d) => d.name)).size, 4);
  for (const d of decisions) {
    assert.ok(d.token);
    assert.equal(d.kind, "decline");
    assert.equal(Object.hasOwn(d, "flag"), false);
  }
  assert.deepEqual(
    decisions.map((d) => d.text),
    ["", "", "", reason],
  );
});

test("tool previews with malformed, withheld or unknown data support only decline", async (t) => {
  const { page, api } = await ownerPage(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [0, 1, 2, 3].map((i) => ({
              name: "write",
              args: { path: "test.txt", content: String(i) },
            })),
          }
        : { text: "Declined all" },
  });
  const token = await browserToken(page);
  await api(token, {
    op: "coding",
    id: 2,
    coding: { own: true, confirm: true },
  });
  const hidden = "never-render-this";
  const samples = [
    '{"secret":"' + hidden,
    JSON.stringify({ withheld: true, path: "test.txt", content: hidden }),
    JSON.stringify({ unsupported: hidden }),
    JSON.stringify({ path: "test.txt", content: { other: hidden } }),
  ];
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "state") return route.continue();
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response });
    const json = await response.json();
    // Older servers omit typed decisions. An unreadable preview still allows
    // the legacy refusal and never emits an affirmative decision.
    json.capabilities = json.capabilities?.filter((c) => c !== "decisions");
    for (const d of json.live.dialogs)
      d.message = samples[Number(JSON.parse(d.message).content)];
    await route.fulfill({ response, json });
  });
  await page.locator("#prompt").fill("Review incomplete previews");
  await click(page, "Send");
  const review = page.getByRole("dialog");
  for (const _ of samples) {
    await toolReview(page, "Write this file?").click();
    await review.getByText(/No safe preview/).waitFor();
    assert.ok(!(await review.innerText()).includes(hidden));
    assert.equal(await review.locator('[type="submit"]').count(), 0);
    await review.locator("form").evaluate((form) => form.requestSubmit());
    const decision = apiResponse(page, "dialog");
    await click(review, "Decline");
    const body = (await decision).request().postDataJSON();
    assert.equal(body.kind, "cancel");
    assert.equal(body.flag, false);
    assert.equal(body.text, "");
    await review.waitFor({ state: "hidden" });
  }
  await page.getByText("Declined all", { exact: true }).waitFor();
});

test("incomplete verification stays visible before selectable records and clears on a new turn", async (t) => {
  const source =
    "Passed · syntax · bash -n ok.sh\nFailed · syntax · bash -n bad.sh\nUnverified · <bad.sh>";
  const entry = (id, kind, text, author = 0) => ({
    id,
    kind,
    text,
    author,
    name: author ? "Alex" : "Agent",
    time: 1000,
    detail: kind === "assistant" ? "<p>" + text + "</p>" : "",
  });
  const events = [
    entry(1, "prompt", "Check scripts", 1),
    entry(2, "verification", source),
    entry(3, "assistant", "Completed anyway"),
  ];
  const { page, update, original } = await readingPage(t, events);
  const evidence = page.getByRole("group", { name: "Turn evidence" });
  assert.match(
    await evidence.innerText(),
    /Verification incomplete.*Check failed/,
  );
  await evidence.getByText("Evidence", { exact: true }).press("Enter");
  assert.match(
    await evidence.innerText(),
    /Verification incomplete.*Check failed.*Passed/s,
  );
  const report = evidence.getByText(/Passed · syntax/);
  assert.equal(await report.textContent(), source);
  await report.evaluate((el) => getSelection().selectAllChildren(el));
  await update({ events: [...events, entry(4, "message", "Thanks", 2)] });
  assert.equal(await page.evaluate(() => getSelection().toString()), source);
  const rows = original.rows.map((row) =>
    row.id === original.selected ? { ...row, running: true } : row,
  );
  await update({ rows, lastRun: null });
  assert.equal(await evidence.count(), 0);
  await update({
    rows: original.rows,
    events: [
      ...events,
      entry(5, "prompt", "Retry", 1),
      entry(6, "assistant", "Last complete answer"),
      entry(
        7,
        "notice",
        "Verification was interrupted. This is the last complete answer.",
      ),
      entry(8, "notice", "Stopped."),
    ],
  });
  assert.equal(
    await page.getByRole("group", { name: "Turn outcome" }).innerText(),
    "Stopped",
  );
  assert.match(
    await evidence.innerText(),
    /Verification incomplete.*No recorded checks/,
  );
  assert.equal(
    await page.getByText("Last complete answer", { exact: true }).count(),
    1,
  );
});

test("the turn outcome and recorded evidence stay separate from the current checkout", async (t) => {
  const { base, folder, token, call, done, api } = await agent(t, {
    respond: (_, turn) =>
      turn === 1
        ? { text: "**All checks passed.**" }
        : turn === 2
          ? {
              calls: [
                {
                  name: "write",
                  args: { path: "proof.sh", content: "echo OK\n" },
                },
                { name: "bash", args: { command: "bash -n proof.sh" } },
              ],
            }
          : { text: "Done." },
  });
  await repository(folder);
  const { id } = await call("prompt", { id: 2, text: "Report progress" });
  await done(id);
  const open = async (credential) => {
    const page = await newPage(t, {
      viewport: { width: 320, height: 568 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    await page.addInitScript(
      (key) => localStorage.setItem("bloodwaffle.auth", key),
      credential,
    );
    await page.goto(base + "/#" + id);
    return page;
  };
  const page = await open(token);
  const outcome = page.getByRole("group", { name: "Turn outcome" });
  const evidence = page.getByRole("group", { name: "Turn evidence" });
  await outcome.getByText("Finished", { exact: true }).waitFor();
  assert.match(await evidence.innerText(), /No recorded checks/);
  assert.doesNotMatch(await evidence.innerText(), /passed/i);
  await call("prompt", { id, text: "Check the script" });
  const state = await done(id);
  const source = state.events.find(
    (event) => event.kind === "verification",
  ).text;
  await writeFile(join(folder, "proof.sh"), "if then\n");
  await evidence.getByText("Current status unknown", { exact: true }).waitFor();
  assert.match(
    await evidence.innerText(),
    /Verification incomplete.*Static check passed.*No confirmed behavioural tests.*Current status unknown/,
  );
  const disclosure = evidence.getByText("Evidence", { exact: true });
  await disclosure.focus();
  await page.keyboard.press("Enter");
  await evidence.getByText("Recorded checks", { exact: true }).waitFor();
  assert.ok((await evidence.innerText()).includes(source));
  assert.match(await evidence.innerText(), /Observed activity.*proof\.sh/s);
  assert.match(await evidence.innerText(), /Some paths may be missing/);
  assert.ok(await evidence.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.keyboard.press(
    browserName === "webkit" && process.platform === "darwin"
      ? "Alt+Tab"
      : "Tab",
  );
  const review = btn(page, "Review project changes");
  assert.ok(await review.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.getByText("Current project changes", { exact: true }).waitFor();
  await page.locator('[data-act="patch"][data-id="note.txt"]').waitFor();
  await page.locator('[data-act="patch"][data-id="proof.sh"]').waitFor();
  const guest = await api("", {
    op: "join",
    name: "Reader",
    token: (await call("invite", { id, role: 1 })).token,
  });
  const viewer = await open(guest.token);
  await viewer.locator(".entry.assistant").last().waitFor();
  assert.equal(
    await viewer.getByRole("group", { name: "Turn evidence" }).count(),
    0,
  );
  assert.equal(await btn(viewer, "Review project changes").count(), 0);
  assert.doesNotMatch(
    await viewer.locator("#transcript").innerText(),
    /proof\.sh|bash -n/,
  );
});

test("a replacement turn cannot inherit an approval opened over an editor", async (t) => {
  const { page, replace, snapshot } = await pairedTurn(t, true);
  await click(page, "Welcome");
  await click(page, "Edit");
  const editor = page.locator("#editor");
  await editor.fill("Unsaved work");
  const decisions = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "dialog")
      decisions.push(r.postDataJSON());
  });
  await click(page, "Review waiting tool");
  await page.locator("pre.review").filter({ hasText: "Attempt 1" }).waitFor();
  const stale = await btn(page, "Allow once").elementHandle();
  const live = await replace();
  await stale.evaluate((button) => button.click());
  await page.getByText(/approval is no longer active/).waitFor();
  assert.deepEqual(decisions, []);
  assert.deepEqual((await snapshot()).live.dialogs, live.dialogs);
  await click(page, "Review waiting tool");
  await page.locator("pre.review").filter({ hasText: "Attempt 2" }).waitFor();
  const accepted = apiResponse(page, "dialog");
  await click(page, "Decline");
  assert.equal((await accepted).status(), 200);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].token, live.turn);
  assert.equal(decisions[0].name, live.dialogs[0].id);
  assert.equal(await editor.inputValue(), "Unsaved work");
});

test("the session list and Needs you lead to live tool approvals from another space", async (t) => {
  const { page, base, id, snapshot } = await pairedTurn(t, true);
  const row = (await snapshot()).rows.find((p) => p.id === id);
  assert.equal(row.pending, 0);
  assert.equal(
    await page.locator("#bar .activity-list").innerText(),
    "Needs you",
  );
  assert.equal(
    await page
      .locator(".branch.selected .item")
      .first()
      .getAttribute("aria-description"),
    "Needs you",
  );
  await page.goto(base + "/#2");
  await btn(page, "Review tool in " + row.name)
    .first()
    .waitFor();
  await click(page, "Needs you");
  await click(page, "Tool approval · " + row.name);
  await page.waitForURL(base + "/#" + id);
  const review = page.getByRole("dialog");
  await review.getByText(/\d+:\d\d left/).waitFor();
  assert.match(await review.innerText(), /Attempt 1/);
  await click(review, "Decline");
  await review.waitFor({ state: "hidden" });
  await until(async () =>
    (await snapshot()).live.dialogs[0]?.message.includes("Attempt 2"),
  );
  await page.goto(base + "/#2");
  await btn(page, "Review tool in " + row.name)
    .first()
    .click();
  await review.getByText(/\d+:\d\d left/).waitFor();
  assert.match(await review.innerText(), /Attempt 2/);
  await click(review, "Decline");
  await page
    .locator("#shortcuts [data-id=needs] .count")
    .waitFor({ state: "hidden" });
  await btn(page, "Stop agent").waitFor();
  await click(page, "Stop agent");
});

test("a stale approval cannot answer the next dialog and a valid decision settles once", async (t) => {
  const { page, replace, folder } = await pairedTurn(t, true);
  const decisions = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "dialog")
      decisions.push(r.postDataJSON());
  });
  await toolReview(page, "Write this file?").click();
  await page.locator("pre.review").filter({ hasText: "Attempt 1" }).waitFor();
  const old = await btn(page, "Allow once").elementHandle();
  const live = await replace();
  await page
    .locator(".entry.prompt")
    .filter({ hasText: "Replacement task" })
    .waitFor();
  await page.getByText(/approval is no longer active/).waitFor();
  assert.equal(await btn(page, "Allow once").count(), 0);
  await old.evaluate((button) => button.click());
  assert.deepEqual(decisions, []);
  await toolReview(page, "Write this file?").click();
  await page.locator("pre.review").filter({ hasText: "Attempt 2" }).waitFor();
  await btn(page, "Allow once").evaluate((button) => {
    button.click();
    button.click();
    button.form.querySelector("[data-act=agent-dialog-cancel]").click();
  });
  await page.getByText("Working 3", { exact: true }).waitFor();
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].name, live.dialogs[0].id);
  assert.equal(decisions[0].token, live.turn);
  assert.equal(await readFile(join(folder, "review.txt"), "utf8"), "Attempt 2");
});

test("Needs you exposes only eligible requests and restores focus when one resolves", async (t) => {
  const { page, api, base } = await ownerPage(t);
  const token = await browserToken(page);
  const first = (
    await api(token, {
      op: "create",
      id: 2,
      kind: "session",
      name: "First request",
    })
  ).id;
  const second = (
    await api(token, {
      op: "create",
      id: 2,
      kind: "session",
      name: "Second request",
    })
  ).id;
  const invite = async (role) =>
    api("", {
      op: "join",
      name: "Guest " + role,
      token: (await api(token, { op: "invite", id: 2, role })).token,
    });
  const guest = await invite(2);
  for (const id of [first, second])
    await api(guest.token, { op: "request", id, text: "Please review" });
  const needs = btn(page, "Needs you");
  await page.locator("#shortcuts [data-id=needs]").getByText("2").waitFor();
  await click(page, "Hide sidebar");
  assert.match(
    await btn(page, "Show sidebar").getAttribute("aria-description"),
    /2/,
  );
  await click(page, "Show sidebar");
  await needs.click();
  const request = btn(page, "First request · 1 request");
  await request.focus();
  const snapshot = await api(token, { op: "state", id: first });
  const event = snapshot.events.find((e) => e.kind === "request");
  await api(token, { op: "dismiss", id: first, subject: event.id });
  await request.waitFor({ state: "detached" });
  assert(await needs.evaluate((el) => el === document.activeElement));
  await click(page, "Second request · 1 request");
  await page.waitForURL(base + "/#" + second);
  await page.locator(".entry.request").waitFor();
  const viewer = await invite(1);
  const peer = await anotherDevice(t, page, base + "/#2", viewer.token);
  await btn(peer, "Needs you").waitFor();
  await click(peer, "Needs you");
  assert.equal(
    await peer
      .locator("#tree [data-act=hit], #tree [data-act=review-tool]")
      .count(),
    0,
  );
  assert.equal(
    await peer.locator("#shortcuts [data-id=needs]").innerText(),
    "Needs you",
  );
});

test("a clarification keeps the draft across dismissal and submits only an answer", async (t) => {
  const { page, requests } = await ownerPage(t, {
    respond: (_, turn) =>
      turn === 1
        ? {
            calls: [
              {
                name: "clarify",
                args: { question: "Which format?", options: ["CSV", "JSON"] },
              },
            ],
          }
        : { text: "Format selected." },
  });
  const prompt = page.locator("#prompt");
  await prompt.fill("Migrate the records.");
  await prompt.press("Enter");
  const open = toolReview(page, "Which format?");
  await open.click();
  const review = page.getByRole("dialog");
  const answer = btn(review, "Answer");
  assert.ok(await answer.isDisabled());
  assert.equal(await btn(review, "Allow once").count(), 0);
  await review.getByRole("combobox").selectOption("CSV");
  await page.keyboard.press("Escape");
  await open.click();
  assert.equal(await review.getByRole("combobox").inputValue(), "CSV");
  const reply = apiResponse(page, "dialog");
  await answer.press("Enter");
  const body = (await reply).request().postDataJSON();
  assert.equal(body.kind, "answer");
  assert.equal(body.text, "CSV");
  assert.ok(!body.flag);
  await page.getByText("Format selected.", { exact: true }).waitFor();
  assert.equal(requests.length, 2);
});

test("repeat checks show each start, a fourth review and live revocation", async (t) => {
  const fixture = await ownerPage(t, repeatModel);
  const { page, base, folder, api } = fixture;
  const { starts, release } = await repeatRunner(fixture);
  const token = await browserToken(page);
  await api(token, { op: "defaults", id: 2, folder, flag: true });
  await api(token, {
    op: "checks",
    id: 2,
    checks: [{ command: repeatCommand, repeatable: true }],
  });
  const review = page.getByRole("dialog");
  const open = toolReview(page, "Run this command?");
  const revoke = btn(page, "Revoke");
  const repeat = btn(review, "Allow up to 3 starts");
  async function begin(name) {
    const { id } = await api(token, {
      op: "create",
      id: 2,
      kind: "session",
      name,
    });
    await page.goto(base + "/#" + id);
    await page.getByRole("heading", { name, exact: true }).waitFor();
    await page.locator("#prompt").fill(name);
    await click(page, "Send");
    await open.click();
    assert.ok(await btn(review, "Allow once").isVisible());
    return id;
  }
  for (const revoking of [false, true]) {
    await begin(revoking ? "Revoke repeats" : "Run four checks");
    await review.getByText(/Changed project and test code/).waitFor();
    await repeat.click();
    await page.getByText("Matt · 2 starts remaining").waitFor();
    await page.locator(".repeatTime").filter({ hasText: /left/ }).waitFor();
    if (revoking) {
      await until(async () => (await starts()).length === 4);
      await revoke.click();
      await revoke.waitFor({ state: "hidden" });
      await release(4);
    } else {
      await release(1);
      await page.getByText("Matt · 1 start remaining").waitFor();
      await release(2);
      await until(async () => (await starts()).length === 3);
      await revoke.waitFor({ state: "hidden" });
      await release(3);
    }
    await open.click();
    assert.deepEqual(
      await starts(),
      Array(revoking ? 4 : 3).fill("--test item.test.mjs"),
    );
    await click(review, "Decline");
    await page.getByText("Done", { exact: true }).waitFor();
  }
  await api(token, {
    op: "coding",
    id: 2,
    coding: { own: true, confirm: true },
  });
  const strict = await begin("Run four checks");
  assert.equal(await repeat.count(), 0);
  assert.equal((await starts()).length, 4);
  await api(token, { op: "abort", id: strict });
});
