import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publish, releaseTarget, verifyArchives } from "../scripts/publish.mjs";
import { renderCask } from "../scripts/homebrew.mjs";

const commit = "a".repeat(40);
const other = "b".repeat(40);
const tag = "v0.1.0";
const env = {
  TAG: tag,
  GITHUB_SHA: commit,
  GITHUB_REF: "refs/heads/main",
  GITHUB_REPOSITORY: "example/demo",
  MACOS_SIGNING: "enabled",
};
const tagged = { ...env, GITHUB_REF: "refs/tags/" + tag };
const rebuild = {
  ...env,
  TAG: "",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_SHA: other,
  RELEASE_SHA: commit,
};
function fixture(
  t,
  {
    sha = commit,
    isDraft = true,
    target = commit,
    version = "0.1.0",
    failUpload = false,
    failPublish = false,
    compare = "ahead",
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "waffle-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const gh = (...args) => {
    if (args[0] === "api" && args[1].includes("/commits/")) return sha;
    if (args[0] === "api" && args[1].includes("/contents/")) return version;
    if (args[0] === "api" && args[1].includes("/compare/")) {
      assert.equal(
        args[1],
        "repos/example/demo/compare/" + commit + "..." + other,
      );
      return compare;
    }
    if (args[0] === "release" && args[1] === "view")
      return JSON.stringify({ isDraft, targetCommitish: target });
    calls.push(args);
    if (failUpload && args[1] === "upload") throw new Error("interrupted");
    if (failPublish && args[1] === "edit") throw new Error("still a draft");
  };
  const bundle = (source = commit, app = true, fault = "") => {
    for (const name of [
      "COMMIT",
      "version.txt",
      "LICENSE",
      "README.md",
      "bloodwaffle",
      "notices/Earendil-LICENSE",
      "notices/Blood-LICENSE",
      "notices/LICENSE-fit",
      "notices/LICENSE-xterm",
      "notices/THIRD-PARTY-NOTICES.md",
      "notices/UNICODE-LICENSE.txt",
      "Bloodwaffle.app/Contents/Info.plist",
      "Bloodwaffle.app/Contents/Resources/Bloodwaffle.icns",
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
    const notice = [
      "LICENSE",
      "Blood-LICENSE",
      "Earendil-LICENSE",
      "LICENSE-fit",
      "LICENSE-xterm",
      "THIRD-PARTY-NOTICES.md",
      "UNICODE-LICENSE.txt",
    ]
      .map((name) => "----- " + name + " -----\nfixture\n")
      .join("");
    writeFileSync(
      join(dir, "NOTICE.txt"),
      fault === "cli-notice" ? "incomplete" : notice,
    );
    writeFileSync(
      join(dir, "Bloodwaffle.app/Contents/Resources/NOTICE.txt"),
      fault === "app-notice" ? "incomplete" : notice,
    );
    for (const os of ["darwin", "linux"])
      for (const arch of ["amd64", "arm64"]) {
        const cli = join(dir, "bloodwaffle");
        if (os === "linux") {
          const header = Buffer.alloc(64);
          header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
          header.writeUInt16LE(3, 16);
          header.writeUInt16LE(
            (arch === "amd64") !== (fault === "swapped") ? 62 : 183,
            18,
          );
          header.writeUInt32LE(1, 20);
          header.writeUInt16LE(64, 52);
          writeFileSync(cli, fault === "invalid" ? "not ELF" : header);
        } else writeFileSync(cli, os + "-" + arch);
        chmodSync(cli, os === "linux" && fault === "mode" ? 0o644 : 0o755);
        const paths = [
          "COMMIT",
          "version.txt",
          "LICENSE",
          "README.md",
          "bloodwaffle",
          "notices",
          "NOTICE.txt",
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
  const signed = (args) => {
    const result = { ...args };
    for (const cpu of ["arm64", "amd64"])
      result["SIGNED_" + cpu.toUpperCase()] = createHash("sha256")
        .update(
          readFileSync(join(dir, "bloodwaffle_darwin_" + cpu + ".tar.gz")),
        )
        .digest("hex");
    return result;
  };
  return { calls, gh, dir, bundle, signed };
}

test("publication rejects swapped architectures, invalid ELF files and lost execute bits", (t) => {
  const { dir, bundle } = fixture(t);
  for (const fault of ["swapped", "invalid", "mode"]) {
    bundle(commit, true, fault);
    assert.throws(
      () => verifyArchives(dir, commit, "0.1.0", ["linux"]),
      fault === "mode" ? /executable/ : /ELF/,
    );
  }
});

test("publication requires complete installable notices in both packages", (t) => {
  const { dir, bundle } = fixture(t);
  for (const fault of ["cli-notice", "app-notice"]) {
    bundle(commit, true, fault);
    assert.throws(() => verifyArchives(dir, commit, "0.1.0"), /NOTICE/);
  }
});

test("only a matching tagged draft may receive the four checked archives", (t) => {
  const { dir, gh, calls, bundle, signed } = fixture(t);
  bundle();
  publish(signed(env), gh, dir);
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
    ["upload", "edit", "run"],
  );
  assert.equal(calls[0].filter((n) => n.endsWith(".tar.gz")).length, 4);
  assert(!calls[0].some((n) => n.includes("unrelated")));
  assert(calls[1].includes("--draft=false"));
  assert.deepEqual(calls[2], [
    "workflow",
    "run",
    "homebrew.yml",
    "--repo",
    env.GITHUB_REPOSITORY,
    "--ref",
    tag,
  ]);
});

test("a main-branch rebuild starts Homebrew only after the draft is public", (t) => {
  for (const failPublish of [true, false]) {
    const { dir, gh, calls, bundle, signed } = fixture(t, { failPublish });
    bundle();
    if (failPublish) {
      assert.throws(() => publish(signed(rebuild), gh, dir), /still a draft/);
      assert.deepEqual(
        calls.map((c) => c[1]),
        ["upload", "edit"],
      );
    } else {
      publish(signed(rebuild), gh, dir);
      assert.deepEqual(
        calls.map((c) => c[1]),
        ["upload", "edit", "run"],
      );
      assert.equal(calls[2][2], "homebrew.yml");
      assert.deepEqual(calls[2].slice(-2), ["--ref", tag]);
    }
  }
});

test("a stale main run requests the exact tag commit via the trusted branch", (t) => {
  const { gh, dir, calls } = fixture(t);
  publish({ ...env, GITHUB_SHA: other }, gh, dir);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ["workflow", "run", "release.yml"]);
  assert(calls[0].includes("release_sha=" + commit));
  assert.equal(calls[0][calls[0].indexOf("--ref") + 1], "main");
});

test("signing is restricted to a matching release on main or its history", (t) => {
  const { gh, calls } = fixture(t);
  for (const args of [env, rebuild])
    assert.deepEqual(releaseTarget(args, gh), {
      tag,
      sha: commit,
      version: "0.1.0",
    });
  assert.throws(() => releaseTarget(tagged, gh), /main/);
  assert.throws(
    () => releaseTarget({ ...rebuild, RELEASE_SHA: "refs/heads/work" }, gh),
    /commit/,
  );
  for (const compare of ["behind", "diverged"]) {
    const detached = fixture(t, { compare });
    assert.throws(() => releaseTarget(rebuild, detached.gh), /main/);
  }
  assert.deepEqual(calls, []);
});

test("neither unsigned CI artifacts nor a substituted Mac archive may be published", (t) => {
  const { dir, gh, calls, bundle, signed } = fixture(t);
  bundle();
  assert.throws(() => publish(env, gh, dir), /signed/i);
  for (const field of ["SIGNED_ARM64", "SIGNED_AMD64"]) {
    assert.throws(
      () => publish({ ...signed(env), [field]: "0".repeat(64) }, gh, dir),
      /signed/i,
    );
  }
  assert.deepEqual(calls, []);
});

test("only an explicit disabled setting permits publishing ad-hoc archives", (t) => {
  const { dir, gh, calls, bundle } = fixture(t);
  bundle();
  for (const mode of [undefined, "", "false", "enable"]) {
    assert.throws(
      () => publish({ ...env, MACOS_SIGNING: mode }, gh, dir),
      /MACOS_SIGNING/,
    );
  }
  assert.deepEqual(calls, []);
  publish({ ...env, MACOS_SIGNING: "disabled" }, gh, dir);
  assert.deepEqual(
    calls.map((c) => c[1]),
    ["upload", "edit", "run"],
  );
  const cask = renderCask(tagged, release, dir, () => ({ notarised: false }));
  assert.match(cask, /ad-hoc signed/);
  assert.match(cask, /Gatekeeper may block it/);
  assert.throws(
    () =>
      renderCask(tagged, release, dir, () => {
        throw new Error("invalid ticket");
      }),
    /invalid ticket/,
  );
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
    { ...rebuild, GITHUB_EVENT_NAME: "pull_request" },
    { ...rebuild, RELEASE_SHA: other },
    { ...rebuild, GITHUB_REF: "refs/heads/test" },
  ]) {
    assert.throws(() => publish(bad, gh, dir), /tag|commit|ref/i);
  }
  assert.deepEqual(calls, []);
});

test("an incomplete, stale or broken upload never publishes a release", (t) => {
  const { dir, gh, calls, bundle, signed } = fixture(t, { failUpload: true });
  assert.throws(() => publish(rebuild, gh, dir));
  bundle(other);
  assert.throws(() => publish(rebuild, gh, dir), /commit/i);
  bundle(commit, false);
  assert.throws(() => publish(rebuild, gh, dir), /Bloodwaffle.app/);
  assert.deepEqual(calls, []);
  bundle();
  assert.throws(() => publish(signed(rebuild), gh, dir), /interrupted/);
  assert.deepEqual(
    calls.map((c) => c[1]),
    ["upload"],
  );
});

const release = {
  tag_name: tag,
  target_commitish: commit,
  draft: false,
  prerelease: false,
};

test("the Mac cask selects the matching app archive for each CPU", (t) => {
  const { dir, gh, bundle, signed } = fixture(t);
  bundle();
  publish(signed(env), gh, dir);
  const cask = renderCask(tagged, release, dir, () => ({ notarised: true }));
  assert.match(cask, /^cask "bloodwaffle-app" do$/m);
  assert.match(cask, /version "0\.1\.0"/);
  assert.match(cask, /depends_on macos: :sequoia/);
  assert.match(cask, /^  app "Bloodwaffle\.app"$/m);
  assert.doesNotMatch(cask, /^\s*(binary|zap|preflight|postflight) /m);
  assert.doesNotMatch(cask, /ad-hoc|quarantine: false|xattr/);
  const url = cask.match(/^\s*url "([^"]+)"/m)[1];
  for (const [cpu, target] of [
    ["arm", "arm64"],
    ["intel", "amd64"],
  ]) {
    const file = "bloodwaffle_darwin_" + target + ".tar.gz";
    const digest = createHash("sha256")
      .update(readFileSync(join(dir, file)))
      .digest("hex");
    assert(cask.includes(cpu + ': "' + target + '"'));
    assert.match(cask, new RegExp(cpu + ':\\s+"' + digest + '"'));
    assert.equal(
      url.replace("#{version}", "0.1.0").replace("#{arch}", target),
      "https://github.com/matt-riley/bloodwaffle/releases/download/v0.1.0/" +
        file +
        "?download=1",
    );
  }
});

