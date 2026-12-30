import { test } from "node:test";
import { activity, activityMarks, replyAnnouncement } from "../web/activity.js";
import { turnReview } from "../web/transcript.js";
import assert from "node:assert/strict";
import * as pw from "playwright";
import { join } from "node:path";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { agent, setup, repository, until } from "./fixture.mjs";
const browserName = process.env.BW_BROWSER || "chromium";
const btn = (page, name) =>
  page
    .getByRole("button", { name, exact: true })
    .or(page.getByRole("menuitem", { name, exact: true }))
    .or(page.getByRole("menuitemradio", { name, exact: true }));
const click = (page, name) => btn(page, name).click();
const toolReview = (page, question) =>
  btn(
    page
      .getByRole("region", { name: "Pending review" })
      .locator(".line")
      .filter({ hasText: question }),
    "Review",
  );
// Match a single resource error on the affected page to an actual API
// rejection. Browser logs can arrive before the corresponding response.
const allowances = new WeakMap();
function allowApiFailure(page, op, status) {
  const event = status ? "response" : "requestfailed";
  const record = (item) => {
    const request = status ? item.request() : item;
    if (
      !request.url().endsWith("/api") ||
      request.postDataJSON()?.op !== op ||
      (status
        ? item.status() !== status
        : item.failure()?.errorText !== "net::ERR_FAILED")
    )
      return;
    page.off(event, record);
    allowances.get(page).push({
      url: request.url(),
      error: status
        ? "Failed to load resource: the server responded with a status of " +
          status +
          " ("
        : "Failed to load resource: net::ERR_FAILED",
    });
  };
  page.on(event, record);
}
async function newPage(t, browser, options) {
  const context = await browser.newContext(options);
  const errors = [],
    messages = [];
  context.on("page", (page) => allowances.set(page, []));
  context.on("weberror", (event) => {
    const error = event.error();
    errors.push(error.stack || error.message);
  });
  context.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) messages.push(message);
  });
  t.after(() => {
    for (const message of messages) {
      const expected = allowances.get(message.page()) ?? [];
      const index = expected.findIndex(
        ({ url, error }) =>
          message.type() === "error" &&
          message.location().url === url &&
          message.text().startsWith(error),
      );
      if (index >= 0) expected.splice(index, 1);
      else errors.push(message.type() + ": " + message.text());
    }
    if (!errors.length) return;
    if (t.passed === false) t.diagnostic(errors.join("\n"));
    else assert.fail(errors.join("\n"));
  });
  return context.newPage();
}

async function capture(page, name) {
  if (process.env.BW_SHOTS)
    await page.screenshot({ path: join(process.env.BW_SHOTS, name + ".png") });
}
const snap = async (page, name) => {
  if (name === "mobile" || name === "compact" || name === "guest") {
    const clipped = await page
      .locator("#actions .choice .ellipsis")
      .evaluateAll((labels) =>
        labels
          .filter((label) => label.scrollWidth > label.clientWidth + 1)
          .map((label) => label.textContent),
      );
    assert.deepEqual(clipped, [], "The default mobile controls should fit");
  }
  await capture(page, name);
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
};
test("a streaming turn leaves another client's document intact without repeated rendering", async (t) => {
  let stream;
  const { base, api, call } = await agent(t, {
    onModel({ res }) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      stream = (content) =>
        res.write(
          "data: " +
            JSON.stringify({
              choices: [{ delta: { content }, finish_reason: null }],
            }) +
            "\n\n",
        );
      stream("Start");
    },
  });
  const guest = await api("", {
    op: "join",
    name: "Reader",
    token: (await call("invite", { id: 2, role: 1 })).token,
  });
  const text = "# Poll fixture\n\n" + "fixture-101 ".repeat(12000);
  await call("edit", { id: 3, version: 1, text });
  const browser = await pw[browserName].launch({ headless: true });
  try {
    const page = await newPage(t, browser, {});
    await page.addInitScript((token) => {
      localStorage.setItem("bloodwaffle.auth", token);
      window.documentRenders = 0;
      const { get, set } = Object.getOwnPropertyDescriptor(
        Element.prototype,
        "innerHTML",
      );
      Object.defineProperty(HTMLTemplateElement.prototype, "innerHTML", {
        get,
        set(value) {
          if (value.includes("Poll fixture")) window.documentRenders++;
          set.call(this, value);
        },
      });
    }, guest.token);
    const responses = [];
    page.on("response", async (r) => {
      if (r.status() !== 200 || !r.url().endsWith("/api")) return;
      const request = r.request().postDataJSON();
      if (request.op !== "state" || request.id !== 3) return;
      const bytes = await r.body();
      responses.push({ bytes: bytes.length, state: JSON.parse(bytes) });
    });
    await page.goto(base + "/#3");
    const doc = page.locator("#document article");
    await doc.locator("h2").waitFor();
    assert.equal(await doc.locator("h2").textContent(), "Poll fixture");
    const { id } = await call("prompt", { id: 2, text: "Stream here" });
    await until(() => stream);
    await until(() => responses.length >= 2);
    for (const chunk of [" one", " two", " three"]) {
      const before = responses.length;
      stream(chunk);
      await until(async () =>
        (await call("state", { id })).live.partial.endsWith(chunk),
      );
      await until(() => responses.length > before);
    }
    const bytes = responses
      .slice(1, 5)
      .reduce((total, r) => total + r.bytes, 0);
    const renders = await page.evaluate(() => window.documentRenders);
    t.diagnostic(
      "Four unrelated updates used " +
        bytes +
        " bytes, total document renders " +
        renders,
    );
    assert.equal(await doc.locator("h2").textContent(), "Poll fixture");
    assert(responses[1].state.rows.some((row) => row.id === id && row.running));
    assert(
      responses
        .slice(1, 5)
        .every(
          (r) => r.state.unchangedContent && !r.state.html && !r.state.text,
        ),
    );
    assert.equal(renders, 1);
    await call("edit", { id: 3, version: 2, text: "# Replaced" });
    await doc.getByText("Replaced", { exact: true }).waitFor();
    await call("grant", { id: 2, subject: guest.id, role: 0 });
    await page.getByText("No spaces are shared", { exact: false }).waitFor();
    assert.equal(await page.locator("#document").textContent(), "");
    await call("abort", { id });
  } finally {
    await browser.close();
  }
});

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
  const browser = await pw[browserName].launch({ headless: true });
  t.after(() => browser.close());
  const page = await newPage(t, browser, { reducedMotion: "reduce" });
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

