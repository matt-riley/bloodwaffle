# Native Mac workspace

The native SwiftUI app shows the workspace tree, selected conversation and a collapsible details pane. Select a space and send a prompt or team message to create a session. Use **⇧⌘N** to name a session first. **⌘Return** sends, **⌘R** refreshes and **⌥⌘I** toggles details. By default unsent messages stay in memory per window and session. Turn on **Settings → Drafts → Restore conversation drafts on this Mac** to recover text and audience on this Mac. Review restored messages and reselect any planning action before sending. Attachments stay in memory. If the app closes, review the recovered text and reattach any missing files.

Open the selected item’s actions with **⇧⌘.** or right-click it. Choose **New Space** to create a child, optionally choosing a project folder as owner. You can rename, pin or archive items here. Pins are personal. Archiving hides a branch and stops its active turns. In **Archive**, restore the parent before an archived child.

Press **⌘K** to search the workspace. Use ↑ and ↓ and press Return to reveal a matching item or message. Press Escape to return to your draft. In **View**, **⌘[** goes back, **⌘]** goes forward, **⌘0** opens Home and **⌃⌘S** toggles the sidebar. Each window has its own history. In the file editor, Back and Forward move between file locations.

Blood starts or attaches to the local server and passes a one-use owner sign-in to Swift. Use **File → Open Workspace Link** (⌘O) to paste an invitation or a device sign-in link. Check the destination before continuing. Choose a display name to join in a separate window, or accept an invitation into the current account on the same server. **⌘N** opens another window for the active account. The app restores only local owner windows after a restart.

## People and access

