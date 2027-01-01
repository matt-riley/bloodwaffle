import test from "node:test";
import { sampleWidget, legacyWidget } from "../web/widgets.js";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { setup, repository } from "./fixture.mjs";
import { contracts } from "./request-contract.mjs";

// Deliberately lose replies *after* the real server commits input. Never
// log the forwarded bearer token or any prompt or shell data.
async function unreliableLink(t, base) {
  let suggestions = 0;
  let profile = Promise.withResolvers();
  const revoke = Promise.withResolvers();
  let heldDevice = null;
  let profileStarted = Promise.withResolvers();
  const revokeStarted = Promise.withResolvers();
  const deliveries = new Map();
  let partialOutage;
  const dropped = new Map(),
    recovered = new Set();
  const wire = new Map();
  const idle = { foreground: [], hidden: [] },
    echo = [];
  let disconnected,
    offlineReads = 0;
  let phase, phaseStart, echoStart, echoIndex, drainRetry;
  let appended = false,
    documentDelta = false,
    recoveredDocument = false,
    checklist,
    previousChecklist,
    raced = false,
    conflict = false;
  const proxy = createServer(async (req, res) => {
    try {
      let raw = "";
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      if (body.op === "suggestions") suggestions++;
      if (body.op === "count-suggestions") {
        res.end(JSON.stringify({ id: suggestions, token: "" }));
        return;
      }
      if (body.op === "release-profile" || body.op === "release-revoke") {
        if (body.op === "release-profile") {
          await profileStarted.promise;
          profile.resolve();
        } else {
          await revokeStarted.promise;
          revoke.resolve();
        }
        res.end(JSON.stringify({ id: 1, token: "" }));
        return;
      }
      if (
        body.op === "profile" &&
        ["Reject profile", "Renamed again"].includes(body.name)
      ) {
        profileStarted.resolve();
        await profile.promise;
        profileStarted = Promise.withResolvers();
        profile = Promise.withResolvers();
        if (body.name === "Reject profile") {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "Profile rejected" }));
          return;
        }
      }
      if (body.op === "hold-revoke") {
        heldDevice = body.id;
        res.end(JSON.stringify({ id: 1, token: "" }));
        return;
      }
      if (body.op === "revoke" && body.id === heldDevice) {
        revokeStarted.resolve();
        await revoke.promise;
      }
      if (body.op === "state" && body.id === 99116) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Recovery destination unavailable" }));
        return;
      }
      if (body.op === "state") {
        if (body.name === "pause-partial") partialOutage = body.id;
        else if (body.name === "resume-partial") partialOutage = null;
        else if (partialOutage && partialOutage === body.id) {
          res.writeHead(503, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ error: "private-stream-sentinel" }));
        }
        if (body.name === "disconnected") disconnected = body.id;
        else if (body.name === "reconnected") disconnected = null;
        else if (disconnected && body.id === disconnected) {
          offlineReads++;
          res.writeHead(503, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ error: "private-offline-sentinel" }));
        }
      }
      if (body.op === "term") {
        const label = body.text.match(/'idle=%s\\n' (foreground|hidden)/)?.[1];
        if (label) {
          phase = label;
          phaseStart = performance.now();
        } else if (phase && performance.now() - phaseStart < 1700) {
          idle[phase].push(body.kind);
        }
        const marker = body.text.match(/'latency=%s\\n' (\d+)/)?.[1];
        if (marker) {
          echoStart = performance.now();
          echoIndex = marker;
        }
        if (drainRetry && body.serial === drainRetry.serial) {
          if (JSON.stringify(body) !== JSON.stringify(drainRetry))
            return res.destroy();
          drainRetry = null;
        }
      }
      if (
        !raced &&
        body.op === "widget-state" &&
        body.text?.includes("From the Mac")
      ) {
        raced = true;
        const data = JSON.parse(body.text);
        for (const [key, task] of Object.entries(data)) {
          if (task.name === "From the Mac 🧇") delete data[key];
        }
        data["task-2-0.9"] = { name: "Simultaneous browser task", done: false };
        const concurrent = await fetch(base + "/api", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: req.headers.authorization,
          },
          body: JSON.stringify({ ...body, text: JSON.stringify(data) }),
        });
        await concurrent.text();
        assert.equal(concurrent.status, 200);
      }
      const response = await fetch(base + "/api", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: req.headers.authorization ?? "",
        },
        body: raw,
      });
      if (
        body.op === "widget-state" &&
        body.text?.includes("From the Mac") &&
        response.status === 409
      )
        conflict = true;
      const instance = response.headers.get("X-Instance");
      if (instance) res.setHeader("X-Instance", instance);
      let bytes = await response.text();
      if (response.status === 200) {
        const payload = JSON.parse(bytes);
        if (body.op === "state") {
          if (body.cursor && payload.append) appended = true;
          if (body.name === "projection-mismatch") {
            if (body.after && payload.partialRows && payload.unchangedContent) {
              documentDelta =
                !payload.text && !payload.html && body.kind === "native-delta";
              payload.cursor = "inconsistent";
              bytes = JSON.stringify(payload);
            } else if (documentDelta && !body.after && !payload.partialRows) {
              recoveredDocument =
                payload.text === "Native body" && payload.html === "";
            }
          }
          if (body.name === "large-response") {
            // A correctly shaped snapshot that exceeds the API request limit.
            payload.text = "x".repeat(9 * 1024 * 1024);
            bytes = JSON.stringify(payload);
          }
          if (body.name === "missing-default") {
            payload.missingDefault = true;
            payload.model = "";
            payload.inheritedModel = "";
            payload.thinking = "";
            payload.usage = {
              ...payload.usage,
              contextWindow: 16384,
              inputTokens: 300,
              cachedTokens: 45,
              omitted: 2,
              shortened: 3,
            };
            bytes = JSON.stringify(payload);
          }
          if (body.name === "old-server") {
            delete payload.capabilities;
            delete payload.syncPending;
            bytes = JSON.stringify(payload);
            res.setHeader("X-Instance", "old-instance");
          }
          if (body.name === "pending-sync") {
            payload.syncPending = true;
            payload.failed = true;
            bytes = JSON.stringify(payload);
          }
        }
        if (
          body.op === "create" &&
          body.kind === "widget" &&
          body.name === "Native checklist"
        )
          checklist = body.text;
        if (body.op === "create" && body.name === "Previous checklist")
          previousChecklist = body.text;
        let target;
        if (body.op === "term") {
          const output = Buffer.from(payload.data, "base64").toString();
          if (echoIndex && output.includes("latency=" + echoIndex)) {
            echo.push(performance.now() - echoStart);
            echoIndex = null;
          }
          if (
            body.kind === "drain" &&
            output.includes("xxxx") &&
            drainRetry === undefined
          ) {
            drainRetry = body;
            res.writeHead(200, { "Content-Type": "application/json" });
            return res.end("{");
          }
          if (body.text?.includes("terminal-proof")) target = "input";
          else if (body.text?.includes("sleep 30")) target = "resize";
          else if (
            Buffer.from(payload.data, "base64").toString().includes("value=11")
          )
            target = "output";
        }
        if (body.op === "request" && body.text === "Team suggestion")
          target = "request";
        if (body.op === "message" && body.text === "First message")
          target = "team";
        if (body.op === "prompt" && body.text === "wait here")
          target = "prompt";
        if (body.op === "prompt" && body.text === "Review attachments")
          target = "mixed";
        if (target) {
          deliveries.set(target, (deliveries.get(target) || 0) + 1);
          if (!dropped.has(target)) {
            dropped.set(target, body);
            wire.set(target, raw);
            if (target === "team") {
              res.writeHead(504, { "Content-Type": "application/json" });
              return res.end(
                JSON.stringify({ error: "private-gateway-sentinel" }),
              );
            }
            // The status arrives but the body is cut short.
            res.writeHead(200, { "Content-Type": "application/json" });
            return res.end("{");
          }
          if (wire.get(target) === raw) recovered.add(target);
        }
      }
      res.writeHead(response.status, { "Content-Type": "application/json" });
      res.end(bytes);
    } catch {
      res.destroy();
    }
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => {
    proxy.closeAllConnections();
    proxy.close();
  });
  return {
    url: "http://127.0.0.1:" + proxy.address().port,
    verify(suite) {
      if (!suite || suite === "routes-and-projection") {
        console.log("Native offline state requests over 500ms", offlineReads);
        assert.equal(offlineReads, 2);
        assert(
          documentDelta && recoveredDocument,
          "Native document deltas recover with a full read",
        );
        assert.ok(
          conflict,
          "The native client must retry a conflicting checklist change",
        );
        assert.equal(previousChecklist, legacyWidget);
        assert.equal(
          checklist,
          sampleWidget,
          "Native and browser checklist HTML must match byte for byte",
        );
      }
      if (!suite || suite === "files-and-watching") {
        console.log(
          "Native idle exchanges in 1.7s foreground/hidden",
          idle.foreground.length,
          idle.hidden.length,
          "echo ms",
          echo.map((n) => n.toFixed(2)),
        );
        assert.equal(echo.length, 3);
        assert(
          idle.hidden.length > 0 && idle.hidden.length < idle.foreground.length,
        );
        assert(idle.hidden.some((kind) => kind === "drain"));
        assert.equal(drainRetry, null);
        for (const key of ["input", "resize"])
          assert.ok(recovered.has(key), "Missing exact retry for " + key);
        if (dropped.has("output")) assert.ok(recovered.has("output"));
        assert.ok(dropped.get("input").serial > 0);
      }
      if (!suite || suite === "agent-and-turns") {
        for (const key of ["team", "prompt", "mixed", "request"]) {
          assert.ok(recovered.has(key), "Missing exact retry for " + key);
          assert.equal(deliveries.get(key), 2, "Unexpected replay for " + key);
        }
        assert.ok(
          dropped.get("team").requestId && dropped.get("prompt").requestId,
        );
        assert.equal(dropped.get("team").kind, "session");
      }
      assert.ok(appended, "No incremental state responses observed");
    },
  };
}

