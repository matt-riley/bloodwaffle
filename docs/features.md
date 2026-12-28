# Inside Bloodwaffle

A space holds conversations, other spaces, Markdown documents and HTML widgets. A single conversation can have its own documents, widgets and access list. Share a child on its own to limit how much of a project a guest can see.

## Working together

<img src="participant.png" width="300" alt="A participant on a phone requests a file change and sees the approved response">

Choose **Message people** to chat with your team. In a session, participants without machine access can open the **Message** menu and choose **Request a run**. A person with machine access reviews the prompt before the agent runs. The session records their approval.

Press `⌘K` or `Ctrl+K` to search the spaces, sessions, messages and documents you can access. Use the arrow keys to select a result, Enter to open it or Escape to return to your draft. The sidebar lets you pin, archive and restore items.

Documents keep a version history. If someone changes a document while you’re editing, saving opens a comparison and keeps your draft so you can merge the changes.

## Coding

With a model configured and machine access, choose **Explore code**, **Review changes** or **Find tests** to draft a prompt. Edit it before sending. Use the paperclip to attach files or switch to a team message. During a run, open the menu beside the prompt to steer the agent or queue a follow-up. Stopping a run leaves completed changes in place.

**Steer agent** lets a running command finish, skips any tools in the batch that have yet to start (including calls awaiting approval) and sends your instructions on the next model request. **Queue follow-up** waits for a reply with no further tool calls. Steering takes priority. On a trusted project, steering and follow-ups expand templates and explicitly named skills at delivery. The transcript keeps what you typed. If trust is off when a message is sent, the model receives the literal text.

Queued messages are saved immediately. **Sent** means the provider completed a reply. **Unsent** means the message never left the queue, for example after a stop, error, restart, loss of access or turn limit. **Delivery unconfirmed** means a request may have reached the provider. Check the session before retrying. Neither status causes an automatic retry. With machine access, choose **Edit and resend** on your message to restore it to an empty composer, review the text and press **Send**.

The owner configures model defaults, thinking levels, instructions, project folders and coding tools. A space or session can inherit or override its parent’s settings. The service sends the chosen model a system prompt, the session’s model history and the currently enabled tool definitions.

When all four tool settings are off, the agent uses a brief chat prompt. Workspace instructions, trusted project context, attachments and previous messages still apply. File tools use project-relative paths by default. Shell output, project content and earlier messages can still contain absolute paths or other private information.

| Tool | Behavior |
| --- | --- |
| `read` | Read UTF-8 text, optionally by one-based line offset and line count |
| `repo_map` | List the tree, languages and package script names. Use `depth` or `path` to narrow the map |
| `code_search` | Find literal text or a regular expression. Supports whole words, case sensitivity, numbered context and a cursor |
| `file_outline` | List imports and likely declarations in source order |
| `find_definition` | Look up a symbol. Add `fromFile` to prioritise an imported definition |
| `find_references` | Find likely uses or importers by symbol, file or both |
| `edit` | Apply a batch of unique, non-overlapping replacements together, preserving line endings and file mode |
| `write` | Write an entire UTF-8 file and create missing parent directories |
| `bash` | Run a command in the selected project with a timeout, combined output and exit status |

All four settings are initially on for machine users. **Read files and search code** controls `read` and all five navigation tools. Enable confirmation before writes, edits and commands in **Coding tools**. The server rechecks tool policy and machine access. Bash and the interactive terminal run with the operating system user's authority. Review [access and sharing](hosting.md#access-and-sharing) before granting machine access.

Turning off confirmations leaves any outstanding request waiting for an explicit decision. Disabling the tool cancels the pending call. Wait for a run to finish or stop it before changing the project folder it uses. You can still change folders for unrelated sessions.

The Files panel supports previews, new uploads and downloads. If the owner changes the project folder or the server restarts, reopen Files and choose the item again. API clients must return the listing’s opaque `root` value on uploads, downloads and each path attachment. Changes compares the worktree with HEAD and can display patches from the most recent 50 first-parent commits. Git review is read-only. A terminal belongs to the login, tab and item that opened it. Closing the panel, opening Files or navigating away hides the shell. Reopen Terminal on the same item to return to it. Hidden shells expire after 20 minutes without input. Choose **End terminal** before moving the project to another folder. Ending the terminal closes its shell and jobs in the same operating system session. Programs that deliberately detach into a new session manage their own lifetime.

### Plan before coding

Choose **Plan** or send `/plan Add an export command`. The session allows only the owner's enabled read and search tools. This applies to follow-ups and survives restarts. A participant can request a plan. Approving that request starts the same read-only process.

![A read-only planning session with Review plan and Exit plan actions](planning.png)

1. Use **Review plan** to open the draft. It inherits the session's access and keeps document history. Participants can edit it. Ask ordinary questions in chat without changing the draft. Choose **Revise plan** or send `/plan` followed by the requested changes to ask the agent for a new version. The action uses the version you selected. A concurrent edit or a reply without verification steps leaves the proposal in chat. Steering a pending revision switches to discussion. Choose **Revise plan** again to update the draft.
2. Include a `## Verification` section with concrete checks. A heading inside a code example does not count. Review the entire draft, including any changes made by other people.
3. A person with machine access and permission to run the session can select **Approve v… and implement**. Confirm the displayed text. The server rejects a stale version, a different document or a changed project folder. Implementation uses the approved text and the current owner settings.

`/plan` returns to the current planning session. `/plan edit` and `/plan approve` open the document for review. Approval always requires the versioned action. **Exit plan** or `/plan exit` leaves the draft in place without implementing it.