test("blank server setup, project prompts, machine tool approval and device management", async (t) => {
  const { base, link, providerBase, folder, requests } = await setup(t, {
    blank: true,
  });
  await mkdir(join(folder, ".bloodwaffle/prompts"), { recursive: true });
  await writeFile(
    join(folder, ".bloodwaffle/prompts/exercise.md"),
    "Run the write test for $1.",
  );
  const browser = await pw[browserName].launch({ headless: true });
  const p = await newPage(t, browser, {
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
      await p.locator("#dialogTitle").textContent(),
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
    await click(p, "Model providers");
    await p
      .getByRole("dialog")
      .getByText("localtest/test-model", { exact: true })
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
    await click(p, "Devices and links");
    await click(p, "Sign in on another device");
    const login = await p.getByLabel("Device sign-in link").inputValue();
    await click(p, "Close");
    const mobile = await newPage(t, browser, {
      viewport: { width: 375, height: 812 },
    });
    await mobile.goto(login);
    await click(mobile, "Sign in on this device");
    await mobile.getByText("What shall we build?").waitFor();
    await click(p, "Settings");
    await click(p, "Devices and links");
    allowApiFailure(mobile, "state", 401);
    await click(p, "Sign out");
    await mobile.locator("#gate").waitFor({ state: "visible", timeout: 5400 });
  } catch (e) {
    await capture(p, "failure-setup").catch(() => {});
    throw e;
  } finally {
    await browser.close();
  }
});

test("delivery inspection follows the visible records through a lost reply and another turn", async (t) => {
  const fixtures = JSON.parse(
    await readFile(new URL("delivery.json", import.meta.url), "utf8"),
  );
  const { base, token, call, requests } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    name: "Delivery",
    kind: "session",
  });
  const browser = await pw[browserName].launch();
  t.after(() => browser.close());
  const page = await newPage(t, browser, {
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

test("resend restores unsent text for review without sending or losing a new draft", async (t) => {
  const { base, link, requests, api } = await setup(t, {
    respond: (_, turn) =>
      turn === 1 ? { text: "Waiting", hold: true } : { text: "Received." },
  });
  const browser = await pw[browserName].launch({ headless: true });
  try {
    const page = await newPage(t, browser, {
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
  } finally {
    await browser.close();
  }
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

test("search keeps drafts safe and opens only the selected current result", async (t) => {
  const { base, link } = await setup(t);
  const browser = await pw[browserName].launch({ headless: true });
  const p = await newPage(t, browser, {
    viewport: { width: 1024, height: 768 },
  });
  p.setDefaultTimeout(6500);
  try {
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
        (r) =>
          r.url() === base + "/api" && r.postDataJSON()?.text === "no-match",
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
  } finally {
    await browser.close();
  }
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

test("a rejected link keeps the sign-in form readable and focused with large text", async (t) => {
  const browser = await pw[browserName].launch();
  t.after(() => browser.close());
  const { base } = await setup(t);
  const page = await newPage(t, browser, {
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const field = page.getByLabel("Sign-in or invitation link");
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await page.goto(base);
    await page.addStyleTag({ content: ":root { font-size: 200% }" });
    await field.fill("incomplete");
    await field.press("Enter");
    const error = page.getByText(/Paste the full link/);
    await error.waitFor();
    assert(
      await page.locator("#gate").evaluate((gate) => {
        const bounds = gate.getBoundingClientRect();
        return (
          gate.scrollWidth === gate.clientWidth &&
          [...gate.querySelectorAll("h1, p, input, button, code")].every(
            (el) => {
              const box = el.getBoundingClientRect();
              return box.left >= bounds.left && box.right <= bounds.right;
            },
          )
        );
      }),
      "The login screen must reflow without horizontal scrolling",
    );
    assert.equal(await field.inputValue(), "");
    assert(await field.evaluate((el) => document.activeElement === el));
    for (const element of [field, error]) {
      const box = await element.boundingBox();
      assert(box.y >= 0 && box.y + box.height <= 568);
    }
    assert.equal(await field.getAttribute("aria-invalid"), "true");
    assert.equal(await error.getAttribute("role"), "alert");
    assert(await error.getAttribute("id"));
    assert.equal(
      await field.getAttribute("aria-describedby"),
      await error.getAttribute("id"),
    );
    await field.press("a");
    assert.equal(await field.getAttribute("aria-invalid"), null);
    assert.equal(await field.getAttribute("aria-describedby"), null);
    await error.waitFor({ state: "hidden" });
    await btn(page, "Sign in").click({ trial: true });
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

test("the composer retries a lost team message response without creating a second session", async (t) => {
  const { base, api, link } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const invite = await api(token, { op: "invite", id: 2, role: 2 });
  const browser = await pw[browserName].launch({ headless: true });
  try {
    const page = await newPage(t, browser);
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
  } finally {
    await browser.close();
  }
});

async function ownerPage(t, options) {
  const browser = await pw[browserName].launch({ headless: true });
  t.after(() => browser.close());
  const fixture = await setup(t, options);
  const page = await newPage(t, browser);
  page.setDefaultTimeout(6500);
  await page.goto(fixture.base + "/#owner=" + fixture.link);
  await page.getByText("What shall we build?").waitFor();
  return { ...fixture, page };
}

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

// Use a real signed-in session and its projection. Only the event sequence
// and live tail are synthetic, so a held selection can span exact revisions.
async function readingPage(
  t,
  initial,
  reply = "The change is ready.",
  options = {},
) {
  const { base, token, call, done } = await agent(t, {
    respond: () => ({ text: reply }),
  });
  const { id } = await call("prompt", { id: 2, text: "Check the change." });
  const original = await done(id);
  const browser = await pw[browserName].launch();
  t.after(() => browser.close());
  const page = await newPage(t, browser, options);
  page.setDefaultTimeout(6500);
  await page.addInitScript((token) => {
    localStorage.setItem("bloodwaffle.auth", token);
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value) => {
          window.copied = value;
        },
      },
    });
  }, token);
  let snapshot = { ...original, events: initial ?? original.events };
  await page.route("**/api", async (route) => {
    const req = route.request().postDataJSON();
    if (req.op !== "state") return route.continue();
    if (req.after === snapshot.revision) return route.fulfill({ status: 204 });
    return route.fulfill({ json: snapshot });
  });
  await page.goto(base + "/#" + id);
  await page.locator("#transcript .committed").waitFor({ state: "attached" });
  async function update(changes) {
    snapshot = { ...snapshot, ...changes, revision: snapshot.revision + 1 };
    const loaded = page.waitForResponse(
      (response) =>
        response.url() === base + "/api" &&
        response.status() === 200 &&
        response.request().postDataJSON()?.op === "state",
    );
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await loaded;
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  }
  return { page, update, original };
}

test("a run of reads keeps its evidence, selection and copy target as the next step arrives", async (t) => {
  const prompt = {
    id: 1,
    kind: "prompt",
    author: 1,
    name: "Alex",
    time: 1000,
    text: "Inspect each change.",
  };
  const read = (id) => ({
    id,
    kind: "tool",
    name: "read",
    author: 0,
    time: 1000 + id,
    detail: JSON.stringify({ path: "src/repeated.txt", offset: id }),
    text: "Result " + id + "\r\n  continued",
  });
  const events = [prompt, ...Array.from({ length: 20 }, (_, i) => read(i + 2))];
  const { page, update } = await readingPage(t, events);
  const group = page.locator("details.toolGroup");
  assert.equal(await group.count(), 1);
  assert.match(await group.locator(":scope > summary").innerText(), /20 reads/);
  assert.equal(await group.locator("details.tool").count(), 20);
  assert.ok(
    await group.evaluate(
      (el) =>
        !el.open && el.offsetHeight <= el.firstElementChild.offsetHeight + 1,
    ),
    "Only the summary occupies space while collapsed",
  );
  await group.locator(":scope > summary").press("Enter");
  const step = group.locator('[data-event="9"]');
  await step.locator("summary").press("Space");
  assert.match(await step.locator("summary").innerText(), /src\/repeated.txt/);
  const result = step.getByRole("region", { name: "Result", exact: true });
  assert.equal(await result.textContent(), events[8].text);
  const button = btn(step, "Copy result");
  await button.evaluate((b) => {
    b.focus();
    const text = b
      .closest("details")
      .querySelector('[aria-label="Result"]').firstChild;
    const r = document.createRange();
    r.setStart(text, 0);
    r.setEnd(text, 8);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  });
  await update({ events: [...events, read(22)] });
  assert.match(await group.locator(":scope > summary").innerText(), /21 reads/);
  assert.ok(await result.isVisible());
  assert.equal(
    await page.evaluate(() => getSelection().toString()),
    "Result 9",
  );
  assert.ok(await button.evaluate((b) => document.activeElement === b));
  await button.press("Enter");
  await page.waitForFunction((text) => window.copied === text, events[8].text);
  await update({ events: events.slice(9) });
  assert.equal(await group.count(), 0, "No turn start in the retained history");
  assert.equal(await page.locator("details.tool:visible").count(), 12);
  await update({ events: [prompt, read(2)] });
  const first = page.locator('details[data-event="2"]');
  await first.locator("summary").press("Enter");
  await btn(first, "Copy inputs").focus();
  await update({ events: [prompt, read(2), read(3)] });
  assert.ok(await group.evaluate((el) => el.open));
  assert.ok(
    await btn(first, "Copy inputs").evaluate(
      (el) => el === document.activeElement,
    ),
  );
  await update({
    events: [prompt, { ...read(2), detail: "", text: "" }],
    work: false,
  });
  assert.doesNotMatch(
    await page.locator("#transcript").textContent(),
    /repeated\.txt|Result 2/,
  );
  assert.equal(await first.getByRole("button").count(), 0);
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

test("technical replies keep table alignment and exact code while only the chosen block wraps", async (t) => {
  const source =
    '\n{\n\t"label": "λ <svg onload=alert(1)>",  \n  "index": 12, "ok": true,\n  "long": "' +
    "a".repeat(500) +
    '"\n}\n';
  const literal = '  <iframe src="/not-a-frame"></iframe>\n\tα & β';
  const reply = [
    "Check `one`.",
    "| Left | Middle | Right | Extra | More | Last |\n|:--|:--:|--:|---|---|---|\n| `a|b` | | 四 | x | y | z |",
    "```json\n" + source + "\n```",
    "```not-a-language\n" + literal + "\n```",
  ].join("\n\n");
  const { page, update, original } = await readingPage(t, undefined, reply);
  await page.setViewportSize({ width: 320, height: 568 });
  const body = page.locator(".assistant .prose");
  const fences = body.locator(".fence");
  assert.equal(await fences.count(), 2);
  const a = fences.first(),
    b = fences.last();
  const code = a.getByRole("region", { name: "JSON code" });
  assert.equal(await code.textContent(), source);
  assert.ok((await code.locator("span").count()) > 0);
  assert.equal(
    await b.getByRole("region", { name: "Plain text code" }).textContent(),
    literal,
  );
  assert.equal(await b.locator("pre span,iframe").count(), 0);
  assert.equal(await code.locator("svg").count(), 0);
  const table = body.getByRole("region", { name: "Table" });
  assert.deepEqual(
    await table
      .getByRole("columnheader")
      .evaluateAll((cells) =>
        cells.slice(0, 3).map((c) => getComputedStyle(c).textAlign),
      ),
    ["left", "center", "right"],
  );
  assert.deepEqual(
    (await table.getByRole("cell").allTextContents()).slice(0, 3),
    ["a|b", "", "四"],
  );
  for (const block of [code, table]) {
    assert.equal(await block.getAttribute("tabindex"), "0");
    assert.ok(
      await block.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
        return (
          el.scrollLeft > 0 &&
          el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
        );
      }),
    );
  }
  await btn(a, "Wrap").press("Enter");
  await update({
    events: [
      ...original.events,
      {
        id: original.events.at(-1).id + 1,
        kind: "message",
        author: 2,
        name: "Jamie",
        time: 1000,
        text: "One more thing.",
      },
    ],
  });
  assert.equal(await btn(a, "Wrap").getAttribute("aria-pressed"), "true");
  assert.equal(await btn(b, "Wrap").getAttribute("aria-pressed"), "false");
  assert.ok(await code.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await btn(a, "Copy code").press("Enter");
  await page.waitForFunction((text) => window.copied === text, source);
  await page.addStyleTag({ content: ":root {font-size:200%}" });
  assert.ok(
    await page
      .locator("#transcript")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  assert.equal(
    await table
      .getByRole("cell")
      .nth(2)
      .evaluate((el) => getComputedStyle(el).textAlign),
    "right",
  );
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("Denied");
    };
  });
  const copy = btn(a, "Copy code");
  await copy.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/clipboard/i).waitFor();
  const text = dialog.getByRole("textbox");
  assert.equal(await text.inputValue(), source);
  assert.ok(
    await text.evaluate(
      (el) =>
        el.readOnly &&
        el.selectionStart === 0 &&
        el.selectionEnd === el.value.length,
    ),
  );
  await page.keyboard.press("Escape");
  assert.ok(await copy.evaluate((el) => document.activeElement === el));
});

test("unparsed code stays literal and a CRLF source copies without its fences", async (t) => {
  const source = '\t{"name":\r\n   "<img src=x>"}\r\n  // incomplete JSON';
  const { page } = await readingPage(
    t,
    undefined,
    "~~~json\r\n" + source + "\r\n~~~",
  );
  const block = page.locator(".assistant .fence");
  assert.equal(await block.locator("pre span,pre img").count(), 0);
  assert.equal(
    await block.locator("code").textContent(),
    source.replaceAll("\r\n", "\n"),
  );
  const message = page.locator(".assistant [data-act=copy-event]");
  await message.focus();
  await page.keyboard.press("ArrowRight");
  assert.ok(
    await btn(block, "Wrap").evaluate((el) => document.activeElement === el),
  );
  await page.keyboard.press("ArrowRight");
  assert.ok(
    await btn(block, "Copy code").evaluate(
      (el) => document.activeElement === el,
    ),
  );
  await page.keyboard.press("Enter");
  await page.waitForFunction((text) => window.copied === text, source);
});

test("twenty live updates keep the selected result and reading position until Latest", async (t) => {
  const prompt = (id, text) => ({
    id,
    time: 1000,
    kind: "prompt",
    name: "Alex",
    author: 1,
    text,
  });
  const read = (id) => ({
    id,
    time: 1010,
    kind: "tool",
    author: 0,
    name: "read",
    detail: '{"path":"sample.txt"}',
    text: "Selected evidence\nMore lines\nKeep the original.",
  });
  const long =
    "Original request\n" +
    "Check this example and the example above.\n".repeat(34);
  const events = [
    prompt(1, long),
    read(2),
    read(3),
    prompt(4, "What remains?"),
    read(5),
    read(6),
  ];
  const { page, original, update } = await readingPage(t, events);
  const logs = page.locator("#transcript");
  const sessionRows = original.rows.map((row) =>
    row.id === original.selected ? { ...row, running: true } : row,
  );
  const partial =
    "```html\n<img src=x onerror=alert(1)>\n[unfinished](javascript:unfinished\n";
  const live = (tail) => ({
    ...original.live,
    partial: partial + tail,
    turn: "synthetic:1",
  });
  const bottom = () =>
    logs.evaluate(
      (el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 2,
    );
  await update({ rows: sessionRows, live: live("Line\n".repeat(60)) });
  assert.ok(await bottom());
  const output = logs.locator(".live .body");
  assert.match(await output.innerText(), /unfinished/);
  assert.equal(await output.locator("a,img,iframe").count(), 0);
  assert.equal(await logs.locator(".live [role=timer]").count(), 1);
  const previous = btn(page, "Previous prompt"),
    next = btn(page, "Next prompt");
  await previous.press("Enter");
  const location = () =>
    page.evaluate(() => document.activeElement.dataset.event);
  assert.equal(await location(), "4");
  await previous.press("Enter");
  assert.equal(await location(), "1");
  const first = logs.locator('[data-event="1"]');
  assert.ok(await first.locator(".body").isVisible());
  assert.equal(await first.locator(".body").textContent(), long);
  await btn(first, "Collapse prompt").press("Enter");
  assert.equal(await first.locator(".body").isVisible(), false);
  await btn(first, "Copy message").press("Enter");
  await page.waitForFunction((text) => window.copied === text, long);
  await btn(first, "Show full prompt").press("Enter");
  assert.equal(await first.locator(".body").textContent(), long);
  await next.press("Enter");
  assert.equal(await location(), "4");
  const step = logs.locator('[data-event="2"]');
  await logs.locator(".toolGroup > summary").first().press("Enter");
  await step.locator("summary").press("Enter");
  const target = step.getByRole("region", { name: "Result" });
  const offset = () =>
    target.evaluate(
      (el) =>
        el.getBoundingClientRect().top -
        document.querySelector("#transcript").getBoundingClientRect().top,
    );
  await target.evaluate((el) => {
    el.focus({ preventScroll: true });
    const range = document.createRange();
    range.setStart(el.firstChild, 0);
    range.setEnd(el.firstChild, 17);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    el.scrollIntoView({ block: "center" });
  });
  const start = await offset();
  for (let i = 1; i <= 20; i++) {
    if (i === 10)
      events.push({
        id: 7,
        kind: "message",
        author: 2,
        name: "Jamie",
        time: 2000,
        text: "Checked locally.",
      });
    await update({ events, live: live("Line\n".repeat(60 + i)) });
    assert.ok(Math.abs((await offset()) - start) <= 1);
    assert.ok(await step.evaluate((el) => el.open && el.parentElement.open));
    assert.equal(
      await page.evaluate(() => getSelection().toString()),
      "Selected evidence",
    );
  }
  await logs.getByText("Checked locally.").waitFor();
  await btn(page, "Latest").press("Enter");
  assert.ok(await bottom());
  assert.ok(await logs.evaluate((el) => document.activeElement === el));
  await update({ live: live("Line\n".repeat(180)) });
  assert.ok(await bottom());
  await logs.evaluate((el) => (el.scrollTop -= 32));
  await update({ live: live("Line\n".repeat(184)) });
  assert.ok(
    !(await bottom()),
    "even a short deliberate scroll pauses following",
  );
  await btn(page, "Latest").press("Enter");
  await update({
    rows: original.rows,
    live: original.live,
    events: [
      ...events,
      {
        id: 8,
        time: 3000,
        kind: "assistant",
        name: "Bloodwaffle",
        author: 0,
        text: "[Interrupted response]\n\n" + partial,
        detail:
          "<p>[Interrupted response]</p><pre><code>&lt;img src=x onerror=alert(1)&gt;\n[unfinished](javascript:unfinished</code></pre>",
      },
      {
        id: 9,
        time: 3001,
        kind: "notice",
        name: "Bloodwaffle",
        author: 0,
        text: "Stopped.",
      },
    ],
  });
  assert.ok(await bottom());
  assert.equal(await logs.getByRole("timer").count(), 0);
  assert.equal((await logs.innerText()).match(/<img src=x/g)?.length, 1);
  assert.equal(await logs.locator("a,img[src=x]").count(), 0);
});

test("a quiet turn explains only the observed delay once and stops timing on completion", async (t) => {
  const { page, original, update } = await readingPage(t);
  await page.clock.install();
  const running = original.rows.map((row) =>
    row.id === original.selected ? { ...row, running: true } : row,
  );
  await update({ rows: running, live: { ...original.live, turn: "quiet" } });
  const timer = page.getByRole("timer");
  assert.equal(await timer.getAttribute("aria-live"), "off");
  await page.evaluate(() => {
    window.changes = [];
    const updates = document.getElementById("updates");
    new MutationObserver(() =>
      window.changes.push(updates.textContent),
    ).observe(updates, { subtree: true, childList: true });
  });
  await page.clock.fastForward(11000);
  await page.locator(".liveStep").filter({ hasText: "No reply yet" }).waitFor();
  assert.match(await timer.innerText(), /0:1\d in view/);
  await page.clock.fastForward(4000);
  assert.deepEqual(await page.evaluate(() => window.changes), ["No reply yet"]);
  await update({ live: { ...original.live, turn: "quiet", tool: "read" } });
  assert.equal(await page.locator(".liveStep").textContent(), "Reading a file");
  assert.equal(await btn(page, "Stop agent").count(), 1);
  await update({ rows: original.rows, live: original.live });
  const last = await page.locator(".live [role=timer]").textContent();
  await page.clock.fastForward(4000);
  assert.equal(await timer.count(), 0);
  assert.equal(await page.locator(".live [role=timer]").textContent(), last);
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

test("the prompt reflows without losing text or selection as review changes its width", async (t) => {
  const { page } = await ownerPage(t);
  await page.setViewportSize({ width: 1280, height: 800 });
  const field = page.locator("#prompt");
  const text = "Compare these notes. ".repeat(18);
  await field.fill(text);
  await field.evaluate((el) => el.setSelectionRange(8, 19));
  const read = () =>
    field.evaluate(async (el) => {
      await new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
      );
      return {
        text: el.value,
        start: el.selectionStart,
        end: el.selectionEnd,
        height: el.clientHeight,
      };
    });
  const wide = await read();
  await click(page, "Files");
  await btn(page, "Upload here").waitFor();
  const narrow = await read();
  assert.ok(
    narrow.height > wide.height,
    "the draft grows when the review pane opens",
  );
  await click(page, "Close panel");
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.deepEqual(await read(), {
    text,
    start: 8,
    end: 19,
    height: wide.height,
  });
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

test("streaming keeps selected text, focus, open progress and the reader's scroll position", async (t) => {
  const { page, folder } = await ownerPage(t, {
    respond: () => ({
      calls: [
        {
          name: "bash",
          args: {
            command:
              "echo phase1; while test ! -f next; do sleep 0.05; done; echo phase2; while test ! -f finish; do sleep 0.05; done; echo phase3; sleep 20",
          },
        },
      ],
    }),
  });
  await page
    .locator("#prompt")
    .fill("Keep this selected\n" + "Context\n".repeat(60));
  await click(page, "Send");
  await toolReview(page, "Run this command?").click();
  await click(page, "Allow once");
  const summary = page.locator("#transcript summary", { hasText: "Progress" });
  // The pre-command project scan can briefly show its own Progress panel.
  // Wait for the shell's first line before expanding the stream under test.
  const firstLine = page
    .locator("#transcript pre")
    .filter({ hasText: /^phase1\s*$/ });
  await firstLine.waitFor({ state: "attached" });
  await summary.click();
  await firstLine.waitFor({ state: "visible" });
  await summary.evaluate((s) => {
    s.focus();
    const body = document.querySelector(".entry.prompt .body");
    const range = document.createRange();
    range.setStart(body.firstChild, 0);
    range.setEnd(body.firstChild, 18);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.querySelector("#transcript").scrollTop = 0;
  });
  for (const [name, phase] of [
    ["next", "phase2"],
    ["finish", "phase3"],
  ]) {
    await writeFile(join(folder, name), "");
    await page
      .locator("#transcript pre")
      .filter({ hasText: phase })
      .waitFor({ state: "attached" });
    assert.deepEqual(
      await summary.evaluate((s) => [
        getSelection().toString(),
        document.activeElement === s,
        s.parentNode.open,
        document.querySelector("#transcript").scrollTop,
      ]),
      ["Keep this selected", true, true, 0],
    );
    // A narrower layout must not snap a reader back to the stream.
    if (name === "next")
      await page.setViewportSize({ width: 360, height: 690 });
  }
  await click(page, "Stop agent");
});

test("rapid document saves submit once and keep edits made during the save", async (t) => {
  const { page } = await ownerPage(t);
  await click(page, "Welcome");
  await click(page, "Edit");
  const editor = page.locator("#editor");
  const edits = [];
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "edit") return route.continue();
    edits.push(body);
    const response = await route.fetch();
    if (edits.length === 1) await hold;
    await route.fulfill({ response });
  });
  await editor.fill("First version");
  try {
    await Promise.all([
      page.waitForRequest(
        (r) => r.url().endsWith("/api") && r.postDataJSON().op === "edit",
      ),
      page.keyboard.press("Control+s"),
    ]);
    await editor.fill("Second version");
    await page.keyboard.press("Meta+s");
    assert(await btn(page, "Save").isDisabled());
  } finally {
    release();
  }
  await page.waitForFunction(
    () => document.querySelector('[data-act="save-doc"]')?.disabled === false,
  );
  assert.equal(edits.length, 1);
  assert.equal(await editor.inputValue(), "Second version");
  assert.equal(await page.locator("#docState").textContent(), "Unsaved");
  await click(page, "Save");
  await page.getByText("Second version", { exact: true }).waitFor();
  assert.deepEqual(
    edits.map((e) => [e.version, e.text]),
    [
      [1, "First version"],
      [2, "Second version"],
    ],
  );
  assert.equal(await page.getByRole("dialog").count(), 0);
});

test("widget drafts survive dismissals and compare concurrent edits before saving", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await page.evaluate(() =>
    localStorage.getItem("bloodwaffle.auth"),
  );
  await click(page, "Workspace options");
  await click(page, "New widget");
  await page
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Team status");
  const editor = page.getByLabel("HTML", { exact: true });
  await editor.fill("<p>Original</p>");
  await click(page, "Create");
  await click(page, "Edit HTML");
  const id = Number(new URL(page.url()).hash.slice(1));
  await editor.fill("<p>Mine</p>");
  await editor.evaluate((el) => el.setSelectionRange(3, 7));
  await page.keyboard.press("Escape");
  const leave = page.getByRole("alertdialog", { name: /Discard.*Team status/ });
  await leave.waitFor();
  assert.ok(
    await btn(leave, "Keep editing").evaluate(
      (el) => el === document.activeElement,
    ),
  );
  await page.keyboard.press("Escape");
  await leave.waitFor({ state: "hidden" });
  assert.deepEqual(
    await editor.evaluate((el) => [
      document.activeElement === el,
      el.selectionStart,
      el.selectionEnd,
    ]),
    [true, 3, 7],
  );
  await click(page, "Close");
  await click(leave, "Keep editing");
  assert.equal(await editor.inputValue(), "<p>Mine</p>");
  const edit = (version, text) => api(token, { op: "edit", id, version, text });
  await edit(1, "<p>Theirs</p>");
  allowApiFailure(page, "edit", 409);
  await click(page, "Save version");
  const latest = page.getByLabel("Latest shared version");
  await latest.waitFor();
  assert.equal(await latest.inputValue(), "<p>Theirs</p>");
  assert.equal(await editor.inputValue(), "<p>Mine</p>");
  await click(page, "Continue editing my draft");
  await editor.fill("<p>Both</p>");
  await edit(2, "<p>Newer</p>");
  allowApiFailure(page, "edit", 409);
  await click(page, "Save version");
  await latest.waitFor();
  assert.equal(await latest.inputValue(), "<p>Newer</p>");
  await click(page, "Continue editing my draft");
  await click(page, "Save version");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const final = await api(token, { op: "state", id });
  assert.equal(final.text, "<p>Both</p>");
  assert.equal(final.rows.find((r) => r.id === id).version, 4);
});

test("Files distinguishes complete and truncated directory listings", async (t) => {
  const { page, folder } = await ownerPage(t);
  await mkdir(join(folder, "directory"));
  for (let i = 0; i < 5000; i += 100)
    await Promise.all(
      Array.from({ length: 100 }, (_, n) =>
        writeFile(join(folder, "directory", "file" + (i + n)), ""),
      ),
    );
  await click(page, "Files");
  await click(page, "directory");
  const entries = page.locator('#panel [data-act="path"]');
  await entries.nth(4999).waitFor({ state: "attached" });
  const notice = page.locator("#panel").getByRole("status");
  assert.equal(await notice.count(), 0);
  await mkdir(join(folder, "directory", "one more"));
  await page.locator('#panel [data-act="reload-panel"]').click();
  await notice.waitFor();
  assert.match(await notice.innerText(), /only the first 5,000/);
  assert.equal(await entries.count(), 5000);
});

async function dropAttachment(page, name, size, image = false) {
  await page.locator("#composer").evaluate(
    (composer, { name, size, image }) => {
      const bytes = new Uint8Array(size).fill(65);
      if (image) bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
      const dataTransfer = new DataTransfer();
      // A filename and a declared MIME type are not reliable content checks.
      dataTransfer.items.add(
        new File([bytes], name, { type: image ? "text/plain" : "image/png" }),
      );
      composer.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer,
        }),
      );
    },
    { name, size, image },
  );
}

test("paste and drop expose attachment intent without changing a team draft", async (t) => {
  const { page, requests } = await ownerPage(t);
  const prompt = page.locator("#prompt");
  const status = page.locator("#attachmentStatus");
  const chips = page.locator("#attachment button");
  await prompt.fill("My draft");
  await prompt.evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File(["notes"], "notes.txt"));
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    );
  });
  await chips.first().waitFor();
  await status.getByText(/Attached notes.txt/).waitFor();
  await page.locator("#composer").evaluate((el) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array([0, 255])], "binary.dat"));
    el.dispatchEvent(
      new DragEvent("dragover", {
        bubbles: true,
        cancelable: true,
        dataTransfer,
      }),
    );
  });
  await status.getByText(/Drop to attach/).waitFor();
  await page.locator("#composer").evaluate((el) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array([0, 255])], "binary.dat"));
    el.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }),
    );
  });
  await status.getByText(/binary.dat.*UTF-8/).waitFor();
  assert.equal(await chips.count(), 1);
  await click(page, "Ask agent");
  await click(page, "Message team");
  await dropAttachment(page, "another.txt", 1);
  await status.getByText(/Choose Ask agent/).waitFor();
  await btn(page, "Message team").waitFor();
  assert.equal(await prompt.inputValue(), "My draft");
  assert.equal(requests.length, 0);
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
  assert.deepEqual(await chips.allTextContents(), expected);
  await writeFile(join(folder, "oversize.png"), "a".repeat(limit + 1));
  await click(page, "Files");
  await click(page, "oversize.png");
  await page
    .locator("#panel")
    .getByText(/256 KiB/)
    .waitFor();
  assert.ok(await btn(page, "Attach to prompt").isDisabled());
  await click(page, "Close panel");
  assert.deepEqual(await chips.allTextContents(), expected);
  assert.equal(await prompt.inputValue(), "Review this");
});

