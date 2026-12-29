import { describe } from "node:test";

// Node's --test-concurrency limits files, not cases inside one file.
// Each setup() uses a separate workspace, server, model and loopback ports.
// Keep the serial entry point for local debugging and older release tags.
describe("server integration", { concurrency: 4 }, async () => {
  await import("./server.test.mjs");
});
