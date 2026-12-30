import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as releases from "../scripts/publish.mjs";
import { publish, releaseTarget, verifyArchives } from "../scripts/publish.mjs";
import { renderTap, renderTapFromApi } from "../scripts/homebrew.mjs";
import * as mac from "../scripts/sign-macos.mjs";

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
    history = [],
    dispatchID = "901",
    latest = "v" + version,
    compare = "ahead",
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "waffle-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const remote = {
    tag_name: "v" + version,
    target_commitish: target,
    draft: isDraft,
    prerelease: false,
    assets: [],
  };
  const gh = (...args) => {
    if (args[0] === "api" && args.includes("--slurp")) {
      assert(args.includes("--paginate"));
      return JSON.stringify([[remote], history]);
    }
    if (args[0] === "api" && args[1].endsWith("/releases/latest"))
      return latest;
    if (args[0] === "release" && args[1] === "download")
      return readFileSync(join(dir, "checksums.txt"), "utf8").trimEnd();
    if (args[0] === "api" && args[1].includes("/dispatches")) {
      assert(args.includes("X-GitHub-Api-Version: 2026-03-10"));
      calls.push(["api", "dispatch", ...args.slice(1)]);
      return dispatchID;
    }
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
      return JSON.stringify({
        isDraft: remote.draft,
        targetCommitish: target,
        isPrerelease: remote.prerelease,
      });
    calls.push(args);
    if (failUpload && args[1] === "upload") throw new Error("interrupted");
    if (failPublish && args[1] === "edit") throw new Error("still a draft");
    if (args[1] === "upload") {
      remote.assets = args
        .filter((f) => f.startsWith(dir + "/"))
        .map((f) => ({
          name: f.split("/").at(-1),
          state: "uploaded",
          digest:
            "sha256:" +
            createHash("sha256").update(readFileSync(f)).digest("hex"),
        }));
    }
    if (args[1] === "edit") remote.draft = false;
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
    if (
      !/^0\.(0\.\d+|1\.[0-5])$/.test(version) &&
      fault !== "missing-resources"
    ) {
      const mac = join(dir, "Bloodwaffle.app/Contents/MacOS");
      for (const name of ["Bloodwaffle", "bloodwaffle-server"])
        chmodSync(join(mac, name), 0o755);
      const root = join(dir, "Bloodwaffle.app/Contents/Resources");
      const base = "GhosttyKit_GhosttyTerminal.bundle/";
      const flat = fault?.startsWith("flat");
      const bundle = flat ? base : base + "Contents/";
      const data = flat ? base : bundle + "Resources/";
      const digest = createHash("sha256").update("fixture").digest("hex");
      const manifest = {
        schema_version: 1,
        components: ["ghostty", "libghostty-spm"].map((name) => ({
          name,
          revision: "a".repeat(40),
          notices: [{ path: name + "/LICENSE", sha256: digest }],
          ...(name === "ghostty"
            ? { source_patch: { path: "ghostty/source.patch", sha256: digest } }
            : {}),
        })),
      };
      for (const name of [
        bundle + "Info.plist",
        data + "en.lproj/Localizable.strings",
        (fault === "flat-split" ? base + "Contents/Resources/" : data) +
          "terminfo/78/xterm-ghostty",
        data + "Ghostty/shell-integration/bash/ghostty.bash",
        ...(fault === "flat-both" ? [base + "Contents/Info.plist"] : []),
        "Licenses/ghostty/LICENSE",
        "Licenses/ghostty/source.patch",
        "Licenses/libghostty-spm/LICENSE",
        "Licenses/DisplayLink.txt",
        "Licenses/manifest.json",
      ]) {
        const file = join(root, name);
        mkdirSync(join(file, ".."), { recursive: true });
        if (name === fault) continue;
        let content = name.endsWith("manifest.json")
          ? JSON.stringify(manifest)
          : "fixture";
        if (fault === "empty" && name === "Licenses/manifest.json")
          content = "";
        if (fault === "mismatch" && name === "Licenses/ghostty/source.patch")
          content = "wrong";
        writeFileSync(file, content);
      }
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
      for (const arch of os === "darwin" ? ["arm64"] : ["amd64", "arm64"]) {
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
    result.SIGNED_ARM64 = createHash("sha256")
      .update(readFileSync(join(dir, "bloodwaffle_darwin_arm64.tar.gz")))
      .digest("hex");
    return result;
  };
  return { calls, gh, dir, bundle, signed, remote };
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

test("native releases require executable helpers, terminal resources and complete source notices", (t) => {
  for (const fault of [
    "flat-split",
    "flat-both",
    "missing-resources",
    "empty",
    "mismatch",
    "Licenses/DisplayLink.txt",
    "GhosttyKit_GhosttyTerminal.bundle/Contents/Resources/terminfo/78/xterm-ghostty",
  ]) {
    const { dir, bundle } = fixture(t, { version: "0.1.6" });
    bundle(commit, true, fault);
    assert.throws(
      () => verifyArchives(dir, commit, "0.1.6", ["darwin"]),
      /missing|empty|mismatch|executable|ambiguous/i,
    );
  }
  for (const version of ["0.1.5", "0.1.6"]) {
    const { dir, bundle } = fixture(t, { version });
    bundle();
    assert.equal(
      verifyArchives(dir, commit, version, ["darwin"]).digests.size,
      1,
    );
  }
  const { dir, bundle } = fixture(t, { version: "0.1.7" });
  bundle(commit, true, "flat");
  assert.equal(
    verifyArchives(dir, commit, "0.1.7", ["darwin"]).digests.size,
    1,
  );
});

test("PR staging accepts a lone ARM archive with the native release checks", (t) => {
  const version = "0.1.7";
  const { dir, bundle } = fixture(t, { version });
  bundle();
  const root = join(dir, "staged");
  mkdirSync(root);
  const calls = [];
  const info = {
    CFBundleIdentifier: "me.mattriley.bloodwaffle",
    CFBundleExecutable: "Bloodwaffle",
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    LSMinimumSystemVersion: "26.0",
  };
  const native = (program, ...args) => {
    calls.push([program, ...args]);
    if (program === "plutil") return info[args[1]];
  };
  mac.stageArchives(dir, root, commit, version, native);
  assert.deepEqual(readdirSync(root), ["arm64"]);
  const arm = join(root, "arm64");
  const app = join(arm, "Bloodwaffle.app");
  assert.equal(readFileSync(join(arm, "bloodwaffle"), "utf8"), "darwin-arm64");
  assert.deepEqual(calls, [
    ...Object.keys(info).map((field) => [
      "plutil",
      "-extract",
      field,
      "raw",
      join(app, "Contents/Info.plist"),
    ]),
    ["lipo", join(arm, "bloodwaffle"), "-verify_arch", "arm64"],
    [
      "lipo",
      join(app, "Contents/MacOS/bloodwaffle-server"),
      "-verify_arch",
      "arm64",
    ],
    ["lipo", join(app, "Contents/MacOS/Bloodwaffle"), "-verify_arch", "arm64"],
    ["codesign", "--verify", "--deep", "--strict", app],
  ]);
});

test("PR staging rejects stale or damaged ARM packages before native checks", (t) => {
  const version = "0.1.7";
  const { dir, bundle } = fixture(t, { version });
  const root = join(dir, "staged");
  mkdirSync(root);
  const stage = () =>
    mac.stageArchives(dir, root, commit, version, () =>
      assert.fail("unexpected native command"),
    );
  bundle(other);
  assert.throws(stage, /wrong commit/);
  bundle(commit, true, "mismatch");
  assert.throws(stage, /mismatched terminal notice/);
  assert.throws(
    () => mac.stageArchives(dir, root, commit, version),
    /mismatched terminal notice/,
  );
});

test("full staging, distribution and publication reject a missing Mac target", (t) => {
  const { dir, bundle, signed, gh, calls } = fixture(t);
  bundle();
  const release = signed(env);
  const file = "bloodwaffle_darwin_arm64.tar.gz";
  rmSync(join(dir, file));
  const absent = (error) =>
    error.code === "ENOENT" && error.path.endsWith(file);
  assert.throws(
    () => mac.stageArchives(dir, join(dir, "staged"), commit, "0.1.0"),
    absent,
  );
  assert.throws(() => mac.inspectArchives(dir, commit, "0.1.0"), absent);
  for (const mode of ["enabled", "disabled"])
    assert.throws(
      () => publish({ ...release, MACOS_SIGNING: mode }, gh, dir),
      absent,
    );
  assert.deepEqual(calls, []);
});

test("publication requires complete installable notices in both packages", (t) => {
  const { dir, bundle } = fixture(t);
  for (const fault of ["cli-notice", "app-notice"]) {
    bundle(commit, true, fault);
    assert.throws(() => verifyArchives(dir, commit, "0.1.0"), /NOTICE/);
  }
});

test("only a matching tagged draft may receive the three checked archives", (t) => {
  const { dir, gh, calls, bundle, signed } = fixture(t);
  bundle();
  publish(signed(env), gh, dir);
  const lines = readFileSync(join(dir, "checksums.txt"), "utf8")
    .trim()
    .split("\n");
  assert.equal(lines.length, 3);
  for (const line of lines)
    assert.match(
      line,
      /^[a-f0-9]{64}  bloodwaffle_(linux|darwin)_(amd64|arm64)\.tar\.gz$/,
    );
  assert.deepEqual(
    calls.map((c) => c[1]),
    ["upload", "edit", "dispatch"],
  );
  assert.equal(calls[0].filter((n) => n.endsWith(".tar.gz")).length, 3);
  assert(!calls[0].some((n) => n.includes("unrelated")));
  assert(calls[1].includes("--draft=false"));
  assert(calls[1].includes("--latest=true"));
  assert(calls[2][2].endsWith("/homebrew.yml/dispatches"));
  assert(calls[2].includes("ref=" + tag));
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
        ["upload", "edit", "dispatch"],
      );
      assert(calls[2][2].endsWith("/homebrew.yml/dispatches"));
      assert(calls[2].includes("ref=" + tag));
    }
  }
});

