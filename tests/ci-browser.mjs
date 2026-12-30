import { describe } from "node:test";

// Each case owns its server, workspace and browser. Limit concurrent browser
// processes on hosted runners and keep the local screenshot path serial.
describe("browser", { concurrency: 2 }, async () => {
  await import("./browser.mjs");
});
