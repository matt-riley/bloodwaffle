import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { until } from "../fixture.mjs";
import {
  setup,
  browserName,
  btn,
  click,
  allowApiFailure,
  newPage,
  ownerPage,
  runningSession,
  browserToken,
  apiResponse,
} from "./helpers.mjs";

test("a rejected link keeps the sign-in form readable and focused with large text", async (t) => {
  const { base } = await setup(t);
  const page = await newPage(t, {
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

for (const failure of ["denied reads", "quota exceeded"])
  test("a single sign-in works in memory with " + failure, async (t) => {
    const { base, link, requests } = await setup(t);
    const page = await newPage(t);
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

// Let the server revoke the old login, but hold the new credential in transit.
async function holdJoin(page) {
  const reply = Promise.withResolvers();
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "join") return route.continue();
    const response = await route.fetch();
    await reply.promise;
    await route.fulfill({ response });
  });
  return reply.resolve;
}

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
  const release = await holdJoin(page);
  allowApiFailure(peer, "state", 401);
  try {
    await click(page, "Discard and continue");
    await peer.bringToFront();
    await peer
      .locator("#gate")
      .getByText(/expired/i)
      .waitFor();
    assert.equal(await peer.locator("#prompt").inputValue(), "");
    assert.equal(
      await peer.evaluate(() =>
        sessionStorage.getItem("bloodwaffle.tabDrafts"),
      ),
      null,
    );
    assert.ok(
      (await browserToken(peer)) === owner,
      "A poll from another tab must not erase the login during replacement",
    );
  } finally {
    release();
  }
  await page.bringToFront();
  await page.locator("#prompt").waitFor();
  const replacement = await browserToken(page);
  assert.ok(replacement && replacement !== owner);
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

test("signing out in a second tab cancels a pending replacement", async (t) => {
  const { page, base, api } = await ownerPage(t);
  const owner = await browserToken(page);
  const invite = await api(owner, { op: "invite", id: 2, role: 2 });
  const peer = await page.context().newPage();
  peer.setDefaultTimeout(6500);
  await peer.goto(base + "/#2");
  await click(peer, "Settings");

  const reply = Promise.withResolvers();
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "join") return route.continue();
    await reply.promise;
    await route.fulfill({ json: { token: "late-login", destination: 2 } });
  });
  await page.goto(base + "/#invite=" + invite.token);
  const started = page.waitForRequest(
    (r) => r.url().endsWith("/api") && r.postDataJSON().op === "join",
  );
  try {
    await click(page, "Accept invitation");
    await started;
    await peer.bringToFront();
    await click(peer, "Sign out");
    await page.getByText(/this browser signed out/i).waitFor();
    assert.equal(await browserToken(page), null);
  } finally {
    reply.resolve();
  }
  // Wait for the pending login to finish processing the late response.
  await page.evaluate(() =>
    navigator.locks.request("bloodwaffle.auth", () => {}),
  );
  assert.equal(await browserToken(page), null);
});

test("a second tab cannot redeem a link against a superseded login", async (t) => {
  const { page, base, api } = await ownerPage(t);
  const owner = await browserToken(page);
  const invite = () => api(owner, { op: "invite", id: 2, role: 2 });
  const first = await invite();
  const second = await invite();
  const peer = await page.context().newPage();
  peer.setDefaultTimeout(6500);
  await peer.goto(base + "/#invite=" + second.token);
  let joins = 0;
  peer.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "join") joins++;
  });
  await page.goto(base + "/#invite=" + first.token);
  const release = await holdJoin(page);
  const started = page.waitForRequest(
    (r) => r.url().endsWith("/api") && r.postDataJSON().op === "join",
  );
  try {
    await click(page, "Accept invitation");
    await started;
    await click(peer, "Accept invitation");
  } finally {
    release();
  }
  await page.locator("#prompt").waitFor();
  await peer.locator("#prompt").waitFor();
  const replacement = await browserToken(page);
  assert.ok(replacement && replacement !== owner);
  assert.ok((await browserToken(peer)) === replacement);
  assert.equal(joins, 0);
});

for (const failure of ["missing", "blocked getter", "blocked request"])
  test("sign-in and expiry work with Web Locks " + failure, async (t) => {
    const { base, link, api } = await setup(t);
    const page = await newPage(t);
    page.setDefaultTimeout(6500);
    await page.addInitScript((failure) => {
      const deny = () => {
        throw new DOMException("Locks denied", "SecurityError");
      };
      Object.defineProperty(navigator, "locks", {
        get() {
          if (failure === "blocked getter") deny();
          if (failure === "blocked request")
            return { request: async () => deny() };
        },
      });
    }, failure);
    await page.goto(base + "/#owner=" + link);
    await page.locator("#prompt").waitFor();
    const token = await browserToken(page);
    assert.ok(token);
    allowApiFailure(page, "state", 401);
    await api(token, { op: "logout" });
    await page
      .locator("#gate")
      .getByText(/expired/i)
      .waitFor();
    assert.equal(await browserToken(page), null);
  });

