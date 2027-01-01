# Hosting Bloodwaffle

Start with a dedicated operating system account or the supplied Compose service. Use one server process per data directory and keep that directory outside the project. Only use a project you are comfortable letting the agent change.

## Start and sign in

The standalone server listens on `127.0.0.1:8798`. The first `--folder` and `--owner` values initialize the workspace. For an existing space use **… → Settings** to change its folder. A fresh data directory defaults to `~/.bloodwaffle` and must be owned by the server user with permissions `0700`.

```sh
bloodwaffle server --folder "$HOME/project" --no-login-link
```

In another terminal use `bloodwaffle login`. Keep the resulting link private. It signs in as owner, works once and expires after 15 minutes. Issuing another owner link replaces the previous one. The server consumes the credential from the URL fragment. Use `--no-login-link` when a supervisor collects stdout.

The browser keeps a 30-day bearer credential in local storage. Under **Settings → Devices and links**, pair an additional device with a one-use 15-minute link, check sessions, revoke a device or sign out everywhere. When the owner signs out everywhere, the server also invalidates the current owner link from the host. A new `bloodwaffle login` link still works once, so the owner can regain access from the host.

Ordinary sign-out keeps already started agent runs going. Signing out another device from the device list stops the runs it started. **Sign out on all devices** stops every run started by that account, including runs left in the background. Every sign-out ends the affected terminals, discards instructions still queued on those devices and invalidates their unused tool approvals. Requests already sent to a provider and tools already started cannot be recalled. Use **Stop agent** to cancel a particular run.

For the Mac app, `BLOODWAFFLE_DIR`, `BLOODWAFFLE_FOLDER` and `BLOODWAFFLE_PORT` override the defaults for a local launch. The local launcher signs in as owner. Windows opened with **⌘N** share the active window’s in-memory sign-in. A running command-line server with the same data directory is reused. A Finder launch may have a different environment from your shell.

In **File → Open Workspace Link** (⌘O), check the server name and link type before accepting. A new collaborator or device opens in a separate window. To add an invitation to your current account, open the link from a window signed in to that exact server address and choose **Accept as**. The app only accepts HTTPS or a loopback HTTP address with an explicit port. Use the public host setting below for another device. Links work once. If a link is expired, used or withdrawn, ask for a new one.

**Settings → Account** lists the current device, other devices and unused sign-in links. **Sign Out** affects every window sharing the device. **Sign Out Everywhere** also invalidates the account’s other devices and pending sign-in links. Finish edits and send or discard drafts first. A forced sign-out clears the affected windows, so save important work before revoking access on another device. The native app keeps credentials in memory. Relaunching the app uses the local owner bootstrap again.

Only local owner windows use the layout, recovery files, filesystem watchers and Git commands on this Mac. A link opens a separate client even if it signs in as an owner. Linked windows with machine access can preview server files, request transfers and run a server terminal. Project tabs in those windows are read only. Their unsent drafts live in memory until closed or signed out.

Use `bloodwaffle status` to see the running build and desktop compatibility level. The app asks before connecting to a different build or a server that predates version reporting. **Connect** uses the running server’s features. **Cancel** leaves pending login links intact. A newer unsupported compatibility level requires an app update. The launcher never restarts a shared server to change its version. To upgrade the server, arrange a quiet time with other users before stopping it and starting the new build.

Quitting or closing the last window of the app that started the server asks how to handle it, including when idle. **Keep Server Running** lets the app exit and leaves the same server and active turns available to everyone. Reopening attaches to that server. Use `bloodwaffle stop` with the same `--dir` to shut it down later. If you installed just the app, its CLI is under `Bloodwaffle.app/Contents/MacOS/bloodwaffle-server`. **Cancel** keeps the app open. **Stop Server and Quit** interrupts running turns and disconnects other clients. An attached app exits without stopping the server. An unexpected exit of the owning app still triggers shutdown.

## Native Mac recovery

The Mac app stores navigation details, project folders and relative filenames in `native-workspace-v1.json` under the private data directory (`~/.bloodwaffle` by default). Automatic restoration opens up to 24 windows, matching the server’s presence limit.

The layout and both kinds of drafts are plaintext. Keep their backups private too. Recovery requires owner-only directories (0700) and regular, individually owned files (0600) without links. On a warning, close the app and check the owner and permissions before restoring a trusted copy. The app writes a private temporary file, syncs it, replaces the record and syncs its directory. A failed final sync can leave the new copy visible. Keep the editor open and retry until it confirms the checkpoint. Removing a local record leaves any copies in backups.

In **Settings → Drafts**, the local owner can enable recovery of unsent conversation text. The app saves the text, audience and whether a plan action or missing attachments need review in plain text under `native-conversations-v1/owner.json`, grouped by window and item. Treat the directory and backups as sensitive. The app excludes attachment data, sign-in links, model settings and approval decisions. A draft can contain up to 64 KiB of text and the archive can occupy up to 8 MiB. Keep a window open if a warning says the latest text could not be saved.

Sending successfully, discarding a draft or losing write access removes its saved copy. Signing out clears recovery for that account. **Disable and Clear Saved Drafts** removes the file and keeps the open drafts in memory. An archived item can recover its drafts once you restore access. The browser has its own separate draft setting.

