import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { swiftInputs } from "./native-inputs.mjs";

// The shape "swift package dump-package" prints for mac/Swift/Package.swift.
const target = (name, fields) => ({
  name,
  exclude: [],
  dependencies: [],
  ...fields,
});
const manifest = {
  targets: [
    target("WaffleCore", {
      path: ".",
      sources: ["Models", "Stores"],
      exclude: ["App", "Harness"],
    }),
    target("WaffleUI", { path: ".", sources: ["App"] }),
    target("Harness", {
      path: "Harness",
      dependencies: [{ byName: ["WaffleCore", null] }],
    }),
  ],
};

test("harness inputs follow the product's local targets only", (t) => {
  const root = mkdtempSync(join(tmpdir(), "bw-inputs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of [
    "Models/A.swift",
    "Stores/B.swift",
    "App/View.swift",
    "Harness/main.swift",
  ]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  assert.deepEqual(
    swiftInputs(manifest, root, "Harness"),
    ["Harness/main.swift", "Models/A.swift", "Stores/B.swift"].map((file) =>
      join(root, file),
    ),
  );
});

test("harness inputs refuse a manifest they cannot follow", () => {
  const harness = (fields) => ({ targets: [target("Harness", fields)] });
  assert.throws(() => swiftInputs({ targets: [] }, ".", "Harness"));
  assert.throws(() => swiftInputs(harness({}), ".", "Harness"));
  assert.throws(() =>
    swiftInputs(
      harness({ path: "tests", dependencies: [{ plugin: ["x"] }] }),
      ".",
      "Harness",
    ),
  );
});

test("the harness uses only a complete matching core and retries from source", (t) => {
  const root = mkdtempSync(join(tmpdir(), "bw-core-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = "a".repeat(64);
  const cache = join(root, "ui cache");
  const core = join(cache, "core", key);
  mkdirSync(core, { recursive: true });
  const env = {
    ...process.env,
    PATH: root + ":" + process.env.PATH,
    BW_SWIFT_CACHE: cache,
    BW_SWIFT_CACHE_KEY: key,
    BW_NATIVE_CORE: "unverified",
  };
  // Stand in for Xcode on the Linux metadata job. Record each build attempt
  // in the executable that the caller publishes.
  writeFileSync(
    join(root, "xcrun"),
    `#!/bin/sh
case "$*" in
  *--show-bin-path*) pwd ;;
  *)
    echo "\${BW_NATIVE_CORE:-source}" >> NativeIntegration
    if [ -n "$BW_NATIVE_CORE" ] && [ -n "$REJECT_CORE" ]; then exit 1; fi
    if [ -n "$REJECT_ALL" ]; then exit 1; fi ;;
esac
`,
    { mode: 0o755 },
  );
  const run = (extra = {}) => {
    writeFileSync(join(root, "NativeIntegration"), "");
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL("./native-build.mjs", import.meta.url))],
      {
        cwd: root,
        env: { ...env, ...extra },
        stdio: "pipe",
      },
    );
    return readFileSync(join(root, "build/native-integration"), "utf8")
      .trim()
      .split("\n");
  };
  assert.deepEqual(run(), ["source"]);
  const files = ["WaffleCore.swiftmodule", "libWaffleCore.a"];
  for (const name of files) writeFileSync(join(core, name), name);
  writeFileSync(
    join(core, "checksums"),
    execFileSync("shasum", ["-a", "256", ...files], { cwd: core }),
  );
  assert.deepEqual(run(), [core]);
  assert.deepEqual(run({ BW_SWIFT_CACHE_KEY: "b".repeat(64) }), ["source"]);
  assert.deepEqual(run({ REJECT_CORE: "1" }), [core, "source"]);
  assert.throws(() => run({ REJECT_ALL: "1" }), /Command failed/);
  writeFileSync(join(core, files[1]), "damaged");
  assert.deepEqual(run(), ["source"]);
});
