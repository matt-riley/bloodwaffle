import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { repository } from "../fixture.mjs";
import { executable, interact } from "../mac-fixture.mjs";
import {
  agent,
  allowApiFailure,
  apiResponse,
  browserName,
  browserToken,
  btn,
  click,
  newPage,
  toolReview,
  saveDocument,
} from "./helpers.mjs";

// The web lane runs on Linux too. Opting into the paired run requires the
// packaged app and its own embedded server. Never silently fall back.
const paired = process.env.BW_MAC_HANDOFF === "1";
const client = paired
  ? browserName + " and packaged Mac"
  : browserName + " accounts";
const plan = (version) => "# Release\n## Verification\n- Check v" + version;

async function workspace(t) {
  const site = await agent(t, {
    executable: paired ? executable : undefined,
    respond: (_body, round) => {
      if (round === 1) return { text: plan(1) };
      if (round === 2)
        return {
          calls: [
            { name: "bash", args: { command: "printf interaction-fixture" } },
          ],
        };
      return { text: "The check finished." };
    },
  });
  const git = await repository(site.folder);
  const index = git("write-tree");
  await site.call("coding", { id: 2, coding: { own: true, confirm: true } });
  const create = async (name) =>
    (await site.call("create", { kind: "session", id: 2, name })).id;
  const design = await create("Release outline");
  const check = await create("Run the example");
  const owner = await newPage(t, { viewport: { width: 1440, height: 900 } });
  const guest = await newPage(t, {
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  for (const page of [owner, guest]) page.setDefaultTimeout(10000);
  await owner.addInitScript(
    (token) => localStorage.setItem("bloodwaffle.auth", token),
    site.token,
  );
  await owner.goto(site.base + "/#" + design);
  await owner.locator("#prompt").waitFor();
  const ticket = await site.call("invite", { id: design, role: 2 });
  await guest.goto(site.base + "/#invite=" + ticket.token);
  await guest.getByLabel("Your name").fill("Reviewer");
  await btn(guest, "Accept invitation").tap();
  await guest.locator("#prompt").waitFor();
  assert.ok(guest.url().endsWith("/#" + design));
  const visitor = await browserToken(guest);
  const read = (id) => site.api(visitor, { op: "state", id });
  const { who, work, rows } = await read(design);
  assert.ok(!work && who !== 1 && !rows.some((row) => row.id === check));
  return { site, owner, guest, who, visitor, read, design, check, git, index };
}

async function request(guest, id, type, text) {
  const prompt = guest.locator("#prompt");
  await prompt.fill(text);
  await guest.locator("#audience button").first().tap();
  await btn(guest.getByRole("menu"), type).tap();
  const sent = apiResponse(guest, "request");
  await btn(guest, "Send").tap();
  const response = await sent;
  assert.ok(response.ok());
  assert.equal(response.request().postDataJSON().id, id);
  await guest.locator(".entry.request").waitFor();
  assert.equal(await btn(guest, "Review request").count(), 0);
}

test(
  client + " keep review, authority and drafts with their owners",
  async (t) => {
    const day = await workspace(t);
    const { site, owner, guest, design, git, index } = day;
    const draft = owner.locator("#prompt");
    await draft.fill("Keep these review notes");
    await request(guest, design, "Request a run", "Wait for the release notes");
    const review = owner.getByRole("dialog");
    await btn(owner, "Review request").press("Enter");
    await review.getByText("Wait for the release notes").waitFor();
    await click(review, "Review later");
    assert.equal(site.requests.length, 0);
    if (paired) {
      await interact(site, "requestReview", design);
    } else {
      await click(owner, "Review request");
      await click(review, "Decline");
    }
    await guest.locator(".entry.dismissed").waitFor();
    await btn(owner, "Review request").waitFor({ state: "hidden" });
    assert.equal(site.requests.length, 0);
    assert.equal(await draft.inputValue(), "Keep these review notes");
    await changePlan(day);
    await runOnce(day);
    await recover(day);
    if (paired) await readHistory(t, day);
    await inspectCheckout(day);
    await owner.goto(site.base + "/#" + design);
    await btn(owner, "Review plan").waitFor();
    assert.equal(await draft.inputValue(), "Keep these review notes");
    assert.deepEqual(git("write-tree"), index);
  },
);

async function changePlan({ site, owner, guest, visitor, design }) {
  const review = owner.getByRole("dialog");
  await request(guest, design, "Request a plan", "Prepare the release");
  await click(owner, "Review request");
  await review.getByText(/\/plan Prepare the release/).waitFor();
  assert.ok((await review.innerText()).includes(site.folder));
  await click(review, "Run plan request");
  await btn(owner, "Review plan").waitFor();
  const state = await site.done(design);
  const document = state.actions.find((action) => action.op === "open").id;
  await click(owner, "Review plan");
  await btn(owner, "Review v1").waitFor();
  await site.api(visitor, {
    op: "edit",
    id: document,
    version: 1,
    text: plan(2),
  });
  const panel = owner.locator("#panel");
  await panel.getByText(/changed.*Refresh to review/).waitFor();
  assert.ok(await btn(panel, "Review v1").isDisabled());
  await click(panel, "Refresh");
  await click(owner, "Review v2");
  await review.getByText(/Check v2/).waitFor();

  // Both reviewers hold revision 2 when revision 3 arrives. Neither may
  // approve its replacement based on what they saw before the edit.
  if (paired) {
    await interact(site, "planReview", design);
  } else {
    await site.call("edit", { id: document, version: 2, text: plan(3) });
  }
  await review.getByText(/changed.*review again/i).waitFor();
  assert.ok(await btn(review, "Approve v2 and implement").isDisabled());
  await click(review, "Review later");
  await click(panel, "Refresh");
  await click(owner, "Review v3");
  assert.equal(await review.locator(".planSource").textContent(), plan(3));
  await owner.keyboard.press("Escape");
  await click(owner, "Close panel");
  assert.equal(site.requests.length, 1);
  await resolveConflict({ site, guest, document });
}

// Redeem this participant's second device link over stdin. The native
// workspace gets the same role as the web tab, never an owner's credential.
async function nativeRequest({ site, visitor, who, check }) {
  const link = await site.api(visitor, { op: "pair", subject: who });
  await new Promise((resolve, reject) => {
    const child = execFile(
      "build/native-integration",
      ["--handoff-request"],
      {
        timeout: 30000,
        env: {
          HOME: join(site.dir, ".."),
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        },
      },
      (error) =>
        error
          ? reject(
              new Error("Native participant request failed", { cause: error }),
            )
          : resolve(),
    );
    child.stdin.end(site.base + "/#login=" + link.token + "\n" + check + "\n");
  });
}

async function runOnce(day) {
  const { site, owner, guest, who, read, check } = day;
  await site.call("grant", { id: check, subject: who, role: 2 });
  await guest.goto(site.base + "/#" + check);
  await btn(guest, "Message team").waitFor();
  if (paired) {
    await nativeRequest(day);
    await guest
      .locator(".entry.request")
      .getByText("Run one harmless check")
      .waitFor();
  } else {
    await request(guest, check, "Request a run", "Run one harmless check");
  }
  const requested = (await read(check)).events.filter(
    (event) => event.kind === "request",
  );
  assert.equal(requested.length, 1);
  assert.equal(requested[0].author, who);
  await owner.goto(site.base + "/#" + check);
  await click(owner, "Review request");
  const review = owner.getByRole("dialog");
  await review.getByText("Run one harmless check").waitFor();
  assert.equal(site.requests.length, 1, "The request alone cannot run");
  await click(review, "Run request");
  await toolReview(owner, "Run this command?").click();
  await review.getByText(/printf interaction-fixture/).waitFor();
  assert.equal((await read(check)).live.dialogs.length, 0);
  assert.equal(await btn(guest, "Allow once").count(), 0);

  if (paired) {
    await click(review, "Review later");
    await interact(site, "approval", check);
  } else {
    await click(review, "Allow once");
  }
  await guest
    .locator(".entry.assistant")
    .getByText("The check finished.")
    .waitFor();
  const state = await site.done(check);
  // A harmless shell command finished, but no verification ran.
  const evidence = owner.getByRole("group", { name: "Turn evidence" });
  await owner
    .getByRole("group", { name: "Turn outcome" })
    .getByText("Finished", { exact: true })
    .waitFor();
  await evidence.getByText("No recorded checks", { exact: true }).waitFor();
  await evidence.getByText("Evidence", { exact: true }).press("Enter");
  await evidence
    .getByText("Some paths may be missing.", { exact: true })
    .waitFor();
  assert.doesNotMatch(await evidence.innerText(), /passed/i);
  const tools = state.events.filter(({ kind }) => kind === "tool");
  assert.equal(tools.length, 1);
  assert.equal(tools[0].text.trim(), "interaction-fixture");
  assert.equal(
    state.events.filter(({ kind }) => kind === "approved").length,
    1,
  );
  assert.equal(site.requests.length, 3);
  assert.doesNotMatch(
    await guest.locator("body").textContent(),
    /interaction-fixture|localtest\/test-model/,
  );
  const restricted = await read(check);
  assert.ok(!JSON.stringify(restricted).includes("interaction-fixture"));
}

async function resolveConflict({ site, guest, document }) {
  await guest.goto(site.base + "/#" + document);
  await click(guest, "Edit");
  const source = guest.getByLabel("Edit document");
  const draft = plan(3) + "\n- Read the notes";
  await source.fill(draft);
  await site.call("edit", { id: document, version: 3, text: plan(4) });
  await guest.getByText(/Newer revision/).waitFor();
  allowApiFailure(guest, "edit", 409);
  await click(guest, "Save");
  await guest.getByRole("tab", { name: "Shared v4" }).waitFor();
  assert.equal(await source.inputValue(), draft);
  assert.equal(
    await guest.getByLabel("Shared v4", { exact: true }).inputValue(),
    plan(4),
  );
  await click(guest, "Continue editing my draft");
  assert.equal(await source.inputValue(), draft);
  const merged = plan(4) + "\n- Read the notes";
  await source.fill(merged);
  await saveDocument(guest);
  const saved = await site.call("state", { id: document });
  assert.equal(saved.text, merged);
  assert.equal(saved.rows.find((row) => row.id === document).version, 5);
}

async function recover({ site, owner, guest, read, who, check, design }) {
  // While the participant is offline, a reviewer removes their access.
  // Recovery must not submit their draft or leave the old transcript behind.
  let offline = true;
  const writes = [];
  await guest.route("**/api", (route) => {
    const { op } = route.request().postDataJSON();
    if (op !== "state") writes.push(op);
    if (!offline || op !== "state") return route.continue();
    allowApiFailure(guest, "state", 503);
    return route.fulfill({ status: 503, json: { error: "Not for display" } });
  });
  const draft = guest.locator("#prompt");
  await draft.fill("Keep until access changes");
  await guest.evaluate(() => window.dispatchEvent(new Event("online")));
  await guest.getByText(/Connection interrupted/).waitFor();
  assert.equal(await draft.inputValue(), "Keep until access changes");
  assert.ok(
    !(await guest.locator("body").textContent()).includes("Not for display"),
  );
  await site.call("grant", { id: check, subject: who, role: 0 });
  offline = false;
  await click(guest, "Retry connection");
  await guest
    .locator(".entry.assistant")
    .filter({ hasText: "The check finished." })
    .waitFor({ state: "detached" });
  assert.doesNotMatch(
    await guest.locator("body").textContent(),
    /Run the example|Keep until access changes/,
  );
  assert.deepEqual(writes, []);
  assert.equal(site.requests.length, 3);
  assert.ok(!(await read(design)).rows.some((row) => row.id === check));
  await owner
    .locator(".entry.assistant")
    .getByText("The check finished.")
    .waitFor();
  assert.equal(await owner.locator(".entry.assistant").count(), 1);

  // The reviewer restores the grant. Returning to the same conversation
  // must neither revive the revoked draft nor repeat the request.
  await site.call("grant", { id: check, subject: who, role: 2 });
  await guest.goto(site.base + "/#" + check);
  await guest
    .locator(".entry.assistant")
    .getByText("The check finished.")
    .waitFor();
  assert.equal(await draft.inputValue(), "");
  assert.equal(await guest.locator(".entry.approved").count(), 1);
  assert.equal(await guest.locator(".entry.request").count(), 0);
  assert.deepEqual(writes, []);
  assert.equal(site.requests.length, 3);
}

async function inspectCheckout({ site, owner }) {
  await owner.keyboard.press("Control+k");
  const query = owner.locator("#query");
  await query.fill(">changes");
  await query.press("Enter");
  const panel = owner.locator("#panel");
  await panel.locator('[data-act="patch"][data-id="note.txt"]').click();
  await panel.locator(".added").filter({ hasText: "+Another" }).waitFor();
  assert.equal(
    await panel.getByRole("button", { name: /^Stage|^Commit changes/ }).count(),
    0,
  );
  await click(owner, "Close panel");
  if (paired) {
    await interact(site, "terminal");
    assert.equal(
      await readFile(join(site.folder, "terminal-session"), "utf8"),
      "kept\n",
    );
  }
  assert.equal(
    await readFile(join(site.folder, "note.txt"), "utf8"),
    "New line\nAnother\n",
  );
}

// Time the return to real, persisted messages. This is diagnostic only,
// with no latency budget or comparison between engines.
async function readHistory(t, { site, guest, who, check }) {
  const count = 150;
  const { id } = await site.call("create", {
    kind: "session",
    id: 2,
    name: "Team notes",
  });
  for (let i = 1; i <= count; i++)
    await site.call("message", {
      id,
      requestId: "note" + i,
      text: "Progress report " + i + ".",
    });
  await site.call("grant", { id, subject: who, role: 2 });
  for (const visit of ["first visit", "return"]) {
    const start = performance.now();
    await guest.goto(site.base + "/#" + id);
    await guest
      .getByText("Progress report " + count + ".", { exact: true })
      .waitFor();
    await guest.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const elapsed = Math.round(performance.now() - start);
    assert.equal(
      await guest.locator("#transcript .entry.message").count(),
      count,
    );
    assert.ok(
      await guest.getByText("Progress report 1.", { exact: true }).isVisible(),
    );
    t.diagnostic(
      count +
        " team messages, " +
        visit +
        " to two frames after final entry " +
        elapsed +
        " ms",
    );
    await guest.goto(site.base + "/#" + check);
    await guest
      .locator(".entry.assistant")
      .getByText("The check finished.")
      .waitFor();
    assert.equal(site.requests.length, 3);
  }
}
