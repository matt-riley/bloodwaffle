import { describe } from "node:test";

// Each case owns its server, workspace and browser context, and shares one
// browser process. The local screenshot path stays serial.
const concurrency = process.env.BW_SHOTS
  ? 1
  : Number(process.env.BW_BROWSER_CONCURRENCY || 4);
describe("browser", { concurrency }, async () => {
  await import("./browser.mjs");
});