async function integrationBinary() {
  if (!process.env.BW_NATIVE_EXECUTABLE) await import("./native-build.mjs");
  return process.env.BW_NATIVE_EXECUTABLE || "build/native-integration";
}

// Register the longest tests first so the shorter ones overlap them.
function gitTest(operation) {
  // These exercise independent repositories and many real Git processes. Give
  // each its own workspace and deadline. The agent edit and its commit still
  // run together in the streaming model test.
  test("native Git " + operation + " in disposable repositories", async (t) => {
    const fixture = await setup(t, {
      blank: true,
      executable: process.env.BW_NATIVE_SERVER,
    });
    await runNative(
      fixture,
      ["--git-" + operation],
      await realpath(fixture.folder),
    );
    assert.equal(fixture.requests.length, 0);
  });
}

function streamingTest(label, suite) {
  test(label, (t) => streamingStore(t, suite));
}

gitTest("sync");
streamingTest(
  "native agent turns, tools, plans and attachments",
  "agent-and-turns",
);
streamingTest(
  "native files, watching, recovery and terminal",
  "files-and-watching",
);
streamingTest(
  "native routes, accounts, widgets and projection",
  "routes-and-projection",
);
gitTest("changes");
streamingTest("native unit and editor checks", "unit-and-editor");

test("native request contract matches shared fixtures and the live API", async (t) => {
  const binary = await integrationBinary();
  await contracts(
    t,
    (inputs) =>
      JSON.parse(
        execFileSync(binary, ["--request-contract"], {
          input: JSON.stringify(inputs),
          encoding: "utf8",
          timeout: 15000,
        }),
      ),
    process.env.BW_NATIVE_SERVER,
  );
});

