# Bloodwaffle

[![CI and release](https://github.com/matt-riley/bloodwaffle/actions/workflows/release.yml/badge.svg)](https://github.com/matt-riley/bloodwaffle/actions/workflows/release.yml)

Bloodwaffle is a self-hosted coding workspace for small, trusted teams. Ask the agent to explore a project, edit its plan together and review the resulting diff. You can invite a teammate into a single session without giving them a shell.

One executable bundles the **[Blood](https://github.com/anomalyco/blood)** server, coding agent and browser client. Bring a local or hosted model for coding. Chat, shared documents and live HTML widgets work without one.

![Bloodwaffle workspace with a session composer and shared spaces](docs/workspace.png)

> **Early software.** Start with a disposable project in a container or under a dedicated account. Granting **machine access** lets someone run commands with the server account’s full permissions, including outside the project folder. Read [permissions and hosting](docs/hosting.md) before sharing.

## Run with Docker Compose

Clone this repository and run the following commands from its root.

```sh
docker compose up -d --build --wait
docker compose exec bloodwaffle bloodwaffle login
```

Open the one-use link in the same machine’s browser within 15 minutes. The Compose service publishes only `127.0.0.1:8798`. It keeps application data and `/workspace` in separate named volumes. Use `docker compose stop` to stop it. [Hosting instructions](docs/hosting.md) cover mounting a repository, remote HTTPS access and backups.

## Install with Homebrew

Install the command-line server on macOS or Linux, then choose a project folder.

```sh
brew install matt-riley/tools/bloodwaffle
bloodwaffle --folder /absolute/path/to/project
```

For the Mac app on macOS 15 or later, install the cask.

```sh
brew install --cask matt-riley/tools/bloodwaffle-app
```

The app includes its own server. You can install both packages and use them together. Both Mac builds require macOS 15 or later and support Apple silicon and Intel. The Linux formula uses the same [Linux binaries and runtime requirements](#run-a-binary) as the release downloads.

Each CLI keg includes `NOTICE.txt` alongside `LICENSE`. The app carries the same notices in `Contents/Resources/NOTICE.txt`.

When the cask displays a **Gatekeeper warning**, the Mac app is ad-hoc signed and has no Apple notarization. This includes v0.1.1. [Gatekeeper](https://support.apple.com/en-us/102445) may block it. You can [build the app locally](#build-from-source) or use the CLI with a browser.

## Run a binary

Choose the matching archive from [Releases](https://github.com/matt-riley/bloodwaffle/releases) when available, or download a successful build from [Actions](https://github.com/matt-riley/bloodwaffle/actions/workflows/release.yml). Extract the tarball and run the command from the extracted directory.

**Linux** builds target Ubuntu 24.04 on ARM64 and x86-64. CI builds on this baseline and runs the extracted CLI in a clean Ubuntu 24.04 image for each architecture. Install `ca-certificates`, `bash`, [libcurl4t64](https://packages.ubuntu.com/noble/libcurl4t64) and [libssl3t64](https://packages.ubuntu.com/noble/libssl3t64). For other distributions, check for glibc with `GLIBC_ABI_DT_RELR`, the OpenSSL variant of libcurl with `CURL_OPENSSL_4`, and libcrypto with `OPENSSL_3.0.0`. The Ubuntu 22.04 loader lacks the required RELR support. On older systems use the container or build from source.

```sh
./bloodwaffle --folder /absolute/path/to/project
```

The first start creates **Workspace** with that folder and prints a private owner link. For a long-lived process use `--no-login-link` and run `./bloodwaffle login` in another terminal. `status`, `paths` and `stop` work from any directory with the same data directory. Use `--dir` with each command for a separate installation.

Bloodwaffle backs up the site before trimming older revisions and session history. Run `./bloodwaffle backup` to keep an independent snapshot while the server is running. See [retention limits and restore instructions](docs/hosting.md#storage-and-recovery) before upgrading.

The macOS archives also include **Bloodwaffle.app**. It attaches to the local server or starts its own with `~/Bloodwaffle` as the initial project. When you quit the app that started the server, choose whether to keep it running for other clients and active turns. A client that attached to a running server exits without stopping it. The release archive and cask contain the same app. Ordinary CI builds are always ad-hoc signed.

## Start working

1. **Connect a model.** As the owner, choose **Add provider** in a new workspace or open **Settings → Model providers**. Choose OpenAI-compatible chat, OpenAI Responses or Anthropic Messages. Enter the base URL and model IDs. If a key is required, use a variable set on the server, such as `$MODEL_API_KEY`. See [model setup](docs/hosting.md#model-providers) for a local example.
2. **Choose what the agent can do.** File access and Bash are on by default. In **Settings → Coding tools**, enable **Ask before writes, edits and commands** to review each proposed change or command. You can disable Bash and still search the code.
3. **Start with a plan.** In **Workspace**, choose **Plan** and ask “How could we make this project easier to set up?” Use the paperclip to attach notes, files or images. The agent drafts a plan without changing files.
4. **Invite a teammate.** Open **Share** in the session to share just that conversation. A Participant can chat, edit the plan and request an agent run. Review the prompt before approving it. Everyone with access to the session can read prompts and replies.
5. **Review and implement.** Choose **Review plan**, edit the draft together and approve the revision you want the agent to implement. During a run, you can steer the agent, queue a follow-up or stop it. Afterwards, open **Files → Changes** to inspect the Git diff and check **Verification** for test results and gaps.

Use the **…** menu to add a space, document or widget. Press `⌘K` or `Ctrl+K` to find a message or document. The [feature guide](docs/features.md#coding) covers code search, tool approvals, interrupted runs and verification limits.

## Build from source

Use Blood **0.0.23** (pinned in `mise.toml`), Node.js 22 or newer, npm and Git. On macOS install Xcode command-line tools. On Ubuntu 24.04 install `build-essential clang libcurl4-openssl-dev libssl-dev`. The compiler and Node.js are build and test dependencies.

```sh
mise install
npm ci --ignore-scripts
blood pkg fetch
npm run build
./bloodwaffle --version
```

These examples assume mise is activated in your shell. If the pinned Blood binary is already on `PATH`, skip `mise install`. For the Mac app, run `sh scripts/mac.sh` after the release build. For fast development, use `npm run assets` and `blood build --dev -o bloodwaffle`. Development builds load `web/` next to the executable. Release builds use an isolated copy of the sources and embed the same assets.

## Verify

```sh
blood check && blood lint && blood test && blood test --release
npm test
npm run format:check
npx playwright install chromium webkit
npm run test:browser
BW_BROWSER=webkit npm run test:browser
```

The integration tests start the real server in disposable directories. A loopback model fixture exercises streaming and tool calls without cloud credentials or paid requests. On macOS also run `(cd mac && blood check && blood lint && blood test)` and `sh tests/mac.sh` after packaging the app. `sh tests/compose.sh` checks the disposable service’s published port (default 8798, configurable through `.env` or `BLOODWAFFLE_PORT`) and removes its own temporary volumes on exit.

[CI and release](https://github.com/matt-riley/bloodwaffle/blob/main/.github/workflows/release.yml) tests Linux and macOS on x86-64 and ARM64. Conventional commits on `main` drive a Release Please pull request. Merging it creates a tagged draft. Publication requires a matching commit, version and four complete archives, with SHA-256 checksums. The Intel Mac archive runs on an Intel runner before publication. The release check reports unresolved drafts, checks all uploaded digests and waits for any exact-commit rebuild or tap update. See [release recovery](docs/mac-releases.md#verify-or-retry-a-release).

Maintainers can [enable Developer ID signing and Apple notarization](docs/mac-releases.md) for both Mac architectures. When enabled, a failed signing or Gatekeeper check keeps the entire release in draft.

After publication, the [Homebrew workflow](https://github.com/matt-riley/bloodwaffle/actions/workflows/homebrew.yml) runs on the release tag. It checks the public downloads against `checksums.txt`, then updates the [formula and cask](https://github.com/matt-riley/homebrew-tools) with a short-lived tap token. To retry a failed tap update, rerun the Homebrew workflow on the latest published tag. An unchanged formula or cask is skipped.

## License

[MIT](LICENSE). Bloodwaffle was inspired by [Pi Roam](https://pi.dev/roam). See the [Earendil copyright notice](notices/Earendil-LICENSE). Release packages include the Blood runtime, dependency and terminal notices under `notices/`.
