// Exercise the packaged launcher twice against one temporary site. The owner
// chooses Keep Server Running while the model is mid-stream.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { until } from "./fixture.mjs";

test(
  "quitting the owning Mac app can keep a second desktop and an active turn running",
  { timeout: 60000 },
  async (t) => {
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
    const model = createServer(async (req, res) => {
      for await (const chunk of req) void chunk;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"Started "}}]}\n\n');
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
    const portProbe = createServer();
    portProbe.listen(0, "127.0.0.1");
    await once(portProbe, "listening");
    env.BLOODWAFFLE_PORT = String(portProbe.address().port);
    const base = "http://127.0.0.1:" + env.BLOODWAFFLE_PORT;
    await new Promise((resolve) => portProbe.close(resolve));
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
    const launch = async () => {
      const proc = spawn(
        resolve("build/Bloodwaffle.app/Contents/MacOS/Bloodwaffle"),
        ["--smoke-test", "--wait-for-quit"],
        { env },
      );
      const exited = once(proc, "exit");
      children.push({ proc });
      let log = "";
      proc.stdout.on("data", (chunk) => {
        log += chunk;
      });
      proc.stderr.resume();
      await until(() => {
        assert.equal(
          proc.exitCode,
          null,
          "desktop exited before sign-in completed",
        );
        return log.includes("Desktop ready");
      }, 20000);
      return async () => {
        proc.stdin.end("quit\n");
        assert.deepEqual(await exited, [0, null]);
        return log;
      };
    };
    const quitOwner = await launch();
    const before = cli("status");
    const quitClient = await launch();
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
      token: cli("login").split("#owner=")[1],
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
    const prompt = await quitOwner();
    await until(
      async () =>
        !(await readFile(join(dir, "keep-running")).catch(() => null)),
      8000,
    );
    assert.equal(cli("status"), before);
    assert.match(prompt, /Keep Server Running/);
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
  },
);
