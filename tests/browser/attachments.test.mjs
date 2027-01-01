import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { until } from "../fixture.mjs";
import {
  agent,
  btn,
  click,
  saveDocument,
  allowApiFailure,
  snap,
  ownerPage,
  dropAttachment,
  restoreText,
  browserToken,
  anotherDevice,
  apiResponse,
  runningSession,
  readingPage,
} from "./helpers.mjs";

test("rapid document saves submit once and keep edits made during the save", async (t) => {
  const { page } = await ownerPage(t);
  await click(page, "Welcome");
  await click(page, "Edit");
  const editor = page.locator("#editor");
  const edits = [];
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op !== "edit") return route.continue();
    edits.push(body);
    const response = await route.fetch();
    if (edits.length === 1) await hold;
    await route.fulfill({ response });
  });
  await editor.fill("First version");
  try {
    await Promise.all([
      page.waitForRequest(
        (r) => r.url().endsWith("/api") && r.postDataJSON().op === "edit",
      ),
      page.keyboard.press("Control+s"),
    ]);
    await editor.fill("Second version");
    await page.keyboard.press("Meta+s");
    assert(await btn(page, "Save").isDisabled());
  } finally {
    release();
  }
  await page.waitForFunction(
    () => document.querySelector('[data-act="save-doc"]')?.disabled === false,
  );
  assert.equal(edits.length, 1);
  assert.equal(await editor.inputValue(), "Second version");
  assert.equal(await page.locator("#docState").textContent(), "Unsaved");
  await saveDocument(page);
  await page.getByText("Second version", { exact: true }).waitFor();
  assert.deepEqual(
    edits.map((e) => [e.version, e.text]),
    [
      [1, "First version"],
      [2, "Second version"],
    ],
  );
  assert.equal(await page.getByRole("dialog").count(), 0);
});

test("paste and drop expose attachment intent without changing a team draft", async (t) => {
  const { page, requests } = await ownerPage(t);
  const prompt = page.locator("#prompt");
  const status = page.locator("#attachmentStatus");
  const chips = page.locator("#attachment button");
  await prompt.fill("My draft");
  await prompt.evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File(["notes"], "notes.txt"));
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    );
  });
  await chips.first().waitFor();
  await status.getByText(/Attached notes.txt/).waitFor();
  await page.locator("#composer").evaluate((el) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array([0, 255])], "binary.dat"));
    el.dispatchEvent(
      new DragEvent("dragover", {
        bubbles: true,
        cancelable: true,
        dataTransfer,
      }),
    );
  });
  await status.getByText(/Drop to attach/).waitFor();
  await page.locator("#composer").evaluate((el) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array([0, 255])], "binary.dat"));
    el.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }),
    );
  });
  await status.getByText(/binary.dat.*UTF-8/).waitFor();
  assert.equal(await chips.count(), 1);
  await click(page, "Ask agent");
  await click(page, "Message team");
  await dropAttachment(page, "another.txt", 1);
  await status.getByText(/Choose Ask agent/).waitFor();
  await btn(page, "Message team").waitFor();
  assert.equal(await prompt.inputValue(), "My draft");
  assert.equal(requests.length, 0);
});

test("attachment sizes show exact bytes and never round up to a limit", async (t) => {
  const { page } = await readingPage(t, undefined, "Done.", {
    locale: "de-DE",
    viewport: { width: 320, height: 568 },
  });
  for (const [size, label] of [
    [0, "0 bytes"],
    [1, "1 byte"],
    [1024, "1 KiB · 1.024 bytes"],
    [262143, "255,9 KiB · 262.143 bytes"],
    [4194303, "3,9 MiB · 4.194.303 bytes"],
    [4194304, "4 MiB · 4.194.304 bytes"],
  ]) {
    const name = "report.png";
    await dropAttachment(page, name, size, size > 262144);
    const chip = page.locator("#attachment button");
    await chip.waitFor();
    assert.ok((await chip.innerText()).includes(label));
    await btn(page, "Remove " + name + " · " + label).press("Enter");
    await chip.waitFor({ state: "detached" });
  }
});