test("attachment totals below, at and above 4 MiB include reads still in flight", async (t) => {
  const { page } = await ownerPage(t);
  const total = 4 * 1024 * 1024;
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === "waiting.txt")
        await new Promise((resolve) => (window.finishRead = resolve));
      return read.call(this);
    };
  });
  const chips = page.locator("#attachment button");
  await dropAttachment(page, "waiting.txt", 256 * 1024);
  await page.waitForFunction(() => !!window.finishRead);
  await dropAttachment(page, "allowed.png", total - 256 * 1024 - 1, true);
  await chips.first().waitFor();
  await dropAttachment(page, "last.txt", 1);
  await chips.nth(1).waitFor();
  await dropAttachment(page, "excess.txt", 1);
  await page
    .getByText("Attachments exceed 4 MiB in total.", { exact: true })
    .waitFor();
  await page.evaluate(() => window.finishRead());
  await chips.nth(2).waitFor();
  assert.deepEqual(await chips.allTextContents(), [
    "allowed.png",
    "last.txt",
    "waiting.txt",
  ]);
});

test("attachment limit covers earlier selections and concurrent file reads", async (t) => {
  const { page, folder } = await ownerPage(t);
  await writeFile(join(folder, "project.png"), Buffer.alloc(1800 * 1024));
  const drop = (...files) =>
    page.locator("#composer").evaluate((composer, files) => {
      for (const [name, kib] of files) {
        const dataTransfer = new DataTransfer();
        const bytes = new Uint8Array(kib * 1024);
        bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
        dataTransfer.items.add(new File([bytes], name, { type: "image/png" }));
        composer.dispatchEvent(
          new DragEvent("drop", {
            bubbles: true,
            cancelable: true,
            dataTransfer,
          }),
        );
      }
    }, files);
  await drop(["first.png", 2560]);
  const chips = page.locator("#attachment button");
  await chips.first().waitFor();
  const error = page
    .locator("#attachmentStatus")
    .getByText("Attachments exceed 4 MiB in total.", {
      exact: true,
    });
  await click(page, "Files");
  await click(page, "project.png");
  await click(page, "Attach to prompt");
  await page
    .locator("#toast")
    .filter({ hasText: "Attachments exceed 4 MiB in total." })
    .waitFor();
  assert.equal(await chips.count(), 1);
  await click(page, "Close panel");
  await drop(["second.png", 2560]);
  await error.waitFor();
  assert.deepEqual(await chips.allTextContents(), ["first.png"]);
  await drop(["fits.png", 1536]);
  await chips.nth(1).waitFor();
  await chips.first().click();
  await chips.first().click();
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === "third.png")
        await new Promise((resolve) => (window.finishRead = resolve));
      return read.call(this);
    };
  });
  await drop(["third.png", 2560], ["fourth.png", 2560]);
  await error.waitFor();
  await page.evaluate(() => window.finishRead());
  await chips.first().waitFor();
  assert.equal(await chips.count(), 1);
  assert.ok(await error.isVisible());
  assert.deepEqual(await chips.allTextContents(), ["third.png"]);
  await chips.first().click();
  for (let i = 0; i < 8; i++) {
    await drop(["small" + i + ".png", 1]);
    await chips.nth(i).waitFor();
  }
  const prompt = page.locator("#prompt");
  await prompt.fill("@Wel");
  await page.getByRole("option", { name: /Welcome/ }).waitFor();
  assert.equal(await prompt.getAttribute("aria-controls"), "mentions");
  await page.keyboard.press("Enter");
  await page.getByText("Attach up to eight items.", { exact: true }).waitFor();
  assert.equal(await prompt.inputValue(), "@Wel");
  assert.equal(await chips.count(), 8);
});

test("provider form keeps a custom URL and checks the chosen model only after confirmation", async (t) => {
  const checks = [];
  const { page, providerBase, requests } = await ownerPage(t, {
    respond(body, _n, req) {
      checks.push({
        body,
        authorized:
          req.headers.authorization === "Bearer disposable-server-only",
      });
      return body.model === "reject" ? { status: 401 } : { text: "OK" };
    },
  });
  await click(page, "Settings");
  await click(page, "Model providers");
  await click(page, "Add provider");
  await page.getByLabel("Provider name").fill("custom");
  const format = page.getByLabel("API format");
  const url = page.getByLabel("Base URL", { exact: true });
  await format.selectOption("anthropic-messages");
  assert.equal(await url.inputValue(), "https://api.anthropic.com");
  await url.fill(providerBase);
  await format.selectOption("openai-responses");
  assert.equal(await url.inputValue(), providerBase);
  await format.selectOption("anthropic-messages");
  await page.getByLabel("These models support thinking levels").check();
  await page.getByLabel("Thinking mode").selectOption("manual");
  await page.getByLabel("Apply token preset").selectOption("compact");
  assert.equal(await page.getByLabel("Context window").inputValue(), "8192");
  assert.equal(
    await page.getByLabel("Maximum output tokens").inputValue(),
    "2048",
  );
  await page.getByLabel("Context window").fill("16384");
  await format.selectOption("openai-responses");
  await format.selectOption("openai-completions");
  assert.equal(await url.inputValue(), providerBase);
  assert.equal(await page.getByLabel("Context window").inputValue(), "16384");
  assert(!(await page.getByLabel("Thinking mode").isVisible()));
  await page.getByLabel("Model IDs").fill("alias,reject");
  await page.getByLabel("API key or").fill("$BW_TEST_PROVIDER_KEY");
  await click(page, "Save provider");
  await page.getByText("Provider added").waitFor();
  await click(page, "Settings");
  await click(page, "Model providers");
  await click(page, "Check connection");
  const dialog = page.getByRole("dialog");
  await dialog
    .getByText(providerBase + "/chat/completions", { exact: true })
    .waitFor();
  assert.match(await dialog.innerText(), /may charge/i);
  assert.match(await dialog.innerText(), /No workspace content/i);
  assert.equal(requests.length, 0);
  const picker = dialog.getByRole("combobox", { name: "Model", exact: true });
  await picker.selectOption("custom/reject");
  allowApiFailure(page, "check-provider", 400);
  await click(dialog, "Send check");
  await dialog
    .getByText(
      "The provider returned HTTP 401. Check the credentials and model ID.",
    )
    .waitFor();
  await picker.selectOption("custom/alias");
  await click(dialog, "Send check");
  await page.getByText("Connection verified").waitFor();
  assert.equal(checks.length, 2);
  assert.deepEqual(checks[1], {
    authorized: true,
    body: {
      model: "alias",
      stream: true,
      max_completion_tokens: 16,
      messages: [{ role: "user", content: "Reply OK." }],
    },
  });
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

test("the model picker explains an unavailable default and still offers working providers", async (t) => {
  const { page, dir } = await ownerPage(t);
  const path = join(dir, "models.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.defaultModel = "unavailable/test-model";
  config.providers.unavailable = {
    ...config.providers.localtest,
    apiKey: "$MISSING",
  };
  await writeFile(path, JSON.stringify(config));
  await page.locator('#actions [data-act="model"]').click();
  const dialog = page.getByRole("menu");
  await btn(dialog, "localtest/test-model").waitFor();
  assert.match(await dialog.innerText(), /unavailable.*environment/i);
  assert.equal(await btn(dialog, "Default model").count(), 0);
  await click(dialog, "localtest/test-model");
  await page.locator("#prompt").fill("Ready");
  await click(page, "Send");
  await page.locator(".entry.assistant").waitFor();
});

test("model picker distinguishes reported usage from the request budget", async (t) => {
  const { page } = await ownerPage(t, {
    onModel({ res, turn }) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (turn === 2)
        return res.end(
          'data: {"choices":[{"delta":{"content":"Uncounted."},"finish_reason":"stop"}]}\n\n',
        );
      res.end(
        'data: {"choices":[{"delta":{"content":"Checked."},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":220,"completion_tokens":11}}\n\n',
      );
    },
  });
  await page.locator("#prompt").fill("Count the tokens");
  await click(page, "Send");
  await page.locator(".entry.assistant").waitFor();
  await page.locator('#actions [data-act="model"]').click();
  const dialog = page.getByRole("menu");
  await btn(dialog, "localtest/test-model").waitFor();
  assert.match(await dialog.innerText(), /220 input.*11 output/i);
  assert.match(
    await dialog.innerText(),
    /Turn · 1 request · 220 input · 11 output/,
  );
  assert.match(await dialog.innerText(), /Estimated input · [1-9]/);
  await page.keyboard.press("Escape");
  await page.locator("#prompt").fill("No counts");
  await click(page, "Send");
  await page.getByText("Uncounted.", { exact: true }).waitFor();
  await page.locator('#actions [data-act="model"]').click();
  await btn(dialog, "localtest/test-model").waitFor();
  const usage = await dialog.innerText();
  assert.match(usage, /Last request · unknown input · unknown output/);
  assert.match(usage, /Turn · 1 request · unknown input · unknown output/);
  assert.match(
    usage,
    /Session · 2 requests · 220 input \(1\/2 reported\) · 11 output \(1\/2 reported\)/,
  );
  await snap(page, "usage");
});
test(
  "widget reconciles a remote update during a failed commit and isolates watchers",
  { timeout: 30000 },
  async (t) => {
    const { page, api } = await ownerPage(t);
    await click(page, "Workspace options");
    await click(page, "New widget");
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Sync");
    await page.getByLabel("HTML", { exact: true }).fill("<p>sync</p>");
    await click(page, "Create");
    const frame = page.frameLocator("#widget iframe").locator("p");
    await frame.waitFor();
    const result = await frame.evaluate(async () => {
      const { state } = window.bloodwaffle;
      let seen = 0;
      state.watch((v, { pending }) => {
        if (pending) throw Error("isolated");
      });
      state.watch(() => seen++);
      await state.change((d) => {
        d.n = 1;
      });
      return [state.value.n, seen];
    });
    assert.deepEqual(result, [1, 3]);
    let release, ready;
    const waiting = new Promise((r) => (ready = r));
    const hold = new Promise((r) => (release = r));
    await page.route("**/api", async (route) => {
      const op = route.request().postDataJSON().op;
      if (op !== "widget-state") return route.continue();
      ready();
      await hold;
      allowApiFailure(page, "widget-state", 503);
      await route.fulfill({ status: 503, json: { error: "offline" } });
    });
    const update = frame.evaluate(() =>
      window.bloodwaffle.state
        .change((d) => {
          d.n = 2;
        })
        .catch((e) => e.message),
    );
    await waiting;
    const token = await page.evaluate(() =>
      localStorage.getItem("bloodwaffle.auth"),
    );
    const id = Number(page.url().split("#")[1]);
    const s = await api(token, { op: "state", id });
    const next = page.waitForResponse(
      async (r) =>
        r.url().endsWith("/api") &&
        r.request().postDataJSON().op === "state" &&
        r.status() === 200 &&
        (await r.json()).dataVersion > s.dataVersion,
    );
    await api(token, {
      op: "widget-state",
      id,
      subject: s.rows.find((r) => r.id === id).version,
      version: s.dataVersion,
      text: '{"n":3}',
    });
    await next;
    await page.waitForTimeout(180);
    release();
    assert.equal(await update, "offline");
    assert.equal(
      await frame.evaluate(() => window.bloodwaffle.state.value.n),
      3,
    );
  },
);
for (const failure of ["denied reads", "quota exceeded"])
  test("a single sign-in works in memory with " + failure, async (t) => {
    const browser = await pw[browserName].launch();
    t.after(() => browser.close());
    const { base, link, requests } = await setup(t);
    const page = await newPage(t, browser);
    page.setDefaultTimeout(6500);
    await page.addInitScript((failure) => {
      if (failure === "denied reads") {
        for (const key of ["localStorage", "sessionStorage"])
          Object.defineProperty(window, key, {
            get() {
              throw new DOMException("Storage denied", "SecurityError");
            },
          });
      } else {
        Storage.prototype.setItem = () => {
          throw new DOMException("Storage full", "QuotaExceededError");
        };
      }
    }, failure);
    let joins = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/api") && r.postDataJSON().op === "join") joins++;
    });
    await page.goto(base + "/#owner=" + link);
    await page.locator("#prompt").waitFor();
    await page
      .locator("#warning")
      .getByText(/in memory/i)
      .waitFor();
    assert.equal(page.url(), base + "/#2");
    await page.locator("#rail [data-act=rail]").click();
    await click(page, "Show sidebar");
    await page.locator("#prompt").fill("Memory only");
    await click(page, "Send");
    await page.locator(".entry.assistant").waitFor();
    assert.equal(joins, 1);
    assert.equal(requests.length, 1);
    await click(page, "Settings");
    await click(page, "Sign out");
    await page
      .locator("#gate")
      .getByText(/signed out on this device/i)
      .waitFor();
    assert.equal(await page.locator("#transcript").innerText(), "");
  });

