import { test } from "node:test";
import assert from "node:assert/strict";
import * as pw from "playwright";
import { join } from "node:path";
import { readFile, mkdir } from "node:fs/promises";
import { agent, setup, repository } from "../fixture.mjs";
import {
  browserName,
  btn,
  click,
  allowApiFailure,
  newPage,
  capture,
  snap,
  ownerPage,
  readingPage,
  browserToken,
  apiResponse,
} from "./helpers.mjs";

test("a presence update cannot swallow a mobile sidebar click", async (t) => {
  const { base, api, call } = await agent(t);
  const guest = await api("", {
    op: "join",
    name: "Reader",
    token: (await call("invite", { id: 2, role: 2 })).token,
  });
  await call("state", { id: 2, name: "owner" });
  const browser = await pw[browserName].launch({ headless: true });
  t.after(() => browser.close());
  const page = await newPage(t, browser, {
    viewport: { width: 390, height: 844 },
  });
  page.setDefaultTimeout(6500);
  await page.addInitScript(
    (token) => localStorage.setItem("bloodwaffle.auth", token),
    guest.token,
  );
  await page.goto(base + "/#2");
  const owner = page.locator("#bar .presence").filter({ hasText: "Matt" });
  await owner.waitFor({ state: "attached" });
  // The owner leaves the shared space between pointer-down and pointer-up.
  await btn(page, "Show sidebar").hover();
  await page.mouse.down();
  await call("state", { id: 3, name: "owner" });
  await owner.waitFor({ state: "detached" });
  await page.mouse.up();
  await click(page, "Welcome");
  await page.locator("#document h2").waitFor();
  await page.setViewportSize({ width: 1240, height: 844 });
  await owner.waitFor({ state: "visible" });
});

