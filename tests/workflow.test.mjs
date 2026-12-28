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
      build: success,
      intel: success,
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
      context.needs.intel = { result: "failure" };
      assert(!allows("prepare", context, false, false));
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
    for (const job of ["build", "container", "intel"])
      assert(allows(job, context, false, retry), job);
    assert.equal(allows("release-please", context, false, false), !retry);
    context.needs.build = { result: "failure" };
    context.needs.intel = { result: "skipped" };
    assert(!allows("intel", context, false, false));
    assert(!allows("release-please", context, false, false));
  }
  const published = release(true, true);
  published.needs.request.outputs.mode = "published";
  for (const name of ["build", "container"]) {
    assert(!allows(name, published));
    const failed = release(true, true);
    failed.needs.request.result = "failure";
    assert(!allows(name, failed, false, false));
  }
  assert(jobs["release-status"].needs.includes("request"));
  published.github.ref = "refs/heads/topic";
  assert(!allows("request", published));
});
