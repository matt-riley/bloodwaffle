import { describe } from "node:test";
import { readdirSync } from "node:fs";

// Each case owns its server, workspace and browser context, and shares one
// browser process. The local screenshot path stays serial.
const concurrency = process.env.BW_SHOTS
  ? 1
  : Number(process.env.BW_BROWSER_CONCURRENCY || 4);
const files = readdirSync(new URL("./browser/", import.meta.url))
  .filter((name) => name.endsWith(".test.mjs"))
  .sort();

describe("browser", { concurrency }, async () => {
  for (const file of files) await import("./browser/" + file);
});
