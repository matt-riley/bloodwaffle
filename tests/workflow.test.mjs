import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { Lexer, Parser, Evaluator, data } from "@actions/expressions";

const workflow = parse(readFileSync(".github/workflows/release.yml", "utf8"));
const { jobs } = workflow;
const branch = "refs/heads/main";
const repo = "matt-riley/bloodwaffle";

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
  const tokens = new Lexer(expression).lex().tokens;
  const parsed = new Parser(tokens, Object.keys(context), functions).parse();
  return new Evaluator(
    parsed,
    JSON.parse(JSON.stringify(context), data.reviver),
    new Map(functions.map((fn) => [fn.name, fn])),
  )
    .evaluate()
    .coerceString();
}

function allows(name, context, cancelled = false, ok = true) {
  const condition = jobs[name].if;
  if (!ok && !/\b(cancelled|success|failure|always)\(/.test(condition))
    return false;
  return evaluate(condition, context, cancelled, ok) === "true";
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
      "mac-test": success,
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
        ? { ...success, outputs: { arm64: "arm", amd64: "intel" } }
        : skipped,
      "signed-smoke": signed
        ? { ...success, outputs: { arm64: "arm", amd64: "intel" } }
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
      for (const job of ["web", "mac-test", "container"]) {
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
    ["amd64", "arm64"],
  );
  assert.equal(smoke.strategy["fail-fast"], false);
  for (const retry of [true, false]) {
    const context = release(retry, true);
    for (const arch of ["amd64", "arm64"]) {
      const receipt = context.needs["signed-smoke"].outputs;
      const expected = receipt[arch];
      for (const actual of ["", "different"]) {
        receipt[arch] = actual;
        assert(!allows("publish", context, false, false));
      }
      receipt[arch] = expected;
    }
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
    for (const job of ["linux", "mac", "container", "mac-test", "web"])
      assert(allows(job, context, false, retry), job);
    assert.equal(allows("release-please", context, false, false), !retry);
    for (const [platform, check] of [
      ["linux", "web"],
      ["mac", "mac-test"],
    ]) {
      const failed = release(retry, false);
      failed.needs[platform] = { result: "failure" };
      failed.needs[check] = { result: "skipped" };
      assert(!allows(check, failed, false, false));
      assert(!allows("release-please", failed, false, false));
    }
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

test("the browser and Mac checks depend only on their own builds", () => {
  assert.equal(jobs.web.needs, "linux");
  assert.equal(jobs["mac-test"].needs, "mac");
  assert.deepEqual(jobs.web.strategy.matrix.browser.slice().sort(), [
    "chromium",
    "webkit",
  ]);
  const macRunners = (name) =>
    jobs[name].strategy.matrix.include
      .map(({ arch, runner }) => [arch, runner])
      .sort();
  assert.deepEqual(macRunners("mac-test"), [
    ["amd64", "macos-15-intel"],
    ["arm64", "macos-latest"],
  ]);
  assert.deepEqual(
    macRunners("signed-smoke"),
    macRunners("mac-test"),
    "test published downloads on the same hardware and OS as the Mac archives",
  );
  for (const name of ["mac", "linux"]) {
    assert([jobs[name].needs].flat().includes("request"));
    assert.deepEqual(
      jobs[name].strategy.matrix.include.map((row) => row.platform).sort(),
      ["amd64", "arm64"].map(
        (arch) => (name === "mac" ? "darwin" : "linux") + "_" + arch,
      ),
    );
  }
  for (const job of ["mac", "linux", "web", "mac-test"]) {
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

test("only Linux amd64 pull requests fetch history for release recovery", () => {
  const steps = jobs.linux.steps;
  const checkout = steps.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  const upgrade = steps.find((step) => step.run === "sh tests/upgrade.sh");
  assert.equal(checkout.with["persist-credentials"], false);
  const depth = checkout.with["fetch-depth"].match(/^\$\{\{(.*)\}\}$/)[1];
  for (const event_name of ["pull_request", "push", "workflow_dispatch"])
    for (const platform of ["linux_amd64", "linux_arm64", "darwin_arm64"]) {
      const context = { github: { event_name }, matrix: { platform } };
      const runs = platform === "linux_amd64" && event_name === "pull_request";
      assert.equal(evaluate(depth, context), runs ? "0" : "1");
      assert.equal(evaluate(upgrade.if, context), String(runs));
    }
});

test("Mac archive jobs run the matching prebuilt quit test without publishing it", () => {
  const upload = jobs.mac.steps.find((step) =>
    step.with?.name?.startsWith("mac-window-"),
  );
  const download = jobs["mac-test"].steps.find((step) =>
    step.with?.name?.startsWith("mac-window-"),
  );
  assert(upload && download);
  for (const { arch } of jobs["mac-test"].strategy.matrix.include) {
    const platform = "darwin_" + arch;
    assert.equal(
      upload.with.name.replace("${{ matrix.platform }}", platform),
      download.with.name.replace("${{ matrix.arch }}", arch),
    );
  }
  assert.equal(upload.with.path, "build/mac-window");
  assert(
    jobs["mac-test"].steps.some((step) =>
      step.run?.includes("BW_WINDOW_TEST="),
    ),
  );
});

test("both archive jobs exercise the bundled server and Intel downloads its native test binary", () => {
  const name = "mac-integration-intel";
  for (const job of [jobs.mac, jobs["mac-test"]]) {
    const artifact = job.steps.find((step) => step.with?.name === name);
    assert.match(artifact.if, /amd64/);
    assert.match(artifact.if, /native-build/);
  }
  const integration = jobs["mac-test"].steps.find((step) =>
    step.run?.includes("BW_NATIVE_EXECUTABLE"),
  );
  assert.match(
    integration.run,
    /Bloodwaffle.app\/Contents\/MacOS\/bloodwaffle-server/,
  );
});

test("the third-party Blood scan is pinned, read-only and separate from releases", () => {
  const text = readFileSync(".github/workflows/blood-scan.yml", "utf8");
  const scan = parse(text);
  assert.deepEqual(scan.on, {
    push: { branches: ["main"] },
    pull_request: { branches: ["main"] },
  });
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

test("draft and documentation pull requests skip only the Mac jobs", () => {
  const pr = (draft, mac) => {
    const context = release(false, false);
    context.github.event_name = "pull_request";
    context.github.event = { pull_request: { draft } };
    context.needs.changes = { result: "success", outputs: { mac } };
    return context;
  };
  assert(workflow.on.pull_request.types.includes("ready_for_review"));
  assert(jobs.mac.needs.includes("changes"));
  // An empty output means that the file check itself failed.
  for (const [draft, mac, runs] of [
    [false, "true", true],
    [false, "", true],
    [false, "false", false],
    [true, "", false],
  ]) {
    const context = pr(draft, mac);
    assert.equal(allows("changes", context), !draft);
    assert.equal(allows("mac", context, false, false), runs);
    for (const job of ["linux", "container"])
      assert(allows(job, context, false, false), job);
  }
  for (const retry of [true, false]) {
    const context = release(retry, false);
    context.needs.changes = { result: "skipped", outputs: {} };
    assert(!allows("changes", context));
    assert(allows("mac", context, false, false));
  }
});

test("documentation detection treats any other or renamed file as code", () => {
  const { run } = jobs.changes.steps[0];
  const pattern = new RegExp(run.match(/grep -qvE '([^']+)'/)[1]);
  assert.match(run, /previous_filename/);
  for (const path of ["docs/hosting.md", "docs/planning.png", "README.md"])
    assert.match(path, pattern);
  for (const path of [
    "mac/docs/a.md",
    "README.md.sh",
    "notices/LICENSE",
    "src",
  ])
    assert.doesNotMatch(path, pattern);
});

test("every Mac host job uses the same cache identity", () => {
  const host = parse(
    readFileSync(".github/workflows/mac-host.yml", "utf8"),
  ).jobs;
  const steps = Object.values(host).flatMap((job) =>
    job.steps.filter((step) => step.uses?.startsWith("actions/cache/")),
  );
  assert.equal(steps.length, 3);
  // GitHub hashes the literal path with the key, so a different path misses.
  assert.equal(new Set(steps.map((step) => step.with.path)).size, 1);
  for (const step of steps.slice(1))
    assert.equal(step.with.key, "${{ needs.cache.outputs.key }}");
});
