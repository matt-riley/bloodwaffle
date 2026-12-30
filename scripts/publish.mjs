import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function checkLinux(file, header) {
  // Both Linux targets use little-endian ELF64. e_machine is EM_X86_64
  // (62) or EM_AARCH64 (183). Executables may be fixed-address or PIE.
  const machine = file.endsWith("_amd64.tar.gz") ? 62 : 183;
  if (
    header.length < 64 ||
    !header
      .subarray(0, 7)
      .equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1])) ||
    ![0, 3].includes(header[7]) ||
    ![2, 3].includes(header.readUInt16LE(16)) ||
    header.readUInt16LE(18) !== machine ||
    header.readUInt32LE(20) !== 1 ||
    header.readUInt16LE(52) !== 64
  )
    throw new Error(file + " has the wrong ELF header or architecture");
}

// The SwiftUI client first shipped in 0.1.6. Retried older downloads use
// their original manifest, independently of the workflow's checkout.
function checkNativeBundle(file, version, contents, member, tar) {
  const [major, minor, patch] = version.split(".").map(BigInt);
  if (major === 0n && (minor === 0n || (minor === 1n && patch < 6n))) return;
  const app = "Bloodwaffle.app/Contents/";
  for (const name of ["Bloodwaffle", "bloodwaffle-server"]) {
    if (!/^-[r-][w-]x/.test(tar("-tvzf", file, app + "MacOS/" + name))) {
      throw new Error(file + " must contain executable " + name);
    }
  }
  const resource = (name) => {
    const path = app + "Resources/" + name;
    if (!contents.has(path)) throw new Error(file + " is missing " + name);
    const value = member(path);
    if (!value.length) throw new Error(file + " has empty " + name);
    return value;
  };
  // SwiftPM produces a flat bundle with the hosted toolchain and a
  // Contents/Resources bundle on newer Xcode. Require one complete layout.
  const terminal = "GhosttyKit_GhosttyTerminal.bundle/";
  const has = (path) => contents.has(app + "Resources/" + terminal + path);
  const flat = has("Info.plist");
  if (flat && has("Contents/Info.plist"))
    throw new Error(file + " has ambiguous terminal bundle metadata");
  resource(terminal + (flat ? "Info.plist" : "Contents/Info.plist"));
  const data = terminal + (flat ? "" : "Contents/Resources/");
  for (const name of [
    "en.lproj/Localizable.strings",
    "terminfo/78/xterm-ghostty",
    "Ghostty/shell-integration/bash/ghostty.bash",
  ]) {
    resource(data + name);
  }
  resource("Licenses/DisplayLink.txt");
  const manifest = JSON.parse(resource("Licenses/manifest.json"));
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.components)) {
    throw new Error(file + " has an invalid terminal licence manifest");
  }
  const verify = (path, record) => {
    if (
      record?.path !== path ||
      createHash("sha256")
        .update(resource("Licenses/" + path))
        .digest("hex") !== record.sha256
    ) {
      throw new Error(file + " has mismatched terminal notice " + path);
    }
  };
  for (const name of ["ghostty", "libghostty-spm"]) {
    const component = manifest.components.find((item) => item.name === name);
    if (
      !commit.test(component?.revision) ||
      !Array.isArray(component?.notices)
    ) {
      throw new Error(file + " is missing terminal provenance for " + name);
    }
    const path = name + "/LICENSE";
    verify(
      path,
      component.notices.find((notice) => notice.path === path),
    );
    if (name === "ghostty")
      verify("ghostty/source.patch", component.source_patch);
  }
}