test("invitation replacement warns before clearing drafts and rotates storage once across tabs", async (t) => {
  const { page, base, api } = await ownerPage(t);
  const owner = await browserToken(page);
  const invitation = await api(owner, { op: "invite", id: 2, role: 2 });
  const peer = await page.context().newPage();
  peer.setDefaultTimeout(6500);
  await peer.addInitScript(() => {
    window.addEventListener("storage", (e) => {
      if (e.key === "bloodwaffle.auth") {
        const values = JSON.parse(
          sessionStorage.getItem("observations") || "[]",
        );
        values.push(!!e.newValue);
        sessionStorage.setItem("observations", JSON.stringify(values));
      }
    });
  });
  await peer.goto(base + "/#2");
  await click(peer, "Settings");
  await peer.getByLabel("Restore draft text in this tab").check();
  await click(peer, "Close");
  await peer.locator("#prompt").fill("Private from the other tab");
  await page.bringToFront();
  await page.locator("#prompt").fill("Keep this until confirmed");
  await page.evaluate((token) => {
    location.hash = "#invite=" + token;
  }, invitation.token);
  await click(page, "Accept invitation");
  await click(page, "Cancel");
  assert.equal(
    await page.locator("#prompt").inputValue(),
    "Keep this until confirmed",
  );
  assert.equal(await browserToken(page), owner);
  await click(page, "Accept invitation");
  await click(page, "Discard and continue");
  await page.locator("#prompt").waitFor();
  assert.notEqual(await browserToken(page), owner);
  await peer.bringToFront();
  await until(() =>
    peer
      .evaluate(() => !sessionStorage.getItem("bloodwaffle.tabDrafts"))
      .catch(() => false),
  );
  await peer.locator("#prompt").waitFor();
  assert.equal(await peer.locator("#prompt").inputValue(), "");
  assert.deepEqual(
    await peer.evaluate(() =>
      JSON.parse(sessionStorage.getItem("observations")),
    ),
    [true],
  );
});

test("offline sign out clears local work and distinguishes failed server and storage cleanup", async (t) => {
  const { page, api } = await ownerPage(t);
  const original = await browserToken(page);
  await click(page, "Settings");
  await page.getByLabel("Restore draft text in this tab").check();
  await click(page, "Close");
  await page.locator("#prompt").fill("Private offline draft");
  await page.route("**/api", (route) =>
    route.request().postDataJSON().op === "logoutAll"
      ? route.abort("failed")
      : route.continue(),
  );
  await page.evaluate(() => {
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (key === "bloodwaffle.auth")
        throw new DOMException("Storage blocked", "SecurityError");
      return remove.call(this, key);
    };
  });
  allowApiFailure(page, "logoutAll");
  await click(page, "Settings");
  await click(page, "Devices and links");
  await click(page, "Sign out on all devices");
  await click(page, "Sign out everywhere");
  const gate = page.locator("#gate");
  await gate.getByText(/could not confirm.*server/i).waitFor();
  assert.match(await gate.innerText(), /clear site data/i);
  assert.ok(!(await browserToken(page)));
  assert.equal(await page.locator("#prompt").inputValue(), "");
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("bloodwaffle.tabDrafts")),
    null,
  );
  assert.equal(await page.locator("#tree").textContent(), "");
  await api(original, { op: "state", id: 2 });
});

test("a delayed logout response leaves the replacement account and draft intact", async (t) => {
  const { page, api } = await ownerPage(t);
  const owner = await browserToken(page);
  const link = await api(owner, { op: "invite", id: 2, role: 2 });
  let release;
  const hold = new Promise((ok) => {
    release = ok;
  });
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "logout") return route.continue();
    const response = await route.fetch();
    await hold;
    return route.fulfill({ response });
  });
  const pending = apiResponse(page, "logout");
  await click(page, "Settings");
  await click(page, "Sign out");
  try {
    await page.locator("#gate").waitFor();
    assert.equal(await browserToken(page), null);
    await page.evaluate((token) => {
      location.hash = "#invite=" + token;
    }, link.token);
    await page.getByLabel("Your name").fill("Second account");
    await click(page, "Accept invitation");
    await page.locator("#prompt").fill("Replacement draft");
  } finally {
    release();
  }
  await (await pending).finished();
  const current = await browserToken(page);
  assert.equal((await api(current, { op: "state" })).name, "Second account");
  assert.equal(await page.locator("#prompt").inputValue(), "Replacement draft");
  assert.ok(await page.locator("#gate").isHidden());
});

test("cold navigation retries the requested document, pauses and allows a manual retry", async (t) => {
  const { page, base } = await ownerPage(t);
  const targets = [];
  let online = false;
  await page.goto("about:blank");
  await page.route("**/api", (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "state") return route.continue();
    targets.push(body.id);
    if (online) return route.continue();
    allowApiFailure(page, "state", 503);
    return route.fulfill({
      status: 503,
      json: { error: "Workspace unavailable" },
    });
  });
  await page.goto(base + "/#3");
  await page.getByText(/automatic retries paused/i).waitFor();
  assert.deepEqual(targets, [3, 3, 3]);
  assert.equal(page.url(), base + "/#3");
  online = true;
  await click(page, "Retry now");
  await page.locator("#document h2").waitFor();
  assert.equal(page.url(), base + "/#3");
  assert.equal(targets[3], 3);
});

test("retry after a completed sign-in never reuses a one-use link or retries an expired one", async (t) => {
  const browser = await pw[browserName].launch();
  t.after(() => browser.close());
  const { base, link } = await setup(t);
  const page = await newPage(t, browser);
  page.setDefaultTimeout(6500);
  let joins = 0,
    states = 0;
  await page.route("**/api", (route) => {
    const op = route.request().postDataJSON().op;
    if (op === "join") joins++;
    if (op === "state" && ++states === 1) {
      allowApiFailure(page, "state", 503);
      return route.fulfill({ status: 503, json: { error: "Try again" } });
    }
    return route.continue();
  });
  await page.goto(base + "/#owner=" + link);
  await page.locator("#prompt").waitFor();
  assert.equal(page.url(), base + "/#2");
  assert.equal(joins, 1);
  assert.ok(states >= 2);
  allowApiFailure(page, "join", 410);
  await page.evaluate((token) => {
    location.hash = "#owner=" + token;
  }, link);
  await page
    .locator("#gate")
    .getByText(/expired|was used/i)
    .waitFor();
  assert.equal(joins, 2);
  assert.equal(page.url(), base + "/");
  assert.equal(await btn(page, "Retry now").count(), 0);
});

async function restoreText(page) {
  await click(page, "Settings");
  await page.getByLabel("Restore draft text in this tab").check();
  await click(page, "Close");
}

test("lost machine access requires a fresh audience and discards private attachments", async (t) => {
  const { page, api, base, requests } = await ownerPage(t);
  const owner = await browserToken(page);
  const { id } = await api(owner, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Review",
  });
  const guest = await api("", {
    op: "join",
    name: "Riley",
    token: (await api(owner, { op: "invite", id, role: 2 })).token,
  });
  const access = (flag) => api(owner, { op: "work", subject: guest.id, flag });
  await access(true);
  const peer = await anotherDevice(t, page, base + "/#" + id, guest.token);
  const field = peer.locator("#prompt");
  await restoreText(peer);
  await field.fill("Keep my draft");
  // A file can finish while WebKit is delivering the resize caused by
  // the Reading notice. Deliver the bytes at that point deterministically.
  await peer.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      const bytes = await read.call(this);
      await new Promise((resolve) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          resolve();
        });
        observer.observe(document.querySelector("#transcript"));
      });
      return bytes;
    };
  });
  await dropAttachment(peer, "private.txt", 12);
  await peer.locator("#attachment button").waitFor();
  await access(false);
  await btn(peer, "Choose audience").waitFor();
  assert.equal(await field.inputValue(), "Keep my draft");
  assert.equal(await peer.locator("#attachment button").count(), 0);
  assert.equal(await btn(peer, "Send").isDisabled(), true);
  await field.press("Enter");
  await access(true);
  await peer.reload();
  await btn(peer, "Choose audience").waitFor();
  assert.equal(await field.inputValue(), "Keep my draft");
  await click(peer, "Choose audience");
  await click(peer, "Request a plan");
  assert.equal(await field.inputValue(), "/plan Keep my draft");
  await btn(peer, "Request a plan").waitFor();
  const sent = apiResponse(peer, "request");
  await click(peer, "Send");
  assert.equal(
    (await sent).request().postDataJSON().text,
    "/plan Keep my draft",
  );
  assert.equal(requests.length, 0);
});

test("an opted-in request retains its audience when machine access changes before reload", async (t) => {
  const { page, api, base, requests } = await ownerPage(t);
  const owner = await browserToken(page);
  const { id } = await api(owner, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Request drafts",
  });
  const invite = await api(owner, { op: "invite", id, role: 2 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Team",
  });
  const peer = await anotherDevice(t, page, base + "/#" + id, guest.token);
  await restoreText(peer);
  await peer.locator("#prompt").fill("Ask for help");
  await click(peer, "Message team");
  await click(peer, "Request a run");
  assert.match(
    await peer.evaluate(() => sessionStorage.getItem("bloodwaffle.tabDrafts")),
    /request/,
  );
  await api(owner, { op: "work", subject: guest.id, flag: true });
  await peer.reload();
  await btn(peer, "Request a run").waitFor();
  const sent = apiResponse(peer, "request");
  await click(peer, "Send");
  assert.equal((await sent).request().postDataJSON().text, "Ask for help");
  await peer.locator(".entry.request").waitFor();
  assert.equal(requests.length, 0);
});

test("restored plan and attachment intent require separate review before sending text", async (t) => {
  const { page, api, requests } = await ownerPage(t, {
    respond: () => ({
      text: "# Project\nPlan this.\n## Verification\nTry it.",
    }),
  });
  const token = await browserToken(page);
  const { id } = await api(token, { op: "plan", id: 2, text: "Existing plan" });
  await click(page, "Existing plan");
  await btn(page, "Review plan").waitFor();
  await restoreText(page);
  await click(page, "Review plan");
  await click(page, "Revise plan");
  await page.locator("#prompt").fill("/plan Add a check");
  await click(page, "Attach files");
  await click(page.getByRole("menu"), "Welcome");
  const saved = await page.evaluate(() =>
    sessionStorage.getItem("bloodwaffle.tabDrafts"),
  );
  assert.doesNotMatch(saved, /Welcome|documentBytes|modelCatalog/);
  const doc = (await api(token, { op: "state", id })).actions.find(
    (a) => a.op === "open",
  ).id;
  await api(token, {
    op: "edit",
    id: doc,
    version: 1,
    text: "# Revised\nCheck twice.",
  });
  await page.reload();
  await btn(page, "Review plan").waitFor();
  await click(page, "Send");
  await page.getByText(/review the current plan/i).waitFor();
  assert.equal(requests.length, 1);
  assert.equal(await btn(page, "Revise plan").count(), 0);
  await click(page, "Review plan");
  await page.locator("#panel article").getByText("Check twice.").waitFor();
  assert.equal(await btn(page, "Review v2").count(), 0);
  await click(page, "Revise plan");
  await click(page, "Send");
  const review = page.getByRole("dialog");
  await review.getByText(/attachments were not restored/i).waitFor();
  assert.equal(requests.length, 1);
  await click(review, "Use text only");
  assert.equal(await page.locator("#prompt").inputValue(), "/plan Add a check");
  const sent = apiResponse(page, "prompt");
  await click(page, "Send");
  const command = (await sent).request().postDataJSON();
  assert.equal(command.subject, doc);
  assert.equal(command.version, 2);
  assert.deepEqual(command.files, []);
  await page.locator(".entry.assistant").nth(1).waitFor();
  assert.ok(requests[1].at(-1).content.includes("Check twice."));
});

for (const status of [200, 503])
  test(
    "a delayed document save preserves newer typing after status " + status,
    async (t) => {
      const { page } = await ownerPage(t);
      await click(page, "Welcome");
      await click(page, "Edit");
      const editor = page.getByLabel("Edit document");
      await editor.fill("First edit");
      let release, started;
      const hold = new Promise((ok) => {
        release = ok;
      });
      const pending = new Promise((ok) => {
        started = ok;
      });
      await page.route("**/api", async (route) => {
        if (route.request().postDataJSON().op !== "edit")
          return route.continue();
        started();
        await hold;
        if (status === 200) return route.continue();
        allowApiFailure(page, "edit", 503);
        return route.fulfill({ status, json: { error: "Not saved" } });
      });
      const response = apiResponse(page, "edit");
      await click(page, "Save");
      await pending;
      try {
        assert.ok(await btn(page, "Cancel").isDisabled());
        await editor.fill("Still typing");
        await click(page, "Workspace");
        assert.equal(await editor.inputValue(), "Still typing");
      } finally {
        release();
      }
      assert.equal((await response).status(), status);
      await until(async () => !(await btn(page, "Cancel").isDisabled()));
      assert.equal(await editor.inputValue(), "Still typing");
      await page.unroute("**/api");
      await click(page, "Save");
      await page
        .locator("#document article")
        .getByText("Still typing")
        .waitFor();
    },
  );

