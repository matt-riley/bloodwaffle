import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allowApiFailure,
  anotherDevice,
  apiResponse,
  browserToken,
  btn,
  click,
  ownerPage,
  newPage,
  setup,
} from "./helpers.mjs";

async function directory(t) {
  const { page, api, base } = await ownerPage(t);
  const owner = await browserToken(page);
  const change = (op, body) => api(owner, { op, ...body });
  const guest = await api("", {
    op: "join",
    name: "Sam",
    token: (await change("invite", { id: 3, role: 1 })).token,
  });
  const group = await change("group", { name: "Internal team" });
  await change("member", { id: group.id, subject: guest.id, flag: true });
  return { page, change, guest, group, base };
}

test("a guest can tell the source of a role without seeing a hidden group", async (t) => {
  const { page, change, guest, group, base } = await directory(t);
  const peer = await anotherDevice(t, page, base + "/#3", guest.token);
  const access = async (role, source) => {
    await click(peer, "Item options");
    await click(peer, "Your access");
    const panel = peer.getByRole("dialog");
    await panel.getByText(role + " · " + source, { exact: true }).waitFor();
    assert.doesNotMatch(await panel.innerText(), /Internal team/);
    await peer.keyboard.press("Escape");
  };
  await access("Viewer", "Direct grant here");
  await change("grant", { id: 3, subject: group.id, role: 2 });
  await change("inherit", { id: 3, subject: guest.id });
  await peer.reload();
  await access("Participant", "Group grant here");
  await change("grant", { id: 2, subject: group.id, role: 4 });
  await change("inherit", { id: 3, subject: group.id });
  await change("privacy", { id: 3, flag: true });
  await change("grant", { id: 3, subject: guest.id, role: 0 });
  await peer.reload();
  await access("Admin", "Group grant on a parent");
  await click(peer, "Share");
  const share = peer.getByRole("dialog");
  await share
    .getByText(/Ancestor Admins/)
    .first()
    .waitFor();
  assert.doesNotMatch(await share.innerText(), /Internal team/);
});

test("a poll that starts while the page reloads is not a page error", async (t) => {
  const { page } = await ownerPage(t);
  // WebKit refuses a request made between beforeunload and the new document.
  await page.evaluate(() =>
    window.addEventListener("beforeunload", () =>
      setTimeout(() => window.dispatchEvent(new Event("online"))),
    ),
  );
  await page.reload();
  await page.getByText("What shall we build?").waitFor();
});

test("copy is limited to issuance and expired invitations cannot be withdrawn", async (t) => {
  const { page, api } = await ownerPage(t);
  const owner = await browserToken(page);
  const share = () => api(owner, { op: "share", id: 2 });
  // Verify a real issued value without sending it to the system clipboard or a log.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(text) {
          window.copiedIssuedLink =
            text === document.querySelector("#link").value &&
            text.includes("#invite=");
        },
      },
    });
  });
  await click(page, "Share");
  await click(page, "Create invitation link");
  await click(page, "Copy link");
  await page.getByText("Copied", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.copiedIssuedLink), true);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#link"));
  await click(page, "Share");
  await page.getByText(/Viewer · Pending/).waitFor();
  assert.equal(await page.locator("#link,[data-act=copy-link]").count(), 0);
  assert.ok(!(await page.locator("#modal").innerHTML()).includes("#invite="));
  await click(page, "Revoke link");
  await page
    .getByText("Withdraw Viewer invitation to Workspace?", { exact: true })
    .waitFor();
  await click(page, "Withdraw invitation");
  await btn(page, "Create invitation link").waitFor();
  assert.equal((await share()).invites.length, 0);
  await page.keyboard.press("Escape");
  await api(owner, { op: "invite", id: 2, role: 2 });
  const [pending] = (await share()).invites;
  await page.clock.setFixedTime(new Date(pending.expires + 1));
  await click(page, "Share");
  await page.getByText(/Participant · Expired/).waitFor();
  assert.equal(await btn(page, "Revoke link").count(), 0);
});

test("owner sharing distinguishes a known capacity from a missing limit", async (t) => {
  const { base, link } = await setup(t);
  const page = await newPage(t, { locale: "de-DE" });
  page.setDefaultTimeout(6500);
  let maxGrants = 20000;
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "share") return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    json.capacity.grants = 12345;
    json.capacity.maxGrants = maxGrants;
    return route.fulfill({ response, json });
  });
  await page.goto(base + "/#owner=" + link);
  for (const [limit, label] of [
    [20000, "12.345 of 20.000 explicit roles in this workspace"],
    [undefined, "12.345 explicit roles in this workspace · limit unknown"],
  ]) {
    maxGrants = limit;
    await click(page, "Share");
    const panel = page.getByRole("dialog");
    await panel.getByText(label, { exact: true }).waitFor();
    await panel.getByText("Your access · Owner · Workspace owner").waitFor();
    await page.keyboard.press("Escape");
  }
});

test("filtered accounts, membership conflicts and machine access retain their target", async (t) => {
  const { page, change, guest, group } = await directory(t);
  await click(page, "Settings");
  await click(page, "People and groups");
  const filter = page.getByLabel("Find a person");
  await filter.fill("nobody");
  await page.getByText("No matching people.").waitFor();
  assert.ok(!(await btn(page, "Grant machine access").isVisible()));
  await filter.fill("sa");
  await click(page, "Grant machine access");
  await page
    .locator("pre.review")
    .filter({ hasText: /operating system account/ })
    .waitFor();
  await click(page, "Grant machine access");
  await click(page, "Revoke machine access");
  await page
    .locator("pre.review")
    .filter({ hasText: /ends their terminals/ })
    .waitFor();
  await click(page, "Revoke machine access");
  await btn(page, "Grant machine access").waitFor();
  assert.equal(await filter.inputValue(), "sa");
  const access = (await change("share", { id: 3 })).rows.find(
    (r) => r.id === guest.id,
  );
  assert.equal(access.work, false);
  assert.equal(access.role, 1);
  await change("member", { id: group.id, subject: guest.id, flag: false });
  allowApiFailure(page, "member", 409);
  const rejected = apiResponse(page, "member");
  const member = page.getByRole("checkbox", { name: "Sam" });
  await member.press("Space");
  assert.equal((await rejected).status(), 409);
  await page.getByText(/Access changed/).waitFor();
  assert.ok(await member.evaluate((el) => document.activeElement === el));
  assert.equal(await member.isChecked(), false);
});

test("sharing reports a slow directory, retries failure and cancels permission changes", async (t) => {
  const { page, change, guest } = await directory(t);
  const pending = Promise.withResolvers();
  let requests = 0;
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "share" || ++requests !== 1)
      return route.continue();
    await pending.promise;
    return route.fulfill({ status: 503, json: { error: "Unavailable" } });
  });
  allowApiFailure(page, "share", 503);
  await click(page, "Welcome");
  await click(page, "Share");
  try {
    await page.getByText("Loading access…").waitFor();
  } finally {
    pending.resolve();
  }
  await page.getByText("Could not load access for this item.").waitFor();
  await click(page, "Retry");
  const select = page.getByLabel("Role for Sam on Welcome");
  await select.selectOption("4");
  await page
    .getByText("Set Sam to Admin on Welcome?", { exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await select.waitFor();
  assert.ok(await select.evaluate((el) => el === document.activeElement));
  assert.equal(await select.inputValue(), "1");
  const after = await change("share", { id: 3 });
  assert.equal(after.rows.find((r) => r.id === guest.id).role, 1);
});
