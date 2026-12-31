import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { repository, until } from "../fixture.mjs";
import {
  agent,
  browserName,
  btn,
  click,
  saveDocument,
  toolReview,
  allowApiFailure,
  newPage,
  capture,
  snap,
  ownerPage,
  readingPage,
  restoreText,
  browserToken,
  anotherDevice,
  apiResponse,
  prepareProjectChange,
} from "./helpers.mjs";

test("a streaming turn leaves another client's document intact without repeated rendering", async (t) => {
  let stream;
  const { base, api, call } = await agent(t, {
    onModel({ res }) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      stream = (content) =>
        res.write(
          "data: " +
            JSON.stringify({
              choices: [{ delta: { content }, finish_reason: null }],
            }) +
            "\n\n",
        );
      stream("Start");
    },
  });
  const guest = await api("", {
    op: "join",
    name: "Reader",
    token: (await call("invite", { id: 2, role: 1 })).token,
  });
  const text = "# Poll fixture\n\n" + "fixture-101 ".repeat(12000);
  await call("edit", { id: 3, version: 1, text });
  const page = await newPage(t, {});
  await page.addInitScript((token) => {
    localStorage.setItem("bloodwaffle.auth", token);
    window.documentRenders = 0;
    const { get, set } = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "innerHTML",
    );
    Object.defineProperty(HTMLTemplateElement.prototype, "innerHTML", {
      get,
      set(value) {
        if (value.includes("Poll fixture")) window.documentRenders++;
        set.call(this, value);
      },
    });
  }, guest.token);
  const responses = [];
  page.on("response", async (r) => {
    if (r.status() !== 200 || !r.url().endsWith("/api")) return;
    const request = r.request().postDataJSON();
    if (request.op !== "state" || request.id !== 3) return;
    const bytes = await r.body();
    responses.push({ bytes: bytes.length, state: JSON.parse(bytes) });
  });
  await page.goto(base + "/#3");
  const doc = page.locator("#document article");
  await doc.locator("h2").waitFor();
  assert.equal(await doc.locator("h2").textContent(), "Poll fixture");
  const { id } = await call("prompt", { id: 2, text: "Stream here" });
  await until(() => stream);
  await until(() => responses.length >= 2);
  for (const chunk of [" one", " two", " three"]) {
    const before = responses.length;
    stream(chunk);
    await until(async () =>
      (await call("state", { id })).live.partial.endsWith(chunk),
    );
    await until(() => responses.length > before);
  }
  const bytes = responses.slice(1, 5).reduce((total, r) => total + r.bytes, 0);
  const renders = await page.evaluate(() => window.documentRenders);
  t.diagnostic(
    "Four unrelated updates used " +
      bytes +
      " bytes, total document renders " +
      renders,
  );
  assert.equal(await doc.locator("h2").textContent(), "Poll fixture");
  assert(responses[1].state.rows.some((row) => row.id === id && row.running));
  assert(
    responses
      .slice(1, 5)
      .every((r) => r.state.unchangedContent && !r.state.html && !r.state.text),
  );
  assert.equal(renders, 1);
  await call("edit", { id: 3, version: 2, text: "# Replaced" });
  await doc.getByText("Replaced", { exact: true }).waitFor();
  await call("grant", { id: 2, subject: guest.id, role: 0 });
  await page.getByText("No spaces are shared", { exact: false }).waitFor();
  assert.equal(await page.locator("#document").textContent(), "");
  await call("abort", { id });
});