test("private drafts are opt-in, reload only text and clear on logout", async (t) => {
  const { page: p } = await ownerPage(t);
  const field = p.locator("#prompt");
  await field.fill("private");
  await p.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(), "");
  await click(p, "Settings");
  await p.getByLabel("Restore draft text in this tab").check({ timeout: 1200 });
  await click(p, "Close");
  await field.fill("restore me");
  await p.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(), "restore me");
  await click(p, "Settings");
  await click(p, "Sign out");
  await click(p, "Discard and sign out");
  await p.locator("#gate").waitFor();
  assert(
    !(await p.evaluate(() =>
      JSON.stringify(sessionStorage).includes("restore me"),
    )),
  );
});
test("cancelling block and sign out everywhere sends no requests", async (t) => {
  const { page: p, api } = await ownerPage(t);
  const owner = await p.evaluate(() =>
    localStorage.getItem("bloodwaffle.auth"),
  );
  const { token } = await api(owner, { op: "invite", id: 2, role: 2 });
  await api("", { op: "join", token, name: "Eve" });
  const actions = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/api")) actions.push(r.postDataJSON().op);
  });
  await click(p, "Settings");
  await click(p, "People and groups");
  await click(p, "Block");
  await p
    .getByText(/Block Eve/)
    .first()
    .waitFor({ timeout: 1200 });
  await click(p, "Cancel");
  await click(p, "Settings");
  await click(p, "Devices and links");
  await click(p, "Sign out on all devices");
  await click(p, "Cancel");
  assert(!actions.includes("block") && !actions.includes("logoutAll"));
  await api(owner, { op: "state", id: 2 });
});
test("widget presence continues during motion and downloads strip leading dots after spaces", async (t) => {
  const { page } = await ownerPage(t);
  await click(page, "Workspace options");
  await click(page, "New widget");
  await page
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Sharing");
  await page.getByLabel("HTML", { exact: true }).fill("<p>active</p>");
  await click(page, "Create");
  const frame = page.frameLocator("#widget iframe").locator("p");
  await frame.click();
  const values = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "presence")
      values.push(JSON.parse(r.postDataJSON().text));
  });
  await frame.evaluate(async () => {
    const pending = [];
    for (let i = 0; i < 20; i++) {
      pending.push(window.bloodwaffle.presence.set({ x: i }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await Promise.all(pending);
  });
  assert(values.length >= 2 && values.length < 20);
  assert.equal(values.at(-1).x, 19);
  await frame.evaluate(() => {
    void window.bloodwaffle.download(new Blob(["a"]), "  . .hidden.txt ");
  });
  await page
    .getByRole("alertdialog", { name: "Save this file?" })
    .getByText("hidden.txt · 1 byte", { exact: true })
    .waitFor();
  await click(page, "Cancel");
});

const browserToken = (page) =>
  page.evaluate(() => localStorage.getItem("bloodwaffle.auth"));
async function anotherDevice(t, page, url, token, prepare) {
  const other = await newPage(t, page.context().browser());
  other.setDefaultTimeout(6500);
  await other.addInitScript(
    (value) => localStorage.setItem("bloodwaffle.auth", value),
    token,
  );
  if (prepare) await prepare(other);
  await other.goto(url);
  return other;
}
const apiResponse = (page, op) =>
  page.waitForResponse(
    (r) => r.url().endsWith("/api") && r.request().postDataJSON().op === op,
  );
const nextState = (page, id) =>
  page.waitForRequest(
    (r) =>
      r.url().endsWith("/api") &&
      r.postDataJSON().op === "state" &&
      r.postDataJSON().id === id,
  );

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
    await page.evaluate(() =>
      document.querySelector('[data-act="edit"]').click(),
    );
    assert.equal(await page.locator("#editor").count(), 0);
  } finally {
    release();
  }
  await page.getByText("Interrupted load").waitFor();
  assert.equal(page.url(), previous);
  await click(page, "Edit");
  await page.locator("#editor").fill("Recovered A");
  await click(page, "Save");
  await page.getByText("Recovered A").waitFor();
  assert.equal((await api(token, { op: "state", id })).text, "Original B");
  assert.deepEqual(sent, ["edit"]);
  await page.unroute("**/api");
  await click(page, "Another note");
  await page.getByText("Original B").waitFor();
  assert.equal(page.url(), base + "/#" + id);
});

test("history restores the route on refused edits and strips one-use links", async (t) => {
  const { page, api, base } = await ownerPage(t);
  const { token } = await api(await browserToken(page), {
    op: "invite",
    id: 2,
    role: 2,
  });
  await click(page, "Welcome");
  await click(page, "Edit");
  const url = page.url();
  await page.locator("#editor").fill("Keep this edit");
  await page.locator("#editor").evaluate((el) => el.setSelectionRange(5, 9));
  await page.goBack();
  const leave = page.getByRole("alertdialog", { name: /Discard.*Welcome/ });
  await leave.waitFor();
  await page.keyboard.press("Escape");
  await leave.waitFor({ state: "hidden" });
  await page.waitForURL(url);
  assert.equal(await page.locator("#editor").inputValue(), "Keep this edit");
  assert.deepEqual(
    await page
      .locator("#editor")
      .evaluate((el) => [
        document.activeElement === el,
        el.selectionStart,
        el.selectionEnd,
      ]),
    [true, 5, 9],
  );
  await page.evaluate((hash) => (location.hash = hash), "invite=" + token);
  await leave.waitFor();
  assert.equal(page.url(), base + "/");
  await click(leave, "Discard");
  await btn(page, "Accept invitation").waitFor();
  assert.equal(page.url(), base + "/");
  await click(page, "Back to workspace");
  await page.locator("#prompt").waitFor();
  await page.evaluate(() => (location.hash = "1e1"));
  await page.waitForURL(base + "/#2");
});

async function runningSession(t, attach = false) {
  const f = await ownerPage(t, {
    respond: (_, n) =>
      n === 1 ? { text: "Waiting", hold: true } : { text: "Finished." },
  });
  const { page, api } = f;
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Live chat",
  });
  await click(page, "Live chat");
  await page.waitForURL(f.base + "/#" + id);
  if (attach) {
    await click(page, "Attach files");
    await click(page.getByRole("menu"), "Welcome");
    await page.locator("#attachment button").waitFor();
  }
  await page.locator("#prompt").fill("My next prompt");
  await api(token, { op: "prompt", id, text: "Begin" });
  await btn(page, "Stop agent").waitFor();
  await page.getByText("Waiting", { exact: true }).waitFor();
  assert.equal(await page.locator("#prompt").inputValue(), "My next prompt");
  return { ...f, id, token };
}
async function pairedTurn(t, approval = false, restart = false) {
  const fixture = await ownerPage(t, {
    respond: (_, round) =>
      approval && round <= 2
        ? {
            calls: [
              {
                name: "write",
                args: { path: "review.txt", content: "Attempt " + round },
              },
            ],
          }
        : { text: "Working " + round, hold: true },
  });
  const { page, base, api } = fixture;
  const token = await browserToken(page);
  if (approval)
    await api(token, {
      op: "coding",
      id: 2,
      coding: { own: true, confirm: true },
    });
  const { id } = await api(token, { op: "prompt", id: 2, text: "First task" });
  const url = base + "/#" + id;
  const login = await api("", {
    op: "join",
    kind: "login",
    token: (await api(token, { op: "pair", subject: 1 })).token,
  });
  // A state response can trigger another request for the transcript avatar.
  // Track only requests forwarded to the listener. The held Stop stays
  // in the outer route until the replacement turn is running.
  const pending = new Set();
  let reopening;
  const guard = async (device) => {
    device.on("requestfinished", (request) => pending.delete(request));
    device.on("requestfailed", (request) => pending.delete(request));
    await device.route(base + "/**", async (route) => {
      const request = route.request();
      if (reopening) {
        if (
          request.url() === base + "/api" &&
          request.postDataJSON()?.op === "state"
        )
          return route.fulfill({ status: 204 });
        await reopening.promise;
      }
      pending.add(request);
      return route.fallback();
    });
  };
  if (restart) await guard(page);
  const peer = await anotherDevice(
    t,
    page,
    url,
    login.token,
    restart ? guard : undefined,
  );
  await page.goto(url);
  const ready = (p, round) =>
    approval
      ? toolReview(p, "Write this file?").waitFor()
      : p.getByText("Working " + round, { exact: true }).waitFor();
  await Promise.all([ready(page, 1), ready(peer, 1)]);
  const snapshot = () => api(token, { op: "state", id });
  const first = (await snapshot()).live;
  const replace = async () => {
    await click(peer, "Stop agent");
    await btn(peer, "Send").waitFor();
    if (restart) {
      reopening = Promise.withResolvers();
      try {
        await until(() => pending.size === 0);
        await fixture.stop();
        await fixture.start();
      } finally {
        reopening.resolve();
        reopening = null;
      }
      // Only the delayed Stop should come from the old instance. Reload
      // the sending device so its model review belongs to the new server.
      await peer.reload();
      await btn(peer, "Send").waitFor();
    }
    await peer.locator("#prompt").fill("Replacement task");
    const sent = apiResponse(peer, "prompt");
    await click(peer, "Send");
    const reply = await sent;
    assert.equal(reply.status(), 200);
    assert.equal(
      reply.request().postDataJSON().token,
      (await snapshot()).modelCatalog,
    );
    await ready(peer, 2);
    const live = (await snapshot()).live;
    assert.ok(live.turn && live.turn !== first.turn);
    if (restart)
      assert.notEqual(live.turn.split(":")[0], first.turn.split(":")[0]);
    return live;
  };
  return { ...fixture, first, snapshot, replace, id };
}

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
  const decline = async () => {
    assert.ok(await btn(review, "Allow once").isVisible());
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
  await decline();
  await page.getByText("Reviews complete", { exact: true }).waitFor();
  assert.equal(decisions.length, 4);
  assert.equal(new Set(decisions.map((d) => d.name)).size, 4);
  assert.ok(decisions.every((d) => d.token && !d.flag && d.kind === "cancel"));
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
    assert.equal((await decision).request().postDataJSON().flag, false);
    await review.waitFor({ state: "hidden" });
  }
  await page.getByText("Declined all", { exact: true }).waitFor();
});

