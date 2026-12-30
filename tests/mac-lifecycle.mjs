// Exercise the packaged launcher twice against one temporary site. The owner
// chooses Keep Server Running while the model is mid-stream.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setup, until } from "./fixture.mjs";
import { withDesktopPort } from "./fixture-port.mjs";

// Both archive jobs run this suite. The separate system-quit pass is only
// for the launcher and must not drive the window interactions a second time.
if (!process.env.BW_SYSTEM_QUIT) await import("./mac-interactions.mjs");

test("a server with a vanished launcher refuses to start before opening a site", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bw-owner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = resolve("bloodwaffle");
  for (const pid of ["1", "2147483647", "0", "not-a-number"]) {
    const result = spawnSync(
      cli,
      [
        "server",
        "--dir",
        join(root, "data"),
        "--parent-pid",
        pid,
        "--no-login-link",
      ],
      { encoding: "utf8", timeout: 4000 },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /owning launcher/);
    await assert.rejects(readFile(join(root, "data", "site.json")), {
      code: "ENOENT",
    });
  }
});

test(
  "repeated quit during a delayed login leaves an attached server running",
  { timeout: 30000 },
  async (t) => {
    if (process.env.BW_SYSTEM_QUIT)
      return t.skip("Uses targeted smoke commands");
    const { dir, folder, base } = await setup(t, { blank: true });
    const metadata = join(dir, "server.json");
    const original = await readFile(metadata, "utf8");
    let arrived = false;
    const delayed = createServer(async (req) => {
      for await (const part of req) void part;
      arrived = true;
      // Keep the sign-in outstanding until the app cancels it.
    });
    delayed.listen(0, "127.0.0.1");
    await once(delayed, "listening");
    const info = {
      ...JSON.parse(original),
      base: "http://127.0.0.1:" + delayed.address().port,
    };
    await writeFile(metadata, JSON.stringify(info));
    const app = spawn(
      resolve("build/Bloodwaffle.app/Contents/MacOS/Bloodwaffle"),
      ["--smoke-test", "--wait-for-quit"],
      {
        env: {
          ...process.env,
          BLOODWAFFLE_DIR: dir,
          BLOODWAFFLE_FOLDER: folder,
        },
      },
    );
    const exited = once(app, "close");
    let log = "";
    app.stdout.on("data", (chunk) => (log += chunk));
    app.stderr.on("data", (chunk) => (log += chunk));
    t.after(async () => {
      if (app.exitCode === null && !app.signalCode) app.kill("SIGTERM");
      delayed.closeAllConnections();
      delayed.close();
    });
    await until(() => arrived);
    await writeFile(metadata, original);
    app.stdin.end("quit\nquit\n");
    assert.deepEqual(await exited, [0, null]);
    assert.equal(log.match(/Desktop requesting server cleanup/g)?.length, 1);
    assert.equal(log.match(/Desktop server cleanup complete/g)?.length, 1);
    assert.doesNotMatch(
      log,
      /Desktop signed in|Desktop ready|Keep Server Running|#owner=|cancelled|timed out/i,
    );
    assert.equal((await fetch(base + "/health")).status, 200);
  },
);

