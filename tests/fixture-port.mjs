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
    const base = "http://127.0.0.1:" + port;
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
    let stdout = "",
      stderr = "";
    proc.stdout.on("data", (chunk) => {
      stdout = (stdout + chunk).slice(-4096);
    });
    proc.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-4096);
    });
    const exited = once(proc, "close");
    let timer;
    try {
      await new Promise((resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                "Fixture server did not report readiness in 10 seconds",
              ),
            ),
          10000,
        );
        proc.stdout.on("data", () => {
          if (stdout.includes("Bloodwaffle at " + base + "\n")) resolve();
        });
        exited.then(([code, signal]) => {
          const error = new Error(
            "Fixture server exited before readiness (" + (signal || code) + ")",
          );
          if (
            code !== 0 &&
            stderr.trim() ===
              "bloodwaffle: Cannot listen on " + base + ". Check the port."
          )
            error.code = "EADDRINUSE";
          reject(error);
        }, reject);
      });
      const metadata = JSON.parse(
        await readFile(join(dir, "server.json"), "utf8"),
      );
      if (
        metadata.pid !== proc.pid ||
        metadata.base !== base ||
        proc.exitCode !== null ||
        proc.signalCode
      )
        throw new Error("Fixture listener ownership changed");
      return { port, proc, exited };
    } catch (error) {
      if (proc.pid && proc.exitCode === null && !proc.signalCode)
        proc.kill("SIGKILL");
      await exited.catch(() => {});
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }, firstPort);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  console.log(await fixturePort());
