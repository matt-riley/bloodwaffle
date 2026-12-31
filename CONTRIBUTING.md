# Contributing to Bloodwaffle

For a bug report, include the version, platform, client and a minimal example in a disposable workspace. Use [private reporting](SECURITY.md) for security issues. Leave out personal data, credentials, login links and project contents.

Before making a change, find the relevant [source files](docs/features.md#source-map-and-limits). Add a focused regression test, keep the patch scoped to the issue and open a pull request with a conventional title such as `fix: preserve a draft on conflict`. Describe visible changes, tests run and any platforms you could not check. Use synthetic data for screenshots and fixtures.

## Build the server

Follow [Build from source](README.md#build-from-source) in a fresh checkout. The commands assume mise is activated in your shell. Skip `mise install` if the pinned Blood compiler is already on `PATH`. On Ubuntu 24.04 install `build-essential clang libcurl4-openssl-dev libssl-dev` as well as Git, Node.js and npm.

For faster web development, run `npm run assets` and `blood build --dev -o bloodwaffle`. Development builds load `web/` beside the executable. Release builds use a separate copy of the sources and embed the same assets. Use a disposable project and a separate data directory for manual checks.

## Build the Mac app

Use Xcode 26 or 27 with Swift 6.2 or newer in the Swift 6 series. The CLI and app require Apple silicon and macOS 26 or later. The first build uses SwiftPM to download the pinned [GhosttyTerminal package](https://github.com/Lakr233/libghostty-spm/tree/2.2.2026122402), its checksum-verified libghostty XCFramework and DisplayLink. The app embeds the terminal and does not require Ghostty to be installed.

```sh
export DEVELOPER_DIR="$(sh scripts/select-xcode.sh)"
npm run build:mac
```

The build produces `build/Bloodwaffle.app` and the standalone CLI for `darwin_arm64`.

To build and launch, run `./script/build_and_run.sh`. The development launcher gives each checkout a separate site and sample project under `~/Library/Application Support/Bloodwaffle Development/` and uses port 18798. Override `BLOODWAFFLE_DIR`, `BLOODWAFFLE_FOLDER` or `BLOODWAFFLE_PORT` when needed.

For a clean Mac rebuild, start in a fresh checkout, run `mise install`, `npm ci --ignore-scripts`, `blood pkg fetch` and `npm run build:mac`. Keep the CLI and bundle from the same build. The Mac build records its input CLI digest before code signing and publishes a complete app in one step. A second build or packaging job in the same checkout stops if the first is still running. Use separate checkouts for parallel builds. After interruption, rerun the same build command.

### Rehearse a toolchain upgrade

CI and the container builder use Node.js 24. Run `node --test tests/toolchain.test.mjs` after installing the locked npm dependencies. On a Mac, `sh scripts/select-xcode.sh` prints a compatible developer directory for Xcode 26 or 27 with Swift 6.2 or newer in the Swift 6 series. Set `DEVELOPER_DIR` to test an alternate installation without changing the system selection.

1. Use a disposable checkout. Record `blood --json --version`, `node --version`, `npm --version` and, on Mac, `xcodebuild -version` and `xcrun swiftc --version`.
2. Verify the Blood release’s source commit and both Linux archive digests against upstream. Update `mise.toml`, both Blood package manifests, the Dockerfile and the independent expectations in `tests/toolchain.test.mjs` together. Review lockfile changes separately.
3. Perform clean builds on both Ubuntu 24.04 architectures and on Apple silicon with macOS 26 or later.
4. Run the checks below, including the packaged archive and upgrade tests in CI. Record the tool versions and runner architectures before updating the release branch.

## Verify

The [reviewed request contract](docs/request-contract.md) describes the shared web and Mac payload fixtures, field limits and retry rules.

```sh
blood check && blood lint && blood test && blood test --release
npm test
npm run format:check
npx playwright install chromium webkit
npm run test:browser
BW_BROWSER=webkit npm run test:browser
```

The integration tests start a real server and a loopback model in disposable directories. No provider account is required. The browser suites use the embedded client in the CLI you just built. Rebuild after editing `web/`.

After the [Mac build](#build-the-mac-app), test the launcher, AppKit quit choices and native store against the bundled server.

```sh
(cd mac && blood check && blood lint && blood test)
sh tests/mac.sh
BW_NATIVE_SERVER="$PWD/build/Bloodwaffle.app/Contents/MacOS/bloodwaffle-server" node --test tests/native.mjs
```

With a local Docker Engine and Compose, `sh tests/compose.sh` checks the disposable service before and after restart and removes its own temporary volumes on exit. Set `BLOODWAFFLE_PORT` to an unused port if 8798 is busy.

[CI](.github/workflows/ci.yml) runs the shared [checks](.github/workflows/checks.yml). They test Linux on x86-64 and ARM64. Chromium and WebKit run independently against the packaged Linux server. Run `node --test tests/ci-server.mjs tests/sampling.test.mjs` to exercise the server as in CI. The sampling test has its own process so other fixtures cannot interrupt its progress checks. Use `node --test --test-concurrency=1 tests/server.test.mjs tests/sampling.test.mjs` for serial debugging.

The [job selector](scripts/ci-select.mjs) checks the current and previous names of changed files on PRs into `main` and `griddle/**`. Use the latter prefix for stacked Griddle branches so each layer runs CI and Blood scan before the stack merges. The `CI gate` check fails unless every selected job passed. Anything the selector doesn't recognise runs every job, as do pushes to `main`, merge groups and release rebuilds.

| Change | Jobs, besides formatting and release logic |
| --- | --- |
| Documentation and release logic tests | None |
| Web client files that only the browser reads, and browser tests | Linux x86-64 build and browser tests |
| Mac app and its tests | Mac |
| Container files | Docker Compose |
| Anything else | All |

Drafts never run the Mac job; marking one ready selects again. Changing a PR's base branch runs the checks again, but editing its title or description runs nothing.

Pull requests from this repository share compiled Swift UI and the integration harness through the `ci-cache` package in GHCR. This gives the Mac job `packages: write`, so code in such a PR could publish a package or plant a cache entry that another PR restores. Forks, pushes and releases never read or write it.

Each selected archive runs on matching hardware. Build archives and signed Mac artifacts expire after seven days in Actions. The Mac window test binary expires after one day. Run `node --test tests/ci-select.test.mjs tests/toolchain.test.mjs tests/workflow.test.mjs` after changing the selector or job conditions. The browser job runs in the Playwright image, so update its tag and digest with the `playwright` version.

### Blood scan

[Blood scan](https://github.com/matt-riley/bloodwaffle/blob/main/.github/workflows/blood-scan.yml) runs the [HOL Blood Scanner](https://github.com/hashgraph-online/blood-scanner) once on each pull request and push to `main`. Its job summary shows the gate, score and findings. The job fails on a high or critical finding, a blocked gate, or a scan that is incomplete or cannot run. Medium and low findings are reported only. They include the intentional native code, process launches and use of `std.crypto`. There are no accepted exceptions. To add one, list the rule, file, reason, owner and expiry date in a [baseline file](https://github.com/hashgraph-online/blood-scanner#accepting-a-finding) and have it reviewed. The optional HOL Guard check of workflow and script commands never changes the result.

The scanner is pinned to a full commit, which also fixes the digests of the files it downloads. When updating it, check that the commit is an `action-v…` release tag and review the changes to `action.yml`, `scanner-release.json` and `hol-guard-release.json`. The scanner’s own Blood version is independent of the compiler in `mise.toml`.

## Release process

Conventional commits on `main` drive a Release Please pull request. Merging it creates a tagged draft. Publication requires a matching commit, version and three complete archives, with SHA-256 checksums. The Mac archive runs on Apple silicon before publication. The release check reports unresolved drafts, checks all uploaded digests and waits for any exact-commit rebuild or tap update. See [release recovery](docs/mac-releases.md#verify-or-retry-a-release).

Mac releases use [Developer ID signing and Apple notarisation](docs/mac-releases.md). The release workflow keeps all archives in draft if signing, notarisation, Gatekeeper assessment or the signed launch test fails. Local builds and pull request checks use ad-hoc signatures and need no Apple credentials.

After publication, the [Homebrew workflow](.github/workflows/homebrew.yml) runs on the release tag. It checks the public downloads against `checksums.txt`, then updates the [formula and cask](https://github.com/matt-riley/homebrew-tools) with a short-lived tap token. To retry a failed tap update, rerun the Homebrew workflow on the latest published tag. An unchanged formula or cask is skipped.