test("owner and mobile guest collaborate through the browser", async (t) => {
  const { base, link, folder, requests } = await setup(t);
  await repository(folder);
  const browser = await pw[browserName].launch({ headless: true });
  const page = async (width, height) => {
    const p = await newPage(t, browser, { viewport: { width, height } });
    p.setDefaultTimeout(6500);
    return p;
  };
  const a = await page(1586, 992),
    b = await page(390, 844);
  try {
    await a.goto(base + "/#owner=" + link);
    await a.getByText("What shall we build?").waitFor();
    assert.equal(await a.title(), "Workspace · Bloodwaffle");
    assert.equal(a.url(), base + "/#2");
    await snap(a, "desktop");
    const draft = a.locator("#prompt");
    for (const [label, phrase] of [
      ["Explore code", /tour/],
      ["Review changes", /uncommitted/],
      ["Find tests", /test suite|full suite/],
    ]) {
      await click(a, label);
      assert.match(await draft.inputValue(), phrase);
      assert(await draft.evaluate((el) => document.activeElement === el));
      assert.equal(await btn(a, label).isVisible(), false);
      await draft.fill("");
    }
    assert.equal(requests.length, 0, "Suggestions only fill the draft");
    await a.setViewportSize({ width: 390, height: 844 });
    await snap(a, "mobile");
    await a.setViewportSize({ width: 320, height: 640 });
    await snap(a, "compact");
    await a.setViewportSize({ width: 1280, height: 800 });
    await click(a, "Share");
    const permissions = a.getByRole("dialog").locator("#roleDescription");
    await permissions.waitFor();
    assert.match(await permissions.innerText(), /read shared items/);
    await a.getByLabel("Invitation role").selectOption("2");
    assert.match(await permissions.innerText(), /request agent runs/);
    await snap(a, "sharing");
    await click(a, "Create invitation link");
    const invitation = await a.getByLabel("Invitation link").inputValue();
    await click(a, "Close");
    await b.goto(invitation);
    await b.getByLabel("Your name").fill("Lee");
    await snap(b, "invite");
    await click(b, "Accept invitation");
    await b.getByText("Start a conversation").waitFor();
    assert.equal(await btn(b, "Explore code").count(), 0);
    assert.equal(await btn(b, "Add provider").count(), 0);
    assert.equal(await btn(b, "Terminal").count(), 0);
    await snap(b, "participant-start");
    await b.locator("#prompt").fill("Please check this project");
    await click(b, "Send");
    await b.locator("article.entry.message").waitFor();
    await click(b, "Message team");
    await click(b, "Request a run");
    await b.locator("#prompt").fill("Create a short note in proof.txt.");
    await click(b, "Send");
    await b.locator(".entry.request").waitFor();
    await click(a, "Please check this project");
    await click(a, "Review request");
    const approval = a.getByRole("dialog");
    assert.match(await approval.innerText(), /Shared input/);
    assert.match(
      await approval.innerText(),
      /Create a short note in proof.txt/,
    );
    await click(approval, "Run request");
    await a.locator(".entry.assistant").waitFor();
    await b.locator(".entry.assistant").waitFor();
    await snap(a, "chat");
    await snap(b, "guest");
    await click(a, "Files");
    const upload = a.waitForEvent("filechooser");
    await click(a, "Upload here");
    await (
      await upload
    ).setFiles({
      name: "agenda.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Review agenda"),
    });
    await click(a, "Upload");
    await click(a, "agenda.txt");
    const download = a.waitForEvent("download");
    await click(a, "Download");
    const received = await download;
    assert.equal(received.suggestedFilename(), "agenda.txt");
    assert.equal(
      await readFile(await received.path(), "utf8"),
      "Review agenda",
    );
    await click(a, "Attach to prompt");
    await a.locator("#attachment button").waitFor();
    await a.locator("#prompt").fill("Inspect this");
    await click(a, "Send");
    await a.locator("article.entry.assistant").nth(1).waitFor();
    assert(JSON.stringify(requests.at(-1)).includes("Review agenda"));
    await click(a, "Files");
    await click(a, "proof.txt");
    await a
      .getByText("Bloodwaffle wrote this file.", { exact: true })
      .last()
      .waitFor();
    await snap(a, "files");
    await click(a, "Changes");
    await a.locator('[data-act="patch"][data-id="proof.txt"]').click();
    await a
      .locator(".added")
      .filter({ hasText: "+Bloodwaffle wrote this file." })
      .waitFor();
    await snap(a, "diff");
    await click(a, "Back");
    await a.locator('[data-act="commit"]').click();
    await a.locator('[data-act="patch"][data-id="note.txt"]').click();
    await a.locator(".added").filter({ hasText: "+Old line" }).waitFor();
    await click(a, "Terminal");
    await a.locator(".xterm-screen").waitFor();
    await a.keyboard.type("echo testing");
    await a.keyboard.press("Enter");
    await a.waitForTimeout(350);
    await snap(a, "terminal");
    await click(a, "Hide terminal");
    await click(a, "Close panel");
    await click(a, "Welcome");
    await click(a, "Edit");
    await a.getByLabel("Edit document").fill("# Changed notes\n\nTeam ready.");
    await click(a, "Save");
    await click(b, "Show sidebar");
    await click(b, "Welcome");
    await b.getByText("Team ready.").waitFor();
    assert.equal(await btn(b, "Edit").count(), 1);
    await click(a, "Workspace");
    await a.locator('#actions [data-act="model"]').click();
    await click(a.getByRole("menu"), "localtest/test-model");
    await a.locator("#prompt").fill("Another session");
    await click(a, "Send");
    await a.getByText("from Bloodwaffle", { exact: true }).waitFor();
    await a.keyboard.press("Control+k");
    await a
      .getByRole("combobox", { name: "Search", exact: true })
      .fill("Changed notes");
    await a
      .locator("#results button")
      .filter({ hasText: "Changed notes" })
      .first()
      .click();
    await a.locator("#document h2").waitFor();
    await click(a, "Version history");
    await a.getByRole("button", { name: /Revision 1 ·/ }).click();
    assert.match(
      await a.getByLabel("Previous version").inputValue(),
      /Welcome to Bloodwaffle/,
    );
    await click(a, "Close");
    await click(a, "Workspace options");
    await click(a, "New widget");
    await a
      .getByRole("textbox", { name: "Name", exact: true })
      .fill("Launch checks");
    await click(a, "Create");
    const first = a.frameLocator("#widget iframe"),
      other = b.frameLocator("#widget iframe");
    await first.getByPlaceholder("Add a task").fill("Review updates");
    await first.getByRole("button", { name: "Add" }).click();
    await first.getByText("Review updates").waitFor();
    await click(b, "Show sidebar");
    await click(b, "Launch checks");
    await other.getByText("Review updates").waitFor();
    await other.getByRole("checkbox").check();
    await first.locator("input:checked").waitFor();
    await other.locator("small").filter({ hasText: "Matt" }).waitFor();
    await snap(a, "widget");
    const isolated = await first.locator("body").evaluate(() => {
      let parentBlocked = false,
        localBlocked = false;
      try {
        void parent.document.title;
      } catch {
        parentBlocked = true;
      }
      try {
        void localStorage.length;
      } catch {
        localBlocked = true;
      }
      return parentBlocked && localBlocked;
    });
    assert(
      isolated,
      "Widget cannot reach the surrounding page or browser storage",
    );
    await click(a, "Edit HTML");
    await a.getByLabel("HTML", { exact: true }).fill("<h1>Published</h1>");
    await click(a, "Save version");
    await other.getByText("Published").waitFor();
    await click(a, "Version history");
    await a.getByRole("button", { name: /Revision 1 ·/ }).click();
    await click(a, "Restore as new revision");
    await other.locator("input:checked").waitFor();
  } catch (e) {
    await capture(a, "failure-desktop").catch(() => {});
    await capture(b, "failure-mobile").catch(() => {});
    throw e;
  } finally {
    await browser.close();
  }
});

