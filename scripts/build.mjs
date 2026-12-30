import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

if (Number(process.versions.node.split(".")[0]) < 22) {
  throw new Error("Use Node.js 22 or newer to build Bloodwaffle.");
}
const host =
  process.platform + "_" + (process.arch === "x64" ? "amd64" : process.arch);
const target = process.env.TARGET || host;
if (process.platform === "darwin") {
  if (host !== "darwin_arm64")
    throw new Error("Mac builds require Apple silicon.");
  process.env.MACOSX_DEPLOYMENT_TARGET = "26.0";
}
if (target !== host)
  throw new Error("Unsupported TARGET " + target + " on " + host);
await import("./assets.mjs");

// Keep the working tree usable for development, even after an interrupted build.
// The asset names are the same allowlist the HTTP router serves.
const files = [
  "index.html",
  "app.js",
  "style.css",
  "icon.svg",
  "manifest.webmanifest",
  "vendor/xterm.js",
  "vendor/fit.js",
  "vendor/xterm.css",
  "frame.html",
  "widgets.js",
  "requests.js",
  "appearance.js",
  "waffle-20.svg",
  "waffle-24.svg",
  "activity.js",
  "panes.js",
  "search.js",
  "transcript.js",
  "prose.js",
  "reading.js",
  "plan.js",
  "review.js",
];
const source = [
  "namespace bloodwaffle",
  "",
  "fn embedded_asset(file: str) -> str {",
  "    match file {",
];
for (const file of files) {
  const body = await readFile(join("web", file), "utf8");
  if (!body.length || body.includes('"###') || body.includes("\0")) {
    throw new Error("Cannot embed " + file + " as a Blood raw string");
  }
  source.push('        "' + file + '" => r###"' + body + '"###');
}
source.push('        _ => ""', "    }", "}", "");

const staging = await mkdtemp(join(tmpdir(), "bloodwaffle-build-"));
try {
  for (const path of ["package.blood", "package.lock", "src"]) {
    await cp(path, join(staging, path), { recursive: true });
  }
  await writeFile(join(staging, "src", "embedded.blood"), source.join("\n"));
  const args = ["build", "--release"];
  // Place the complete executable on the same filesystem as its destination.
  const output = resolve(process.env.BW_BINARY || "bloodwaffle");
  const publish = await mkdtemp(join(dirname(output), ".bloodwaffle-build-"));
  try {
    const binary = join(publish, "bloodwaffle");
    execFileSync("blood", [...args, "-o", binary], {
      cwd: staging,
      stdio: "inherit",
    });
    await rename(binary, output);
  } finally {
    await rm(publish, { recursive: true, force: true });
  }
} finally {
  await rm(staging, { recursive: true, force: true });
}
