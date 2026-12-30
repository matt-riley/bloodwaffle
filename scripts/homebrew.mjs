import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { canBeLatest, verifyArchives } from "./publish.mjs";
import { inspectArchives } from "./sign-macos.mjs";

export function renderTap(
  env,
  latest,
  dir = "dist",
  inspect = inspectArchives,
  history = [latest],
) {
  const { GITHUB_REF: ref, GITHUB_SHA: sha } = env;
  const version = /^refs\/tags\/v(\d+\.\d+\.\d+)$/.exec(ref)?.[1];
  if (!version) throw new Error("Homebrew requires a stable release tag");
  if (
    latest.draft !== false ||
    latest.prerelease !== false ||
    latest.tag_name !== "v" + version ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    latest.target_commitish !== sha
  ) {
    throw new Error("Tag must match the latest published release and commit");
  }
  if (!canBeLatest("v" + version, history))
    throw new Error(
      "A newer stable release exists. Both tap updates are blocked.",
    );
  const { digests, checksums } = verifyArchives(dir, sha, version);
  if (readFileSync(join(dir, "checksums.txt"), "utf8") !== checksums)
    throw new Error("Release checksums do not match the downloads");
  // A retry must describe the actual downloads, even if signing has since
  // been enabled or disabled for subsequent releases.
  const { notarised } = inspect(dir, sha, version);
  const warning = notarised
    ? ""
    : `
  caveats <<~EOS
    Bloodwaffle.app is ad-hoc signed and has no Apple notarization.
    Gatekeeper may block it. You can build locally or use the CLI in a browser.
    https://github.com/matt-riley/bloodwaffle#build-from-source
  EOS
`;

  // Give Intel Macs a valid formula so Homebrew reports the architecture
  // requirement before installation instead of failing to load the formula.
  const base =
    "https://github.com/matt-riley/bloodwaffle/releases/download/v" + version;
  const formula = `class Bloodwaffle < Formula
  desc "Self-hosted coding workspace with a built-in agent"
  homepage "https://github.com/matt-riley/bloodwaffle"
  version "${version}"
  license "MIT"

  on_macos do
    depends_on arch: :arm64
    depends_on macos: :tahoe
    url "${base}/bloodwaffle_darwin_arm64.tar.gz"
    sha256 "${digests.get("bloodwaffle_darwin_arm64.tar.gz")}"
  end

  on_linux do
    on_intel do
      url "${base}/bloodwaffle_linux_amd64.tar.gz"
      sha256 "${digests.get("bloodwaffle_linux_amd64.tar.gz")}"
    end
    on_arm do
      url "${base}/bloodwaffle_linux_arm64.tar.gz"
      sha256 "${digests.get("bloodwaffle_linux_arm64.tar.gz")}"
    end
  end

  def install
    bin.install "bloodwaffle"
  end

  test do
    system bin/"bloodwaffle", "--version"
  end
end
`;
  const cask = `cask "bloodwaffle-app" do
  version "${version}"
  sha256 "${digests.get("bloodwaffle_darwin_arm64.tar.gz")}"

  # Keep the cask's quarantined download in a separate cache entry from the CLI.
  url "https://github.com/matt-riley/bloodwaffle/releases/download/v#{version}/bloodwaffle_darwin_arm64.tar.gz?download=1"
  name "Bloodwaffle"
  desc "Self-hosted coding workspace with a built-in agent"
  homepage "https://github.com/matt-riley/bloodwaffle"

  depends_on arch: :arm64
  depends_on macos: :tahoe

  app "Bloodwaffle.app"

  uninstall quit: "me.mattriley.bloodwaffle"
${warning}end
`;
  return { formula, cask };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const { formula, cask } = renderTap(
    process.env,
    JSON.parse(readFileSync(0, "utf8")),
    "dist",
    inspectArchives,
    JSON.parse(readFileSync(process.argv[2], "utf8")).flat(),
  );
  writeFileSync("bloodwaffle.rb", formula);
  writeFileSync("bloodwaffle-app.rb", cask);
}
