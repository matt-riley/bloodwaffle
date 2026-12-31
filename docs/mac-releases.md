# Mac releases

[v0.2.7](https://github.com/matt-riley/bloodwaffle/releases/tag/v0.2.7) was the first Mac release signed with Developer ID and notarised by Apple. Signing is enabled for releases. The signing job signs the standalone CLI, bundled server and app with the hardened runtime and secure timestamps, submits them to Apple and staples the ticket to the app.

The GitHub Actions repository variable [`MACOS_SIGNING`](https://github.com/matt-riley/bloodwaffle/settings/variables/actions) controls publication. Ordinary CI builds and local builds always use ad-hoc signatures.

| Value | Release behaviour |
| --- | --- |
| `disabled` | Publish the tested ad-hoc apps. Homebrew shows a Gatekeeper warning. |
| `enabled` | Sign the Apple silicon build and require Apple's acceptance, stapled tickets and successful Gatekeeper checks before publishing any archives. |
| Missing or any other value | Leave the release in draft. |

The Homebrew workflow inspects the public archives again. It shows the warning for ad-hoc downloads even if the repository setting has since changed. It stops on mixed signing identities or failed validation. Enabling signing affects future releases. It does not change previously published downloads.

Review [the terminal library and its provenance](terminal-dependency.md) before approving wider signed distribution.

## Prepare a signing identity

Public distribution with Developer ID requires [Apple Developer Program membership](https://developer.apple.com/programs/). A free Apple developer account supports local builds.

Use a trusted checkout on a Mac with Xcode, Node.js and the GitHub CLI. The credential helper targets `matt-riley/bloodwaffle`. Keep the Apple files outside the repository and do not put their contents in chat, logs or shell arguments.

1. If you already have a `Bloodwaffle-<request-id>.certSigningRequest` in Downloads and its key on this Mac, reuse it. For a new key, run the following command with your email address.

   ```sh
   node scripts/macos-credentials.mjs request you@example.com
   ```

   The helper creates a new encrypted private key in `~/Library/Application Support/Bloodwaffle Signing/<request-id>/`. Its random password is in the login Keychain under `me.mattriley.bloodwaffle.developer-id`, with the request ID as the account. Keep both safe. Only the public request goes in Downloads.

2. As the Account Holder, open [Apple Certificates](https://developer.apple.com/account/resources/certificates/add). Choose **Developer ID Application**, select **G2 Sub-CA** if prompted, upload the request and save the returned `.cer` file. See [Apple's certificate instructions](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) and [G2 renewal guidance](https://developer.apple.com/help/account/certificates/replace-developer-id-certificates/).

3. Open [App Store Connect](https://appstoreconnect.apple.com/access/integrations/api) → **Users and Access → Integrations → App Store Connect API → Team Keys**. The Account Holder may need to request API access first. Create a dedicated `Bloodwaffle Notary` team key with the **Developer** role. [Team API keys](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/) have that role across all apps on the team. Save the `AuthKey_….p8` file securely when Apple offers the download. Keep its original filename and copy the Issuer ID.

## Configure GitHub

The [`macos-signing` environment](https://github.com/matt-riley/bloodwaffle/settings/environments) must allow exactly one deployment branch, `main`, and no tags. Signing runs automatically. Anyone who can change workflows on `main` can potentially use this team's credentials. Restrict write access and review changes to release scripts and workflows carefully.

Run the helper on the same Mac and user account that generated the request. Replace the example request ID, certificate path, key path and Issuer ID. The request ID is the 16-character suffix in the request filename.

```sh
node scripts/macos-credentials.mjs upload 0123456789abcdef \
  "$HOME/Downloads/developerID_application.cer" \
  "$HOME/Downloads/AuthKey_ABCDEFGHIJ.p8" \
  00000000-0000-0000-0000-000000000000
```

The helper checks Apple's certificate chain, matches the local private key, verifies notary access with `notarytool history` and checks the environment restrictions. It uses `gh secret set` over standard input to write six environment secrets. Running it again replaces these values, so avoid rotating credentials during a release.

| Secrets | Purpose |
| --- | --- |
| `MACOS_P12_BASE64`, `MACOS_P12_PASSWORD` | Password-protected Developer ID identity and G2 intermediate |
| `APPLE_TEAM_ID` | Expected signing team from the certificate |
| `APPLE_NOTARY_KEY_BASE64`, `APPLE_NOTARY_KEY_ID`, `APPLE_NOTARY_ISSUER_ID` | App Store Connect team key credentials |

After the upload succeeds, enable signing explicitly.

```sh
gh variable set MACOS_SIGNING --repo matt-riley/bloodwaffle --body enabled
```

## Verify or retry a release

[Release Please](../.github/workflows/release-please.yml) runs on every push to `main`. When it creates a draft and its tag, it requests [the release workflow](../.github/workflows/release.yml) for that commit and finishes without waiting. That workflow runs the same [checks](../.github/workflows/checks.yml) as CI, which skips release commits. It then checks the tag, version and exact commit. The signing job checks the Mac archive, imports the identity into a temporary keychain, signs the CLI, bundled server and app with hardened runtime and a secure timestamp, then removes the keychain. It submits the app and CLI together to [Apple's notary service](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution). Apple can staple a ticket to an app bundle. The standalone CLI participates in notarization but cannot carry a stapled ticket.

The job repacks the Mac archive, extracts it again and checks the signatures, team, tickets, `spctl` and `syspolicy_check`. The publishing job verifies the final digests before uploading the archives and checksums. A failure stops publication and the tap update. Check the Actions log for the failed step and Apple submission ID. For a rejected submission, inspect Apple's log locally with `xcrun notarytool log SUBMISSION_ID --key PATH_TO_P8 --key-id KEY_ID --issuer ISSUER_ID`.

A release reads the caches that CI saved on `main` and never writes them. To rebuild an existing draft after correcting a problem, substitute its full 40-character tag commit in this command.

```sh
gh workflow run release.yml --repo matt-riley/bloodwaffle --ref main \
  -f release_sha=FULL_COMMIT_SHA
```

Add `-f no_cache=true` to build without restoring any cache.

The workflow uses the release scripts on `main`, tests the exact requested commit and requires it to be part of `main` history. A matching published release is verified without replacing its files or redispatching Homebrew. If only a tap update failed, rerun the Homebrew workflow on the latest published tag.

The **Verify publication and report unresolved drafts** job checks all stable drafts at the end of every release run, so a run can fail because a newer draft is still building. It lists each unresolved tag and commit so operators can inspect the failed run before choosing a retry. An ordinary push cannot publish a stranded draft by itself, and no longer reports one. A retry must pass the same archive, version, signature and launch checks as a new release. Older commits that lack the required packaging or tests can fail these checks. Do not move a tag to a different commit to make it pass.

Each release commit has its own concurrency group, separate from CI and Release Please. Publication is serialized. The workflow compares stable version numbers before setting [Latest](https://docs.github.com/en/rest/releases/releases#update-a-release). Repairing an older draft keeps the newer release as Latest and skips both Homebrew updates. A new latest release waits for the tap workflow to finish.

For signed retries, the launch job explicitly checks cancellation and successful signing because [skipped dependencies affect the default job condition](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions#status-check-functions). The job must report the digest it actually launched before publication proceeds.

## Release contents

The CLI archive, app and container share the combined `NOTICE.txt`. The app also includes the Ghostty source patch, manifest and licences, DisplayLink notice, localisations, terminfo and shell integration. Beginning with v0.1.6 the publisher checks these native resources and the licence manifest’s file digests. The previous WebKit archives use their earlier layout. The container stores the CLI notices and originals under `/opt/bloodwaffle`.

The packaging script resolves the selected `blood` compiler, following symbolic links and consulting mise only when that command is its shim. If the compiler is installed separately from its distribution files, set `BLOOD_TOOLCHAIN_DIR` to the matching directory containing `LICENSE`, `UNICODE-LICENSE.txt` and `THIRD-PARTY-NOTICES.md`. A missing or empty notice stops packaging.

## Verifying the packaged app

With signing enabled, an Apple silicon job verifies the signed archive checksum, code signature and Gatekeeper assessment, then launches the packaged app without signing credentials. Publication waits for that job. The ad-hoc release path still carries the Gatekeeper warning. The signing helper sends keychain passwords via standard input and limits notarization diagnostics to validated fields. Use the credential setup helper’s generated password. Distribution archives carry the compiler license as `notices/Blood-LICENSE`. The builder combines the project license and third-party notices into `NOTICE.txt`, which Homebrew copies into the CLI keg. An identical copy lives in `Bloodwaffle.app/Contents/Resources` before signing. CI stages a disposable keg and app to check these files.

The download check compares the extracted standalone CLI and bundled server versions to the release tag. It launches the app with its own home, exercises navigation under the AppKit watchdog and checks that the owner stops the server. It then uses the CLI to sign in to a local bundled server, sends input to a terminal, reads its output, reviews a patch in a disposable Git repository and stops the server. Ordinary archive CI rehearses these steps before signing.

To repeat the exercise on a verified, extracted archive on the matching Mac, run `node tests/mac-release-smoke.mjs /path/to/extracted vX.Y.Z` from the checkout. Use the actual tag. Only a signed job on Apple silicon can confirm the post-signing path. Neither type of smoke test checks system logout.

### Distribution qualification record

The [v0.2.7 release run](https://github.com/matt-riley/bloodwaffle/actions/runs/53006995214) built [6bcaf46](https://github.com/matt-riley/bloodwaffle/commit/6bcaf4693a4006735bdd3d89176aec12ebb1d0fb) with the [signing fix](https://github.com/matt-riley/bloodwaffle/pull/423) on `main`. The [Homebrew workflow](https://github.com/matt-riley/bloodwaffle/actions/runs/53008455921) published the [formula and cask](https://github.com/matt-riley/homebrew-tools/tree/7894bcd74be9483c5193d7863f614f94682ba9c6) with the same Mac archive SHA-256 as the release.

`bloodwaffle_darwin_arm64.tar.gz` SHA-256 is `f065f6e8794fd03720eac52e2b77dc75fe9b67fd2d680e5c06119f2d3bb06840`.

| Evidence | Apple silicon, v0.2.7 |
| --- | --- |
| Published SHA-256 matches the signed launch receipt | Passed |
| Apple accepted the submission and the stapled ticket validates | Passed |
| [Credential-free signed launch](https://github.com/matt-riley/bloodwaffle/actions/runs/53006995214/job/164131560350) with CLI and server version checks, navigation, terminal, Git review and shutdown | Passed |
| Homebrew upgrade from 0.1.9 on macOS 27.3.1 | Passed. Gatekeeper accepted the quarantined app as `Notarized Developer ID`. The workspace opened without a warning. |
| Fresh browser download with quarantine intact | Pending |
| Clean cask install on a fresh Mac or disposable account | Pending |

Before expanding the pilot, record the remaining clean-install results and the [terminal dependency review](terminal-dependency.md) in [#132](https://github.com/matt-riley/bloodwaffle/issues/132). Keep quarantine enabled for both installation paths.

Keep the qualification pending when the policy is disabled or credentials are unavailable. A missing policy must leave the candidate in draft. Exercise the policy and receipt failure paths offline with `node --test tests/{publish,signing,workflow}.test.mjs`.

### Mac verification

The CLI and app require Apple silicon and macOS 26 or later. All [Mac checks](../CONTRIBUTING.md) use the same `stage` command for the `darwin_arm64` archive.

| Check | Apple silicon |
|---|---|
| Release build | Native Blood and Swift build |
| Developer build | Local default target |
| Native C fault and PTY checks | Native build job |
| Extracted archive | CLI integration, native store, AppKit quit dialog, sign-in and attached-server shutdown |
| Additional lifecycle checks | Noisy startup, occupied port, process-directed termination |
| Signed download, when enabled | Digest, signature, Gatekeeper, versions, navigation, terminal, Git review and shutdown |

The archive job checks the architecture of the prebuilt quit-dialog test before use. Launches use disposable sites and kernel-selected loopback ports. A new process retries a documented bind failure without probing the service that already owns the port.

To exercise a macOS quit request after building the app, run these commands from the repository root.

```sh
npm run build:mac
helper=$(mktemp -d)
clang -Wall -Wextra -Werror -fobjc-arc -framework AppKit tests/mac-quit.m -o "$helper/mac-quit"
BW_SYSTEM_QUIT="$helper/mac-quit" node --test tests/mac-lifecycle.mjs
```

The helper checks the fixture PID and executable path before requesting termination. Apple Silicon CI runs it alongside the deterministic test. Both exercise the owner and an attached client during a coding turn, check the termination acknowledgement and confirm that the original model request finishes. The delegate treats Cancel as a refusal and waits for the Blood worker to hand off or stop the server before approving an owner quit. An attached client can quit immediately.

**Manual logout check still required.** In a disposable macOS VM, start a turn with the test provider, request logout from the Apple menu, and exercise both cancellation and confirmation in separate runs. Check that cancellation keeps the same turn alive and confirmation lets logout finish without repeated prompts. Log back in, reopen the site and verify that the server lock is available and saved history loads. Repeat with a client connected to a separately started server. A process quit request alone cannot verify the login window’s logout sequence.
