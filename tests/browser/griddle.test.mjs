import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { btn, newPage } from "./helpers.mjs";
import { griddle, open } from "./griddle-fixture.mjs";
import { check, capture } from "./griddle-visual.mjs";

const frames = [
  [320, 568],
  [390, 844],
  [820, 740],
  [1440, 900],
];
const wide = [
  [768, 1024],
  [1024, 768],
  [1280, 800],
  [1419, 819],
  [1420, 820],
  [1421, 821],
  [2560, 1440],
];

test("Griddle refuses unsafe captures before writing any artifact", async (t) => {
  const page = await newPage(t);
  const directory = await mkdtemp(join(tmpdir(), "griddle-safety-"));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const scene = { role: "owner", name: "safety", theme: "light" };
  for (const [control, value] of [
    ["input", "https://example.test/#login=synthetic"],
    ["input", "https://example.test/#invite=synthetic"],
    ["textarea", "a".repeat(64)],
    ["input", "/tmp/bloodwaffle-integration-example/project"],
  ]) {
    await page.setContent(`<${control}></${control}>`);
    await page.locator(control).evaluate((element, value) => {
      element.value = value;
    }, value);
    await assert.rejects(capture(page, scene, ["synthetic failure"]), {
      message: "Unsafe Griddle capture",
    });
    assert.deepEqual(await readdir(directory), []);
  }
});

test("Griddle rejects a missing audience, resized action, overflow and lost focus paint", async (t) => {
  const fixture = await griddle(t);
  const page = await open(t, fixture, fixture.mixed, "owner", {
    viewport: { width: 1440, height: 900 },
  });
  await btn(page, "Ask agent").waitFor();
  const scene = {
    role: "owner",
    name: "control",
    theme: "light",
    audience: "Ask agent",
    action: "Send",
  };
  await check(page, scene);
  for (const [css, expected] of [
    ["#audience { display:none !important }", /Ask agent/],
    ["#actions .primary { width:52px !important }", /Send size/],
    [":root { min-width: calc(100vw + 30px) }", /page overflow/],
    [
      "button:focus-visible { outline-color:transparent !important }",
      /focus paint/,
    ],
  ]) {
    const style = await page.addStyleTag({ content: css });
    await assert.rejects(check(page, scene), expected);
    await style.evaluate((el) => el.remove());
  }
});