test("turn review uses only the latest authorised records", async () => {
  const fixtures = JSON.parse(await readFile("tests/turn-review.json", "utf8"));
  for (const fixture of fixtures) {
    const row = {
      id: 3,
      role: fixture.role ?? 4,
      active: true,
      running: false,
      kind: "session",
    };
    const events = fixture.events.map((event, index) => ({
      id: index * 2 + 1,
      author: 0,
      name: "",
      text: "",
      ...event,
    }));
    const review = turnReview(
      {
        work: fixture.work ?? true,
        selected: 3,
        events,
        folder: fixture.folder,
        lastRun: fixture.lastRun,
      },
      row,
    );
    assert.equal(review?.outcome, fixture.outcome, fixture.name);
    assert.deepEqual(
      review?.reports ?? [],
      fixture.reports ?? [],
      fixture.name,
    );
    assert.deepEqual(
      review?.run?.paths ?? [],
      fixture.paths ?? [],
      fixture.name,
    );
    assert.equal(
      review?.incomplete ?? false,
      fixture.incomplete ?? false,
      fixture.name,
    );
    assert.equal(
      review?.failed ?? false,
      fixture.failed ?? false,
      fixture.name,
    );
  }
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
  const browser = await pw[browserName].launch({ headless: true });
  t.after(() => browser.close());
  const open = async (credential) => {
    const page = await newPage(t, browser, {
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
  assert.match(await evidence.innerText(), /Current status unknown/);
  assert.doesNotMatch(await evidence.innerText(), /Verification incomplete/);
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

test("editor review leaves the draft and Changes panel open and separates recorded writes from the checkout", async (t) => {
  const { page, folder, api } = await ownerPage(t);
  const token = await browserToken(page);
  await repository(folder);
  await api(token, {
    op: "coding",
    id: 2,
    coding: { own: true, confirm: true },
  });
  await click(page, "Welcome");
  await click(page, "Edit");
  const editor = page.locator("#editor");
  await editor.fill("Keep these unsaved notes");
  await click(page, "Files");
  await click(page, "Changes");
  await page.locator('[data-act="patch"][data-id="note.txt"]').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const { id } = await api(token, { op: "prompt", id: 2, text: "write test" });
  const pending = btn(page, "Review waiting tool");
  await pending.waitFor();
  await capture(page, "pending-in-editor");
  await writeFile(join(folder, "external.txt"), "Someone else");
  await pending.click();
  const review = page.getByRole("dialog");
  await review.getByText("proof.txt", { exact: true }).waitFor();
  await review.getByText(/\d+:\d\d left/).waitFor();
  await page.keyboard.press("Escape");
  await pending.click();
  const decision = apiResponse(page, "dialog");
  await click(review, "Allow once");
  const sent = (await decision).request().postDataJSON();
  assert.equal(sent.id, id);
  assert.ok(sent.token && sent.name && sent.flag);
  await pending.waitFor({ state: "detached" });
  await page.locator('[data-act="patch"][data-id="note.txt"]').waitFor();
  assert.equal(await editor.inputValue(), "Keep these unsaved notes");
  assert.ok(page.url().endsWith("#3"));
  await click(page, "Close panel");
  await click(page, "Save");
  await page
    .locator("#document article")
    .getByText("Keep these unsaved notes")
    .waitFor();
  await click(page, "Show sidebar");
  await click(page, "write test");
  await click(page, "Review project changes");
  const panel = page.locator("#panel");
  await panel.getByText("Current project changes", { exact: true }).waitFor();
  const recorded = panel.locator("[data-run-files]");
  await recorded.waitFor();
  await capture(page, "project-after-turn");
  assert.match(await recorded.innerText(), /proof\.txt/);
  assert.doesNotMatch(await recorded.innerText(), /note\.txt|external\.txt/);
  assert.match(await panel.innerText(), /earlier work and edits by others/);
  for (const name of ["proof.txt", "note.txt", "external.txt"])
    await panel.locator('[data-act="patch"][data-id="' + name + '"]').waitFor();
  await panel.locator('[data-act="patch"][data-id="external.txt"]').click();
  await panel.locator(".added").filter({ hasText: "+Someone else" }).waitFor();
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

test("an ambiguous queue response replays the original body after a replacement starts", async (t) => {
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

test("a second client starting a run cannot turn attachments into a silent text-only submission", async (t) => {
  const { page, api, token, id } = await runningSession(t, true);
  const sent = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "follow_up")
      sent.push(r.postDataJSON());
  });
  await page.locator("#prompt").press("Enter");
  await page
    .locator("#toast, .entry.follow_up")
    .filter({ hasText: /attachment|My next prompt/i })
    .first()
    .waitFor();
  assert.deepEqual(sent, []);
  assert.equal(await page.locator("#prompt").inputValue(), "My next prompt");
  assert(await page.locator("#attachment button").isVisible());
  await api(token, { op: "abort", id });
  await btn(page, "Send").waitFor();
  assert.equal(
    await page.locator("#attachment button").textContent(),
    "Welcome · v1",
  );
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

test("a stale invitation login can retry in place with a name", async (t) => {
  const browser = await pw[browserName].launch();
  t.after(() => browser.close());
  const { base, api, link } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const invitation = await api(token, { op: "invite", id: 2, role: 2 });
  const page = await newPage(t, browser);
  page.setDefaultTimeout(5000);
  await page.addInitScript(() =>
    localStorage.setItem("bloodwaffle.auth", "expired"),
  );
  await page.goto(base + "/#invite=" + invitation.token);
  allowApiFailure(page, "join", 401);
  await click(page, "Accept invitation");
  const field = page.getByLabel("Your name");
  await field.waitFor();
  assert.equal(await page.getByRole("alert").count(), 1);
  assert.equal(await field.getAttribute("aria-describedby"), "linkError");
  assert.ok(await field.evaluate((el) => el === document.activeElement));
  await field.fill("Visitor");
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.equal(page.url(), base + "/");
  await click(page, "Accept invitation");
  await page.locator("#prompt").waitFor();
  assert.equal(
    (await api(await browserToken(page), { op: "state" })).name,
    "Visitor",
  );
});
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

test("privacy and invitations require a separate review after each conflict", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const share = () => api(token, { op: "share", id: 2 });
  const invite = () => api(token, { op: "invite", id: 2, role: 1 });
  const conflict = async (op, label) => {
    allowApiFailure(page, op, 409);
    const response = apiResponse(page, op);
    const previous = await page.locator("#dialogForm").elementHandle();
    await btn(page, label).first().click();
    assert.equal((await response).status(), 409);
    await page.waitForFunction((form) => !form.isConnected, previous);
    await page.getByText(/Access changed/).waitFor();
  };
  await click(page, "Workspace options");
  await click(page, "Make private");
  await page.getByText("Share Workspace", { exact: true }).waitFor();
  assert.equal((await share()).isolated, false);
  const first = await invite();
  await conflict("privacy", "Make private");
  assert.equal((await share()).isolated, false);
  await invite();
  await conflict("withdraw", "Revoke link");
  const pending = (await share()).invites;
  assert.equal(pending.length, 2);
  assert.ok(pending.some((link) => link.id === first.id));
  await api(token, { op: "privacy", id: 2, flag: true });
  await conflict("invite", "Create invitation link");
  assert.equal((await share()).invites.length, 2);
  await click(page, "Inherit access");
  await btn(page, "Make private").waitFor();
  assert.equal((await share()).isolated, false);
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
  await page.getByText("Renamed", { exact: true }).waitFor();
  assert.equal((await api(guest.token, { op: "state", id: 2 })).work, false);
  await api(guest.token, { op: "profile", name: "Reader" });
  allowApiFailure(page, "pair", 409);
  const stalePair = apiResponse(page, "pair");
  await click(page, "Create sign-in link for Renamed");
  assert.equal((await stalePair).status(), 409);
  await btn(page, "Create sign-in link for Reader").waitFor();
  assert.equal((await api(guest.token, { op: "devices" })).length, 1);
  await click(peer, "Settings");
  await click(peer, "Devices and links");
  await click(peer, "Sign in on another device");
  const link = await peer.getByLabel("Device sign-in link").inputValue();
  assert.equal(
    (await api("", { op: "join", kind: "login", token: link.split("=")[1] }))
      .id,
    guest.id,
  );
});

test("membership changes preserve keyboard focus, scroll and pending group text and lock other controls", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const guest = await api("", {
    op: "join",
    name: "Member",
    token: (await api(token, { op: "invite", id: 2, role: 1 })).token,
  });
  const first = await api(token, { op: "group", name: "First" });
  const second = await api(token, { op: "group", name: "Second" });
  await page.setViewportSize({ width: 900, height: 480 });
  await btn(page, "Show sidebar").press("Enter");
  await click(page, "Settings");
  await click(page, "People and groups");
  const name = page.getByLabel("New group");
  await name.fill("Later");
  const picker = page.getByLabel("Manage group");
  await picker.selectOption(String(second.id));
  await btn(page, "Remove group").press("Enter");
  await click(page, "Cancel");
  await btn(page, "Remove group").waitFor();
  assert.ok(
    await btn(page, "Remove group").evaluate(
      (el) => document.activeElement === el,
    ),
  );
  assert.equal(await picker.inputValue(), String(second.id));
  assert.equal(await name.inputValue(), "Later");
  const member = page.getByRole("checkbox", { name: "Member" });
  await member.focus();
  // Checking the first member hides Remove group, reducing the scroll range.
  await page.locator("#modal").evaluate((el) => (el.scrollTop = 150));
  const scroll = () => page.locator("#modal").evaluate((el) => el.scrollTop);
  const before = await scroll();
  assert.ok(before > 0);
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  const changes = [];
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "member") {
      changes.push(body);
      await hold;
    }
    return route.continue();
  });
  try {
    const sent = page.waitForRequest(
      (r) => r.url().endsWith("/api") && r.postDataJSON().op === "member",
    );
    await member.press("Space");
    await sent;
    assert.ok(await picker.isDisabled());
    assert.ok(await btn(page, "Block").isDisabled());
    assert.ok(await btn(page, "Create group").isDisabled());
  } finally {
    release();
  }
  await page.getByText(/1 of \d+ memberships/).waitFor();
  assert.equal(await scroll(), before);
  assert.ok(await member.evaluate((el) => document.activeElement === el));
  assert.equal(await name.inputValue(), "Later");
  assert.equal(await picker.inputValue(), String(second.id));
  assert.equal(changes.length, 1);
  assert.ok(changes[0].token);
  const directory = await api(token, { op: "share", id: 1 });
  assert.deepEqual(
    directory.rows.find((row) => row.id === first.id).members,
    [],
  );
  assert.deepEqual(directory.rows.find((row) => row.id === second.id).members, [
    guest.id,
  ]);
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
  await click(page, "Save");
  await page.getByText("Unsent text").waitFor();
});
test("sign out asks before losing work and forced expiry purges it", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  await page.locator("#prompt").fill("Private input");
  await click(page, "Settings");
  await click(page, "Sign out");
  await click(page, "Cancel");
  assert.equal(await page.locator("#prompt").inputValue(), "Private input");
  allowApiFailure(page, "state", 401);
  await api(token, { op: "logout" });
  await page
    .locator("#gate")
    .getByText(/expired/i)
    .waitFor();
  assert.equal(await page.locator("#prompt").inputValue(), "");
  assert.equal(await browserToken(page), null);
});

test("losing access elsewhere preserves this draft, widget and document attachment", async (t) => {
  const browser = await pw[browserName].launch();
  t.after(() => browser.close());
  const { base, link, api } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const guest = await api("", {
    op: "join",
    name: "Guest",
    token: (await api(token, { op: "invite", id: 2, role: 3 })).token,
  });
  await api(token, { op: "work", subject: guest.id, flag: true });
  const { id } = await api(token, {
    op: "create",
    kind: "session",
    id: 2,
    name: "Elsewhere",
  });
  const page = await newPage(t, browser);
  page.setDefaultTimeout(6500);
  await page.addInitScript(
    (value) => localStorage.setItem("bloodwaffle.auth", value),
    guest.token,
  );
  await page.goto(base + "/#" + id);
  await click(page, "Settings");
  await page.getByLabel("Restore draft text in this tab").check();
  await click(page, "Close");
  await page.locator("#prompt").fill("Revoke this");
  await click(page, "Workspace");
  await page.getByText("What shall we build?").waitFor();
  await page.locator("#prompt").fill("Keep this");
  await click(page, "Attach files");
  await click(page.getByRole("menu"), "Welcome");
  await click(page, "Workspace options");
  await click(page, "New widget");
  await page.getByLabel("HTML", { exact: true }).fill("<p>Draft</p>");
  await api(token, { op: "grant", id, subject: guest.id, role: 0 });
  await btn(page, "Elsewhere").waitFor({ state: "detached" });
  assert.equal(
    await page.getByLabel("HTML", { exact: true }).inputValue(),
    "<p>Draft</p>",
  );
  const saved = await page.evaluate(() => JSON.stringify(sessionStorage));
  assert.match(saved, /Keep this/);
  assert.doesNotMatch(saved, /Revoke this/);
  await click(page, "Close");
  await click(
    page.getByRole("alertdialog", { name: /Discard.*new widget/i }),
    "Discard",
  );
  assert.equal(await page.locator("#prompt").inputValue(), "Keep this");
  assert.equal(
    await page.locator("#attachment button").textContent(),
    "Welcome · v1",
  );
});

for (const source of ["attachment menu", "mention"])
  test(
    "the " + source + " pins the document revision until reattached",
    async (t) => {
      const { page, api, requests } = await ownerPage(t);
      const token = await browserToken(page);
      const prompt = page.locator("#prompt");
      const menu = async () => {
        await click(page, "Attach files");
        await click(page.getByRole("menu"), "Welcome");
      };
      if (source === "mention") {
        await prompt.fill("@Wel");
        await page.getByRole("option", { name: /Welcome/ }).waitFor();
        await prompt.press("Tab");
      } else await menu();
      const chip = page.locator("#attachment button");
      await chip.waitFor();
      await prompt.fill("/plan Review this attachment");
      const sends = [];
      await page.route("**/api", async (route) => {
        const body = route.request().postDataJSON();
        if (body.op === "prompt") {
          sends.push(body);
          if (sends.length === 1)
            await api(token, {
              op: "edit",
              id: 3,
              version: 1,
              text: "Updated shared content",
            });
        }
        return route.continue();
      });
      allowApiFailure(page, "prompt", 409);
      const rejected = apiResponse(page, "prompt");
      await click(page, "Send");
      assert.equal((await rejected).status(), 409);
      await page.getByText(/attached document changed/i).waitFor();
      assert.equal(requests.length, 0);
      assert.equal(await prompt.inputValue(), "/plan Review this attachment");
      assert.deepEqual(sends[0].files, [{ document: 3, version: 1 }]);
      await chip.click();
      await menu();
      await click(page, "Send");
      await page.locator(".entry.assistant").waitFor();
      assert.equal(sends.length, 2);
      assert.notEqual(sends[0].requestId, sends[1].requestId);
      assert.deepEqual(sends[1].files, [{ document: 3, version: 2 }]);
      assert.equal(requests.length, 1);
      assert.match(requests[0].at(-1).content, /Updated shared content/);
      assert.match(
        (
          await api(token, {
            op: "state",
            id: Number(page.url().split("#")[1]),
          })
        ).status,
        /Read-only/,
      );
    },
  );

test("a new session reviews the provider, level and folder before an in-flight settings change", async (t) => {
  const { page, api, requests } = await ownerPage(t, {
    reasoning: true,
  });
  const token = await browserToken(page);
  const before = await api(token, { op: "state", id: 2 });
  const folder = before.folder;
  const other = join(folder, "new project");
  await mkdir(other);
  const prompt = page.locator("#prompt");
  await prompt.fill("/plan Keep my intent");
  const sends = [];
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "prompt") {
      sends.push(body);
      if (sends.length === 1)
        await api(token, {
          op: "defaults",
          id: 2,
          folder: other,
          thinking: "low",
        });
    }
    return route.continue();
  });
  allowApiFailure(page, "prompt", 409);
  const rejected = apiResponse(page, "prompt");
  await click(page, "Send");
  assert.equal((await rejected).status(), 409);
  assert.equal(requests.length, 0);
  const review = page.getByRole("dialog");
  await review.getByText(/new project/).waitFor();
  assert.match(await review.innerText(), /localtest\/test-model/);
  assert.match(await review.innerText(), /low/);
  await click(review, "Use current settings");
  assert.equal(requests.length, 0);
  assert.equal(await prompt.inputValue(), "/plan Keep my intent");
  await click(page, "Send");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(sends.length, 2);
  assert.equal(sends[0].kind, "reviewed-model");
  assert.equal(sends[0].name, "localtest/test-model");
  assert.equal(sends[0].token, before.modelCatalog);
  assert.equal(sends[0].folder, folder);
  assert.equal(sends[0].cursor, "");
  assert.equal(sends[1].folder, other);
  assert.equal(sends[1].cursor, "low");
  assert.ok(!("thinking" in sends[1]) && !("model" in sends[1]));
  assert.notEqual(sends[0].requestId, sends[1].requestId);
  assert.equal(requests.length, 1);
  assert.match(requests[0].at(-1).content, /Keep my intent/);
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

test("saved options refresh the composer without overwriting explicit changes", async (t) => {
  const { page, api } = await ownerPage(t, { reasoning: true });
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Settings test",
  });
  await click(page, "Settings test");
  await btn(page, "Provider default").waitFor();
  await api(token, {
    op: "defaults",
    id,
    model: "localtest/test-model",
    thinking: "low",
  });
  await btn(page, "low").waitFor();
  await btn(page, "localtest/test-model").waitFor();
  await click(page, "low");
  await click(page, "high");
  await api(token, { op: "defaults", id, model: "", thinking: "medium" });
  await btn(page, "localtest/test-model").waitFor();
  await btn(page, "high").waitFor();
  await page.locator("#prompt").fill("Use my explicit thinking level");
  const response = apiResponse(page, "prompt");
  await click(page, "Send");
  const sent = (await response).request().postDataJSON();
  assert.equal(sent.thinking, "high");
  assert.equal(sent.cursor, "high");
  assert.ok(!("model" in sent));
  await page.locator(".entry.assistant").waitFor();
});
test("document markdown retains ordered starts, task state and image descriptions without active content", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "document",
    name: "Checklist",
    text: "4. Four\n5. Five\n\n- [x] Done\n- [ ] More\n\n![Example image](https://example.invalid/ignore.png)\n\n[Bad](javascript:void)\n",
  });
  await click(page, "Checklist");
  const article = page.locator("#document article");
  await article.waitFor();
  const html = (await api(token, { op: "state", id })).html;
  assert.equal(await article.locator("ol").getAttribute("start"), "4", html);
  assert.match(await article.innerText(), /☑\s*Done/);
  assert.match(await article.innerText(), /☐\s*More/);
  assert.match(await article.innerText(), /Example image/);
  assert.equal(await article.locator("input,img,a[href],script").count(), 0);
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

test("review width controls support a coarse pointer with storage blocked", async (t) => {
  const { base, link } = await setup(t);
  const browser = await pw[browserName].launch();
  t.after(() => browser.close());
  const page = await newPage(t, browser, {
    hasTouch: true,
    viewport: { width: 1280, height: 800 },
  });
  page.setDefaultTimeout(6500);
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    }),
  );
  await page.goto(base + "/#owner=" + link);
  await btn(page, "Files").tap();
  const grip = page.getByRole("separator", { name: "Review width" });
  const value = async () => Number(await grip.getAttribute("aria-valuenow"));
  const before = await value();
  await grip.tap();
  await btn(page, "Larger").tap();
  assert.equal(await value(), before + 16);
  await btn(page, "Reset width").tap();
  assert.equal(await value(), before);
  await page.setViewportSize({ width: 820, height: 1024 });
  await btn(page, "Show sidebar").tap();
  await btn(page, "Hide sidebar").tap();
  await btn(page, "Close panel").tap();
  await page.locator("#panel").waitFor({ state: "hidden" });
});

