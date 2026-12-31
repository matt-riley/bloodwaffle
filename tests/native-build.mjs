import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { swiftInputs } from "./native-inputs.mjs";

// The NativeIntegration product links its tests with WaffleCore.
const args = [
  "--sdk",
  "macosx",
  "swift",
  "build",
  "--package-path",
  "mac/Swift",
  "--disable-automatic-resolution",
  "--configuration",
  "release",
  "--arch",
  "arm64",
  "--product",
  "NativeIntegration",
  // Debug info for the long test bodies more than doubles their compile.
  // scripts/mac.sh passes the same, so neither build invalidates WaffleCore.
  "-debug-info-format",
  "none",
];

// Package.swift decides which files these are, so ask SwiftPM. App-only views
// are not inputs.
function inputs() {
  const manifest = JSON.parse(
    execFileSync(
      "xcrun",
      ["swift", "package", "--package-path", "mac/Swift", "dump-package"],
      { encoding: "utf8" },
    ),
  );
  return [
    "mac/Swift/Package.swift",
    "mac/Swift/Package.resolved",
    ...swiftInputs(manifest, "mac/Swift", "NativeIntegration"),
  ];
}

// Parallelism and the scratch directory do not change what is built, so they
// stay out of the key. This file covers how they are passed.
if (process.argv[2] === "--cache-key") {
  const hash = createHash("sha256");
  hash.update(JSON.stringify(args));
  hash.update(readFileSync(new URL(import.meta.url)));
  hash.update(readFileSync(new URL("./native-inputs.mjs", import.meta.url)));
  hash.update(execFileSync("xcodebuild", ["-version"]));
  hash.update(execFileSync("xcrun", ["swiftc", "--version"]));
  hash.update(
    execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-build-version"]),
  );
  for (const file of inputs()) {
    hash.update(file + "\0");
    hash.update(createHash("sha256").update(readFileSync(file)).digest());
  }
  console.log(hash.digest("hex"));
} else {
  const jobs = String(availableParallelism());
  const build = [
    ...args,
    // Reuses the dependencies scripts/mac.sh resolved.
    "--scratch-path",
    process.env.BW_SWIFT_SCRATCH || "build/ghostty",
    "--jobs",
    jobs,
  ];
  execFileSync("xcrun", build, { stdio: "inherit" });
  const products = execFileSync("xcrun", [...build, "--show-bin-path"], {
    encoding: "utf8",
  }).trim();
  mkdirSync("build", { recursive: true });
  // Never rewrite an executable in place: macOS can kill the next launch.
  const temporary = "build/native-integration." + process.pid;
  copyFileSync(join(products, "NativeIntegration"), temporary);
  renameSync(temporary, "build/native-integration");
}
