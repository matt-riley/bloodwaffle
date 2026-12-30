import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse } from "yaml";
import { Lexer, Parser, Evaluator, data } from "@actions/expressions";

const load = (name) =>
  parse(readFileSync(".github/workflows/" + name + ".yml", "utf8"));
const ci = load("ci");
const checks = load("checks");
const workflow = load("release");
const releasePlease = load("release-please");
// The build jobs live in checks.yml, which ci.yml and release.yml both call.
const jobs = { ...checks.jobs, ...workflow.jobs };
const branch = "refs/heads/main";
const repo = "matt-riley/bloodwaffle";
const homebrew = parse(readFileSync(".github/workflows/homebrew.yml", "utf8"));
test("the tap publishes only the verified formula and cask", () => {
  const { verify, "verify-macos": verifyMac, publish } = homebrew.jobs;
  assert.equal(verify["runs-on"], "ubuntu-24.04");
  assert.equal(verifyMac["runs-on"], "macos-26");
  assert.doesNotMatch(JSON.stringify(homebrew), /macos-latest/);
  assert.equal(verifyMac.needs, "verify");
  assert.deepEqual(publish.needs, ["verify", "verify-macos"]);
  assert.deepEqual(
    publish.steps.slice(1).map(({ env }) => [env.TAP_PATH, env.CONTENT]),
    [
      ["Formula/bloodwaffle.rb", "${{ needs.verify.outputs.formula }}"],
      [
        "Casks/bloodwaffle-app.rb",
        "${{ needs.verify-macos.outputs.cask || needs.verify.outputs.cask }}",
      ],
    ],
  );
  assert.equal(publish.steps[1].run, publish.steps[2].run);
  for (const name of ["formula", "cask", "darwin_digest"])
    assert.equal(
      verify.outputs[name],
      "${{ steps.prepare.outputs." + name + " }}",
    );
  assert.equal(verifyMac.outputs.cask, "${{ steps.prepare.outputs.cask }}");
  assert.equal(
    jobAllows(verifyMac, {
      needs: { verify: { result: "success" } },
      vars: { MACOS_SIGNING: "disabled" },
      github: { actor: "github-actions[bot]" },
    }),
    false,
  );
  assert.equal(
    jobAllows(verifyMac, {
      needs: { verify: { result: "success" } },
      vars: { MACOS_SIGNING: "enabled" },
      github: { actor: "github-actions[bot]" },
    }),
    true,
  );
  assert.equal(
    jobAllows(verifyMac, {
      needs: { verify: { result: "success" } },
      vars: { MACOS_SIGNING: "disabled" },
      github: { actor: "matt-riley" },
    }),
    true,
  );
  assert.deepEqual(Object.keys(homebrew.on), ["workflow_dispatch"]);
  assert.deepEqual(homebrew.permissions, { contents: "read" });
  const ciImage = load("ci-image");
  for (const wf of [homebrew, ci, checks, workflow, releasePlease, ciImage]) {
    for (const job of Object.values(wf.jobs))
      for (const step of [job, ...(job.steps || [])]) {
        if (step.uses === "./.github/workflows/checks.yml") continue;
        if (step.uses) assert.match(step.uses, /@[a-f0-9]{40}$/);
        if (step.uses?.startsWith("actions/checkout@"))
          assert.equal(step.with["persist-credentials"], false);
      }
  }
  assert(
    jobs.linux.steps.some((step) =>
      step.run?.includes("shellcheck script/*.sh scripts/*.sh tests/*.sh"),
    ),
  );
});