test("a run of reads keeps its evidence, selection and copy target as the next step arrives", async (t) => {
  const prompt = {
    id: 1,
    kind: "prompt",
    author: 1,
    name: "Alex",
    time: 1000,
    text: "Inspect each change.",
  };
  const read = (id) => ({
    id,
    kind: "tool",
    name: "read",
    author: 0,
    time: 1000 + id,
    detail: JSON.stringify({ path: "src/repeated.txt", offset: id }),
    text: "Result " + id + "\r\n  continued",
  });
  const events = [prompt, ...Array.from({ length: 20 }, (_, i) => read(i + 2))];
  const { page, update } = await readingPage(t, events);
  const group = page.locator("details.toolGroup");
  assert.equal(await group.count(), 1);
  assert.match(await group.locator(":scope > summary").innerText(), /20 reads/);
  assert.equal(await group.locator("details.tool").count(), 20);
  assert.ok(
    await group.evaluate(
      (el) =>
        !el.open && el.offsetHeight <= el.firstElementChild.offsetHeight + 1,
    ),
    "Only the summary occupies space while collapsed",
  );
  await group.locator(":scope > summary").press("Enter");
  const step = group.locator('[data-event="9"]');
  await step.locator("summary").press("Space");
  assert.match(await step.locator("summary").innerText(), /src\/repeated.txt/);
  const result = step.getByRole("region", { name: "Result", exact: true });
  assert.equal(await result.textContent(), events[8].text);
  const button = btn(step, "Copy result");
  await button.evaluate((b) => {
    b.focus();
    const text = b
      .closest("details")
      .querySelector('[aria-label="Result"]').firstChild;
    const r = document.createRange();
    r.setStart(text, 0);
    r.setEnd(text, 8);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  });
  await update({ events: [...events, read(22)] });
  assert.match(await group.locator(":scope > summary").innerText(), /21 reads/);
  assert.ok(await result.isVisible());
  assert.equal(
    await page.evaluate(() => getSelection().toString()),
    "Result 9",
  );
  assert.ok(await button.evaluate((b) => document.activeElement === b));
  await button.press("Enter");
  await page.waitForFunction((text) => window.copied === text, events[8].text);
  await update({ events: events.slice(9) });
  assert.equal(await group.count(), 0, "No turn start in the retained history");
  assert.equal(await page.locator("details.tool:visible").count(), 12);
  await update({ events: [prompt, read(2)] });
  const first = page.locator('details[data-event="2"]');
  await first.locator("summary").press("Enter");
  await btn(first, "Copy inputs").focus();
  await update({ events: [prompt, read(2), read(3)] });
  assert.ok(await group.evaluate((el) => el.open));
  assert.ok(
    await btn(first, "Copy inputs").evaluate(
      (el) => el === document.activeElement,
    ),
  );
  await update({
    events: [prompt, { ...read(2), detail: "", text: "" }],
    work: false,
  });
  assert.doesNotMatch(
    await page.locator("#transcript").textContent(),
    /repeated\.txt|Result 2/,
  );
  assert.equal(await first.getByRole("button").count(), 0);
});

test("technical replies keep table alignment and exact code while only the chosen block wraps", async (t) => {
  const source =
    '\n{\n\t"label": "λ <svg onload=alert(1)>",  \n  "index": 12, "ok": true,\n  "long": "' +
    "a".repeat(500) +
    '"\n}\n';
  const literal = '  <iframe src="/not-a-frame"></iframe>\n\tα & β';
  const reply = [
    "Check `one`.",
    "| Left | Middle | Right | Extra | More | Last |\n|:--|:--:|--:|---|---|---|\n| `a|b` | | 四 | x | y | z |",
    "```json\n" + source + "\n```",
    "```not-a-language\n" + literal + "\n```",
  ].join("\n\n");
  const { page, update, original } = await readingPage(t, undefined, reply);
  await page.setViewportSize({ width: 320, height: 568 });
  const body = page.locator(".assistant .prose");
  const fences = body.locator(".fence");
  assert.equal(await fences.count(), 2);
  const a = fences.first(),
    b = fences.last();
  const code = a.getByRole("region", { name: "JSON code" });
  assert.equal(await code.textContent(), source);
  assert.ok((await code.locator("span").count()) > 0);
  assert.equal(
    await b.getByRole("region", { name: "Plain text code" }).textContent(),
    literal,
  );
  assert.equal(await b.locator("pre span,iframe").count(), 0);
  assert.equal(await code.locator("svg").count(), 0);
  const table = body.getByRole("region", { name: "Table" });
  assert.deepEqual(
    await table
      .getByRole("columnheader")
      .evaluateAll((cells) =>
        cells.slice(0, 3).map((c) => getComputedStyle(c).textAlign),
      ),
    ["left", "center", "right"],
  );
  assert.deepEqual(
    (await table.getByRole("cell").allTextContents()).slice(0, 3),
    ["a|b", "", "四"],
  );
  for (const block of [code, table]) {
    assert.equal(await block.getAttribute("tabindex"), "0");
    assert.ok(
      await block.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
        return (
          el.scrollLeft > 0 &&
          el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
        );
      }),
    );
  }
  await btn(a, "Wrap").press("Enter");
  await update({
    events: [
      ...original.events,
      {
        id: original.events.at(-1).id + 1,
        kind: "message",
        author: 2,
        name: "Jamie",
        time: 1000,
        text: "One more thing.",
      },
    ],
  });
  assert.equal(await btn(a, "Wrap").getAttribute("aria-pressed"), "true");
  assert.equal(await btn(b, "Wrap").getAttribute("aria-pressed"), "false");
  assert.ok(await code.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await btn(a, "Copy code").press("Enter");
  await page.waitForFunction((text) => window.copied === text, source);
  await page.addStyleTag({ content: ":root {font-size:200%}" });
  assert.ok(
    await page
      .locator("#transcript")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  assert.equal(
    await table
      .getByRole("cell")
      .nth(2)
      .evaluate((el) => getComputedStyle(el).textAlign),
    "right",
  );
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("Denied");
    };
  });
  const copy = btn(a, "Copy code");
  await copy.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/clipboard/i).waitFor();
  const text = dialog.getByRole("textbox");
  assert.equal(await text.inputValue(), source);
  assert.ok(
    await text.evaluate(
      (el) =>
        el.readOnly &&
        el.selectionStart === 0 &&
        el.selectionEnd === el.value.length,
    ),
  );
  await page.keyboard.press("Escape");
  assert.ok(await copy.evaluate((el) => document.activeElement === el));
});