test("a security failure during join never retries the link", async (t) => {
  const { base, link } = await setup(t);
  const page = await newPage(t);
  page.setDefaultTimeout(6500);
  await page.addInitScript(() => {
    window.attempts = 0;
    window.fetch = async () => {
      window.attempts++;
      throw new DOMException("Request blocked", "SecurityError");
    };
  });
  await page.goto(base + "/#owner=" + link);
  await page.getByText("Request blocked").waitFor();
  assert.equal(await page.evaluate(() => window.attempts), 1);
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
  await click(page, "Devices");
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
  const { base, link } = await setup(t);
  const page = await newPage(t);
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
  await btn(p, "Block").waitFor();
  await p.keyboard.press("Escape");
  await click(p, "Settings");
  await click(p, "Devices");
  await click(p, "Sign out on all devices");
  await click(p, "Cancel");
  assert(!actions.includes("block") && !actions.includes("logoutAll"));
  await api(owner, { op: "state", id: 2 });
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
  assert.equal(await page.locator("#currentPlace").innerText(), "Workspace");
  assert.equal(page.url(), base + "/#2");
  await page.evaluate(() => (location.hash = "1e1"));
  await page.waitForURL(base + "/#2");
});

test("a stale invitation login can retry in place with a name", async (t) => {
  const { base, api, link } = await setup(t);
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const invitation = await api(token, { op: "invite", id: 2, role: 2 });
  const page = await newPage(t);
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
    if (op === "privacy") await click(page, "Make private");
    if (op === "withdraw") await click(page, "Withdraw invitation");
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
  await click(page, "Inherit access");
  await btn(page, "Make private").waitFor();
  assert.equal((await share()).isolated, false);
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

test("review width controls support a coarse pointer with storage blocked", async (t) => {
  const { base, link } = await setup(t);
  const page = await newPage(t, {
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
  await click(page, "Review message");
  assert.equal(sends.length, 1);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#prompt").inputValue(), "Exactly once");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await click(page, "Review message");
  assert.equal(sends.length, 1);
  await click(page, "Retry original send");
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

test("delivery review follows only its own conversation and preserves newer edits", async (t) => {
  const { page, api, base } = await ownerPage(t);
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Delivery review",
  });
  await page.goto(base + "/#" + id);
  await page
    .getByRole("heading", { name: "Delivery review", exact: true })
    .waitFor();
  const sends = [];
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "prompt") return route.continue();
    sends.push(route.request().postData());
    if (sends.length > 1) return route.continue();
    assert.ok((await route.fetch()).ok());
    allowApiFailure(page, "prompt", 504);
    return route.fulfill({
      status: 504,
      json: { error: "private-delivery-sentinel" },
    });
  });
  const draft = page.locator("#prompt");
  await draft.fill("First draft");
  await click(page, "Send");
  await btn(page, "Review message").waitFor();
  await draft.fill("Newer edits");
  await click(page, "Welcome");
  await page
    .getByRole("heading", { name: "Welcome", exact: true })
    .first()
    .waitFor();
  assert.equal(await btn(page, "Review message").count(), 0);
  await click(page, "Delivery review");
  await click(page, "Review message");
  assert.match(await page.getByRole("dialog").innerText(), /First draft/);
  assert.doesNotMatch(
    await page.locator("body").textContent(),
    /private-delivery-sentinel/,
  );
  assert.equal(sends.length, 1);
  await click(page, "Retry original send");
  await page.locator("#warning").waitFor({ state: "hidden" });
  assert.equal(await draft.inputValue(), "Newer edits");
  assert.equal(sends.length, 2);
  assert.equal(sends[0], sends[1]);
});

test("offline reading keeps the partial answer and draft, and retry only reads", async (t) => {
  const { page, api, token, id } = await runningSession(t);
  let outage = true;
  const writes = [];
  await page.route("**/api", (route) => {
    const { op } = route.request().postDataJSON();
    if (op !== "state") writes.push(op);
    if (op !== "state" || !outage) return route.continue();
    allowApiFailure(page, "state", 503);
    return route.fulfill({
      status: 503,
      json: { error: "private-offline-sentinel" },
    });
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const warning = page.getByRole("alert", { name: "Workspace notices" });
  await warning.filter({ hasText: "Connection interrupted" }).waitFor();
  assert.match(await warning.innerText(), /Live chat.*unsaved/i);
  assert.equal(await page.locator("#toast").isVisible(), false);
  await warning.getByText("Technical details").click();
  assert.match(await warning.innerText(), /HTTP 503/);
  assert.doesNotMatch(
    await page.locator("body").textContent(),
    /private-offline-sentinel/,
  );
  await page.getByText("Waiting", { exact: true }).waitFor();
  await page.locator("#prompt").press("Enter");
  assert.equal(await page.locator("#prompt").inputValue(), "My next prompt");
  outage = false;
  await click(page, "Retry connection");
  await warning.waitFor({ state: "hidden" });
  await page.getByText("Waiting", { exact: true }).waitFor();
  assert.equal(await page.locator("#prompt").inputValue(), "My next prompt");
  assert.deepEqual(writes, []);
  await api(token, { op: "abort", id });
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

test("appearance resolves before the app loads and follows only the selected source", async (t) => {
  const { base, link } = await setup(t);
  const page = await newPage(t, {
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
    const colors = await page.evaluate(async () => {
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
      const { terminalColors } = await import("/panes.js");
      for (const [role, color] of Object.entries(terminalColors())) {
        probe.style.color = color;
        palette["terminal." + role] = getComputedStyle(probe).color;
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
    for (const role of Object.keys(colors)) {
      if (!role.startsWith("terminal.")) continue;
      if (
        ["terminal.background", "terminal.selectionBackground"].includes(role)
      )
        continue;
      const background =
        role === "terminal.selectionForeground"
          ? "selectionBackground"
          : role === "terminal.cursorAccent"
            ? "cursor"
            : "background";
      pair(role, "terminal." + background);
    }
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
  const { base, link } = await setup(t);
  const page = await newPage(t, {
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