test("the composer keeps an explicit audience and reachable actions in a short touch viewport", async (t) => {
  const { base, link, requests } = await setup(t);
  const browser = await pw[browserName].launch({ headless: true });
  t.after(() => browser.close());
  const page = await newPage(t, browser, {
    hasTouch: true,
    viewport: { width: 320, height: 568 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  await page.goto(base + "/#owner=" + link);
  const field = page.locator("#prompt");
  await field.fill("A long draft\n".repeat(20));
  await page.setViewportSize({ width: 320, height: 260 });
  for (const name of ["Ask agent", "Attach files", "Send"]) {
    const control = btn(page, name);
    await control.waitFor();
    const box = await control.boundingBox();
    assert(box.width >= 44 && box.height >= 44, name);
    assert(box.x >= 0 && box.x + box.width <= 320, name);
    assert(box.y >= 0 && box.y + box.height <= 260, name);
  }
  assert(await field.evaluate((el) => el.scrollHeight > el.clientHeight));
  await field.press("Enter");
  assert.equal(requests.length, 0);
  await btn(page, "Ask agent").tap();
  await btn(page.getByRole("menu"), "Message team").tap();
  await btn(page, "Message team").waitFor();
  assert.equal(await field.inputValue(), "A long draft\n".repeat(20) + "\n");
  await btn(page, "Send").tap();
  await page.locator("article.entry.message").waitFor();
  assert.equal(requests.length, 0);
});

test("mobile navigation, prompt ideas and draft audience survive resizing", async (t) => {
  const { base, link, requests } = await setup(t);
  const browser = await pw[browserName].launch({ headless: true });
  const p = await newPage(t, browser, {
    viewport: { width: 320, height: 640 },
  });
  p.setDefaultTimeout(5000);
  try {
    await p.setViewportSize({ width: 320, height: 460 });
    await p.goto(base);
    const signIn = p.getByLabel("Sign-in or invitation link");
    await signIn.waitFor();
    await snap(p, "login");
    assert(
      await p
        .locator("#gate")
        .evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= el.clientHeight,
        ),
      "The sign-in form and owner instructions fit a small window",
    );
    await signIn.fill(base + "/#owner=" + link);
    await click(p, "Sign in");
    await btn(p, "Explore code").waitFor();
    for (const [width, height] of [
      [320, 640],
      [380, 460],
      [768, 768],
      [1220, 800],
    ]) {
      await p.setViewportSize({ width, height });
      const clipped = await p
        .locator("#starters .ellipsis, #actions .ellipsis, #where > .ellipsis")
        .evaluateAll((els) =>
          els
            .filter(
              (el) =>
                el.scrollWidth > el.clientWidth + 1 ||
                el.clientHeight >
                  parseFloat(getComputedStyle(el).lineHeight) + 1,
            )
            .map((el) => el.innerText),
        );
      assert.deepEqual(clipped, [], "Labels fit at " + width + "px");
    }
    await p.setViewportSize({ width: 375, height: 812 });
    await click(p, "Show sidebar");
    assert(await p.locator("#work").evaluate((el) => el.inert));
    await p.keyboard.press("Escape");
    assert(
      await btn(p, "Show sidebar").evaluate(
        (el) => el === document.activeElement,
      ),
    );
    await btn(p, "Files").focus();
    await p.keyboard.press("Enter");
    await btn(p, "Close panel").waitFor();
    assert(await p.locator("#room").evaluate((el) => el.inert));
    assert(
      await p
        .locator("#panel")
        .evaluate((el) => el.contains(document.activeElement)),
    );
    await p.keyboard.press("Escape");
    assert(
      await btn(p, "Files").evaluate((el) => el === document.activeElement),
    );
    await p.setViewportSize({ width: 320, height: 320 });
    await p.locator("#prompt").fill("@Wel");
    const pick = p.getByRole("option", { name: /Welcome/ });
    await pick.waitFor();
    await p.waitForFunction(
      () =>
        document.querySelector("#mentions").getBoundingClientRect().top >=
        document.querySelector("#bar").getBoundingClientRect().bottom,
    );
    await p.keyboard.press("Escape");
    await p.setViewportSize({ width: 375, height: 812 });
    await click(p, "Ask agent");
    await click(p, "Message team");
    const draft = p.locator("#prompt");
    await draft.fill("A question for the team");
    await click(p, "Show sidebar");
    await click(p, "Welcome");
    await p.locator("#document h2").waitFor();
    await click(p, "Show sidebar");
    await click(p, "Workspace");
    await p.getByText("Start a conversation").waitFor();
    assert.equal(await draft.inputValue(), "A question for the team");
    await click(p, "Send");
    await p.locator("article.entry.message").waitFor();
    assert.equal(requests.length, 0);
  } finally {
    await browser.close();
  }
});

test("the plan pane compares literal versions and denies stale implementation without touching the discussion", async (t) => {
  const first =
    "# Résumé\n\nRead résumé.md.\n\n## Verification\nTry the sample.";
  const second = first.replace(
    "Read résumé.md.",
    "Review <img src=x onerror=alert(1)> 一緒に.\n" + "Étape 👩‍💻 ".repeat(130),
  );
  const { page, api, requests } = await ownerPage(t, {
    respond: () => ({ text: first }),
  });
  const owner = await browserToken(page);
  const { id } = await api(owner, { op: "plan", id: 2, text: "Joint review" });
  await click(page, "Joint review");
  await btn(page, "Review plan").waitFor();
  const field = page.locator("#prompt");
  await field.fill("Keep this discussion.");
  const pane = page.locator("#panel");
  await click(page, "Review plan");
  await btn(pane, "Review v1").waitFor();
  assert.equal(await pane.getByText("Compare revisions").count(), 0);
  await page.goBack();
  await pane.waitFor({ state: "hidden" });
  assert.equal(await field.inputValue(), "Keep this discussion.");
  await page.goForward();
  await btn(pane, "Review v1").waitFor();
  const { actions } = await api(owner, { op: "state", id });
  const doc = actions.find((a) => a.op === "open").id;
  const invite = await api(owner, { op: "invite", id, role: 2 });
  const editor = await api("", {
    op: "join",
    token: invite.token,
    name: "Jamie",
  });
  let sends = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "approve-plan")
      sends++;
  });
  await click(pane, "Review v1");
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/Read résumé/).waitFor();
  assert.equal(
    await btn(dialog, "Approve v1 and implement").evaluate(
      (el) => document.activeElement === el,
    ),
    false,
  );
  await page.keyboard.press("Escape");
  assert.equal(sends, 0);
  await click(pane, "Review v1");
  await dialog.getByText(/Read résumé/).waitFor();
  await api(editor.token, { op: "edit", id: doc, version: 1, text: second });
  await dialog.getByText(/changed.*review again/i).waitFor();
  assert.ok(await btn(dialog, "Approve v1 and implement").isDisabled());
  await page.keyboard.press("Escape");
  await pane
    .getByText(/changed.*refresh/i)
    .first()
    .waitFor();
  await click(pane, "Refresh");
  await btn(pane, "Review v2").waitFor();
  await pane.getByText("Compare revisions").press("Enter");
  await pane.getByText(/− Read résumé/).waitFor();
  await pane.getByText(/\+ Review <img/).waitFor();
  assert.equal(await pane.locator("img[src=x]").count(), 0);
  assert.equal(await pane.getByLabel("Earlier revision").inputValue(), "1");
  await page.setViewportSize({ width: 320, height: 568 });
  await pane.getByText("Plan source").press("Enter");
  const source = pane.getByRole("region", { name: "Source for v2" });
  assert.equal(await source.textContent(), second);
  assert.ok(
    await pane
      .locator("#panelbody")
      .evaluate((el) => el.scrollWidth === el.clientWidth),
  );
  await click(pane, "Revise plan");
  await pane.waitFor({ state: "hidden" });
  assert.equal(await field.inputValue(), "/plan Keep this discussion.");
  assert.ok(await field.evaluate((el) => document.activeElement === el));
  assert.equal(requests.length, 1);
  assert.equal(sends, 0);
});