test("a tag is handed to release.yml for its exact commit, even behind the tip", (t) => {
  for (const GITHUB_SHA of [commit, other]) {
    const { gh, calls } = fixture(t);
    const target = releases.requestRelease({ ...env, GITHUB_SHA }, gh);
    assert.equal(target.run, "901");
    assert.equal(target.sha, commit);
    assert.equal(calls.length, 1);
    assert(calls[0][2].endsWith("/release.yml/dispatches"));
    assert(calls[0].includes("inputs[release_sha]=" + commit));
    assert(calls[0].includes("ref=main"));
  }
  assert.throws(
    () => releases.requestRelease(env, fixture(t, { dispatchID: "" }).gh),
    /run ID/,
  );
  assert.throws(() => releases.prepare(env, fixture(t).gh), /release_sha/);
});

test("a stranded draft fails later green runs and a retry is idempotent", (t) => {
  const { gh, calls, dir, bundle, signed, remote } = fixture(t);
  bundle();
  assert.throws(() => releases.verifyOutcome({}, gh), /v0.1.0.*aaaa/);
  const target = releases.prepare(rebuild, gh);
  assert.equal(target.mode, "publish");
  const receipt = publish(signed(rebuild), gh, dir);
  assert.equal(receipt.run, "901");
  const verified = {
    ...rebuild,
    MODE: "publish",
    PREPARED_TAG: tag,
    PREPARED_SHA: commit,
    PUBLISH_RESULT: "success",
    RUN_ID: receipt.run,
  };
  releases.verifyOutcome(verified, gh);
  assert.throws(
    () =>
      releases.verifyOutcome({ ...verified, PUBLISH_RESULT: "skipped" }, gh),
    /publish/i,
  );
  assert.throws(
    () => releases.verifyOutcome({ ...verified, RUN_ID: "" }, gh),
    /run ID|dispatch/i,
  );
  assert.throws(
    () => releases.verifyOutcome({ ...verified, RUN_ID: "bad" }, gh),
    /run ID|dispatch/i,
  );
  assert.throws(
    () => releases.verifyOutcome({ ...verified, PREPARED_SHA: other }, gh),
    /commit/i,
  );
  const count = calls.length;
  assert.equal(releases.prepare(rebuild, gh).mode, "published");
  releases.verifyOutcome(
    {
      ...verified,
      MODE: "published",
      RUN_ID: "",
      PUBLISH_RESULT: "skipped",
    },
    gh,
  );
  assert.equal(calls.length, count);
  remote.assets[0].digest = "sha256:" + "0".repeat(64);
  assert.throws(() => releases.verifyOutcome(verified, gh), /checksum|digest/i);
  remote.assets.pop();
  assert.throws(() => releases.verifyOutcome(verified, gh), /asset/i);
});

