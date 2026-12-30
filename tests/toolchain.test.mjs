import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  readFileSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { macChecks } from "../scripts/mac-ci.mjs";

const read = (file) => readFileSync(file, "utf8");
const workflow = (name) => parse(read(".github/workflows/" + name + ".yml"));

// Verify against the release metadata, independently of the Dockerfile and
// the bootstrap checkout. Refresh all three together during a rehearsal.
const version = "0.0.23";
const source = "f3fc22cb0beab5bef698feaf274a7d472deb61af";
const digests = {
  arm64: "d91624e00ac7560d213b17b6e0e44bd147710971a15a4fbd6985bf6efb506d7e",
  x86_64: "22bc7b4896607dfc0d69dab91db54416b94367b81646e77d12054f682866ec9a",
};
function toolchain(file, node, blood) {
  assert(Number(node.split(".")[0]) >= 22, "Use Node.js 22 or newer");
  assert.equal(blood, version, "Install Blood " + version + " with mise");
  assert.equal(
    file("mise.toml").match(/"github:anomalyco\/blood"\s*=\s*"([^"]+)"/)?.[1],
    version,
    "Check mise.toml",
  );
  for (const path of ["package.blood", "mac/package.blood"])
    assert.equal(
      file(path).match(/toolchain:\s*"([^"]+)"/)?.[1],
      version,
      "Check " + path,
    );
  const host = parse(file(".github/workflows/mac-host.yml"));
  const upstream = host.jobs.compiler.steps.find(
    (step) => step.with?.repository === "anomalyco/blood",
  );
  assert.equal(
    upstream?.with.ref,
    source,
    "Check the Intel bootstrap revision",
  );
  const docker = file("Dockerfile");
  assert(
    docker.includes(
      "download/v" + version + "/blood-" + version + "-linux-$arch.tar.gz",
    ),
    "Check the Docker Blood archive URL",
  );
  for (const [platform, arch] of [
    ["arm64", "arm64"],
    ["amd64", "x86_64"],
  ]) {
    const line = docker
      .split("\n")
      .find((s) => s.trim().startsWith(platform + ")"));
    assert(
      line?.includes("arch=" + arch + "; sha=" + digests[arch] + " ;;"),
      "Check the " + arch + " Blood checksum",
    );
  }
}

test("the compiler, packages, Intel bootstrap and both release archives agree", () => {
  const installed = JSON.parse(
    execFileSync("blood", ["--json", "--version"], { encoding: "utf8" }),
  );
  toolchain(read, process.versions.node, installed.version);
  assert.throws(() => toolchain(read, "20.1.0", version), /Node.js 22/);
  assert.throws(() => toolchain(read, "24", "0.0.22"), /Install Blood/);
  for (const [file, pin, reason] of [
    ["mac/package.blood", version, /mac\/package.blood/],
    [".github/workflows/mac-host.yml", source, /bootstrap/],
    ["Dockerfile", digests.arm64, /arm64/],
    ["Dockerfile", digests.x86_64, /x86_64/],
  ])
    assert.throws(
      () =>
        toolchain(
          (path) =>
            path === file ? read(path).replace(pin, "changed") : read(path),
          "24",
          version,
        ),
      reason,
    );
});

test("Node has an explicit local floor and a tested major in CI", () => {
  assert.equal(JSON.parse(read("package.json")).engines?.node, ">=22");
  assert.equal(
    JSON.parse(read("package-lock.json")).packages[""].engines?.node,
    ">=22",
  );
  assert.match(read("Dockerfile"), /^FROM node:24-.*@sha256:/m);
  for (const [name, jobs] of Object.entries({
    release: [
      "request",
      "changes",
      "linux",
      "web",
      "mac",
      "mac-test",
      "prepare",
      "sign-macos",
      "signed-smoke",
      "publish",
      "release-status",
    ],
    "mac-host": ["intel"],
    homebrew: ["verify"],
    "storage-benchmark": ["compare"],
  })) {
    const yaml = workflow(name);
    for (const job of jobs) {
      const steps = yaml.jobs[job].steps;
      const i = steps.findIndex((step) =>
        /^actions\/setup-node@[a-f0-9]{40}$/.test(step.uses),
      );
      assert(i >= 0 && !steps[i].if, name + "/" + job + " needs setup-node");
      assert.equal(String(steps[i].with["node-version"]), "24");
      assert.equal(steps[i].with["package-manager-cache"], false);
      assert(
        !steps.slice(0, i).some((step) => /\b(node|npm)\b/.test(step.run)),
      );
    }
  }
});