// Keep the one-use owner credential on stdin, never in argv or test output.
async function runNative(
  { base, link, folder },
  args,
  input,
  timeout = 180000,
) {
  const binary = await integrationBinary();
  await new Promise((resolve, reject) => {
    const child = execFile(
      binary,
      args,
      {
        timeout,
        env: {
          ...process.env,
          HOME: join(folder, ".."),
          XDG_CONFIG_HOME: join(folder, "..", "config"),
        },
      },
      (err, stdout, stderr) => {
        if (err) {
          const reason = err.killed
            ? `Native test stopped after ${timeout / 1000}s (${err.signal})`
            : stderr || stdout || err.message;
          return reject(new Error(reason));
        }
        resolve();
      },
    );
    child.stdin.end([base + "/#owner=" + link, input, ""].join("\n"));
  });
}

test("native repeat approval covers three starts and can be revoked", async (t) => {
  const command = "node --test item.test.mjs";
  const fixture = await setup(t, {
    executable: process.env.BW_NATIVE_SERVER,
    toolPath: true,
    respond({ messages }) {
      const prompt = messages.at(-1).content;
      if (prompt === "Run four checks" || prompt === "Revoke repeats") {
        const check = { name: "bash", args: { command, timeout: 30 } };
        return {
          calls: Array(prompt === "Run four checks" ? 4 : 2).fill(check),
        };
      }
      return { text: "Done" };
    },
  });
  const { dir, folder, requests } = fixture;
  const tools = join(dir, "../tools");
  await mkdir(tools);
  await writeFile(join(folder, "item.test.mjs"), "// Disposable test\n");
  // Hold each start outside the project so the client can see the live
  // allowance before the next request, without changing project controls.
  await writeFile(
    join(tools, "node"),
    `#!/bin/sh
echo "$*" >> ../starts
number=$(wc -l < ../starts | tr -d ' ')
while [ ! -e "../release-$number" ]; do sleep 0.02; done
printf '# tests 1\\n# pass 1\\n'
`,
    { mode: 0o700 },
  );
  await runNative(fixture, ["--repeat-checks"], folder, 60000);
  assert.deepEqual(
    (await readFile(join(folder, "../starts"), "utf8")).trim().split("\n"),
    Array(4).fill("--test item.test.mjs"),
  );
  assert.equal(requests.length, 4);
  assert.deepEqual(
    requests.map(
      (messages) => messages.filter((m) => m.role === "tool").length,
    ),
    [0, 4, 0, 2],
  );
});