test("Griddle populated scenes and role-specific destinations", async (t) => {
  const fixture = await griddle(t);
  for (const theme of ["light", "dark"]) {
    for (const touch of [false, true]) {
      const options = {
        colorScheme: theme,
        hasTouch: touch,
        viewport: { width: 1440, height: 900 },
      };
      const target = touch ? frames.slice(0, 2) : frames.slice(2);
      const page = await open(t, fixture, fixture.mixed, "owner", options);
      const scene = {
        role: "owner",
        name: "mixed",
        theme,
        audience: "Ask agent",
        action: "Send",
        touch,
      };
      const transcript = page.getByRole("log", { name: "Conversation" });
      await transcript
        .getByRole("region", { name: "JavaScript code" })
        .waitFor();
      assert.deepEqual(
        await transcript
          .locator("blockquote, ul, table, pre:visible")
          .evaluateAll((nodes) => nodes.map((el) => el.tagName)),
        ["BLOCKQUOTE", "UL", "TABLE", "PRE"],
      );
      await page
        .getByRole("combobox", { name: "Message" })
        .fill("Check the output");
      let transition;
      for (const [width, height] of touch ? target : [...target, ...wide]) {
        await page.setViewportSize({ width, height });
        await check(page, scene);
        if (width >= 1419) {
          const layout = await page.evaluate(() => {
            const transcript = document.querySelector("#transcript");
            const prose = document.querySelector(".prose");
            const prompt = document.querySelector("#prompt");
            return {
              bar: document.querySelector("#bar").getBoundingClientRect()
                .height,
              readingWidth: prose.getBoundingClientRect().width,
              proseHeight: prose.getBoundingClientRect().height,
              reserved: innerHeight - transcript.clientHeight,
              prose: getComputedStyle(prose).fontSize,
              prompt: getComputedStyle(prompt).fontSize,
            };
          });
          assert.equal(layout.bar, 48);
          assert.equal(layout.prose, "15px");
          assert.equal(layout.prompt, "15px");
          transition ??= layout;
          assert.deepEqual(
            layout,
            transition,
            "reading and composer geometry at " + width + "×" + height,
          );
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await btn(page, "Files").press("Enter");
      await btn(page, "Changes").press("Enter");
      const changes = page.locator("#panel[aria-label=Changes]");
      await changes.getByText("Staged · Unstaged").waitFor();
      assert.equal(
        await changes.getByRole("button", { name: /^Stage |^Commit/ }).count(),
        0,
      );
      assert.equal(
        await btn(page, "Changes").getAttribute("aria-current"),
        "true",
      );
      assert.deepEqual(
        await page
          .locator("#rail, #room, #panel")
          .evaluateAll((nodes) =>
            nodes.map((el) => Math.round(el.getBoundingClientRect().width)),
          ),
        [248, 667, 524],
      );
      for (const [width, height] of target) {
        await page.setViewportSize({ width, height });
        // WebKit can deliver the matchMedia change after setViewportSize.
        // Wait for the pane to own the narrow surface before sampling it.
        const compact = width < 1200;
        await page
          .locator(
            compact ? "#panes.overlay #panel" : "#panes:not(.overlay) #panel",
          )
          .waitFor();
        const panel = await changes.boundingBox();
        const expected = compact ? width : 524;
        const issues = [];
        if (panel?.width !== expected)
          issues.push(
            "Changes width expected " + expected + ", actual " + panel?.width,
          );
        if (
          (await page.locator("#room").evaluate((el) => el.inert)) !== compact
        )
          issues.push(
            "Conversation inert expected " + compact + ", actual " + !compact,
          );
        await capture(page, { ...scene, name: "changes" }, issues, { panel });
      }
      await btn(page, "Close panel").press("Enter");
      await changes.waitFor({ state: "hidden" });
      assert.equal(
        await page.locator("#prompt").inputValue(),
        "Check the output",
      );
      await page.close();

      const waiting = await open(
        t,
        fixture,
        fixture.decision,
        "owner",
        options,
      );
      const pending = waiting.getByRole("region", { name: "Pending review" });
      const review = btn(pending, "Review");
      await review.waitFor();
      await pending
        .locator("[role=timer]")
        .filter({ hasText: /\d+:\d\d left/ })
        .waitFor();
      assert.match(
        await pending.innerText(),
        /Run this command\?.*printf north/s,
      );
      for (const [width, height] of target) {
        await waiting.setViewportSize({ width, height });
        await check(waiting, {
          ...scene,
          name: "decision",
          audience: "Queue follow-up",
          action: "Queue text",
        });
      }
      await review.press("Enter");
      const dialog = waiting.getByRole("dialog", { name: "Run this command?" });
      await dialog
        .getByRole("region", { name: "Command" })
        .getByText("printf north")
        .waitFor();
      await waiting.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert(await review.evaluate((el) => el === document.activeElement));
      await waiting.close();

      const live = await open(t, fixture, fixture.working, "owner", options);
      await live
        .locator(".live .body")
        .getByText(/Preparing the release/)
        .waitFor();
      assert.equal(await live.locator(".live [role=timer]").count(), 1);
      assert.equal(
        await live.locator("#updates").getAttribute("role"),
        "status",
      );
      for (const [width, height] of target) {
        await live.setViewportSize({ width, height });
        await check(live, {
          ...scene,
          name: "working",
          audience: "Queue follow-up",
          action: "Queue text",
        });
      }
      await live.close();

      const peer = await open(
        t,
        fixture,
        fixture.request,
        "participant",
        options,
      );
      await btn(peer, "Message team").waitFor();
      assert.equal(
        await peer.getByText("Distribution", { exact: true }).count(),
        0,
      );
      assert.equal(await btn(peer, "Review request").count(), 0);
      assert.equal(await btn(peer, "Files").count(), 0);
      assert.equal(await btn(peer, "Stop agent").count(), 0);
      for (const [width, height] of target) {
        await peer.setViewportSize({ width, height });
        await check(peer, {
          ...scene,
          role: "participant",
          name: "request",
          audience: "Message team",
        });
      }
      await peer.close();
      const blank = await open(t, fixture, fixture.blank, "owner", options);
      await blank.getByRole("status").filter({ hasText: "Saved" }).waitFor();
      for (const [width, height] of target) {
        await blank.setViewportSize({ width, height });
        await capture(blank, { role: "owner", name: "blank", theme, touch });
      }
      await blank.goto(fixture.base + "/#" + fixture.checklist);
      const task = blank
        .frameLocator("#widget iframe")
        .getByRole("checkbox", { name: "Verify routes" });
      await task.waitFor();
      await task.focus();
      assert(await task.evaluate((el) => document.activeElement === el));
      for (const [width, height] of target) {
        await blank.setViewportSize({ width, height });
        await capture(blank, {
          role: "owner",
          name: "checklist",
          theme,
          touch,
        });
      }
      await blank.close();
    }
  }
});

test("Griddle keeps keyboard destinations and direct grants distinct", async (t) => {
  const fixture = await griddle(t);
  const options = { viewport: { width: 1440, height: 900 } };
  const page = await open(t, fixture, fixture.mixed, "owner", options);
  const needs = btn(page, "Needs you");
  await needs.waitFor();
  assert.equal(await needs.getAttribute("aria-description"), "2");
  await needs.press("Enter");
  const spaces = page.getByRole("navigation", { name: "Spaces" });
  const entry = btn(spaces, "Release · 1 request");
  await entry.waitFor();
  assert.match(await entry.getAttribute("aria-description"), /Distribution/);
  assert.match(
    await btn(spaces, "Tool approval · Release").getAttribute(
      "aria-description",
    ),
    /Design/,
  );
  await entry.press("Enter");
  await page.waitForURL(fixture.base + "/#" + fixture.request);
  const request = page
    .getByRole("log", { name: "Conversation" })
    .locator(".entry.request");
  await request.filter({ hasText: "Check distribution" }).waitFor();
  assert(await request.evaluate((el) => el === document.activeElement));
  const viewer = await open(t, fixture, fixture.request, "viewer", options);
  await btn(viewer, "Needs you").press("Enter");
  await viewer.getByText("No decisions waiting.").waitFor();
  assert.equal(
    await viewer.getByRole("combobox", { name: "Message" }).count(),
    0,
  );
  assert.equal(await btn(viewer, "Review request").count(), 0);
  const peer = await open(t, fixture, fixture.request, "participant", options);
  const audience = btn(peer, "Message team");
  await audience.press("Enter");
  const menu = peer.getByRole("menu");
  await btn(menu, "Request a run").waitFor();
  assert.equal(await btn(menu, "Ask agent").count(), 0);
  await peer.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert(await audience.evaluate((el) => el === document.activeElement));
  const field = peer.getByRole("combobox", { name: "Message" });
  await field.fill("North route is ready");
  await field.press("Enter");
  await peer
    .locator(".entry.message")
    .getByText("North route is ready")
    .waitFor();
  assert.equal(
    (await fixture.call("state", { id: fixture.request })).events.at(-1).kind,
    "message",
  );
  await fixture.call("grant", {
    id: fixture.request,
    subject: fixture.participant.id,
    role: 1,
  });
  await field.waitFor({ state: "hidden" });
  assert.equal(await btn(peer, "Send").count(), 0);
});

test("Griddle honours explicit appearance, forced colours and enlarged text", async (t) => {
  const fixture = await griddle(t);
  const page = await open(t, fixture, fixture.mixed, "owner", {
    viewport: { width: 1440, height: 900 },
  });
  const scene = {
    role: "owner",
    name: "explicit",
    audience: "Ask agent",
    action: "Send",
  };
  for (const theme of ["dark", "light"]) {
    await btn(page, "Settings").press("Enter");
    const appearance = page.getByRole("combobox", {
      name: "Appearance",
      exact: true,
    });
    await appearance.selectOption(theme);
    await page.emulateMedia({
      colorScheme: theme === "dark" ? "light" : "dark",
    });
    await page.keyboard.press("Escape");
    await appearance.waitFor({ state: "hidden" });
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    await check(page, { ...scene, theme });
  }
  await page.emulateMedia({ forcedColors: "active" });
  await page.setViewportSize({ width: 320, height: 568 });
  assert(
    await page.evaluate(() => matchMedia("(forced-colors: active)").matches),
  );
  await check(page, { ...scene, name: "forced", theme: "light", forced: true });
  await page.emulateMedia({ forcedColors: "none" });
  await page.addStyleTag({ content: ":root { font-size:200% }" });
  assert.equal(
    await page
      .locator("#prompt")
      .evaluate((el) => getComputedStyle(el).fontSize),
    "32px",
  );
  await check(page, { ...scene, name: "text", theme: "light", zoom: true });
});
