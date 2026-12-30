// Only the signing step receives Apple credentials. No release executable is
// run here. The preparation and distribution checks also run without secrets.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  releaseIdentity,
  verifyArchives,
  verifyArm64Archive,
} from "./publish.mjs";

const targets = ["arm64", "amd64"];
const bundle = "Bloodwaffle.app";
const identifier = "me.mattriley.bloodwaffle";
const archive = (arch) => `bloodwaffle_darwin_${arch}.tar.gz`;
const files = (root) => {
  const app = join(root, bundle);
  return {
    app,
    server: join(app, "Contents/MacOS/bloodwaffle-server"),
    cli: join(root, "bloodwaffle"),
  };
};

// Keep secrets out of child environments and failed-command diagnostics.
export function securityInput(args) {
  if (
    ![
      "create-keychain",
      "unlock-keychain",
      "import",
      "set-key-partition-list",
    ].includes(args[0])
  )
    return;
  // The credential helper generates hex passwords. Never interpolate arbitrary
  // data into security's interactive command grammar.
  if (args.some((a) => !/^[-A-Za-z0-9_./:,+=]+$/.test(a)))
    throw new Error("Unexpected character in signing arguments");
  return args.join(" ") + "\n";
}
function run(program, ...args) {
  const { HOME, TMPDIR, DEVELOPER_DIR } = process.env;
  const input = program === "security" ? securityInput(args) : undefined;
  const { status, stdout, stderr } = spawnSync(program, input ? ["-i"] : args, {
    input,
    env: {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME,
      TMPDIR,
      DEVELOPER_DIR,
      LC_ALL: "C",
      COPYFILE_DISABLE: "1",
    },
    encoding: "utf8",
  });
  if (status !== 0) {
    const detail =
      program === "security" || args[0] === "notarytool"
        ? ""
        : (stderr || "").trim();
    throw new Error(`${program} ${args[0]} failed. ${detail}`);
  }
  return (
    program === "codesign" && args[0] === "--display" ? stderr : stdout
  ).trim();
}

export function stageArchives(dir, root, sha, version) {
  const { digests } = verifyArchives(dir, sha, version, ["darwin"]);
  extractArchives(dir, root, version, targets, run);
  return digests;
}

// This explicit PR command cannot change the targets used for signing,
// distribution checks or publication.
export function stageArm64Archive(dir, root, sha, version, native = run) {
  verifyArm64Archive(dir, sha, version);
  extractArchives(dir, root, version, ["arm64"], native);
}

function extractArchives(dir, root, version, architectures, native) {
  for (const arch of architectures) {
    const input = join(dir, archive(arch));
    const dest = join(root, arch);
    mkdirSync(dest);
    const entries = run("tar", "-tzf", input).split("\n");
    if (
      new Set(entries).size !== entries.length ||
      entries.some(
        (path) => path.startsWith("/") || path.split("/").includes(".."),
      ) ||
      run("tar", "-tvzf", input)
        .split("\n")
        .some((line) => !/^[-d]/.test(line))
    )
      throw new Error("Unsafe Mac archive entries");
    run("tar", "-xzf", input, "-C", dest);
    const { app, server, cli } = files(dest);
    const field = (name) =>
      native(
        "plutil",
        "-extract",
        name,
        "raw",
        join(app, "Contents/Info.plist"),
      );
    if (
      field("CFBundleIdentifier") !== identifier ||
      field("CFBundleExecutable") !== "Bloodwaffle" ||
      field("CFBundleShortVersionString") !== version ||
      field("CFBundleVersion") !== version
    )
      throw new Error("Unexpected Mac bundle identity or version");
    for (const binary of [cli, server, join(app, "Contents/MacOS/Bloodwaffle")])
      native(
        "lipo",
        binary,
        "-verify_arch",
        arch === "amd64" ? "x86_64" : arch,
      );
    native("codesign", "--verify", "--deep", "--strict", app);
  }
}

function withIdentity(dir, credentials, execute, sign) {
  const keychain = join(dir, "release.keychain-db");
  const p12 = join(dir, "identity.p12");
  const password = randomBytes(32).toString("hex");
  writeFileSync(p12, Buffer.from(credentials.MACOS_P12_BASE64, "base64"), {
    mode: 0o600,
  });
  execute("security", "create-keychain", "-p", password, keychain);
  try {
    execute("security", "set-keychain-settings", "-lut", "1800", keychain);
    execute("security", "unlock-keychain", "-p", password, keychain);
    execute(
      "security",
      "import",
      p12,
      "-k",
      keychain,
      "-f",
      "pkcs12",
      "-x",
      "-P",
      credentials.MACOS_P12_PASSWORD,
      "-T",
      "/usr/bin/codesign",
    );
    execute(
      "security",
      "set-key-partition-list",
      "-S",
      "apple-tool:,apple:,codesign:",
      "-s",
      "-k",
      password,
      keychain,
    );
    const identities = execute(
      "security",
      "find-identity",
      "-v",
      "-p",
      "codesigning",
      keychain,
    );
    const matches = [
      ...identities.matchAll(
        /([A-Fa-f0-9]{40}) "Developer ID Application: .+ \(([A-Z0-9]{10})\)"/g,
      ),
    ];
    if (matches.length !== 1 || matches[0][2] !== credentials.APPLE_TEAM_ID)
      throw new Error(
        "Expected one valid Developer ID Application identity for the configured team",
      );
    sign([
      "--force",
      "--options",
      "runtime",
      "--timestamp",
      "--keychain",
      keychain,
      "--sign",
      matches[0][1],
    ]);
  } finally {
    execute("security", "delete-keychain", keychain);
    rmSync(p12);
  }
}

