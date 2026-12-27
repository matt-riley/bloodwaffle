import { test } from "node:test";
import assert from "node:assert/strict";
import * as pw from "playwright";
import { join } from "node:path";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { setup, repository } from "./fixture.mjs";
const browserName = process.env.BW_BROWSER || "chromium";
const btn = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => btn(page, name).click();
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
  if (process.env.BW_SHOTS)
    await page.screenshot({ path: join(process.env.BW_SHOTS, name + ".png") });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
};
test("owner and mobile guest collaborate through the browser", async (t) => {
  const { base, link, folder, requests } = await setup(t);
  await repository(folder);
  const browser = await pw[browserName].launch({ headless: true });
  const errors = [];
  const page = async (width, height) => {
    const p = await browser.newPage({ viewport: { width, height } });
    p.setDefaultTimeout(6500);
    p.on("console", (m) => {
      if (["error", "warning"].includes(m.type())) errors.push(m.text());
    });
    p.on("pageerror", (e) => errors.push(e.message));
    return p;
  };
  const a = await page(1586, 992),
    b = await page(390, 844);
  try {
    await a.goto(base + "/#owner=" + link);
    await a.getByText("What do you want to do?").waitFor();
    assert.equal(await a.title(), "Workspace · Bloodwaffle");
    assert.equal(a.url(), base + "/#2");
    await snap(a, "desktop");
    await a.setViewportSize({ width: 390, height: 844 });
    await snap(a, "mobile");
    await a.setViewportSize({ width: 320, height: 640 });
    await snap(a, "compact");
    await a.setViewportSize({ width: 1280, height: 800 });
    await click(a, "Share");
    await a.getByLabel("Invitation role").selectOption("2");
    await click(a, "Create invitation link");
    const invitation = await a.getByLabel("Invitation link").inputValue();
    await click(a, "Close");
    await b.goto(invitation);
    await b.getByLabel("Your name").fill("Lee");
    await click(b, "Accept invitation");
    await b.getByText("What do you want to do?").waitFor();
    assert.equal(await btn(b, "Terminal").count(), 0);
    await b.locator("#prompt").fill("Please check this project");
    await click(b, "Send");
    await b.locator("article.entry.message").waitFor();
    await click(b, "Attach or change message mode");
    await click(b, "Request a run");
    await b.locator("#prompt").fill("Create a short note in proof.txt.");
    await click(b, "Send");
    await b.locator(".entry.request").waitFor();
    await click(a, "Please check this project");
    await click(a, "Run request");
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
    await click(a, "Default model");
    await click(a, "localtest/test-model");
    await a.locator("#prompt").fill("Another session");
    await click(a, "Send");
    await a.getByText("from Bloodwaffle", { exact: true }).waitFor();
    await a.keyboard.press("Control+k");
    await a
      .getByRole("textbox", { name: "Search", exact: true })
      .fill("Changed notes");
    await a
      .locator("#results button")
      .filter({ hasText: "Changed notes" })
      .first()
      .click();
    await a.locator("#document h1").waitFor();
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
    assert.deepEqual(errors, []);
  } catch (e) {
    console.error("Browser errors", errors);
    await snap(a, "failure-desktop");
    await snap(b, "failure-mobile");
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
  const p = await browser.newPage({ viewport: { width: 1320, height: 868 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(6200);
  try {
    await p.goto(base + "/#owner=" + link);
    await click(p, "Settings");
    await click(p, "Model providers");
    await click(p, "Add provider");
    await p.getByLabel("Provider name").fill("localtest");
    await p.getByLabel("Base URL").fill(providerBase);
    await p.getByLabel("Model IDs").fill("test-model");
    await click(p, "Save provider");
    await p.getByText("Provider added").waitFor();
    await click(p, "Workspace options");
    await click(p.locator("#modal"), "Settings");
    await p.getByLabel("Load project instructions").check();
    await click(p, "Save settings");
    await click(p, "Workspace options");
    await click(p, "Coding tools");
    await p.getByLabel("Override inherited settings").check();
    await p.getByLabel("Ask before writes").check();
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
    await btn(p, "Welcome").last().waitFor();
    await click(p, "Send");
    await click(p, "Allow write?");
    await p.locator("pre.review").filter({ hasText: "proof.txt" }).waitFor();
    await snap(p, "approval");
    await click(p, "Confirm");
    await p.locator("article.entry.assistant").waitFor();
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
    const login = await p.getByLabel("Invitation link").inputValue();
    await click(p, "Close");
    const mobile = await browser.newPage({
      viewport: { width: 375, height: 812 },
    });
    await mobile.goto(login);
    await click(mobile, "Sign in on this device");
    await mobile.getByText("What do you want to do?").waitFor();
    await click(p, "Settings");
    await click(p, "Devices and links");
    await click(p, "Sign out");
    await mobile.locator("#gate").waitFor({ state: "visible", timeout: 5400 });
    assert.deepEqual(errors, []);
  } catch (e) {
    console.error("Browser errors", errors);
    await snap(p, "failure-setup");
    throw e;
  } finally {
    await browser.close();
  }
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
  const page = await browser.newPage({
    viewport: { width: 1100, height: 780 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(7500);
  try {
    await page.goto(base + "/#owner=" + link);
    await page.getByText("What do you want to do?").waitFor();
    await click(page, "Plan");
    const prompt = page.locator("#prompt");
    assert.equal(await prompt.inputValue(), "/plan ");
    await prompt.pressSequentially("Add project conventions");
    await click(page, "Send");
    await btn(page, "Review plan").waitFor();
    await snap(page, "planning");
    await click(page, "Review plan");
    await click(page, "Edit");
    assert.equal(await btn(page, "Approve v1 and implement").count(), 0);
    await page
      .getByLabel("Edit document")
      .fill(
        "# Team conventions\n\nCheck before committing.\n\n## Verification\n\nRead the file.",
      );
    await click(page, "Save");
    await btn(page, "Approve v2 and implement").waitFor();
    await page.setViewportSize({ width: 360, height: 690 });
    await snap(page, "review-plan");
    await click(page, "Approve v2 and implement");
    const d = page.getByRole("dialog");
    await d.getByText(/Check before committing/).waitFor();
    await click(d, "Approve v2 and implement");
    await click(page, "Allow write?");
    await d.getByText(/control file/).waitFor();
    await snap(page, "guardrail");
    await click(d, "Confirm");
    await page.locator("details.tool").waitFor();
    assert.equal(
      await readFile(join(folder, "AGENTS.md"), "utf8"),
      "Check before committing.",
    );
    await btn(page, "Plan").waitFor();
    await prompt.fill("Make a check script and check its syntax");
    await click(page, "Send");
    const report = page.locator(".entry.verification");
    await report.waitFor();
    assert.match(await report.innerText(), /Passed.*bash -n check\.sh/);
    await page.locator("#toast").waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 320, height: 640 });
    const footer = page.locator("#where");
    assert(
      await footer.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.clientHeight <= 36,
      ),
      "Session controls should fit on one line",
    );
    await snap(page, "verified");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
