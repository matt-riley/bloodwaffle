# Inside Bloodwaffle

A space holds conversations, other spaces, Markdown documents and HTML widgets. A single conversation can have its own documents, widgets and access list. Share a child on its own to limit how much of a project a guest can see.

## Working together

<img src="participant.png" width="300" alt="A participant on a phone requests a file change and sees the approved response">

Choose **Message people** to chat with your team. In a session, participants without machine access can open the **Message** menu and choose **Request a run**. A person with machine access reviews the prompt before the agent runs. The session records their approval.

Press `⌘K` or `Ctrl+K` to search the spaces, sessions, messages and documents you can access. Use the arrow keys to select a result, Enter to open it or Escape to return to your draft. The sidebar lets you pin, archive and restore items.

Documents keep a version history. If someone changes a document while you’re editing, saving opens a comparison and keeps your draft so you can merge the changes.

On Mac, choose **View → Conversation Text Size** to enlarge messages, code blocks and your prompt in the current window. Choose **Default** to return to the original size. New windows start at the default size. The project editor and terminal keep their own fonts.

## Coding

With a model configured and machine access, choose **Explore code**, **Review changes** or **Find tests** to draft a prompt. Edit it before sending. **Review changes** compares `HEAD` with your working tree without using Bash. The composer names the model that may receive the selected changes. You can also choose **Review changes · Read-only** from the menu beside the prompt (**Review · Inspect** on Mac). Each choice covers one prompt. The composer then stays in **Inspect** until you choose another mode. Use the paperclip to attach files or switch to a team message. During a run, open the menu beside the prompt to steer the agent or queue a follow-up. Stopping a run leaves completed changes in place.

