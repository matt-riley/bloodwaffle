import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { repository, until } from "../fixture.mjs";
import {
  allowApiFailure,
  browserToken,
  btn,
  click,
  ownerPage,
} from "./helpers.mjs";

async function projectPage(t, { templates = [], skills = [] }) {
  const fixture = await ownerPage(t);
  const { page, folder, api } = fixture;
  const prompts = join(folder, ".bloodwaffle/prompts");
  await mkdir(prompts, { recursive: true });
  for (const name of templates)
    await writeFile(join(prompts, name + ".md"), `Use ${name} for $1.`);
  for (const name of skills) {
    const path = join(folder, ".agents/skills", name);
    await mkdir(path, { recursive: true });
    await writeFile(
      join(path, "SKILL.md"),
      `---\ndescription: About ${name}\n---\nBody of ${name}.`,
    );
  }
  const token = await browserToken(page);
  const call = (op, fields = {}) => api(token, { op, ...fields });
  const trust = (flag) => call("defaults", { id: 2, folder, flag });
  await trust(true);
  // A late settings refresh clears an open list, so start from current state.
  await page.reload();
  const input = page.locator("#prompt");
  await page.locator("#prompt:enabled").waitFor();
  const menu = page.locator("#mentions");
  const focused = () =>
    input.evaluate((el) => el === document.activeElement && !el.disabled);
  return { ...fixture, prompts, call, trust, input, menu, focused };
}
const numbered = (prefix, count) =>
  Array.from({ length: count }, (_, n) => prefix + String(n).padStart(3, "0"));

test("composer lists stay complete, name their source and mark the discovery ceiling", async (t) => {
  const { input, menu, prompts, page } = await projectPage(t, {
    templates: numbered("step-", 40),
    skills: numbered("skill-", 60),
  });
  const options = page.getByRole("option");
  await input.fill("/");
  await options.first().waitFor();
  // The four built-ins follow the project list, outside its limit.
  assert.equal(await options.count(), 44);
  assert.match(await options.first().textContent(), /\/step-000Project · /);
  assert.equal(
    await options.first().getAttribute("title"),
    ".bloodwaffle/prompts/step-000.md",
  );
  await input.press("ArrowUp");
  assert.equal(await input.getAttribute("aria-activedescendant"), "pick43");
  await input.fill("@skill");
  await page.getByRole("option", { name: /skill-059/ }).waitFor();
  assert.equal(await options.count(), 60);
  assert.equal(await menu.getByText("First 100 project entries").count(), 0);
  await writeFile(join(prompts, "zz-extra.md"), "One more.");
  await input.fill("@skill-0");
  await menu.getByText("First 100 project entries").waitFor();
  assert.equal(await options.count(), 59);
});

test("a spelling hint waits for a choice and ignores paths, quotes and prose", async (t) => {
  const { input, menu, page, requests, focused } = await projectPage(t, {
    templates: ["review", "temp", "pla"],
    skills: ["migrate"],
  });
  const option = page.getByRole("option");
  for (const [draft, choice] of [
    ["/reveiw", "/review "],
    ["/revie2", "/review "],
    ["@migrat3", "@migrate "],
  ]) {
    await input.fill(draft);
    await menu.getByText("Did you mean?").waitFor();
    assert.equal(await option.count(), 1);
    assert.equal(await option.getAttribute("aria-selected"), "false");
    assert.equal(await input.getAttribute("aria-activedescendant"), null);
    assert.equal(await input.inputValue(), draft);
    assert.ok(await focused());
    await input.press("ArrowDown");
    assert.equal(await input.getAttribute("aria-activedescendant"), "pick0");
    assert.equal(await input.inputValue(), draft);
    await input.press("Enter");
    await menu.waitFor({ state: "hidden" });
    assert.equal(await input.inputValue(), choice);
    assert.ok(await focused());
  }
  await input.fill("/reveiw");
  await option.waitFor();
  await option.click();
  await menu.waitFor({ state: "hidden" });
  assert.equal(await input.inputValue(), "/review ");
  assert.ok(await focused());
  // Each of these sits one edit from a template or skill name.
  for (const draft of ["/tmp", "/plan", "/distant-name"]) {
    await input.fill(draft);
    await menu.getByText("No matching commands").waitFor();
    assert.equal(await menu.getByText("Did you mean?").count(), 0, draft);
  }
  for (const draft of [
    "/reveiw/notes",
    "//reveiw",
    '"/reveiw"',
    "see /reveiw",
    "/reveiw the diff",
  ]) {
    await input.fill(draft);
    await page.waitForTimeout(250);
    assert.equal(await menu.isVisible(), false, draft);
  }
  // Replacing only the text before the caret would leave the tail behind.
  await input.fill("/reviwe");
  await option.waitFor();
  await input.evaluate((el) => {
    el.setSelectionRange(6, 6);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await menu.getByText("No matching commands", { exact: true }).waitFor();
  assert.equal(await option.count(), 0);
  await input.fill("see @migrat3");
  await menu.getByText("No matching mentions").waitFor();
  assert.equal(await option.count(), 0);
  // Nothing was corrected or sent so far. Enter sends the draft as typed.
  assert.equal(requests.length, 0);
  await input.fill("/reveiw");
  await option.waitFor();
  await input.press("Enter");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].at(-1).content, "/reveiw");
});