test("native suggestions stay scoped to the current source", async (t) => {
  const { base, link, folder } = await setup(t, {
    executable: process.env.BW_NATIVE_SERVER,
  });
  const proxy = await unreliableLink(t, base);
  await runNative(
    { base: proxy.url, link, folder },
    ["--suggestions"],
    folder,
    30000,
  );
});

test("native connection lifetime and bounded responses", async (t) => {
  const binary = await integrationBinary();
  const cancelled = new Set();
  const polls = [];
  const waiting = Promise.withResolvers();
  const proxy = createServer(async (req, res) => {
    // Review 3 deliberately hits its deadline. URLSession can cancel a
    // poll before its body arrives. The ticket must still be cancelled.
    const polling = polls.length > 0 && !cancelled.has(3);
    let raw = "";
    try {
      for await (const part of req) raw += part;
    } catch (error) {
      if (polling && !req.complete && error.code === "ECONNRESET") return;
      throw error;
    }
    const body = JSON.parse(raw);
    const page = body.after ?? 0;
    res.setHeader("Content-Type", "application/json");
    if (body.op === "join") {
      if (body.token === "unusable") {
        res.writeHead(401);
        return res.end("{}");
      }
      if (body.token === "invalid") {
        res.writeHead(410);
        return res.end("{}");
      }
      return res.end(JSON.stringify({ id: 1, token: "b".repeat(64) }));
    }
    if (body.op === "devices") return res.end("[]");
    if (body.op === "barrier") {
      await waiting.promise;
      return res.end(JSON.stringify({ id: 1, token: "" }));
    }
    if (body.id === 3 || body.id === 4) {
      if (body.kind === "cancel" && body.token === "ticket" + body.id) {
        cancelled.add(body.id);
        res.writeHead(204);
        return res.end();
      }
      if (body.id === 4 && body.token) {
        waiting.resolve();
        return;
      }
      if (body.id === 3) polls.push(performance.now());
      res.writeHead(202);
      return res.end(JSON.stringify({ pending: "ticket" + body.id }));
    }
    if (body.id === 5) {
      res.writeHead(200);
      res.write("{");
      return;
    }
    if (body.id === 6) {
      res.writeHead(200, { "Content-Length": 1025 });
      res.write(" ".repeat(512));
      return;
    }
    if (body.id === 7) {
      res.writeHead(200);
      res.write(" ".repeat(512));
      return res.end(" ".repeat(513));
    }
    res.end(
      JSON.stringify({
        history: [],
        files: [],
        patch: body.id === 8 ? "abc" : "x",
        patchTruncated: page < 2,
        patchCursor: body.id === 1 && page ? "different" : "first",
        nextOffset: body.id === 2 ? 0 : page + (body.id === 8 ? 3 : 1),
        repository: {
          root: "/",
          gitDir: "/.git",
          branch: "main",
          head: "h",
          index: "i",
          operation: "",
          partial: false,
        },
      }),
    );
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => {
    proxy.closeAllConnections();
    proxy.close();
  });
  await new Promise((resolve, reject) => {
    const child = execFile(
      binary,
      ["--connections"],
      { timeout: 30000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || stdout || err.message));
        resolve();
      },
    );
    child.stdin.end(
      "http://127.0.0.1:" +
        proxy.address().port +
        "/#owner=" +
        "a".repeat(64) +
        "\n",
    );
  });
  assert.deepEqual(cancelled, new Set([3, 4]));
  assert.ok(
    polls.length >= 2 && polls.length <= 7,
    "Poll with backoff and a total deadline",
  );
});