test("attachment totals below, at and above 4 MiB include reads still in flight", async (t) => {
  const { page } = await ownerPage(t);
  const total = 4 * 1024 * 1024;
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === "waiting.txt")
        await new Promise((resolve) => (window.finishRead = resolve));
      return read.call(this);
    };
  });
  const chips = page.locator("#attachment button");
  const send = await btn(page, "Send").elementHandle();
  await dropAttachment(page, "waiting.txt", 256 * 1024);
  await page.waitForFunction(() => !!window.finishRead);
  assert.ok(
    await send.evaluate((button) => button.isConnected && button.disabled),
  );
  await dropAttachment(page, "allowed.png", total - 256 * 1024 - 1, true);
  await chips.first().waitFor();
  await dropAttachment(page, "last.txt", 1);
  await chips.nth(1).waitFor();
  await dropAttachment(page, "excess.txt", 1);
  await page
    .getByText("Attachments exceed 4 MiB in total.", { exact: true })
    .waitFor();
  await page.evaluate(() => window.finishRead());
  await chips.nth(2).waitFor();
  assert.ok(
    await send.evaluate((button) => button.isConnected && !button.disabled),
  );
  assert.deepEqual(await chips.locator(".ellipsis").allTextContents(), [
    "allowed.png",
    "last.txt",
    "waiting.txt",
  ]);
});

test("Inspect attaches a project file without changing the audience", async (t) => {
  const { page, folder } = await ownerPage(t);
  await writeFile(join(folder, "note.txt"), "A project note");
  await click(page, "Ask agent");
  await click(
    page.getByRole("menu", { name: "Audience" }),
    "Inspect · Read-only",
  );
  await click(page, "Attach files");
  await click(page, "Browse project files");
  await click(page, "note.txt");
  await click(page, "Attach to prompt");
  await page.locator("#attachment button").waitFor();
  await page.locator("#prompt").fill("Read the note");
  const sent = apiResponse(page, "prompt");
  await click(page, "Send");
  const body = (await sent).request().postDataJSON();
  assert.equal(body.purpose, "inspect");
  assert.deepEqual(
    body.files.map((file) => file.path),
    ["note.txt"],
  );
});

test("attachment limit covers earlier selections and concurrent file reads", async (t) => {
  const { page, folder } = await ownerPage(t);
  await writeFile(join(folder, "project.png"), Buffer.alloc(1800 * 1024));
  const drop = (...files) =>
    page.locator("#composer").evaluate((composer, files) => {
      for (const [name, kib] of files) {
        const dataTransfer = new DataTransfer();
        const bytes = new Uint8Array(kib * 1024);
        bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
        dataTransfer.items.add(new File([bytes], name, { type: "image/png" }));
        composer.dispatchEvent(
          new DragEvent("drop", {
            bubbles: true,
            cancelable: true,
            dataTransfer,
          }),
        );
      }
    }, files);
  await drop(["first.png", 2560]);
  const chips = page.locator("#attachment button");
  await chips.first().waitFor();
  const error = page
    .locator("#attachmentStatus")
    .getByText("Attachments exceed 4 MiB in total.", {
      exact: true,
    });
  await click(page, "Files");
  await click(page, "project.png");
  await click(page, "Attach to prompt");
  await page
    .locator("#toast")
    .filter({ hasText: "Attachments exceed 4 MiB in total." })
    .waitFor();
  assert.equal(await chips.count(), 1);
  await click(page, "Close panel");
  await drop(["second.png", 2560]);
  await error.waitFor();
  assert.deepEqual(await chips.locator(".ellipsis").allTextContents(), [
    "first.png",
  ]);
  await drop(["fits.png", 1536]);
  await chips.nth(1).waitFor();
  await chips.first().click();
  await chips.first().click();
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === "third.png")
        await new Promise((resolve) => (window.finishRead = resolve));
      return read.call(this);
    };
  });
  await drop(["third.png", 2560], ["fourth.png", 2560]);
  await error.waitFor();
  await page.evaluate(() => window.finishRead());
  await chips.first().waitFor();
  assert.equal(await chips.count(), 1);
  assert.ok(await error.isVisible());
  assert.deepEqual(await chips.locator(".ellipsis").allTextContents(), [
    "third.png",
  ]);
  await chips.first().click();
  for (let i = 0; i < 8; i++) {
    await drop(["small" + i + ".png", 1]);
    await chips.nth(i).waitFor();
  }
  const prompt = page.locator("#prompt");
  await prompt.fill("@Wel");
  await page.getByRole("option", { name: /Welcome/ }).waitFor();
  assert.equal(await prompt.getAttribute("aria-controls"), "mentions");
  await page.keyboard.press("Enter");
  await page.getByText("Attach up to eight items.", { exact: true }).waitFor();
  assert.equal(await prompt.inputValue(), "@Wel");
  assert.equal(await chips.count(), 8);
});