test("stale suggestions clear on revoked trust, missing files and navigation without changing the draft", async (t) => {
  const { input, menu, page, prompts, trust, requests, focused } =
    await projectPage(t, { templates: ["survey"] });
  const option = page.getByRole("option");
  await input.fill("/sur");
  await option.waitFor();
  // A file can vanish after the list opens. The choice then needs a fresh
  // review. Input typed right after Enter must survive.
  await rm(join(prompts, "survey.md"));
  await input.press("Enter");
  await input.pressSequentially("notes");
  assert.equal(await input.inputValue(), "/survey notes");
  assert.ok(await focused());
  allowApiFailure(page, "prompt", 409);
  await input.press("Enter");
  await page.getByText("This command changed since you chose it").waitFor();
  assert.equal(await input.inputValue(), "/survey notes");
  assert.equal(requests.length, 0);
  // Typed text names no choice, so it goes out as written.
  await input.fill("");
  await input.fill("/survey notes");
  await input.press("Enter");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].at(-1).content, "/survey notes");

  await writeFile(join(prompts, "survey.md"), "Survey $1.");
  await input.fill("/surv");
  await option.waitFor();
  await trust(false);
  await menu.waitFor({ state: "hidden" });
  assert.equal(await input.inputValue(), "/surv");
  assert.ok(await focused());
  await input.fill("/survye");
  await menu.getByText("No matching commands").waitFor();
  assert.equal(await option.count(), 0);

  await trust(true);
  await input.fill("/surve");
  await option.waitFor();
  await click(page, "Welcome");
  await page.locator("#document h2").waitFor();
  assert.equal(await menu.isVisible(), false);
  assert.equal(requests.length, 1);
});

test("Inspect offers suggestions, project files and diff references without leaving Inspect", async (t) => {
  const { input, page, folder, requests } = await projectPage(t, {
    templates: ["review"],
    skills: ["check"],
  });
  await repository(folder);
  const sent = [];
  page.on("request", (r) => {
    if (!r.url().endsWith("/api")) return;
    const body = r.postDataJSON();
    if (body.op === "prompt") sent.push(body);
  });
  await click(page, "Ask agent");
  await click(page, "Inspect · Read-only");
  const option = page.getByRole("option");
  await input.fill("@che");
  await option.waitFor();
  await input.press("Enter");
  assert.equal(await input.inputValue(), "@check ");
  await input.fill("/rev");
  await option.waitFor();
  await input.press("Enter");
  assert.equal(await input.inputValue(), "/review ");
  await btn(page, "Inspect").waitFor();

  await click(page, "Files");
  await click(page, "note.txt");
  await click(page, "Attach to prompt");
  await page.locator("#attachment button").waitFor();
  await btn(page, "Inspect").waitFor();
  await click(page, "Files");
  await click(page, "Changes");
  const panel = page.locator("#panel");
  await panel.locator('[data-act="patch"][data-id="note.txt"]').click();
  await panel.getByRole("button", { name: /\+Another/ }).click();
  await click(panel, "Insert reference");
  await until(async () => (await input.inputValue()).includes("note.txt"));
  await btn(page, "Inspect").waitFor();
  await input.press("Enter");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].purpose, "inspect");
  assert.equal(sent[0].files.length, 1);
  assert.match(JSON.stringify(requests[0]), /Read-only inspection mode/);
});
