import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A blocked AppKit main thread can't enforce its own deadline. Sample only
// the disposable launcher and print the call graph, never process arguments.
const app = spawn(process.argv[2], ["--smoke-test"], { stdio: "inherit" });
const deadline = setTimeout(() => {
  process.exitCode = 1;
  console.error("Mac app smoke test timed out after 60 seconds");
  const dir = mkdtempSync(join(tmpdir(), "bw-sample-"));
  try {
    const file = join(dir, "sample.txt");
    const result = spawnSync(
      "/usr/bin/sample",
      [String(app.pid), "1", "10", "-file", file],
      { timeout: 5000, killSignal: "SIGKILL" },
    );
    if (result.status === 0) {
      const graph = readFileSync(file, "utf8").split("Call graph:")[1];
      if (graph)
        console.error(graph.split("Total number in stack")[0].slice(0, 16000));
    } else console.error("Could not sample the stalled launcher");
  } finally {
    app.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

app.once("exit", (code) => {
  clearTimeout(deadline);
  process.exitCode ||= code ?? 1;
});