test("unparsed code stays literal and a CRLF source copies without its fences", async (t) => {
  const source = '\t{"name":\r\n   "<img src=x>"}\r\n  // incomplete JSON';
  const { page } = await readingPage(
    t,
    undefined,
    "~~~json\r\n" + source + "\r\n~~~",
  );
  const block = page.locator(".assistant .fence");
  assert.equal(await block.locator("pre span,pre img").count(), 0);
  assert.equal(
    await block.locator("code").textContent(),
    source.replaceAll("\r\n", "\n"),
  );
  const message = page.locator(".assistant [data-act=copy-event]");
  await message.focus();
  await page.keyboard.press("ArrowRight");
  assert.ok(
    await btn(block, "Wrap").evaluate((el) => document.activeElement === el),
  );
  await page.keyboard.press("ArrowRight");
  assert.ok(
    await btn(block, "Copy code").evaluate(
      (el) => document.activeElement === el,
    ),
  );
  await page.keyboard.press("Enter");
  await page.waitForFunction((text) => window.copied === text, source);
});

test("twenty live updates keep the selected result and reading position until Latest", async (t) => {
  const prompt = (id, text) => ({
    id,
    time: 1000,
    kind: "prompt",
    name: "Alex",
    author: 1,
    text,
  });
  const read = (id) => ({
    id,
    time: 1010,
    kind: "tool",
    author: 0,
    name: "read",
    detail: '{"path":"sample.txt"}',
    text: "Selected evidence\nMore lines\nKeep the original.",
  });
  const long =
    "Original request\n" +
    "Check this example and the example above.\n".repeat(34);
  const events = [
    prompt(1, long),
    read(2),
    read(3),
    prompt(4, "What remains?"),
    read(5),
    read(6),
  ];
  const { page, original, update } = await readingPage(t, events);
  const logs = page.locator("#transcript");
  const sessionRows = original.rows.map((row) =>
    row.id === original.selected ? { ...row, running: true } : row,
  );
  const partial =
    "```html\n<img src=x onerror=alert(1)>\n[unfinished](javascript:unfinished\n";
  const live = (tail) => ({
    ...original.live,
    partial: partial + tail,
    turn: "synthetic:1",
  });
  const bottom = () =>
    logs.evaluate(
      (el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 2,
    );
  await update({ rows: sessionRows, live: live("Line\n".repeat(60)) });
  assert.ok(await bottom());
  const output = logs.locator(".live .body");
  assert.match(await output.innerText(), /unfinished/);
  assert.equal(await output.locator("a,img,iframe").count(), 0);
  assert.equal(await logs.locator(".live [role=timer]").count(), 1);
  const previous = btn(page, "Previous prompt"),
    next = btn(page, "Next prompt");
  await previous.press("Enter");
  const location = () =>
    page.evaluate(() => document.activeElement.dataset.event);
  assert.equal(await location(), "4");
  await previous.press("Enter");
  assert.equal(await location(), "1");
  const first = logs.locator('[data-event="1"]');
  assert.ok(await first.locator(".body").isVisible());
  assert.equal(await first.locator(".body").textContent(), long);
  await btn(first, "Collapse prompt").press("Enter");
  assert.equal(await first.locator(".body").isVisible(), false);
  await btn(first, "Copy message").press("Enter");
  await page.waitForFunction((text) => window.copied === text, long);
  await btn(first, "Show full prompt").press("Enter");
  assert.equal(await first.locator(".body").textContent(), long);
  await next.press("Enter");
  assert.equal(await location(), "4");
  const step = logs.locator('[data-event="2"]');
  await logs.locator(".toolGroup > summary").first().press("Enter");
  await step.locator("summary").press("Enter");
  const target = step.getByRole("region", { name: "Result" });
  const offset = () =>
    target.evaluate(
      (el) =>
        el.getBoundingClientRect().top -
        document.querySelector("#transcript").getBoundingClientRect().top,
    );
  await target.evaluate((el) => {
    el.focus({ preventScroll: true });
    const range = document.createRange();
    range.setStart(el.firstChild, 0);
    range.setEnd(el.firstChild, 17);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    el.scrollIntoView({ block: "center" });
  });
  const start = await offset();
  for (let i = 1; i <= 20; i++) {
    if (i === 10)
      events.push({
        id: 7,
        kind: "message",
        author: 2,
        name: "Jamie",
        time: 2000,
        text: "Checked locally.",
      });
    await update({ events, live: live("Line\n".repeat(60 + i)) });
    assert.ok(Math.abs((await offset()) - start) <= 1);
    assert.ok(await step.evaluate((el) => el.open && el.parentElement.open));
    assert.equal(
      await page.evaluate(() => getSelection().toString()),
      "Selected evidence",
    );
  }
  await logs.getByText("Checked locally.").waitFor();
  await btn(page, "Latest").press("Enter");
  assert.ok(await bottom());
  assert.ok(await logs.evaluate((el) => document.activeElement === el));
  await update({ live: live("Line\n".repeat(180)) });
  assert.ok(await bottom());
  await logs.evaluate((el) => (el.scrollTop -= 32));
  await update({ live: live("Line\n".repeat(184)) });
  assert.ok(
    !(await bottom()),
    "even a short deliberate scroll pauses following",
  );
  await btn(page, "Latest").press("Enter");
  await update({
    rows: original.rows,
    live: original.live,
    events: [
      ...events,
      {
        id: 8,
        time: 3000,
        kind: "assistant",
        name: "Bloodwaffle",
        author: 0,
        text: "[Interrupted response]\n\n" + partial,
        detail:
          "<p>[Interrupted response]</p><pre><code>&lt;img src=x onerror=alert(1)&gt;\n[unfinished](javascript:unfinished</code></pre>",
      },
      {
        id: 9,
        time: 3001,
        kind: "notice",
        name: "Bloodwaffle",
        author: 0,
        text: "Stopped.",
      },
    ],
  });
  assert.ok(await bottom());
  assert.equal(await logs.getByRole("timer").count(), 0);
  assert.equal((await logs.innerText()).match(/<img src=x/g)?.length, 1);
  assert.equal(await logs.locator("a,img[src=x]").count(), 0);
});

test("provider faults use a scoped action and only disclose the HTTP status", async (t) => {
  const { page, original, update } = await readingPage(t);
  const event = {
    ...original.events.at(-1),
    kind: "error",
    text: "Model provider returned HTTP 401. private-provider-sentinel",
    detail: "",
  };
  await update({ events: [event] });
  const warning = page.locator("#warning");
  await btn(warning, "Providers").waitFor();
  await warning.getByText("Technical details").click();
  assert.match(await warning.innerText(), /HTTP 401/);
  assert.equal(await btn(warning, "Retry connection").count(), 0);
  await update({
    events: [
      event,
      { ...event, id: event.id + 1, kind: "message", text: "A team update" },
    ],
  });
  await btn(warning, "Providers").waitFor();
  assert.doesNotMatch(
    await page.locator("body").textContent(),
    /private-provider-sentinel/,
  );
  await update({ events: original.events });
  await warning.waitFor({ state: "hidden" });
});

test("a quiet turn explains only the observed delay once and stops timing on completion", async (t) => {
  const { page, original, update } = await readingPage(t);
  await page.clock.install();
  const running = original.rows.map((row) =>
    row.id === original.selected ? { ...row, running: true } : row,
  );
  await update({ rows: running, live: { ...original.live, turn: "quiet" } });
  const timer = page.getByRole("timer");
  assert.equal(await timer.getAttribute("aria-live"), "off");
  await page.evaluate(() => {
    window.changes = [];
    const updates = document.getElementById("updates");
    new MutationObserver(() =>
      window.changes.push(updates.textContent),
    ).observe(updates, { subtree: true, childList: true });
  });
  await page.clock.fastForward(11000);
  await page.locator(".liveStep").filter({ hasText: "No reply yet" }).waitFor();
  assert.match(await timer.innerText(), /0:1\d in view/);
  await page.clock.fastForward(4000);
  assert.deepEqual(await page.evaluate(() => window.changes), ["No reply yet"]);
  await update({
    live: {
      ...original.live,
      turn: "quiet",
      model: "local/test",
      waitingForModel: true,
    },
  });
  assert.equal(
    await page.locator(".liveStep").textContent(),
    "Waiting for local/test",
  );
  await update({ live: { ...original.live, turn: "quiet", tool: "read" } });
  assert.equal(await page.locator(".liveStep").textContent(), "Reading a file");
  assert.equal(await btn(page, "Stop agent").count(), 1);
  await update({ rows: original.rows, live: original.live });
  const last = await page.locator(".live [role=timer]").textContent();
  await page.clock.fastForward(4000);
  assert.equal(await timer.count(), 0);
  assert.equal(await page.locator(".live [role=timer]").textContent(), last);
});

test("the prompt reflows without losing text or selection as review changes its width", async (t) => {
  const { page } = await ownerPage(t);
  await page.setViewportSize({ width: 1280, height: 800 });
  const field = page.locator("#prompt");
  const text = "Compare these notes. ".repeat(18);
  await field.fill(text);
  await field.evaluate((el) => el.setSelectionRange(8, 19));
  const read = () =>
    field.evaluate(async (el) => {
      await new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
      );
      return {
        text: el.value,
        start: el.selectionStart,
        end: el.selectionEnd,
        height: el.clientHeight,
      };
    });
  const wide = await read();
  await click(page, "Files");
  await btn(page, "Upload here").waitFor();
  const narrow = await read();
  assert.ok(
    narrow.height > wide.height,
    "the draft grows when the review pane opens",
  );
  await click(page, "Close panel");
  await page.locator("#panel").waitFor({ state: "hidden" });
  assert.deepEqual(await read(), {
    text,
    start: 8,
    end: 19,
    height: wide.height,
  });
});

