import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publish } from "../scripts/publish.mjs";

const commit = "a".repeat(40);
const other = "b".repeat(40);
const tag = "v0.1.0";
const env = {
  TAG: tag,
  GITHUB_SHA: commit,
  GITHUB_REF: "refs/heads/main",
  GITHUB_REPOSITORY: "example/demo",
};
const rebuild = { ...env, GITHUB_REF: "refs/tags/" + tag, RELEASE_SHA: commit };
function fixture(
  t,
  {
    sha = commit,
    isDraft = true,
    target = commit,
    version = "0.1.0",
    failUpload = false,
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "waffle-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const gh = (...args) => {
    if (args[0] === "api" && args[1].includes("/commits/")) return sha;
    if (args[0] === "api" && args[1].includes("/contents/")) return version;
    if (args[0] === "release" && args[1] === "view")
      return JSON.stringify({ isDraft, targetCommitish: target });
    calls.push(args);
    if (failUpload && args[1] === "upload") throw new Error("interrupted");
  };
  const bundle = (source = commit, app = true) => {
    for (const name of [
      "COMMIT",
      "version.txt",
      "LICENSE",
      "README.md",
      "bloodwaffle",
      "notices/Earendil-LICENSE",
      "notices/LICENSE",
      "notices/LICENSE-fit",
      "notices/LICENSE-xterm",
      "notices/THIRD-PARTY-NOTICES.md",
      "notices/UNICODE-LICENSE.txt",
      "Bloodwaffle.app/Contents/MacOS/Bloodwaffle",
      "Bloodwaffle.app/Contents/MacOS/bloodwaffle-server",
    ]) {
      const file = join(dir, name);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(
        file,
        name === "COMMIT"
          ? source
          : name === "version.txt"
            ? version
            : "fixture",
      );
    }
    for (const os of ["darwin", "linux"])
      for (const arch of ["amd64", "arm64"]) {
        const paths = [
          "COMMIT",
          "version.txt",
          "LICENSE",
          "README.md",
          "bloodwaffle",
          "notices",
        ];
        if (os === "darwin" && app) paths.push("Bloodwaffle.app");
        execFileSync(
          "tar",
          ["-czf", "bloodwaffle_" + os + "_" + arch + ".tar.gz", ...paths],
          { cwd: dir },
        );
      }
    writeFileSync(join(dir, "unrelated.tar.gz"), "do not upload");
  };
  return { calls, gh, dir, bundle };
}

test("only a matching tagged draft may receive the four checked archives", (t) => {
  const { dir, gh, calls, bundle } = fixture(t);
  bundle();
  publish(env, gh, dir);
  const lines = readFileSync(join(dir, "checksums.txt"), "utf8")
    .trim()
    .split("\n");
  assert.equal(lines.length, 4);
  for (const line of lines)
    assert.match(
      line,
      /^[a-f0-9]{64}  bloodwaffle_(linux|darwin)_(amd64|arm64)\.tar\.gz$/,
    );
  assert.deepEqual(
    calls.map((c) => c[1]),
    ["upload", "edit"],
  );
  assert.equal(calls[0].filter((n) => n.endsWith(".tar.gz")).length, 4);
  assert(!calls[0].some((n) => n.includes("unrelated")));
  assert(calls[1].includes("--draft=false"));
});

test("a stale main run only requests a fresh build on the exact tag", (t) => {
  const { gh, dir, calls } = fixture(t);
  publish({ ...env, GITHUB_SHA: other }, gh, dir);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ["workflow", "run", "release.yml"]);
  assert(calls[0].includes("release_sha=" + commit));
  assert(calls[0].includes(tag));
});

test("an unexpected tag, ref, draft or version leaves GitHub unchanged", (t) => {
  for (const options of [
    { target: other },
    { isDraft: false },
    { version: "1.0.0" },
    { sha: "abbrev" },
  ]) {
    const { dir, gh, calls } = fixture(t, options);
    assert.throws(() => publish(env, gh, dir), /draft|version|commit/i);
    assert.deepEqual(calls, []);
  }
  const { dir, gh, calls } = fixture(t);
  for (const bad of [
    { ...env, TAG: "v1; false" },
    { ...rebuild, GITHUB_SHA: other },
    { ...rebuild, RELEASE_SHA: other },
    { ...rebuild, GITHUB_REF: "refs/heads/test" },
  ]) {
    assert.throws(() => publish(bad, gh, dir), /tag|commit|ref/i);
  }
  assert.deepEqual(calls, []);
});

test("an incomplete, stale or broken upload never publishes a release", (t) => {
  const { dir, gh, calls, bundle } = fixture(t, { failUpload: true });
  assert.throws(() => publish(rebuild, gh, dir));
  bundle(other);
  assert.throws(() => publish(rebuild, gh, dir), /commit/i);
  bundle(commit, false);
  assert.throws(() => publish(rebuild, gh, dir), /Bloodwaffle.app/);
  assert.deepEqual(calls, []);
  bundle();
  assert.throws(() => publish(rebuild, gh, dir), /interrupted/);
  assert.deepEqual(
    calls.map((c) => c[1]),
    ["upload"],
  );
});
