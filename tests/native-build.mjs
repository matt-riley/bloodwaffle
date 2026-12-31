import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { swiftInputs } from "./native-inputs.mjs";

// Always discover inputs from the source graph, even on a cache hit.
const sourceEnv = { ...process.env };
delete sourceEnv.BW_NATIVE_CORE;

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
      { encoding: "utf8", env: sourceEnv },
    ),
  );
  return [
    "mac/Swift/Package.swift",
    "mac/Swift/Package.resolved",
    ...swiftInputs(manifest, "mac/Swift", "NativeIntegration"),
  ];
}

// scripts/mac.sh exports the module and its archive together. The UI key
// covers the app sources and toolchain, independently of harness edits.
function cachedCore() {
  const { BW_SWIFT_CACHE: cache, BW_SWIFT_CACHE_KEY: key } = sourceEnv;
  if (!cache || !/^[a-f0-9]{64}$/.test(key)) return;
  const dir = resolve(cache, "core", key);
  try {
    const sums = readFileSync(join(dir, "checksums"));
    const actual = execFileSync(
      "shasum",
      ["-a", "256", "WaffleCore.swiftmodule", "libWaffleCore.a"],
      { cwd: dir },
    );
    if (sums.equals(actual)) return dir;
  } catch {
    // Older and incomplete caches can still supply the app archive.
  }
}

// Parallelism and the scratch directory do not change what is built, so they
// stay out of the key. This file covers how they are passed.
if (process.argv[2] === "--cache-key") {
  const hash = createHash("sha256");
  hash.update(JSON.stringify(args));
  hash.update(readFileSync(new URL(import.meta.url)));
  hash.update(readFileSync(new URL("./native-inputs.mjs", import.meta.url)));
  hash.update(readFileSync(new URL("../scripts/mac.sh", import.meta.url)));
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
  const core = cachedCore();
  let env = core ? { ...sourceEnv, BW_NATIVE_CORE: core } : sourceEnv;
  if (core) console.log("Using cached WaffleCore for NativeIntegration");
  try {
    execFileSync("xcrun", build, { stdio: "inherit", env });
  } catch (error) {
    if (!core) throw error;
    console.warn("Cached build failed. Retrying with WaffleCore from source.");
    env = sourceEnv;
    execFileSync("xcrun", build, { stdio: "inherit", env });
  }
  const products = execFileSync("xcrun", [...build, "--show-bin-path"], {
    encoding: "utf8",
    env,
  }).trim();
  mkdirSync("build", { recursive: true });
  // Never rewrite an executable in place: macOS can kill the next launch.
  const temporary = "build/native-integration." + process.pid;
  copyFileSync(join(products, "NativeIntegration"), temporary);
  renameSync(temporary, "build/native-integration");
}