test("a shrinking transcript reveals Latest without a second resize in the same frame", async (t) => {
  const { page } = await ownerPage(t);
  const position = await page.evaluate(async () => {
    const { setupReader } = await import("/reading.js");
    const room = document.createElement("section");
    room.style.cssText =
      "position:fixed;inset:0 auto auto 0;height:300px;width:340px;display:flex;flex-direction:column";
    room.innerHTML =
      '<div style="overflow:auto;flex:1"><div><p style="height:600px">Earlier</p></div></div>' +
      "<nav hidden><button>Previous</button><button>Next</button><button>Latest</button></nav>";
    document.body.append(room);
    const [transcript, navigation] = room.children;
    const reader = setupReader(transcript, navigation);
    reader.rendered(undefined, true);
    const frame = () => new Promise(requestAnimationFrame);
    await frame();
    await frame();
    // A scroll and a new notice can land before the scroll event runs.
    transcript.scrollTop = 42;
    reader.capture();
    room.style.height = "260px";
    await frame();
    await frame();
    await frame();
    return [
      transcript.scrollTop,
      navigation.hidden,
      navigation.lastElementChild.hidden,
    ];
  });
  assert.deepEqual(position, [42, false, false]);
});

test("growth that the reader did not scroll past keeps following", async (t) => {
  const { page } = await ownerPage(t);
  const results = await page.evaluate(async () => {
    const { setupReader } = await import("/reading.js");
    const room = document.createElement("section");
    room.style.cssText =
      "position:fixed;inset:0 auto auto 0;height:300px;width:340px;display:flex;flex-direction:column";
    room.innerHTML =
      '<div style="overflow:auto;flex:1;overflow-anchor:none"><div><p style="height:600px">Earlier</p></div></div>' +
      "<nav hidden><button>Previous</button><button>Next</button><button>Latest</button></nav>";
    document.body.append(room);
    const [transcript, navigation] = room.children;
    const reader = setupReader(transcript, navigation);
    reader.rendered(undefined, true);
    const frame = () => new Promise(requestAnimationFrame);
    await frame();
    await frame();
    const grow = () =>
      (transcript.firstElementChild.firstElementChild.style.height =
        transcript.scrollHeight + 4 + "px");
    const gap = () =>
      transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight;
    const results = [];
    // The scroll event for our own alignment can arrive after more text.
    reader.toLatest();
    grow();
    transcript.dispatchEvent(new Event("scroll"));
    reader.restore(reader.capture());
    results.push(gap());
    // So can a render, with no scroll event at all.
    grow();
    reader.restore(reader.capture());
    results.push(gap());
    return results;
  });
  assert.deepEqual(results, [0, 0]);
});