test("read-only retries verify historical four-archive manifests", (t) => {
  const { dir, gh, bundle, signed, remote } = fixture(t);
  bundle();
  publish(signed(env), gh, dir);
  const old = "bloodwaffle_darwin_amd64.tar.gz";
  const digest = "f".repeat(64);
  remote.assets.unshift({
    name: old,
    state: "uploaded",
    digest: "sha256:" + digest,
  });
  const manifest = remote.assets.find(
    (asset) => asset.name === "checksums.txt",
  );
  assert.throws(() => releases.prepare(rebuild, gh), /checksum/);
  manifest.digest =
    "sha256:" +
    createHash("sha256")
      .update(
        digest +
          "  " +
          old +
          "\n" +
          readFileSync(join(dir, "checksums.txt"), "utf8"),
      )
      .digest("hex");
  assert.equal(releases.prepare(rebuild, gh).mode, "published");
});

test("a failed publish remains a visible draft on a later push", (t) => {
  const { gh, dir, bundle, signed } = fixture(t, { failPublish: true });
  bundle();
  assert.throws(() => publish(signed(env), gh, dir), /draft/);
  assert.throws(
    () => releases.verifyOutcome({ ...env, TAG: "" }, gh),
    /v0.1.0.*aaaa/,
  );
  assert.throws(
    () =>
      releases.verifyOutcome(
        { ...env, TAG: "", RELEASE_CREATED: "true" },
        fixture(t, { isDraft: false }).gh,
      ),
    /prepar|publish/i,
  );
});

