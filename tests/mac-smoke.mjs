import { execFileSync, spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { launchFixtureServer, withDesktopPort } from "./fixture-port.mjs";

async function smoke(env) {
  // A blocked AppKit main thread can't enforce its own deadline. Sample only
  // the disposable launcher and print the call graph, never process arguments.
  const args = ["--smoke-test"];
  if (env.BLOODWAFFLE_SMOKE_INTERACTION === "layout")
    args.push("-AppleLanguages", "(en-GB)", "-AppleLocale", "en_GB");
  const inspect =
    env.BLOODWAFFLE_SMOKE_INTERACTION === "layout" &&
    env.BLOODWAFFLE_SMOKE_CAPTURE === "1";
  const observer = join(env.TMPDIR ?? tmpdir(), "mac-ax");
  if (inspect)
    execFileSync("/usr/bin/xcrun", [
      "swiftc",
      "tests/mac-ax.swift",
      "-o",
      observer,
    ]);
  const app = spawn(process.argv[2], args, {
    stdio: inspect ? ["pipe", "pipe", "inherit"] : "inherit",
    env: { ...env, BLOODWAFFLE_SMOKE_NAVIGATION: "1" },
  });
  const ax =
    inspect &&
    spawn(observer, [String(app.pid)], { stdio: ["pipe", "pipe", "inherit"] });
  if (ax) {
    // The launcher pauses at each settled scene. The observer sees only this
    // child PID. An absent permission is a recorded gap, never an AX pass.
    ax.once("exit", () => app.stdin.end());
    const lines = createInterface({ input: app.stdout });
    lines.on("line", (line) => {
      if (line.startsWith("inspect ")) ax.stdin.write(line.slice(8) + "\n");
      else console.log(line);
    });
    createInterface({ input: ax.stdout }).on("line", (line) => {
      app.stdin.write(line + "\n");
    });
  }
  const deadline = setTimeout(() => {
    console.error("Mac app smoke test timed out after 60 seconds");
    const dir = mkdtempSync(join(tmpdir(), "bw-sample-"));
    try {
      const file = join(dir, "sample.txt");
      const result = spawnSync(
        "/usr/bin/sample",
        [String(app.pid), "1", "10", "-file", file],
        { timeout: 5000, killSignal: "SIGKILL" },
      );
      if (result.status === 0) {
        // The top of a long SwiftUI stack can be entirely framework
        // bookkeeping. Keep the blocked end of the main thread.
        const graph = readFileSync(file, "utf8")
          .split("Call graph:")[1]
          ?.split("Total number in stack")[0]
          .trim()
          .split(/\n\s*\d+ Thread_/)[0];
        if (graph) console.error(graph.replace(/^[ \t+]+/gm, "").slice(-16000));
      } else console.error("Could not sample the stalled launcher");
    } finally {
      app.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  try {
    const [code, signal] = await once(app, "exit");
    if (code !== 0)
      throw new Error(
        "Desktop exited during smoke test (" + (signal || code) + ")",
      );
  } finally {
    clearTimeout(deadline);
    if (ax) ax.stdin.end();
  }
}

if (process.argv[3] === "--interaction") {
  assert(
    process.env.BLOODWAFFLE_SMOKE_INTERACTION && process.env.BLOODWAFFLE_PORT,
  );
  await smoke(process.env);
} else if (process.argv[3] === "--attached") {
  const env = process.env;
  const { proc, port, exited } = await launchFixtureServer(
    resolve("bloodwaffle"),
    env,
  );
  try {
    await smoke({
      ...env,
      HOME: dirname(env.BLOODWAFFLE_DIR),
      BLOODWAFFLE_PORT: String(port),
    });
    const status = execFileSync(
      resolve("bloodwaffle"),
      ["status", "--dir", env.BLOODWAFFLE_DIR],
      { encoding: "utf8" },
    );
    assert(
      status.includes("(pid " + proc.pid + ")") &&
        proc.exitCode === null &&
        !proc.signalCode,
    );
    const health = await fetch("http://127.0.0.1:" + port + "/health", {
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(health.status, 200);
  } finally {
    proc.kill("SIGTERM");
    const timer = setTimeout(() => proc.kill("SIGKILL"), 5000);
    try {
      assert.equal((await exited)[0], 0);
    } finally {
      clearTimeout(timer);
    }
  }
} else await withDesktopPort(process.env, smoke);
