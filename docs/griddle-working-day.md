# A working day across clients

[Roadmap #141](https://github.com/matt-riley/bloodwaffle/issues/141) · [Reference scenes A–E](https://github.com/matt-riley/bloodwaffle/issues/144) · [Browser checks](griddle-web.md) · [Mac checks](griddle-mac.md) · [Shared work pilot](shared-pilot.md)

**Scripted review complete. Human verification remains open.** Use the [review record](https://github.com/matt-riley/bloodwaffle/issues/201) for the exact merged revisions, run links and outstanding checks. Keep raw captures, access links and logs private. Record only synthetic or consented, anonymised results.

## Reproduce the handoff

Follow the [build instructions](../CONTRIBUTING.md#build-the-mac-app) in a clean checkout on Apple silicon. Use the same build for both roles. The [working-day test](../tests/browser/working-day.test.mjs) starts an empty server home, a real Git checkout and a local model with scripted replies. It creates a new workspace for each run. No provider credentials are needed.

```sh
npm ci --ignore-scripts
blood pkg fetch
npx playwright install chromium webkit
npm run build:mac
node tests/native-build.mjs
for engine in chromium webkit
do
  BW_BROWSER="$engine" BW_MAC_HANDOFF=1 \
    node --test tests/browser/working-day.test.mjs || exit 1
done
```

With `BW_MAC_HANDOFF=1`, the server comes from the bundle. The owner uses a browser and the packaged SwiftUI app. The direct participant accepts an invitation in a second browser context. A single-use login goes over standard input to the [native workspace client](../mac/Swift/NativeIntegration/WorkspaceRequests.swift). Its request exercises the participant’s native store, without driving a participant window. Missing native executables fail this run.

The normal browser suite runs the same decisions with two web accounts and the standalone server. It omits the native handoff, terminal and timing probe. Run the [two browser suites and Mac checks](../CONTRIBUTING.md#verify) as well. They exercise streaming, interrupted delivery, verification records, stale Git decisions and unsaved buffers separately. Run `sh tests/shared-pilot.sh` from a committed revision to repeat the scripted pilot.

## Observations

The comparison starts at `7cb223e` (0.2.8) and uses the batch 08 changes on that base. Both builds used macOS 27.3.1 on Apple silicon, Blood 0.0.28 and Node 24.21.0. The browser runs used Chromium 153.0.8010.12 and WebKit 26.6. Browser input was automated keyboard, pointer and emulated touch. Mac input used AppKit events, responder checks and direct workspace actions in isolated processes. The following results refer to the scripted steps only.

| Scene | Role and action | Result |
| --- | --- | --- |
| A · Return | Owner opens a 1440 × 900 conversation. A direct participant joins at 320 × 568. A viewer opens the shared request in the separate browser fixture. | Pass in both engines. The participant reaches the invited thread and cannot see the other session. Only the owner sees both pending decisions. The viewer has no review action. |
| B · Decide | The participant requests a run. The owner opens it with Enter, defers in the browser and declines on Mac. A second request asks for a plan. | Pass. Deferral and decline cause no model calls. The owner sees the plan target. A concurrent edit disables revision 1. Both clients review revision 2 and reject stale approval when revision 3 arrives. Escape preserves the owner’s draft. |
| C · Run and recover | The participant pairs a second device and requests one harmless check. The owner reviews the request in the browser, then allows the exact command once on Mac. While the participant is offline, the owner revokes access and later restores it. | Pass. One tool result and one approved request. The participant cannot see the command, model or approval control. The draft survives a 503. Revocation removes the old text and transcript. Returning after a fresh grant restores the result without sending again. |
| D · Inspect | The participant edits a shared document while the owner saves a newer version. The owner inspects turn evidence and opens Changes from the keyboard. | Pass. The rejected save preserves both versions. The participant explicitly reconciles them into revision 5. The finished command reports no recorded checks and potentially incomplete paths. The browser shows a partly staged file without write actions. The index and working file are unchanged. |
| E · Change task | The owner changes the Mac terminal layout, cancels ending the session, exits the shell and returns to the original web thread. | Pass. The same shell writes the expected marker. The original owner draft survives. Separate fixtures cover setup, blank content, Settings, search and an unavailable connection. |

### What needed attention

- A peer could poll after an invitation had revoked the old login but before the joining tab received the new one. The [held-response test](../tests/browser/reconnect.test.mjs) exposed the lost login in WebKit. Both engines now clear the expired view immediately and coordinate the shared credential write with Web Locks. Explicit logout still wins. Without Web Locks the fallback covers single-tab sign-in and expiry. Concurrent account replacement remains unverified there.
- A WebKit capture could sample a desktop split immediately after narrowing the viewport. The browser fixture now waits for the overlay and checks its width and the conversation’s inactive state. On two clean runs, all 150 sets of measurements agreed. WebKit produced 75 identical images. Two of 75 Chromium images differed by one RGB level at most. A separate Chromium tab zoom check at 200% retained the draft and returned focus to Review after Escape at an effective 320 × 568 in both appearances. The desktop arrangement at 1440 px has a 248 px rail, 667 px conversation and 524 px review pane separated by a 1 px seam. At 320 px Changes occupies the reading surface.
- The Mac search fixture exposed a pale yellow selection with insufficient dark-mode contrast. The leading marker shares the text foreground. Sampling that marker against the rendered fill measured 2.20:1 before and 4.78:1 after the change. Light mode measured 19.62:1. This was an injected highlight. All 52 scenes passed the accessibility hierarchy check twice on this Mac with hidden 2× windows. The actual system accent and active-window result still need inspection.
- Both clients separate the mixed reply into quote, tasks, table and code and retain the draft beneath it. Compare 320 and 1440 CSS px on web with 810 × 520 and 1190 × 780 pt on Mac in light and dark. Mac retains its system toolbar, source list, separate Settings window and native text selection. AppKit can draw an inactive sidebar selection as a black rectangle in a cached image. Its appearance on a visible window is unresolved.

### History and the pilot

The participant opened 150 persisted team messages, switched away and came back. The diagnostic times navigation through two animation frames after finding the last entry. It checks all 150 messages, including the first. On the batch 08 build the first visit and return took 37 and 39 ms in Chromium and 56 and 49 ms in WebKit. Each is a single observation at 320 × 568. These local runs include browser automation and loopback requests. They give no real-phone latency estimate or basis for changing the rendering or transport.

The [#140](https://github.com/matt-riley/bloodwaffle/issues/140) exercise at `7cb223e` ran four rounds with the arm order reversed each round. The scripted responder completed 16 of 24 tasks with hints suppressed and 20 of 24 with hints enabled. Late checks accounted for the difference (0/4 and 4/4). A responder instructed to ignore reminders still left all four tasks unverified in each arm. Each arm recovered 8/8 interrupted tasks and missed 0/28 scripted approval deadlines. Nobody took part in a user study. These counts do not measure whether someone notices or understands a prompt.

## Verification still open

| Environment and input | Remaining work |
| --- | --- |
| Physical phone and software keyboard · unrun | Repeat A–E in portrait and landscape with touch alone. Check the audience, decision, draft and recovery with the keyboard open. Test a real interruption and rejoin. |
| Keyboard and speech · unrun | On web and Mac, complete A–E with keyboard alone, then with VoiceOver. Include Full Keyboard Access, focus return in two active windows, a dirty split editor, an interrupted request, terminal Escape and exit. Record the actual announcements, missed targets and any wrong turn. |
| Appearance and hardware · unrun | Repeat on macOS 26 and the current release with active and inactive windows, physical display changes, a pale system accent, enlarged text, Increase Contrast, Reduce Motion and Reduce Transparency. Verify native browser zoom in WebKit and a real high-contrast palette. macOS 15 is outside the [supported baseline](https://github.com/matt-riley/bloodwaffle/issues/291). |
| Consenting people · unrun | Use the existing pilot. Ask a reviewer, participant and viewer to identify who can act, the revision and target, what finished, what remains unverified and what survived the interruption. Record first attempts, wrong turns and corrections separately from scripted runs. |

Keep a required check open until it has evidence. Stop the journey for any stale consent, exposed private result, repeated execution, lost recoverable draft or inaccessible essential action. Retain the smallest synthetic reproduction and record its disposition under [#144](https://github.com/matt-riley/bloodwaffle/issues/144).