test("provider form keeps a custom URL and checks the chosen model only after confirmation", async (t) => {
  const checks = [];
  const { page, providerBase, requests } = await ownerPage(t, {
    respond(body, _n, req) {
      checks.push({
        body,
        authorized:
          req.headers.authorization === "Bearer disposable-server-only",
      });
      return body.model === "reject" ? { status: 401 } : { text: "OK" };
    },
  });
  await click(page, "Settings");
  await click(page, "Providers");
  await click(page, "Add provider");
  await page.getByLabel("Provider name").fill("custom");
  const format = page.getByLabel("API format");
  const url = page.getByLabel("Base URL", { exact: true });
  await format.selectOption("anthropic-messages");
  assert.equal(await url.inputValue(), "https://api.anthropic.com");
  await url.fill(providerBase);
  await format.selectOption("openai-responses");
  assert.equal(await url.inputValue(), providerBase);
  await format.selectOption("anthropic-messages");
  await page.getByLabel("These models support thinking levels").check();
  await page.getByLabel("Thinking mode").selectOption("manual");
  await page.getByLabel("Apply token preset").selectOption("compact");
  assert.equal(await page.getByLabel("Context window").inputValue(), "8192");
  assert.equal(
    await page.getByLabel("Maximum output tokens").inputValue(),
    "2048",
  );
  await page.getByLabel("Context window").fill("16384");
  await format.selectOption("openai-responses");
  await format.selectOption("openai-completions");
  assert.equal(await url.inputValue(), providerBase);
  assert.equal(await page.getByLabel("Context window").inputValue(), "16384");
  assert(!(await page.getByLabel("Thinking mode").isVisible()));
  await page.getByLabel("Model IDs").fill("alias,reject");
  await page.getByLabel("API key or").fill("$BW_TEST_PROVIDER_KEY");
  await click(page, "Save provider");
  await page.getByText("Provider added").waitFor();
  await click(page, "Settings");
  await click(page, "Providers");
  await click(page, "Check connection");
  const dialog = page.getByRole("dialog");
  await dialog
    .getByText(providerBase + "/chat/completions", { exact: true })
    .waitFor();
  assert.match(await dialog.innerText(), /may charge/i);
  assert.match(await dialog.innerText(), /No workspace content/i);
  assert.equal(requests.length, 0);
  const picker = dialog.getByRole("combobox", { name: "Model", exact: true });
  await picker.selectOption("custom/reject");
  allowApiFailure(page, "check-provider", 400);
  await click(dialog, "Send check");
  await dialog
    .getByText(
      "The provider returned HTTP 401. Check the credentials and model ID.",
    )
    .waitFor();
  await picker.selectOption("custom/alias");
  await click(dialog, "Send check");
  await page.getByText("Connection verified").waitFor();
  assert.equal(checks.length, 2);
  assert.deepEqual(checks[1], {
    authorized: true,
    body: {
      model: "alias",
      stream: true,
      max_completion_tokens: 16,
      messages: [{ role: "user", content: "Reply OK." }],
    },
  });
});

