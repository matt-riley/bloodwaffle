// Run only on a credential-free runner, after verifying the archive digest.
// Keep everything, including shell startup files, in an isolated home.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launchFixtureServer } from "./fixture-port.mjs";
import { repository } from "./fixture.mjs";

const root = resolve(process.argv[2]);
const tag = process.argv[3];
assert.match(tag, /^v\d+\.\d+\.\d+$/);
const cli = join(root, "bloodwaffle");
const mac = join(root, "Bloodwaffle.app/Contents/MacOS");
const server = join(mac, "bloodwaffle-server");
const home = realpathSync(mkdtempSync(join(tmpdir(), "bw-download-")));
const dir = join(home, "site");
const project = join(home, "project");
const env = {
  HOME: home,
  TMPDIR: home,
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  SHELL: "/bin/sh",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  BLOODWAFFLE_DIR: dir,
  BLOODWAFFLE_FOLDER: project,
};

function run(file, args, label) {
  const result = spawnSync(file, args, {
    cwd: home,
    encoding: "utf8",
    env,
    timeout: 5000,
    killSignal: "SIGKILL",
  });
  assert.equal(result.status, 0, label + " failed");
  return result.stdout.trim();
}

function version(file, label) {
  assert(existsSync(file), label + " is missing");
  assert(
    run(file, ["--version"], label) === "bloodwaffle " + tag.slice(1),
    label + " version mismatch",
  );
}

async function exercise({ port, proc }) {
  const base = "http://127.0.0.1:" + port;
  const deadline = AbortSignal.timeout(20000);
  let token = "";
  async function call(op, options) {
    for (;;) {
      assert(
        proc.exitCode === null && !proc.signalCode,
        "Fixture exited during " + op,
      );
      const response = await fetch(base + "/api", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: base,
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify({ op, ...options }),
        redirect: "error",
        signal: deadline,
      });
      if (op === "changes" && response.status === 202) {
        const { pending } = await response.json();
        assert(pending, "Missing Git review ticket");
        options = { id: 2, token: pending };
        await delay(35);
        continue;
      }
      assert.equal(response.status, 200, op + " failed");
      return response.json();
    }
  }
  const link = run(cli, ["login", "--dir", dir], "owner login");
  assert(
    link.startsWith(base + "/#owner="),
    "Owner link is not local to the fixture",
  );
  ({ token } = await call("join", {
    kind: "owner",
    token: link.split("#owner=")[1],
  }));
  assert(token, "Missing session");
  const shell = await call("term-open", { id: 2 });
  const tty = { id: 2, token: shell.token, subject: 80, version: 24 };
  try {
    let output = "";
    for (let serial = 1; ; serial++) {
      const text =
        serial === 1 ? "printf 'ready-%s\\n' terminal | tee proof.txt\r" : "";
      const result = await call("term", { ...tty, serial, text });
      assert.equal(result.serial, serial);
      output += Buffer.from(result.data || "", "base64").toString();
      if (output.includes("ready-terminal")) break;
      assert(!result.ended && output.length < 65536, "No terminal output");
      await delay(35);
    }
    assert.equal(
      readFileSync(join(project, "proof.txt"), "utf8"),
      "ready-terminal\n",
    );
  } finally {
    await call("term-close", tty);
  }
  const review = await call("changes", {
    id: 2,
    text: "note.txt",
    folder: project,
  });
  assert.match(review.patch, /\+Another\n/);
  assert(review.files.some((file) => file.path === "note.txt"));
}

try {
  version(cli, "standalone CLI");
  version(server, "bundled server");
  mkdirSync(project);
  const git = await repository(project);
  const before = git("diff", "--", "note.txt");
  execFileSync(
    process.execPath,
    ["tests/mac-smoke.mjs", join(mac, "Bloodwaffle")],
    {
      env,
      stdio: "inherit",
      timeout: 75000,
      killSignal: "SIGKILL",
    },
  );
  assert(statSync(join(dir, "site.json")).size > 0);
  assert(
    !existsSync(join(dir, "server.json")),
    "Launcher left a server running",
  );
  const fixture = await launchFixtureServer(server, env);
  try {
    await exercise(fixture);
    assert.deepEqual(git("diff", "--", "note.txt"), before);
    run(cli, ["stop", "--dir", dir], "CLI stop");
    const timer = setTimeout(() => fixture.proc.kill("SIGKILL"), 5000);
    try {
      assert.deepEqual(
        await fixture.exited,
        [0, null],
        "Server failed to stop cleanly",
      );
    } finally {
      clearTimeout(timer);
    }
    assert(!existsSync(join(dir, "server.json")));
  } finally {
    if (fixture.proc.exitCode === null && !fixture.proc.signalCode)
      fixture.proc.kill("SIGKILL");
    await fixture.exited;
  }
  console.log(
    "Verified " +
      tag +
      " CLI, bundled server, navigation, terminal, local Git review and shutdown",
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}