export function signAndNotarise(root, credentials, execute = run) {
  for (const name of [
    "MACOS_P12_BASE64",
    "MACOS_P12_PASSWORD",
    "APPLE_TEAM_ID",
    "APPLE_NOTARY_KEY_BASE64",
    "APPLE_NOTARY_KEY_ID",
    "APPLE_NOTARY_ISSUER_ID",
  ])
    if (!credentials[name]) throw new Error("Missing signing secret " + name);
  const temp = mkdtempSync(join(tmpdir(), "bloodwaffle-signing-"));
  try {
    withIdentity(temp, credentials, execute, (options) => {
      for (const arch of targets) {
        const { app, server, cli } = files(join(root, arch));
        execute(
          "codesign",
          ...options,
          "--identifier",
          identifier + ".cli",
          cli,
        );
        execute(
          "codesign",
          ...options,
          "--identifier",
          identifier + ".server",
          server,
        );
        execute("codesign", ...options, app);
        execute("codesign", "--verify", "--strict", "--deep", app);
      }
    });

    // Apple scans both architecture directories, including the standalone CLIs.
    // Only app bundles support stapling. Never include credentials in the ZIP.
    const zip = join(temp, "Bloodwaffle.zip");
    const key = join(temp, "notary.p8");
    execute("ditto", "-c", "-k", "--keepParent", root, zip);
    writeFileSync(
      key,
      Buffer.from(credentials.APPLE_NOTARY_KEY_BASE64, "base64"),
      { mode: 0o600 },
    );
    const result = JSON.parse(
      execute(
        "xcrun",
        "notarytool",
        "submit",
        zip,
        "--key",
        key,
        "--key-id",
        credentials.APPLE_NOTARY_KEY_ID,
        "--issuer",
        credentials.APPLE_NOTARY_ISSUER_ID,
        "--wait",
        "--timeout",
        "45m",
        "--output-format",
        "json",
      ),
    );
    rmSync(key);
    if (
      typeof result?.id !== "string" ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(result.id)
    )
      throw new Error("Apple notarisation returned no valid submission ID");
    if (result.status !== "Accepted")
      throw new Error(
        `Apple notarisation ${result.id} returned ${["In Progress", "Invalid", "Rejected"].includes(result.status) ? result.status : "an unexpected status"}`,
      );
    for (const arch of targets)
      execute("xcrun", "stapler", "staple", join(root, arch, bundle));
    return result.id;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function checkDistribution(dir, team, execute = run) {
  const { app, server, cli } = files(dir);
  for (const path of [cli, server, app]) {
    execute("codesign", "--verify", "--strict", "--deep", path);
    const info = execute("codesign", "--display", "--verbose=4", path);
    if (
      !/^[A-Z0-9]{10}$/.test(team) ||
      !info.split("\n").includes("TeamIdentifier=" + team) ||
      !info
        .split("\n")
        .some(
          (line) =>
            line.startsWith("Authority=Developer ID Application: ") &&
            line.endsWith(`(${team})`),
        ) ||
      !/^CodeDirectory .*flags=.*\bruntime\b/m.test(info) ||
      !/^Timestamp=.+/m.test(info)
    )
      throw new Error(
        "Expected a timestamped Developer ID signature with hardened runtime on " +
          path,
      );
  }
  execute("xcrun", "stapler", "validate", app);
  execute("spctl", "--assess", "--type", "execute", "--verbose=4", app);
  execute("syspolicy_check", "distribution", app);
}

// Re-extract the actual shipping archives before accepting their digests.
export function inspectArchives(dir, sha, version, expectedTeam) {
  const root = mkdtempSync(join(tmpdir(), "bloodwaffle-distribution-"));
  try {
    const digests = stageArchives(dir, root, sha, version);
    let team = expectedTeam;
    for (const arch of targets) {
      const dest = join(root, arch);
      const info = run(
        "codesign",
        "--display",
        "--verbose=4",
        join(dest, bundle),
      );
      const current = /^Signature=adhoc$/m.test(info)
        ? "adhoc"
        : /^TeamIdentifier=(.+)$/m.exec(info)?.[1];
      team ??= current;
      if (!current || current !== team)
        throw new Error("Unexpected or mixed Mac signing teams");
      if (team !== "adhoc") checkDistribution(dest, team);
    }
    return { digests, notarised: team !== "adhoc" };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const { RELEASE_SHA, TAG, APPLE_TEAM_ID, GITHUB_OUTPUT } = process.env;
  const version = releaseIdentity(RELEASE_SHA, TAG);
  switch (process.argv[2]) {
    case "stage-arm64":
      mkdirSync("staged");
      stageArm64Archive("dist", "staged", RELEASE_SHA, version);
      break;
    case "stage":
      mkdirSync("staged");
      stageArchives("dist", "staged", RELEASE_SHA, version);
      break;
    case "sign":
      console.log(
        "Apple accepted submission",
        signAndNotarise("staged", process.env),
      );
      break;
    case "package": {
      if (!/^[A-Z0-9]{10}$/.test(APPLE_TEAM_ID))
        throw new Error("Missing Apple team");
      mkdirSync("signed");
      for (const arch of targets)
        run(
          "tar",
          "-czf",
          join("signed", archive(arch)),
          "-C",
          join("staged", arch),
          "bloodwaffle",
          "COMMIT",
          "version.txt",
          "LICENSE",
          "NOTICE.txt",
          "README.md",
          "docs",
          "notices",
          bundle,
        );
      const { digests } = inspectArchives(
        "signed",
        RELEASE_SHA,
        version,
        APPLE_TEAM_ID,
      );
      for (const arch of targets)
        appendFileSync(
          GITHUB_OUTPUT,
          `${arch}=${digests.get(archive(arch))}\n`,
        );
      break;
    }
    default:
      throw new Error("Expected stage, stage-arm64, sign or package");
  }
}
