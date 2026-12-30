import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { launchFixtureServer, withDesktopPort } from "./fixture-port.mjs";
import { agent, setup } from "./fixture.mjs";

async function environment(t) {
  const HOME = await mkdtemp(join(tmpdir(), "bw-launch-test-"));
  t.after(() => rm(HOME, { force: true, recursive: true }));
  const env = {
    HOME,
    BLOODWAFFLE_DIR: join(HOME, "data"),
    BLOODWAFFLE_FOLDER: join(HOME, "project"),
  };
  await mkdir(env.BLOODWAFFLE_FOLDER);
  return env;
}

test("parallel fixtures retry only their own bind error and never contact the blocker", async (t) => {
  let contacted = false;
  const blocker = createServer((socket) => {
    contacted = true;
    socket.destroy();
  });
  blocker.listen(0, "127.0.0.1");
  await once(blocker, "listening");
  t.after(() => blocker.close());
  const active = [];
  try {
    const ports = await Promise.all(
      [0, 1].map(async () => {
        const env = await environment(t);
        const { proc, port, exited } = await launchFixtureServer(
          resolve(process.env.BW_BINARY || "bloodwaffle"),
          env,
          blocker.address().port,
        );
        active.push({ proc, exited });
        assert.notEqual(port, blocker.address().port);
        const result = await fetch("http://127.0.0.1:" + port + "/health");
        assert.equal(result.status, 200);
        return port;
      }),
    );
    assert.notEqual(ports[0], ports[1]);
    assert(!contacted);
  } finally {
    for (const { proc, exited } of active) {
      proc.kill("SIGTERM");
      assert.equal((await exited)[0], 0);
    }
  }
});

test("an early exit reports the status promptly without exposing owner links", async (t) => {
  const env = await environment(t);
  const executable = join(env.HOME, "fail");
  await writeFile(
    executable,
    "#!/bin/sh\necho '#owner=private' >&2\nexit 42\n",
    { mode: 0o700 },
  );
  const now = Date.now();
  await assert.rejects(launchFixtureServer(executable, env), (error) => {
    assert.match(error.message, /exited.*42/);
    assert.doesNotMatch(error.message, /private|owner/);
    return true;
  });
  assert(Date.now() - now < 3000);
});

test("the browser fixture waits for slow startup and drains diagnostic output", async (t) => {
  const { HOME } = await environment(t);
  const executable = join(HOME, "slow");
  await symlink(
    resolve(process.env.BW_BINARY || "bloodwaffle"),
    join(HOME, "real"),
  );
  await writeFile(
    executable,
    '#!/bin/sh\ndd if=/dev/zero bs=65536 count=6 >&2\nsleep 1\nexec "$(dirname "$0")/real" "$@"\n',
    { mode: 0o700 },
  );
  const { call } = await agent(t, { executable });
  assert.equal((await call("state", { id: 2 })).selected, 2);
});

test("the browser fixture reports early exits without logging credentials", async (t) => {
  const { HOME } = await environment(t);
  const executable = join(HOME, "fail");
  await writeFile(
    executable,
    "#!/bin/sh\necho 'sensitive output'\necho '#owner=private' >&2\nexit 42\n",
    { mode: 0o700 },
  );
  const now = Date.now();
  await assert.rejects(setup(t, { executable }), (error) => {
    assert.match(error.message, /exited.*42/);
    assert.doesNotMatch(error.message, /private|owner|sensitive/);
    return true;
  });
  await writeFile(executable, "#!/bin/sh\nkill -TERM $$\n");
  await assert.rejects(setup(t, { executable }), /exited.*SIGTERM/);
  await assert.rejects(
    setup(t, { executable: join(HOME, "private-missing") }),
    (error) => {
      assert.match(error.message, /could not start.*ENOENT/);
      assert.doesNotMatch(error.message, /private/);
      return true;
    },
  );
  assert(Date.now() - now < 3000);
});

test("the browser fixture never accepts an unrelated listener or a banner alone", async (t) => {
  const { HOME } = await environment(t);
  const executable = join(HOME, "misleading");
  let contacted = false;
  const blocker = createServer((socket) => {
    contacted = true;
    socket.destroy();
  });
  blocker.listen(0, "127.0.0.1");
  await once(blocker, "listening");
  t.after(() => blocker.close());
  const firstPort = blocker.address().port;
  await writeFile(
    executable,
    "#!/bin/sh\necho 'Bloodwaffle at http://127.0.0.1:" +
      firstPort +
      "'\necho '#owner=" +
      "a".repeat(64) +
      "'\nexec sleep 15\n",
    { mode: 0o700 },
  );
  await assert.rejects(setup(t, { executable, firstPort }), /ownership/);
  assert(!contacted);
});

test("only a fresh listen failure retries a desktop launch", async (t) => {
  const env = await environment(t);
  await mkdir(env.BLOODWAFFLE_DIR);
  const seen = [];
  await withDesktopPort(env, async (selected) => {
    seen.push(selected.BLOODWAFFLE_PORT);
    if (seen.length === 1) {
      await writeFile(
        join(env.BLOODWAFFLE_DIR, "operations.json"),
        JSON.stringify([{ operation: "startup", outcome: "listen-failed" }]),
      );
      throw new Error("failed on first port");
    }
  });
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0], seen[1]);
  let attempts = 0;
  await assert.rejects(
    withDesktopPort(env, async () => {
      attempts++;
      throw new Error("unrelated");
    }),
    /unrelated/,
  );
  assert.equal(attempts, 1);
});