test("two pending decisions and delivery stay usable beside a draft on short touch screens", async (t) => {
  const events = ["prompt", "prompt", "request", "follow_up"].map(
    (kind, i) => ({
      id: i + 1,
      name: i === 2 ? "Jamie" : "Alex",
      author: i === 2 ? 2 : 1,
      kind,
      time: 1000,
      detail: "",
      text: "Check the release before sharing it.",
      delivery: i === 3 ? "unconfirmed" : "",
    }),
  );
  const { page, original, update } = await readingPage(t, events, undefined, {
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const rows = original.rows.map((r) =>
    r.id !== original.selected
      ? r
      : {
          ...r,
          running: true,
          pending: 1,
          pendingEvent: 3,
          awaitingTool: true,
        },
  );
  await update({
    rows,
    live: {
      ...original.live,
      turn: "current",
      tool: "bash",
      approvalMs: 180000,
      partial: "A partial answer\n".repeat(12),
      dialogs: [
        {
          id: "decision",
          title: "Allow bash?",
          method: "confirm",
          options: [],
          message: JSON.stringify({ command: "npm run test:package" }),
          reason: "This can change project files.",
        },
      ],
    },
  });
  const field = page.locator("#prompt");
  await field.fill("Keep the full message.\n".repeat(14));
  for (const [width, height, scale = 100] of [
    [568, 320],
    [320, 568],
    [320, 300],
    [320, 260],
    [568, 260],
    [820, 1024],
    [320, 568, 200],
    [390, 844, 200],
  ]) {
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = percent + "%";
    }, scale);
    await page.setViewportSize({ width, height });
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
        ),
    );
    const area = await page.locator("#transcript").boundingBox();
    assert.ok(
      area.height >= 28,
      "leave a line to read at " +
        width +
        " × " +
        height +
        ", got " +
        area.height,
    );
    for (const target of [
      btn(page, "Review request"),
      btn(page, "Review"),
      btn(page, "Stop agent"),
      btn(page, "Queue text"),
      page.locator("#delivery"),
      page.locator("#audience button").first(),
    ]) {
      const info = await target.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return [
          (el.dataset.act || el.textContent) +
            " at " +
            [x, y, width, height].join(", "),
          width >= 44 &&
            height >= 44 &&
            x >= 0 &&
            y >= 0 &&
            x + width <= innerWidth &&
            y + height <= innerHeight &&
            [2, height - 2].every((dy) =>
              el.contains(document.elementFromPoint(x + width / 2, y + dy)),
            ),
        ];
      });
      assert.ok(info[1], info[0] + " at " + width + " × " + height);
    }
    assert.ok(await field.evaluate((el) => document.activeElement === el));
  }
  assert.equal(await field.inputValue(), "Keep the full message.\n".repeat(14));
});

