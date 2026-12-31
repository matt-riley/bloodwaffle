import { test } from "node:test";
import { sampleWidget, legacyWidget } from "../../web/widgets.js";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { until } from "../fixture.mjs";
import {
  agent,
  setup,
  browserName,
  btn,
  click,
  allowApiFailure,
  newPage,
  ownerPage,
  browserToken,
  apiResponse,
  nextState,
  widgetProposal,
  restartBeforeAction,
} from "./helpers.mjs";

test("a remote checklist update keeps the focused checkbox and its accessible name", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "widget",
    name: "Launch",
    text: sampleWidget,
  });
  const first = { name: "Review", done: false };
  const second = { name: "Publish", done: false };
  const update = (version, data) =>
    api(token, {
      op: "widget-state",
      id,
      subject: 1,
      version,
      text: JSON.stringify(data),
    });
  await update(1, { "task-a": first, "task-b": second });
  await click(page, "Launch");
  const frame = page.frameLocator("#widget iframe");
  const target = frame.getByRole("checkbox", { name: "Publish" });
  await target.focus();
  assert.ok(await frame.getByText(/No tasks yet/).isHidden());
  assert.ok(
    await target.evaluate(
      (box) => box.closest("label").getBoundingClientRect().height >= 44,
    ),
  );
  await update(2, { "task-a": { ...first, done: true }, "task-b": second });
  await frame
    .getByRole("checkbox", { name: "Review", checked: true })
    .waitFor();
  assert.ok(await target.evaluate((box) => box === document.activeElement));
});

test("the old checklist keeps its source and rejects a toggle on a renamed task", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "widget",
    name: "Launch",
    text: legacyWidget,
  });
  const shared = () => api(token, { op: "state", id });
  await click(page, "Launch");
  const frame = page.frameLocator("#widget iframe");
  const field = frame.getByRole("textbox", { name: "Add a task" });
  await frame.getByText(/No tasks yet/).waitFor();
  await field.fill("Review");
  await field.press("Enter");
  await frame.getByRole("status").filter({ hasText: "Task added." }).waitFor();
  const original = await shared();
  assert.equal(original.text, legacyWidget);
  const [key] = Object.keys(JSON.parse(original.data));
  const other = { name: "Publish", done: false };
  let release, started;
  const waiting = new Promise((resolve) => (started = resolve));
  const hold = new Promise((resolve) => (release = resolve));
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "widget-state") return route.continue();
    started();
    await hold;
    await route.continue();
  });
  const checkbox = frame.getByRole("checkbox", { name: "Review" });
  await checkbox.press("Space");
  await waiting;
  assert.ok(await checkbox.isChecked());
  await field.fill("Draft");
  const renamed = { [key]: { name: "Replaced", done: false }, "task-b": other };
  await api(token, {
    op: "widget-state",
    id,
    subject: 1,
    version: original.dataVersion,
    text: JSON.stringify(renamed),
  });
  allowApiFailure(page, "widget-state", 409);
  release();
  await frame
    .getByRole("status")
    .filter({ hasText: /removed or renamed/ })
    .waitFor();
  assert.ok(await field.evaluate((el) => el === document.activeElement));
  assert.equal(await field.inputValue(), "Draft");
  assert.deepEqual(JSON.parse((await shared()).data), renamed);
  await api(token, { op: "edit", id, version: 1, text: legacyWidget + "\n" });
  await frame.getByPlaceholder("Add a task").waitFor();
  await frame.locator("input[aria-label]").waitFor({ state: "detached" });
  assert.equal(await frame.getByRole("status").count(), 0);
  assert.equal((await shared()).text, legacyWidget + "\n");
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
  await click(page, "Save revision");
  const latest = page.getByLabel("Latest shared revision");
  await latest.waitFor();
  assert.equal(await latest.inputValue(), "<p>Theirs</p>");
  assert.equal(await editor.inputValue(), "<p>Mine</p>");
  await click(page, "Continue editing my draft");
  await editor.fill("<p>Both</p>");
  await edit(2, "<p>Newer</p>");
  allowApiFailure(page, "edit", 409);
  await click(page, "Save revision");
  await latest.waitFor();
  assert.equal(await latest.inputValue(), "<p>Newer</p>");
  await click(page, "Continue editing my draft");
  await editor.press("Control+s");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const final = await api(token, { op: "state", id });
  assert.equal(final.text, "<p>Both</p>");
  assert.equal(final.rows.find((r) => r.id === id).version, 4);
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

test("losing access elsewhere preserves this draft, widget and document attachment", async (t) => {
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
  const page = await newPage(t);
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
    await page.locator("#attachment button .ellipsis").textContent(),
    "Welcome · v1",
  );
});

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
