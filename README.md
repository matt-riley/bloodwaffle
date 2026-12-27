# Bloodwaffle

[![CI and release](https://github.com/matt-riley/bloodwaffle/actions/workflows/release.yml/badge.svg)](https://github.com/matt-riley/bloodwaffle/actions/workflows/release.yml)

Bloodwaffle is a self-hosted coding workspace for small, trusted teams. Share a project, give the agent a task, inspect the changes and invite someone into just one conversation.

The server and coding agent run in **[Blood](https://github.com/anomalyco/blood)**. The agent talks directly to a model endpoint, streams replies, runs tools, and saves conversations. The standalone executable embeds the browser client. All you need at runtime is the binary, its system libraries and a model endpoint for coding.

![Bloodwaffle workspace with a session composer and shared spaces](docs/workspace.png)

> **Early software.** Run it under a dedicated account or in a container with expendable projects first. A machine access grant gives someone a shell with the server account’s authority. Ordinary invitations do not grant that access. See [permissions and hosting](docs/hosting.md) before sharing.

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

The app includes its own server. You can install both packages and use them together. Both Mac builds require macOS 15 or later and support Apple silicon and Intel. The Linux formula supports ARM64 and x86-64 and needs libcurl, OpenSSL 3 and Bash.

When the cask displays a **Gatekeeper warning**, the Mac app is ad-hoc signed and has no Apple notarization. This includes v0.1.1. [Gatekeeper](https://support.apple.com/en-us/102445) may block it. You can [build the app locally](#build-from-source) or use the CLI with a browser.

## Run a binary

Choose the matching archive from [Releases](https://github.com/matt-riley/bloodwaffle/releases) when available, or download a successful build from [Actions](https://github.com/matt-riley/bloodwaffle/actions/workflows/release.yml). Extract the tarball and run the command from the extracted directory. Linux needs libcurl, OpenSSL 3 and Bash.

```sh
./bloodwaffle --folder /absolute/path/to/project
```

The first start creates **Workspace** with that folder and prints a private owner link. For a long-lived process use `--no-login-link` and run `./bloodwaffle login` in another terminal. `status`, `paths` and `stop` work from any directory with the same data directory. Use `--dir` with each command for a separate installation.

The macOS archives also include **Bloodwaffle.app**. It attaches to the local server or starts its own with `~/Bloodwaffle` as the initial project. Quitting stops only a server it started. The release archive and cask contain the same app. Ordinary CI builds are always ad-hoc signed.

## Start working

1. Open **Settings → Model providers → Add provider**. Choose OpenAI-compatible chat, OpenAI Responses or Anthropic Messages. Enter a base URL, the provider's model IDs and a key or `$VARIABLE`. [Model setup](docs/hosting.md#model-providers) includes a local endpoint example. You can use documents and chat without a configured model.
2. In **Settings → Coding tools**, choose the agent’s permissions. **Read files and search code** includes project maps, text search, definitions and references, even with Bash off. Enable **Ask before writes, edits and commands** to review every change.
3. Ask a question in **Workspace** or choose **Plan** for read-only exploration. Edit the draft with your team, then approve the exact revision to start coding. Attach documents, files or images with **+**. During a run you can steer the agent, queue a follow-up or stop it.
4. Use **Share** on a space, session, document or widget. A Participant can chat, edit documents and request an agent run. Review the prompt before approving it. People with read access can see the answer.
5. Open the **…** menu to add a space, document or live HTML widget. Pin frequently used items or use `⌘K` / `Ctrl+K` to find a message or document.

Bloodwaffle checks risky operations locally, refuses stale file replacements and records interrupted tools without replaying them. After code changes, the session shows relevant checks and anything still unverified. These behaviours are built into the Blood agent. See the [feature guide](docs/features.md#coding) for usage and limits.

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

The integration tests start the real server in disposable directories. A loopback model fixture exercises streaming and tool calls without cloud credentials or paid requests. On macOS also run `(cd mac && blood check && blood lint && blood test)` and `sh tests/mac.sh` after packaging the app. `sh tests/compose.sh` uses port 8798 and removes its own temporary volumes on exit.

[CI and release](https://github.com/matt-riley/bloodwaffle/blob/main/.github/workflows/release.yml) tests Linux and macOS on x86-64 and ARM64. Conventional commits on `main` drive a Release Please pull request. Merging it creates a tagged draft. Publication requires a matching commit, version and four complete archives, with SHA-256 checksums. The Intel Mac archive runs on an Intel runner before publication.

Maintainers can [enable Developer ID signing and Apple notarization](docs/mac-releases.md) for both Mac architectures. When enabled, a failed signing or Gatekeeper check keeps the entire release in draft.

After publication, the [Homebrew workflow](https://github.com/matt-riley/bloodwaffle/actions/workflows/homebrew.yml) runs on the release tag. It checks the public downloads against `checksums.txt`, then updates the [formula and cask](https://github.com/matt-riley/homebrew-tools) with a short-lived tap token. To retry a failed tap update, rerun the Homebrew workflow on the latest published tag. An unchanged formula or cask is skipped.

## License

[MIT](LICENSE). Bloodwaffle was inspired by [Pi Roam](https://pi.dev/roam). See the [Earendil copyright notice](notices/Earendil-LICENSE). Release packages include the Blood runtime, dependency and terminal notices under `notices/`.
