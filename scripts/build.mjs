import "./assets.mjs";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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
  if (process.env.TARGET === "darwin_amd64") {
    // Full LTO avoids invalid x86_64 Mach-O relocations with Blood 0.0.23.
    args.push("--target", "x86_64-apple-darwin", "--lto", "full");
  } else if (
    process.env.TARGET === "darwin_arm64" &&
    process.arch !== "arm64"
  ) {
    args.push("--target", "aarch64-apple-darwin");
  }
  execFileSync(
    "blood",
    [...args, "-o", resolve(process.env.BW_BINARY || "bloodwaffle")],
    { cwd: staging, stdio: "inherit" },
  );
} finally {
  await rm(staging, { recursive: true, force: true });
}
