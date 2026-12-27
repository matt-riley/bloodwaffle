# Inside Bloodwaffle

A space holds conversations, other spaces, Markdown documents and HTML widgets. A single conversation can have its own documents, widgets and access list. Share a child on its own to limit how much of a project a guest can see.

## Working together

<img src="participant.png" width="300" alt="A participant on a phone requests a file change and sees the approved response">

**Message** sends text to other people. **Request a run** queues a prompt for a person with machine access to review. **Ask agent** starts a model turn. Approving a request records the approval in the transcript. Use the menu beside the prompt for steering and follow-ups while a turn is running. A stop request cancels ongoing work but cannot undo completed commands.

The sidebar supports nested navigation, pins, archive and restore. Search results respect the caller’s access. Documents keep version history and check for concurrent edits when saving. A conflict opens a comparison and keeps your draft for manual merging. Presence identifies other people looking at the same item.

## Coding

The owner configures model defaults, thinking levels, instructions, project folders and coding tools. A space or session can inherit or override its parent’s settings. The service sends the chosen model a system prompt, the session’s model history and the currently enabled tool definitions.

When all four tools are off, the agent uses a brief chat prompt. Workspace instructions, trusted project context, attachments and previous messages still apply. File tools use project-relative paths by default. Shell output, project content and earlier messages can still contain absolute paths or other private information.

| Tool | Behavior |
| --- | --- |
| `read` | Read UTF-8 text, optionally by one-based line offset and line count |
| `edit` | Apply a batch of unique, non-overlapping replacements together, preserving line endings and file mode |
| `write` | Write an entire UTF-8 file and create missing parent directories |
| `bash` | Run a command in the selected project with a timeout, combined output and exit status |

All four tools are initially available to machine users. Enable confirmation before writes, edits and commands in **Coding tools**. Tool policy and machine access are checked again on the server. Bash and the interactive terminal run with the operating system user's authority. Review [access and sharing](hosting.md#access-and-sharing) before granting machine access.

Turning off confirmations leaves any outstanding request waiting for an explicit decision. Disabling the tool cancels the pending call. Wait for a run to finish or stop it before changing the project folder it uses. You can still change folders for unrelated sessions.

The Files panel supports previews, new uploads and downloads. Changes compares the worktree with HEAD and can display patches from the most recent 50 first-parent commits. Git review is read-only. The terminal uses a separate pseudo-terminal per connection, with handles bound to the signed-in person and item.

### Project context

The owner can explicitly enable **Load project instructions, skills and templates** for a folder. Only the configured folder is scanned. Choose this after reviewing its contents. A different folder needs its own decision.

- Instructions use the first matching file, starting with `AGENTS.override.md`, `AGENTS.md`, then the supported casing variants and `CLAUDE.md`.
- `.bloodwaffle/prompts/review.md` defines `/review`. Templates accept `$1`, `$2`, `$@` and `$ARGUMENTS`. Expansion treats the arguments as text.
- `.bloodwaffle/skills/check/SKILL.md` or `.agents/skills/check/SKILL.md` defines `@check`. Include a front matter `description` and optionally `name`. Use `disable-model-invocation: true` to omit a skill from automatic suggestions to the model. An explicit mention includes the skill text.
- Use `@` in the composer to find a document you can read. Attach at most eight items totaling 4 MiB per prompt. Each text attachment is limited to 256 KiB. The client also accepts PNG, JPEG, GIF and WebP.

## Widgets

Add a widget from a space or session menu. The built-in checklist is a starting point. Inline scripts run in a sandboxed frame and use the `window.bloodwaffle` bridge. Everyone with Viewer access can update shared state. A Participant can edit the code, so only enter data you trust the authors with.

```html
<button id="count">Count</button>
<script>
  const button = document.querySelector("#count");
  bloodwaffle.state.watch((data) => {
    button.textContent = "Count " + (data.count || 0);
  });
  button.onclick = () => bloodwaffle.state.change((draft) => {
    draft.count = (draft.count || 0) + 1;
  });
</script>
```

The bridge also provides `state.get()`, `presence.set(value)`, `presence.watch(callback)`, `send(value)` and `download(blob, name)`. State is a versioned JSON object of at most 256 KiB. Presence is transient. Sending to a session and saving a file require user confirmation.

## Source map and limits

| Area | Source |
| --- | --- |
| CLI, HTTP routes and persistence | `src/main.blood`, `server.blood`, `storage.blood` |
| Roles, invitations and filtered views | `src/model.blood`, `auth.blood`, `views.blood` |
| Agent loop and context | `src/workers.blood`, `project.blood`, `messages.blood` |
| Provider formats and streaming | `src/providers.blood`, `stream.blood`, `responses.blood`, `anthropic.blood` |
| Tools, files, terminal and Git | `src/tools.blood`, `commands.blood`, `files.blood`, `terminal.blood`, `changes.blood` |
| Native adapters | `src/host.c` for OS functions, `src/transport.c` for libcurl |
| Browser and desktop | `web/` for the embedded client, `mac/main.blood` for lifecycle and `mac/Window.m` for AppKit and WebKit |

This version uses one process, atomic JSON snapshots and revision-based polling. It is intended for a small trusted installation. An installation can run 12 concurrent agent turns and 16 terminals. A turn stops after one hour or 80 requests. The selected provider may impose smaller limits. Large histories and attachments increase memory, disk and request sizes.

Built-ins ship with the application. There is no third-party plugin runtime, external session importer, hosted account service, remote execution fleet or provider OAuth flow. Providers use the configured API or a local endpoint. The Mac app wraps the same client and server, with native window and file handling.
