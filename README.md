# Bloodwaffle

[![CI and release](https://github.com/matt-riley/bloodwaffle/actions/workflows/release.yml/badge.svg)](https://github.com/matt-riley/bloodwaffle/actions/workflows/release.yml)

Bloodwaffle is a self-hosted coding workspace for small, trusted teams. Ask the agent to explore a project, edit its plan together and review the resulting diff. You can invite a teammate into a single session without giving them a shell.

One executable bundles the **[Blood](https://github.com/anomalyco/blood)** server, coding agent and browser client. Bring a local or hosted model for coding. Chat, shared documents and live HTML widgets work without one.

## Start working

1. **Choose a server.** Run the [Mac app or CLI](#install-with-homebrew) locally, or [host your own with Compose](#run-with-docker-compose). The server stores workspace data in `~/.bloodwaffle` by default. Project edits go to the selected folder, initially `~/Bloodwaffle` for the Mac app or `/workspace` in Compose. This is early software. Start with a disposable project under a dedicated account or in a container.
2. **Choose who can run commands.** Invite a Participant to chat and request runs. Grant [machine access](docs/hosting.md#access-and-sharing) only to people you trust with the entire server account. The shell can reach outside the project.
3. **Connect a model.** As owner, open Settings and choose **Providers** on Mac or **Model providers** in the browser. Add the [endpoint, model ID and optional server key reference](docs/hosting.md#model-providers). Pick a model with streaming and tools. Prompts and tool results go to that provider.
4. **Review a turn.** Under **Coding tools**, enable **Review every write, edit and Bash command**. Choose **Plan** and ask “How could we improve the setup instructions?” Open **Review plan**. Approve only the revision and tool previews you understand. Check **Changes** and **Verification** afterward.

Lost the owner link? Run `bloodwaffle login` on the host or repeat the Compose login command below. After an interrupted run, [inspect the project before retrying](docs/hosting.md#interrupted-turns). [Back up the site, provider settings and project separately](docs/hosting.md#back-up-and-restore).

![Bloodwaffle workspace with a session composer and shared spaces](docs/workspace.png)

## Run with Docker Compose

Clone this repository and run the following commands from its root.

```sh
docker compose up -d --build --wait
docker compose exec bloodwaffle bloodwaffle login
```

Open the one-use link in the same machine’s browser within 15 minutes. The Compose service publishes only `127.0.0.1:8798`. The `home` volume holds `/home/waffle/.bloodwaffle` and the separate `workspace` volume holds `/workspace`. Use `docker compose stop` to stop it. [Hosting instructions](docs/hosting.md) cover mounting a repository, remote HTTPS access and backups.

## Install with Homebrew

Install the command-line server on macOS or Linux, then choose a project folder.

```sh
brew install matt-riley/tools/bloodwaffle
bloodwaffle --folder /absolute/path/to/project
```

For the Mac app on Apple silicon with macOS 26 or later, install the cask.

```sh
brew install --cask matt-riley/tools/bloodwaffle-app
```

The app includes its own server. You can install both packages and use them together. The Mac CLI and app both require Apple silicon and macOS 26 or later. The Linux formula uses the same [Linux binaries and runtime requirements](#run-a-binary) as the release downloads.

Each CLI keg includes `NOTICE.txt` alongside `LICENSE`. The app carries the same notices in `Contents/Resources/NOTICE.txt`.

Check the cask caveats for the version you install. The cask warns when its app is ad-hoc signed without Apple notarization. [Gatekeeper](https://support.apple.com/en-us/102445) may block it. You can [build locally](#build-from-source) or use the CLI with a browser. Releases with Developer ID signing require Apple notarization and Gatekeeper checks on Apple silicon. See the [signing policy](docs/mac-releases.md).

## Run a binary

Choose the matching archive from [Releases](https://github.com/matt-riley/bloodwaffle/releases) and verify it against the release's `checksums.txt`. [Actions](https://github.com/matt-riley/bloodwaffle/actions/workflows/release.yml) keeps successful build archives for seven days. Extract the tarball and run the command from the extracted directory.

**Linux** builds target Ubuntu 24.04 on ARM64 and x86-64. CI builds on this baseline and runs the extracted CLI in a clean Ubuntu 24.04 image for each architecture. Install `ca-certificates`, `bash`, [libcurl4t64](https://packages.ubuntu.com/noble/libcurl4t64) and [libssl3t64](https://packages.ubuntu.com/noble/libssl3t64). For other distributions, check for glibc with `GLIBC_ABI_DT_RELR`, the OpenSSL variant of libcurl with `CURL_OPENSSL_4`, and libcrypto with `OPENSSL_3.0.0`. The Ubuntu 22.04 loader lacks the required RELR support. On older systems use the container or build from source.

```sh
./bloodwaffle --folder /absolute/path/to/project
```

The first start creates **Workspace** with that folder and prints a private owner link. For a long-lived process use `--no-login-link` and run `./bloodwaffle login` in another terminal. `status`, `paths` and `stop` work from any directory with the same data directory. Use `--dir` with each command for a separate installation.

Bloodwaffle backs up the site before trimming history or upgrading its stored format. Run `./bloodwaffle backup` to keep an independent snapshot while the server is running. See [storage and recovery](docs/hosting.md#storage-and-recovery) for separate provider backups and [how to restore with an earlier release](docs/hosting.md#recover-after-an-upgrade).

The **macOS** archive requires Apple silicon and macOS 26 or later. It also includes **Bloodwaffle.app**. It attaches to the local server or starts its own with `~/Bloodwaffle` as the initial project. When you quit the app that started the server, choose whether to keep it running for other clients and active turns. A client that attached to a running server exits without stopping it. The release archive and cask contain the same app. Ordinary CI builds are always ad-hoc signed.

## Native Mac workspace

Press **⌘N** for another window, **⌘K** to search and **⌘Return** to send. The [Mac guide](docs/mac-workspace.md) covers accounts, keyboard shortcuts, the project editor, recovery, Git, the terminal and shared documents. See the [feature guide](docs/features.md) for tool limits, permissions and collaboration in both clients.

## Build from source

Use Git, npm, Node.js 22 or newer (24 in CI) and Blood **0.0.23**. With [mise](https://mise.jdx.dev/) active, run these commands from the repository root. Skip `mise install` if [the pinned compiler](mise.toml) is already on `PATH`. Check [platform prerequisites](CONTRIBUTING.md#build-the-server) first, especially for Ubuntu.

```sh
mise install
npm ci --ignore-scripts
blood pkg fetch
npm run build
./bloodwaffle --version
```

For the app, use Xcode 26 or 27 with Swift 6.2 or newer in the Swift 6 series. Follow the [Mac build instructions](CONTRIBUTING.md#build-the-mac-app) to create `build/Bloodwaffle.app`.

## Verify

Compare the reported version with [version.txt](version.txt). Run `blood check && blood lint && blood test` and `npm test`. The [contributor guide](CONTRIBUTING.md#verify) includes browser, native and Compose checks, the [Blood scan](CONTRIBUTING.md#blood-scan) and the [toolchain upgrade rehearsal](CONTRIBUTING.md#rehearse-a-toolchain-upgrade).

See the [source map](docs/features.md#source-map-and-limits) to find the code behind each feature. [Report a vulnerability privately](SECURITY.md).

## License

[MIT](LICENSE). Bloodwaffle was inspired by [Pi Roam](https://pi.dev/roam). See the [Earendil copyright notice](notices/Earendil-LICENSE). Release packages include the Blood runtime, dependency and terminal notices under `notices/`.