function validate(dir, file, sha, version, mac) {
  const data = readFileSync(join(dir, file));
  const tar = (...args) =>
    execFileSync("tar", args, { cwd: dir, encoding: "utf8" }).trim();
  const member = (name) =>
    execFileSync("tar", ["-xOzf", file, name], {
      cwd: dir,
      maxBuffer: 64 * 1024 * 1024,
    });
  const paths = tar("-tzf", file).split("\n");
  const contents = new Set(paths);
  if (
    contents.size !== paths.length ||
    paths.some(
      (name) =>
        name.startsWith("/") ||
        name.split("/").some((part) => part === "." || part === "..") ||
        name.includes("//"),
    ) ||
    tar("-tvzf", file)
      .split("\n")
      .some((line) => !/^[-d]/.test(line))
  )
    throw new Error(file + " has unsafe or duplicate archive entries");
  if (!/^-[r-][w-]x/.test(tar("-tvzf", file, "bloodwaffle")))
    throw new Error(file + " must contain an executable CLI");
  if (!mac) checkLinux(file, member("bloodwaffle"));
  const entries = [
    "bloodwaffle",
    "version.txt",
    "COMMIT",
    "README.md",
    "NOTICE.txt",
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
      "Bloodwaffle.app/Contents/Resources/NOTICE.txt",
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
  if (mac) checkNativeBundle(file, version, contents, member, tar);
  const notice = member("NOTICE.txt");
  if (
    mac &&
    !notice.equals(member("Bloodwaffle.app/Contents/Resources/NOTICE.txt"))
  )
    throw new Error(file + " has mismatched app NOTICE.txt");
  for (const name of [
    "LICENSE",
    ...paths.filter((p) => p.startsWith("notices/") && !p.endsWith("/")),
  ]) {
    const source = member(name);
    const section = Buffer.concat([
      Buffer.from("----- " + name.split("/").at(-1) + " -----\n"),
      source,
      Buffer.from("\n"),
    ]);
    if (!source.length || !notice.includes(section))
      throw new Error(file + " has incomplete NOTICE.txt for " + name);
  }
  return createHash("sha256").update(data).digest("hex");
}

// Routine pull requests can exercise a single Mac archive. Release and
// Homebrew verification below always require both CPUs for each platform.
export function verifyArm64Archive(dir, sha, version) {
  releaseIdentity(sha, "v" + version);
  return validate(dir, "bloodwaffle_darwin_arm64.tar.gz", sha, version, true);
}

// Run the same checks before publishing and on the public release downloads.
export function verifyArchives(
  dir,
  sha,
  version,
  platforms = ["darwin", "linux"],
) {
  releaseIdentity(sha, "v" + version);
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

// Stable version ordering is numeric. Drafts and previews do not set a floor.
const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const commit = /^[a-f0-9]{40}$/;
const runID = /^[1-9]\d*$/;

export function releaseIdentity(sha, tag) {
  if (!stable.test(tag) || !commit.test(sha))
    throw new Error("Invalid release identity");
  return tag.slice(1);
}

export function canBeLatest(tag, history) {
  if (!stable.test(tag)) throw new Error("Invalid release tag");
  const parts = tag.slice(1).split(".").map(BigInt);
  return !history.some(({ tag_name: name, draft, prerelease }) => {
    if (draft || prerelease || !stable.test(name)) return false;
    const candidate = name.slice(1).split(".").map(BigInt);
    for (let i = 0; i < parts.length; i++) {
      if (candidate[i] !== parts[i]) return candidate[i] > parts[i];
    }
    return false;
  });
}

function releases(repo, gh) {
  return JSON.parse(
    gh("api", "--paginate", "--slurp", `repos/${repo}/releases?per_page=100`),
  ).flat();
}

// Compare the server's SHA-256 digests with the exact four manifest lines.
// This also works for a second request after a successful publication.
function verifyAssets(history, tag, sha, draft, expected) {
  const item = history.find((r) => r.tag_name === tag);
  if (
    !item ||
    item.draft !== draft ||
    item.prerelease !== false ||
    !commit.test(sha) ||
    item.target_commitish !== sha
  )
    throw new Error(`${tag} must match the requested commit and release state`);
  if (item.assets?.length !== 5)
    throw new Error(`${tag} has incomplete release assets`);
  const digests = new Map();
  for (const { name, state, digest } of item.assets) {
    if (state !== "uploaded" || !/^sha256:[a-f0-9]{64}$/.test(digest))
      throw new Error(`${tag} is missing an uploaded asset digest`);
    digests.set(name, digest.slice(7));
  }
  let manifest = "";
  for (const os of ["darwin", "linux"])
    for (const arch of ["amd64", "arm64"]) {
      const name = `bloodwaffle_${os}_${arch}.tar.gz`;
      const hash = digests.get(name);
      if (!hash || (expected && expected.get(name) !== hash))
        throw new Error("Missing or unexpected asset digest for " + name);
      manifest += hash + "  " + name + "\n";
    }
  if (
    createHash("sha256").update(manifest).digest("hex") !==
    digests.get("checksums.txt")
  )
    throw new Error(
      `${tag} has a checksum manifest that disagrees with the assets`,
    );
}

function dispatch(gh, repo, workflow, ref, ...fields) {
  const run = gh(
    "api",
    `repos/${repo}/actions/workflows/${workflow}/dispatches`,
    "--method",
    "POST",
    "-H",
    "X-GitHub-Api-Version: 2026-03-10",
    "-f",
    "ref=" + ref,
    ...fields,
    "--jq",
    ".workflow_run_id",
  );
  if (!runID.test(run))
    throw new Error("Missing workflow run ID for " + workflow);
  return run;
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
  if (!stable.test(tag)) throw new Error("Invalid release tag");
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
      "isDraft,isPrerelease,targetCommitish",
    ),
  );
  if (
    !/^[a-f0-9]{40}$/.test(sha) ||
    draft.isPrerelease !== false ||
    (draft.isDraft !== true && !(expected && draft.isDraft === false)) ||
    draft.targetCommitish !== sha
  )
    throw new Error("Draft must target the exact tag commit");
  const version = readVersion(sha);
  if (tag !== "v" + version) throw new Error("Tag disagrees with version.txt");
  if (expected && expected !== sha)
    throw new Error("Commit does not match the requested release");
  // For a push that encountered a different release, confirm the tag is
  // reachable from the present tip before dispatching a rebuild on main.
  const delegate = !expected && head !== sha;
  const tip = delegate
    ? gh("api", `repos/${repo}/commits/main`, "--jq", ".sha")
    : head;
  if (
    !commit.test(tip) ||
    (tip !== sha &&
      gh("api", `repos/${repo}/compare/${sha}...${tip}`, "--jq", ".status") !==
        "ahead")
  )
    throw new Error("The release must be in the history of main");
  const target = { tag, sha, version };
  if (!draft.isDraft) {
    verifyAssets(releases(repo, gh), tag, sha, false);
    return { ...target, mode: "published" };
  }
  if (delegate) return { ...target, mode: "delegated" };
  return target;
}