### Search without a shell

Ask “Where is the input validated, and which files call that function?” The agent can search and follow imports without running project code. Navigation is lexical and works on incomplete files. TypeScript, JavaScript, Rust, Go, Lua and Blood have language-specific handling. Re-exports, aliases, dynamic dispatch and generated code can lead to missing or extra results. Check the source before editing.

The catalog honours local `.gitignore`, `.ignore` and Git exclude rules. It skips symlinks, private application data, known credential paths and common dependency directories. An ignore rule limits discovery. It does not prevent an explicit file read. Scans are bounded to 4,096 files, 1 MiB per text file and 16 MiB of text per pass. Narrow a partial result with `path`. If matching files change while paging, restart the search without its cursor.

Up to two project navigation tools scan in the background across the site. Additional searches wait for a slot. Stopping a turn discards its results, though the worker may finish reading files before it releases its slot. Read access and output limits are checked again before delivery.

### Review and file changes

Bloodwaffle checks agent calls locally. It rejects recognised credential paths, including paths in Git revisions, and dangerous operations such as raw disk writes, scheduling jobs and deleting a filesystem root. Destructive commands, remote writes, changes to automation or agent instructions and unfamiliar shell commands require an explicit decision. Inspect the reason and arguments before approving. The agent cannot approve its own call.

The server blocks writes containing recognised key formats. An assignment that might contain a credential prompts for review. Previews and tool results mask sensitive values with `[redacted]`. Decline the request if you cannot verify the intended change. The checks can miss secrets and cannot interpret every shell command. Keep secrets out of the project.

The agent must read an existing file before replacing or editing it. Bloodwaffle compares its content with the session's last observation and checks again before publishing a replacement. If another editor changes it, the agent must read it again. A partial or masked read permits targeted edits only. The agent cannot write a redaction placeholder. A replacement must preserve the file owner, group and permissions or the operation fails. New files use exclusive creation. This protection applies to the built-in file tools. Shell processes can write independently.

With read access, the next prompt can report changed files and Git HEAD movement. The session tracks up to 256 directly observed files and samples up to 512 project files at a Git root between successful turns. The notice names up to 12 changed paths. Reverted changes and files outside the sample may go unnoticed.

### Interrupted work and verification

After a restart, inspect **Recovery** in the session. It lists completed tools and any tool whose outcome is uncertain. The server does not replay the batch. Check the files and any remote side effects before approving another change. See [storage and recovery](hosting.md#storage-and-recovery).

After code edits, **Verification** lists relevant check commands and their exit results. Another code edit invalidates earlier checks. A passing syntax check only establishes that the command exited successfully. An unrelated command, a masked failure like `test-command || true` or a command launched in the background cannot establish a pass.

For unverified work the agent receives a private reminder to check the current changes or explain the gap. A changed file revision or a new failure can trigger another reminder, up to three per turn. Repeating an identical write does not renew a reminder. A successful test command with an explicit zero or skipped-only summary is marked **No tests ran**. When no supported summary reports a passing count, the report shows **test count unknown**. Both leave the edit unverified unless another check covers it. These extra model requests count toward the turn limit. The reminder never runs commands or enables Bash. If you steer during verification, the last complete answer appears before your new instruction. With read access, bounded before-and-after scans also detect source changes made while Bash ran. Documentation-only changes, reverted edits and ignored output normally need no reminder. The checks are heuristic, so review the diff and exercise important behaviour yourself.

Bloodwaffle saves the last complete answer before asking for verification. A completed replacement supersedes it. If the request fails, you stop the run or the server restarts, the session keeps that answer and flags the interrupted verification.

### Project context

The owner can explicitly enable **Load project instructions, skills and templates** for a folder. Only the configured folder is scanned. Choose this after reviewing its contents. A different folder needs its own decision.

- Instructions use the first non-empty file, starting with `AGENTS.override.md`, `AGENTS.md`, then the supported casing variants and `CLAUDE.md`. A higher-priority file that cannot be read as UTF-8 within 64 KiB stops the run and names the file. Fix it or remove it before retrying.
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
| Project navigation | `src/catalog.blood`, `scans.blood`, `search.blood`, `symbols.blood`, `imports.blood` |
| Planning and tool policy | `src/planning.blood`, `guardrail.blood`, `credentials.blood` |
| Change detection and recovery | `src/drift.blood`, `sampling.blood`, `recovery.blood` |
| Verification | `src/checks.blood`, `verification.blood` |
| Provider formats and streaming | `src/providers.blood`, `stream.blood`, `responses.blood`, `anthropic.blood` |
| Tools, files, terminal and Git | `src/tools.blood`, `commands.blood`, `files.blood`, `terminal.blood`, `changes.blood` |
| Native adapters | `src/host.c` for OS functions, `src/transport.c` for libcurl |
| Browser and desktop | `web/` for the embedded client, `mac/main.blood` for lifecycle and `mac/Window.m` for AppKit and WebKit |

This version uses one process, atomic JSON snapshots and revision-based polling. It is intended for a small trusted installation. An installation can run 12 concurrent agent turns and 16 terminals. A turn stops after one hour or 80 requests. The selected provider may impose smaller limits. Large histories and attachments increase memory, disk and request sizes.

Built-ins ship with the application. There is no third-party plugin runtime, external session importer, hosted account service, remote execution fleet or provider OAuth flow. Providers use the configured API or a local endpoint. The Mac app wraps the same client and server, with native window and file handling.
