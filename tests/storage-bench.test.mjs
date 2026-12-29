import test from "node:test";
import assert from "node:assert/strict";
import { distribution, decision } from "./storage-bench.mjs";

test("workspace benchmarks report nearest-rank percentiles and the actual maximum", () => {
  const values = Array.from({ length: 20 }, (_, i) => 20 - i);
  assert.deepEqual(distribution(values), { p50: 10, p95: 19, max: 20 });
  assert.equal(values[0], 20);
  assert.throws(() => distribution([]));
});

test("a repeated pilot miss motivates a prototype without gating on a single outlier or stress case", () => {
  const sample = (ms, size = "pilot", version = "candidate") => ({
    size,
    version,
    turns: 3,
    editors: 2,
    edit: [ms],
    read: [2],
    terminal: [5],
    shutdown: 50,
    peakMiB: 32,
  });
  const control = [
    sample(500, "stress"),
    sample(500, "stress"),
    sample(500, "pilot", "baseline"),
  ];
  const runs = [...control, sample(10), sample(150), sample(20)];
  assert.equal(decision(runs), "retain");
  runs[3] = sample(110);
  assert.equal(decision(runs), "prototype");
  assert.equal(decision([]), "incomplete");
});
