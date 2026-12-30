import { describe } from "node:test";
import { readdirSync } from "node:fs";

// Each case owns its server, workspace and browser. Limit concurrent browser
// processes on hosted runners and keep the local screenshot path serial.
const files = readdirSync(new URL("./browser/", import.meta.url))
  .filter((name) => name.endsWith(".test.mjs"))
  .sort();

describe("browser", { concurrency: 2 }, async () => {
  for (const file of files) await import("./browser/" + file);
});