test("review history drops machine access even when Forward precedes the next poll", async (t) => {
  const { page, api, base, folder } = await ownerPage(t);
  const owner = await browserToken(page);
  const { token } = await api(owner, { op: "invite", id: 2, role: 2 });
  const guest = await api("", { op: "join", token, name: "Reviewer" });
  await api(owner, { op: "work", subject: guest.id, flag: true });
  await writeFile(join(folder, "owner-notes.txt"), "Private context");
  const peer = await anotherDevice(t, page, base + "/#2", guest.token);
  let requests = 0;
  peer.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON()?.op === "files")
      requests++;
  });
  await click(peer, "Files");
  await btn(peer, "owner-notes.txt").waitFor();
  await peer.goBack();
  await peer.locator("#panel").waitFor({ state: "hidden" });
  await api(owner, { op: "work", subject: guest.id, flag: false });
  await peer.goForward();
  await peer.getByText(/Review unavailable/).waitFor();
  assert.equal(await btn(peer, "Files").count(), 0);
  assert.equal(await peer.locator("#panel").textContent(), "");
  assert.equal(requests, 1);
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

test("the keyboard skip path stays short with two or 200 messages and reaches links and message actions", async (t) => {
  const { base, token, call, done } = await agent(t, {
    respond: () => ({
      text: "# Notes\n\n[Read more](https://example.org/notes)",
    }),
  });
  const { id } = await call("prompt", { id: 2, text: "Collect the notes" });
  const snapshot = await done(id);
  const browser = await pw[browserName].launch();
  t.after(() => browser.close());
  for (const count of [2, 200]) {
    const page = await newPage(t, browser);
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

test("dialog copy success is announced as status without a visible alert", async (t) => {
  const { page } = await ownerPage(t);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => {} },
    });
  });
  await click(page, "Settings");
  await click(page, "Devices and links");
  await click(page, "Sign in on another device");
  await click(page, "Copy link");
  await page.getByText("Copied", { exact: true }).waitFor();
  const modal = page.getByRole("dialog");
  assert.equal(await modal.getByRole("alert").count(), 0);
  assert.equal(await modal.getByRole("status").innerText(), "Copied");
});

test("Changes keeps metadata separate from repeated signs in a hunk", async (t) => {
  const { page, folder } = await ownerPage(t);
  const git = await repository(folder);
  await writeFile(join(folder, "note.txt"), "--- old\n");
  git("add", "note.txt");
  git(
    "-c",
    "user.email=test@example.org",
    "-c",
    "user.name=Test",
    "commit",
    "-qm",
    "Signs",
  );
  await writeFile(join(folder, "note.txt"), "+++ new\n");
  await click(page, "Files");
  await click(page, "Changes");
  await page.locator('[data-act="patch"][data-id="note.txt"]').click();
  await page.locator(".diff .hunk").waitFor();
  assert.deepEqual(await page.locator(".diff .removed").allTextContents(), [
    "---- old",
  ]);
  assert.deepEqual(await page.locator(".diff .added").allTextContents(), [
    "++++ new",
  ]);
  const text = await page.locator(".diff").innerText();
  assert.match(text, /^--- .*note\.txt$/m);
  assert.match(text, /^\+\+\+ .*note\.txt$/m);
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
  const browser = await pw[browserName].launch({ headless: true });
  t.after(() => browser.close());
  const page = await newPage(t, browser, {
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
async function widgetProposal(t) {
  const fixture = await ownerPage(t);
  const { page, api } = fixture;
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "widget",
    name: "Exports",
    text: `<p>Export</p>
      <button onclick="bloodwaffle.download(new Blob(['ok']), 'report.txt')">Offer file</button>`,
  });
  await click(page, "Exports");
  const frame = page.frameLocator("#widget iframe").locator("p");
  await frame.click();
  const offer = async (size = 1, name = "report.txt") => {
    await frame.evaluate(
      (_, args) => {
        const file = new Blob([new Uint8Array(args.size)]);
        void window.bloodwaffle.download(file, args.name);
      },
      { size, name },
    );
    const save = btn(page.getByRole("alertdialog"), "Save");
    await save.waitFor();
    await until(() => save.isEnabled());
    return save;
  };
  return { ...fixture, frame, token, id, offer };
}

test("a widget confirmation starts on its heading outside the frame", async (t) => {
  const { page } = await widgetProposal(t);
  const downloads = [];
  page.on("download", (file) => downloads.push(file));
  const offer = btn(page.frameLocator("#widget iframe"), "Offer file");
  await offer.press("Enter");
  const dialog = page.getByRole("alertdialog", { name: "Save this file?" });
  const heading = page.getByRole("heading", { name: "Save this file?" });
  await heading.waitFor();
  assert(await dialog.isVisible());
  const description = await dialog.evaluate(
    (el) =>
      document.getElementById(el.getAttribute("aria-describedby"))?.textContent,
  );
  assert.match(description, /Escape to cancel/);
  await until(() => btn(dialog, "Save").isEnabled());
  assert(await heading.evaluate((el) => document.activeElement === el));
  await page.keyboard.press("Enter");
  assert(await dialog.isVisible());
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(downloads.length, 0);
  await click(page, "Edit HTML");
  const editor = page.getByRole("dialog", { name: "Widget HTML" });
  await editor.waitFor();
  assert.equal(await editor.getAttribute("aria-describedby"), null);
  assert.equal(await page.getByRole("alertdialog").count(), 0);
});

test("a fresh keyboard gesture saves a widget download once after review", async (t) => {
  const { page, offer } = await widgetProposal(t);
  const downloads = [];
  page.on("download", (file) => downloads.push(file));
  for (const key of ["Enter", "Space"]) {
    const save = await offer();
    await save.focus();
    const accepted = page.waitForEvent("download");
    await page.keyboard.press(key);
    assert.equal((await accepted).suggestedFilename(), "report.txt");
    await save.waitFor({ state: "hidden" });
  }
  assert.equal(downloads.length, 2);
});

test("a synthetic or obscured widget activation cannot spend a pending pointer gesture", async (t) => {
  const { page, offer } = await widgetProposal(t);
  const downloads = [];
  page.on("download", (file) => downloads.push(file));
  const save = await offer();
  await save.hover();
  await page.mouse.down();
  await save.evaluate((button) => {
    button.click();
    button.form.requestSubmit(button);
  });
  assert.ok(await save.isVisible());
  await page.getByRole("heading", { name: "Save this file?" }).hover();
  await page.mouse.up();
  assert.ok(await save.isVisible());
  assert.equal(downloads.length, 0);
  await save.focus();
  await save.evaluate((button) => {
    const cover = document.createElement("span");
    cover.style.cssText =
      "position:fixed;inset:0;z-index:9999;background:white";
    button.parentElement.append(cover);
  });
  await page.keyboard.press("Enter");
  assert.ok(await save.isVisible());
  assert.equal(downloads.length, 0);
  await page.keyboard.press("Escape");
  await save.waitFor({ state: "hidden" });
});

test("widget downloads bound file and name sizes, render plain text and keep the reviewed filename", async (t) => {
  const { page, frame, offer } = await widgetProposal(t);
  for (const [problem, message] of [
    ["blob", /Blob/],
    ["name", /filename/],
    ["size", /4 MiB/],
  ]) {
    const refusal = frame.evaluate(async (_, problem) => {
      const file =
        problem === "blob"
          ? null
          : new Blob([new Uint8Array(problem === "size" ? 4194305 : 1)]);
      const name = problem === "name" ? "x".repeat(4097) : "invalid";
      return window.bloodwaffle
        .download(file, name)
        .catch((error) => error.message);
    }, problem);
    const outcome = await Promise.race([
      refusal,
      btn(page, "Save")
        .waitFor()
        .then(() => "Unexpected confirmation"),
    ]);
    assert.match(outcome, message);
    assert.ok(await page.locator("dialog[open]").isHidden());
  }
  const save = await offer(4194304, " . .<b>hi</b>\u202e?.txt ");
  const dialog = page.getByRole("alertdialog");
  assert.equal(await dialog.locator("b").count(), 0);
  assert.match(await dialog.innerText(), /_b_hi__b___\.txt · 4194304 bytes/);
  const event = page.waitForEvent("download");
  await save.click();
  const saved = await event;
  assert.equal(saved.suggestedFilename(), "_b_hi__b___.txt");
  assert.equal((await readFile(await saved.path())).length, 4194304);
});

test("widget state bounds queued changes, coalesces repeats and retries a real conflict", async (t) => {
  const { page, frame, api, token, id } = await widgetProposal(t);
  const updates = [];
  let race = false;
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "widget-state") {
      updates.push(body.version);
      if (race) {
        race = false;
        await api(token, {
          ...body,
          text: JSON.stringify({ count: 3, other: true }),
        });
      }
    }
    await route.continue();
  });
  const result = await frame.evaluate(async () => {
    const writes = Array.from({ length: 80 }, () =>
      window.bloodwaffle.state.change((draft) => {
        draft.count = 1;
      }),
    );
    const outcomes = await Promise.allSettled(writes);
    return outcomes.map((r) =>
      r.status === "fulfilled" ? "" : r.reason.message,
    );
  });
  assert.equal(result.filter((message) => message === "").length, 16);
  assert.ok(result.slice(16).every((message) => /pending/.test(message)));
  assert.deepEqual(updates, [1]);
  race = true;
  allowApiFailure(page, "widget-state", 409);
  const saved = await frame.evaluate(async () => {
    const { state } = window.bloodwaffle;
    await state.change((draft) => {
      draft.count++;
    });
    return state.value;
  });
  assert.deepEqual(updates, [1, 2, 3]);
  assert.deepEqual(saved, { count: 4, other: true });
  assert.deepEqual(
    JSON.parse((await api(token, { op: "state", id })).data),
    saved,
  );
});

test("replacing widget markup dismisses a stale download proposal", async (t) => {
  const { page, frame, offer, api, token, id } = await widgetProposal(t);
  const downloads = [];
  page.on("download", (file) => downloads.push(file));
  const save = await offer();
  await save.focus();
  await api(token, {
    op: "edit",
    id,
    version: 1,
    text: "<p>Updated export</p>",
  });
  await frame.filter({ hasText: "Updated export" }).waitFor();
  await save.waitFor({ state: "hidden" });
  const heading = page.getByRole("heading", { name: "Exports", exact: true });
  assert(await heading.evaluate((el) => document.activeElement === el));
  await page.keyboard.press("Enter");
  assert.equal(downloads.length, 0);
});

test("widget keeps its original channel and skips unchanged data on unrelated polls", async (t) => {
  const { page, frame, api, token, id } = await widgetProposal(t);
  await page.locator("#widget iframe").evaluate((iframe) => {
    const { port1, port2 } = new MessageChannel();
    iframe.contentWindow.postMessage(
      {
        html: "<strong>Replacement</strong>",
        people: [],
        data: { changed: true },
        version: 3,
      },
      "*",
      [port2],
    );
    port1.close();
    window.projections = 0;
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (...args) {
      if (args[0]?.update) window.projections++;
      return post.apply(this, args);
    };
  });
  await api(token, { op: "rename", id: 2, name: "Reorganised" });
  await btn(page, "Reorganised options").waitFor();
  assert.equal(await frame.innerText(), "Export");
  assert.deepEqual(
    await frame.evaluate(() => window.bloodwaffle.state.value),
    {},
  );
  assert.equal(await page.evaluate(() => window.projections), 0);
  await api(token, {
    op: "widget-state",
    id,
    subject: 1,
    version: 1,
    text: '{"count":3}',
  });
  await until(() =>
    frame.evaluate(() => window.bloodwaffle.state.value.count === 3),
  );
  assert.equal(await page.evaluate(() => window.projections), 1);
});

test("widget requests need fresh confirmation after presentation", async (t) => {
  const { page, api, requests } = await ownerPage(t);
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Requests",
  });
  await api(token, {
    op: "create",
    id,
    kind: "widget",
    name: "Send a note",
    text: "<p>Ready</p>",
  });
  await click(page, "Send a note");
  const frame = page.frameLocator("#widget iframe").locator("p");
  await frame.click();
  await frame.evaluate(() => {
    void window.bloodwaffle.send("Hello");
  });
  const accept = btn(page, "Run request");
  await accept.waitFor();
  const target = await api(token, { op: "state", id });
  const summary = await page
    .getByRole("alertdialog", { name: "Run the agent in Requests?" })
    .innerText();
  assert.ok(summary.includes(target.folder));
  assert.ok(summary.includes(target.models[0]));
  await page.locator("#dialogForm").evaluate((form) => form.requestSubmit());
  assert(await accept.isVisible());
  assert.equal(requests.length, 0);
  const response = apiResponse(page, "prompt");
  await accept.click();
  const signed = (await response).request().postDataJSON();
  assert.equal(signed.kind, "reviewed-model");
  assert.equal(signed.name, target.models[0]);
  assert.equal(signed.token, target.modelCatalog);
  assert.equal(signed.folder, target.folder);
  assert.equal(signed.cursor, "");
  assert.ok(signed.requestId);
  await btn(page, "Run request").waitFor({ state: "detached" });
  await click(page, "Requests");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(requests.length, 1);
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
    await page.getByText("Offline " + audience, { exact: true }).waitFor();
    assert.equal(await page.locator("#prompt").inputValue(), "My next prompt");
    assert.deepEqual(sent, []);
    await page.unroute("**/api");
  }
  await api(token, { op: "abort", id });
});

test("a gateway timeout retains the committed prompt's request id", async (t) => {
  const { page, api, requests } = await ownerPage(t);
  const token = await browserToken(page);
  const sends = [];
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "prompt") {
      sends.push(route.request().postData());
      if (sends.length === 1) {
        const response = await route.fetch();
        assert(response.ok());
        allowApiFailure(page, "prompt", 504);
        return route.fulfill({
          status: 504,
          json: { error: "Gateway timed out" },
        });
      }
    }
    await route.continue();
  });
  await page.locator("#prompt").fill("Exactly once");
  await click(page, "Send");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(sends.length, 2);
  assert.equal(sends[0], sends[1]);
  const first = JSON.parse(sends[0]);
  assert.equal(first.kind, "reviewed-model");
  assert.ok(first.token && first.requestId);
  assert.equal(requests.length, 1);
  const id = Number(page.url().split("#")[1]);
  const prompts = async () =>
    (await api(token, { op: "state", id })).events.filter(
      (e) => e.kind === "prompt",
    );
  assert.equal((await prompts()).length, 1);
  await page.locator("#prompt").fill("Exactly once");
  await click(page, "Send");
  await page.locator(".entry.assistant").nth(1).waitFor();
  assert.equal(sends.length, 3);
  assert.notEqual(first.requestId, JSON.parse(sends[2]).requestId);
  assert.equal((await prompts()).length, 2);
  assert.equal(
    (await api(token, { op: "state" })).rows.filter((r) => r.kind === "session")
      .length,
    1,
  );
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

test("thinking menu follows the selected model and distinguishes inheritance from provider defaults", async (t) => {
  const { page, api, providerBase } = await ownerPage(t);
  const token = await browserToken(page);
  await api(token, {
    op: "add-provider",
    kind: "anthropic-messages",
    name: "lab",
    model: "claude-sonnet-5-5,claude-sonnet-4-6",
    folder: providerBase,
    flag: true,
  });
  await page.locator('#actions [data-act="model"]').click();
  await click(page.getByRole("menu"), "lab/claude-sonnet-5-5");
  await page.locator('#actions [data-act="thinking"]').click();
  assert.equal(await btn(page, "off").count(), 0);
  assert.equal(await btn(page, "minimal").count(), 0);
  await btn(page, "Inherit").waitFor();
  await click(page.getByRole("menu"), "Provider default");
  await click(page, "lab/claude-sonnet-5-5");
  await click(page, "lab/claude-sonnet-4-6");
  await click(page, "Provider default");
  await btn(page, "off").waitFor();
  assert.equal(await btn(page, "xhigh").count(), 0);
});

