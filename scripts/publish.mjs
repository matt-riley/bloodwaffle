import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function validate(dir, file, sha, version, mac) {
  const data = readFileSync(join(dir, file));
  const tar = (...args) =>
    execFileSync("tar", args, { cwd: dir, encoding: "utf8" }).trim();
  const contents = new Set(tar("-tzf", file).split("\n"));
  const entries = [
    "bloodwaffle",
    "version.txt",
    "COMMIT",
    "README.md",
    "LICENSE",
    "notices/Earendil-LICENSE",
    "notices/LICENSE",
    "notices/LICENSE-xterm",
    "notices/LICENSE-fit",
    "notices/UNICODE-LICENSE.txt",
    "notices/THIRD-PARTY-NOTICES.md",
  ];
  if (mac)
    entries.push(
      "Bloodwaffle.app/Contents/Info.plist",
      "Bloodwaffle.app/Contents/Resources/Bloodwaffle.icns",
      "Bloodwaffle.app/Contents/MacOS/Bloodwaffle",
      "Bloodwaffle.app/Contents/MacOS/bloodwaffle-server",
    );
  for (const entry of entries) {
    if (!contents.has(entry)) throw new Error(file + " is missing " + entry);
  }
  if (tar("-xOzf", file, "COMMIT") !== sha)
    throw new Error(file + " has the wrong commit");
  if (tar("-xOzf", file, "version.txt") !== version)
    throw new Error(file + " has the wrong version");
  return createHash("sha256").update(data).digest("hex");
}

// Run the same checks before publishing and on the public release downloads.
export function verifyArchives(dir, sha, version) {
  const digests = new Map();
  for (const os of ["darwin", "linux"]) {
    for (const arch of ["amd64", "arm64"]) {
      const file = "bloodwaffle_" + os + "_" + arch + ".tar.gz";
      digests.set(file, validate(dir, file, sha, version, os === "darwin"));
    }
  }
  const checksums = Array.from(
    digests,
    ([file, digest]) => digest + "  " + file + "\n",
  ).join("");
  return { digests, checksums };
}

// Only artifacts built and tested from the commit pointed to by the draft
// can be uploaded. An older push can encounter a later release on main.
export function publish(env, gh, dir = "dist") {
  const {
    TAG: tag,
    GITHUB_SHA: built,
    GITHUB_REF: ref,
    GITHUB_REPOSITORY: repo,
    RELEASE_SHA: expected,
  } = env;
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error("Invalid release tag");
  const sha = gh(
    "api",
    "repos/" + repo + "/commits/refs/tags/" + tag,
    "--jq",
    ".sha",
  );
  const draft = JSON.parse(
    gh(
      "release",
      "view",
      tag,
      "--repo",
      repo,
      "--json",
      "isDraft,targetCommitish",
    ),
  );
  if (
    !/^[a-f0-9]{40}$/.test(sha) ||
    !draft.isDraft ||
    draft.targetCommitish !== sha
  )
    throw new Error("Draft must target the exact tag commit");
  const version = gh(
    "api",
    "repos/" + repo + "/contents/version.txt?ref=" + sha,
    "-H",
    "Accept: application/vnd.github.raw+json",
  );
  if (tag !== "v" + version) throw new Error("Tag disagrees with version.txt");
  if (ref === "refs/heads/main" && built !== sha) {
    gh(
      "workflow",
      "run",
      "release.yml",
      "--repo",
      repo,
      "--ref",
      tag,
      "-f",
      "release_sha=" + sha,
    );
    return;
  }
  if (
    built !== sha ||
    (ref !== "refs/heads/main" &&
      (ref !== "refs/tags/" + tag || expected !== sha))
  ) {
    throw new Error("Ref or commit does not match the requested release");
  }

  const { digests, checksums } = verifyArchives(dir, sha, version);
  const archives = Array.from(digests.keys(), (file) => join(dir, file));
  const manifest = join(dir, "checksums.txt");
  writeFileSync(manifest, checksums);
  gh(
    "release",
    "upload",
    tag,
    "--repo",
    repo,
    ...archives,
    manifest,
    "--clobber",
  );
  gh("release", "edit", tag, "--repo", repo, "--draft=false");
  // A release published with GITHUB_TOKEN needs an explicit workflow dispatch.
  gh("workflow", "run", "homebrew.yml", "--repo", repo, "--ref", tag);
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  publish(process.env, (...args) =>
    execFileSync("gh", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }).trim(),
  );
}