export function prepare(env, gh) {
  const target = releaseTarget(env, gh);
  if (target.mode === "delegated") {
    const run = dispatch(
      gh,
      env.GITHUB_REPOSITORY,
      "release.yml",
      "main",
      "-f",
      "inputs[release_sha]=" + target.sha,
    );
    return { ...target, run };
  }
  return { mode: "publish", ...target };
}

export function publish(env, gh, dir = "dist") {
  const target = releaseTarget(env, gh);
  if (target.mode)
    throw new Error("Only a matching draft can enter publication");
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
  // All release writers share one publication slot. Consult the current
  // stable versions after uploading, immediately before changing visibility.
  const history = releases(repo, gh);
  verifyAssets(history, tag, sha, true, digests);
  const latest = canBeLatest(tag, history);
  gh(
    "release",
    "edit",
    tag,
    "--repo",
    repo,
    "--draft=false",
    "--latest=" + latest,
  );
  verifyAssets(releases(repo, gh), tag, sha, false, digests);
  if (!latest) return { run: "" };
  if (gh("api", `repos/${repo}/releases/latest`, "--jq", ".tag_name") !== tag)
    throw new Error("Latest changed before Homebrew dispatch");
  return { run: dispatch(gh, repo, "homebrew.yml", tag) };
}

// Always run on main. A later successful build cannot hide a failed draft.
// Only Release Please and an explicit, commit-bound retry can publish one.
export function verifyOutcome(env, gh) {
  const history = releases(env.GITHUB_REPOSITORY, gh);
  const outstanding = history.filter(
    (r) => r.draft && !r.prerelease && stable.test(r.tag_name),
  );
  if (outstanding.length) {
    const details = outstanding.map(
      (r) =>
        r.tag_name +
        " " +
        (commit.test(r.target_commitish)
          ? r.target_commitish
          : "(verify the tag commit)"),
    );
    throw new Error(
      "Unresolved draft releases. Check the failed run and retry on main with release_sha for each affected tag. " +
        details.join(", "),
    );
  }
  if (
    !env.RELEASE_SHA &&
    env.RELEASE_CREATED !== "true" &&
    !env.TAG &&
    !env.MODE
  )
    return;
  const { PREPARED_TAG: tag, PREPARED_SHA: sha, MODE: mode, RUN_ID: run } = env;
  if (
    !stable.test(tag) ||
    !commit.test(sha) ||
    !["published", "publish", "delegated"].includes(mode)
  )
    throw new Error("The requested release was not prepared for publication");
  if (
    (env.RELEASE_SHA && env.RELEASE_SHA !== sha) ||
    (env.TAG && env.TAG !== tag)
  )
    throw new Error(
      "Prepared tag or commit differs from the requested release",
    );
  if (mode === "publish" && env.PUBLISH_RESULT !== "success")
    throw new Error(`The publish job did not succeed for ${tag}`);
  const needsRun =
    mode === "delegated" || (mode === "publish" && canBeLatest(tag, history));
  if ((run || needsRun) && (!runID.test(run) || env.TRACK_RESULT !== "success"))
    throw new Error(`The dispatched run for ${tag} did not succeed`);
  verifyAssets(history, tag, sha, false);
  return tag;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const gh = (...args) =>
    execFileSync("gh", args, {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  const env = process.env;
  const output = (key, value) =>
    appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  if (process.argv[2] === "--prepare") {
    const { tag, sha, mode, run } = prepare(env, gh);
    output("tag", tag);
    output("sha", sha);
    output("mode", mode);
    output("signing", env.MACOS_SIGNING);
    if (run) output("run", run);
  } else if (process.argv[2] === "--status") {
    try {
      const tag = verifyOutcome(env, gh);
      const message = tag
        ? "Verified " + tag + " and all five published assets."
        : "No unresolved release drafts.";
      appendFileSync(env.GITHUB_STEP_SUMMARY, message + "\n");
      console.log(message);
    } catch (error) {
      appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        "Release verification failed. " + error.message + "\n",
      );
      throw error;
    }
  } else if (process.argv.length === 2) {
    const { run } = publish(env, gh);
    if (run) output("run", run);
  } else throw new Error("Unexpected publish arguments");
}