test("a tool review arrives beside a touch draft and can be reopened without answering", async (t) => {
  const { base, link, api } = await setup(t, {
    respond: () => ({
      calls: [{ name: "bash", args: { command: "printf x\n".repeat(90) } }],
    }),
  });
  const browser = await pw[browserName].launch({ headless: true });
  t.after(() => browser.close());
  const page = await newPage(t, browser, {
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    colorScheme: "dark",
  });
  page.setDefaultTimeout(6500);
  await page.goto(base + "/#owner=" + link);
  await page.locator("#prompt").waitFor();
  const token = await browserToken(page);
  await api(token, {
    op: "coding",
    id: 2,
    coding: { own: true, confirm: true },
  });
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Review commands",
  });
  await page.goto(base + "/#" + id);
  await page
    .getByRole("heading", { name: "Review commands", exact: true })
    .waitFor();
  const field = page.locator("#prompt");
  await field.fill("A draft\n".repeat(25));
  assert(await field.evaluate((el) => el === document.activeElement));
  const decisions = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "dialog")
      decisions.push(r.postDataJSON());
  });
  await api(token, { op: "prompt", id, text: "Begin" });
  const strip = page.getByRole("region", { name: "Pending review" });
  const open = btn(strip, "Review");
  await open.waitFor();
  assert(await field.evaluate((el) => el === document.activeElement));
  await field.pressSequentially("Still typing");
  assert.match(await strip.innerText(), /Run this command\?.*printf x/s);
  await strip.getByText(/\d+:\d\d left/).waitFor();
  const { turn, dialogs } = (await api(token, { op: "state", id })).live;
  await page.setViewportSize({ width: 320, height: 300 });
  const review = page.getByRole("dialog", { name: "Run this command?" });
  for (const later of [true, false]) {
    await open.tap();
    await review.waitFor();
    assert(
      await review
        .getByRole("heading")
        .evaluate((el) => el === document.activeElement),
    );
    await page.keyboard.press("Enter");
    const evidence = review.getByRole("region", { name: "Command" });
    assert(await evidence.evaluate((el) => el.scrollHeight > el.clientHeight));
    for (const label of ["Review later", "Decline", "Allow once"]) {
      const box = await btn(review, label).boundingBox();
      assert(box.height >= 44 && box.y + box.height <= 300, label);
    }
    if (later) await btn(review, "Review later").tap();
    else await page.keyboard.press("Escape");
    await review.waitFor({ state: "hidden" });
    assert(await open.evaluate((el) => el === document.activeElement));
    assert.equal(decisions.length, 0);
  }
  await open.tap();
  const answer = apiResponse(page, "dialog");
  await btn(review, "Decline").tap();
  assert.equal((await answer).status(), 200);
  await review.waitFor({ state: "hidden" });
  await click(page, "Stop agent");
  await btn(page, "Stop agent").waitFor({ state: "hidden" });
  assert.equal(decisions[0].id, id);
  assert.equal(decisions[0].token, turn);
  assert.equal(decisions[0].name, dialogs[0].id);
  assert.equal(decisions[0].flag, false);
  assert.equal(
    await field.inputValue(),
    "A draft\n".repeat(25) + "Still typing",
  );
});

