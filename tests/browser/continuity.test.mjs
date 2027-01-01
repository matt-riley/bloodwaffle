import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agent, btn, click, newPage, readingPage } from "./helpers.mjs";
import {
  CONSTRAINT,
  GOAL,
  answer,
  brief,
  messages,
  window as small,
} from "../continuity-fixture.mjs";

const usage = {
  inputKnown: true,
  inputTokens: 10,
  outputTokens: 1,
  contextWindow: 8192,
  outputLimit: 1024,
  estimatedInput: 7000,
  omitted: 0,
  shortened: 0,
};
const openUsage = async (page) => {
  await page.locator('#actions [data-act="model"]').click();
  await btn(page.getByRole("menu"), "localtest/test-model").waitFor();
};
const openContext = async (page) => {
  await openUsage(page);
  await page.getByRole("menuitem", { name: "Context shortened" }).click();
  await page.getByRole("heading", { name: "Context shortened" }).waitFor();
};
const row = (page, name) =>
  page.locator("#contextSources [role=listitem]").filter({ hasText: name });

test("a shortened request names its sources and returns to one without sending", async (t) => {
  const seen = [];
  const fixture = await agent(t, {
    blank: true,
    onModel({ body, res }) {
      seen.push(body);
      answer(res, body, { text: "Batter settles. ".repeat(220) });
    },
  });
  const { base, token, call, done, providerBase } = fixture;
  await call("add-provider", {
    name: "small",
    kind: "openai-completions",
    folder: providerBase,
    model: "coder",
    ...small,
  });
  let id = 2;
  let state;
  for (const text of [GOAL, CONSTRAINT, "One", "Two", "Three", "Four"]) {
    ({ id } = await call("prompt", { id, text }));
    state = await done(id);
  }
  // Record two older instructions as dropped, as the 64-source cap does.
  await fixture.stop();
  const path = join(fixture.dir, "site.json");
  const site = JSON.parse(await readFile(path, "utf8"));
  site.places.find((p) => p.id === id).task.dropped = 2;
  await writeFile(path, JSON.stringify(site));
  await fixture.start();
  await call("prompt", { id, text: "Five" });
  state = await done(id);
  assert.equal(state.usage.recall.dropped, 2);
  assert(brief(seen.at(-1)).includes(CONSTRAINT));
  const event = state.events.find((e) => e.text === CONSTRAINT).id;

  const page = await newPage(t);
  page.setDefaultTimeout(6500);
  await page.addInitScript(
    (token) => localStorage.setItem("bloodwaffle.auth", token),
    token,
  );
  await page.goto(base + "/#" + id);
  await page.locator('[data-event="' + event + '"]').waitFor();
  const openDialog = async () => {
    await page.locator('#actions [data-act="model"]').click();
    await page.getByRole("menuitem", { name: "Context shortened" }).click();
  };
  await openDialog();
  const source = row(page, CONSTRAINT);
  const text = await source.innerText();
  assert.match(text, /Instruction/);
  assert.match(text, /Included for the model/);
  const summary = await page.locator("#modal").innerText();
  assert.match(summary, /older messages/);
  assert.match(summary, /2 earlier instructions no longer tracked/);

  await click(source, "Open message");
  await page.locator("#modal").waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(() => document.activeElement.dataset.event),
    String(event),
  );

  const draft = "My unfinished note\nwith two lines";
  await page.locator("#prompt").fill(draft);
  await openDialog();
  await click(source, "Quote in draft");
  await page.locator("#modal").waitFor({ state: "hidden" });
  const value = await page.locator("#prompt").inputValue();
  assert(value.startsWith(draft + "\n\nQuoted from "), value);
  assert(value.includes(" · message " + event + " · "), value);
  assert(value.endsWith("\n> " + CONSTRAINT + "\n\n"), value);
  assert.equal(seen.length, 7, "Quoting sends nothing");
  assert.equal(
    (await call("state", { id })).events.length,
    state.events.length,
  );
  assert(!messages(seen.at(-1)).some((m) => m.text.includes("unfinished")));
});

test("missing, withdrawn and older source records are shown honestly", async (t) => {
  const { page, update, original } = await readingPage(t);
  const prompt = original.events.find((e) => e.kind === "prompt");
  const reply = original.events.find((e) => e.kind === "assistant");

  // No disclosure when nothing was left out.
  await update({ usage });
  await openUsage(page);
  assert.equal(await page.getByText("Context shortened").count(), 0);
  await page.keyboard.press("Escape");

  // An older server sends counts without any source record.
  await update({ usage: { ...usage, omitted: 3, shortened: 1 } });
  await openContext(page);
  assert.match(
    await page.locator("#modal").innerText(),
    /3 older messages omitted and 1 tool result shortened/,
  );
  assert.equal(await page.locator("#contextSources").count(), 0);
  await page.keyboard.press("Escape");

  const recall = {
    tokens: 90,
    unclear: true,
    dropped: 2,
    sources: [
      { event: prompt.id, kind: "correction", state: "omitted" },
      { event: 999, kind: "task", state: "unavailable" },
      { event: reply.id, kind: "constraint", state: "excluded" },
      { event: 998, kind: "later-kind", state: "later-state" },
      { event: 0, kind: "check", state: "included" },
    ],
  };
  await update({ usage: { ...usage, omitted: 3, recall } });
  await openContext(page);
  const text = await page.locator("#modal").innerText();
  assert.match(text, /start of this task is unclear/);
  assert.match(text, /2 earlier instructions no longer tracked/);
  assert.match(await row(page, "Correction").innerText(), /Did not fit/);
  const missing = row(page, "Task as first requested");
  assert.match(await missing.innerText(), /No longer stored/);
  assert.match(await missing.innerText(), /Original message unavailable/);
  assert.equal(await missing.getByRole("button").count(), 0);
  const unrecorded = row(page, "Failed check");
  assert.match(await unrecorded.innerText(), /No message records this/);
  assert.equal(await unrecorded.getByRole("button").count(), 0);
  const withdrawn = row(page, "Instruction");
  assert.match(await withdrawn.innerText(), /access change/);
  assert.equal(await btn(withdrawn, "Quote in draft").count(), 0);
  assert.match(await row(page, "Earlier message").innerText(), /Not included/);

  // The message disappears while its entry is still on screen.
  await page.locator("#prompt").evaluate((p) => (p.value = "Keep me"));
  await update({ events: original.events.filter((e) => e.id !== prompt.id) });
  await click(row(page, "Correction"), "Quote in draft");
  await page.getByText("This message is no longer available.").waitFor();
  assert.equal(await page.locator("#prompt").inputValue(), "Keep me");
});