test("historical repair preserves Latest and skips both Homebrew updates", (t) => {
  const stable = (tag_name) => ({ tag_name, draft: false, prerelease: false });
  for (const [version, newer] of [
    ["1.0.1", "v1.0.2"],
    ["1.0.9", "v1.0.10"],
    ["9.9.9", "v10.0.0"],
  ]) {
    const { gh, dir, calls, bundle, remote } = fixture(t, {
      version,
      history: [stable(newer)],
      latest: newer,
    });
    bundle();
    const receipt = publish({ ...rebuild, MACOS_SIGNING: "disabled" }, gh, dir);
    assert.deepEqual(
      calls.map((c) => c[1]),
      ["upload", "edit"],
    );
    assert(calls[1].includes("--latest=false"));
    assert.equal(receipt.run, "");
    assert.equal(remote.draft, false);
    releases.verifyOutcome(
      {
        ...rebuild,
        MODE: "publish",
        PREPARED_TAG: remote.tag_name,
        PREPARED_SHA: commit,
        PUBLISH_RESULT: "success",
      },
      gh,
    );
    assert.equal(releases.canBeLatest(remote.tag_name, [stable(newer)]), false);
  }
  assert(
    releases.canBeLatest("v1.1.0", [
      stable("v1.0.99"),
      { ...stable("v2.0.0"), draft: true },
      { ...stable("v2.0.0"), prerelease: true },
      stable("v2.0.1-pre"),
    ]),
  );
});

