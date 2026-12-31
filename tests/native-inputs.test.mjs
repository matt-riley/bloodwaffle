import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
