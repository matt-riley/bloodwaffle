import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  readFileSync,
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

const read = (file) => readFileSync(file, "utf8");
const workflow = (name) => parse(read(".github/workflows/" + name + ".yml"));

// Check the Linux archive digests independently of the Dockerfile.
const version = "0.0.23";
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
  const docker = file("Dockerfile");
  const ciDocker = file(".github/ci/linux.Dockerfile");
  assert.equal(
    ciDocker.match(/^ARG BLOOD_VERSION=([^\s]+)$/m)?.[1],
    version,
    "Check the CI image Blood version",
  );
  assert(
    ciDocker.includes(
      "download/v${BLOOD_VERSION}/blood-${BLOOD_VERSION}-linux-${blood_arch}.tar.gz",
    ),
    "Check the CI image Blood archive URL",
  );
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
    const ciLine = ciDocker
      .split("\n")
      .find((s) => s.trim().startsWith(platform + ") blood_arch="));
    assert(
      ciLine?.includes(
        "blood_arch=" + arch + "; blood_sha=" + digests[arch] + " ;;",
      ),
      "Check the CI image " + arch + " Blood checksum",
    );
  }
}

test("the compiler, packages and both Linux archives agree", () => {
  const installed = JSON.parse(
    execFileSync("blood", ["--json", "--version"], { encoding: "utf8" }),
  );
  toolchain(read, process.versions.node, installed.version);
  assert.throws(() => toolchain(read, "20.1.0", version), /Node.js 22/);
  assert.throws(() => toolchain(read, "24", "0.0.22"), /Install Blood/);
  for (const [file, pin, reason] of [
    ["mac/package.blood", version, /mac\/package.blood/],
    ["Dockerfile", digests.arm64, /arm64/],
    ["Dockerfile", digests.x86_64, /x86_64/],
    [".github/ci/linux.Dockerfile", version, /CI image Blood version/],
    [".github/ci/linux.Dockerfile", digests.arm64, /CI image arm64/],
    [".github/ci/linux.Dockerfile", digests.x86_64, /CI image x86_64/],
    [
      ".github/ci/linux.Dockerfile",
      "linux-${blood_arch}.tar.gz",
      /CI image Blood archive URL/,
    ],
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
    // The web job runs in the Playwright image, which brings its own Node.
    checks: [
      "ci-select",
      "lint-meta",
      "build-linux-amd64",
      "test-linux-amd64",
      "linux_arm64",
      "mac",
      "ci-gate",
    ],
    "release-please": ["dispatch"],
    release: [
      "request",
      "prepare",
      "sign-macos",
      "signed-smoke",
      "publish",
      "release-status",
    ],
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