test(
  "quitting the owning Mac app can keep a second desktop and an active turn running",
  { timeout: 180_000 },
  async (t) => {
    const start = Date.now();
    const phase = (event) => t.diagnostic(`${Date.now() - start} ms: ${event}`);
    const root = await mkdtemp(join(tmpdir(), "bw-desktop-"));
    const dir = join(root, "site");
    const env = {
      ...process.env,
      BLOODWAFFLE_DIR: dir,
      BLOODWAFFLE_FOLDER: join(root, "project"),
    };
    const children = [];
    const cli = (op) =>
      execFileSync(resolve("bloodwaffle"), [op, "--dir", dir], {
        encoding: "utf8",
        stdio: "pipe",
        timeout: 5000,
      }).trim();
    let sink;
    let requests = 0;
    const model = createServer(async (req, res) => {
      requests++;
      for await (const chunk of req) void chunk;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"Started "}}]}\n\n');
      // Keep the model active even if AppKit takes a long time to initialise
      // a quit confirmation on a headless host. No new text is produced.
      const heartbeat = setInterval(() => res.write(": ping\n\n"), 10_000);
      res.once("close", () => clearInterval(heartbeat));
      sink = res;
    });
    t.after(async () => {
      for (const { proc } of children)
        if (proc.exitCode === null && !proc.signalCode) proc.kill("SIGTERM");
      try {
        cli("stop");
      } catch {}
      model.closeAllConnections();
      model.close();
      await until(
        async () =>
          !(await readFile(join(dir, "server.json")).catch(() => null)),
        8000,
      );
      await rm(root, { recursive: true, force: true });
    });
    await mkdir(dir, { mode: 0o700 });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    await writeFile(
      join(dir, "models.json"),
      JSON.stringify({
        defaultModel: "local/test",
        providers: {
          local: {
            baseUrl: "http://127.0.0.1:" + model.address().port + "/v1",
            api: "openai-completions",
            apiKey: "fixture",
            models: [{ id: "test", name: "Test" }],
          },
        },
      }),
    );
    const desktop = resolve("build/Bloodwaffle.app/Contents/MacOS/Bloodwaffle");
    const launch = async (role, legacy = false) => {
      phase(`starting ${role}`);
      const proc = spawn(
        desktop,
        [
          "--smoke-test",
          process.env.BW_SYSTEM_QUIT ? "--system-quit" : "--wait-for-quit",
        ],
        { env },
      );
      const exited = once(proc, "close");
      children.push({ proc });
      let log = "";
      proc.stdout.on("data", (chunk) => {
        const prompted = log.includes("Keep Server Running");
        const quitting = log.includes("Desktop quit callback");
        log += chunk;
        if (!quitting && log.includes("Desktop quit callback"))
          phase(`${role} received the quit callback`);
        if (!prompted && log.includes("Keep Server Running"))
          phase(`${role} offered to keep the server running`);
      });
      let diagnostics = "";
      proc.stderr.on("data", (chunk) => (diagnostics += chunk));
      await until(() => {
        assert.equal(
          proc.exitCode,
          null,
          "desktop exited before sign-in completed",
        );
        assert.equal(
          proc.signalCode,
          null,
          "desktop stopped before sign-in completed",
        );
        return log.includes("Desktop ready");
      }, 20000);
      assert.doesNotMatch(diagnostics, /#owner=/);
      if (legacy) assert.match(diagnostics, /does not report its version/);
      else
        assert.doesNotMatch(diagnostics, /different version|does not report/);
      phase(`${role} signed in`);
      return async () => {
        phase(`requesting quit for ${role}`);
        if (process.env.BW_SYSTEM_QUIT) {
          const ack = execFileSync(
            process.env.BW_SYSTEM_QUIT,
            [String(proc.pid), desktop],
            { timeout: 5000, encoding: "utf8" },
          );
          assert.equal(ack.trim(), "Requested quit for PID " + proc.pid);
          phase(ack.trim());
        } else proc.stdin.end("quit\n");
        assert.deepEqual(await exited, [0, null]);
        assert.match(log, /Desktop quit callback/);
        assert.match(log, /Desktop approved termination/);
        phase(`${role} quit`);
        return log;
      };
    };
    const quitOwner = await withDesktopPort(env, (selected) => {
      Object.assign(env, selected);
      return launch("owner");
    });
    const base = "http://127.0.0.1:" + env.BLOODWAFFLE_PORT;
    const before = cli("status");
    const metadata = join(dir, "server.json");
    const raw = await readFile(metadata, "utf8");
    const info = JSON.parse(raw);
    assert.equal(info.compatibility, 1);
    assert.equal(info.version, (await readFile("version.txt", "utf8")).trim());
    // Simulate a future, incompatible server. Refusal must not rotate a
    // pending link, interrupt the server or print any part of the link.
    const pending = cli("login");
    await writeFile(metadata, JSON.stringify({ ...info, compatibility: 99 }));
    assert.throws(
      () =>
        execFileSync(desktop, ["--smoke-test"], {
          env,
          stdio: "pipe",
          timeout: 15000,
        }),
      (e) => {
        assert.equal(e.status, 1);
        assert.match(String(e.stderr), /unsupported compatibility level/);
        assert.doesNotMatch(String(e.stderr), /#owner=/);
        return true;
      },
    );
    await writeFile(metadata, raw);
    const api = async (token, body) => {
      const response = await fetch(base + "/api", {
        method: "POST",
        headers: {
          Origin: base,
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(3000),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const { token } = await api("", {
      op: "join",
      kind: "owner",
      token: pending.split("#owner=")[1],
    });
    const { id } = await api(token, {
      op: "prompt",
      id: 2,
      text: "Continue across a desktop quit",
    });
    const state = () => api(token, { op: "state", id });
    await until(
      async () => sink && (await state()).live.partial === "Started ",
    );
    const legacy = { ...info };
    delete legacy.compatibility;
    delete legacy.version;
    await writeFile(metadata, JSON.stringify(legacy));
    const quitClient = await launch("client", true);
    await writeFile(metadata, raw);
    assert.equal(cli("status"), before);
    const prompt = await quitOwner();
    await until(
      async () =>
        !(await readFile(join(dir, "keep-running")).catch(() => null)),
      8000,
    );
    assert.equal(cli("status"), before);
    assert.match(prompt, /Keep Server Running/);
    assert((await state()).rows.find((p) => p.id === id).running);
    phase("original server and coding turn survived the handoff");
    const reopen = await launch("reopened client");
    assert.doesNotMatch(await reopen(), /Keep Server Running/);
    assert.equal(cli("status"), before);
    assert((await state()).rows.find((p) => p.id === id).running);
    sink.end(
      'data: {"choices":[{"delta":{"content":"and finished"},"finish_reason":"stop"}]}\n\n',
    );
    await until(async () =>
      (await state()).events.some(
        (e) => e.kind === "assistant" && e.text === "Started and finished",
      ),
    );
    assert.doesNotMatch(await quitClient(), /Keep Server Running/);
    assert.equal(cli("status"), before);
    assert.equal(
      requests,
      1,
      "the handoff must preserve the original model request",
    );
  },
);

test(
  "cancelling the last window preserves the server and a failed handoff offers retry",
  { timeout: 60000 },
  async (t) => {
    if (process.env.BW_SYSTEM_QUIT)
      return t.skip("Covered by the last-window launch");
    const root = await mkdtemp(join(tmpdir(), "bw-close-"));
    const dir = join(root, "data");
    let app, exit;
    t.after(async () => {
      if (app && app.exitCode === null && !app.signalCode) app.kill("SIGTERM");
      try {
        execFileSync(resolve("bloodwaffle"), ["stop", "--dir", dir], {
          stdio: "ignore",
          timeout: 5000,
        });
      } catch {}
      await rm(root, { force: true, recursive: true });
    });
    let log = "";
    const wait = (line) =>
      until(() => {
        if (log.includes(line)) return true;
        assert.equal(app.exitCode, null, "Desktop ended before " + line);
        assert.equal(app.signalCode, null, "Desktop stopped before " + line);
        return false;
      }, 20000);
    await withDesktopPort(
      {
        ...process.env,
        BLOODWAFFLE_DIR: dir,
        BLOODWAFFLE_FOLDER: join(root, "project"),
        BLOODWAFFLE_SMOKE_CHOICES: "cancel,keep,retry,stop",
      },
      async (env) => {
        log = "";
        app = spawn(
          resolve("build/Bloodwaffle.app/Contents/MacOS/Bloodwaffle"),
          ["--smoke-test", "--wait-for-quit"],
          { env },
        );
        exit = once(app, "close");
        app.stdout.on("data", (chunk) => (log += chunk));
        await wait("Desktop ready");
      },
    );
    const metadata = join(dir, "server.json");
    const before = await readFile(metadata, "utf8");
    app.stdin.write("close\n");
    await wait("Desktop choice cancel");
    assert.equal(await readFile(metadata, "utf8"), before);
    await mkdir(join(dir, "keep-running"));
    app.stdin.end("close\n");
    await wait("Desktop choice retry");
    assert.deepEqual(await exit, [0, null]);
    assert.match(log, /Desktop choice stop/);
    assert.match(log, /Desktop server cleanup complete/);
    await assert.rejects(readFile(metadata), { code: "ENOENT" });
  },
);
