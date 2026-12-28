import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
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
    "notices/Blood-LICENSE",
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
export function verifyArchives(
  dir,
  sha,
  version,
  platforms = ["darwin", "linux"],
) {
  const digests = new Map();
  for (const os of platforms) {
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

// Resolve the draft before requesting signing credentials. Run the same checks
// again after notarisation in case the tag or the draft changed meanwhile.
export function releaseTarget(env, gh) {
  const {
    GITHUB_SHA: head,
    GITHUB_REF: ref,
    GITHUB_REPOSITORY: repo,
    RELEASE_SHA: expected,
  } = env;
  if (!["enabled", "disabled"].includes(env.MACOS_SIGNING))
    throw new Error("Set MACOS_SIGNING to enabled or disabled");
  if (ref !== "refs/heads/main") throw new Error("Release ref must be main");
  if (
    !/^[a-f0-9]{40}$/.test(head) ||
    (expected &&
      (env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
        !/^[a-f0-9]{40}$/.test(expected)))
  )
    throw new Error("Invalid release commit or trigger");
  const readVersion = (sha) =>
    gh(
      "api",
      "repos/" + repo + "/contents/version.txt?ref=" + sha,
      "-H",
      "Accept: application/vnd.github.raw+json",
    );
  const tag = env.TAG || (expected && "v" + readVersion(expected));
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
  const version = readVersion(sha);
  if (tag !== "v" + version) throw new Error("Tag disagrees with version.txt");
  if (expected && expected !== sha)
    throw new Error("Commit does not match the requested release");
  if (!expected && head !== sha) {
    // A newer draft can be encountered by an older push. Rebuild the exact
    // commit using the trusted workflow on main, never a workflow from a tag.
    gh(
      "workflow",
      "run",
      "release.yml",
      "--repo",
      repo,
      "--ref",
      "main",
      "-f",
      "release_sha=" + sha,
    );
    return;
  }
  if (
    head !== sha &&
    gh("api", `repos/${repo}/compare/${sha}...${head}`, "--jq", ".status") !==
      "ahead"
  )
    throw new Error("The release must be in the history of main");
  return { tag, sha, version };
}

export function publish(env, gh, dir = "dist") {
  const target = releaseTarget(env, gh);
  if (!target) return;
  const { tag, sha, version } = target;
  const repo = env.GITHUB_REPOSITORY;
  const { digests, checksums } = verifyArchives(dir, sha, version);
  if (env.MACOS_SIGNING === "enabled") {
    for (const arch of ["amd64", "arm64"]) {
      const file = "bloodwaffle_darwin_" + arch + ".tar.gz";
      if (digests.get(file) !== env["SIGNED_" + arch.toUpperCase()])
        throw new Error(
          "Expected the signed and notarised archive for " + arch,
        );
    }
  }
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
  const gh = (...args) =>
    execFileSync("gh", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  if (process.argv[2] === "--prepare") {
    const target = releaseTarget(process.env, gh);
    if (target)
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `tag=${target.tag}\nsha=${target.sha}\nsigning=${process.env.MACOS_SIGNING}\n`,
      );
  } else if (process.argv.length === 2) publish(process.env, gh);
  else throw new Error("Unexpected publish arguments");
}
