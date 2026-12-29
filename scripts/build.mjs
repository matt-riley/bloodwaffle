import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

if (Number(process.versions.node.split(".")[0]) < 22) {
  throw new Error("Use Node.js 22 or newer to build Bloodwaffle.");
}
const host =
  process.platform + "_" + (process.arch === "x64" ? "amd64" : process.arch);
const target = process.env.TARGET || host;
const supported =
  process.platform === "darwin" ? ["darwin_arm64", "darwin_amd64"] : [host];
if (!supported.includes(target)) {
  throw new Error(
    "Unsupported TARGET " +
      target +
      " on " +
      host +
      ". Choose " +
      supported.join(" or ") +
      ".",
  );
}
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
  if (target === "darwin_amd64") {
    // Full LTO avoids invalid x86_64 Mach-O relocations with Blood 0.0.23.
    args.push("--target", "x86_64-apple-darwin", "--lto", "full");
  } else if (target === "darwin_arm64" && process.arch !== "arm64") {
    args.push("--target", "aarch64-apple-darwin");
  }
  // Place the complete executable on the same filesystem as its destination.
  const output = resolve(process.env.BW_BINARY || "bloodwaffle");
  const publish = await mkdtemp(join(dirname(output), ".bloodwaffle-build-"));
  try {
    const binary = join(publish, "bloodwaffle");
    execFileSync("blood", [...args, "-o", binary], {
      cwd: staging,
      stdio: "inherit",
    });
    if (process.platform === "darwin") {
      // The build host may lack Rosetta. Bind the cross-built executable
      // to the version in the exact source copy supplied to the compiler.
      const source = await readFile(join(staging, "src/main.blood"), "utf8");
      const version = source.match(/^const VERSION: str = "([^"]+)"/m)?.[1];
      if (!version) throw new Error("Missing Bloodwaffle server version.");
      const digest = createHash("sha256")
        .update(await readFile(binary))
        .digest("hex");
      await mkdir("build", { recursive: true });
      await writeFile(
        join("build", target + ".cli"),
        digest + " " + version + "\n",
      );
    }
    await rename(binary, output);
  } finally {
    await rm(publish, { recursive: true, force: true });
  }
} finally {
  await rm(staging, { recursive: true, force: true });
}
