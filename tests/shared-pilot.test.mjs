import assert from "node:assert/strict";
import test from "node:test";
import { score, schedule } from "./shared-pilot-report.mjs";

const samples = () =>
  schedule(2).map(({ task, arm, round }) => ({
    task,
    arm,
    round,
    correct: round === 2,
    waits: task === "decline" ? [40, 5001] : [5000],
    duration: round * 9000,
    requests: 2,
    bytes: 42,
    reads: task === "drift" ? 2 : 1,
    stale: task === "drift" ? 1 : 0,
    reminders: 0,
    driftHints: task === "drift" ? 1 : 0,
    recovery: ["stable", "drift"].includes(task) ? round * 10 : null,
  }));

test("paired pilot counts failures, repeated reads and slow approvals without exporting fixture details", () => {
  const runs = samples();
  runs[0].prompt = "private content";
  const report = score(runs, 2);
  assert(!JSON.stringify(report).includes("private content"));
  const baseline = report.baseline;
  assert.equal(baseline.trials, 12);
  assert.equal(baseline.correct, 6);
  assert.equal(baseline.missed, 2);
  assert.equal(baseline.approvals, 14);
  assert.equal(baseline.repeatedReads, 2);
  assert.equal(baseline.requests, 24);
  assert.equal(baseline.bytes, 504);
  assert.equal(baseline.tasks.drift.stale, 2);
  assert.equal(baseline.driftHints, 2);
  assert.equal(baseline.recovered, 2);
  assert.equal(baseline.tasks.drift.recovered, 1);
  assert.equal(baseline.tasks.drift.recovery.p95, 20);
  assert.equal(baseline.duration.p50, 9000);
  assert.equal(baseline.duration.p95, 18000);
  assert.deepEqual(baseline, report.candidate);
});

test("paired pilot reverses order and rejects missing, duplicate and malformed trials", () => {
  const runs = samples();
  assert.equal(runs[0].arm, "baseline");
  assert.equal(runs[12].arm, "candidate");
  assert.throws(() => score(runs.slice(1), 2));
  assert.throws(() => score([...runs.slice(1), runs[1]], 2));
  for (const bad of [
    { requests: -1 },
    { driftHints: NaN },
    { recovery: 10 },
    { duration: NaN },
    { correct: "false" },
    { waits: [] },
    { task: "secret" },
  ]) {
    assert.throws(() => score([{ ...runs[0], ...bad }, ...runs.slice(1)], 2));
  }
});