Unsaved project files have separate, local JSON copies in `native-drafts-v1/` in the same directory. Each copy contains both the draft and its original text in plain text, its project and tab identifiers, cursor position and a fingerprint of the original file version. The original lets you review a three-way merge even if an external tool edits the file while the app is closed. Older copies without that text still open for manual comparison. Keep this directory and any backups private. The app creates the directory with permissions `0700` and writes each file atomically with permissions `0600`. Drafts stay out of `site.json`. Saving or explicitly discarding an edit removes its copy.

If a recovery write fails, the editor shows a warning and keeps the last successful copy. Check disk space and permissions, then choose **Retry**. Draft text can occupy up to 4 MiB. The complete recovery record can occupy up to 8 MiB, including the original text and JSON escaping. The editor’s project file save limit is 512 KiB.

To reset the layout, quit the Mac app and move `native-workspace-v1.json` aside. Drafts can still reopen without a layout. For a completely fresh editor, also move `native-drafts-v1/` to a private backup location while the app is closed. This leaves projects and conversations intact.

## Model providers

On macOS open **Settings → Providers → Add provider** with **⌘,**. In the browser open **Settings → Model providers**. Enter a unique provider name, API format, base URL, and one or more model IDs. Choose a model with streaming and tool calling. A vision model is needed for images. Select the model in the composer. Configure default models and instructions globally or per space. Use an exact `provider/model` name for a default.

| Format | Example base URL | Endpoint suffix |
| --- | --- | --- |
| OpenAI-compatible chat | `http://127.0.0.1:1234/v1` | `/chat/completions` |
| OpenAI Responses | `https://api.openai.com/v1` | `/responses` |
| Anthropic Messages | `https://api.anthropic.com` | `/v1/messages` |

Replace the local port and model ID with those on your inference server. For a model running on the Docker Desktop host use `http://host.docker.internal:1234/v1` if the endpoint is reachable from the container. Remote endpoints require HTTPS. Credentials, prompts, attachments, context and tool outputs are sent to the selected provider. Changing providers on an existing session can send earlier context to the new endpoint.

Prefer a key reference such as `$MODEL_API_KEY`. The variable must exist in the **server process**. Set it before startup and restart the service after changing it. An empty key works for local providers that allow unauthenticated connections. Keys typed literally into the form are stored as plain text in `providers.json`. The settings response only indicates whether a credential exists.

The owner can choose **Check connection** in provider settings. Select a saved model and review its full endpoint before choosing **Send check**. Only this last step contacts the provider. It sends the configured credential and “Reply OK.” with a limit of 16 output tokens. Your provider may charge for the request. The check runs outside the session, sends no workspace content or tool definitions, and leaves session usage unchanged. A successful response verifies the connection and response format. It cannot confirm which thinking levels or tools a model supports.

Operators can instead place `models.json` in the data directory. The application reads it separately from settings saved by either client and leaves it untouched.

```json
{
  "defaultModel": "lab/coder",
  "providers": {
    "lab": {
      "api": "openai-completions",
      "baseUrl": "http://127.0.0.1:1234/v1",
      "apiKey": "",
      "models": [{ "id": "coder", "contextWindow": 32768, "maxTokens": 8192 }]
    }
  }
}
```

Use distinct provider names in the two files and unique model IDs within each provider. The `defaultModel` can refer to a validated model from either file. After editing the file, choose **Settings → Providers → Reload models** in the Mac app or open the model picker in the browser. The owner sees a warning for each unavailable provider and can still choose working models. If the configured default is unavailable or the server cannot read `models.json`, explicitly choose a working model before sending a prompt. This prevents accidental routing to another provider.

**Apply token preset** fills in either 8,192 context and 2,048 output tokens or 32,768 context and 8,192 output tokens. Both fields stay editable. Check the limits against the provider’s documentation. Changing API format preserves a custom base URL and the current limits. For Messages providers with thinking enabled, **Thinking mode** lets you choose automatic detection, adaptive thinking or manual budgets. You can change that choice later under **Limits**.

