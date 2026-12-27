import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyArchives } from "./publish.mjs";

export function renderCask(env, latest, dir = "dist") {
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
  const { digests, checksums } = verifyArchives(dir, sha, version);
  if (readFileSync(join(dir, "checksums.txt"), "utf8") !== checksums)
    throw new Error("Release checksums do not match the downloads");

  return `cask "bloodwaffle-app" do
  arch arm: "arm64", intel: "amd64"

  version "${version}"
  sha256 arm:   "${digests.get("bloodwaffle_darwin_arm64.tar.gz")}",
         intel: "${digests.get("bloodwaffle_darwin_amd64.tar.gz")}"

  # Keep the cask's quarantined download in a separate cache entry from the CLI.
  url "https://github.com/matt-riley/bloodwaffle/releases/download/v#{version}/bloodwaffle_darwin_#{arch}.tar.gz?download=1"
  name "Bloodwaffle"
  desc "Self-hosted coding workspace with a built-in agent"
  homepage "https://github.com/matt-riley/bloodwaffle"

  depends_on macos: :sequoia

  app "Bloodwaffle.app"

  uninstall quit: "me.mattriley.bloodwaffle"

  caveats <<~EOS
    Bloodwaffle.app is ad-hoc signed and has no Apple notarization.
    Gatekeeper may block it. You can build locally or use the CLI in a browser.
    https://github.com/matt-riley/bloodwaffle#build-from-source
  EOS
end
`;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  process.stdout.write(
    renderCask(process.env, JSON.parse(readFileSync(0, "utf8"))),
  );
}