test("touch and keyboard menus expose actions and omit folds for archived children", async (t) => {
  const { base, link, api } = await setup(t);
  const browser = await pw[browserName].launch({ headless: true });
  t.after(() => browser.close());
  const page = await newPage(t, browser, {
    viewport: { width: 1024, height: 768 },
    hasTouch: true,
  });
  page.setDefaultTimeout(6500);
  await page.goto(base + "/#owner=" + link);
  const options = btn(page, "Welcome options");
  assert.equal(
    await options.evaluate((el) => getComputedStyle(el).opacity),
    "1",
  );
  await options.tap();
  await btn(page, "Rename").waitFor();
  await btn(page, "Close").tap();
  const toggle = btn(page, "Workspace options");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await btn(page, "Collapse").press("Enter");
  await options.waitFor({ state: "hidden" });
  assert(await toggle.evaluate((el) => document.activeElement === el));
  await page.keyboard.press("Enter");
  await btn(page, "Expand").press("Enter");
  await options.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const show = btn(page, "Show sidebar");
  await show.tap();
  await options.tap();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  assert.equal(await show.getAttribute("aria-expanded"), "false");
  await show.press("Enter");
  await btn(page, "Hide sidebar").waitFor();
  assert.equal(
    await page.locator("#bar .collapse").getAttribute("aria-expanded"),
    "true",
  );
  await api(await browserToken(page), { op: "archive", id: 3, flag: true });
  await options.waitFor({ state: "hidden" });
  await toggle.press("Enter");
  await btn(page, "New document").waitFor();
  assert.equal(await btn(page, "Collapse").count(), 0);
  await page.keyboard.press("Escape");
  assert(await toggle.evaluate((el) => document.activeElement === el));
});

