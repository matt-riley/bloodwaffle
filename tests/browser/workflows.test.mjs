import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { repository } from "../fixture.mjs";
import {
  allowApiFailure,
  browserToken,
  btn,
  capture,
  click,
  ownerPage,
  restoreText,
} from "./helpers.mjs";

async function workflowPage(t, options) {
  const fixture = await ownerPage(t, options);
  const { page, folder, api } = fixture;
  const posts = [];
  page.on("request", (request) => {
    const body = request.url().endsWith("/api") && request.postDataJSON();
    if (body?.op === "prompt" || body?.op === "follow_up") posts.push(body);
  });
  const token = await browserToken(page);
  const call = (op, fields = {}) => api(token, { op, ...fields });
  const prompts = join(folder, ".bloodwaffle/prompts");
  const template = async (name, text) => {
    await mkdir(prompts, { recursive: true });
    await writeFile(join(prompts, name + ".md"), text);
  };
  const input = page.locator("#prompt");
  const pick = async (name) => {
    await input.fill("");
    await input.fill("/" + name.slice(0, 3));
    await page
      .getByRole("option", { name: new RegExp("^/" + name + "(Built|Pro| )") })
      .click();
  };
  const palette = async (query) => {
    await click(page, "Search");
    await page.locator("#query").fill("> " + query);
  };
  return { ...fixture, posts, call, template, input, pick, palette };
}

test("choosing a built-in drafts it in its mode, shows its source and never sends", async (t) => {
  const { page, input, pick, posts, folder, requests } = await workflowPage(t);
  await repository(folder);
  await input.fill("/");
  const options = page.locator("#mentions").getByRole("option");
  await options.first().waitFor();
  assert.deepEqual(
    (await options.allTextContents()).map((text) => text.split(" · ")[0]),
    ["/reviewBuilt-in", "/debugBuilt-in", "/testBuilt-in", "/initBuilt-in"],
  );
  assert.match(await options.first().textContent(), /Report defects/);

  await capture(page, "workflow-choices");
  await pick("review");
  assert.equal(await input.inputValue(), "/review ");
  await page
    .locator("#composeNote", { hasText: "Review · HEAD to working tree" })
    .waitFor();
  // A later workflow can narrow the mode. It never widens it.
  await pick("debug");
  await page.getByText(/^Inspect · Read-only tools/).waitFor();
  await pick("init");
  await page.getByText(/^Inspect · Read-only tools/).waitFor();
  assert.equal(posts.length, 0);

  await pick("review");
  await input.pressSequentially("the note");
  await input.press("Enter");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(posts[0].text, "/review the note");
  assert.match(posts[0].command, /^builtin:review:/);
  assert.equal(posts[0].purpose, "inspect");
  assert.equal(posts[0].review, "changes");
  assert.match(requests[0].at(-1).content, /^Built-in workflow: review\./);
  assert.ok(requests[0].at(-1).content.endsWith("\nthe note"));
  await page.getByText("Expanded built-in /review").waitFor();
});

test("a colliding project command keeps its name, its mode and its own draft", async (t) => {
  const { page, input, pick, posts, template, call, folder } =
    await workflowPage(t);
  await template("review", "---\ndescription: House rules\n---\nOurs $1.");
  await call("defaults", { id: 2, folder, flag: true });
  await input.fill("/rev");
  const options = page.locator("#mentions").getByRole("option");
  await options.first().waitFor();
  assert.match(
    (await options.allTextContents()).join("\n"),
    /^\/reviewProject · House rules\n\/builtin:reviewBuilt-in · /,
  );
  await pick("review");
  assert.equal(await page.getByText(/Read-only tools/).count(), 0);
  await input.pressSequentially("x");
  // The file changes after the choice, so the draft stays for a fresh one.
  await template("review", "Theirs $1.");
  allowApiFailure(page, "prompt", 409);
  await input.press("Enter");
  await page.getByText("This command changed since you chose it").waitFor();
  assert.equal(await input.inputValue(), "/review x");
  assert.match(posts[0].command, /^project:review:/);
  assert.equal(posts[0].purpose, undefined);
  await pick("builtin:review");
  assert.equal(await input.inputValue(), "/builtin:review ");
  await page
    .locator("#composeNote", { hasText: "Review · HEAD to working tree" })
    .waitFor();
  // Typing another name drops the choice.
  await input.fill("/debug typed");
  await input.press("Enter");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(posts.length, 2);
  assert.equal(posts[1].command, undefined);
});

