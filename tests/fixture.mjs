import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function repository(folder) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: folder,
      env: {
        PATH: process.env.PATH,
        HOME: folder,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    });
  git("init", "--quiet", "--initial-branch=main");
  await writeFile(join(folder, "note.txt"), "Old line\n");
  git("add", "note.txt");
  git(
    "-c",
    "user.email=test@example.org",
    "-c",
    "user.name=Test",
    "commit",
    "-q",
    "-m",
    "First note",
  );
  await writeFile(join(folder, "note.txt"), "New line\n");
  git("add", "note.txt");
  await writeFile(join(folder, "note.txt"), "New line\nAnother\n");
  await writeFile(join(folder, "extra.txt"), "Untracked\n");
  return git;
}

// A minimal PATH and an empty HOME isolate the fixture. Only the model is
// replaced. Blood performs prompt assembly, tool execution and persistence.
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

export async function setup(
  t,
  {
    firstPort,
    quiet = false,
    operationalEvents = false,
    host = "",
    respond,
    blank = false,
    onModel,
    reasoning = false,
    toolPath = false,
    executable = process.env.BW_BINARY,
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "bloodwaffle-integration-"));
  const dir = join(root, "data"),
    folder = join(root, "project");
  const requests = [];
  const model = createServer(async (req, res) => {
    let json = "";
    for await (const chunk of req) json += chunk;
    const body = JSON.parse(json);
    const messages = body.messages ?? body.input;
    requests.push(messages);
    if (onModel) return onModel({ body, req, res, turn: requests.length });
    const reply = await respond?.(body, requests.length, req);
    if (reply?.status) {
      res.writeHead(reply.status);
      return res.end();
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (delta, reason = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "test",
            object: "chat.completion.chunk",
            created: 1,
            model: "test-model",
            choices: [{ index: 0, delta, finish_reason: reason }],
          }) +
          "\n\n",
      );
    send({ role: "assistant" });
    const last = messages.at(-1);
    if (reply?.calls) {
      for (const [index, { name, args }] of reply.calls.entries()) {
        const argument = JSON.stringify(args);
        send({
          tool_calls: [
            {
              index,
              id: "call_" + requests.length + "_" + index,
              type: "function",
              function: { name, arguments: argument.slice(0, 5) },
            },
          ],
        });
        send({
          tool_calls: [{ index, function: { arguments: argument.slice(5) } }],
        });
      }
      send({}, "tool_calls");
    } else if (typeof reply?.text === "string") {
      send({ content: reply.text });
      if (reply.hold) return;
      send({}, "stop");
    } else if (
      last.role === "user" &&
      (JSON.stringify(last.content).includes("write test") ||
        last.content === "Create a short note in proof.txt.")
    ) {
      send({
        tool_calls: [
          {
            index: 0,
            id: "call_bloodwaffle",
            type: "function",
            function: {
              name: "write",
              arguments: JSON.stringify({
                path: "proof.txt",
                content: "Bloodwaffle wrote this file.\n",
              }),
            },
          },
        ],
      });
      send({}, "tool_calls");
    } else if (
      last.role === "tool" &&
      messages.some((m) => m.content === "Create a short note in proof.txt.")
    ) {
      send({ content: "Created **proof.txt** in the project folder." });
      send({}, "stop");
    } else {
      send({ content: "Hello " });
      if (JSON.stringify(last.content).includes("wait here")) return;
      await delay(150);
      send({ content: "**from Bloodwaffle**." });
      send({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  let proc;
  const stop = async () => {
    if (proc && proc.exitCode === null && !proc.signalCode) {
      const end = once(proc, "exit");
      proc.kill("SIGTERM");
      const timer = setTimeout(() => proc.kill("SIGKILL"), 5000);
      const result = await end;
      clearTimeout(timer);
      assert.equal(result[0], 0, "server must shut down cleanly");
    }
  };
  t.after(async () => {
    try {
      await stop();
    } finally {
      model.closeAllConnections();
      model.close();
      await rm(root, { recursive: true, force: true });
    }
  });
  const provider = await listen(model);
  await mkdir(folder);
  await mkdir(dir, { mode: 0o700 });
  const providerBase = "http://127.0.0.1:" + provider + "/v1";
  if (!blank)
    await writeFile(
      join(dir, "models.json"),
      JSON.stringify({
        defaultModel: "localtest/test-model",
        providers: {
          localtest: {
            baseUrl: "http://127.0.0.1:" + provider + "/v1",
            api: "openai-completions",
            apiKey: "local-only",
            models: [
              {
                id: "test-model",
                name: "Test",
                reasoning,
                input: ["text", "image"],
                contextWindow: 32768,
                maxTokens: 4096,
              },
            ],
          },
        },
      }),
    );
  const exe = resolve(executable || "bloodwaffle");
  const env = {
    HOME: root,
    PATH: (toolPath ? join(root, "tools") + ":" : "") + "/usr/bin:/bin",
    TERM: "xterm-256color",
    BW_TEST_PROVIDER_KEY: "disposable-server-only",
  };
  const cli = (...args) =>
    execFileSync(exe, [...args, "--dir", dir], {
      cwd: folder,
      env,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const launch = async (server, port) => {
    proc = spawn(
      server,
      [
        "--dir",
        dir,
        "--folder",
        folder,
        "--owner",
        "Matt",
        "--port",
        String(port),
        ...(process.env.BW_WEB ? ["--web", resolve(process.env.BW_WEB)] : []),
        ...(quiet ? ["--no-login-link"] : []),
        ...(operationalEvents ? ["--operational-events"] : []),
        ...(host ? ["--public-host", host] : []),
      ],
      { cwd: folder, env },
    );
    let buf = "",
      errors = "";
    proc.stderr.on("data", (chunk) => {
      errors += chunk;
    });
    proc.stdout.on("data", (chunk) => {
      buf += chunk;
    });
    for (let i = 0; i < 100 && proc.exitCode === null; i++) {
      if (quiet && buf.includes("Bloodwaffle at")) {
        assert(!buf.includes("#owner="));
        return cli("login").split("#owner=")[1];
      }
      const match = buf.match(/#owner=([a-f0-9]{64})/);
      if (match) return match[1];
      await delay(40);
    }
    throw new Error("server startup: " + errors);
  };
  async function api(token, body, status = 200, extra = {}, polls = 0) {
    const r = await fetch(base + "/api", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
        Origin: base,
        ...extra,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const text = await r.text();
    if (
      r.status === 202 &&
      ["changes", "project-search"].includes(body.op) &&
      status !== 202
    ) {
      const { pending } = JSON.parse(text);
      assert.ok(pending && polls < 500, "Review did not complete");
      await delay(35);
      return api(
        token,
        { op: body.op, id: body.id, token: pending },
        status,
        extra,
        polls + 1,
      );
    }
    assert.equal(
      r.status,
      status,
      body.op + " " + r.status + " " + (r.ok ? "" : text.slice(0, 280)),
    );
    return r.ok && text ? JSON.parse(text) : null;
  }
  // The CLI needs a concrete port. Probe immediately before spawning,
  // but a sibling fixture (or any process) can still bind it first.
  // Validation of damaged sites also needs a free port, since the listener
  // is reserved before loading. Ordinary restarts retain their exact URL.
  async function available(firstPort) {
    for (let attempt = 0; ; attempt++) {
      let port;
      if (attempt === 0 && firstPort) port = firstPort;
      else {
        const probe = createServer();
        port = await listen(probe);
        await new Promise((resolve) => probe.close(resolve));
      }
      const base = "http://127.0.0.1:" + port;
      try {
        return { port, base, link: await launch(exe, port) };
      } catch (error) {
        if (
          attempt >= 3 ||
          proc.exitCode === null ||
          error.message.trim() !==
            "server startup: bloodwaffle: Cannot listen on " +
              base +
              ". Check the port."
        )
          throw error;
      }
    }
  }
  const { port, base, link } = await available(firstPort);
  return {
    async crash() {
      const exited = once(proc, "exit");
      proc.kill("SIGKILL");
      assert.equal((await exited)[1], "SIGKILL");
    },
    dir,
    folder,
    requests,
    base,
    link,
    api,
    start: (server = exe) => launch(server, port),
    probeStartup: available,
    stop,
    cli,
    providerBase,
  };
}

export async function agent(t, options) {
  const fixture = await setup(t, options);
  const { api, link } = fixture;
  const { token } = await api("", { op: "join", kind: "owner", token: link });
  const call = (op, opts = {}) => api(token, { op, ...opts });
  const done = (id) =>
    until(async () => {
      const s = await call("state", { id });
      return !s.rows.find((r) => r.id === id)?.running && s;
    });
  return { ...fixture, call, token, done };
}

export async function until(f, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const r = await f();
    if (r) return r;
    await delay(90);
  }
  throw new Error("Timed out waiting for state");
}
