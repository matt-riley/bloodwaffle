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

const workflow = parse(readFileSync(".github/workflows/release.yml", "utf8"));
const { jobs } = workflow;
const branch = "refs/heads/main";
const repo = "matt-riley/bloodwaffle";
const homebrew = parse(readFileSync(".github/workflows/homebrew.yml", "utf8"));
test("the tap publishes only the verified formula and cask", () => {
  const { verify, publish } = homebrew.jobs;
  assert.equal(publish.needs, "verify");
  assert.deepEqual(
    publish.steps.slice(1).map(({ env }) => [env.TAP_PATH, env.CONTENT]),
    [
      ["Formula/bloodwaffle.rb", "${{ needs.verify.outputs.formula }}"],
      ["Casks/bloodwaffle-app.rb", "${{ needs.verify.outputs.cask }}"],
    ],
  );
  assert.equal(publish.steps[1].run, publish.steps[2].run);
  for (const name of ["formula", "cask"])
    assert.equal(
      verify.outputs[name],
      "${{ steps.prepare.outputs." + name + " }}",
    );
  assert.deepEqual(Object.keys(homebrew.on), ["workflow_dispatch"]);
  assert.deepEqual(homebrew.permissions, { contents: "read" });
  for (const wf of [homebrew, workflow]) {
    for (const job of Object.values(wf.jobs))
      for (const step of [job, ...(job.steps || [])]) {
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
  const body = expression.trim().replace(/^\$\{\{([\s\S]+)\}\}$/, "$1");
  const tokens = new Lexer(body).lex().tokens;
  const parsed = new Parser(tokens, Object.keys(context), functions).parse();
  const value = new Evaluator(
    parsed,
    JSON.parse(JSON.stringify(context), data.reviver),
    new Map(functions.map((fn) => [fn.name, fn])),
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

function release(retry, signed) {
  const success = { result: "success" };
  const skipped = { result: "skipped" };
  return {
    github: {
      repository: repo,
      ref: branch,
      event_name: retry ? "workflow_dispatch" : "push",
    },
    inputs: { release_sha: retry ? "a".repeat(40) : "" },
    needs: {
      request: retry ? { ...success, outputs: { mode: "publish" } } : skipped,
      linux: success,
      web: success,
      mac: success,
      container: success,
      "release-please": retry
        ? skipped
        : { ...success, outputs: { release_created: "true" } },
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
      publish: success,
    },
  };
}

for (const retry of [true, false])
  for (const signed of [true, false]) {
    const path =
      (retry ? "manual retry" : "normal release") +
      (signed ? " with signing" : " without signing");
    test(path + " runs the required checks and verifies the outcome", () => {
      const context = release(retry, signed);
      assert.equal(allows("release-please", context), !retry);
      assert.equal(allows("prepare", context, false, !retry), true);
      assert.equal(allows("sign-macos", context, false, !retry), signed);
      assert.equal(
        allows("signed-smoke", context, false, !retry && signed),
        signed,
      );
      assert.equal(allows("publish", context, false, !retry && signed), true);
      for (const job of ["prepare", "sign-macos", "signed-smoke", "publish"]) {
        assert.equal(allows(job, context, true, false), false, job);
      }
      context.needs.publish = { result: "skipped" };
      assert(allows("release-status", context, false, false));
      for (const job of ["web", "mac", "container"]) {
        for (const result of ["skipped", "failure", "cancelled"]) {
          const failed = release(retry, signed);
          failed.needs[job] = { result };
          for (const gate of ["release-please", "prepare"]) {
            assert(jobs[gate].needs.includes(job));
            assert(
              !allows(gate, failed, false, false),
              gate + " after " + job + " " + result,
            );
          }
        }
      }
    });
  }

test("a missing or failed signed launch prevents publication, including on retry", () => {
  const smoke = jobs["signed-smoke"];
  assert.deepEqual(
    smoke.strategy.matrix.include.map((row) => row.arch).sort(),
    ["arm64"],
  );
  assert.equal(smoke.strategy["fail-fast"], false);
  for (const retry of [true, false]) {
    const context = release(retry, true);
    const arch = "arm64";
    const receipt = context.needs["signed-smoke"].outputs;
    const expected = receipt[arch];
    for (const actual of ["", "different"]) {
      receipt[arch] = actual;
      assert(!allows("publish", context, false, false));
    }
    receipt[arch] = expected;
    for (const result of ["skipped", "failure", "cancelled"]) {
      context.needs["signed-smoke"].result = result;
      assert(!allows("publish", context, false, false));
      context.needs["sign-macos"].result = result;
      assert(!allows("signed-smoke", context, false, false));
    }
  }
});

test("delegated and already published targets never sign or upload a second time", () => {
  for (const mode of ["delegated", "published"]) {
    const context = release(false, true);
    context.needs.prepare.outputs.mode = mode;
    for (const job of ["sign-macos", "signed-smoke", "publish"])
      assert(!allows(job, context, false, false), job);
  }
  const ordinary = release(false, false);
  ordinary.needs["release-please"].outputs.release_created = "false";
  assert(!allows("prepare", ordinary));
  assert(allows("release-status", ordinary, false, false));
  ordinary.github.event_name = "pull_request";
  assert(!allows("release-status", ordinary, false, false));
});

test("the parent never holds the concurrency slot needed by its rebuild", () => {
  const group = workflow.concurrency.group;
  const key = (context) =>
    group.replace(/\$\{\{(.*?)\}\}/g, (_, expr) => evaluate(expr, context));
  assert.notEqual(key(release(true, true)), key(release(false, true)));
  assert(jobs.publish.concurrency);
});

test("rebuilds serialize separately from pushes and each dispatched run must finish", () => {
  const expr = workflow.concurrency.group.match(/\$\{\{(.*?)\}\}/)[1];
  const retry = release(true, false);
  const another = release(true, false);
  another.inputs.release_sha = "b".repeat(40);
  assert.equal(evaluate(expr, retry), evaluate(expr, another));
  const parent = release(false, false);
  parent.needs.publish = { result: "skipped" };
  parent.needs.prepare.outputs.run = "1234";
  assert(allows("track", parent, false, false));
  parent.needs.prepare.outputs.run = "";
  assert(!allows("track", parent, false, false));
  parent.needs.publish = { result: "success", outputs: { run: "4567" } };
  assert(allows("track", parent, false, false));
  assert(!allows("track", parent, true, false));
  assert.match(
    jobs.track.steps.at(-1).run,
    /gh run watch "\$RUN_ID".*--exit-status/,
  );
});

test("Release Please can update its PR under read-only workflow defaults", () => {
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(jobs["release-please"].permissions, {
    contents: "write",
    issues: "write",
    "pull-requests": "write",
  });
  const pr = release(false, false);
  pr.github.event_name = "pull_request";
  pr.github.ref = "refs/pull/42/merge";
  pr.needs["release-please"] = { result: "skipped" };
  for (const name of ["release-please", "prepare", "release-status"])
    assert(!allows(name, pr), name);
});

test("verify an explicit tag before checkout and do not rebuild a published tag", () => {
  for (const retry of [true, false]) {
    const context = release(retry, true);
    assert.equal(allows("request", context), retry);
    for (const job of ["linux", "mac", "container", "web"])
      assert(allows(job, context, false, retry), job);
    assert.equal(allows("release-please", context, false, false), !retry);
    const failed = release(retry, false);
    failed.needs.linux = { result: "failure" };
    failed.needs.web = { result: "skipped" };
    assert(!allows("web", failed, false, false));
    assert(!allows("release-please", failed, false, false));
  }
  const published = release(true, true);
  published.needs.request.outputs.mode = "published";
  for (const name of ["linux", "mac", "container"]) {
    assert(!allows(name, published));
    const failed = release(true, true);
    failed.needs.request.result = "failure";
    assert(!allows(name, failed, false, false));
  }
  assert(jobs["release-status"].needs.includes("request"));
  published.github.ref = "refs/heads/topic";
  assert(!allows("request", published));
});

test("the browser and Mac checks use their own builds and matching runners", () => {
  assert.equal(jobs.web.needs, "linux");
  assert.equal(jobs["mac-test"], undefined);
  assert.deepEqual(jobs.web.strategy.matrix.browser.slice().sort(), [
    "chromium",
    "webkit",
  ]);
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
  assert.equal(jobs.linux.needs, "request");
  assert.deepEqual(jobs.mac.needs, ["request", "changes"]);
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
    const pr = release(false, false);
    pr.github.event_name = "pull_request";
    pr.github.ref = "refs/pull/59/merge";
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

test("Linux amd64 seeds upgrade binaries on main and rehearses recovery even on PR cache hits", () => {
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
  const depth = checkout.with["fetch-depth"].match(/^\$\{\{(.*)\}\}$/)[1];
  for (const event_name of ["pull_request", "push", "workflow_dispatch"])
    for (const platform of ["linux_amd64", "linux_arm64", "darwin_arm64"]) {
      const context = { github: { event_name }, matrix: { platform } };
      const runs =
        platform === "linux_amd64" && event_name !== "workflow_dispatch";
      assert.equal(evaluate(cache.if, context), String(runs));
      assert.equal(evaluate(depth, context), runs ? "0" : "1");
      assert.equal(evaluate(upgrade.if, context), String(runs));
    }
});

test("Mac builds verify locked Blood packages even after restoring the package store", () => {
  const { steps } = jobs.mac;
  const cache = steps.find(
    (step) => step.with?.path === "~/.cache/blood/v1/pkgs",
  );
  const fetch = steps.find((step) => step.run?.includes("blood pkg fetch"));
  assert.match(cache.uses, /^actions\/cache@/);
  assert.match(cache.with.key, /hashFiles\('mise.toml', 'package.lock'\)/);
  assert.equal(cache.if, "github.event_name != 'workflow_dispatch'");
  assert(steps.indexOf(cache) < steps.indexOf(fetch));
  assert.equal(fetch.if, undefined);
});

test("Mac UI reuse pins Swift sources and tools while dispatched builds compile fresh", () => {
  const { steps } = jobs.mac;
  const inputs = steps.find((step) => step.id === "swift-ui");
  const cache = steps.find(
    (step) => step.with?.path === "${{ runner.temp }}/waffle-ui",
  );
  assert.equal(inputs.if, "github.event_name != 'workflow_dispatch'");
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
  assert.equal(cache.if, "steps.swift-ui.outputs.key != ''");
  assert.equal(
    cache.with.key,
    "waffle-ui-${{ runner.arch }}-${{ steps.swift-ui.outputs.key }}",
  );
  assert.equal(cache.with["restore-keys"], undefined);
  assert(steps.indexOf(inputs) < steps.indexOf(cache));
  assert(
    steps.indexOf(cache) <
      steps.findIndex((step) => step.run?.includes("npm run build:mac")),
  );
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
  assert.equal(key.if, "github.event_name != 'workflow_dispatch'");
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
  assert.equal(reuse.if, "steps.native-cache.outputs.cache-hit == 'true'");
  assert(steps.indexOf(key) < steps.indexOf(cache));
  assert(steps.indexOf(cache) < steps.indexOf(reuse));
  assert(steps.indexOf(reuse) < steps.indexOf(integration));
  assert.equal(integration.if, undefined);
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
  assert.deepEqual(
    workflow.on.pull_request.branches,
    scan.on.pull_request.branches,
  );
  assert.deepEqual(workflow.on.push.branches, ["main"]);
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
    readFileSync(".github/workflows/release.yml", "utf8"),
    /blood-scanner/,
  );
});

function pullRequest(mac, result = "success", head = "topic") {
  const context = release(false, false);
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

test("push, manual CI and tagged retries always build and stage the Mac archive", () => {
  const manual = release(false, false);
  manual.github.event_name = "workflow_dispatch";
  for (const context of [release(false, false), manual, release(true, true)]) {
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

test("Mac checks skip only drafts and confirmed documentation changes", () => {
  assert(workflow.on.pull_request.types.includes("ready_for_review"));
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
    for (const job of ["linux", "container"])
      assert(allows(job, context, false, false), label + " " + job);
  }
});
