import { availableParallelism } from "node:os";
import { describe } from "node:test";

function resolveConcurrency(raw = process.env.BW_SERVER_CONCURRENCY) {
  if (raw === undefined || raw === "") {
    return Math.max(4, availableParallelism() * 2);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid BW_SERVER_CONCURRENCY: ${raw}`);
  }
  return value;
}

const concurrency = resolveConcurrency();

// Node's --test-concurrency limits files, not cases inside one file.
// Each setup() uses a separate workspace, server, model and loopback ports.
// Keep the serial entry point for local debugging and older release tags.
describe("server integration", { concurrency }, async () => {
  await import("./server.test.mjs");
});