test("the model picker explains an unavailable default and still offers working providers", async (t) => {
  const { page, dir } = await ownerPage(t);
  const path = join(dir, "models.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.defaultModel = "unavailable/test-model";
  config.providers.unavailable = {
    ...config.providers.localtest,
    apiKey: "$MISSING",
  };
  await writeFile(path, JSON.stringify(config));
  await page.locator('#actions [data-act="model"]').click();
  const warning = page.locator("#warning");
  await btn(warning, "Providers").waitFor();
  assert.match(await warning.innerText(), /unavailable.*environment/i);
  assert.doesNotMatch(await warning.textContent(), /MISSING/);
  const dialog = page.getByRole("menu");
  await btn(dialog, "localtest/test-model").waitFor();
  assert.match(await dialog.innerText(), /unavailable.*environment/i);
  assert.equal(await btn(dialog, "Default model").count(), 0);
  await click(dialog, "localtest/test-model");
  await page.locator("#prompt").fill("Ready");
  await click(page, "Send");
  await page.locator(".entry.assistant").waitFor();
});

test("usage keeps exact locale counts, reported zero and unknown limits distinct", async (t) => {
  const { page, update } = await readingPage(t, undefined, "Done.", {
    locale: "de-DE",
  });
  const menu = page.getByRole("menu");
  const usage = {
    inputKnown: true,
    inputTokens: 0,
    outputTokens: 1,
    contextWindow: 2_000_000,
    outputLimit: 32_768,
    estimatedInput: 123_456,
    omitted: 1,
    shortened: 2,
  };
  for (const [changes, expected] of [
    [
      {},
      [
        "Last request · 0 input tokens · 1 output token",
        "Estimated input · 123.456 tokens · Context window 2.000.000 tokens · Output limit 32.768 tokens · 1 older message omitted · 2 tool results shortened",
      ],
    ],
    [
      { inputKnown: false, outputLimit: 0 },
      [
        "Last request · unknown input tokens · 1 output token",
        "Output limit unknown",
      ],
    ],
  ]) {
    await update({ usage: { ...usage, ...changes } });
    await page.locator('#actions [data-act="model"]').click();
    await btn(menu, "localtest/test-model").waitFor();
    const text = await menu.innerText();
    for (const line of expected) assert.ok(text.includes(line), text);
    await page.keyboard.press("Escape");
  }
});

test("model picker distinguishes reported usage from the request budget", async (t) => {
  const { page } = await ownerPage(t, {
    onModel({ res, turn }) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (turn === 2)
        return res.end(
          'data: {"choices":[{"delta":{"content":"Uncounted."},"finish_reason":"stop"}]}\n\n',
        );
      res.end(
        'data: {"choices":[{"delta":{"content":"Checked."},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":220,"completion_tokens":11}}\n\n',
      );
    },
  });
  await page.locator("#prompt").fill("Count the tokens");
  await click(page, "Send");
  await page.locator(".entry.assistant").waitFor();
  await page.locator('#actions [data-act="model"]').click();
  const dialog = page.getByRole("menu");
  await btn(dialog, "localtest/test-model").waitFor();
  assert.match(await dialog.innerText(), /220 input.*11 output/i);
  assert.match(
    await dialog.innerText(),
    /Turn · 1 request · 220 input tokens · 11 output tokens/,
  );
  assert.match(await dialog.innerText(), /Estimated input · [1-9]/);
  await page.keyboard.press("Escape");
  await page.locator("#prompt").fill("No counts");
  await click(page, "Send");
  await page.getByText("Uncounted.", { exact: true }).waitFor();
  await page.locator('#actions [data-act="model"]').click();
  await btn(dialog, "localtest/test-model").waitFor();
  const usage = await dialog.innerText();
  assert.match(
    usage,
    /Last request · unknown input tokens · unknown output tokens/,
  );
  assert.match(
    usage,
    /Turn · 1 request · unknown input tokens · unknown output tokens/,
  );
  assert.match(
    usage,
    /Session · 2 requests · 220 input tokens \(1\/2 reported\) · 11 output tokens \(1\/2 reported\)/,
  );
  await snap(page, "usage");
});

test("lost machine access requires a fresh audience and discards private attachments", async (t) => {
  const { page, api, base, requests } = await ownerPage(t);
  const owner = await browserToken(page);
  const { id } = await api(owner, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Review",
  });
  const guest = await api("", {
    op: "join",
    name: "Riley",
    token: (await api(owner, { op: "invite", id, role: 2 })).token,
  });
  const access = (flag) => api(owner, { op: "work", subject: guest.id, flag });
  await access(true);
  const peer = await anotherDevice(t, page, base + "/#" + id, guest.token);
  const field = peer.locator("#prompt");
  await restoreText(peer);
  await field.fill("Keep my draft");
  // A file can finish while WebKit is delivering the resize caused by
  // the Reading notice. Deliver the bytes at that point deterministically.
  await peer.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      const bytes = await read.call(this);
      await new Promise((resolve) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          resolve();
        });
        observer.observe(document.querySelector("#transcript"));
      });
      return bytes;
    };
  });
  await dropAttachment(peer, "private.txt", 12);
  await peer.locator("#attachment button").waitFor();
  await access(false);
  await btn(peer, "Choose audience").waitFor();
  assert.equal(await field.inputValue(), "Keep my draft");
  assert.equal(await peer.locator("#attachment button").count(), 0);
  assert.equal(await btn(peer, "Send").isDisabled(), true);
  await field.press("Enter");
  await access(true);
  await peer.reload();
  await btn(peer, "Choose audience").waitFor();
  assert.equal(await field.inputValue(), "Keep my draft");
  await click(peer, "Choose audience");
  await click(peer, "Request a plan");
  assert.equal(await field.inputValue(), "/plan Keep my draft");
  await btn(peer, "Request a plan").waitFor();
  const sent = apiResponse(peer, "request");
  await click(peer, "Send");
  assert.equal(
    (await sent).request().postDataJSON().text,
    "/plan Keep my draft",
  );
  assert.equal(requests.length, 0);
});