test("Homebrew refuses stale tags, unpublished releases and mismatched content", (t) => {
  const { dir, gh, bundle, signed } = fixture(t);
  bundle();
  publish(signed(env), gh, dir);
  for (const change of [
    { draft: true },
    { prerelease: true },
    { tag_name: "v0.2.0" },
    { target_commitish: other },
  ]) {
    assert.throws(
      () => renderCask(tagged, { ...release, ...change }, dir),
      /release/i,
    );
  }
  assert.throws(() => renderCask(env, release, dir), /tag/i);
  assert.throws(
    () =>
      renderCask(
        { ...tagged, GITHUB_REF: "refs/tags/v0.1.0-rc" },
        { ...release, tag_name: "v0.1.0-rc" },
        dir,
      ),
    /tag/i,
  );
  const manifest = join(dir, "checksums.txt");
  const hashes = readFileSync(manifest, "utf8");
  writeFileSync(manifest, hashes.replace(/[a-f0-9]{64}/, "0".repeat(64)));
  assert.throws(() => renderCask(tagged, release, dir), /checksum/i);
  writeFileSync(manifest, hashes);
  bundle(other);
  assert.throws(() => renderCask(tagged, release, dir), /commit/i);
  bundle(commit, false);
  assert.throws(() => renderCask(tagged, release, dir), /Bloodwaffle.app/);
});

test("Release Please tracks both Mac bundle versions in the source plist", () => {
  const version = readFileSync("version.txt", "utf8").trim();
  const plist = readFileSync("mac/Info.plist", "utf8");
  for (const key of ["CFBundleShortVersionString", "CFBundleVersion"]) {
    const line = plist
      .split("\n")
      .find((s) => s.includes("<key>" + key + "</key>"));
    assert(line.includes("<string>" + version + "</string>"));
    assert(line.includes("x-release-please-version"));
  }
  const config = JSON.parse(readFileSync("release-please-config.json", "utf8"));
  assert(config.packages["."]["extra-files"].includes("mac/Info.plist"));
});
