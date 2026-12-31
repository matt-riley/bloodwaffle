import { execFileSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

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
  "computer.svg",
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

// Blood keys its incremental compiler cache on the source directory, so CI
// stages at a fixed path. Other builds use a disposable one.
const marker = ".bloodwaffle-stage";

// Resolve symlinks in whatever part of the path already exists.
async function canonical(path) {
  try {
    return await realpath(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return join(await canonical(dirname(path)), basename(path));
  }
}

function contains(parent, child) {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(".." + sep);
}

// The stage is emptied before each build, so it must never hold the checkout,
// home or output, or sit among the sources.
async function checkStage(stage, output) {
  const root = await canonical(process.cwd());
  if (
    contains(stage, root) ||
    contains(stage, await canonical(homedir())) ||
    contains(join(root, "src"), stage) ||
    contains(stage, await canonical(output))
  )
    throw new Error("Refusing unsafe BW_BUILD_STAGE: " + stage);
}

// Only empty a directory that is new, empty or one of ours.
async function prepareStage(stage) {
  await mkdir(stage, { recursive: true });
  const entries = await readdir(stage);
  if (entries.length && !entries.includes(marker))
    throw new Error("Refusing to clean unrecognised BW_BUILD_STAGE: " + stage);
  // The marker goes first and stays, so an interrupted clean can resume.
  await writeFile(join(stage, marker), "");
  for (const entry of entries)
    if (entry !== marker)
      await rm(join(stage, entry), { recursive: true, force: true });
}

// Returns the staging directory and how to release it.
async function claimStage(output) {
  if (process.env.BW_BUILD_STAGE || process.env.CI === "true") {
    const stage = await canonical(
      resolve(process.env.BW_BUILD_STAGE || join(".build", "blood-stage")),
    );
    await checkStage(stage, output);
    const lock = stage + ".lock";
    await mkdir(dirname(stage), { recursive: true });
    try {
      await mkdir(lock);
      const release = () => rm(lock, { recursive: true, force: true });
      try {
        await prepareStage(stage);
      } catch (error) {
        await release();
        throw error;
      }
      return { staging: stage, release };
    } catch (error) {
      if (error.code !== "EEXIST" || error.path !== lock) throw error;
      // Another build owns it, or one was killed. Never share the sources.
      console.warn(
        "Build stage is locked; using a temporary one. If no build is running, remove " +
          lock,
      );
    }
  }
  const staging = await mkdtemp(join(tmpdir(), "bloodwaffle-build-"));
  return {
    staging,
    release: () => rm(staging, { recursive: true, force: true }),
  };
}

const output = resolve(process.env.BW_BINARY || "bloodwaffle");
const { staging, release } = await claimStage(output);
try {
  for (const path of ["package.blood", "package.lock", "src"]) {
    await cp(path, join(staging, path), { recursive: true });
  }
  await writeFile(join(staging, "src", "embedded.blood"), source.join("\n"));
  const args = ["build", "--release"];
  // Place the complete executable on the same filesystem as its destination.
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
  await release();
}
