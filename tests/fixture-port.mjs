import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export async function fixturePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// Probe immediately before launch. The child must confirm that it has
// bound the listener. Never test whatever happens to answer a busy port.
export async function withFixturePort(launch, firstPort) {
  const used = new Set();
  for (let attempt = 0; ; ++attempt) {
    let port = attempt === 0 && firstPort ? firstPort : await fixturePort();
    while (used.has(port)) port = await fixturePort();
    used.add(port);
    try {
      return await launch(port);
    } catch (error) {
      if (attempt >= 3 || error.code !== "EADDRINUSE") throw error;
    }
  }
}

function site(env) {
  if (!env.BLOODWAFFLE_DIR || !env.BLOODWAFFLE_FOLDER)
    throw new Error("Provide an isolated fixture site and project");
  return env.BLOODWAFFLE_DIR;
}

// The Mac launcher suppresses raw server diagnostics. Retry only a newly
// recorded listener failure in this fixture's disposable workspace.
export async function withDesktopPort(env, launch, firstPort) {
  const dir = site(env);
  const read = () =>
    readFile(join(dir, "operations.json"), "utf8").catch(() => "");
  return withFixturePort(async (port) => {
    const before = await read();
    try {
      return await launch({
        ...env,
        HOME: dirname(dir),
        BLOODWAFFLE_PORT: String(port),
        BLOODWAFFLE_OPERATIONAL_EVENTS: "1",
      });
    } catch (error) {
      const after = await read();
      if (after && after !== before) {
        const last = JSON.parse(after).at(-1);
        if (last?.operation === "startup" && last.outcome === "listen-failed")
          error.code = "EADDRINUSE";
      }
      throw error;
    }
  }, firstPort);
}

export async function launchFixtureServer(executable, env, firstPort) {
  const dir = site(env);
  return withFixturePort(async (port) => {
    const proc = spawn(
      executable,
      [
        "server",
        "--dir",
        dir,
        "--folder",
        env.BLOODWAFFLE_FOLDER,
        "--port",
        String(port),
        "--no-login-link",
      ],
      {
        env: { ...env, HOME: dirname(dir) },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return waitForFixtureServer(proc, dir, port, true);
  }, firstPort);
}

// The banner and status file must agree before contacting the listener.
// Drain both pipes, keep only bounded startup diagnostics, and never put
// captured output (which may contain an owner link) in a test failure.
export async function waitForFixtureServer(proc, dir, port, quiet) {
  const base = "http://127.0.0.1:" + port;
  let stdout = "",
    stderr = "",
    timer;
  const exited = once(proc, "close");
  const failed = exited.then(
    ([code, signal]) => {
      const error = new Error(
        "Fixture server exited before readiness (" + (signal || code) + ")",
      );
      if (
        code !== null &&
        code !== 0 &&
        stderr.trim() ===
          "bloodwaffle: Cannot listen on " + base + ". Check the port."
      ) {
        error.code = "EADDRINUSE";
        error.message += ": port already in use";
      } else if (/^bloodwaffle: .*\b(site|snapshot)\b/i.test(stderr)) {
        error.message += ": site snapshot rejected";
      }
      throw error;
    },
    (error) => {
      throw new Error("Fixture server could not start (" + error.code + ")");
    },
  );
  const announced = new Promise((resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error("Fixture server did not announce readiness in 15 seconds"),
        ),
      15000,
    );
    proc.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(0, 4096);
    });
    proc.stdout.on("data", (chunk) => {
      stdout = (stdout + chunk).slice(-4096);
      if (!stdout.includes("Bloodwaffle at " + base + "\n")) return;
      if (quiet && stdout.includes("#owner="))
        return reject(new Error("Unexpected sign-in link in quiet mode"));
      const link = stdout.match(/#owner=([a-f0-9]{64})\n/);
      if (quiet || link) resolve(link?.[1]);
    });
  });
  try {
    const link = await Promise.race([announced, failed]);
    clearTimeout(timer);
    const metadata = await readFile(join(dir, "server.json"), "utf8")
      .then(JSON.parse)
      .catch(() => null);
    if (
      metadata?.pid !== proc.pid ||
      metadata?.base !== base ||
      proc.exitCode !== null ||
      proc.signalCode
    )
      throw new Error("Fixture listener ownership changed");
    const healthy = fetch(base + "/health", {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
      .then(
        async (reply) => reply.ok && (await reply.text()) === "bloodwaffle\n",
      )
      .catch(() => false);
    if (!(await Promise.race([healthy, failed])))
      throw new Error("Fixture server failed its readiness check");
    return { port, proc, exited, link };
  } catch (error) {
    if (proc.pid && proc.exitCode === null && !proc.signalCode)
      proc.kill("SIGKILL");
    await exited.catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    stdout = stderr = "";
    for (const pipe of [proc.stdout, proc.stderr]) {
      pipe.removeAllListeners("data");
      pipe.resume();
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  console.log(await fixturePort());