**Steer agent** lets a running command finish, skips any tools in the batch that have yet to start (including calls awaiting approval) and sends your instructions on the next model request. **Queue follow-up** waits for a reply with no further tool calls. Steering takes priority. On a trusted project, steering and follow-ups expand templates and explicitly named skills at delivery. The transcript keeps what you typed. If trust is off when a message is sent, the model receives the literal text. A message that names a [built-in workflow](#built-in-workflows) still expands.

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
| `review_changes` | Only in a review you start. List uncommitted changes, then read one masked patch at a time. Private, ignored and linked paths are left out. Binary, non-UTF-8 and files over 256 KiB are reported as unavailable |
| `bash` | Run a command in the selected project with a timeout, combined output and exit status |

All four settings are initially on for machine users. **Read files and search code** controls `read` and all five navigation tools. Enable confirmation before writes, edits and commands in **Coding tools**. The server rechecks tool policy and machine access. Bash and the interactive terminal run with the operating system user's authority. Review [access and sharing](hosting.md#access-and-sharing) before granting machine access.

When a tool needs approval, reviewers see it in the session list and in **Inbox** on the web or **Awaiting approval** on Mac. Open the session to review the tool and the time left. Each decision expires after 30 minutes. Requests from teammates are counted separately.

### Repeat approvals for a local test

**Allow once** is the default. Save trust for the project folder first. To offer **Allow up to 3 starts**, the owner can select **Offer repeat approval for this test** on one reviewed command such as `node --test tests/item.test.mjs` in **Project checks**. Use kind **test** and leave the directory and path prefix blank. Use a single named `.test` or `.spec` file ending in `.js`, `.mjs` or `.cjs`. Reading and Bash must be enabled and **Review every write, edit and Bash command** must be off.

Only the person and device that started the coding turn can choose repeat approval. Each start needs a separate model request for the same command and timeout. The session shows who approved each start, the remaining uses and the time left. Any eligible operator can choose **Revoke** to prevent further starts. **Stop agent** ends the run. The grant ends after two repeats, ten minutes, new input, a change to the session’s effective policy, another human decision, loss of access, the end of the task or a restart. A timeout, signal or uncertain result also ends the grant.

A queued follow-up ends permission for future starts while preserving the result of a check already running. Changing settings in an unrelated project leaves the grant intact.

**Changed source and test code can run with the host account’s authority and have side effects.** The server checks the folder identity, Node executable and project controls before each start. A changed manifest or an unsupported project requires fresh review. The control scan supports up to 512 entries, 64 directories and 1 MiB of UTF-8 controls outside the root `.git` directory. Symlinks, credential paths and dependency directories such as `node_modules` rule out repeat approvals.

### Reviewing tools while working

While editing or reviewing Git changes, choose **Review waiting tool** in the browser or **Review in New Window** on the Mac. The browser keeps the editor and panel open. The Mac opens the waiting session in another window using the same account. Choose **Review…** there. Closing a preview leaves the decision pending.

For a consequential choice the project cannot settle, the agent can ask the runner up to three questions per coding or planning turn. Choose an option or enter your own answer, then choose **Answer**. **Skip** ends the turn with the question in chat. **Review later** keeps the question open and the draft in this window. A question expires after 30 minutes. Older clients receive questions in chat.

**Decline** refuses the proposed tool call. You can add a reason or suggest another approach. Answers and reasons accept up to 1 KiB of UTF-8 text. The model receives them as attributed human input in its private conversation history. Each proposed alternative goes through the usual tool checks. **Allow once** applies to the displayed call. Use the plan review action to approve implementation.

Turning off confirmations leaves any outstanding request waiting for an explicit decision. Disabling the tool cancels the pending call. Wait for a run to finish or stop it before changing the project folder it uses. You can still change folders for unrelated sessions.

On macOS, **Quick Open** (⌘P) and **Search project** (⇧⌘F) use the project file list available to people with machine access and Participant rights. They work without a model. The list respects .gitignore, .ignore and local Git exclusions, skips symlinks and common secret and dependency paths, and includes up to 4,096 files. Text search scans up to 16 MiB of saved UTF-8 source, up to 512 KiB per file, and shows the first match on each of up to 300 matching lines. Queries can contain up to 256 bytes on one line. The panel flags partial scans. Refresh after external changes to get current results.

Choose **Edit → Find** (⌘F) to search the focused document or file, including the active pane in a split editor. **Search project** uses ⇧⌘F and **Search Workspace** uses ⌘K.

The Mac project editor keeps one tab per path and shows up to two files side by side. Each tab retains its draft, selection, scroll position and undo history. Opening an existing tab preserves unsaved edits. If the matched line differs from the saved file, search asks you to save and refresh or use Quick Open. Back and Forward track the last 100 locations in open tabs, including switches between panes. Closing a tab removes its locations. Closing the editor clears the tab list and history. Both actions ask before discarding drafts.

Quit with the local project editor open to resume it automatically. The Mac app saves each local window’s selected space or session, tab order, split layout and divider ratio, focused file, cursor or selection, scroll position and both history stacks.

Closing a window reviews that window. Quitting reviews every open window. Check the window number and workspace on each prompt.

- For each unsaved document, widget or project file, choose **Save**, **Cancel** or **Discard**. Files with a recovery copy also offer **Keep Draft**, which leaves the file on disk unchanged.
- For unsent messages, choose **Cancel** or **Discard**. **Keep Drafts** is available when [conversation recovery](hosting.md#native-mac-recovery) has protected all drafts in that window and there are no attachments. Nothing is sent on quit.
- A conflict or cancellation stops the close. Completed saves remain in place. Discards wait until review finishes, including [the server decision](hosting.md#start-and-sign-in) when the app started the server. Choose **Keep Server Running**, **Cancel** or **Stop Server and Quit**.

The Mac app keeps a [local recovery copy](hosting.md#native-mac-recovery) for each edited file in each window. It updates on typing, paste, Vim edits, undo and redo. After a crash or restart, the app checks your access and project folder, then reads each file and its current edit permissions. **Recovered** marks unsaved text. New recovery copies also preserve the original text for three-way comparison after a restart.

The Mac app watches the folder open in Files, the selected preview and all open project tabs. It picks up agent writes, edits by external tools and files replaced by a rename. The editor also rechecks open files when the app regains focus or you press **⌘R**. A clean tab reloads in place. **Review Changes** compares the last acknowledged version with the latest file. If a file disappears or becomes unreadable, the open buffer stays available and saving is blocked.

For an edited tab, **Review Merge** shows the original, your draft and the current file with syntax highlighting. It combines independent line edits and identical edits in a preview. Large or ambiguous rewrites can appear as one block. Use the arrows to review each change or the unresolved count to jump between conflicts. **Keep Both** places your lines before the incoming lines. **Use Original** restores the original section. You can override an automatic choice and see the result before applying.

**Apply Merge** rechecks the file and updates the draft in one undoable step. **Cancel** leaves the editor unchanged. If the comparison is stale, use **Refresh Review**. Choices for unchanged sections carry over. Save with **⌘S** after checking the result. The server checks the file version again at save time. To resolve a conflict by hand, edit **Your draft** alongside **On disk**, then choose **Keep My Draft**. Use this option for older drafts without the original text.

Missing, oversized or binary files are skipped unless they have a draft. In that case the draft opens read-only with **Copy Draft**. Positions are clamped to the restored text and history entries for missing tabs are removed. Choosing **Skip** during restoration leaves the recovery files for the next launch. The layout file contains only navigation metadata. Undo history, login tokens and terminal sessions are excluded from both files.

In the browser, the Files panel supports previews, new uploads and downloads. If the owner changes the project folder or the server restarts, reopen Files and choose the item again. API clients must return the listing’s opaque `root` value on uploads, downloads and each path attachment. Changes compares the worktree with HEAD and can display patches from the most recent 50 first-parent commits. Git review is read-only. A terminal belongs to the login, tab and item that opened it. Closing the panel, opening Files or navigating away hides the shell. Reopen Terminal on the same item to return to it. Hidden shells expire after 20 minutes without input. Choose **End terminal** before moving the project to another folder. Ending the terminal closes its shell and jobs in the same operating system session. Programs that deliberately detach into a new session manage their own lifetime. The native Mac client can also edit existing project text files up to 512 KiB. It highlights source code, shares Vim motions with the document editor and checks for external changes before replacing a file.

### Git review and commits

After a run, choose **Review project changes** below the conversation. The comparison covers the current checkout, including earlier work and concurrent edits. **Last run** lists up to 16 paths that successful write or edit tools touched in this session’s most recent run. A listed file may have changed again or been reverted. Shell changes have no attribution here. The list can be incomplete, and changing the session’s project folder hides it. Check the actual patch before staging anything.

On the Mac, choose **Changes** (⇧⌘G) in a workspace or the project editor. It opens on the active file if that file changed. **Local changes** separates the staged patch (HEAD to Git’s index) from the unstaged patch (index to disk). These comparisons include pre-existing edits and changes from other tools. **Working tree vs. HEAD** shows the combined result. You can also inspect the most recent 50 first-parent commits. When **Live** appears, the local comparison updates as files change. Press **⌘R** to refresh manually.

If the project folder or linked Git directory moves or is replaced, live updates stop. Restore the original folder and press **⌘R**, or verify the new project location before reopening **Changes**.

- Choose **Stage File** on a saved file or deletion to stage the entire change. Staging replaces any previous staged version of that path. **Unstage File** restores the staged entry from HEAD and preserves the file on disk. It also works before the first commit. Save any editor drafts you want to include first.
- Type a message, choose **Review Commit** (⌘Return), and check the repository, branch and all staged files. **Commit** makes a local commit. **View commit** opens the resulting patch. Other edits stay on disk. The app checks the folder, branch, HEAD and index again before writing. If another Git client changes the staged version while you review, check the refreshed diff and retry with the retained message.
- Open the root of a Git worktree as your project. Linked worktrees are supported. The Mac owner needs machine access, permission to participate, an updated local server and a working `/usr/bin/git`. The app uses your Git identity by default. Choose **Set name and email for this commit only** to supply an author and committer without changing Git settings. Git runs without terminal prompts and honours configured signing, filters and hooks. Only use these actions in repositories you trust. Hooks can modify files or the final commit. Committing never pushes automatically.
- Previews are limited to 256 KiB per file version. The list shows up to 2,000 changes. A truncated list, an in-progress merge, rebase, revert or cherry-pick, or unmerged entries make the panel read-only. Staging is limited to regular files and deletions. The browser and the server’s Git review endpoint remain read-only.

### Branches and sync

Open **Changes** (⇧⌘G), choose **Local changes**, then choose **Branches & Sync** (⇧⌘B). Check the folder and choose **Inspect Local Repository** to run Git on this Mac for the current panel. Repository configuration can run local commands. Proceed only in a repository you trust. The top row shows the current checkout, upstream and ahead/behind counts against the local tracking branch. Press **⌘R** to reread local Git state. Local inspection, staging and commits disable Git transports, including automatic object downloads in partial clones.

- **New Branch** creates a branch at the current commit and switches to it, keeping staged and unstaged changes. Select a local branch to switch, rename or delete it. Deletion requires the branch to be merged into HEAD and pass Git’s normal merged-branch check. The current branch and branches open in other worktrees cannot be deleted. Renaming and deleting affect local branches only.
- **Add Remote** saves a name and a Git address in the repository. Use a simple remote name such as `origin` and an HTTPS URL, SSH address such as `git@host:team/project.git`, or absolute local path. The app warns before using unencrypted HTTP or `git://` transfers. Keep credentials out of the address. Git uses configured credential helpers or your SSH agent and runs without terminal prompts. Choose the remote to use from the menu.
- **Fetch** updates the selected remote’s tracking branches, including rewritten history. It leaves project files and local branches alone and does not prune stale refs. Select a fetched branch and choose **Check Out** to create a local tracking branch. **Set Upstream** connects the current local branch to the selected remote branch.
- **Pull** fetches the current branch’s upstream. Review the commits and confirm the fast-forward before files change. Cancelling keeps the fetched information. Save editor drafts in every window and commit tracked changes before switching or pulling. Git refuses to overwrite conflicting untracked or ignored files. Divergent branches need a separate merge or rebase.
- **Push** sends only the reviewed commit and its history to the displayed branch on the selected remote. Check the address and destination branch, particularly when the local branch and upstream have different names. **Publish** proposes the same branch name on a remote when no upstream is set. It sets tracking after a successful first push when the fetch and push addresses match. Separate push addresses get a warning and a local history preview. Git can advance the tracking branch on push even if the addresses point to different repositories. Fetch again to compare with the upstream. The app declines pushes to mirror remotes, multiple push URLs or remotes whose fetch settings may move local branches.

The app rechecks the project, checkout, relevant refs and destination before applying a review. After an external change or a rejected push, fetch and review again. Transfers use system Git, respect repository hooks and never request a force push, remote branch deletion, recursive submodule sync or an automatic stash.

Use **Cancel Git Operation** in Changes or **Cancel** in Branches & Sync to stop a running command. Git commands time out after two minutes. Cancelling leaves completed work in place. Check the refreshed history and staged files before retrying a commit. If a transfer stops, the remote may already have changed. The app refreshes local state without repeating the transfer. Choose **Fetch** and review the destination before retrying.

### Plan before coding

Choose **Plan** or send `/plan Add an export command`. The session allows only the owner's enabled read and search tools. This applies to follow-ups and survives restarts. A participant can request a plan. Approving that request starts the same read-only process.

![A read-only planning session with Review plan and Exit plan actions](planning.png)

1. Use **Review plan** to open the draft. It inherits the session's access and keeps document history. Participants can edit it. Ask ordinary questions in chat without changing the draft. Choose **Revise plan** or send `/plan` followed by the requested changes to ask the agent for a new version. The action uses the version you selected. A concurrent edit or a reply without verification steps leaves the proposal in chat. Steering a pending revision switches to discussion. Choose **Revise plan** again to update the draft.
2. Include a `## Verification` section with concrete checks. A heading inside a code example does not count. Review the entire draft, including any changes made by other people.
3. A person with machine access and permission to run the session can select **Approve v… and implement**. Confirm the displayed text. The server rejects a stale version, a different document or a changed project folder. Implementation uses the approved text and the current owner settings.

`/plan` returns to the current planning session. `/plan edit` and `/plan approve` open the document for review. Approval always requires the versioned action. **Exit plan** or `/plan exit` leaves the draft in place without implementing it.

### Search without a shell

Ask “Where is the input validated, and which files call that function?” The agent can search without running project code. Its outlines, definitions and references use lexical patterns. They can work on incomplete files and can miss or misidentify symbols.

JavaScript and TypeScript support limited import and re-export tracing. Rust has rules for `use`, Go for grouped imports and receivers, and Lua for module paths. Blood declarations such as `fn` and Python declarations such as `def` are recognised. C and C++ participate in the scan, but common function signatures and preprocessor directives can be missed. The scanner skips lines over 16 KiB. Check the source for aliases, dynamic calls or generated code. Try `code_search` for other languages, including Swift, or when navigation comes up empty.

The catalog honours local `.gitignore`, `.ignore` and Git exclude rules. It skips symlinks, private application data, known credential paths and common dependency directories. An ignore rule limits discovery. It does not prevent an explicit file read. Scans are bounded to 4,096 files, 1 MiB per text file and 16 MiB of text per pass. Narrow a partial result with `path`. If matching files change while paging, restart the search without its cursor.

Up to two project navigation tools scan in the background across the site. Additional searches wait for a slot. Stopping a turn discards its results, though the worker may finish reading files before it releases its slot. Read access and output limits are checked again before delivery.

### Review and file changes

Bloodwaffle checks agent calls locally. It rejects recognised credential paths, including paths in Git revisions, and dangerous operations such as raw disk writes, scheduling jobs and deleting a filesystem root. Destructive commands, remote writes, changes to automation or agent instructions and unfamiliar shell commands require an explicit decision. Inspect the reason and arguments before approving. The agent cannot approve its own call.

The server blocks writes containing recognised key formats. An assignment that might contain a credential prompts for review. Previews and tool results mask sensitive values with `[redacted]`. Decline the request if you cannot verify the intended change. The checks can miss secrets and cannot interpret every shell command. Keep secrets out of the project.

The agent must read an existing file before replacing or editing it. A whole-file write requires the complete, unmasked read of the current file in the model request that proposed the write. A read in the same response is too late. If context limits shorten or omit the result, the agent can read again or use targeted edits. Bloodwaffle checks for changes after approval and again before publication. A successful write or edit requires a fresh read before another whole-file replacement.

The agent cannot write a redaction placeholder. Both the editor and agent replace only regular, singly linked, owner-writable files owned by the server account. They refuse symbolic links and special mode bits, preserve the owner, group and ordinary permissions, and compare the file again before renaming. External writers can still race the final rename. If the server reports that a change is visible but the folder could not be synced, inspect the saved file before taking further action. New files use exclusive creation. Shell processes can write independently.

With read access, the next prompt can report changed files and Git HEAD movement. The session tracks up to 256 directly observed files and samples up to 512 project files at a Git root between successful turns. The notice names up to 12 changed paths. Reverted changes and files outside the sample may go unnoticed.

When a project or shell scan is incomplete, reviewers with machine access can see **Partial scan** even if no specific change could be identified. Repeated warnings are grouped together. A coverage warning alone never triggers an extra model request.

### Interrupted work and verification

After a restart, inspect **Recovery** in the session. It lists completed tools and any tool whose outcome is uncertain. The server does not replay the batch. Check the files and any remote side effects before approving another change. See [storage and recovery](hosting.md#storage-and-recovery).

After code edits, **Verification** lists relevant check commands and their exit results. Another code edit invalidates earlier checks. A passing syntax check only establishes that the command exited successfully. An unrelated command, a masked failure like `test-command || true` or a command launched in the background cannot establish a pass.

For unverified work the agent receives a private reminder to check the current changes or explain the gap. A changed file revision or a new failure can trigger another reminder, up to three per turn. Repeating an identical write does not renew a reminder. A successful test command with an explicit zero or skipped-only summary is marked **No tests ran**. When no supported summary reports a passing count, the report shows **test count unknown**. Both leave the edit unverified unless another check covers it. These extra model requests count toward the turn limit. The reminder never runs commands or enables Bash. If you steer during verification, the last complete answer appears before your new instruction. With read access, bounded before-and-after scans also detect source changes made while Bash ran. Documentation-only changes, reverted edits and ignored output normally need no reminder. The checks are heuristic, so review the diff and exercise important behaviour yourself.

Bloodwaffle saves the last complete answer before asking for verification. A completed replacement supersedes it. If the request fails, you stop the run or the server restarts, the session keeps that answer and flags the interrupted verification.

### Built-in workflows

Type `/` at the start of an agent prompt, or type `>` in Search, to choose a built-in workflow. They work in any folder, trusted or not. Choosing one drafts the command and sends nothing. Add your request after the name and edit it before sending.

| Command | What it asks for | Mode it selects |
| --- | --- | --- |
| `/review` | Defects in your current changes, with severity, evidence and anything left unreviewed | **Review · Read-only** |
| `/debug` | One confirmed cause, then the smallest fix and a regression case if you ask for a fix | Keeps your mode |
| `/test` | Behaviour tests with independent expected results and at least one failure | Keeps your mode |
| `/init` | Proposed project guidance that keeps your existing instructions | **Inspect** |

- A workflow is text added to your message. It grants no tool, and every command, edit and write still follows your settings and approvals. Without Bash, `/debug` says what it inspected and leaves reproduction open. `/init` proposes text in the chat unless you ask it to write the file.
- Built-in Review is always read-only, even if you change the mode afterwards. Typing `/review` yourself inspects without the change comparison. Choose it from a list, or choose **Review changes**, to include the comparison.
- If a trusted project defines a command with the same name, `/review` runs the project's command in the mode you chose. The built-in is then listed as `/builtin:review`. That name always means the built-in.
- The lists show **Built-in** or **Project** beside each command. If the command you chose changes before you send, your draft stays and you choose again. A queued command that would now run a different one is marked as unsent.
- Review findings start with **High**, **Medium** or **Low** and a file reference. Select the reference to open that line in the current file. The file can have changed since the review.

In coding mode, the agent is also told to compare its work with your request before finishing, and to list what remains separately from verified results. This adds 298 bytes to each coding request. It starts no review, plan or extra request.

### Project context

The owner can explicitly enable **Load project instructions, skills and templates** for a folder. Only the configured folder is scanned. Choose this after reviewing its contents. A different folder needs its own decision.

This setting only controls what the agent reads as project guidance. Agent Git commands still require review, including local queries such as `git status`. Project configuration can cause Git to run other programs. A shell or interactive terminal has the authority of the server account.

- Instructions use the first non-empty file, starting with `AGENTS.override.md`, `AGENTS.md`, then the supported casing variants and `CLAUDE.md`. A higher-priority file that cannot be read as UTF-8 within 64 KiB stops the run and names the file. Fix it or remove it before retrying.
- `.bloodwaffle/prompts/review.md` defines `/review`. Templates accept `$1`, `$2`, `$@` and `$ARGUMENTS`. Expansion treats the arguments as text.
- `.bloodwaffle/skills/check/SKILL.md` or `.agents/skills/check/SKILL.md` defines `@check`. Include a front matter `description` and optionally `name`. Use up to 120 ASCII letters, digits, dots, underscores or hyphens for identifiers, starting with a letter or digit. The model sees single-line descriptions of available skills. Use `disable-model-invocation: true` to keep a skill out of that catalogue.
- Up to 2 KiB of skill metadata, including names and paths, goes to the model in full. A larger list becomes a shortlist of at most 2 KiB with descriptions cut to 160 bytes. Exact skill names in your message come first, then words shared with a skill's name or description. Ties follow folder order, with `.bloodwaffle/skills` ahead of `.agents/skills`. The request says when the list is partial. Ranking is local, uses descriptions only and adds no provider request. The selection holds while tools run, then updates after steering, a new prompt, or a change to settings, trust or a listed skill.
- Discovery stops at 100 templates and skills combined. After the 100th entry it reads at most 100 more files to look for another. The model and both composers are told if more exist or the scan stopped there. Everything found stays in the composer list, whether or not it made the shortlist.
- The invocation flag accepts `true` or `false`, optionally quoted and followed by a comment such as `true # manual only`. Omit the flag or set it to `false` for catalogue access. Empty, unrecognised or repeated flags require manual invocation.
- Start the message with `@check` to include the skill body. A mention in prose or the name of an attached document stays text. Templates such as `/review plan @check` also accept skills from the model catalogue. Manual skills always require a leading command. Shared requests and approved plan drafts go through as reviewed.
- Queued commands expand at delivery if the folder is still trusted. The transcript identifies expansions to the sender and owner. Attachments are labelled as data in both coding and chat-only prompts. These labels help the model interpret text. Review what you attach and limit tools and machine access separately.
- The `/` and `@` lists label project entries. If the first word of a draft is one edit away from a template or skill, the composer offers that name. Your draft stays as typed until you choose it. Paths, quoted text and later words get no suggestion. An open list clears when you navigate or the project's settings change. Delivery checks the current files and trust again, and sends typed text unexpanded if the entry is gone. An entry you chose from a list must still match, or you choose it again.
- Use `@` in the composer to find a document you can read. Attach at most eight items totaling 4 MiB per prompt. Each text attachment is limited to 256 KiB. The client also accepts PNG, JPEG, GIF and WebP.

### When history no longer fits

Each request includes as much recent history as the model’s context window allows. Current instructions, tool definitions, the output allowance and complete tool results come first. If an earlier instruction from the current task no longer fits, Bloodwaffle adds one short block quoting it. The block uses at most 1,024 estimated tokens or 5% of the available input, whichever is smaller. It can take the place of older complete turns, but never shortens the latest tool results. If those fill the window, nothing is quoted for that request. It makes no extra model request, and the conversation stays unchanged. A session that fits sends the same request as before.

- **Sources.** The task’s first prompt or a reference to the approved plan version, delivered corrections and explicit constraints, and failed checks that have not passed since. An edit, a declined rerun or a run without a clear test result does not clear a failed check. Quotes are complete, name the message and account ID, and put the newest instruction first. Older ones are marked as historical.
- **Never quoted.** Queued, unsent or unconfirmed input, team messages, attachments, expanded templates and skills, private reasoning, generated reminders and anything from a person who has lost machine access.
- **Task boundaries.** A new plan, a different project folder, or a prompt that starts with a phrase such as “New task” or “Unrelated” begins a new task. A queued message does so once its delivery is confirmed. After a day without a reply the boundary is unclear, so nothing earlier is quoted. Sessions from older versions have no recorded sources until their next prompt.
- **Limits.** Steering counts as a correction. In other prompts, constraints and corrections are recognised by common English words such as “never”, “always”, “instead” or “actually”. Anything else is only counted as omitted. A session tracks 64 sources for each task. An unannounced change of topic within a day stays in the same task. Declined tool calls are not quoted.

Choose **Context shortened** beside the usage in the model menu to see what was included, did not fit, is no longer stored or was left out after an access change. On Mac it is under **Last request and usage**. **Open message** shows the original in the conversation. **Quote in draft** adds it to the end of your draft with its author and date. It never sends. A message removed by [history trimming](hosting.md) is reported as unavailable. Bloodwaffle does not recover it from a backup.

## Widgets

An Editor or Admin can create a widget inside a space or session. In the Mac app, select the parent and choose **New Widget → Shared Checklist** or **Custom HTML**. An Admin can turn on **Create privately**. Everyone with Viewer access can inspect source and update shared data. A Participant can edit the code, so only enter data you trust the authors with.

### Native checklist

SwiftUI recognizes the exact UTF-8 bytes of the built-in checklist in `web/widgets.js`. Even a whitespace change switches to source inspection. The Mac app never interprets HTML or runs widget scripts. Its controls can only add tasks and change checkboxes. They cannot send messages, request agent work, read credentials, pick paths or save files.

The Mac and browser clients share the same 256 KiB JSON object. Each task has a unique key, a name and a completion flag. When another client saves first, the app reapplies just your change to the newer list. It stops if the task disappeared or was renamed, your access changed, the source changed or the server restarted. The names above the list show who is viewing it. These come from live presence and expire after a disconnected client stops reporting.

**Source** and **History** show text, including for custom widgets. Use **Edit** (⌘E) to change the HTML with optional Vim motions. Review simultaneous edits side by side before saving. **Restore as New Revision** restores the code only. It keeps the latest shared data. If a custom widget left incompatible data, the native checklist refuses to overwrite it.

### Browser sandbox

Choose **Open web client** to run a custom widget. The Mac app requests a one-use sign-in for your account and the selected widget revision. If its source or your access changes before you sign in, reopen it from the Mac app. In the browser, inline scripts run in a sandboxed frame and use the `window.bloodwaffle` bridge.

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

Await each `state.change` before submitting more work. A frame accepts up to 16 pending changes. An identical update keeps the existing version, and a stale source or data version still conflicts. Downloads accept a Blob of up to 4 MiB and a proposed filename up to 4 KiB. The browser removes unsafe characters and displays the suggested filename before saving. Wait for the confirmation button to become available, then activate it once. Escape cancels the proposal.

## Source map and limits

One Blood server owns a site. Its [runtime](../src/workers.blood) holds live jobs, terminals and a [Site](../src/model.blood) value. The server saves the site to `site.json`. Both clients poll for changes and receive a view filtered by the current account.

- **Requests.** The [browser](../web/requests.js) and [Swift](../mac/Swift/Models/ReviewedRequests.swift) build [reviewed requests](request-contract.md) for `POST /api`. The [server](../src/server.blood) checks authority and current state. Accepted sends store a receipt with the message so a retry can recover a lost reply.
- **Journals.** The in-memory [row journal](../src/rows.blood) tracks changed IDs for incremental polling. Visibility changes invalidate it. The [turn journal](../src/recovery.blood) lives in the same snapshot as the conversation so restart can flag unfinished tools without replaying them. Project files have their own history outside the snapshot.
- **Git.** The [HTTP comparison](../src/changes.blood) is read-only. The local Mac owner uses [GitRepository](../mac/Swift/Services/GitRepository.swift) for index changes and commits. [GitSyncRepository](../mac/Swift/Services/GitSyncRepository.swift) inspects branches and remotes before [sync actions](../mac/Swift/Services/GitSyncActions.swift). These commands use the Mac account and its Git configuration.

| Area | Source |
| --- | --- |
| Startup, HTTP and authentication | [main](../src/main.blood), [server](../src/server.blood), [auth](../src/auth.blood) |
| Workspace state, directory and visibility | [model](../src/model.blood), [directory](../src/directory.blood), [views](../src/views.blood), [rows](../src/rows.blood) |
| Snapshots, content saves and host diagnostics | [storage](../src/storage.blood), [content_save](../src/content_save.blood), [operations](../src/operations.blood) |
| Send receipts, turns and recovery | [sends](../src/sends.blood), [workers](../src/workers.blood), [recovery](../src/recovery.blood) |
| Prompt context and planning | [project](../src/project.blood), [skills](../src/skills.blood), [messages](../src/messages.blood), [context](../src/context.blood), [continuity](../src/continuity.blood), [planning](../src/planning.blood) |
| Project navigation | [catalog](../src/catalog.blood), [scans](../src/scans.blood), [search](../src/search.blood), [symbols](../src/symbols.blood), [imports](../src/imports.blood) |
| Tool calls and policy | [tools](../src/tools.blood), [commands](../src/commands.blood), [guardrail](../src/guardrail.blood), [credentials](../src/credentials.blood) |
| Files, terminals and background project reviews | [files](../src/files.blood), [terminal](../src/terminal.blood), [reviews](../src/reviews.blood), [changes](../src/changes.blood), [agent review tool](../src/review_tool.blood) |
| Change detection and verification | [drift](../src/drift.blood), [sampling](../src/sampling.blood), [checks](../src/checks.blood), [verification](../src/verification.blood) |
| Model formats and streaming | [providers](../src/providers.blood), [stream](../src/stream.blood), [responses](../src/responses.blood), [anthropic](../src/anthropic.blood) |
| Native adapters | [OS functions](../src/host.c), [libcurl](../src/transport.c) |
| Browser | [Workspace](../web/app.js), [widget sandbox](../web/frame.html) |
| Desktop | [Launcher](../mac/main.blood), [app lifecycle](../mac/Swift/App/Application.swift), [workspace store](../mac/Swift/Stores/WorkspaceStore.swift), [HTTP client](../mac/Swift/Services/WorkspaceAPI.swift) |

This version uses one process, atomic JSON snapshots and revision-based polling. It is intended for a small trusted installation. An installation can run 12 concurrent agent turns and 16 terminals. A turn allows at most one active hour or 80 requests. The owner can tighten these ceilings and set a token threshold under [Run limits](hosting.md#run-limits). The selected provider may impose smaller limits. Large histories and attachments increase memory, disk and request sizes.

Built-ins ship with the application. There is no third-party plugin runtime, external session importer, hosted account service, remote execution fleet or provider OAuth flow. Providers use the configured API or a local endpoint. The SwiftUI Mac client talks to the same server. It supports native provider setup, agent defaults, coding tool permissions, conversations, [Markdown editing with optional Vim motions, version history and plan approval](mac-workspace.md#documents-and-plans), tool previews and approvals, collaborator requests, [Git review, staging and local commits](#git-review-and-commits), [branches and sync](#branches-and-sync), project browsing, code editing, image previews and a libghostty terminal. The Mac terminal uses the same server-managed pseudo-terminal and access checks as the browser. The browser client provides the remaining workspace features.
