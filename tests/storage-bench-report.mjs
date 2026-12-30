import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { distribution } from "./storage-bench.mjs";

const report = JSON.parse(await readFile("build/storage-bench.json", "utf8"));
const { env, seed, baseline, candidate, decision, runs } = report;
const lines = [
  "# Workspace storage results on " + env.os + " " + env.arch,
  "",
  env.cpu +
    " · " +
    env.logical +
    " logical CPUs · " +
    env.ramGiB +
    " GiB · kernel " +
    env.kernel +
    " · Node " +
    env.node +
    " · seed " +
    seed +
    ".",
  "",
  "Baseline `" +
    baseline.slice(0, 12) +
    "` and candidate `" +
    candidate.slice(0, 12) +
    "`. The pilot result on this host was **" +
    (decision === "retain"
      ? "retain snapshots"
      : "prototype transactional storage") +
    "**.",
  "",
  "Each timing cell shows p50 / p95 / maximum in milliseconds across three runs. Brackets give the range of individual run p95 values for the concurrent operations. Each run contributes 20 edit, read and terminal samples, five separate message saves and one shutdown.",
  "",
  "| Size | Turns | Editors | Build | Edit | State read | Terminal echo | Message | Shutdown |",
  "| --- | ---: | ---: | --- | --- | --- | --- | --- | --- |",
];
const costs = [
  "",
  "## Snapshot costs",
  "",
  "The first three columns after build give median final site size, median logical bytes written across 25 measured saves and maximum observed process memory in MiB. Memory is " +
    (env.os === "darwin"
      ? "the macOS lifetime peak physical footprint"
      : "Linux VmHWM") +
    " through the last save. Phase times show medians in milliseconds across 15 independent measurements. Commit includes ordered file sync, close, rename and directory sync.",
  "",
  "| Size | Turns | Editors | Build | Site | Written | Peak | Copy site | Copy item | Encode site | Encode item | Stage write | Commit |",
  "| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
];
function row(cells) {
  return "| " + cells.join(" | ") + " |";
}
function timing(group, key, spread = false) {
  const values = distribution(group.flatMap((r) => r[key]));
  let text = [values.p50, values.p95, values.max]
    .map((n) => n.toFixed(2))
    .join(" / ");
  if (spread) {
    const ranks = group.map((r) => distribution(r[key]).p95);
    text +=
      " [" +
      Math.min(...ranks).toFixed(2) +
      "–" +
      Math.max(...ranks).toFixed(2) +
      "]";
  }
  return text;
}
assert.equal(runs.length, 54);
for (const { size } of report.sizes)
  for (const turns of [0, 1, 3])
    for (const version of ["baseline", "candidate"]) {
      const group = runs.filter(
        (r) => r.size === size && r.turns === turns && r.version === version,
      );
      assert.equal(group.length, 3);
      const label = [size, turns, group[0].editors, version];
      lines.push(
        row([
          ...label,
          ...["edit", "read", "terminal"].map((k) => timing(group, k, true)),
          timing(group, "message"),
          timing(group, "shutdown"),
        ]),
      );
      const phases = group.flatMap((r) => r.costs);
      const mid = (key) =>
        (distribution(group.map((r) => r[key])).p50 / 1024 ** 2).toFixed(3);
      const memory = Math.max(...group.map((r) => r.peakMiB)).toFixed(1);
      const phase = (key) =>
        (distribution(phases.map((p) => p[key])).p50 / 1e6).toFixed(4);
      costs.push(
        row([
          ...label,
          mid("siteBytes"),
          mid("bytes"),
          memory,
          ...[
            "copySite",
            "copyItem",
            "encodeSite",
            "encodeItem",
            "write",
            "commit",
          ].map(phase),
        ]),
      );
    }
await writeFile("build/storage-bench.md", [...lines, ...costs, ""].join("\n"));