test("restored plan and attachment intent require separate review before sending text", async (t) => {
  const { page, api, requests } = await ownerPage(t, {
    respond: () => ({
      text: "# Project\nPlan this.\n## Verification\nTry it.",
    }),
  });
  const token = await browserToken(page);
  const { id } = await api(token, { op: "plan", id: 2, text: "Existing plan" });
  await click(page, "Existing plan");
  await btn(page, "Review plan").waitFor();
  await restoreText(page);
  await click(page, "Review plan");
  await click(page, "Revise plan");
  await page.locator("#prompt").fill("/plan Add a check");
  await click(page, "Attach files");
  await click(page.getByRole("menu"), "Welcome");
  const saved = await page.evaluate(() =>
    sessionStorage.getItem("bloodwaffle.tabDrafts"),
  );
  assert.doesNotMatch(saved, /Welcome|documentBytes|modelCatalog/);
  const doc = (await api(token, { op: "state", id })).actions.find(
    (a) => a.op === "open",
  ).id;
  await api(token, {
    op: "edit",
    id: doc,
    version: 1,
    text: "# Revised\nCheck twice.",
  });
  await page.reload();
  await btn(page, "Review plan").waitFor();
  await click(page, "Send");
  await page.getByText(/review the current plan/i).waitFor();
  assert.equal(requests.length, 1);
  assert.equal(await btn(page, "Revise plan").count(), 0);
  await click(page, "Review plan");
  await page.locator("#panel article").getByText("Check twice.").waitFor();
  assert.equal(await btn(page, "Review v2").count(), 0);
  await click(page, "Revise plan");
  await click(page, "Send");
  const review = page.getByRole("dialog");
  await review.getByText(/attachments were not restored/i).waitFor();
  assert.equal(requests.length, 1);
  await click(review, "Use text only");
  assert.equal(await page.locator("#prompt").inputValue(), "/plan Add a check");
  const sent = apiResponse(page, "prompt");
  await click(page, "Send");
  const command = (await sent).request().postDataJSON();
  assert.equal(command.subject, doc);
  assert.equal(command.version, 2);
  assert.deepEqual(command.files, []);
  await page.locator(".entry.assistant").nth(1).waitFor();
  assert.ok(requests[1].at(-1).content.includes("Check twice."));
});

for (const status of [200, 503])
  test(
    "a delayed document save preserves newer typing after status " + status,
    async (t) => {
      const { page } = await ownerPage(t);
      await click(page, "Welcome");
      await click(page, "Edit");
      const editor = page.getByLabel("Edit document");
      await editor.fill("First edit");
      let release, started;
      const hold = new Promise((ok) => {
        release = ok;
      });
      const pending = new Promise((ok) => {
        started = ok;
      });
      await page.route("**/api", async (route) => {
        if (route.request().postDataJSON().op !== "edit")
          return route.continue();
        started();
        await hold;
        if (status === 200) return route.continue();
        allowApiFailure(page, "edit", 503);
        return route.fulfill({ status, json: { error: "Not saved" } });
      });
      const response = apiResponse(page, "edit");
      await click(page, "Save");
      await pending;
      try {
        assert.ok(await btn(page, "Cancel").isDisabled());
        await editor.fill("Still typing");
        await click(page, "Workspace");
        assert.equal(await editor.inputValue(), "Still typing");
      } finally {
        release();
      }
      assert.equal((await response).status(), status);
      await until(async () => !(await btn(page, "Cancel").isDisabled()));
      assert.equal(await editor.inputValue(), "Still typing");
      await page.unroute("**/api");
      await saveDocument(page);
      await page
        .locator("#document article")
        .getByText("Still typing")
        .waitFor();
    },
  );