async function streamingStore(t, suite) {
  const turns = [];
  const checks = [];
  const { link, base, providerBase, requests, folder } = await setup(t, {
    blank: true,
    executable: process.env.BW_NATIVE_SERVER,
    respond(body, _n, req) {
      if (body.messages[0]?.content === "Reply OK.") {
        checks.push({
          body,
          authorized:
            req.headers.authorization === "Bearer disposable-server-only",
        });
        return body.model === "reject" ? { status: 401 } : { text: "OK" };
      }
      turns.push({
        authorized:
          req.headers.authorization === "Bearer disposable-server-only",
        model: body.model,
        effort: body.reasoning_effort,
        tools: body.tools?.map((tool) => tool.function.name) ?? [],
      });
      const prompt = body.messages.at(-1).content;
      if (Array.isArray(prompt)) return { text: "Mixed attachments received" };
      if (prompt === "Choose format")
        return {
          calls: [
            {
              name: "clarify",
              args: { question: "Which format?", options: ["CSV", "JSON"] },
            },
          ],
        };
      if (body.messages.at(-1).role === "tool" && prompt.includes("JSON"))
        return { text: "Format selected" };
      if (prompt === "Review steering")
        return {
          calls: [
            {
              name: "write",
              args: { path: "steer-pending.txt", content: "never" },
            },
            {
              name: "write",
              args: { path: "steer-second.txt", content: "never" },
            },
          ],
        };
      if (prompt === "Change course") return { text: "Direction changed" };
      if (prompt === "Deliver later") return { text: "Later delivered" };
      if (prompt === "Plan the release") return { text: "# Release\n\nDraft" };
      if (prompt.endsWith("Plan the guest change")) {
        return { text: "# Guest change\n\n## Verification\n- Check access" };
      }
      if (prompt.endsWith("Revise the release")) {
        return { text: "# Release\n\n## Verification\n- Test again" };
      }
      if (body.messages.at(-1).content === "Review tools") {
        return {
          calls: [
            { name: "read", args: { path: "note.txt" } },
            {
              name: "edit",
              args: {
                path: "note.txt",
                edits: [
                  { oldText: "New line\n", newText: "Approved\n" },
                  { oldText: "Another\n", newText: "Second\n" },
                ],
              },
            },
            {
              name: "write",
              args: {
                path: "declined.txt",
                content: "api_key=fixture_value\n",
              },
            },
            {
              name: "write",
              args: { path: "AGENTS.md", content: "review only" },
            },
          ],
        };
      }
    },
  });
  await repository(folder);
  const samples = join(folder, "Samples");
  await mkdir(samples);
  await writeFile(join(samples, "empty"), "");
  await writeFile(join(samples, "résumé.txt"), "A λ and a waffle 🧇\n");
  await writeFile(join(samples, "binary"), Buffer.from([0, 1, 2]));
  await writeFile(join(samples, "large"), Buffer.alloc(512 * 1024 + 1, 65));
  await writeFile(
    join(samples, "edit.swift"),
    'let title = "🧇" // café\r\nlet count = 42\r\n',
  );
  await writeFile(join(folder, "recovery.swift"), "let original = true\r\n");
  await writeFile(join(folder, "watch.swift"), "original\r\n");
  const proxy = await unreliableLink(t, base);
  await runNative(
    { base: proxy.url, link, folder },
    suite ? ["--" + suite] : [],
    providerBase,
  );
  proxy.verify(suite);
  if (suite && suite === "files-and-watching") {
    assert.equal(
      await readFile(join(folder, "terminal-proof"), "utf8"),
      "once\n",
    );
    assert.equal(
      await readFile(join(samples, "edit.swift"), "utf8"),
      'let title = "🧇" // café\r\nlet count = 43\r\n',
    );
    assert.equal(
      await readFile(join(folder, "recovery.swift"), "utf8"),
      "// unsaved\r\n// café 🧇\r\nlet original = true\r\n",
    );
    assert.equal(
      await readFile(join(folder, "watch.swift"), "utf8"),
      "closed\r\n",
    );
    await assert.rejects(stat(join(samples, "missing")), { code: "ENOENT" });
    return;
  }
  if (suite && suite === "unit-and-editor") {
    assert.equal(
      await readFile(join(samples, "edit.swift"), "utf8"),
      'let title = "🧇" // café\r\nlet count = 43\r\n',
    );
    await assert.rejects(stat(join(samples, "missing")), { code: "ENOENT" });
    assert.deepEqual(
      await readFile(join(samples, "binary")),
      Buffer.from([0, 1, 2]),
    );
    return;
  }
  if (suite && suite === "routes-and-projection") {
    return;
  }
  if (!suite) {
    assert.equal(
      await readFile(join(folder, "terminal-proof"), "utf8"),
      "once\n",
    );
    assert.equal(
      await readFile(join(folder, "recovery.swift"), "utf8"),
      "// unsaved\r\n// café 🧇\r\nlet original = true\r\n",
    );
    assert.equal(
      await readFile(join(folder, "watch.swift"), "utf8"),
      "closed\r\n",
    );
  }
  const git = (...args) =>
    execFileSync("/usr/bin/git", args, {
      cwd: folder,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: join(folder, ".."),
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
  assert.equal(git("show", "HEAD:note.txt"), "Approved\nSecond\n");
  assert.equal(git("ls-tree", "-r", "--name-only", "HEAD"), "note.txt\n");
  assert.equal(
    await readFile(join(folder, "note.txt"), "utf8"),
    "Approved\nSecond\n",
  );
  if (!suite) {
    assert.equal(
      await readFile(join(samples, "edit.swift"), "utf8"),
      'let title = "🧇" // café\r\nlet count = 43\r\n',
    );
    await assert.rejects(stat(join(samples, "missing")), { code: "ENOENT" });
    assert.deepEqual(
      await readFile(join(samples, "binary")),
      Buffer.from([0, 1, 2]),
    );
  }
  await assert.rejects(stat(join(folder, "declined.txt")), { code: "ENOENT" });
  await assert.rejects(stat(join(folder, "AGENTS.md")), { code: "ENOENT" });
  assert.equal(
    requests.filter((messages) => messages.at(-1).content === "Review tools")
      .length,
    1,
  );
  assert.deepEqual(
    checks,
    ["fast", "reject"].map((model) => ({
      authorized: true,
      body: {
        model,
        stream: true,
        max_completion_tokens: 16,
        messages: [{ role: "user", content: "Reply OK." }],
      },
    })),
  );
  const prompts = requests
    .filter((messages) => messages[0]?.content !== "Reply OK.")
    .map((messages) => messages.at(-1).content);
  assert.equal(
    prompts[0],
    "wait here",
    "team messages must not invoke a model",
  );
  const planning = prompts.indexOf("Plan the release");
  assert.ok(planning >= 0);
  for (const turn of turns.slice(planning, planning + 2)) {
    assert.ok(!turn.tools.includes("edit") && !turn.tools.includes("write"));
  }
  assert.match(
    prompts[planning + 1],
    /Revision request.*\nRevise the release$/,
  );
  assert.match(
    prompts[planning + 2],
    /^Implement this approved plan \(version 7\)[\s\S]*Test again\n- Native check 🧇$/,
  );
  assert.ok(turns[planning + 2].tools.includes("edit"));
  assert.equal(prompts.pop(), "Plan the guest change");
  assert.equal(turns.at(-1).model, "test-model");
  assert.ok(
    !turns.at(-1).tools.includes("write") &&
      !turns.at(-1).tools.includes("bash"),
  );
  assert.ok(!prompts.includes("Team suggestion"));
  assert.equal(prompts.pop(), "Choose format");
  assert.ok(turns.at(-2).tools.includes("clarify"));
  assert.doesNotMatch(JSON.stringify(requests), /unsent draft/);
  assert.match(prompts.pop(), /Matt.*JSON/);
  assert.equal(prompts.pop(), "Choose format");
  assert.ok(turns.at(-4).tools.includes("clarify"));
  assert.equal(prompts.length, planning + 10);
  assert.deepEqual(prompts.slice(-4), [
    "Review steering",
    "Change course",
    "Deliver later",
    "wait here before stop",
  ]);
  for (const name of ["steer-pending.txt", "steer-second.txt"])
    await assert.rejects(stat(join(folder, name)), { code: "ENOENT" });
  assert.equal(prompts.at(-6), "wait here with attachments");
  const mixed = JSON.stringify(prompts.at(-5));
  assert.match(mixed, /Review attachments/);
  assert.match(mixed, /Shared document contents/);
  assert.match(mixed, /Local private contents/);
  assert.match(mixed, /A λ and a waffle 🧇/);
  assert.match(mixed, /image\/png;base64,iVBORw0KGgoAAAAN/);
  await assert.rejects(stat(join(folder, "only-local.txt")), {
    code: "ENOENT",
  });
  assert.ok(prompts.includes("Accepted request"));
  assert.ok(!prompts.includes("Declined request"));
  assert.ok(!JSON.stringify(requests).includes("fixture_value"));
  assert.deepEqual(
    turns.slice(0, 2).map((turn) => turn.model),
    ["test-model", "alternate"],
  );
  for (const [index, turn] of turns.entries()) {
    assert.ok(turn.authorized);
    // The reviewed session switches to low before implementation and keeps
    // it for the next plan. Its child document's high setting never applies.
    const changed = index === planning + 2 || index === planning + 3;
    assert.equal(turn.effort, changed ? "low" : "medium");
    assert.ok(turn.tools.includes("read"));
    assert.ok(!turn.tools.includes("bash"));
  }
  assert.match(requests[1][0].content, /Native settings integration/);
  assert.ok(!JSON.stringify(requests).includes("disposable-server-only"));
}
