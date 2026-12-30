import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

function checkout(t) {
  const cwd = mkdtempSync(join(tmpdir(), "bw-build-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  for (const file of ["scripts", "package.blood", "package.lock", "src", "web"])
    cpSync(file, join(cwd, file), {
      recursive: true,
      filter: (path) => path !== "web/vendor",
    });
  symlinkSync(resolve("node_modules"), join(cwd, "node_modules"));
  const file = join(cwd, "working-cli");
  writeFileSync(file, "known-good");
  // A compiler failure after output creation must leave the published CLI intact.
  writeFileSync(
    join(cwd, "blood"),
    '#!/bin/sh\nfor output in "$@"; do :; done\nprintf partial > "$output"\nexit 86\n',
    { mode: 0o700 },
  );
  const run = (TARGET) =>
    spawnSync(process.execPath, ["scripts/build.mjs"], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        TARGET,
        BW_BINARY: file,
        PATH: cwd + ":" + process.env.PATH,
      },
    });
  return { cwd, file, run };
}

test("unrecognised or incompatible targets fail before copying assets", (t) => {
  const { cwd, file, run } = checkout(t);
  for (const target of [
    "arm64_typo",
    "darwin_amd64",
    process.platform === "linux" ? "darwin_arm64" : "linux_arm64",
  ]) {
    const result = run(target);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unsupported TARGET/);
    assert(!existsSync(join(cwd, "web/vendor")));
    assert.equal(readFileSync(file, "utf8"), "known-good");
  }
});

test("a failed standalone build and unsafe raw strings preserve a working binary", (t) => {
  const { cwd, file, run } = checkout(t);
  const failed = run("");
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /86/);
  assert.equal(readFileSync(file, "utf8"), "known-good");
  writeFileSync(join(cwd, "web/index.html"), 'unsafe"###');
  assert.match(run("").stderr, /Cannot embed index\.html/);
  assert.equal(readFileSync(file, "utf8"), "known-good");
});