test("a second client starting a run cannot turn attachments into a silent text-only submission", async (t) => {
  const { page, api, token, id } = await runningSession(t, true);
  const sent = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON().op === "follow_up")
      sent.push(r.postDataJSON());
  });
  await page.locator("#prompt").press("Enter");
  await page
    .locator("#toast, .entry.follow_up")
    .filter({ hasText: /attachment|My next prompt/i })
    .first()
    .waitFor();
  assert.deepEqual(sent, []);
  assert.equal(await page.locator("#prompt").inputValue(), "My next prompt");
  assert(await page.locator("#attachment button").isVisible());
  await api(token, { op: "abort", id });
  await btn(page, "Send").waitFor();
  const chip = page.locator("#attachment button");
  assert.equal(await chip.locator(".ellipsis").textContent(), "Welcome · v1");
  assert.match(await chip.innerText(), /bytes/);
});

for (const source of ["attachment menu", "mention"])
  test(
    "the " + source + " pins the document revision until reattached",
    async (t) => {
      const { page, api, requests } = await ownerPage(t);
      const token = await browserToken(page);
      const prompt = page.locator("#prompt");
      const menu = async () => {
        await click(page, "Attach files");
        await click(page.getByRole("menu"), "Welcome");
      };
      if (source === "mention") {
        await prompt.fill("@Wel");
        await page.getByRole("option", { name: /Welcome/ }).waitFor();
        await prompt.press("Tab");
      } else await menu();
      const chip = page.locator("#attachment button");
      await chip.waitFor();
      await prompt.fill("/plan Review this attachment");
      const sends = [];
      await page.route("**/api", async (route) => {
        const body = route.request().postDataJSON();
        if (body.op === "prompt") {
          sends.push(body);
          if (sends.length === 1)
            await api(token, {
              op: "edit",
              id: 3,
              version: 1,
              text: "Updated shared content",
            });
        }
        return route.continue();
      });
      allowApiFailure(page, "prompt", 409);
      const rejected = apiResponse(page, "prompt");
      await click(page, "Send");
      assert.equal((await rejected).status(), 409);
      await page.getByText(/attached document changed/i).waitFor();
      assert.equal(requests.length, 0);
      assert.equal(await prompt.inputValue(), "/plan Review this attachment");
      assert.deepEqual(sends[0].files, [{ document: 3, version: 1 }]);
      await chip.click();
      await menu();
      await click(page, "Send");
      await page.locator(".entry.assistant").waitFor();
      assert.equal(sends.length, 2);
      assert.notEqual(sends[0].requestId, sends[1].requestId);
      assert.deepEqual(sends[1].files, [{ document: 3, version: 2 }]);
      assert.equal(requests.length, 1);
      assert.match(requests[0].at(-1).content, /Updated shared content/);
      assert.match(
        (
          await api(token, {
            op: "state",
            id: Number(page.url().split("#")[1]),
          })
        ).status,
        /Read-only/,
      );
    },
  );

test("a new session reviews the provider, level and folder before an in-flight settings change", async (t) => {
  const { page, api, requests } = await ownerPage(t, {
    reasoning: true,
  });
  const token = await browserToken(page);
  const before = await api(token, { op: "state", id: 2 });
  const folder = before.folder;
  const other = join(folder, "new project");
  await mkdir(other);
  const prompt = page.locator("#prompt");
  await prompt.fill("/plan Keep my intent");
  const sends = [];
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "prompt") {
      sends.push(body);
      if (sends.length === 1)
        await api(token, {
          op: "defaults",
          id: 2,
          folder: other,
          thinking: "low",
        });
    }
    return route.continue();
  });
  allowApiFailure(page, "prompt", 409);
  const rejected = apiResponse(page, "prompt");
  await click(page, "Send");
  assert.equal((await rejected).status(), 409);
  assert.equal(requests.length, 0);
  const review = page.getByRole("dialog");
  await review.getByText(/new project/).waitFor();
  assert.match(await review.innerText(), /localtest\/test-model/);
  assert.match(await review.innerText(), /low/);
  await click(review, "Use current settings");
  assert.equal(requests.length, 0);
  assert.equal(await prompt.inputValue(), "/plan Keep my intent");
  await click(page, "Send");
  await page.locator(".entry.assistant").waitFor();
  assert.equal(sends.length, 2);
  assert.equal(sends[0].kind, "reviewed-model");
  assert.equal(sends[0].name, "localtest/test-model");
  assert.equal(sends[0].token, before.modelCatalog);
  assert.equal(sends[0].folder, folder);
  assert.equal(sends[0].cursor, "");
  assert.equal(sends[1].folder, other);
  assert.equal(sends[1].cursor, "low");
  assert.ok(!("thinking" in sends[1]) && !("model" in sends[1]));
  assert.notEqual(sends[0].requestId, sends[1].requestId);
  assert.equal(requests.length, 1);
  assert.match(requests[0].at(-1).content, /Keep my intent/);
});