Under **Settings → Providers → Limits** on macOS or **Settings → Model providers → Limits** in the browser, set the context window and maximum output tokens for all models on a managed provider. Defaults are 32,768 and 8,192. For per-model limits, use `models.json`. Supply `contextWindow` and `maxTokens` as positive JSON integers. Missing values use defaults. An invalid limit disables that provider and leaves its siblings available. The server sends the output limit as [`max_completion_tokens` for Chat](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [`max_output_tokens` for Responses](https://developers.openai.com/api/docs/guides/reasoning) or `max_tokens` for Messages. If a reply hits the limit, review the marked partial answer before asking the agent to continue. Unfinished tools never run.

Open the session model picker to see token counts for the last request, the current or most recent agent turn and the session. A turn includes tool rounds, queued inputs and retries. Every dispatched attempt counts as a request. Only provider reports contribute tokens. For example, “220 input (1/2 reported)” means one of two attempts reported input. Missing counts appear as unknown. Cache reads and creation are included in reported input when supplied by Messages. These counts do not estimate cost.

Session totals start with the first request tracked by this version. Earlier reports are not reconstructed. Saved totals survive restarts and history trimming. Restoring a backup restores its totals, and an interrupted request can lose reports received since the last save. Only session participants with machine access see usage.

The local input estimate is separate. The server reserves the output limit, counts the system instructions and tool definitions, and budgets 2,048 tokens per image. Estimates depend on the tokenizer and image dimensions. Bloodwaffle preserves current instructions and the latest tool batch, shortens long tool results when necessary and omits older turns as units. It can [quote an earlier instruction](features.md#when-history-no-longer-fits) from the current task in the space that remains. This affects only the outgoing request. If the current instructions cannot fit, the request stops locally. Once per turn, a provider rejection explicitly identifying the context limit can trigger a smaller request without earlier turns. This counts towards the retry limit. The current instructions and every recent tool batch that still fits stay together.

Enable thinking levels only on models that support them. In `models.json`, set `"reasoning": true` on the model. For Messages, Bloodwaffle selects [adaptive thinking](https://platform.claude.com/docs/en/build-with-claude/thinking/adaptive) by default and uses [manual budgets](https://platform.claude.com/docs/en/build-with-claude/extended-thinking) for older Claude 3.7 and 4.0–4.5 IDs. Set `thinkingMode` to `manual` or `adaptive` to override detection for an alias. Manual thinking needs more than 1,024 output tokens.

**Inherit** uses the parent’s setting. **Provider default** sends no explicit effort, even when a parent sets one. **off** sends an explicit disable instruction only on supported models, using [disabled thinking for Messages](https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration) or [none for compatible OpenAI models](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-5.1). Reasoning-enabled aliases get low, medium and high by default. Choose Provider default if a model change makes an inherited level unavailable.

Provider-specific reasoning metadata, including [signed and redacted blocks](https://platform.claude.com/docs/en/build-with-claude/thinking/reference/blocks), can be stored in the private model history. Bloodwaffle only replays it to the same provider name, model, protocol and endpoint. For Messages, the server also checks the [original prefix](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks) of each signed block. Verification reminders stay in private Messages history to preserve that prefix. A change to instructions, tools or earlier messages causes the affected thinking to be omitted. This metadata stays out of the shared transcript.

Streaming providers should separate SSE records with a blank line. The server joins multiple `data:` lines in a record. Chat completions must end with `tool_calls` when returning calls, or `stop` for text. Empty choices with usage counts are allowed after the final choice. Further choices and incomplete tool inputs end the turn before dispatch.

The transport honours libcurl’s proxy settings and `NO_PROXY` or `no_proxy` exclusions for remote providers. Localhost, 127.0.0.1, ::1 and host.docker.internal connections always bypass the proxy. The workspace API accepts `application/json` with an optional UTF-8 charset.

### Run limits

The owner can open **Settings → Run limits** for the workspace, a space or a session. In the browser, use the space or session’s options menu for local settings. On Mac, use **Applies to**. Each limit uses the lowest value across the workspace, all parent spaces and the session. Tightening takes effect at the next safe boundary. Raising a limit applies to new turns.

- **Maximum requests** accepts 1–80 attempts. The server counts each transport start once, including retries, tools, clarification answers, queued messages and verification continuations. A failed or timed-out start still counts. A ceiling of one permits the first response and blocks a second request.
- **Active minutes** accepts 1–60. The server checks elapsed monotonic time before starting more work. Waiting for approval or a clarification pauses this clock. The separate 30-minute approval expiry still applies.
- **Token threshold** is optional. Leave the field blank to inherit. Before each request the server checks reported input and output so far, the fitted input estimate and the full output reservation. Cache counts already included in input count once. Missing usage or estimates block further requests when a threshold applies. This conservative check can stop early. Actual usage can exceed the threshold because the provider counts tokens differently.

The model menu shows the current policy and the last turn’s limits, attempts, elapsed time and stop reason. A stopped turn keeps the last complete answer and the delivery status of queued messages. Review any unfinished checks before sending a new prompt. Restart never resumes the turn.

### Transport and retries

A provider has 15 seconds to connect. Each received chunk, including a stream heartbeat, resets the 90-second inactivity timer. An agent turn has at most one hour of active time. Waiting for tool approval or a clarification pauses that budget. An unanswered request expires after 30 minutes and ends the turn. Elapsed timers use a monotonic clock, so adjusting the system date does not change the budget.

The native adapter buffers at most 16 MiB per transfer between reads. Draining the buffer frees space for the next burst. The stream parser separately counts the entire response body, including framing and heartbeats, and closes invalid streams and responses over 16 MiB. Provider redirects are never followed.

Bloodwaffle allows two automatic retries across the entire turn, within the effective run limits. Delays start at 0.5 and 1 second. The server honours longer `Retry-After` values up to 30 seconds and leaves longer waits to the user.

The opening request can retry selected connection failures before headers and HTTP 408, 429, 500, 502, 503, 504 or 529. Later rounds require a complete HTTP 429, 502, 503 or 529 rejection or an explicit context-limit rejection before model output. A later timeout (including HTTP 408 or 504), a broken connection or an empty stream ends the turn. Connection and stream inactivity timeouts also end the opening request. Structured errors include a short explanation with the configured key and recognised credentials redacted.

Retries reuse saved tool results and the same provider. They never run a tool again automatically. New queued input, a pending delivery, changed access, provider settings or project instructions prevent a retry. You can cancel during the wait. After a restart, inspect the recovery note before repeating any action.

### Try a local model on Apple silicon

This small test uses a native Bloodwaffle server, MLX LM 0.32.2 and an existing local copy of `mlx-community/Qwen3-0.6B-4bit`. In a Python environment with MLX LM installed, replace the path with the folder containing the model and tokenizer.

```sh
HF_HUB_OFFLINE=1 python3 -m mlx_lm.server \
  --host 127.0.0.1 --port 1234 \
  --model /absolute/path/to/Qwen3-0.6B-4bit \
  --temp 0 --max-tokens 256 \
  --chat-template-args '{"enable_thinking":false}'
```

1. Add an OpenAI-compatible chat provider named `local` with base URL `http://127.0.0.1:1234/v1`, model ID `default_model` and an empty key. Choose `local/default_model` in the composer.
2. In a disposable project, create `input.txt` with a phrase of your choice. Enable only `read` and ask “Read ./input.txt and tell me the phrase.” Check the tool result against the file.
3. Enable only `write` and **Review every write, edit and Bash command**. In a new session ask “Use the write tool to create hello.txt with the exact text WAFFLE_OK.” Check the path and contents before approving, then verify the file.

This is a connectivity and tool check. Small models can skip tools, give an incorrect path or claim success in prose. Bloodwaffle executes structured tool calls only. Check the transcript and the actual changes. Use a larger tool-capable model and a higher output limit for substantial coding work.

## Access and sharing

Open **Share** on the narrowest item needed. Invitations are single-use for 24 hours. Anyone with the link can redeem it. Send it privately and withdraw unused invitations. Only the owner and the issuing Admin can see and withdraw an outstanding invitation. The issuer must still be an Admin on that item. The 32-link limit is shared across issuers. An existing signed-in recipient can add the shared item to their account. The owner can manage people, groups and machine access in **Settings → People** on the Mac or **Settings → People and groups** in the browser. The Mac app checks the access list you reviewed before applying a change. If another Admin changed it, review the refreshed list and try again.

| Access | Abilities |
| --- | --- |
| Viewer | Read visible items and history, search, pin, interact with shared widget state |
| Participant | Also create sessions, send messages, request agent runs, edit documents and widget HTML |
| Editor | Also create spaces, documents and widgets, rename and archive or restore items |
| Admin | Also invite people, manage access, make items private and retain access below them |
| Owner | Manage groups, block accounts, grant machine access, select project folders and configure tools and providers |

Only the owner can browse the full directory. An item Admin can manage the people who have access and any person or group with an explicit role on that item, including **None**. Use an invitation link to bring someone new into an item.

### How inherited roles combine

Start at the item and work towards the root. A private item includes its own grants and stops ordinary inheritance from above. **Admin** on the item or any ancestor always applies, even through privacy or **None**, whether granted personally or through a group. Blocking an account takes away all access.

- Use the nearest level with a positive group role. If several groups apply there, take the highest role at that level. A group **None** stops only that group's ordinary grants from farther up.
- The nearest personal role overrides groups at its level and above. If a closer group grants a higher role, keep the higher one. A nearest personal **None** blocks even closer group roles.
- **Inherit** removes the explicit entry. Check the effective role again after removing an entry.

Casey belongs to Build and Docs. On the parent, Build has Editor and Docs has Viewer. Each row starts afresh with those two grants.

| Additional grants or settings | Casey's access on the child |
| --- | --- |
| No changes | Editor |
| Child gives Docs Participant | Participant |
| Child gives Build None | Viewer |
| Child gives Build Editor and Casey Viewer | Viewer |
| Parent gives Casey Editor and child gives Docs Participant | Editor |
| Parent gives Casey None and child gives Build Editor | None |
| Parent gives Casey None and child gives Casey Viewer | Viewer |
| Child is private | None |
| Private child gives Docs Participant | Participant |
| Parent raises Build to Admin and private child gives Build and Casey None | Admin |

### Review access after a membership change

When someone other than the owner creates an item with Editor or Admin on its parent, they receive a personal **Admin** grant on the new item. For example, Casey creates a session as a Build Editor. Removing Casey from Build leaves that session grant in place. Creating a session as a Participant adds no such grant.

As owner, check **Share → Access** on the parent and on items the person created. Compare personal entries with effective access. Choose **Inherit** to remove a direct entry when appropriate, then check for other groups and ancestor Admin roles. Review account-wide machine access separately in Settings.

**Directory capacity.** The owner can see workspace totals in **Settings → People and groups**. The limits are 512 accounts including the owner, 128 groups, 4,096 group memberships and 16,384 explicit roles across the site. An explicit **None** also occupies a role. Older sites over a limit retain existing access and can replace or remove entries. Failed redemptions leave the invitation available until expiry. An invitation can add access to an existing account even when the account limit has been reached.

**Removing access.** Block a person to revoke sign-ins and machine access while keeping their membership for a possible return. Unblocking leaves machine access disabled. To release their place permanently, choose **Remove account** on the blocked account and confirm. This removes its memberships, explicit roles, links and retry receipts. Messages keep their historical author name and ID. A new invitation creates a separate account. An owner can remove an empty group and its roles with **Remove group**. Review any change to inherited access before removing roles. Existing backups may still contain earlier directory records.

**Upgrading from v0.1.2 or earlier** — Earlier versions could give an inherited Admin a personal Admin role when they made an item private. Changing privacy now leaves roles alone. Existing grants have no record of how they were created. As owner, review **Share → Access** on items that were ever private, including ones made public again. Confirm each personal **Admin** entry with the team and choose **Inherit** for anyone who should rely solely on a group or parent role.

**Machine access is a separate, account-wide grant.** With Participant or higher on an active item, it enables agent runs, approvals, files, Git review and terminal access. The terminal and Bash can reach anything the service account can reach, including outside the project and stored credentials. Tool switches and confirmation prompts control the coding agent only. The filtered shell environment reduces accidental exposure. It does not isolate people from each other at OS level. Use separate installations for separate trust boundaries.

The Mac owner can [stage, unstage and commit](features.md#git-review-and-commits) and [manage branches and sync](features.md#branches-and-sync) with the local Git installation. These are manual actions in the native client. The HTTP Git review endpoint only reads repository data. Opening a review runs no Git hooks. Explicit actions can run repository hooks, filters, SSH and credential helpers under the Mac account. Use trusted repositories and check the displayed push destination. Git credentials belong in local Git helpers or the SSH agent. The Blood server does not handle Git authentication or expose branch, fetch, pull or push commands.

Without machine access, a Participant can submit a request in a session for someone with machine access to review. Everyone who can read that session can see prompts, messages and the assistant’s replies. Raw tool results and project browser access require machine access. Treat files, widget code, messages and generated responses as untrusted input. A model may include sensitive material in a reply.

The local owner can save project files in the Mac editor. Linked Mac windows show read-only project tabs, even for an owner. The server independently allows **any account with machine access and Participant or higher on an active item** to call `save-file` directly. A Viewer with machine access or an Admin without it cannot do so. The request must include the exact current project folder and the preview's `editToken` for an eligible writable text file. Replacements must be UTF-8 up to 512 KiB. Direct saves bypass agent tool approval.

Plans are shared documents. A participant can revise a plan, so read the exact version shown at approval. **Approve and implement** requires machine access and permission to participate in the session. The server checks the version again before sending it to the configured model. Review individual tool requests separately. Local checks can flag suspicious commands and withhold recognised credentials from results, but cannot reliably interpret arbitrary shell scripts.

### Reviewing Git changes

The Changes panel shows the first 2,000 paths and compares files up to 256 KiB per side. Larger patches have **Next page** and **Previous page** controls. If the file changes between pages, refresh the review. A shallow checkout can still show working changes. History stops when Bloodwaffle cannot compare a commit to its parent.

Git reviews run on two background workers. The server holds up to eight reviews, with three per device, for one minute. API clients should poll a `202` response by repeating `changes` with the same item ID and the returned `pending` value as `token`. A `409` means the review needs to be restarted. Continue a patch when `patchTruncated` is true by sending `nextOffset` as `after` and `patchCursor` as `cursor` with the original file selection. The separate `truncated` field applies to the path list.

## Compose and remote access

The supplied Compose file keeps the home and workspace volumes across restarts. The service runs as UID 1000 with no added capabilities. To work on an existing repository, replace `workspace:/workspace` in your local Compose configuration with a bind mount such as `/absolute/path/to/repo:/workspace`. Make sure the service user can write the intended files. Mounting a folder lets the agent modify the host's copy. Keep credentials, the Docker socket and unrelated home directories out of the mount.

Keep the HTTP listener private. For access from another device, place an HTTPS reverse proxy on a trusted network in front of it. Preserve the original `Host` and `Origin` headers. Forward the whole site, including `/api`, without caching. Choose a dedicated hostname, allow request bodies of at least 6 MiB and protect the proxy with your normal access controls. Set the exact lowercase host with optional nonstandard port.

On loopback, use `127.0.0.1:PORT` or `localhost:PORT` with the matching HTTP origin. For a public host the origin must match `https://HOST`, including a configured port. CLI and native clients can omit `Origin`. An empty, repeated or malformed origin is refused. Send one `Content-Type: application/json` header, optionally with `charset=utf-8`.

The HTTP parser accepts up to 6 MiB (6,291,456 bytes) of request body for application validation. Invalid JSON at that size returns HTTP 400. A declared body one byte larger returns HTTP 413 before the workspace handles the request. Individual commands and attachments have their own smaller limits.

```sh
bloodwaffle server --public-host workspace.example.org --no-login-link
bloodwaffle login --public-host workspace.example.org
```

Run the second command in a different terminal. In Compose, append `--public-host` and the hostname to the existing container command, keeping `--host 0.0.0.0 --no-login-link --folder /workspace` and the loopback port mapping. Use `docker compose exec bloodwaffle bloodwaffle login --public-host workspace.example.org`. Binding to all interfaces on a host without isolation exposes cleartext HTTP. The host check is an additional application check and cannot replace transport protection.

## Private operational events

Start the server with `--operational-events` to keep local diagnostics. The default is off. Only the server’s operating system account should have access to `operations.json` in the private data directory. The server writes the file with mode `0600` and exposes no web or native endpoint for it. To inspect the newest entries on the host, use the data directory you supplied to `--dir` or the default shown here.

```sh
jq '.[-10:]' "$HOME/.bloodwaffle/operations.json"
```

The JSON array is in recording order. Each entry has a Unix timestamp in milliseconds (`time`), a local person ID (`actor`, or 0 for the server), an `operation`, an `outcome` and numeric IDs (`target` and `subject`, or 0 when unused). A grant targets an item and identifies the person or group as its subject. A device revocation targets a login or link ID. No prompt, command, file content, path, credential, link token or person name is included.

The server records successful startup, failed port binding and failed workspace loads, access and coding policy changes, sign-ins, sign-outs, links, request and plan approvals, tool decisions and snapshot failures. A tool decision records permission only. Inspect the session to determine whether the tool ran. An access change marked `committed` completed its ordered save. A `failed` save leaves the previous snapshot in place. A `sync-pending` change is visible, and `sync` with outcome `confirmed` means the same snapshot passed a subsequent sync check.

The file retains the latest 256 records across restarts, bounded to 64 KiB. Disabling the option leaves the file in place. Remove it with the server stopped to discard the records. The server skips unreadable, malformed or oversized logs. These best-effort diagnostics can have gaps after a crash or storage fault. They provide no tamper protection, are separate from site backups and never leave the host through the server.

### Mac launch diagnostics

For a single launch, quit the app and run the installed executable from Terminal with diagnostics enabled.

```sh
BLOODWAFFLE_OPERATIONAL_EVENTS=1 /Applications/Bloodwaffle.app/Contents/MacOS/Bloodwaffle
jq '.[-10:]' "$HOME/.bloodwaffle-logs/native-startup.json"
```

The launcher records a timestamp in milliseconds, a fixed stage and, when available, the bundled server’s exit status or signal number. `site-unavailable` means the data directory failed the private directory check after the server exited. For `server-exited`, look for `listen-failed` or a failed workspace load in the server’s `operations.json`. This option enables server events only for a newly started server. Attaching leaves the running server’s options unchanged. The launcher discards both server output streams and records no process arguments or sign-in links.

The separate owner-only file in `~/.bloodwaffle-logs` remains available even if the workspace cannot open. It holds up to 32 entries across sites and launches, capped at 16 KiB. An unsafe or unreadable log is skipped. Quit the app and remove the file to clear it. A normal launch leaves existing records in place.

## Storage and recovery

Send retries use a request ID scoped to the account. Bloodwaffle keeps the most recent 256 accepted IDs per account for up to 24 hours across restarts. Earlier receipts expire when either limit is reached. The server rechecks current access on a retry. If the receipt has expired or a backup was restored, check the transcript before sending again. Reusing an ID outside that window can create a second message or run.

Each durable save replaces the complete `site.json` atomically. Document edits and widget updates keep a rollback copy of the affected item. Consecutive saves to the same item on an idle site can reuse the unchanged JSON around it. The server keeps this cache for one item and only builds it for snapshots between 128 KiB and 32 MiB. A different site revision invalidates it. Allow disk space and write time for a complete snapshot even on a small edit.

If a save fails before the rename, the previous snapshot remains in place. If **Waiting for disk sync** appears, the new snapshot is already visible and its access changes apply immediately. The server cannot yet confirm that the rename will survive a crash. It pauses further changes, checks the visible snapshot against memory and retries the directory sync. Stop and terminal close remain available. Do not repeat the action. Refresh and check the item or transcript when the warning clears.

If the warning persists, check the storage device, permissions and available space. The server leaves a missing, unreadable or divergent snapshot untouched. Keep a protected copy of the data directory before investigating. A sign-in link may already have been used. Issue a new one after recovery. An interrupted tool or prompt is never replayed automatically.

The Mac app checks the selected folder and the server’s opaque `root` from the file listing for each project transfer. Downloads and uploads create new files only. A document attachment includes the version you selected. The server checks its current visibility and version again when it prepares the prompt.

When the Mac client starts a prompt, it supplies the model catalogue revision, effective model, thinking level and project folder it displayed. A changed destination requires another review. The server also checks the active turn identifier on steering, follow-ups, approvals and Stop. Retrying an unchanged submission after a lost response keeps the original request ID.

The browser and Mac app ask for changed rows between polls. The server remembers the last 64 row changes in memory and checks current access before returning each item. It sends a replacement tree after a restart, a permission change or a missed change outside that window. Clients that omit the `delta` or `native-delta` option still receive complete rows.

When a client supplies the selected document’s version, the server can mark its content unchanged while still returning presence and sidebar updates. Reuse requires the same server instance, viewer, access level, item, version and transcript cursor. A mismatch requests a fresh projection. The Mac app renders Markdown locally and skips document HTML. Older clients that omit the version continue receiving the full document.

For repeatable measurements of workspace size, save costs and interactive latency, see the [storage benchmark](storage-benchmark.md).

The browser pauses state polling in a hidden tab. The Mac app polls an inactive or covered window every six seconds. Failed state reads back off to at most 15 seconds. Returning to a visible window or tab refreshes the state immediately. Terminal output continues to drain in the background, with slower polling when the shell is idle. After 20 minutes without foreground activity or new input, the server closes the shell. Background drainage and duplicate replies do not renew that deadline.

Temporary backpressure keeps only unwritten terminal input queued. A hard write failure closes the handle and reports an error. Some bytes may already have reached the shell. Check the command's effects before entering it again. Closing a terminal ends jobs still in its session, even after the interactive shell exits. A job that deliberately starts its own session can outlive the terminal.

### Back up and restore

Run `bloodwaffle backup` while the server is running or stopped. It prints the path to a private snapshot of the last committed `site.json` in the data directory. Pass the same `--dir` as the server. A live backup excludes partial replies, open terminals and other in-memory state. It includes attachments, private model history, project paths, grants and hashed sign-in credentials. Keep a protected copy off the host. Manual backups remain until you remove them.

Restore only trusted snapshots. Use a new directory under the same account with the original project paths. To try a restore while the original server is running, use another port and avoid writing to the same projects from both servers.

```sh
snapshot=$(bloodwaffle backup)
bloodwaffle restore --from "$snapshot" --dir "$HOME/bloodwaffle-restored"
bloodwaffle server --dir "$HOME/bloodwaffle-restored" --port 8799
```

Restore refuses existing directories. It preserves people, spaces and grants, clears logins, pending links and send receipts, and issues a fresh owner link on normal startup. Turns in progress appear as interrupted. Inspect the project before continuing because commands or writes may already have completed.

Back up `models.json`, `providers.json`, environment secrets and project folders separately. For a consistent copy across files, stop the server with `bloodwaffle stop` and wait for exit, or run `docker compose stop`. Back up both Compose volumes. For an online site snapshot in Compose, run `docker compose exec bloodwaffle bloodwaffle backup` and copy the printed path out of the data volume. Leave runtime files such as `server.lock`, `server.json`, `login.json` and `stop` behind.

### Recover after an upgrade

On startup, if the current format adds fields to an existing site, Bloodwaffle first saves the original bytes in a private `pre-upgrade-<digest>.json` alongside `site.json`. This happens before expired links are removed or interrupted turns are reconciled. The same original always uses the same filename. A compatible restart or patch release with no format changes creates no extra copy. A failed backup or unsupported newer field stops startup with the original intact.

These copies are separate from rotating history. They contain private data and can include credentials in hashed form. Allow room for the original, backup and replacement. Keep an independent protected copy of the site, provider settings, secrets and project files before upgrading. Keep the matching earlier binary.

To recover, stop the upgraded server, wait for it to exit and keep its directory intact. Select the matching pre-upgrade file and a **new** directory. Run the earlier release’s restore command under the same account. For example, replace the binary path and digest below with the actual values.

```sh
old="$HOME/releases/bloodwaffle-0.1.6/bloodwaffle"
snapshot="$HOME/.bloodwaffle/pre-upgrade-<digest>.json"
target="$HOME/bloodwaffle-recovered"
"$old" restore --from "$snapshot" --dir "$target"
"$old" server --dir "$target" --port 8799 --no-login-link
```

In another terminal run `"$HOME/releases/bloodwaffle-0.1.6/bloodwaffle" login --dir "$HOME/bloodwaffle-recovered"`. Check the workspace, grants, plans, attachments and interrupted turns. Restore clears logins, sign-in links, invitations and send receipts. No tool resumes automatically. Inspect the project separately for work already performed. Keep the earlier binary away from the upgraded directory.

Restore `models.json`, `providers.json` and environment secrets separately if needed, using versions compatible with the earlier server. Recheck project paths before enabling tools. Browser session drafts, Mac drafts and unsent attachments live on the client and are outside the site snapshot.

### Automatic retention

Before trimming, Bloodwaffle durably saves the complete site, including the latest change, in a private file. The three most recent automatic snapshots rotate through `history-0.json`, `history-1.json` and `history-2.json`. Check modification times for the newest one. Restore any of them with `--from`. These copies share the site's disk and can still contain removed text.

| Per item | Trim when either limit is exceeded | Keep up to |
| --- | --- | --- |
| Previous document or widget revisions | 50 or 8 MiB | 40 and 6 MiB, plus the current version |
| Session events | 1,000 or 8 MiB | 800 and 6 MiB |
| Private model messages | 512 or 16 MiB | 384 and 12 MiB |

Sizes count content bytes before JSON encoding, including images, tool arguments and private reasoning. The newest transcript event and outstanding requests are protected even if this exceeds a target. Model history drops entire exchanges up to the next user message so tool calls stay paired with results. An oversized exchange can leave the next prompt with no prior model context. The transcript has its own limits.

Trimming runs on edits, session messages and completed turns. A running job keeps its queue positions until the turn ends. Restoring or reading a large item leaves its history intact. If the snapshot fails, the edit or message fails without trimming. A finished turn keeps its full history and records the storage error. Allow room for the live site, the backup rotation and temporary files.

Each account can have 32 pending sign-in links, each item 32 pending invitations and each session 32 outstanding requests. Use, withdraw or resolve one to free capacity. The site accepts up to 4,096 items including archived items. Existing items stay accessible on larger sites.

### Interrupted turns

Each session records tool starts before dispatch and completed results before the next call. If the start cannot be saved, the tool does not run. When a turn is interrupted after tools start, **Recovery** lists the last 20 completed calls, a count of older calls and any unresolved operation. The next prompt includes the recovery note. Changes need confirmation, while ordinary inspection commands follow the workspace policy. No tool is automatically replayed.

Stopping a response before tools start does not trigger recovery. Bloodwaffle marks partial text as interrupted in the transcript and the model history, and discards incomplete tool calls. If verification was in progress, the last complete answer is retained.

The journal stores call names, identifiers and completion status. The site also holds the separate model conversation with tool arguments and results, plan state, file paths and content fingerprints. Only people with machine access and Participant rights in a session can view its detailed recovery, file change and verification entries. Back up the site before upgrading. Existing sites acquire the new fields when loaded.

## Project files and drafts

Uploads and new agent files are written and synced in the destination directory before appearing under their final name. This requires hard-link support. A competing file keeps its contents, and a symlink in the destination path is refused. If the server reports that the new file is visible but folder sync or cleanup failed, inspect the destination before taking any further action.

Agent writes and browser uploads create files with mode `0600`. In a group-writable parent directory they use `0660` when the new file belongs to the directory’s group. Set the setgid bit on shared directories where needed for group inheritance. Edits preserve existing file modes. Server data stays private. Shell commands and terminals inherit the restrictive `0077` umask because they can change directories.

The composer keeps drafts in memory by default. **Settings → Restore draft text in this tab** saves text and message mode in browser session storage. Attachments stay in memory. Browsers can restore tabs after a restart, so leave this off on shared devices. Signing out or turning the option off clears saved drafts.

## Changing the Compose port

Set `BLOODWAFFLE_PORT=18798` in the Compose project’s `.env` file and run `docker compose up -d --build`. Open `http://127.0.0.1:18798` using a fresh login link. Compose keeps the loopback mapping, listener and health check on the same port (default 8798). Changing only the published port can cause Host or Origin validation to reject requests. A shell value takes precedence over `.env`. The Compose smoke test reads its own server’s port and checks its loopback mapping before making any HTTP request.

Back up the site and workspace before upgrading. Recreate the service with the same Compose project name to reuse both volumes. Avoid `down -v` on a live deployment. The service restarts unless explicitly stopped. The disposable Compose test checks login, health and data preservation across container recreation.

### Standalone image

The image health check reads the listener from `bloodwaffle status` in the default data directory and requests only its loopback health endpoint. Use the same port for both sides of the mapping. The default is 8798. For a different port, pass the complete server command since arguments after the image replace its default command.

```sh
docker build -t bloodwaffle-local .
port=18798
docker run --name bloodwaffle-local --detach --init \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --publish "127.0.0.1:$port:$port" \
  --volume bloodwaffle-home:/home/waffle --volume bloodwaffle-project:/workspace \
  bloodwaffle-local server --host 0.0.0.0 --no-login-link --folder /workspace --port "$port"
docker exec bloodwaffle-local bloodwaffle status
```

`BLOODWAFFLE_PORT` is a Compose input. For a standalone container, use `--port` as shown. If you also move the site with `--dir /workspace-data`, provide a private writable data volume there and add `--health-cmd '/opt/bloodwaffle/image-health --dir /workspace-data'` before the image name. Pass the same directory to `status` and `login`.

### Mount a development project

The service account has UID 1000. Start with a dedicated checkout owned by that UID in the container. Group write access can allow new files, but the editor also checks ownership of existing files. On Linux, a separate checkout created as the matching user avoids changing permissions across a shared repository. Docker Desktop may translate ownership. Check from inside the container after configuring your mount.

```sh
docker compose run --rm --no-deps --entrypoint sh bloodwaffle -ec '
  id
  stat -c "%u:%g %a %n" /workspace
  file=$(mktemp /workspace/.write-check.XXXXXX)
  rm "$file"
  if [ -f README.md ]; then
    stat -c "%u:%g %a %n" README.md
    test "$(stat -c %u README.md)" = "$(id -u)" && test -w README.md
  fi
'
```

The runtime contains Git, Bash and search tools. Add the test tools your project needs in a derived image. For example, after building `bloodwaffle-local` above, save this as `Dockerfile.project`.

```dockerfile
FROM bloodwaffle-local
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pytest \
    && rm -rf /var/lib/apt/lists/*
USER waffle
```

Use a local `compose.override.yaml` to select this build and replace the workspace volume. The example CPU, memory and process limits are optional. Size them for your largest build and test run, including worker processes and the server.

```yaml
services:
  bloodwaffle:
    build:
      context: .
      dockerfile: Dockerfile.project
    volumes:
      - /absolute/path/to/checkout:/workspace
    cpus: "2.0"
    mem_limit: 2g
    pids_limit: 256
```

Run `docker compose config` to confirm the loopback mapping, user restrictions and intended mount. Then run `docker compose build`, check ownership as above and try `docker compose run --rm --no-deps --entrypoint python3 bloodwaffle -m pytest` before starting the service.

## TypeSafe System One

See [Ask Jev](jev.md) for the dedicated server credential, per-project setup, disclosure and local verification.