test("measuring a longer draft does not stop the transcript following", async (t) => {
  const { page, original, update } = await readingPage(t);
  const rows = original.rows.map((row) =>
    row.id === original.selected ? { ...row, running: true } : row,
  );
  const live = (lines) => ({
    ...original.live,
    partial: "Line\n".repeat(lines),
    turn: "synthetic:draft",
  });
  const gap = () =>
    page
      .locator("#transcript")
      .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await update({ rows, live: live(60) });
  const prompt = page.locator("#prompt");
  await prompt.fill("One\nTwo\nThree\nFour\nFive");
  assert.ok((await gap()) <= 2);
  await prompt.press("x");
  await update({ live: live(90) });
  assert.ok((await gap()) <= 2);
});

test("streaming keeps selected text, focus, open progress and the reader's scroll position", async (t) => {
  const { page, folder } = await ownerPage(t, {
    respond: () => ({
      calls: [
        {
          name: "bash",
          args: {
            command:
              "echo phase1; while test ! -f next; do sleep 0.05; done; echo phase2; while test ! -f finish; do sleep 0.05; done; echo phase3; sleep 20",
          },
        },
      ],
    }),
  });
  await page
    .locator("#prompt")
    .fill("Keep this selected\n" + "Context\n".repeat(60));
  await click(page, "Send");
  await toolReview(page, "Run this command?").click();
  await click(page, "Allow once");
  const summary = page.locator("#transcript summary", { hasText: "Progress" });
  // The pre-command project scan can briefly show its own Progress panel.
  // Wait for the shell's first line before expanding the stream under test.
  const firstLine = page
    .locator("#transcript pre")
    .filter({ hasText: /^phase1\s*$/ });
  await firstLine.waitFor({ state: "attached" });
  await summary.click();
  await firstLine.waitFor({ state: "visible" });
  await summary.evaluate((s) => {
    s.focus();
    const body = document.querySelector(".entry.prompt .body");
    const range = document.createRange();
    range.setStart(body.firstChild, 0);
    range.setEnd(body.firstChild, 18);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.querySelector("#transcript").scrollTop = 0;
  });
  for (const [name, phase] of [
    ["next", "phase2"],
    ["finish", "phase3"],
  ]) {
    await writeFile(join(folder, name), "");
    await page
      .locator("#transcript pre")
      .filter({ hasText: phase })
      .waitFor({ state: "attached" });
    assert.deepEqual(
      await summary.evaluate((s) => [
        getSelection().toString(),
        document.activeElement === s,
        s.parentNode.open,
        document.querySelector("#transcript").scrollTop,
      ]),
      ["Keep this selected", true, true, 0],
    );
    // A narrower layout must not snap a reader back to the stream.
    if (name === "next")
      await page.setViewportSize({ width: 360, height: 690 });
  }
  await click(page, "Stop agent");
});