test("saved options refresh the composer without overwriting explicit changes", async (t) => {
  const { page, api } = await ownerPage(t, { reasoning: true });
  const token = await browserToken(page);
  const { id } = await api(token, {
    op: "create",
    id: 2,
    kind: "session",
    name: "Settings test",
  });
  await click(page, "Settings test");
  await btn(page, "Provider default").waitFor();
  await api(token, {
    op: "defaults",
    id,
    model: "localtest/test-model",
    thinking: "low",
  });
  await btn(page, "low").waitFor();
  await btn(page, "localtest/test-model").waitFor();
  await click(page, "low");
  await click(page, "high");
  await api(token, { op: "defaults", id, model: "", thinking: "medium" });
  await btn(page, "localtest/test-model").waitFor();
  await btn(page, "high").waitFor();
  await page.locator("#prompt").fill("Use my explicit thinking level");
  const response = apiResponse(page, "prompt");
  await click(page, "Send");
  const sent = (await response).request().postDataJSON();
  assert.equal(sent.thinking, "high");
  assert.equal(sent.cursor, "high");
  assert.ok(!("model" in sent));
  await page.locator(".entry.assistant").waitFor();
});

test("review history drops machine access even when Forward precedes the next poll", async (t) => {
  const { page, api, base, folder } = await ownerPage(t);
  const owner = await browserToken(page);
  const { token } = await api(owner, { op: "invite", id: 2, role: 2 });
  const guest = await api("", { op: "join", token, name: "Reviewer" });
  await api(owner, { op: "work", subject: guest.id, flag: true });
  await writeFile(join(folder, "owner-notes.txt"), "Private context");
  const peer = await anotherDevice(t, page, base + "/#2", guest.token);
  let requests = 0;
  peer.on("request", (r) => {
    if (r.url().endsWith("/api") && r.postDataJSON()?.op === "files")
      requests++;
  });
  await click(peer, "Files");
  await btn(peer, "owner-notes.txt").waitFor();
  await peer.goBack();
  await peer.locator("#panel").waitFor({ state: "hidden" });
  await api(owner, { op: "work", subject: guest.id, flag: false });
  await peer.goForward();
  await peer.getByText(/Review unavailable/).waitFor();
  assert.equal(await btn(peer, "Files").count(), 0);
  assert.equal(await peer.locator("#panel").textContent(), "");
  assert.equal(requests, 1);
});

test("thinking menu follows the selected model and distinguishes inheritance from provider defaults", async (t) => {
  const { page, api, providerBase } = await ownerPage(t);
  const token = await browserToken(page);
  await api(token, {
    op: "add-provider",
    kind: "anthropic-messages",
    name: "lab",
    model: "claude-sonnet-5-5,claude-sonnet-4-6",
    folder: providerBase,
    flag: true,
  });
  await page.locator('#actions [data-act="model"]').click();
  await click(page.getByRole("menu"), "lab/claude-sonnet-5-5");
  await page.locator('#actions [data-act="thinking"]').click();
  assert.equal(await btn(page, "off").count(), 0);
  assert.equal(await btn(page, "minimal").count(), 0);
  await btn(page, "Inherit").waitFor();
  await click(page.getByRole("menu"), "Provider default");
  await click(page, "lab/claude-sonnet-5-5");
  await click(page, "lab/claude-sonnet-4-6");
  await click(page, "Provider default");
  await btn(page, "off").waitFor();
  assert.equal(await btn(page, "xhigh").count(), 0);
});
