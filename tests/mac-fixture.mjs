import { execFile } from "node:child_process";
import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

export const mac = resolve("build/Bloodwaffle.app/Contents/MacOS");
export const executable = join(mac, "bloodwaffle-server");

export async function interact({ dir, folder, base }, scenario, id = 2) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["tests/mac-smoke.mjs", join(mac, "Bloodwaffle"), "--interaction"],
    {
      timeout: 75000,
      killSignal: "SIGKILL",
      env: {
        HOME: dirname(dir),
        ...(scenario === "layout" ? { TZ: "UTC" } : {}),
        TMPDIR: dirname(dir),
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        BLOODWAFFLE_DIR: await realpath(dir),
        BLOODWAFFLE_FOLDER: await realpath(folder),
        BLOODWAFFLE_PORT: new URL(base).port,
        BLOODWAFFLE_SMOKE_INTERACTION: scenario,
        BLOODWAFFLE_SMOKE_SELECTION: String(id),
        ...(scenario === "layout" && process.env.BW_LAYOUT_OUTPUT
          ? { BLOODWAFFLE_SMOKE_CAPTURE: "1" }
          : {}),
      },
    },
  );
  assert(
    stdout.includes("Desktop interaction passed " + scenario),
    scenario + " never reached the expected result\n" + stdout,
  );
  return stdout;
}