test("Files distinguishes complete and truncated directory listings", async (t) => {
  const { page, folder } = await ownerPage(t);
  await mkdir(join(folder, "directory"));
  for (let i = 0; i < 5000; i += 100)
    await Promise.all(
      Array.from({ length: 100 }, (_, n) =>
        writeFile(join(folder, "directory", "file" + (i + n)), ""),
      ),
    );
  await click(page, "Files");
  await click(page, "directory");
  const entries = page.locator('#panel [data-act="path"]');
  await entries.nth(4999).waitFor({ state: "attached" });
  const notice = page.locator("#panel").getByRole("status");
  assert.equal(await notice.count(), 0);
  await mkdir(join(folder, "directory", "one more"));
  await page.locator('#panel [data-act="reload-panel"]').click();
  await notice.waitFor();
  assert.match(await notice.innerText(), /only the first 5,000/);
  assert.equal(await entries.count(), 5000);
});

test("an opted-in request retains its audience when machine access changes before reload", async (t) => {
  const { page, api, base, requests } = await ownerPage(t);
  const owner = await browserToken(page);
  const { id } = await api(owner, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Request drafts",
  });
  const invite = await api(owner, { op: "invite", id, role: 2 });
  const guest = await api("", {
    op: "join",
    token: invite.token,
    name: "Team",
  });
  const peer = await anotherDevice(t, page, base + "/#" + id, guest.token);
  await restoreText(peer);
  await peer.locator("#prompt").fill("Ask for help");
  await click(peer, "Message team");
  await click(peer, "Request a run");
  assert.match(
    await peer.evaluate(() => sessionStorage.getItem("bloodwaffle.tabDrafts")),
    /request/,
  );
  await api(owner, { op: "work", subject: guest.id, flag: true });
  await peer.reload();
  await btn(peer, "Request a run").waitFor();
  const sent = apiResponse(peer, "request");
  await click(peer, "Send");
  assert.equal((await sent).request().postDataJSON().text, "Ask for help");
  await peer.locator(".entry.request").waitFor();
  assert.equal(requests.length, 0);
});

test("editor review leaves the draft and Changes panel open and separates recorded writes from the checkout", async (t) => {
  const { page, folder, api } = await ownerPage(t);
  const token = await browserToken(page);
  await repository(folder);
  await api(token, {
    op: "coding",
    id: 2,
    coding: { own: true, confirm: true },
  });
  await click(page, "Welcome");
  await click(page, "Edit");
  const editor = page.locator("#editor");
  await editor.fill("Keep these unsaved notes");
  await click(page, "Files");
  await click(page, "Changes");
  await page.locator('[data-act="patch"][data-id="note.txt"]').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const { id } = await api(token, { op: "prompt", id: 2, text: "write test" });
  const pending = btn(page, "Review waiting tool");
  await pending.waitFor();
  await capture(page, "pending-in-editor");
  await writeFile(join(folder, "external.txt"), "Someone else");
  await pending.click();
  const review = page.getByRole("dialog");
  await review.getByText("proof.txt", { exact: true }).waitFor();
  await review.getByText(/\d+:\d\d left/).waitFor();
  await page.keyboard.press("Escape");
  await pending.click();
  const decision = apiResponse(page, "dialog");
  await click(review, "Allow once");
  const sent = (await decision).request().postDataJSON();
  assert.equal(sent.id, id);
  assert.ok(sent.token && sent.name && sent.flag);
  await pending.waitFor({ state: "detached" });
  await page.locator('[data-act="patch"][data-id="note.txt"]').waitFor();
  assert.equal(await editor.inputValue(), "Keep these unsaved notes");
  assert.ok(page.url().endsWith("#3"));
  await click(page, "Close panel");
  await saveDocument(page);
  await page
    .locator("#document article")
    .getByText("Keep these unsaved notes")
    .waitFor();
  await click(page, "Show sidebar");
  await click(page, "write test");
  await click(page, "Review project changes");
  const panel = page.locator("#panel");
  await panel.getByText("Current project changes", { exact: true }).waitFor();
  const recorded = panel.locator("[data-run-files]");
  await recorded.waitFor();
  await capture(page, "project-after-turn");
  assert.match(await recorded.innerText(), /proof\.txt/);
  assert.doesNotMatch(await recorded.innerText(), /note\.txt|external\.txt/);
  assert.match(await panel.innerText(), /earlier work and edits by others/);
  for (const name of ["proof.txt", "note.txt", "external.txt"])
    await panel.locator('[data-act="patch"][data-id="' + name + '"]').waitFor();
  await panel.locator('[data-act="patch"][data-id="external.txt"]').click();
  await panel.locator(".added").filter({ hasText: "+Someone else" }).waitFor();
});