test("publication will not dispatch Homebrew against another Latest release", (t) => {
  const { gh, dir, calls, bundle, signed } = fixture(t, { latest: "v1.1.0" });
  bundle();
  assert.throws(() => publish(signed(env), gh, dir), /latest/i);
  assert.deepEqual(
    calls.map((c) => c[1]),
    ["upload", "edit"],
  );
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

  assert.throws(
    () => publish({ ...signed(env), SIGNED_ARM64: "0".repeat(64) }, gh, dir),
    /signed/i,
  );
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
    ["upload", "edit", "dispatch"],
  );
  const { cask } = renderTap(tagged, release, dir, () => ({
    notarised: false,
  }));
  assert.match(cask, /ad-hoc signed/);
  assert.match(cask, /Gatekeeper may block it/);
  assert.throws(
    () =>
      renderTap(tagged, release, dir, () => {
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

test("the CLI formula declares Mac requirements and selects both Linux archives", (t) => {
  const { dir, gh, bundle, signed } = fixture(t);
  bundle();
  publish(signed(env), gh, dir);
  const { formula } = renderTap(tagged, release, dir, () => ({
    notarised: true,
  }));
  assert.match(
    formula,
    /on_macos do\n    depends_on arch: :arm64\n    depends_on macos: :tahoe\n    url /,
  );
  assert.doesNotMatch(formula.split("on_linux do")[1], /depends_on/);
  const downloads = [
    ...formula.matchAll(
      /url "https:\/\/github\.com\/matt-riley\/bloodwaffle\/releases\/download\/v0\.1\.0\/(bloodwaffle_\w+\.tar\.gz)"\n +sha256 "([a-f0-9]{64})"/g,
    ),
  ];
  assert.deepEqual(
    downloads.map(([, file]) => file),
    [
      "bloodwaffle_darwin_arm64.tar.gz",
      "bloodwaffle_linux_amd64.tar.gz",
      "bloodwaffle_linux_arm64.tar.gz",
    ],
  );
  for (const [, file, digest] of downloads)
    assert.equal(
      digest,
      createHash("sha256")
        .update(readFileSync(join(dir, file)))
        .digest("hex"),
    );
});

test("the Mac cask selects the Apple silicon archive on Tahoe or newer", (t) => {
  const { dir, gh, bundle, signed } = fixture(t);
  bundle();
  publish(signed(env), gh, dir);
  const { cask } = renderTap(tagged, release, dir, () => ({ notarised: true }));
  assert.match(cask, /^cask "bloodwaffle-app" do$/m);
  assert.match(cask, /version "0\.1\.0"/);
  assert.match(cask, /depends_on macos: :tahoe/);
  assert.match(cask, /depends_on arch: :arm64/);
  assert.doesNotMatch(cask, /intel|amd64/);
  assert.match(cask, /^  app "Bloodwaffle\.app"$/m);
  assert.doesNotMatch(cask, /^\s*(binary|zap|preflight|postflight) /m);
  assert.doesNotMatch(cask, /ad-hoc|quarantine: false|xattr/);
  const url = cask.match(/^\s*url "([^"]+)"/m)[1];
  const file = "bloodwaffle_darwin_arm64.tar.gz";
  const digest = createHash("sha256")
    .update(readFileSync(join(dir, file)))
    .digest("hex");
  assert(cask.includes('sha256 "' + digest + '"'));
  assert.equal(
    url.replace("#{version}", "0.1.0"),
    "https://github.com/matt-riley/bloodwaffle/releases/download/v0.1.0/" +
      file +
      "?download=1",
  );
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
      () => renderTap(tagged, { ...release, ...change }, dir),
      /release/i,
    );
  }
  assert.throws(
    () =>
      renderTap(tagged, release, dir, () => ({ notarised: false }), [
        release,
        { ...release, tag_name: "v0.1.1", target_commitish: other },
      ]),
    /newer stable release/,
  );
  assert.throws(() => renderTap(env, release, dir), /tag/i);
  assert.throws(
    () =>
      renderTap(
        { ...tagged, GITHUB_REF: "refs/tags/v0.1.0-rc" },
        { ...release, tag_name: "v0.1.0-rc" },
        dir,
      ),
    /tag/i,
  );
  const manifest = join(dir, "checksums.txt");
  const hashes = readFileSync(manifest, "utf8");
  writeFileSync(manifest, hashes.replace(/[a-f0-9]{64}/, "0".repeat(64)));
  assert.throws(() => renderTap(tagged, release, dir), /checksum/i);
  writeFileSync(manifest, hashes);
  bundle(other);
  assert.throws(() => renderTap(tagged, release, dir), /commit/i);
  bundle(commit, false);
  assert.throws(() => renderTap(tagged, release, dir), /Bloodwaffle.app/);
});

test("Release Please tracks every version marker in the server and app", () => {
  const declarations = [
    ["src/main.blood", /^const VERSION: str = "([^"]+)"/],
    ["package.blood", /^\s*version: "([^"]+)"/],
    ["mac/package.blood", /^\s*version: "([^"]+)"/],
    [
      "mac/Info.plist",
      /<key>CFBundleShortVersionString<\/key><string>([^<]+)<\/string>/,
    ],
    ["mac/Info.plist", /<key>CFBundleVersion<\/key><string>([^<]+)<\/string>/],
  ];
  const read = (path) => readFileSync(path, "utf8");
  function verify(file) {
    const version = file("version.txt").trim();
    assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.equal(
      JSON.parse(file(".release-please-manifest.json"))["."],
      version,
      "Release manifest",
    );
    const config = JSON.parse(file("release-please-config.json")).packages["."];
    for (const [path, pattern] of declarations) {
      assert(config["extra-files"].includes(path), "Track " + path);
      const lines = file(path)
        .split("\n")
        .filter((line) => pattern.test(line));
      assert.equal(lines.length, 1, "Declaration in " + path);
      assert.equal(lines[0].match(pattern)[1], version, "Version in " + path);
      assert(
        lines[0].includes("x-release-please-version"),
        "Missing marker in " + path,
      );
    }
  }
  verify(read);
  for (const [path, pattern] of declarations) {
    assert.throws(
      () =>
        verify((file) =>
          file === path
            ? read(file)
                .split("\n")
                .map((line) =>
                  pattern.test(line)
                    ? line.replace("x-release-please-version", "")
                    : line,
                )
                .join("\n")
            : read(file),
        ),
      /Missing marker/,
    );
  }
  assert.throws(
    () =>
      verify((file) => (file === "version.txt" ? "1.0.0-beta" : read(file))),
    /match/,
  );
  assert.throws(
    () =>
      verify((file) =>
        file === "package.blood"
          ? read(file).replace(read("version.txt").trim(), "9999.1.1")
          : read(file),
      ),
    /Version in/,
  );
});

