// Independent review inputs for the linked macOS slice. SwiftPM checks
// the download against Package.swift. This also checks what we actually
// link and copy from an existing SwiftPM build directory.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const packages = [
  ["DisplayLink", "3.0.2", "dbe72cc026bed8996c3a0c01f1ad12720770afbd"],
  [
    "libghostty-spm",
    "2.2.2026122402",
    "02251de7ba9568b299058ab799e61adb4e068682",
  ],
];
const revision = "5123a918e0fcac363bbeeb8fbb906a72eaa7a6d8";
const zip = "912230b02123410c73223bfbc200bcd6e25f2de3aeb7a234d23dfa02c6df7ae1";
const inputs = {
  "Info.plist":
    "20d96afb29ad26d30124bc4057d4186b1d453764cba4c528f645103bd2699b33",
  "macos-arm64_x86_64/libghostty.a":
    "e7e1c7ac5bc0a65e49cb0744b55e33fb099882a29f008e8cc52c84f9703a6837",
  "macos-arm64_x86_64/Headers/libghostty/ghostty.h":
    "9a1583c50df4c9b0048b801e877d74d24f841e816d39de02deb107bee67468ba",
  "macos-arm64_x86_64/Headers/libghostty/module.modulemap":
    "826de8f8a9f6636f13cff938fac2257304f1632d3d9e0fbef9ef232013a9f133",
  "macos-arm64_x86_64/Headers/Licenses/manifest.json":
    "e036d23ab185501513aae222b907314e9c4848d12d684c35261a137358caf894",
  "macos-arm64_x86_64/Headers/Licenses/ghostty/LICENSE":
    "386211873e5b7a02f663ae4d7adf96285999f91608f8f9f31fecfd0f4095e6f1",
  "macos-arm64_x86_64/Headers/Licenses/ghostty/source.patch":
    "eb4bfd6e10cef3619763859b46561112e766dfd9c68f90b3cd3f340b17982a43",
  "macos-arm64_x86_64/Headers/Licenses/libghostty-spm/LICENSE":
    "1f4b38df6a142e678a85d84c3a7ec4d1db328a556483241df714156134e81615",
};

function requireMatch(value, name) {
  if (!value) throw new Error("Unreviewed Mac terminal dependency: " + name);
}

function bytes(path) {
  requireMatch(lstatSync(path).isFile(), path);
  return readFileSync(path);
}
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export function verifyPins(lock) {
  requireMatch(lock.pins?.length === packages.length, "package count");
  for (const [name, version, commit] of packages) {
    const pin = lock.pins.find((p) => p.identity === name.toLowerCase());
    requireMatch(
      pin?.kind === "remoteSourceControl" &&
        pin.location === "https://github.com/Lakr233/" + name + ".git" &&
        pin.state?.version === version &&
        pin.state?.revision === commit &&
        !pin.state.branch,
      name,
    );
  }
}

export function verifyWorkspaceArtifact(artifacts) {
  const { targetName, source } = artifacts[0] ?? {};
  requireMatch(
    artifacts.length === 1 &&
      targetName === "libghostty" &&
      source?.type === "remote" &&
      source.checksum === zip &&
      source.url ===
        "https://github.com/Lakr233/libghostty-spm/releases/download/upstream." +
          revision.slice(0, 12) +
          "/GhosttyKit.xcframework.zip",
    "binary target",
  );
}

export function verifyBinaryInput(name, data) {
  requireMatch(
    Object.hasOwn(inputs, name) && sha256(data) === inputs[name],
    name,
  );
}

function verifyBuild(dir) {
  for (const [name, , commit] of packages) {
    const cwd = join(dir, "checkouts", name);
    const git = (...args) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    requireMatch(
      git("rev-parse", "HEAD") === commit && !git("status", "--porcelain"),
      name + " checkout",
    );
  }
  requireMatch(
    bytes(join(dir, "checkouts/libghostty-spm/Ghostty.ref"))
      .toString()
      .trim() === revision,
    "Ghostty.ref",
  );
  requireMatch(
    sha256(bytes(join(dir, "checkouts/DisplayLink/LICENSE"))) ===
      "5dffb6c45faaa71f6c393255b135145cc17f0b07e968a705ef58f9c68aeb112d",
    "DisplayLink licence",
  );
  verifyWorkspaceArtifact(
    JSON.parse(bytes(join(dir, "workspace-state.json"))).object.artifacts,
  );
  const framework = join(
    dir,
    "artifacts/libghostty-spm/libghostty/GhosttyKit.xcframework",
  );
  for (const name of Object.keys(inputs))
    verifyBinaryInput(name, bytes(join(framework, name)));
  console.log("Verified Ghostty", revision, "XCFramework SHA-256", zip);
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  verifyPins(JSON.parse(bytes("mac/Swift/Package.resolved")));
  if (process.argv[2] !== "--lock-only")
    verifyBuild(process.argv[2] ?? "build/ghostty");
}