test("membership changes preserve keyboard focus, scroll and pending group text and lock other controls", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const guest = await api("", {
    op: "join",
    name: "Member",
    token: (await api(token, { op: "invite", id: 2, role: 1 })).token,
  });
  const first = await api(token, { op: "group", name: "First" });
  const second = await api(token, { op: "group", name: "Second" });
  await page.setViewportSize({ width: 900, height: 480 });
  await btn(page, "Show sidebar").press("Enter");
  await click(page, "Settings");
  await click(page, "People and groups");
  const name = page.getByLabel("New group");
  await name.fill("Later");
  const picker = page.getByLabel("Manage group");
  await picker.selectOption(String(second.id));
  await btn(page, "Remove group").press("Enter");
  await click(page, "Cancel");
  await btn(page, "Remove group").waitFor();
  assert.ok(
    await btn(page, "Remove group").evaluate(
      (el) => document.activeElement === el,
    ),
  );
  assert.equal(await picker.inputValue(), String(second.id));
  assert.equal(await name.inputValue(), "Later");
  const member = page.getByRole("checkbox", { name: "Member" });
  // Removing the empty group's action shortens the pane. Start with the
  // checkbox visible and room below it, away from the old scroll limit.
  await member.evaluate((el) => {
    el.scrollIntoView({ block: "end", behavior: "instant" });
    el.focus({ preventScroll: true });
  });
  const position = () =>
    member.evaluate((el) => {
      const pane = el.closest("section");
      const bounds = pane.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return {
        scroll: pane.scrollTop,
        visible: box.top >= bounds.top && box.bottom <= bounds.bottom,
      };
    });
  const before = await position();
  assert.ok(before.scroll > 0 && before.visible);
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  const changes = [];
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "member") {
      changes.push(body);
      await hold;
    }
    return route.continue();
  });
  try {
    const sent = page.waitForRequest(
      (r) => r.url().endsWith("/api") && r.postDataJSON().op === "member",
    );
    await member.press("Space");
    await sent;
    assert.ok(await picker.isDisabled());
    assert.ok(await btn(page, "Block").isDisabled());
    assert.ok(await btn(page, "Create group").isDisabled());
  } finally {
    release();
  }
  const limit = await page.evaluate(() => (4096).toLocaleString());
  await page.getByText("1 of " + limit + " memberships").waitFor();
  assert.deepEqual(await position(), before);
  assert.ok(await member.evaluate((el) => document.activeElement === el));
  assert.equal(await name.inputValue(), "Later");
  assert.equal(await picker.inputValue(), String(second.id));
  assert.equal(changes.length, 1);
  assert.ok(changes[0].token);
  const directory = await api(token, { op: "share", id: 1 });
  assert.deepEqual(
    directory.rows.find((row) => row.id === first.id).members,
    [],
  );
  assert.deepEqual(directory.rows.find((row) => row.id === second.id).members, [
    guest.id,
  ]);
});

test("document markdown retains ordered starts, task state and image descriptions without active content", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "document",
    name: "Checklist",
    text: "4. Four\n5. Five\n\n- [x] Done\n- [ ] More\n\n![Example image](https://example.invalid/ignore.png)\n\n[Bad](javascript:void)\n",
  });
  await click(page, "Checklist");
  const article = page.locator("#document article");
  await article.waitFor();
  const html = (await api(token, { op: "state", id })).html;
  assert.equal(await article.locator("ol").getAttribute("start"), "4", html);
  assert.match(await article.innerText(), /☑\s*Done/);
  assert.match(await article.innerText(), /☐\s*More/);
  assert.match(await article.innerText(), /Example image/);
  assert.equal(await article.locator("input,img,a[href],script").count(), 0);
});

