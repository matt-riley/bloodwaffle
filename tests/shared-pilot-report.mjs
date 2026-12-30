import assert from "node:assert/strict";
import { distribution } from "./storage-bench.mjs";

const tasks = ["late", "early", "ignore", "drift", "stable", "decline"];
const arms = ["baseline", "candidate"];

export function schedule(rounds) {
  assert(Number.isSafeInteger(rounds) && rounds > 0);
  const runs = [];
  for (let round = 1; round <= rounds; round++)
    for (const task of tasks)
      for (const arm of round % 2 ? arms : arms.toReversed())
        runs.push({ task, arm, round });
  return runs;
}

function totals(runs) {
  const count = (fn) => runs.reduce((n, r) => n + fn(r), 0);
  const waits = runs.flatMap((r) => r.waits);
  const recovery = runs.filter((r) => r.recovery !== null);
  return {
    trials: runs.length,
    correct: count((r) => Number(r.correct)),
    approvals: waits.length,
    missed: waits.filter((ms) => ms > 5000).length,
    requests: count((r) => r.requests),
    bytes: count((r) => r.bytes),
    repeatedReads: count((r) => Math.max(0, r.reads - 1)),
    stale: count((r) => r.stale),
    reminders: count((r) => r.reminders),
    driftHints: count((r) => r.driftHints),
    recovered: recovery.filter((r) => r.correct).length,
    recovery: recovery.length
      ? distribution(recovery.map((r) => r.recovery))
      : null,
    duration: distribution(runs.map((r) => r.duration)),
    notice: distribution(waits),
  };
}

// A partial set of paired results cannot become a published scorecard.
// Only fixed labels and aggregate measurements leave the fixture.
export function score(runs, rounds) {
  const key = ({ task, arm, round }) => JSON.stringify([task, arm, round]);
  const remaining = new Set(schedule(rounds).map(key));
  const ms = (n) => Number.isFinite(n) && n >= 0;
  for (const run of runs) {
    assert(remaining.delete(key(run)));
    assert.equal(typeof run.correct, "boolean");
    assert(ms(run.duration));
    assert(
      ["drift", "stable"].includes(run.task)
        ? ms(run.recovery)
        : run.recovery === null,
    );
    assert(
      Array.isArray(run.waits) &&
        run.waits.length === (run.task === "decline" ? 2 : 1) &&
        run.waits.every(ms),
    );
    for (const k of [
      "requests",
      "bytes",
      "reads",
      "stale",
      "reminders",
      "driftHints",
    ])
      assert(Number.isSafeInteger(run[k]) && run[k] >= 0);
  }
  assert.equal(remaining.size, 0);
  const results = {};
  for (const arm of arms) {
    const group = runs.filter((r) => r.arm === arm);
    const summary = totals(group);
    summary.tasks = {};
    for (const task of tasks)
      summary.tasks[task] = totals(group.filter((r) => r.task === task));
    results[arm] = summary;
  }
  return results;
}
