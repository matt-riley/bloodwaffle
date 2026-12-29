# Changelog

## [0.1.6](https://github.com/matt-riley/bloodwaffle/compare/v0.1.5...v0.1.6) (2026-12-29)


### Features

* **mac:** build a native SwiftUI workspace with the Blood launcher ([650949c](https://github.com/matt-riley/bloodwaffle/commit/650949c7e0e11c8feae6637ae46e7e5045317710))
* **mac:** edit widget source and collaborate on live checklists ([#65](https://github.com/matt-riley/bloodwaffle/issues/65)) ([9406939](https://github.com/matt-riley/bloodwaffle/commit/9406939789665b2d9233aac075dc9cb37f562ed6))
* **mac:** organize and search workspaces, restore revisions and protect unsaved drafts ([4e72e51](https://github.com/matt-riley/bloodwaffle/commit/4e72e51674e5321fd17c785d3d0b8fa4d25e5bed))
* **mac:** organize and search workspaces, restore revisions and protect unsaved drafts ([136ef35](https://github.com/matt-riley/bloodwaffle/commit/136ef35dfc770ca31f5e4983d96d6739aae497d3))
* **mac:** protect workspace data and recover interrupted native operations ([#61](https://github.com/matt-riley/bloodwaffle/issues/61)) ([6f430fc](https://github.com/matt-riley/bloodwaffle/commit/6f430fc8b1f21a7641c173dae0ab760770fe807f)), closes [#16](https://github.com/matt-riley/bloodwaffle/issues/16) [#18](https://github.com/matt-riley/bloodwaffle/issues/18) [#19](https://github.com/matt-riley/bloodwaffle/issues/19) [#20](https://github.com/matt-riley/bloodwaffle/issues/20) [#21](https://github.com/matt-riley/bloodwaffle/issues/21) [#39](https://github.com/matt-riley/bloodwaffle/issues/39) [#42](https://github.com/matt-riley/bloodwaffle/issues/42) [#43](https://github.com/matt-riley/bloodwaffle/issues/43) [#44](https://github.com/matt-riley/bloodwaffle/issues/44) [#46](https://github.com/matt-riley/bloodwaffle/issues/46) [#48](https://github.com/matt-riley/bloodwaffle/issues/48) [#52](https://github.com/matt-riley/bloodwaffle/issues/52) [#54](https://github.com/matt-riley/bloodwaffle/issues/54)
* **mac:** share workspaces, manage devices and review team requests ([#64](https://github.com/matt-riley/bloodwaffle/issues/64)) ([7c64435](https://github.com/matt-riley/bloodwaffle/commit/7c644357537d8e8ae8e72df546c7abb4a920cd60))
* **mac:** transfer and attach files, steer agent runs and review model usage ([7fd186d](https://github.com/matt-riley/bloodwaffle/commit/7fd186d112cd400c14c0fac812e65604e0103adf))
* **mac:** transfer and attach files, steer agent runs and review model usage ([a55609b](https://github.com/matt-riley/bloodwaffle/commit/a55609bfac99a58750ac52aaed61d607a95cec9b))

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