test("Changes keeps metadata separate from repeated signs in a hunk", async (t) => {
  const { page, folder } = await ownerPage(t);
  const git = await repository(folder);
  await writeFile(join(folder, "note.txt"), "--- old\n");
  git("add", "note.txt");
  git(
    "-c",
    "user.email=test@example.org",
    "-c",
    "user.name=Test",
    "commit",
    "-qm",
    "Signs",
  );
  await writeFile(join(folder, "note.txt"), "+++ new\n");
  await click(page, "Files");
  await click(page, "Changes");
  await page.locator('[data-act="patch"][data-id="note.txt"]').click();
  await page.locator(".diff .hunk").waitFor();
  assert.deepEqual(await page.locator(".diff .removed").allTextContents(), [
    "---- old",
  ]);
  assert.deepEqual(await page.locator(".diff .added").allTextContents(), [
    "++++ new",
  ]);
  await page.getByText("Raw patch and metadata").click();
  const text = await page.locator(".diff").innerText();
  assert.match(text, /^--- .*note\.txt$/m);
  assert.match(text, /^\+\+\+ .*note\.txt$/m);
});

for (const stage of ["selection", "ticket"])
  test(
    "Changes requires a new action after a project switch during " + stage,
    async (t) => {
      const fixture = await ownerPage(t);
      const { page } = fixture;
      const { folder, other, change } = await prepareProjectChange(t, fixture);
      await repository(folder);
      await repository(other);
      const starts = [];
      let switchAtPoll = stage === "ticket";
      await page.route("**/api", async (route) => {
        const body = route.request().postDataJSON();
        if (body.op === "changes") {
          if (!body.token) starts.push(body.folder);
          else if (switchAtPoll) {
            switchAtPoll = false;
            await change();
          }
        }
        await route.continue();
      });
      await click(page, "Files");
      await btn(page, "Upload here").waitFor();
      if (stage === "selection") await change();
      allowApiFailure(page, "changes", 409);
      await click(page, "Changes");
      await page.locator("#panel").waitFor({ state: "hidden" });
      await page
        .locator("#toast")
        .filter({ hasText: /project/i })
        .waitFor();
      assert.deepEqual(starts, [folder]);
      await click(page, "Files");
      await click(page, "Changes");
      await page.locator('[data-act="patch"][data-id="note.txt"]').click();
      await page.locator(".added").filter({ hasText: "+Another" }).waitFor();
      assert.deepEqual(starts, [folder, other, other]);
    },
  );

test("Changes labels a partial patch and navigates to its tail and back", async (t) => {
  const { page, folder } = await ownerPage(t);
  await repository(folder);
  await writeFile(
    join(folder, "extra.txt"),
    "First paragraph\n" +
      ("é".repeat(155) + "\n").repeat(500) +
      "Last paragraph\n",
  );
  await click(page, "Files");
  await click(page, "Changes");
  await page.locator('[data-act="patch"][data-id="extra.txt"]').click();
  await page
    .getByText("More of this patch is available.", { exact: true })
    .waitFor();
  assert.match(await page.locator(".diff").innerText(), /First paragraph/);
  await click(page, "Next page");
  await page.locator(".added").filter({ hasText: "+Last paragraph" }).waitFor();
  await page
    .getByRole("button", { name: "New line 502 · +Last paragraph" })
    .waitFor();
  assert.equal(await btn(page, "Next page").isVisible(), false);
  await click(page, "Previous page");
  assert.match(await page.locator(".diff").innerText(), /First paragraph/);
});

test("incremental polls keep unchanged siblings, show renamed rows and update the open document", async (t) => {
  const { page, api } = await ownerPage(t);
  const token = await browserToken(page);
  await click(page, "Welcome");
  await btn(page, "Edit").waitFor();
  const [renamed] = await Promise.all([
    page.waitForResponse(async (response) => {
      if (
        !response.url().endsWith("/api") ||
        response.status() !== 200 ||
        response.request().postDataJSON().op !== "state"
      )
        return false;
      const body = await response.json();
      return body.rows.some(
        (row) => row.id === 2 && row.name === "Team workspace",
      );
    }),
    api(token, { op: "rename", id: 2, name: "Team workspace" }),
  ]);
  const body = await renamed.json();
  assert.equal(body.partialRows, true);
  assert.deepEqual(
    body.rows.map((row) => row.id),
    [2],
  );
  await btn(page, "Team workspace").waitFor();
  assert.ok(await btn(page, "Welcome").isVisible());
  await api(token, {
    op: "edit",
    id: 3,
    version: 1,
    text: "Arrived from another client",
  });
  await page
    .getByText("Arrived from another client", { exact: true })
    .waitFor();
  await btn(page, "Team workspace").waitFor();
});
