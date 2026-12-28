# Hosting Bloodwaffle

Start with a dedicated operating system account or the supplied Compose service. Use one server process per data directory and keep that directory outside the project. Only use a project you are comfortable letting the agent change.

## Start and sign in

The standalone server listens on `127.0.0.1:8798`. The first `--folder` and `--owner` values initialize the workspace. For an existing space use **… → Settings** to change its folder. A fresh data directory defaults to `~/.bloodwaffle` and must be owned by the server user with permissions `0700`.

```sh
bloodwaffle server --folder "$HOME/project" --no-login-link
```

In another terminal use `bloodwaffle login`. Keep the resulting link private. It signs in as owner, works once and expires after 15 minutes. Issuing another owner link replaces the previous one. The server consumes the credential from the URL fragment. Use `--no-login-link` when a supervisor collects stdout.

The browser keeps a 30-day bearer credential in local storage. Under **Settings → Devices and links**, pair an additional device with a one-use 15-minute link, check sessions, revoke a device or sign out everywhere. If the owner has lost browser access, issue a fresh link on the host.

For the Mac app, `BLOODWAFFLE_DIR`, `BLOODWAFFLE_FOLDER` and `BLOODWAFFLE_PORT` override the defaults for a local launch. Native windows share one in-memory sign-in. A running command-line server with the same data directory is reused. A Finder launch may have a different environment from your shell.

## Native Mac recovery

The Mac app stores navigation details, project folders and relative filenames in `native-workspace-v1.json` under the private data directory (`~/.bloodwaffle` by default). Automatic restoration opens up to 24 windows, matching the server’s presence limit.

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

Operators can instead place `models.json` in the data directory. The application reads it separately from settings saved by either client and leaves it untouched.

```json
{
  "defaultModel": "lab/coder",
  "providers": {
    "lab": {
      "api": "openai-completions",
      "baseUrl": "http://127.0.0.1:1234/v1",
      "apiKey": "",
      "models": [{ "id": "coder" }]
    }
  }
}
```

Use distinct provider names in the two files. On macOS choose **Settings → Providers → Reload models** after editing the file. In the browser open the model picker. A malformed configuration or missing key variable stops model selection. The owner can still remove a provider from Settings.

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
3. Enable only `write` and **Ask before writes, edits and commands**. In a new session ask “Use the write tool to create hello.txt with the exact text WAFFLE_OK.” Check the path and contents before approving, then verify the file.

This is a connectivity and tool check. Small models can skip tools, give an incorrect path or claim success in prose. Bloodwaffle executes structured tool calls only. Check the transcript and the actual changes. Use a larger tool-capable model and a higher output limit for substantial coding work.

## Access and sharing

Open **Share** on the narrowest item needed. Invitations are single-use for 24 hours. Anyone with the link can redeem it. Send it privately and withdraw unused invitations. An existing signed-in recipient can add the shared item to their account. The owner can manage people, groups and machine access in **Settings → People and groups**.

| Access | Abilities |
| --- | --- |
| Viewer | Read visible items and history, search, pin, interact with shared widget state |
| Participant | Also create sessions, send messages, request agent runs, edit documents and widget HTML |
| Editor | Also create spaces, documents and widgets, rename and archive or restore items |
| Admin | Also invite people, manage access, make items private and retain access below them |
| Owner | Manage groups, block accounts, grant machine access, select project folders and configure tools and providers |

Personal and group grants descend through the tree. A personal **None** can remove inherited access. A group **None** stops that group’s inherited grant. **Inherit** removes the explicit entry. Marking an item private stops ordinary inherited grants. An ancestor's Admin rights still apply. Editors receive Admin on items they create. A blocked account loses machine access and its active logins.

Only the owner can browse the full directory. An item Admin can manage the people who have access and any person or group with an explicit role on that item, including **None**. Use an invitation link to bring someone new into an item.

**Upgrading from v0.1.2 or earlier** — Earlier versions could give an inherited Admin a personal Admin role when they made an item private. Changing privacy now leaves roles alone. Existing grants have no record of how they were created. As owner, review **Share → Access** on items that were ever private, including ones made public again. Confirm each personal **Admin** entry with the team and choose **Inherit** for anyone who should rely solely on a group or parent role.

