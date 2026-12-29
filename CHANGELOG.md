# Changelog

## [0.1.7](https://github.com/matt-riley/bloodwaffle/compare/v0.1.6...v0.1.7) (2026-12-29)


### Bug Fixes

* require complete model-visible reads before replacing files ([#223](https://github.com/matt-riley/bloodwaffle/issues/223)) ([b4e5ab8](https://github.com/matt-riley/bloodwaffle/commit/b4e5ab87cda7b252630c656e4d61b8e1883f4ba7)), closes [#67](https://github.com/matt-riley/bloodwaffle/issues/67)

## [0.1.6](https://github.com/matt-riley/bloodwaffle/compare/v0.1.5...v0.1.6) (2026-12-29)


### Native Mac workspace

* Set up providers, review tool calls and approve plans in SwiftUI. Edit files with Vim motions, split panes and draft recovery. Use the embedded Ghostty terminal and Git controls for staging, commits, branches and sync. The browser client remains available. ([#59](https://github.com/matt-riley/bloodwaffle/pull/59))
* Keep the server running when you quit, or stop it after reviewing active work. Recover from lost replies without sending a message or typing terminal input twice. ([#61](https://github.com/matt-riley/bloodwaffle/pull/61))
* Organize spaces, search messages with ⌘K and go back through each window’s history. Restore a document revision or opt in to recovery for unsent conversation drafts. ([#62](https://github.com/matt-riley/bloodwaffle/pull/62))
* Transfer files, attach project context and steer a running agent. Check the effective model, thinking level and token usage. ([#63](https://github.com/matt-riley/bloodwaffle/pull/63))
* Share an individual item, manage groups and devices, and open an invitation with ⌘O. Request a run or plan and review pending requests across sessions. ([#64](https://github.com/matt-riley/bloodwaffle/pull/64))
* Work on shared checklists with browser participants. Edit and restore widget source without replacing live data. Custom HTML stays as text in the Mac app and runs only in the browser sandbox. ([#65](https://github.com/matt-riley/bloodwaffle/pull/65))

### Upgrade notes

* Back up your workspace, let active turns finish and restart the server to enable the new features. Keep project files and provider configuration in a separate backup.
* The Mac app requires macOS 15 or later. The Apple silicon and Intel downloads are ad-hoc signed and have no Apple notarization. Gatekeeper may block the app. Linux downloads target Ubuntu 24.04 on x86-64 and ARM64.

## [0.1.5](https://github.com/matt-riley/bloodwaffle/compare/v0.1.4...v0.1.5) (2026-12-28)


### Bug Fixes

* Keep edits, attachments, model choices and approvals tied to the open workspace. Preserve unrelated drafts when permissions change. ([#11](https://github.com/matt-riley/bloodwaffle/pull/11))
* Mask sensitive tool output before splitting it into pages. Prevent incomplete reads from replacing a file and recheck the project before transferring files. ([#12](https://github.com/matt-riley/bloodwaffle/pull/12))
* Preserve valid conversation history across tool calls, retries and plan revisions. Reject conflicting stream events before running tools. ([#14](https://github.com/matt-riley/bloodwaffle/pull/14))
* Report how many tests ran and flag empty runs. Expand trusted prompts when they leave the queue and respect proxy exclusions. ([#15](https://github.com/matt-riley/bloodwaffle/pull/15))
* Keep shells running when their panel is hidden. Ordinary sign-out lets active agent work continue. Revoking a device stops its work. Signing out everywhere stops all work for that account. ([#17](https://github.com/matt-riley/bloodwaffle/pull/17))
* Keep the workspace responsive during Git review and project scans. Show large patches in pages and label gaps in shallow history. ([#41](https://github.com/matt-riley/bloodwaffle/pull/41))
* Return just the changed items for incremental workspace updates. Reuse unchanged data during repeated edits while retaining atomic saves. ([#47](https://github.com/matt-riley/bloodwaffle/pull/47))
* Show directory limits to owners and let them remove blocked accounts or empty groups. Keep retry records per account and recognise outstanding v0.1.4 retries. ([#55](https://github.com/matt-riley/bloodwaffle/pull/55))
* Warn before connecting to an older server. Let macOS complete an approved quit after the server stops or the user chooses to keep it running. ([#56](https://github.com/matt-riley/bloodwaffle/pull/56))
* Test the packaged Linux CLI on both architectures, include license notices with installed packages and check the actual Compose port. ([#57](https://github.com/matt-riley/bloodwaffle/pull/57))
* Report unfinished releases and verify both Mac launches when Developer ID signing is enabled. Prevent repairs to older releases from rolling back Homebrew. ([#58](https://github.com/matt-riley/bloodwaffle/pull/58))

### Upgrade notes

* Back up your workspace before upgrading. Let active work finish and restart the server to use this version.
* The Mac downloads remain ad-hoc signed. Gatekeeper may block the app. Linux downloads target Ubuntu 24.04 on x86-64 and ARM64.

## [0.1.4](https://github.com/matt-riley/bloodwaffle/compare/v0.1.3...v0.1.4) (2026-12-28)


### Bug Fixes

* address 38 P2 review findings across the agent, shared workspace and Mac app ([aa6f89a](https://github.com/matt-riley/bloodwaffle/commit/aa6f89a2303989a421b6539f9f197864afc78595))
* address all 18 P3 review findings ([56c767c](https://github.com/matt-riley/bloodwaffle/commit/56c767c6655b90a67f0c033c7474933834fc887a))
* protect drafts and reconcile collaborative browser updates ([09871a7](https://github.com/matt-riley/bloodwaffle/commit/09871a71e07c0b5b59c4a06bda08b59b78150732))
* separate active turn time from approvals and harden project operations ([4c3e43c](https://github.com/matt-riley/bloodwaffle/commit/4c3e43c24ee6d0b641015423a7b86827c3aff709))
* verify desktop lifecycle, container upgrades and release artifacts ([d8f2331](https://github.com/matt-riley/bloodwaffle/commit/d8f2331c1c7641e38c8c520dfd634e3fb4f6e833))

## [0.1.3](https://github.com/matt-riley/bloodwaffle/compare/v0.1.2...v0.1.3) (2026-12-27)


### Bug Fixes

* finish empty Anthropic tool inputs at block completion ([970798d](https://github.com/matt-riley/bloodwaffle/commit/970798d184a4467a8a3412bbf067ccb007f67e0f))
* keep sharing grants consistent with item visibility ([daec9cc](https://github.com/matt-riley/bloodwaffle/commit/daec9cc5029d31250253a80588b8f53e4cdd2da5))
* mask credential values and apply shell policy consistently ([cd189c7](https://github.com/matt-riley/bloodwaffle/commit/cd189c7590d0b8e852cc41ab3e6de2d2c5391145))
* preserve queued messages and answers across interrupted turns ([e003e0f](https://github.com/matt-riley/bloodwaffle/commit/e003e0f3aa68c951cf8ddca25d6c8b30b385c461))
* protect shared access, preserve agent work and harden tool handling ([e5ae013](https://github.com/matt-riley/bloodwaffle/commit/e5ae013d41cfe826ef88e8318b1073a9c5126090))
* require explicit revisions to replace reviewed plan drafts ([3a9a7ac](https://github.com/matt-riley/bloodwaffle/commit/3a9a7ac9842db887a418896ab02db7ebec8a24d4))

## [0.1.2](https://github.com/matt-riley/bloodwaffle/compare/v0.1.1...v0.1.2) (2026-12-27)


### Features

* add opt-in Developer ID signing and notarisation for Mac releases ([b050e72](https://github.com/matt-riley/bloodwaffle/commit/b050e725abf2064eec14af73f88d96436120ba91))
* redesign the workspace and simplify setup, search and sharing ([2505896](https://github.com/matt-riley/bloodwaffle/commit/2505896ee4f490359ca3d4ca5144b91faa0bef11))

## [0.1.1](https://github.com/matt-riley/bloodwaffle/compare/v0.1.0...v0.1.1) (2026-12-27)


### Features

* add code search, plan approval and agent safeguards in Blood ([c5ceb7e](https://github.com/matt-riley/bloodwaffle/commit/c5ceb7e186e876985f2a02df4d9fd7402996ca46))
* publish the CLI and Mac app to Homebrew after releases ([681f6b0](https://github.com/matt-riley/bloodwaffle/commit/681f6b0a4ec67b736642e6d81d6546824accd8b6))

## 0.1.0 (2026-12-27)


### Features

* build Bloodwaffle with a native coding agent and shared workspaces ([45d7237](https://github.com/matt-riley/bloodwaffle/commit/45d72373cc1bc189bb1353aa5061b766f36d34bb))


### Bug Fixes

* preserve pending approvals and active project folders ([1481c27](https://github.com/matt-riley/bloodwaffle/commit/1481c276ef8c4c3ceb4e75f98ea551524160a178))
* use relative project paths and a chat prompt when tools are off ([6325cb4](https://github.com/matt-riley/bloodwaffle/commit/6325cb440cd605875097213d91c46016ee757720))
