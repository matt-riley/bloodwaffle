import assert from "node:assert/strict";
import { after } from "node:test";
import * as pw from "playwright";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { agent as startAgent, setup as startSite, until } from "../fixture.mjs";

export const browserName = process.env.BW_BROWSER || "chromium";
// One browser process serves every test in this process. Each test isolates its
// storage, permissions and emulation in contexts of its own.
let launched = Promise.resolve();
function getBrowser() {
  launched = launched
    .catch(() => {})
    .then((browser) =>
      browser?.isConnected() ? browser : pw[browserName].launch(),
    );
  return launched;
}
after(async () => (await launched.catch(() => {}))?.close());
// Hooks run in registration order. Register before the fixture's own, so pages
// close while their server is still listening.
const owned = new WeakMap();
function contexts(t) {
  let list = owned.get(t);
  if (!list) {
    owned.set(t, (list = []));
    t.after(() => Promise.all(list.map((context) => context.close())));
  }
  return list;
}
export const setup = (t, options) => (contexts(t), startSite(t, options));
export const agent = (t, options) => (contexts(t), startAgent(t, options));
export const btn = (page, name) =>
  page
    .getByRole("button", { name, exact: true })
    .or(page.getByRole("menuitem", { name, exact: true }))
    .or(page.getByRole("menuitemradio", { name, exact: true }));
export const click = (page, name) => btn(page, name).click();
// The draft preview can show the same text before the save completes.
export async function saveDocument(page) {
  await click(page, "Save");
  await page.locator("#editor").waitFor({ state: "detached" });
}
export const toolReview = (page, question) =>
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
export function allowApiFailure(page, op, status) {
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
// Between beforeunload and the new document, WebKit refuses every new request
// and reports an access control error, even when the caller handles the
// rejection. A background poll can start in that gap. Accept only this error,
// for the page's own API, while a test reloads the page.
const reloading = new WeakSet();
function trackReload(page) {
  const reload = page.reload.bind(page);
  page.reload = async (options) => {
    reloading.add(page);
    try {
      return await reload(options);
    } finally {
      reloading.delete(page);
    }
  };
}
const refusedByReload = (page, error) =>
  browserName === "webkit" &&
  reloading.has(page) &&
  error.startsWith(
    "Fetch API cannot load " +
      new URL("/api", page.url()) +
      " due to access control checks.",
  );
export async function newPage(t, options) {
  const open = contexts(t);
  const context = await (await getBrowser()).newContext(options);
  open.push(context);
  const errors = [],
    messages = [];
  context.on("page", (page) => {
    allowances.set(page, []);
    trackReload(page);
  });
  context.on("weberror", (event) => {
    const error = event.error();
    const text = error.stack || error.message;
    if (!refusedByReload(event.page(), text)) errors.push(text);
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

export async function capture(page, name) {
  if (process.env.BW_SHOTS)
    await page.screenshot({ path: join(process.env.BW_SHOTS, name + ".png") });
}
export const snap = async (page, name) => {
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

export async function ownerPage(t, options) {
  const [, fixture] = await Promise.all([getBrowser(), setup(t, options)]);
  const page = await newPage(t);
  page.setDefaultTimeout(6500);
  await page.goto(fixture.base + "/#owner=" + fixture.link);
  await page.getByText("What shall we build?").waitFor();
  return { ...fixture, page };
}

// Use a real signed-in session and its projection. Only the event sequence
// and live tail are synthetic, so a held selection can span exact revisions.
export async function readingPage(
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
  const page = await newPage(t, options);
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

export async function dropAttachment(page, name, size, image = false) {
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

export async function restoreText(page) {
  await click(page, "Settings");
  await page.getByLabel("Restore draft text in this tab").check();
  await click(page, "Close");
}

export const browserToken = (page) =>
  page.evaluate(() => localStorage.getItem("bloodwaffle.auth"));
export async function anotherDevice(t, page, url, token, prepare) {
  const other = await newPage(t);
  other.setDefaultTimeout(6500);
  await other.addInitScript(
    (value) => localStorage.setItem("bloodwaffle.auth", value),
    token,
  );
  if (prepare) await prepare(other);
  await other.goto(url);
  return other;
}
export const apiResponse = (page, op) =>
  page.waitForResponse(
    (r) => r.url().endsWith("/api") && r.request().postDataJSON().op === op,
  );
export const nextState = (page, id) =>
  page.waitForRequest(
    (r) =>
      r.url().endsWith("/api") &&
      r.postDataJSON().op === "state" &&
      r.postDataJSON().id === id,
  );

export async function runningSession(t, attach = false) {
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
export async function pairedTurn(t, approval = false, restart = false) {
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

export async function widgetProposal(t) {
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

export async function prepareProjectChange(t, { page, api }) {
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

export async function restartBeforeAction({ page, stop, start }, op) {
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