test("short touch drawers keep same-named decisions distinct and reachable with large text", async (t) => {
  const { base, link, api } = await setup(t);
  const browser = await pw[browserName].launch({ headless: true });
  t.after(() => browser.close());
  const page = await newPage(t, browser, {
    viewport: { width: 568, height: 320 },
    hasTouch: true,
  });
  page.setDefaultTimeout(5000);
  await page.goto(base + "/#owner=" + link);
  await btn(page, "Show sidebar").waitFor();
  const token = await browserToken(page);
  const invite = await api(token, { op: "invite", id: 2, role: 2 });
  const guest = await api("", {
    op: "join",
    name: "Guest",
    token: invite.token,
  });
  const sessions = [];
  for (const name of ["Design", "Distribution $&"]) {
    const parent = await api(token, {
      op: "create",
      id: 2,
      kind: "project",
      name,
    });
    const { id } = await api(token, {
      op: "create",
      id: parent.id,
      kind: "session",
      name: "Publishing review",
    });
    sessions.push(id);
    await api(guest.token, { op: "request", id, text: "Check " + name });
  }
  await btn(page, "Show sidebar").tap();
  await page.locator("#shortcuts [data-id=needs]").getByText("2").waitFor();
  await btn(page, "Needs you").tap();
  const tree = page.locator("#tree");
  const hits = tree.locator('[data-act="hit"]');
  await hits.nth(1).waitFor();
  assert.ok((await tree.boundingBox()).height >= 88);
  assert.match(await hits.first().innerText(), /Design/);
  assert.match(await hits.last().innerText(), /Distribution \$&/);
  assert.match(
    await hits.last().getAttribute("aria-description"),
    /Distribution \$&/,
  );
  assert.match(
    await hits.last().getAttribute("title"),
    /Distribution \$& \/ Publishing review/,
  );
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addStyleTag({ content: ":root {font-size:200%}" });
  assert.ok(
    await page
      .locator("#rail")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
  assert.ok(await tree.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await hits.last().tap();
  await page.waitForURL(base + "/#" + sessions[1]);
  await page
    .locator(".entry.request")
    .filter({ hasText: "Check Distribution" })
    .waitFor();
});

test("changing a project during upload confirmation leaves both folders untouched", async (t) => {
  const { page, api, folder } = await ownerPage(t);
  const token = await browserToken(page);
  const other = join(folder, "other");
  await mkdir(other);
  await click(page, "Files");
  const pending = page.waitForEvent("filechooser");
  await click(page, "Upload here");
  await (
    await pending
  ).setFiles({
    name: "selection.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("note"),
  });
  await btn(page, "Upload").waitFor();
  await api(token, { op: "defaults", id: 2, folder: other });
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api") && r.request().postDataJSON().op === "upload",
  );
  allowApiFailure(page, "upload", 409);
  await click(page, "Upload");
  assert.equal((await response).status(), 409);
  await page
    .getByText(/project folder changed/i)
    .first()
    .waitFor();
  for (const p of [folder, other])
    await assert.rejects(readFile(join(p, "selection.txt")), {
      code: "ENOENT",
    });
});