test("the CI image publishes and reports the verified multi-arch index digest", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bw-ci-image-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const digestDir = join(dir, "digests");
  mkdirSync(digestDir);
  const inputs = ["a".repeat(64), "b".repeat(64)];
  for (const digest of inputs) writeFileSync(join(digestDir, digest), "");
  const index = "sha256:" + "c".repeat(64);
  const image = "ghcr.io/matt-riley/bloodwaffle-ci";
  const tag = "d".repeat(40);
  const summary = join(dir, "summary");
  const calls = join(dir, "calls");
  const step = load("ci-image").jobs.merge.steps.find(
    ({ name }) => name === "Create and push manifest list",
  );
  assert(step?.run);
  writeFileSync(
    join(dir, "docker"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALL_LOG, JSON.stringify(args) + "\\n");
if (args.slice(0, 3).join(" ") === "buildx imagetools create") {
  const metadata = args[args.indexOf("--metadata-file") + 1];
  if (!args.includes("--metadata-file")) process.exit(2);
  fs.writeFileSync(metadata, process.env.MOCK_METADATA);
} else if (args.slice(0, 3).join(" ") === "buildx imagetools inspect") {
  if (!args.includes("--raw")) process.exit(3);
  process.stdout.write(process.env.MOCK_MANIFEST);
  process.exit(Number(process.env.MOCK_INSPECT_EXIT));
} else process.exit(4);
`,
    { mode: 0o700 },
  );
  const meta = JSON.stringify({
    "containerimage.descriptor": { digest: index },
  });
  const manifest = (...architectures) =>
    JSON.stringify({
      manifests: [
        ...architectures.map((architecture) => ({
          platform: { os: "linux", architecture },
        })),
        { platform: { os: "unknown", architecture: "unknown" } },
      ],
    });
  const run = (overrides = {}) => {
    writeFileSync(summary, "");
    writeFileSync(calls, "");
    const result = spawnSync("bash", ["-c", step.run], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: dir + ":" + process.env.PATH,
        DIGEST_DIR: digestDir,
        IMAGE_REPOSITORY: image,
        IMAGE_TAG: tag,
        GITHUB_STEP_SUMMARY: summary,
        CALL_LOG: calls,
        MOCK_METADATA: meta,
        MOCK_MANIFEST: manifest("amd64", "arm64"),
        MOCK_INSPECT_EXIT: "0",
        ...overrides,
      },
    });
    return {
      ...result,
      summary: readFileSync(summary, "utf8"),
      calls: readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse),
    };
  };
  const passed = run();
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.summary, new RegExp(image + "@" + index));
  assert(!inputs.some((digest) => passed.summary.includes(digest)));
  assert.equal(passed.calls.length, 2);
  assert(passed.calls[0].includes(image + ":latest"));
  assert(passed.calls[0].includes(image + ":" + tag));
  for (const digest of inputs)
    assert(passed.calls[0].includes(image + "@sha256:" + digest));
  assert.deepEqual(passed.calls[1], [
    "buildx",
    "imagetools",
    "inspect",
    "--raw",
    image + "@" + index,
  ]);
  for (const overrides of [
    { MOCK_METADATA: "{}" },
    {
      MOCK_METADATA: JSON.stringify({
        "containerimage.descriptor": { digest: "invalid" },
      }),
    },
    { MOCK_MANIFEST: manifest("amd64") },
    { MOCK_MANIFEST: manifest("arm64") },
    { MOCK_INSPECT_EXIT: "1" },
  ]) {
    const failed = run(overrides);
    assert.notEqual(failed.status, 0);
    assert.equal(failed.summary, "");
  }
});

test("a bad tap dispatch fails before checkout or credentials", () => {
  const verify = homebrew.jobs.verify;
  assert(!verify.if);
  const guard = verify.steps[0];
  assert(!guard.if && guard.run && !guard.env);
  const env = {
    GITHUB_REF: "refs/tags/v1.2.3",
    GITHUB_REPOSITORY: repo,
    GITHUB_EVENT_NAME: "workflow_dispatch",
  };
  const run = (overrides) =>
    spawnSync("bash", ["-ec", guard.run], {
      encoding: "utf8",
      env: { ...env, ...overrides },
    });
  assert.equal(run({}).status, 0);
  for (const override of [
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_REPOSITORY: "fork/app" },
    { GITHUB_REF: "refs/heads/main" },
    { GITHUB_REF: "refs/tags/v1.2.3-beta" },
    { GITHUB_REF: "refs/tags/v1.2" },
  ]) {
    const result = run(override);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /stable release tag/);
  }
});

test("the tap compares the exact cask blob and cannot overwrite a concurrent edit", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bw-cask-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const update = homebrew.jobs.publish.steps.at(-1).run;
  const path = "Casks/bloodwaffle-app.rb";
  const blob = "fixture\n";
  const current = execFileSync("git", ["hash-object", "--stdin"], {
    input: blob,
    encoding: "utf8",
  }).trim();
  const old = "a".repeat(40);
  const file = (sha) => ({ type: "file", path, sha });
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/bin/sh",
      "set -eu",
      'if [ "$2" = --method ]; then',
      '  echo "$*"',
      '  exit "$PUT_RESULT"',
      "fi",
      "test \"$2\" = 'repos/matt-riley/homebrew-tools/contents/Casks/bloodwaffle-app.rb?ref=main'",
      "printf '%s' \"$RESPONSE\"",
      'exit "$GET_RESULT"',
    ].join("\n"),
    { mode: 0o700 },
  );
  function run(item, get = 0, put = 0) {
    return spawnSync("bash", ["-c", update], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: dir + ":" + process.env.PATH,
        HOME: dir,
        RESPONSE: JSON.stringify(item),
        GET_RESULT: String(get),
        PUT_RESULT: String(put),
        TAP_PATH: path,
        CONTENT: Buffer.from(blob).toString("base64"),
        GITHUB_REF_NAME: "v1.2.3",
      },
    });
  }
  const equal = run(file(current));
  assert.equal(equal.status, 0, equal.stderr);
  assert.match(equal.stdout, /already up to date/);
  const edit = run(file(old));
  assert.equal(edit.status, 0, edit.stderr);
  assert(edit.stdout.includes("sha=" + old));
  assert.equal(run(file(old), 0, 1).status, 1);
  const create = run({ status: "404" }, 1);
  assert.equal(create.status, 0, create.stderr);
  assert.match(create.stdout, /--method PUT/);
  assert.doesNotMatch(create.stdout, /sha=/);
  for (const result of [
    run({ truncated: true, tree: [] }),
    run({ status: "403" }, 1),
    run({ ...file(old), path: "other" }),
    run(file("")),
  ]) {
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /--method PUT/);
  }
});

// Evaluate the checked-in conditions with GitHub's expression library. Model
// the runner's additional implicit success() for skipped ancestor jobs.
function evaluate(expression, context, cancelled = false, succeeded = true) {
  const functions = ["cancelled", "success"].map((name) => ({
    name,
    minArgs: 0,
    maxArgs: 0,
    call: () =>
      new data.BooleanData(name === "cancelled" ? cancelled : succeeded),
  }));
  functions.push(
    {
      name: "startsWith",
      minArgs: 2,
      maxArgs: 2,
      call: (value, prefix) =>
        new data.BooleanData(
          value.coerceString().startsWith(prefix.coerceString()),
        ),
    },
    {
      // Every guarded file exists in this checkout.
      name: "hashFiles",
      minArgs: 1,
      maxArgs: 255,
      call: () => new data.StringData("hash"),
    },
  );
  const body = expression.trim().replace(/^\$\{\{([\s\S]+)\}\}$/, "$1");
  const tokens = new Lexer(body).lex().tokens;
  const parsed = new Parser(tokens, Object.keys(context), functions).parse();
  const value = new Evaluator(
    parsed,
    JSON.parse(JSON.stringify(context), data.reviver),
    new Map(functions.map((fn) => [fn.name.toLowerCase(), fn])),
  ).evaluate();
  return value instanceof data.Array
    ? JSON.parse(JSON.stringify(value, data.replacer))
    : value.coerceString();
}

function jobAllows(job, context, cancelled = false, ok = true) {
  const condition = job.if;
  if (!ok && !/\b(cancelled|success|failure|always)\(/.test(condition))
    return false;
  return evaluate(condition, context, cancelled, ok) === "true";
}

function allows(name, ...args) {
  return jobAllows(jobs[name], ...args);
}

function release(signed) {
  const success = { result: "success" };
  const skipped = { result: "skipped" };
  return {
    github: {
      repository: repo,
      ref: branch,
      event_name: "workflow_dispatch",
    },
    inputs: { release_sha: "a".repeat(40), no_cache: false },
    needs: {
      request: { ...success, outputs: { mode: "publish" } },
      checks: success,
      linux: success,
      prepare: {
        ...success,
        outputs: {
          tag: "v1.0.0",
          sha: "a".repeat(40),
          mode: "publish",
          signing: signed ? "enabled" : "disabled",
        },
      },
      "sign-macos": signed
        ? { ...success, outputs: { arm64: "arm" } }
        : skipped,
      "signed-smoke": signed
        ? { ...success, outputs: { arm64: "arm" } }
        : skipped,
      publish: { ...success, outputs: { run: "1234" } },
    },
  };
}

// An ordinary CI push, which calls checks.yml without release inputs.
function push(message = "fix: something") {
  return {
    github: {
      repository: repo,
      ref: branch,
      event_name: "push",
      event: { head_commit: { message } },
    },
    inputs: {},
    needs: {
      changes: { result: "skipped", outputs: {} },
      linux: { result: "success" },
    },
  };
}

for (const signed of [true, false])
  test(
    "a release" +
      (signed ? " with signing" : " without signing") +
      " runs the required checks and verifies the outcome",
    () => {
      const context = release(signed);
      assert.equal(allows("checks", context), true);
      assert.equal(allows("prepare", context, false, false), true);
      assert.equal(allows("sign-macos", context, false, false), signed);
      assert.equal(allows("signed-smoke", context, false, false), signed);
      assert.equal(allows("publish", context, false, false), true);
      for (const job of ["prepare", "sign-macos", "signed-smoke", "publish"]) {
        assert.equal(allows(job, context, true, false), false, job);
      }
      context.needs.publish = { result: "skipped" };
      assert(allows("release-status", context, false, false));
      assert(jobs.prepare.needs.includes("checks"));
      for (const result of ["skipped", "failure", "cancelled"]) {
        const failed = release(signed);
        failed.needs.checks = { result };
        assert(!allows("prepare", failed, false, false), result);
      }
    },
  );

test("a missing or failed signed launch prevents publication, including on retry", () => {
  const smoke = jobs["signed-smoke"];
  assert.deepEqual(
    smoke.strategy.matrix.include.map((row) => row.arch).sort(),
    ["arm64"],
  );
  assert.equal(smoke.strategy["fail-fast"], false);
  const context = release(true);
  const receipt = context.needs["signed-smoke"].outputs;
  const expected = receipt.arm64;
  for (const actual of ["", "different"]) {
    receipt.arm64 = actual;
    assert(!allows("publish", context, false, false));
  }
  receipt.arm64 = expected;
  for (const result of ["skipped", "failure", "cancelled"]) {
    context.needs["signed-smoke"].result = result;
    assert(!allows("publish", context, false, false));
    context.needs["sign-macos"].result = result;
    assert(!allows("signed-smoke", context, false, false));
  }
});

test("already published targets never build, sign or upload a second time", () => {
  const context = release(true);
  context.needs.request.outputs.mode = "published";
  context.needs.prepare = { result: "skipped", outputs: {} };
  for (const job of ["checks", "sign-macos", "signed-smoke", "publish"])
    assert(!allows(job, context, false, false), job);
  assert(allows("release-status", context, false, false));
  assert(jobs["release-status"].needs.includes("request"));
  const failed = release(true);
  failed.needs.request.result = "failure";
  for (const job of ["checks", "prepare"]) {
    failed.needs.checks = { result: "skipped" };
    assert(!allows(job, failed, false, false), job);
  }
  context.github.ref = "refs/heads/topic";
  assert(!allows("request", context));
});

test("each release commit has its own slot and publication is serialized", () => {
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.equal(workflow.on.workflow_dispatch.inputs.release_sha.required, true);
  assert.equal(workflow.on.workflow_dispatch.inputs.no_cache.type, "boolean");
  assert.equal(
    workflow.concurrency.group,
    "bloodwaffle-release-${{ inputs.release_sha }}",
  );
  assert.equal(workflow.concurrency["cancel-in-progress"], false);
  assert.deepEqual(jobs.publish.concurrency, {
    group: "bloodwaffle-publication",
    "cancel-in-progress": false,
  });
  assert.deepEqual(jobs.checks.with, {
    release_sha: "${{ inputs.release_sha }}",
    no_cache: "${{ inputs.no_cache }}",
  });
  assert.equal(jobs.track, undefined);
  assert(!jobs["release-status"].needs.includes("track"));
  assert.doesNotMatch(JSON.stringify(workflow), /TRACK_RESULT|gh run watch/);
});

test("CI is read-only, cancels stale runs and leaves release commits to release.yml", () => {
  assert.deepEqual(Object.keys(ci.on), ["push", "pull_request", "merge_group"]);
  assert.deepEqual(ci.permissions, { contents: "read" });
  assert.deepEqual(checks.permissions, { contents: "read" });
  assert.equal(ci.concurrency["cancel-in-progress"], true);
  assert.deepEqual(Object.keys(ci.jobs), ["checks"]);
  assert.equal(ci.jobs.checks.uses, "./.github/workflows/checks.yml");
  assert.equal(ci.jobs.checks.with, undefined);
  for (const wf of [ci, checks])
    for (const job of Object.values(wf.jobs))
      for (const [scope, access] of Object.entries(job.permissions ?? {}))
        assert.equal(access, "read", scope);
  assert.doesNotMatch(JSON.stringify([ci, checks]), /secrets\.|environment"/);
  assert(jobAllows(ci.jobs.checks, push()));
  assert(!jobAllows(ci.jobs.checks, push("chore(main): release 1.2.3 (#4)")));
});

test("Release Please runs at once and hands the tag over without waiting", () => {
  assert.deepEqual(releasePlease.on, { push: { branches: ["main"] } });
  assert.deepEqual(releasePlease.permissions, { contents: "read" });
  assert.equal(releasePlease.concurrency.group, "release-please-main");
  assert.equal(releasePlease.concurrency["cancel-in-progress"], false);
  const { "release-please": create, dispatch } = releasePlease.jobs;
  assert.equal(create.needs, undefined);
  assert.deepEqual(create.permissions, {
    contents: "write",
    issues: "write",
    "pull-requests": "write",
  });
  assert.equal(dispatch.needs, "release-please");
  assert.deepEqual(dispatch.permissions, {
    contents: "write",
    actions: "write",
  });
  assert.equal(
    dispatch.steps.at(-1).run,
    "node scripts/publish.mjs --dispatch",
  );
  assert.doesNotMatch(JSON.stringify(releasePlease), /gh run watch/);
  const context = push();
  for (const [created, expected] of [
    ["true", true],
    ["false", false],
    ["", false],
  ]) {
    context.needs["release-please"] = {
      result: "success",
      outputs: { release_created: created },
    };
    assert.equal(jobAllows(dispatch, context), expected);
  }
});

test("releases only read main's caches, and none with no_cache", () => {
  const cached = Object.values(checks.jobs)
    .flatMap((job) => job.steps ?? [])
    .filter((step) => step.uses?.startsWith("actions/cache"));
  const writers = cached.filter((s) => s.uses.startsWith("actions/cache@"));
  const readers = cached.filter((s) =>
    s.uses.startsWith("actions/cache/restore@"),
  );
  assert.equal(writers.length + readers.length, cached.length);
  // Only these have a restore step. Upgrade binaries and browsers are rebuilt.
  assert.deepEqual(
    readers.map((step) => step.with.key.split("-${{")[0]),
    ["blood-pkgs", "waffle-ui", "native-integration"],
  );
  const context = (release_sha, no_cache) => ({
    inputs: { release_sha, no_cache },
    matrix: { platform: "linux_amd64" },
    steps: {
      "swift-ui": { outputs: { key: no_cache ? "" : "k" } },
      harness: { outputs: { key: no_cache ? "" : "k" } },
    },
  });
  const active = (step, ctx) =>
    evaluate(step.if, ctx) !== "false" && evaluate(step.if, ctx) !== "";
  const sha = "a".repeat(40);
  for (const step of cached) assert.equal(step.with["restore-keys"], undefined);
  for (const step of writers) {
    assert(!active(step, context(sha, false)), step.name);
    assert(!active(step, context(sha, true)), step.name);
  }
  for (const step of readers) {
    assert(active(step, context(sha, false)), step.name);
    assert(!active(step, context(sha, true)), step.name);
    assert(!active(step, context("", false)), step.name);
  }
  const mise = checks.jobs.linux.steps.find((step) =>
    step.uses?.startsWith("jdx/mise-action@"),
  );
  for (const [release_sha, no_cache, read, write] of [
    ["", undefined, "true", "true"],
    [sha, false, "true", "false"],
    [sha, true, "false", "false"],
  ]) {
    const ctx = { inputs: { release_sha, no_cache } };
    const value = (text) => evaluate(text, ctx);
    assert.equal(value(mise.with.cache), read);
    assert.equal(value(mise.with.cache_save), write);
  }
});

test("the browser and Mac checks use their own builds and matching runners", () => {
  assert.equal(jobs.web.needs, "linux");
  assert.equal(jobs["mac-test"], undefined);
  assert.deepEqual(
    jobs.web.strategy.matrix.include.map(({ browser, shard }) => [
      browser,
      shard,
    ]),
    [
      ["chromium", "1/1"],
      ["webkit", "1/2"],
      ["webkit", "2/2"],
    ],
  );
  const runners = jobs["signed-smoke"].strategy.matrix.include;
  assert.deepEqual(runners.map(({ arch, runner }) => [arch, runner]).sort(), [
    ["arm64", "macos-26"],
  ]);
  for (const { runner } of runners) {
    assert.equal(
      jobs.mac["runs-on"],
      runner,
      "test published downloads on the same hardware and OS as the Mac archives",
    );
  }
  assert.equal(jobs.linux.needs, undefined);
  assert.equal(jobs.mac.needs, "changes");
  assert.equal(jobs.mac.env.TARGET, "darwin_${{ matrix.arch }}");
  assert.doesNotMatch(
    JSON.stringify(jobs.mac),
    /matrix\.(platform|runner|cpu)\b/,
  );
  assert.equal(jobs.linux.env.TARGET, "${{ matrix.platform }}");
  for (const job of [jobs.mac, jobs.linux]) {
    const upload = job.steps.find((step) =>
      step.with?.name?.startsWith("bloodwaffle-"),
    );
    assert.match(upload.uses, /^actions\/upload-artifact@/);
    assert.equal(upload.with.name, "bloodwaffle-${{ env.TARGET }}");
  }
  for (const job of ["mac", "linux", "web"]) {
    const { steps, strategy } = jobs[job];
    assert.equal(strategy["fail-fast"], false);
    const checkout = steps.filter((step) =>
      step.uses?.startsWith("actions/checkout@"),
    );
    assert.equal(checkout.length, 1);
    const ref = checkout[0].with.ref.match(/^\$\{\{(.*)\}\}$/)?.[1];
    assert(ref);
    for (const tag of ["", "a".repeat(40)]) {
      const current = "b".repeat(40);
      assert.equal(
        evaluate(ref, {
          inputs: { release_sha: tag },
          github: { sha: current },
        }),
        tag || current,
      );
    }
    if (!jobs[job].if) continue;
    const pr = pullRequest("arm64");
    assert(allows(job, pr, false, false));
    assert(!allows(job, pr, true, false));
  }
});

test("both Linux architectures run ordinary and instrumented native checks", () => {
  const { strategy, steps } = jobs.linux;
  assert.deepEqual(
    strategy.matrix.include.map(({ platform }) => platform).sort(),
    ["linux_amd64", "linux_arm64"],
  );
  const native = steps.filter((step) => step.run?.includes("tests/native.c"));
  assert.equal(native.length, 2);
  for (const step of native) {
    assert(!step.if && !step["continue-on-error"]);
    assert.match(step.run, /\n"\$RUNNER_TEMP\/native.*"/);
  }
  assert.doesNotMatch(native[0].run, /-fsanitize/);
  assert.match(native[1].run, /-fsanitize=address,undefined/);
  assert.match(native[1].run, /-fno-sanitize-recover=all/);
  assert.match(native[1].env.ASAN_OPTIONS, /detect_leaks=1/);
});

test("Linux amd64 rehearses upgrades everywhere but only reuses binaries in CI", () => {
  const steps = jobs.linux.steps;
  const checkout = steps.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  const upgrade = steps.find((step) => step.run === "sh tests/upgrade.sh");
  const cache = steps.find((step) => step.uses?.startsWith("actions/cache@"));
  assert(steps.indexOf(cache) < steps.indexOf(upgrade));
  assert.equal(cache.with.path, upgrade.env.BW_UPGRADE_CACHE);
  assert.match(cache.with.key, /matrix\.runner.*matrix\.platform/);
  for (const file of [
    "tests/upgrade.sh",
    "tests/fixture-toolchain.sh",
    "mise.toml",
  ])
    assert(cache.with.key.includes(file));
  assert.equal(checkout.with["persist-credentials"], false);
  for (const name of ["web", "mac", "container"]) {
    const target = jobs[name].steps.find((s) =>
      s.uses?.startsWith("actions/checkout@"),
    );
    assert.equal(target.with["fetch-depth"], undefined);
  }
  assert.equal(checkout.with["fetch-depth"], 1);
  for (const release_sha of ["", "a".repeat(40)])
    for (const platform of ["linux_amd64", "linux_arm64", "darwin_arm64"]) {
      const context = { inputs: { release_sha }, matrix: { platform } };
      const runs = platform === "linux_amd64";
      assert.equal(evaluate(cache.if, context), String(runs && !release_sha));
      assert.equal(evaluate(upgrade.if, context), String(runs));
    }
});

test("Mac builds verify locked Blood packages even after restoring the package store", () => {
  const { steps } = jobs.mac;
  const caches = steps.filter(
    (step) => step.with?.path === "~/.cache/blood/v1/pkgs",
  );
  const fetch = steps.find((step) => step.run?.includes("blood pkg fetch"));
  assert.equal(caches.length, 2);
  assert.deepEqual(caches[0].with, caches[1].with);
  for (const cache of caches) {
    assert.match(cache.with.key, /hashFiles\('mise.toml', 'package.lock'\)/);
    assert(steps.indexOf(cache) < steps.indexOf(fetch));
  }
  assert.equal(fetch.if, undefined);
});

test("Mac UI reuse pins Swift sources and tools unless caches are refused", () => {
  const { steps } = jobs.mac;
  const inputs = steps.find((step) => step.id === "swift-ui");
  const caches = steps.filter(
    (step) => step.with?.path === "${{ runner.temp }}/waffle-ui",
  );
  assert.match(inputs.if, /!inputs\.no_cache/);
  for (const input of [
    "HEAD:mac/Swift",
    "HEAD:scripts/mac.sh",
    "HEAD:scripts/verify-terminal.mjs",
    "xcodebuild -version",
    "swiftc --version",
    "--show-sdk-build-version",
  ])
    assert(inputs.run.includes(input), input);
  assert(inputs.run.includes("BW_SWIFT_CACHE=$RUNNER_TEMP/waffle-ui"));
  assert.equal(caches.length, 2);
  for (const cache of caches) {
    assert.match(cache.if, /steps\.swift-ui\.outputs\.key != ''/);
    assert.equal(
      cache.with.key,
      "waffle-ui-${{ runner.arch }}-${{ steps.swift-ui.outputs.key }}",
    );
    assert(steps.indexOf(inputs) < steps.indexOf(cache));
    assert(
      steps.indexOf(cache) <
        steps.findIndex((step) => step.run?.includes("npm run build:mac")),
    );
  }
});

test("Mac packaging waits for both the build and every Blood check", (t) => {
  const { steps } = jobs.mac;
  const parallel = steps.find((step) => step.env?.BLOOD_CHECKS);
  const checks = jobs.linux.steps.find(
    (step) => step.name === "Check and test Blood",
  );
  assert.equal(parallel.env.BLOOD_CHECKS, checks.run);
  assert(
    steps.indexOf(parallel) <
      steps.findIndex((step) => step.run === "sh scripts/package.sh"),
  );
  for (const fail of ["", "build", "check", "lint", "test", "test --release"]) {
    const dir = mkdtempSync(join(tmpdir(), "bw-parallel-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // Neither command can finish until the other has started.
    for (const [command, peer, result] of [
      ["blood", "npm", "$*"],
      ["npm", "blood", "build"],
    ])
      writeFileSync(
        join(dir, command),
        `#!/bin/bash
touch ${command}.started
until test -f ${peer}.started; do sleep 0.02; done
echo "${result}" >> ${command}.log
test "$FAIL" != "${result}"
`,
        { mode: 0o700 },
      );
    const result = spawnSync("bash", ["-e", "-c", parallel.run], {
      cwd: dir,
      encoding: "utf8",
      timeout: 5000,
      env: { ...parallel.env, FAIL: fail, PATH: dir + ":/usr/bin:/bin" },
    });
    assert.ifError(result.error);
    assert.equal(result.status, fail ? 1 : 0, fail + result.stderr);
    assert.equal(readFileSync(join(dir, "npm.log"), "utf8"), "build\n");
    const commands = ["check", "lint", "test", "test --release"];
    const count = commands.indexOf(fail) + 1 || commands.length;
    assert.deepEqual(
      readFileSync(join(dir, "blood.log"), "utf8").trim().split("\n"),
      commands.slice(0, count),
    );
  }
});

test("Mac verification stages the packaged archive in a clean worktree before upload", () => {
  const { steps } = jobs.mac;
  const prepare = steps.findIndex((step) =>
    step.run?.includes("git worktree add"),
  );
  const packageIndex = steps.findIndex(
    (step) => step.run === "sh scripts/package.sh",
  );
  assert(packageIndex >= 0 && prepare > packageIndex);
  assert.match(
    steps[prepare].run,
    /git worktree add --detach "\$RUNNER_TEMP\/archive-check" HEAD/,
  );
  assert(
    steps[prepare].run.includes(
      'cp "dist/bloodwaffle_$TARGET.tar.gz" "$RUNNER_TEMP/archive-check/dist/"',
    ),
  );
  const checks = steps.slice(prepare + 1, -1).filter((step) => step.run);
  for (const step of checks)
    assert.equal(step["working-directory"], "${{ runner.temp }}/archive-check");
  assert.match(checks[0].run, /node scripts\/sign-macos.mjs stage/);
  assert(checks[0].run.includes('mv "staged/${{ matrix.arch }}" build'));
  assert(checks[0].run.includes("cp build/bloodwaffle ."));
  for (const command of [
    "-o build/mac-window",
    "BW_WINDOW_TEST=",
    "sh tests/mac.sh",
    "tests/mac-release-smoke.mjs",
    "sh tests/mac-noise.sh",
    "tests/mac-lifecycle.mjs",
  ])
    assert(
      checks.some((step) => step.run.includes(command)),
      command,
    );
  const transfers = steps.filter((step) => step.uses?.includes("-artifact@"));
  assert.deepEqual(transfers, [steps.at(-1)]);
  assert.match(transfers[0].uses, /^actions\/upload-artifact@/);
});

test("Mac archive tests reuse only the exact Swift harness and still run integration", () => {
  const { steps } = jobs.mac;
  const key = steps.find((step) => step.id === "harness");
  const cache = steps.find((step) => step.id === "native-cache");
  const reuse = steps.find((step) =>
    step.run?.includes("BW_NATIVE_EXECUTABLE="),
  );
  const integration = steps.find((step) =>
    step.run?.includes("BW_NATIVE_SERVER="),
  );
  assert.match(key.if, /!inputs\.no_cache/);
  assert.match(key.run, /node tests\/native-build\.mjs --cache-key/);
  assert.equal(
    cache.with.path,
    "${{ runner.temp }}/archive-check/build/native-integration",
  );
  assert.equal(
    cache.with.key,
    "native-integration-${{ runner.arch }}-${{ steps.harness.outputs.key }}",
  );
  assert.equal(cache.with["restore-keys"], undefined);
  for (const id of ["native-cache", "native-restore"]) {
    const other = id === "native-cache" ? "native-restore" : "native-cache";
    const context = {
      steps: {
        [id]: { outputs: { "cache-hit": "true" } },
        [other]: { outputs: {} },
      },
    };
    assert.equal(evaluate(reuse.if, context), "true", id);
  }
  assert(
    steps.indexOf(key) < steps.indexOf(cache) &&
      steps.indexOf(cache) < steps.indexOf(reuse) &&
      steps.indexOf(reuse) < steps.indexOf(integration),
  );
  const prIntegration = steps.find((step) =>
    step.name?.includes("native integration on pull requests"),
  );
  assert(prIntegration);
  assert.match(prIntegration.run, /BW_NATIVE_SERVER=/);
  assert.match(prIntegration.run, /tests\/ci-native\.mjs/);
  assert.doesNotMatch(prIntegration.run, /ci-server\.mjs|server\.test\.mjs/);
  const pr = pullRequest("arm64");
  assert.equal(evaluate(integration.if, pr), "false");
  assert.equal(evaluate(prIntegration.if, pr), "true");
  for (const ctx of [push(), release(true)]) {
    assert.equal(evaluate(integration.if, ctx), "true");
    assert.equal(evaluate(prIntegration.if, ctx), "false");
  }
  const parallel = steps.find((step) => step.env?.BLOOD_CHECKS);
  assert.equal(evaluate(parallel.env.BLOOD_CHECKS_MODE, pr), "pr");
  for (const ctx of [push(), release(true)]) {
    assert.equal(evaluate(parallel.env.BLOOD_CHECKS_MODE, ctx), "full");
  }
});

test("the archive job exercises the bundled server and signed download", () => {
  const integration = jobs.mac.steps.find((step) =>
    step.run?.includes("BW_NATIVE_SERVER"),
  );
  assert.match(
    integration.run,
    /Bloodwaffle.app\/Contents\/MacOS\/bloodwaffle-server/,
  );
  const steps = jobs.mac.steps;
  assert(
    steps.some((step) =>
      step.run?.includes("lipo build/mac-window -verify_arch"),
    ),
  );
  const signed = jobs["signed-smoke"];
  const sparse = signed.steps.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  assert.equal(sparse.with["persist-credentials"], false);
  assert.match(sparse.with["sparse-checkout"], /tests\/fixture-port.mjs/);
  const launch = signed.steps.find((step) => step.id === "smoke").run;
  for (const file of ["mac-smoke.mjs", "mac-release-smoke.mjs"])
    assert(sparse.with["sparse-checkout"].includes("tests/" + file));
  assert.equal(signed.environment, undefined);
  const gate = launch.indexOf("spctl --assess");
  const probe = launch.indexOf("tests/mac-release-smoke.mjs");
  assert(launch.indexOf("shasum -a 256") >= 0);
  assert(launch.indexOf("shasum -a 256") < gate && gate < probe);
  assert(probe < launch.indexOf('"$ARCH=$EXPECTED"'));
  assert.match(launch, /env -i /);
  assert.equal(
    signed.steps.find((step) => step.id === "smoke").env.TAG,
    "${{ needs.prepare.outputs.tag }}",
  );
  assert(
    steps.some((step) => step.run?.includes("tests/mac-release-smoke.mjs")),
  );
  assert.doesNotMatch(launch, /BLOODWAFFLE_PORT=\d/);
});

test("the download smoke rejects missing and mismatched binaries before startup", (t) => {
  const root = mkdtempSync(join(tmpdir(), "bw-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = join(root, "bloodwaffle");
  const mac = join(root, "Bloodwaffle.app/Contents/MacOS");
  mkdirSync(mac, { recursive: true });
  const binary = (file, version) =>
    writeFileSync(
      file,
      '#!/bin/sh\n[ "$1" = --version ] || exit 2\necho bloodwaffle ' +
        version +
        "\n",
      { mode: 0o755 },
    );
  const fails = (pattern) => {
    const result = spawnSync(
      process.execPath,
      ["tests/mac-release-smoke.mjs", root, "v1.2.3"],
      { encoding: "utf8", timeout: 5000 },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
  };
  fails(/standalone CLI is missing/);
  binary(cli, "1.2.4");
  fails(/standalone CLI version mismatch/);
  binary(cli, "1.2.3");
  fails(/bundled server is missing/);
  binary(join(mac, "bloodwaffle-server"), "1.2.4");
  fails(/bundled server version mismatch/);
});

test("the third-party Blood scan is pinned, read-only and separate from releases", () => {
  const text = readFileSync(".github/workflows/blood-scan.yml", "utf8");
  const scan = parse(text);
  assert.deepEqual(scan.on, {
    push: { branches: ["main"] },
    pull_request: { branches: ["main", "griddle/**"] },
  });
  assert.deepEqual(ci.on.pull_request.branches, scan.on.pull_request.branches);
  assert.deepEqual(ci.on.push.branches, ["main"]);
  assert.deepEqual(scan.permissions, { contents: "read" });
  assert.doesNotMatch(text, /secrets\.|github\.token/);
  assert.deepEqual(Object.keys(scan.jobs), ["scan"]);
  const { permissions, environment, steps } = scan.jobs.scan;
  assert.equal(permissions, undefined);
  assert.equal(environment, undefined);
  const actions = steps.filter((step) => step.uses);
  assert.equal(actions.length, 2);
  for (const { uses } of actions) assert.match(uses, /@[0-9a-f]{40}$/);
  assert.equal(actions[0].with["persist-credentials"], false);
  assert.equal(actions[1].with.fail_on_severity, "high");
  assert.doesNotMatch(
    JSON.stringify([ci, checks, workflow, releasePlease]),
    /blood-scanner/,
  );
});

function pullRequest(mac, result = "success", head = "topic") {
  const context = push();
  context.github = {
    ...context.github,
    event_name: "pull_request",
    ref: "refs/pull/42/merge",
    head_ref: head,
    event: {
      pull_request: {
        draft: result === "skipped",
        number: 42,
        head: { ref: head },
        changed_files: 37,
      },
    },
  };
  context.needs.changes = { result, outputs: mac === undefined ? {} : { mac } };
  return context;
}

test("classify the paginated PR files without giving the classifier the API token", () => {
  const { changes } = jobs;
  assert.deepEqual(changes.permissions, {
    contents: "read",
    "pull-requests": "read",
  });
  assert.deepEqual(changes.outputs, {
    mac: "${{ steps.files.outputs.mac }}",
    packaging: "${{ steps.packaging.outputs.packaging }}",
  });
  const { steps } = changes;
  const checkout = steps.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  const list = steps.find((step) => step.run?.includes("gh api"));
  const files = steps.find((step) => step.id === "files");
  assert.equal(checkout.with["sparse-checkout"], "scripts/mac-ci.mjs");
  assert.equal(checkout.with["persist-credentials"], false);
  assert(steps.indexOf(checkout) < steps.indexOf(files));
  assert(steps.indexOf(list) < steps.indexOf(files));
  assert.equal(list.env.GH_TOKEN, "${{ github.token }}");
  assert.match(list.run, /gh api --paginate --slurp .*\/pulls\/\$PR\/files/);
  assert.match(list.run, /> "\$RUNNER_TEMP\/mac-ci-files\.json"/);
  assert.equal(changes.env?.GH_TOKEN, undefined);
  assert.deepEqual(Object.keys(files.env).sort(), [
    "CHANGED_FILES",
    "HEAD_BRANCH",
  ]);
  assert.match(
    files.run,
    /node scripts\/mac-ci\.mjs < "\$RUNNER_TEMP\/mac-ci-files\.json" >> "\$GITHUB_OUTPUT"/,
  );
  const context = pullRequest();
  assert.equal(evaluate(list.env.PR, context), "42");
  assert.equal(evaluate(files.env.CHANGED_FILES, context), "37");
  assert.equal(evaluate(files.env.HEAD_BRANCH, context), "topic");
});

function checkMacMatrix(arches) {
  assert.deepEqual(jobs.mac.strategy.matrix, { arch: arches });
}

test("push and release builds always build and stage the Mac archive", () => {
  const retry = release(true);
  retry.needs.changes = { result: "skipped", outputs: {} };
  for (const context of [push(), retry]) {
    // Even a stray PR output must never narrow release coverage.
    for (const changes of [
      { result: "skipped", outputs: {} },
      { result: "success", outputs: { mac: "arm64" } },
      { result: "success", outputs: { mac: "none" } },
    ]) {
      context.needs.changes = changes;
      assert(!allows("changes", context));
      assert(allows("mac", context, false, false));
      checkMacMatrix(["arm64"]);
    }
  }
  const stage = jobs.mac.steps.find((step) =>
    step.run?.includes("node scripts/sign-macos.mjs"),
  );
  assert.match(stage.run, /node scripts\/sign-macos\.mjs stage/);
});

test("release-only packaging steps and arm64 uploads are gated to releases and packaging PRs", () => {
  const macSteps = jobs.mac.steps;
  const linuxUpload = jobs.linux.steps.find((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  const macUpload = macSteps.find((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  const rebuildStep = macSteps.find((step) =>
    step.run?.includes("tests/mac-rebuild.sh"),
  );
  const homebrewStep = macSteps.find((step) =>
    step.run?.includes("tests/homebrew.sh"),
  );
  const smokeStep = macSteps.find((step) =>
    step.run?.includes("tests/mac-release-smoke.mjs"),
  );

  // linux_amd64 always uploads (consumed by web job); linux_arm64 only on releases.
  assert.equal(
    evaluate(linuxUpload.if, {
      matrix: { platform: "linux_amd64" },
      inputs: { release_sha: "" },
    }),
    "true",
  );
  assert.equal(
    evaluate(linuxUpload.if, {
      matrix: { platform: "linux_arm64" },
      inputs: { release_sha: "" },
    }),
    "false",
  );
  assert.equal(
    evaluate(linuxUpload.if, {
      matrix: { platform: "linux_arm64" },
      inputs: { release_sha: "a".repeat(40) },
    }),
    "true",
  );

  for (const step of [rebuildStep, homebrewStep, smokeStep, macUpload]) {
    assert(step.if, step.name);
    // Runs on release.yml
    assert.equal(
      evaluate(step.if, {
        inputs: { release_sha: "a".repeat(40) },
        github: { event_name: "workflow_dispatch" },
        needs: { changes: { outputs: { packaging: "false" } } },
      }),
      "true",
      step.name + " release",
    );
    // Runs on packaging PR
    assert.equal(
      evaluate(step.if, {
        inputs: { release_sha: "" },
        github: { event_name: "pull_request" },
        needs: { changes: { outputs: { packaging: "true" } } },
      }),
      "true",
      step.name + " packaging PR",
    );
    // Skipped on non-packaging PR
    assert.equal(
      evaluate(step.if, {
        inputs: { release_sha: "" },
        github: { event_name: "pull_request" },
        needs: { changes: { outputs: { packaging: "false" } } },
      }),
      "false",
      step.name + " non-packaging PR",
    );
    // Skipped on ordinary push
    assert.equal(
      evaluate(step.if, {
        inputs: { release_sha: "" },
        github: { event_name: "push" },
        needs: { changes: { outputs: { packaging: "" } } },
      }),
      "false",
      step.name + " push",
    );
  }

  // Test the packaging classifier step in changes job.
  const pkgStep = jobs.changes.steps.find((s) => s.id === "packaging");
  const classify = (files, count = String(files.length)) => {
    const out = mkdtempSync(join(tmpdir(), "bw-pkg-"));
    try {
      const tempDir = join(out, "tmp");
      mkdirSync(tempDir);
      const output = join(out, "output");
      writeFileSync(output, "");
      writeFileSync(
        join(tempDir, "mac-ci-files.json"),
        JSON.stringify([files]),
      );
      const res = spawnSync("bash", ["-ec", pkgStep.run], {
        encoding: "utf8",
        env: {
          ...process.env,
          RUNNER_TEMP: tempDir,
          GITHUB_OUTPUT: output,
          CHANGED_FILES: count,
        },
      });
      assert.equal(res.status, 0, res.stderr);
      return readFileSync(output, "utf8").trim();
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  };
  for (const filename of [
    "scripts/mac.sh",
    "scripts/mac-ci.mjs",
    "scripts/package.sh",
    "scripts/notices.sh",
    "scripts/sign-macos.mjs",
    "mac/Info.plist",
    "LICENSE",
    "notices/THIRD-PARTY-NOTICES.md",
  ]) {
    assert.equal(classify([{ filename }]), "packaging=true", filename);
  }
  assert.equal(
    classify([{ filename: "web/app.js" }, { filename: "src/main.blood" }]),
    "packaging=false",
  );
  assert.equal(
    classify([{ filename: "docs/note.md", previous_filename: "LICENSE" }]),
    "packaging=true",
  );
  // Truncated / mismatched count fails safe to true.
  assert.equal(
    classify([{ filename: "web/app.js" }], "3000"),
    "packaging=true",
  );
});

test("Mac checks skip only drafts and confirmed documentation changes", () => {
  assert(ci.on.pull_request.types.includes("ready_for_review"));
  const arm = ["arm64"];
  for (const [label, context, arches] of [
    ["ordinary", pullRequest("arm64"), ["arm64"]],
    ["packaging", pullRequest("arm64"), arm],
    [
      "release",
      pullRequest("arm64", "success", "release-please--branches--main"),
      arm,
    ],
    ["failed", pullRequest(undefined, "failure"), arm],
    ["failed after output", pullRequest("arm64", "failure"), arm],
    ["failed after docs output", pullRequest("none", "failure"), arm],
    ["missing output", pullRequest(), arm],
    ["unknown output", pullRequest("false"), arm],
    ["documentation", pullRequest("none"), []],
    ["draft", pullRequest(undefined, "skipped"), []],
  ]) {
    const run = arches.length > 0;
    assert.equal(allows("changes", context), label !== "draft", label);
    assert.equal(allows("mac", context, false, false), run, label);
    if (run) checkMacMatrix(arches);
    // These always run.
    for (const job of ["linux", "container"])
      assert.equal(jobs[job].if, undefined, label + " " + job);
  }
});