Choose **Share** in an item’s actions to see who can read it. An Admin can invite someone to a single item without sharing its parent. Choose a role and copy the one-use link. It expires in 24 hours. An Admin can also create a private item or change inheritance. Review the [access rules](hosting.md#access-and-sharing) before changing roles.

Open **Settings → Account** to edit your name, check devices, revoke access or create a one-use 15-minute sign-in link. Anyone with that link can sign in as you. In **Settings → People**, the owner can manage groups, block accounts and grant machine access. Machine access lets people use the agent and a shell under the server account wherever they have Participant rights. Invitations never grant it.

## Models and coding tools

To set up the agent, choose **Set up provider** or press **⌘,** and select **Providers → Add provider**. Enter the [base URL, model IDs and optional server key reference](hosting.md#model-providers). **Use local server** fills in an example loopback address. Adjust its port before saving. Saving checks the configuration. Sending the first prompt contacts the provider.

In **Settings → Agent**, choose a space, session or Global under **Applies to**. Set the default model, thinking level and instructions, then save. Choose a folder for a space and review its files before enabling project instructions. **Coding tools** controls file access, Bash, confirmations and output limits. A session inherits its parent’s tools until you override them.

The model menu shows the effective model and thinking level. Choose **Inherit** to follow the parent or **Provider default** to send no explicit effort. Switching providers may share earlier messages and tool results with the new provider. Open Details for the current [run limits](hosting.md#run-limits), usage and stop reason. Owners can change the limits under **Settings → Run limits**. Under **Providers → Limits**, adjust limits for a managed provider.

Choose a starter in an empty agent composer, type `@` for documents and trusted project skills, or type `/` at the start for [built-in workflows](features.md#built-in-workflows) and project templates. Each one shows its source and purpose. They are also listed when you type `>` in Search, if the composer is empty. Use the arrow keys to select, Return or Tab to insert and Escape to dismiss. A spelling hint is not selected until you move to it or click it. Edit the text before sending. In a review, select a finding's file reference to open that line in the editor.

Use the paperclip, drag files or paste files from Finder to attach local copies to a prompt. In **Files**, select **Attach to prompt** for a project file. A local attachment never creates a project file. Choose up to eight items totalling 4 MiB. UTF-8 text is limited to 256 KiB per item. Images can be PNG, JPEG, GIF or WebP. The model receives attachments and everyone in the session can read the prompt and replies.

Select **Ask agent** in the composer and press **⌘Return** to send. If the reply is lost, retry the unchanged draft to recover the original submission. Editing the message or switching its audience starts a new submission. In a long conversation, scroll up to read older messages and choose **Latest** to follow the live turn again. Expand a tool call to inspect its arguments, result or error. Under **Coding tools** in Settings, enable **Review every write, edit and Bash command** to check each operation. Turning it off leaves mandatory reviews and server blocks in place.

During a turn, choose **Steer agent** to guide the next step and skip pending calls, **Queue follow-up** to wait for the turn to finish, or **Message team** to chat. These choices send text only. Attachments stay in your draft. After an interruption, check the delivery label. With an idle session and an empty composer, **Edit and resend** restores your unsent text for review. A message marked **Delivery unconfirmed** may already have reached the provider.

When the agent pauses, choose **Review** above the composer. Check the project folder, any warning and the proposed action. Edits show each requested replacement. Writes show the full proposed file, which can replace existing contents. **Approve once** allows just that call, **Decline** refuses it and **Later** leaves the agent waiting. Participants without machine access can choose **Request a run** or **Request a plan** in a session. Everyone in the session can read the request. A reviewer with machine access opens **Awaiting approval** in the sidebar, selects a session and chooses **Run request** or **Decline**. A plan uses read-only tools. The model receives nothing until a reviewer approves.

## Review and commit changes

Open **Changes** (⇧⌘G) from the workspace or project editor. In **Local changes**, select an **Unstaged** file to compare the saved copy with the index. **Stage File** stages the whole saved file, including any edits that were already on disk. Unsaved editor drafts stay out. Select a **Staged** file to see what would go into the commit relative to HEAD. **Unstage File** leaves the copy on disk alone. Confirm the repository and file for each index change. Local Git settings and filters can run commands. Incomplete reviews stay read-only. A file with both kinds of edits appears in both lists.

Enter a commit message and choose **Review Commit** (⌘Return). Check the project, branch and every staged path, including anything staged outside the app. Choose **Commit** to create a local commit, then **View commit** to inspect the result. Committing leaves remotes unchanged. Use the comparison menu for the whole working tree against HEAD or a recent commit. See [Git review and commits](features.md#git-review-and-commits) for prerequisites and limits.

In **Changes → Local changes**, open **Branches & Sync** (⇧⌘B) to create, switch, rename and delete merged local branches or check out a remote branch. Choose **Add Remote** if you need to connect an existing repository. **Fetch** updates the branch list. **Pull** fetches the upstream and lets you review incoming commits before a fast-forward. **Push** or **Publish** shows the exact destination before sending commits. See [Branches and sync](features.md#branches-and-sync) for tracking, authentication and safeguards.

## Find and edit files

Choose **Files** or press **⇧⌘E** to switch between the conversation and project files. Open a folder, filter its entries and select a file to preview it. The folder menu jumps to any parent. Use **Refresh files** after editing from the terminal. Each directory lists up to 5,000 entries. The app previews UTF-8 text up to 512 KiB and common raster images up to 4 MiB.

Quick Open and project search require a server that advertises project search. Older running servers still support the sidebar filter. From a workspace or the project editor, press **⌘P** for **Quick Open**. Type a file name, part of a path or an abbreviation. Add a line and optional column to jump directly, for example `src/main.blood:42:8`. Use ↑ and ↓ to choose a result, Return to open it or Escape to cancel.

Press **⇧⌘F** to search text across the project. Toggle **Aa** for case sensitivity, **Word** for whole words or `.*` for regular expressions. Opening a match selects it in the file. Search reads saved files, so save changes first if you want them included. Refresh with **⌘R** if a file changes. The [feature guide](features.md#coding) describes search limits and exclusions.

In a project text preview or editor, press **⌃G** and enter a line or `line:column`. Both numbers start at 1. The editor’s line and column readout also opens this control.

Select a writable project text file and choose **Edit** (⌘E). **Vim** shares the document editor’s motions and preference. The preview and editor highlight common languages including Blood, Swift, JavaScript, TypeScript, Python, shell and JSON. Other files open as plain text. Quick Open and project search open files in tabs. A dot marks an unsaved draft.

- Use **⇧⌘[** and **⇧⌘]** to switch tabs, or choose a path from the open tabs menu. **⌘W** closes the active tab. **Close Editor** returns to the workspace.
- Press `⌘\` to split or join the editor. With one tab open, use **⌘P** to choose the second file. You can also right-click a different tab and choose **Open Beside**. Drag the divider to resize the panes. Click a pane or press `⇧⌘\` to switch focus.
- Use **⌘[** and **⌘]** to go back and forward between locations in open tabs, including search matches and line jumps.
- Press **⌘S** to save the active file or **⌥⌘S** to save all edited tabs. Save All stops at the first file that needs attention. Earlier saves remain on disk.

## Resume or recover work

To pick up where you left off, quit with **⌘Q** while the editor is open. On launch, each window returns to its selected space or session. The editor reopens the tabs in order, restores the split and focused pane, and remembers selections, scroll positions and Back and Forward history. Closing a tab or choosing **Close Editor** removes it from the next launch.

Each edit to a project file updates a [private recovery copy](hosting.md#native-mac-recovery). After a crash, or when you choose **Keep Draft** while quitting, the editor reopens unsaved tabs marked **Recovered**. The project files stay untouched until you save. If the original is missing or no longer editable, use **Copy Draft** to take the text elsewhere.

If a session was archived in another window, restore it, select it and choose **Recover Files** in the original project.

On close or quit, review each unsaved document and file. **Save** writes your changes. A conflict keeps the editor open. **Cancel** prevents pending discards in all windows. The app asks before discarding unsent messages and never sends them during quit. Saving a tab, undoing back to the saved text or confirming a discard clears that tab’s recovery copy.

The Mac app watches the open folder, selected preview and every editor tab, including hidden tabs. When the agent or another tool changes a file with no unsaved edits, the editor reloads it. Choose **Review Changes** to compare the previous and current versions. Press **⌘R** in the editor to recheck all open files. To follow edits across the project, open **Changes** and select **Working tree**. The **Live** indicator means the file list and selected patch refresh automatically.

If you have unsaved edits, the editor keeps your draft and blocks saving that file. Choose **Review Merge** to compare the original, your draft and the file on disk. Separate line changes combine automatically in the preview. For each conflict, choose **Use Mine**, **Use Disk**, **Keep Both** or **Use Original**. **Apply Merge** updates your draft. You can undo it with **⌘Z**, make further edits or press **⌘S** to write the result.

If the file changes again during review, choose **Refresh Review**. Choices for unchanged sections carry over. For a manual merge, use **Show First Difference**, edit your draft and choose **Keep My Draft**. This keeps the entire draft for your next save, including any changes you made by hand. Older recovery copies without the original text require this manual path.

Project files use the filesystem and Git for history. Only the local owner can save from this editor. It supports existing regular files owned by the server user. See [machine access](hosting.md#access-and-sharing) for the separate server rules. Linked files, binary files and images are read-only.

## Terminal

Choose **Terminal** or press **Control + backtick** to open or close a shell beneath the conversation or file browser. Drag the divider to resize it. Switching between Files and the conversation keeps the shell running. Switching sessions or spaces, changing the project folder or closing the window ends it. Lost terminal replies retry up to three times on the same shell. **Restart** opens a fresh shell after exit and clears any pending input. The shell starts in the project root and runs with the server user's permissions. It can access files outside the project. Agent tool approvals do not apply to commands you type.

## Documents and plans

Choose **New document** (⇧⌘D) in a space or session to create a shared Markdown document. For an existing document, choose **Edit** (⌘E), then **Preview** to check the formatting and **Save** (⌘S) to publish a revision. **Source** shows the raw text and **History** opens saved versions. Select an earlier version and choose **Restore as New Revision** to copy it to the end of the history. Restoring a plan requires a fresh approval before implementation. If a teammate saves first, compare their text with your draft, merge the changes you want and choose the newer version as your base before saving. The limit is 256 KiB per document.

Turn on **Vim** in the document editor for inline motions. The app remembers your preference. Press `i` to insert text, Escape for Normal mode, `v` for Visual or `V` for whole lines. Try `3w`, `gg`, `G`, `%`, `ciw`, `dd`, `yy`, `p` and `u`. Use ⌘S to save.

Word objects include `iw`, `aw`, `iW` and `aW`. Uppercase `W` keeps punctuation with the word. Counts multiply, so `2d2aw` deletes four words with adjacent spaces. In Visual mode, press `r` then a character to replace the selection while preserving line breaks. Each buffer keeps its own undo history and yank register. Counted pastes are limited to 512 KiB. The native bindings omit block selection, named registers, macros, dot repeat, custom mappings, Vim configuration files, plugins and Ex commands.

Choose **Plan** in the composer, describe the task and press ⌘Return. The agent can use read and search tools while planning. Use **Review plan** to edit the draft, **Revise plan** to ask the agent for changes or **Exit plan** to leave it unimplemented. Include a Verification heading with at least one check. Choose **Approve v… and implement** and confirm the displayed source. If the plan changes, review the latest revision before approving it. Implementation returns to the session and uses its normal tool permissions.

## Transfers and widgets

In **Files**, choose **Upload Here** to copy Finder files to the displayed project folder. Select a file and choose **Download** to save a local copy. Each file can be up to 4 MiB. Both actions require a new destination name. If the project changes or the server restarts, select the folder again.

Select a space or session and choose **New Widget → Shared Checklist** or **Custom HTML**. Name the widget and save. Everyone with access can add and check off tasks. Use **Source**, **Edit** and **History** to inspect, edit or restore HTML. A source change preserves the current shared data.

The Mac app recognizes the [unmodified checklist](features.md#widgets) and displays native controls. It treats all HTML and JavaScript as text. For other widgets, choose **Open web client** to use the browser sandbox. Confirm the one-use sign-in link in the browser. If you quit the app that started the server, choose **Keep Server Running** to continue in the browser.