**Machine access is a separate, account-wide grant.** With Participant or higher on an active item, it enables agent runs, approvals, files, Git review and terminal access. The terminal and Bash can reach anything the service account can reach, including outside the project and stored credentials. Tool switches and confirmation prompts control the coding agent only. The filtered shell environment reduces accidental exposure. It does not isolate people from each other at OS level. Use separate installations for separate trust boundaries.

The Mac owner can [stage, unstage and commit](features.md#git-review-and-commits) and [manage branches and sync](features.md#branches-and-sync) with the local Git installation. These are manual actions in the native client. The HTTP Git review endpoint only reads repository data. Opening a review runs no Git hooks. Explicit actions can run repository hooks, filters, SSH and credential helpers under the Mac account. Use trusted repositories and check the displayed push destination. Git credentials belong in local Git helpers or the SSH agent. The Blood server does not handle Git authentication or expose branch, fetch, pull or push commands.

Without machine access, a Participant can submit a request in a session for someone with machine access to review. Everyone who can read that session can see prompts, messages and the assistant’s replies. Raw tool results and project browser access require machine access. With machine access and Participant rights, people can save project files directly from the Mac editor. These manual edits bypass agent tool prompts. Treat files, widget code, messages and generated responses as untrusted input. A model may include sensitive material in a reply.

Plans are shared documents. A participant can revise a plan, so read the exact version shown at approval. **Approve and implement** requires machine access and permission to participate in the session. The server checks the version again before sending it to the configured model. Review individual tool requests separately. Local checks can flag suspicious commands and withhold recognised credentials from results, but cannot reliably interpret arbitrary shell scripts.

## Compose and remote access

The supplied Compose file keeps the home and workspace volumes across restarts. The service runs as UID 1000 with no added capabilities. To work on an existing repository, replace `workspace:/workspace` in your local Compose configuration with a bind mount such as `/absolute/path/to/repo:/workspace`. Make sure the service user can write the intended files. Mounting a folder lets the agent modify the host's copy. Keep credentials, the Docker socket and unrelated home directories out of the mount.

Keep the HTTP listener private. For access from another device, place an HTTPS reverse proxy on a trusted network in front of it. Preserve the original `Host` and `Origin` headers. Forward the whole site, including `/api`, without caching. Choose a dedicated hostname, allow request bodies of at least 6 MiB and protect the proxy with your normal access controls. Set the exact lowercase host with optional nonstandard port.

```sh
bloodwaffle server --public-host workspace.example.org --no-login-link
bloodwaffle login --public-host workspace.example.org
```

Run the second command in a different terminal. In Compose, append `--public-host` and the hostname to the existing container command, keeping `--host 0.0.0.0 --no-login-link --folder /workspace` and the loopback port mapping. Use `docker compose exec bloodwaffle bloodwaffle login --public-host workspace.example.org`. Binding to all interfaces on a host without isolation exposes cleartext HTTP. The host check is an additional application check and cannot replace transport protection.

## Storage and recovery

Stop the server before taking a consistent copy. Use `bloodwaffle stop` and wait for exit, or `docker compose stop`. Keep `site.json`, `models.json` and `providers.json` if present, plus the project directories. Back up both volumes when using Compose. The site includes message history, attachments, document revisions, grants and hashed login tokens. Protect backups like the server account itself.

Restore to a private directory under the same user with the same project paths. Leave runtime files such as `server.lock`, `server.json`, `login.json` and `stop` behind. Start the server and issue a fresh owner link. An interrupted turn is recorded in the session. Inspect the project before resuming because writes and commands may already have completed.

Each session records tool starts before dispatch and completed results before the next call. If the start cannot be saved, the tool does not run. After interruption, **Recovery** lists the last 20 completed calls, a count of older calls and any unresolved operation. The next prompt includes a recovery note and changes require confirmation during that turn. Nothing is automatically retried.

The journal stores call names, identifiers and completion status. The site also holds the separate model conversation with tool arguments and results, plan state, file paths and content fingerprints. Only people with machine access and Participant rights in a session can view its detailed recovery, file change and verification entries. Back up the site before upgrading. Existing sites acquire the new fields when loaded.