test("single-extract validation rejects symlinks, hardlinks, traversal, absolute paths and duplicates", (t) => {
  const { dir, bundle } = fixture(t, { version: "0.1.7" });
  bundle();
  const basePaths = [
    "COMMIT",
    "version.txt",
    "LICENSE",
    "README.md",
    "bloodwaffle",
    "notices",
    "NOTICE.txt",
  ];
  const makeTar = (file, extraArgs) =>
    execFileSync("tar", ["-czf", file, ...extraArgs], { cwd: dir });
  const archive = "bloodwaffle_linux_amd64.tar.gz";

  // 1. Symlink inside archive
  const linkPath = join(dir, "evil-link");
  execFileSync("ln", ["-s", "/etc/passwd", linkPath]);
  makeTar(archive, [...basePaths, "evil-link"]);
  assert.throws(
    () => verifyArchives(dir, commit, "0.1.7", ["linux"]),
    /unsafe or duplicate/i,
  );
  rmSync(linkPath);

  // 2. Hardlink inside archive
  const hardPath = join(dir, "evil-hard");
  execFileSync("ln", [join(dir, "README.md"), hardPath]);
  makeTar(archive, [...basePaths, "evil-hard"]);
  assert.throws(
    () => verifyArchives(dir, commit, "0.1.7", ["linux"]),
    /unsafe or duplicate/i,
  );
  rmSync(hardPath);

  // 3. Duplicate entry inside archive
  makeTar(archive, [...basePaths, "README.md"]);
  assert.throws(
    () => verifyArchives(dir, commit, "0.1.7", ["linux"]),
    /unsafe or duplicate/i,
  );

  // 4. Path traversal (`..`) inside archive (built with Python tarfile for portability)
  const pyTar = (memberName) => {
    const script = `
import io, tarfile
with tarfile.open(${JSON.stringify(join(dir, archive))}, "w:gz") as tf:
    data = b"evil"
    info = tarfile.TarInfo(name=${JSON.stringify(memberName)})
    info.size = len(data)
    info.mode = 0o644
    tf.addfile(info, io.BytesIO(data))
`;
    execFileSync("python3", ["-c", script]);
  };
  pyTar("../escape");
  assert.throws(
    () => verifyArchives(dir, commit, "0.1.7", ["linux"]),
    /unsafe or duplicate/i,
  );

  // 5. Absolute path inside archive
  pyTar("/etc/evil");
  assert.throws(
    () => verifyArchives(dir, commit, "0.1.7", ["linux"]),
    /unsafe or duplicate/i,
  );

  // 6. Clean archive succeeds and leaves no temp directories behind
  bundle();
  const before = new Set(
    readdirSync(tmpdir()).filter((n) => n.startsWith("bloodwaffle-verify-")),
  );
  assert.equal(verifyArchives(dir, commit, "0.1.7", ["linux"]).digests.size, 2);
  const after = readdirSync(tmpdir()).filter((n) =>
    n.startsWith("bloodwaffle-verify-"),
  );
  assert.deepEqual(
    after.filter((n) => !before.has(n)),
    [],
  );
});

test("renderTapFromApi verifies GitHub Release API asset digests and defaults to ad-hoc caveat", (t) => {
  const { dir, gh, bundle, signed, remote } = fixture(t);
  bundle();
  publish(signed(env), gh, dir);
  const { formula, cask } = renderTapFromApi(tagged, remote, [remote]);
  assert.match(formula, /version "0\.1\.0"/);
  assert.match(cask, /ad-hoc signed/);
  assert.match(cask, /Gatekeeper may block it/);

  const badDigest = {
    ...remote,
    assets: remote.assets.map((a, i) =>
      i === 0 ? { ...a, digest: "sha256:" + "0".repeat(64) } : a,
    ),
  };
  assert.throws(
    () => renderTapFromApi(tagged, badDigest, [badDigest]),
    /checksum/i,
  );
  const incomplete = { ...remote, assets: remote.assets.slice(0, 3) };
  assert.throws(
    () => renderTapFromApi(tagged, incomplete, [incomplete]),
    /incomplete/i,
  );
});