test("search lists each command with its source, drafts it and keeps other work", async (t) => {
  const { page, input, palette, posts } = await workflowPage(t);
  const row = (name) =>
    page.locator("#results").getByRole("option", { name: "/" + name });
  await palette("/");
  await row("init").waitFor();
  assert.equal(await page.locator("#results").getByRole("option").count(), 4);
  assert.match(
    await row("debug").textContent(),
    /Built-in · Reproduce a problem/,
  );
  await row("init").click();
  await page.getByText(/^Inspect · Read-only tools/).waitFor();
  assert.equal(await input.inputValue(), "/init ");
  assert.ok(await input.evaluate((el) => el === document.activeElement));
  await palette("/test");
  await row("test").click();
  await page.getByText("Send or clear the current draft").waitFor();
  assert.equal(await input.inputValue(), "/init ");
  assert.equal(posts.length, 0);
});

test("a restored draft keeps its chosen command", async (t) => {
  const { page, input, pick, posts } = await workflowPage(t);
  await restoreText(page);
  await pick("debug");
  await input.pressSequentially("it");
  await page.reload();
  await page.waitForFunction(
    () => document.querySelector("#prompt").value === "/debug it",
  );
  await input.press("Enter");
  await page.locator(".entry.assistant").waitFor();
  assert.match(posts[0].command, /^builtin:debug:/);
});

test("an older server without command identities gets the old request", async (t) => {
  const { page, input, posts } = await workflowPage(t);
  await page.route("**/api", async (route) => {
    if (route.request().postDataJSON().op !== "suggestions")
      return route.fallback();
    return route.fulfill({
      json: [{ name: "survey", kind: "template", description: "", path: "p" }],
    });
  });
  await input.fill("/sur");
  await page.getByRole("option", { name: "/survey" }).click();
  await input.pressSequentially("x");
  await input.press("Enter");
  await page.locator(".entry.assistant").waitFor();
  assert.ok(!("command" in posts[0]) && !("purpose" in posts[0]));
});

test("review findings show a severity label and open their evidence as untrusted text", async (t) => {
  const report = [
    "- **High** `src/code.js:2` Loses the draft",
    "- **Medium** `src/code.js:90` Gone <img src=x onerror=alert(1)>",
    "- **High** `../secret:1` Outside",
    "- **High** `/etc/passwd:1` Absolute",
    "- **Critical** `src/code.js:1` Unknown label",
    "- **High** [`src/code.js:1`](https://example.org) Link",
    "",
    "Unresolved: the first finding.",
  ].join("\n");
  const { page, input, folder } = await workflowPage(t, {
    respond: () => ({ text: report }),
  });
  await mkdir(join(folder, "src"));
  await writeFile(
    join(folder, "src/code.js"),
    "first();\nsecond();\nthird();\n",
  );
  await input.fill("/review");
  await input.press("Escape");
  await input.press("Enter");
  const reply = page.locator(".entry.assistant");
  await reply.getByText("Unresolved: the first finding.").waitFor();
  assert.deepEqual(await reply.locator(".severity").allTextContents(), [
    "High",
    "Medium",
  ]);
  const links = reply.locator("button.evidence");
  assert.deepEqual(await links.allTextContents(), [
    "src/code.js:2",
    "src/code.js:90",
  ]);
  assert.equal(await reply.locator(".prose img, .prose [onerror]").count(), 0);
  await links.first().click();
  const files = page.locator("#panel");
  await files.locator("mark.evidenceLine").waitFor();
  assert.equal(
    await files.locator("mark.evidenceLine").textContent(),
    "second();",
  );
  assert.equal(
    await files.locator("pre").textContent(),
    "first();\nsecond();\nthird();\n",
  );
  await capture(page, "workflow-findings");
  await links.nth(1).click();
  await files.getByText(/Line 90 is past the end of this file/).waitFor();
  assert.ok(await btn(page, "Send").count());
});