async function prepareProjectChange(t, { page, api }) {
  const token = await browserToken(page);
  const { folder } = await api(token, { op: "state", id: 2 });
  const other = join(folder, "replacement");
  await mkdir(other);
  const login = await api("", {
    op: "join",
    kind: "login",
    token: (await api(token, { op: "pair", subject: 1 })).token,
  });
  const peer = await anotherDevice(t, page, page.url(), login.token);
  await click(peer, "Workspace options");
  await click(peer.locator("#chooser"), "Settings");
  await peer.getByLabel("Project folder (absolute path)").fill(other);
  const change = async () => {
    const saved = apiResponse(peer, "defaults");
    await click(peer, "Save settings");
    assert.equal((await saved).status(), 200);
    await page.bringToFront();
    // Wait for this client's next projected state without opening a chooser
    // over the panel whose project binding the test is exercising.
    await page
      .locator("#audienceHint")
      .filter({ hasText: other })
      .waitFor({ state: "attached" });
  };
  return { folder, other, change };
}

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

for (const stage of ["selection", "ticket"])
  test(
    "Changes requires a new action after a project switch during " + stage,
    async (t) => {
      const fixture = await ownerPage(t);
      const { page } = fixture;
      const { folder, other, change } = await prepareProjectChange(t, fixture);
      await repository(folder);
      await repository(other);
      const starts = [];
      let switchAtPoll = stage === "ticket";
      await page.route("**/api", async (route) => {
        const body = route.request().postDataJSON();
        if (body.op === "changes") {
          if (!body.token) starts.push(body.folder);
          else if (switchAtPoll) {
            switchAtPoll = false;
            await change();
          }
        }
        await route.continue();
      });
      await click(page, "Files");
      await btn(page, "Upload here").waitFor();
      if (stage === "selection") await change();
      allowApiFailure(page, "changes", 409);
      await click(page, "Changes");
      await page.locator("#panel").waitFor({ state: "hidden" });
      await page
        .locator("#toast")
        .filter({ hasText: /project/i })
        .waitFor();
      assert.deepEqual(starts, [folder]);
      await click(page, "Files");
      await click(page, "Changes");
      await page.locator('[data-act="patch"][data-id="note.txt"]').click();
      await page.locator(".added").filter({ hasText: "+Another" }).waitFor();
      assert.deepEqual(starts, [folder, other, other]);
    },
  );

async function restartBeforeAction({ page, stop, start }, op) {
  const posts = [];
  let restarting = true;
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "state" && restarting)
      return route.fulfill({ status: 204 });
    if (body.op === op) {
      posts.push(body);
      if (restarting) {
        await stop();
        await start();
        restarting = false;
      }
    }
    await route.continue();
  });
  allowApiFailure(page, op, 409);
  return posts;
}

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

test("widget state keeps both versions and requires a fresh action on a replacement server", async (t) => {
  const fixture = await ownerPage(t);
  const { page, api } = fixture;
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "widget",
    name: "Counter",
    text: "<p>Zero</p>",
  });
  await api(token, { op: "edit", id, version: 1, text: "<p>Ready</p>" });
  const initial = nextState(page, id);
  await click(page, "Counter");
  const response = await (await initial).response();
  const original = response.headers()["x-instance"];
  const { dataVersion, data } = await response.json();
  assert.ok(original);
  const frame = page.frameLocator("#widget iframe").locator("p");
  await frame.waitFor();
  const firstFrame = await page.locator("#widget iframe").elementHandle();
  const posts = await restartBeforeAction(fixture, "widget-state");
  const change = async () => {
    const result = apiResponse(page, "widget-state");
    await frame.evaluate(() => {
      void window.bloodwaffle.state.change((draft) => {
        draft.count = 1;
      });
    });
    return (await result).status();
  };
  assert.equal(await change(), 409);
  await firstFrame.waitForElementState("hidden");
  await frame.waitFor();
  await page
    .getByText("Server restarted. The widget has been reloaded.")
    .waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].root, original);
  assert.equal(posts[0].subject, 2);
  assert.equal(posts[0].version, dataVersion);
  assert.equal((await api(token, { op: "state", id })).data, data);
  assert.equal(await change(), 200);
  assert.ok(posts[1].root && posts[1].root !== original);
  assert.equal(
    JSON.parse((await api(token, { op: "state", id })).data).count,
    1,
  );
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

test("offline state polls back off and an online event refreshes immediately", async (t) => {
  const { page } = await ownerPage(t);
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fixturePolls = 0;
    window.disconnected = true;
    window.fetch = (...args) => {
      if (JSON.parse(args[1]?.body || "{}").op === "state") {
        window.fixturePolls++;
        if (window.disconnected)
          return Promise.reject(new TypeError("Connection unavailable"));
      }
      return fetch(...args);
    };
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const warning = page.locator("#warning");
  await warning.filter({ hasText: "Connection interrupted" }).waitFor();
  await page.waitForTimeout(4400);
  const count = await page.evaluate(() => window.fixturePolls);
  t.diagnostic("Offline state requests over 4.4s " + count);
  await page.evaluate(() => {
    window.disconnected = false;
    window.dispatchEvent(new Event("online"));
  });
  await warning.waitFor({ state: "hidden", timeout: 1500 });
  assert.equal(count, 2);
});

test("reconnecting with no state changes keeps the last known disk warning", async (t) => {
  const { page } = await ownerPage(t);
  let phase = 0;
  await page.route("**/api", async (route) => {
    const op = route.request().postDataJSON().op;
    if (op !== "state") return route.continue();
    if (phase === 1) {
      allowApiFailure(page, "state");
      return route.abort("failed");
    }
    if (phase === 2) return route.fulfill({ status: 204 });
    const response = await route.fetch({
      postData: JSON.stringify({ ...route.request().postDataJSON(), after: 0 }),
    });
    return route.fulfill({
      response,
      json: {
        ...(await response.json()),
        failed: phase === 0 || phase === 3,
        syncPending: phase === 3,
      },
    });
  });
  const warning = page.locator("#warning");
  await warning.filter({ hasText: "Could not write to disk" }).waitFor();
  phase = 1;
  await warning.filter({ hasText: "Connection interrupted" }).waitFor();
  phase = 2;
  await page.waitForResponse(
    (r) => r.url().endsWith("/api") && r.status() === 204,
  );
  await warning.filter({ hasText: "Could not write to disk" }).waitFor();
  phase = 3;
  await warning.filter({ hasText: "Waiting for disk sync" }).waitFor();
  assert.doesNotMatch(await warning.innerText(), /Could not write/);
  phase = 4;
  await warning.waitFor({ state: "hidden" });
});

test("Changes labels a partial patch and navigates to its tail and back", async (t) => {
  const { page, folder } = await ownerPage(t);
  await repository(folder);
  await writeFile(
    join(folder, "extra.txt"),
    "First paragraph\n" +
      ("é".repeat(155) + "\n").repeat(500) +
      "Last paragraph\n",
  );
  await click(page, "Files");
  await click(page, "Changes");
  await page.locator('[data-act="patch"][data-id="extra.txt"]').click();
  await page
    .getByText("More of this patch is available.", { exact: true })
    .waitFor();
  assert.match(await page.locator(".diff").innerText(), /First paragraph/);
  await click(page, "Next page");
  await page.locator(".added").filter({ hasText: "+Last paragraph" }).waitFor();
  assert.equal(await btn(page, "Next page").isVisible(), false);
  await click(page, "Previous page");
  assert.match(await page.locator(".diff").innerText(), /First paragraph/);
});

test("incremental polls keep unchanged siblings, show renamed rows and update the open document", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  await click(page, "Welcome");
  await btn(page, "Edit").waitFor();
  const [renamed] = await Promise.all([
    page.waitForResponse(async (response) => {
      if (
        !response.url().endsWith("/api") ||
        response.status() !== 200 ||
        response.request().postDataJSON().op !== "state"
      )
        return false;
      const body = await response.json();
      return body.rows.some(
        (row) => row.id === 2 && row.name === "Team workspace",
      );
    }),
    api(token, { op: "rename", id: 2, name: "Team workspace" }),
  ]);
  const body = await renamed.json();
  assert.equal(body.partialRows, true);
  assert.deepEqual(
    body.rows.map((row) => row.id),
    [2],
  );
  await btn(page, "Team workspace").waitFor();
  assert.ok(await btn(page, "Welcome").isVisible());
  await api(token, {
    op: "edit",
    id: 3,
    version: 1,
    text: "Arrived from another client",
  });
  await page
    .getByText("Arrived from another client", { exact: true })
    .waitFor();
  await btn(page, "Team workspace").waitFor();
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

test("appearance resolves before the app loads and follows only the selected source", async (t) => {
  const browser = await pw[browserName].launch();
  t.after(() => browser.close());
  const { base, link } = await setup(t);
  const page = await newPage(t, browser, {
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(7500);
  const ready = () => page.locator("#prompt").waitFor();
  const theme = async (dark) => {
    const expected = dark ? "dark" : "light";
    await page.waitForFunction(
      (value) => document.documentElement.dataset.theme === value,
      expected,
    );
    assert.deepEqual(
      await page.evaluate(() => {
        const css = getComputedStyle(document.documentElement);
        return [
          css.colorScheme,
          css.backgroundColor,
          css.color,
          document.querySelector('meta[name="theme-color"]').content,
        ];
      }),
      dark
        ? ["dark", "rgb(27, 22, 27)", "rgb(248, 240, 236)", "#1b161b"]
        : ["light", "rgb(252, 249, 245)", "rgb(39, 26, 33)", "#fcf9f5"],
    );
  };
  const checkPalette = async () => {
    const colors = await page.evaluate(() => {
      const probe = document.createElement("span");
      document.body.append(probe);
      const palette = {};
      for (const role of [
        "canvas",
        "surface",
        "subtle",
        "rail",
        "railSelected",
        "railText",
        "railMuted",
        "gold",
        "text",
        "secondary",
        "muted",
        "link",
        "running",
        "attention",
        "pass",
        "danger",
        "syntaxName",
        "brand",
        "brandHover",
        "brandPressed",
        "onBrand",
        "control",
        "focus",
        "selection",
        "addBg",
        "removeBg",
        "attentionBg",
      ]) {
        probe.style.color = "var(--" + role + ", transparent)";
        palette[role] = getComputedStyle(probe).color;
      }
      probe.remove();
      return palette;
    });
    const luminance = (role) => {
      assert.match(colors[role], /^rgb\(/, role);
      const [r, g, b] = colors[role].match(/\d+/g).map((channel) => {
        const x = Number(channel) / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const pair = (front, back, min = 4.5) => {
      const a = luminance(front) + 0.05,
        b = luminance(back) + 0.05;
      assert(Math.max(a, b) / Math.min(a, b) >= min, front + " on " + back);
    };
    for (const bg of ["canvas", "surface", "subtle"]) {
      for (const fg of [
        "text",
        "secondary",
        "muted",
        "link",
        "running",
        "attention",
        "pass",
        "danger",
        "syntaxName",
      ])
        pair(fg, bg);
      for (const fg of ["brand", "control", "focus"]) pair(fg, bg, 3);
    }
    for (const bg of ["brand", "brandHover", "brandPressed"])
      pair("onBrand", bg);
    for (const bg of ["rail", "railSelected"]) {
      pair("railText", bg);
      pair("railMuted", bg);
      pair("gold", bg, 3);
    }
    for (const bg of ["attentionBg", "addBg", "removeBg", "selection"])
      pair("text", bg);
    pair("attention", "attentionBg");
    pair("pass", "addBg");
    pair("danger", "removeBg");
  };
  // Hold the module so that this checks the connecting screen as well as the app.
  let resume;
  const gate = new Promise((resolve) => {
    resume = resolve;
  });
  await page.route(
    "**/app.js",
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  await page.goto(base + "/#owner=" + link, { waitUntil: "commit" });
  try {
    await page.locator("#gate").waitFor();
    await theme(true);
    await checkPalette();
  } finally {
    resume();
  }
  await ready();
  await click(page, "Settings");
  const field = page.getByRole("combobox", { name: "Appearance", exact: true });
  assert.equal(await field.inputValue(), "system");
  assert((await field.boundingBox()).height >= 36);
  await page.emulateMedia({ colorScheme: "light" });
  await theme(false);
  await checkPalette();
  await field.focus();
  await field.selectOption("dark");
  await theme(true);
  assert(await field.evaluate((e) => document.activeElement === e));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.emulateMedia({ colorScheme: "light" });
  await theme(true);
  await page.reload();
  await ready();
  await theme(true);
  await click(page, "Settings");
  assert.equal(await field.inputValue(), "dark");
  await field.selectOption("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await theme(false);
  await field.selectOption("system");
  await theme(true);
  assert.equal(
    await page.evaluate(() => localStorage.getItem("bloodwaffle.appearance")),
    null,
  );
  await click(page, "Close");
  await click(page, "Workspace options");
  await click(page, "New widget");
  await page
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Reading list");
  await click(page, "Create");
  const body = page.frameLocator("#widget iframe").locator("body");
  await body.getByPlaceholder("Add a task").waitFor();
  const color = () =>
    body.evaluate((el) => getComputedStyle(el).backgroundColor);
  await until(async () => (await color()) === "rgb(27, 22, 27)");
  await click(page, "Settings");
  await field.selectOption("light");
  await until(async () => (await color()) === "rgb(252, 249, 245)");
});

test("denied local storage leaves appearance usable in memory", async (t) => {
  const browser = await pw[browserName].launch();
  t.after(() => browser.close());
  const { base, link } = await setup(t);
  const page = await newPage(t, browser, {
    colorScheme: "dark",
    hasTouch: true,
  });
  page.setDefaultTimeout(7500);
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Denied", "SecurityError");
      },
    }),
  );
  await page.goto(base + "/#owner=" + link);
  await page.locator("#prompt").waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await click(page, "Settings");
  const field = page.getByRole("combobox", { name: "Appearance", exact: true });
  assert((await field.boundingBox()).height >= 44);
  await field.selectOption("light");
  await click(page, "Close");
  await click(page, "Settings");
  assert.equal(
    await page
      .getByRole("combobox", { name: "Appearance", exact: true })
      .inputValue(),
    "light",
  );
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
});

const activityFixtures = JSON.parse(
  await readFile(new URL("activity.json", import.meta.url), "utf8"),
);
for (const fixture of activityFixtures) {
  test("session activity: " + fixture.name, () => {
    const row = {
      id: 3,
      role: 4,
      kind: "session",
      active: true,
      running: false,
      ...fixture.row,
    };
    const snapshot = {
      work: fixture.work ?? true,
      selected: fixture.selected ?? 3,
      status: fixture.status,
      live: {
        dialogs: fixture.approvalMs === undefined ? [] : [{}],
        approvalDeadline: fixture.approvalMs,
      },
      events: fixture.event ? [{ author: 0, ...fixture.event }] : [],
    };
    const labels = activity(row, snapshot, 0);
    assert.deepEqual(labels, fixture.expected);
    const markup = activityMarks(labels);
    assert.equal(markup, activityMarks(activity(row, snapshot, 0)));
    assert.equal(
      markup.match(/aria-hidden="true"/g)?.length ?? 0,
      labels.length,
    );
    assert.doesNotMatch(markup, /animation|title=|aria-live/);
  });
}

test("an outstanding request never converts failure or interruption into a completed reply", () => {
  for (const [kind, label] of [
    ["error", "Failed"],
    ["assistant", "Stopped"],
    ["assistant", "Failed"],
    ["assistant", "Finished"],
  ]) {
    const message = replyAnnouncement([label, "Needs you"], {
      kind,
      text: "Details",
    });
    assert.equal(
      message,
      (label === "Finished" ? "Reply complete" : label) +
        ". Needs you. Details",
    );
  }
});