test("both Mac host jobs select Xcode before compiling", () => {
  const { cache, compiler, intel } = workflow("mac-host").jobs;
  const selector = (step) => step.run?.includes("sh scripts/select-xcode.sh");
  assert(!cache.steps.some(selector));
  for (const { steps } of [compiler, intel]) {
    const select = steps.findIndex(selector);
    const build = steps.findIndex((step) => step.run?.includes("blood build"));
    assert(select >= 0 && !steps[select].if && select < build);
    assert.match(steps[select].run, /DEVELOPER_DIR=.*GITHUB_ENV/);
  }
});

const change = (filename, status = "modified") => ({ filename, status });
const renamed = (previous_filename, filename) => ({
  filename,
  previous_filename,
  status: "renamed",
});

test("Mac CI reads all API pages including both sides of renames", () => {
  const run = (input, count, branch = "fix/typing") => {
    const result = spawnSync(process.execPath, ["scripts/mac-ci.mjs"], {
      input: typeof input === "string" ? input : JSON.stringify(input),
      encoding: "utf8",
      env: { CHANGED_FILES: count, HEAD_BRANCH: branch },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout;
  };
  const docs = [change("README.md"), renamed("docs/old.md", "docs/new.md")];
  const first = Array.from({ length: 100 }, (_, i) =>
    change("docs/" + i + ".md", "added"),
  );
  const full = "mac=both\n";
  assert.equal(run([docs], "2"), "mac=none\n");
  assert.equal(
    run([first, [renamed("web/app.js", "docs/page.md")]], "101"),
    "mac=arm64\n",
  );
  assert.equal(
    run([first, [renamed("src/host.c", "web/app.js")]], "101"),
    full,
  );
  assert.equal(
    run([[change("web/app.js", "removed")], docs], "3"),
    "mac=arm64\n",
  );
  assert.equal(run([first], "101"), full);
  assert.equal(run([docs], "2", "release-please--branches--main"), full);
  assert.equal(run([docs], "3"), full);
  assert.equal(run([docs]), full);
  assert.equal(run([docs], "2", ""), full);
  assert.equal(run("bad JSON", "1"), full);
});

test("Mac CI reserves Intel for release, build and native interface changes", () => {
  const route = (file) => macChecks([[change(file)]], "1", "feat/typing");
  for (const path of [
    "README.md",
    "CHANGELOG.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "docs/hosting.md",
    "docs/planning.png",
  ])
    assert.equal(route(path), "none", path);
  for (const path of [
    "web/app.js",
    "web/index.html",
    "web/style.css",
    "web/manifest.webmanifest",
    "src/commands.blood",
    "src/workers.blood",
    "src/server_tests.blood",
    "mac/Swift/Views/Sidebar.swift",
    "mac/Swift/Models/AgentSettings.swift",
    "mac/Swift/Stores/WorkspaceStore.swift",
    "mac/Swift/Services/GitChild.swift",
    "mac/Swift/App/BundleInteraction.swift",
    "tests/GitProcessLifecycle.swift",
    "tests/browser.mjs",
    "tests/ci-server.mjs",
    "tests/server.test.mjs",
    "tests/sampling.test.mjs",
    "tests/request-contract.json",
  ])
    assert.equal(route(path), "arm64", path);
  for (const path of [
    ...JSON.parse(read("release-please-config.json")).packages["."][
      "extra-files"
    ],
    ...[".github/workflows", "scripts", "script", "notices"].flatMap((dir) =>
      readdirSync(dir).map((file) => dir + "/" + file),
    ),
    ".release-please-manifest.json",
    "release-please-config.json",
    "version.txt",
    "Dockerfile",
    "LICENSE",
    "package.json",
    "package-lock.json",
    "package.lock",
    "mise.toml",
    "src/transport.c",
    "src/host.c",
    "src/embedded.blood",
    "src/package.blood",
    "mac/main.blood",
    "mac/Window.m",
    "mac/Bloodwaffle.icns",
    "mac/Swift/Package.resolved",
    "mac/Swift/Package.swift",
    "tests/mac-rebuild.sh",
    "tests/mac-release-smoke.mjs",
    "tests/native-build.mjs",
    "tests/native.c",
    "tests/terminal.h",
    "tests/fixture-toolchain.sh",
    "tests/homebrew.sh",
    "tests/toolchain.test.mjs",
    "tests/terminal-dependency.test.mjs",
    "tests/workflow.test.mjs",
    "tests/signing.test.mjs",
    "tests/publish.test.mjs",
    "tests/build.test.mjs",
    "some/new/target",
    "mac/docs/a.md",
  ])
    assert.equal(route(path), "both", path);
  // Keep the path rules aligned when a native entry point moves.
  for (const dir of [
    "src",
    "mac/Swift/App",
    "mac/Swift/Services",
    "mac/Swift/Views",
    "mac/Swift/Models",
    "mac/Swift/Stores",
  ]) {
    for (const file of readdirSync(dir)) {
      const path = dir + "/" + file;
      if (
        /\.(blood|swift)$/.test(file) &&
        /extern service |@_cdecl\(/.test(read(path))
      )
        assert.equal(route(path), "both", path);
    }
  }
});

test("Mac CI keeps both architectures on ambiguous or incomplete input", () => {
  const check = (pages, count = "1") =>
    assert.equal(
      macChecks(pages, count, "fix/check"),
      "both",
      JSON.stringify(pages).slice(0, 100),
    );
  const doc = change("README.md");
  for (const pages of [null, [], [[]], [doc], [[doc], []]]) check(pages);
  for (const count of ["", "01", "1x", "0", "1.0"]) check([[doc]], count);
  check([[doc], [doc]], "2");
  const capped = Array.from({ length: 30 }, (_, page) =>
    Array.from({ length: 100 }, (_, i) =>
      change("docs/" + page + "/" + i + ".md"),
    ),
  );
  check(capped, "3000");
  for (const file of [
    null,
    { status: "modified" },
    change(12),
    change("README.md", "renamed"),
    renamed(null, "README.md"),
    renamed("", "README.md"),
    renamed("README.md", "README.md"),
    { ...doc, previous_filename: "src/host.c" },
    change("README.md", "unknown"),
  ])
    check([[file]]);
  for (const name of [
    "docs/../README.md",
    "docs//file.md",
    "docs/file.md\n",
    "web/a\\b.js",
    "docs/\u0000.md",
    "src/strange\tname.blood",
    "docs/note.md\nintel=false",
  ])
    check([[change(name)]]);
});

test("archived builds keep the checkout's selected Blood compiler", (t) => {
  const root = mkdtempSync(join(tmpdir(), "bw-compiler-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["plain", "pinned version", "explicit", "shims", "archive"])
    mkdirSync(join(root, dir));
  const executable = (name, body) =>
    writeFileSync(join(root, name), "#!/bin/sh\n" + body + "\n", {
      mode: 0o700,
    });
  executable("plain/compiler", "echo plain");
  symlinkSync("compiler", join(root, "plain/blood"));
  executable("pinned version/blood", "echo pinned");
  executable("explicit/blood", "echo explicit");
  for (const dir of ["plain", "pinned version"]) {
    executable(join(dir, "npm"), "exec node");
    executable(join(dir, "node"), "exec blood");
  }
  executable(
    "shims/mise",
    '[ "$1" = which ] && [ -f mise.toml ] || exit 1\necho "$PWD/pinned version/$2"',
  );
  for (const tool of ["blood", "node", "npm"])
    symlinkSync("mise", join(root, "shims", tool));
  writeFileSync(join(root, "mise.toml"), "");
  const run = (path, vars = {}) =>
    execFileSync(
      "sh",
      [
        "-ec",
        'PATH=$(sh "$1"); export PATH; cd archive; npm',
        "fixture",
        join(process.cwd(), "tests/fixture-toolchain.sh"),
      ],
      {
        cwd: root,
        env: { PATH: path + ":/usr/bin:/bin", ...vars },
        encoding: "utf8",
      },
    ).trim();
  assert.equal(run("shims"), "pinned");
  assert.equal(run("plain"), "plain");
  assert.equal(run("plain:shims"), "plain");
  assert.equal(run("shims", { BLOOD_TOOLCHAIN_DIR: "explicit" }), "explicit");
});

test("Xcode selection reports an incompatible compiler and accepts an alternate path", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bw-xcode-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, PATH: dir + ":" + process.env.PATH };
  writeFileSync(join(dir, "xcodebuild"), '#!/bin/sh\necho "Xcode 26.3"\n', {
    mode: 0o700,
  });
  writeFileSync(
    join(dir, "xcrun"),
    '#!/bin/sh\ncase "$DEVELOPER_DIR" in *Alternate*) echo "Apple Swift version 6.2.3";; *) echo "Apple Swift version 6.1.4";; esac\n',
    { mode: 0o700 },
  );
  const old = spawnSync("sh", ["scripts/select-xcode.sh", dir], {
    env,
    encoding: "utf8",
  });
  assert.notEqual(old.status, 0);
  assert.match(old.stderr, /Swift 6\.2/);
  const alternate = join(dir, "Alternate Xcode");
  mkdirSync(alternate);
  const choice = execFileSync(
    "sh",
    ["scripts/select-xcode.sh", dir, alternate],
    { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  assert.equal(choice.trim(), alternate);
});
