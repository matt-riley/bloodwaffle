// Use a real bundled server, a disposable home and a port held for the
// whole test. No child diagnostic text is included in assertion failures.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { withDesktopPort } from "./fixture-port.mjs";

test("the archive smoke retries an occupied port without contacting its listener", async (t) => {
  const HOME = await mkdtemp(join(tmpdir(), "bw-busy-"));
  let contacted = false;
  const blocker = createServer((socket) => {
    contacted = true;
    socket.destroy();
  });
  t.after(async () => {
    blocker.close();
    await rm(HOME, { force: true, recursive: true });
  });
  blocker.listen(0, "127.0.0.1");
  await once(blocker, "listening");
  const ports = [];
  await withDesktopPort(
    {
      ...process.env,
      HOME,
      BLOODWAFFLE_DIR: join(HOME, "site"),
      BLOODWAFFLE_FOLDER: join(HOME, "project"),
    },
    async (env) => {
      ports.push(Number(env.BLOODWAFFLE_PORT));
      const app = spawnSync(
        resolve("build/Bloodwaffle.app/Contents/MacOS/Bloodwaffle"),
        ["--smoke-test"],
        { env, timeout: 20000, encoding: "utf8" },
      );
      assert(!/#owner=/.test(app.stdout + app.stderr));
      if (app.status !== 0)
        throw new Error("Desktop exited " + (app.signal || app.status));
    },
    blocker.address().port,
  );
  assert.equal(ports.length, 2);
  assert.equal(ports[0], blocker.address().port);
  assert.notEqual(ports[0], ports[1]);
  await new Promise(setImmediate);
  assert(!contacted);
});

test("Mac launch failures use bounded, private categories even when the site is unavailable", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "bw-launch-"));
  const blocker = createServer();
  t.after(async () => {
    blocker.close();
    await rm(home, { recursive: true, force: true });
  });
  blocker.listen(0, "127.0.0.1");
  await once(blocker, "listening");
  const site = join(home, "private-fixture");
  const file = join(home, ".bloodwaffle-logs", "native-startup.json");
  const launch = (dir, enabled = "1") => {
    const child = spawnSync(
      resolve("build/Bloodwaffle.app/Contents/MacOS/Bloodwaffle"),
      ["--smoke-test"],
      {
        env: {
          ...process.env,
          HOME: home,
          BLOODWAFFLE_DIR: dir,
          BLOODWAFFLE_FOLDER: join(home, "project"),
          BLOODWAFFLE_PORT: String(blocker.address().port),
          BLOODWAFFLE_OPERATIONAL_EVENTS: enabled,
          SYNTHETIC_PROVIDER_KEY: "fixture-never-print-this",
        },
        timeout: 20000,
        encoding: "utf8",
      },
    );
    assert.equal(child.status, 1);
    assert.ok(!/fixture|#owner=/.test(child.stdout + child.stderr));
  };
  launch(site, "");
  await assert.rejects(stat(file), { code: "ENOENT" });
  launch(site);
  const event = JSON.parse(await readFile(file, "utf8")).at(-1);
  assert.deepEqual(Object.keys(event).sort(), ["stage", "status", "time"]);
  assert.equal(event.stage, "server-exited");
  assert.equal(event.status, 1);
  assert.ok(Number.isSafeInteger(event.time));
  const server = JSON.parse(
    await readFile(join(site, "operations.json"), "utf8"),
  );
  assert.equal(server.at(-1).operation, "startup");
  assert.equal(server.at(-1).outcome, "listen-failed");
  const unavailable = join(home, "unavailable");
  await writeFile(unavailable, "fixture-not-a-directory");
  const seeded = Array.from({ length: 31 }, (_, i) => ({
    stage: "site-unavailable",
    status: 1,
    time: event.time - 31 + i,
  }));
  await writeFile(file, JSON.stringify(seeded), { mode: 0o600 });
  for (let i = 0; i < 3; i++) launch(unavailable);
  const info = await stat(file);
  assert.equal(info.mode & 0o777, 0o600);
  assert.equal(
    (await stat(join(home, ".bloodwaffle-logs"))).mode & 0o777,
    0o700,
  );
  assert.ok(info.size <= 16384);
  const entries = JSON.parse(await readFile(file, "utf8"));
  assert.equal(entries.length, 32);
  assert.ok(entries[0].time > seeded[0].time);
  for (const entry of entries) {
    assert.deepEqual(entry, {
      stage: "site-unavailable",
      status: 1,
      time: entry.time,
    });
    assert.ok(Number.isSafeInteger(entry.time));
  }
  await rm(file);
  await symlink(unavailable, file);
  launch(site);
  assert.equal(await readFile(unavailable, "utf8"), "fixture-not-a-directory");
});
