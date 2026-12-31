import { test } from "node:test";
import assert from "node:assert/strict";
import { agent, btn, click, newPage, setup } from "./helpers.mjs";

test("workspace artwork yields to the first draft and the setup action", async (t) => {
  const { base, link } = await setup(t, { blank: true });
  const page = await newPage(t, { viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.goto(base + "/#owner=" + link);
  const scene = page.locator("#welcome .scene");
  await scene.waitFor();
  assert.equal(await scene.getAttribute("aria-hidden"), "true");
  const box = await scene.boundingBox();
  assert.equal(box.width, 96);
  assert.equal(box.height, 72);
  const heading = await page.locator("#welcome h2").boundingBox();
  assert.equal(heading.y - box.y - box.height, 16);
  await page.locator("#prompt").fill("A first message");
  await scene.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 320, height: 568 });
  const action = await btn(page, "Add provider").boundingBox();
  assert.ok(action.y + action.height <= 568);
  await page.locator("#prompt").fill("");
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  assert.ok(await scene.isHidden());
  await btn(page, "Add provider").focus();
  const focused = await btn(page, "Add provider").boundingBox();
  assert.ok(focused.y >= 0 && focused.y + focused.height <= 569);
});

test("the first team message keeps its draft, account and destination without a model", async (t) => {
  const { base, link, requests } = await setup(t, { blank: true });
  const page = await newPage(t, {
    viewport: { width: 320, height: 568 },
    hasTouch: true,
  });
  page.setDefaultTimeout(5000);
  await page.goto(base + "/#owner=" + link);
  const home = page.locator("#welcome");
  await home.waitFor();
  assert.match(await home.innerText(), /New session in Workspace/);
  assert.match(await home.innerText(), /Matt · Owner/);
  assert.match(await home.innerText(), /local or hosted/i);
  const draft = page.locator("#prompt");
  await draft.fill("What should we review together?");
  await click(page, "Add provider");
  await page.getByLabel("Provider name").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await draft.inputValue(), "What should we review together?");
  assert.match(await home.innerText(), /New session in Workspace/);
  await btn(home, "Write a team message").tap();
  assert(await draft.evaluate((el) => document.activeElement === el));
  assert.equal(await draft.inputValue(), "What should we review together?");
  assert.equal(await page.locator("article.entry").count(), 0);
  await click(page, "Send");
  await page.locator("article.entry.message").waitFor();
  assert.match(
    await page.locator("#transcript").innerText(),
    /What should we review together/,
  );
  assert(await home.isHidden());
  assert.equal(requests.length, 0);
});

test("invitation landing waits for consent and shows only the directly shared destination", async (t) => {
  const { base, call } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Shared decisions",
  });
  for (const [role, name] of [
    [1, "Viewer"],
    [2, "Participant"],
  ]) {
    const page = await newPage(t, { viewport: { width: 320, height: 568 } });
    page.setDefaultTimeout(5000);
    const invite = await call("invite", { id, role });
    const joins = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api") && r.postDataJSON().op === "join")
        joins.push("join");
    });
    await page.goto(base + "/#invite=" + invite.token);
    const field = page.getByLabel("Your name");
    await field.waitFor();
    assert.equal(page.url(), base + "/");
    assert(await field.evaluate((el) => document.activeElement === el));
    const gate = await page.locator("#gate").innerText();
    assert.match(gate, /coding agent/);
    assert(gate.includes(new URL(base).host));
    assert(!gate.includes(invite.token));
    assert.deepEqual(joins, []);
    await field.fill("Guest");
    await click(page, "Accept invitation");
    await page.locator("#currentPlace").waitFor();
    assert.deepEqual(joins, ["join"]);
    const transcript = await page.locator("#transcript").innerText();
    assert.match(transcript, new RegExp("Guest · " + name));
    assert.match(transcript, /Shared decisions/);
    assert.doesNotMatch(transcript, /Workspace|Global|model connected|Set up/);
    assert.equal(await btn(page, "Add provider").count(), 0);
    if (role === 1) {
      assert(!transcript.includes("Start the conversation"));
      assert(await page.locator("#prompt").isHidden());
      assert.equal(await btn(page, "Request a run").count(), 0);
    } else {
      await click(page, "Message team");
      await btn(page, "Request a run").waitFor();
    }
  }
});

test("resuming a session lists only the latest accessible items in this space", async (t) => {
  const { base, call, api } = await agent(t);
  const invite = await call("invite", { id: 2, role: 2 });
  const guest = await api("", { op: "join", token: invite.token, name: "Ada" });
  for (const name of ["Early", "Review", "Ship", "Notify"]) {
    await call("create", { id: 2, kind: "session", name });
  }
  await call("create", {
    id: 2,
    kind: "session",
    name: "Private report",
    flag: true,
  });
  const page = await newPage(t);
  page.setDefaultTimeout(5000);
  await page.addInitScript(
    (tok) => localStorage.setItem("bloodwaffle.auth", tok),
    guest.token,
  );
  await page.goto(base + "/#2");
  const recent = page.getByRole("navigation", { name: "Recent sessions" });
  await recent.waitFor();
  assert.deepEqual(await recent.getByRole("link").allTextContents(), [
    "Notify",
    "Ship",
    "Review",
  ]);
  await page.locator("#prompt").fill("Team draft");
  await recent.getByRole("link", { name: "Resume Ship" }).click();
  await page.locator("#transcript").waitFor();
  assert.equal(await page.locator("#currentPlace").textContent(), "Ship");
  assert.equal(await page.getByText("Private report").count(), 0);
  await page.goBack();
  await recent.waitFor();
  assert.equal(await page.locator("#prompt").inputValue(), "Team draft");
});

test("checking the invitation account returns to the same unsent session without redeeming the link", async (t) => {
  const { base, token, call } = await agent(t);
  const { id } = await call("create", {
    id: 2,
    kind: "session",
    name: "Original session",
  });
  const link = await call("invite", { id: 2, role: 2 });
  const page = await newPage(t);
  page.setDefaultTimeout(5000);
  await page.addInitScript(
    (tok) => localStorage.setItem("bloodwaffle.auth", tok),
    token,
  );
  await page.goto(base + "/#" + id);
  await page.locator("#prompt").fill("Keep this unsent");
  await page.evaluate((key) => (location.hash = "#invite=" + key), link.token);
  const back = btn(page, "Back to workspace");
  await back.waitFor();
  assert.match(await page.locator("#gate").innerText(), /Accept as Matt/);
  await back.click();
  await page.locator("#prompt").waitFor();
  assert.equal(
    await page.locator("#currentPlace").textContent(),
    "Original session",
  );
  assert.equal(await page.locator("#prompt").inputValue(), "Keep this unsent");
  const pending = (await call("share", { id: 2 })).invites;
  assert(pending.some((i) => i.id === link.id));
});
