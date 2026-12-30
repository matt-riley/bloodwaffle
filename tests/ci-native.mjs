import { describe } from "node:test";

// Compile once before any fixture starts its deadlines. Each test owns its
// server, workspace and proxy. Keep the local native entry point serial.
if (!process.env.BW_NATIVE_EXECUTABLE) await import("./native-build.mjs");
describe("native integration", { concurrency: 3 }, async () => {
  await import("./native.mjs");
});
