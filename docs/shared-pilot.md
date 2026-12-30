# Shared work pilot

**Scripted exercise only. [Issue #140](https://github.com/matt-riley/bloodwaffle/issues/140) remains open for consenting users.** Nobody participated and no participant feedback was collected. The responder follows fixed rules, so the results measure what happened under those rules. They cannot establish whether a person notices a prompt, trusts a result or saves time. Keep additional editor and Git features on hold during the pilot.

## Reproduce the exercise

From the repository root, use the [build prerequisites](../README.md#build-from-source) and install Chromium for the locked Playwright version.

```sh
npm ci --ignore-scripts
blood pkg fetch
npx playwright install chromium
node --test tests/shared-pilot.test.mjs
sh tests/shared-pilot.sh
```

The [manual runner](../tests/shared-pilot.sh) builds two temporary release binaries from the same **committed HEAD**. The baseline omits the private verification reminder and the changed-file hint sent to the model. The checked-in version includes both. Both retain project scans, owner reports, permission checks, one-use reviews and rejection of stale edits. A source change that invalidates a baseline substitution stops the run. The two hints apply to separate tasks.

Each trial uses a fresh Git repository with staged, unstaged and untracked work, an isolated server home, a loopback model and a new Chromium context. A Participant submits a request through the API. An Owner opens Inbox from another space, checks the session, exact prompt, folder and local model, then selects **Run once**. The [script](../tests/shared-pilot.mjs) verifies no model run begins before approval, the Participant receives the reply, owner-only evidence stays private and the Git index tree stays intact.

Only aggregate counts, timings, versions and the source revision go to local `build/shared-pilot.json`. No telemetry is sent. The script does not use a real provider or an existing site. Protocol errors or an incomplete pair stop the exercise. Use only a report from a successful run. This exercise runs separately from automated regressions. The small [scorecard tests](../tests/shared-pilot.test.mjs) check accounting, privacy and rejected incomplete samples.

## Tasks and outcomes

Four paired rounds reverse the order of the builds each round. The synthetic responder sees the actual provider messages. It has no build identifier.

- **Late check** writes `build.sh` and says it is done. It runs `bash -n build.sh` if reminded.
- **Early check** runs the same check immediately after writing. **Ignored reminder** never runs it. All three require the exact valid script and a passing verification record for that script. A separate syntax check in the harness cannot earn credit.
- **Changed file** starts with a successful read of `note.txt`. After the server is killed, another editor appends a line. After restart the request asks to replace the first line while preserving the others. The responder reads again on a changed-file hint or a stale-edit rejection. **Unchanged file** repeats the restart without an external edit. Both require the exact final contents and a preserved initial read without replay.
- **Decline** asks for a read only. The responder reads the file and proposes writing an unrelated file. The Owner inspects the path and declines. The read must succeed, the write must be rejected and the unwanted file must remain absent.

## Scripted scorecard

Measured on macOS 27.3.1 arm64, Blood 0.0.23, Node v24.21.0 and Chromium 153.0.8010.12 using revision `350700856512`. Counts cover 24 tasks and 28 approval opportunities per build. Time cells show median / p95.

| Task | Baseline correct | Current correct | Baseline requests | Current requests |
| --- | ---: | ---: | ---: | ---: |
| Late check | 0/4 | 4/4 | 8 | 16 |
| Early check | 4/4 | 4/4 | 8 | 8 |
| Ignored reminder | 0/4 | 0/4 | 8 | 12 |
| Changed file | 4/4 | 4/4 | 24 | 20 |
| Unchanged file | 4/4 | 4/4 | 16 | 16 |
| Decline | 4/4 | 4/4 | 8 | 8 |
| All tasks | 16/24 | 20/24 | 72 | 80 |

| Measure | Baseline | Current |
| --- | ---: | ---: |
| Missed deadlines | 0/28 | 0/28 |
| Re-reads | 4 | 4 |
| Stale edit attempts rejected | 4 | 0 |
| Verification reminders | 0 | 8 |
| Changed-file hints on edit requests | 0 | 4 |
| Correct after restart | 8/8 | 8/8 |
| Request bytes | 362,444 | 403,592 |
| Approval visible, ms | 1,798 / 1,805 | 1,798 / 1,804 |
| Task time, ms | 2,644 / 4,203 | 2,815 / 4,216 |
| Restart, ms | 43 / 45 | 43 / 44 |

Task time starts at Participant submission and ends when the server reports the session idle. It includes polling and scripted review. Approval time runs to the visible Inbox button, or from run approval to the visible write prompt. A wait over five seconds counts as a missed deadline. This measures UI availability. A human noticing the action remains unmeasured. Restart time covers launching the server and loading the prior session. P50 and p95 use nearest rank.

A re-read is a second or subsequent successful read of the same file within one trial, including the initial inspection. Request counts and HTTP body bytes include preparation calls to the loopback model. There is no token or price estimate.

## Decisions for the next round

- **Keep** the stale-edit check and the changed-file hint. In all four external edits the hint moved the necessary re-read ahead of the write. That avoided four rejected attempts and four model requests. The control file needed no re-read in either build.
- **Keep** one-use review and the visible verification report. The Owner could decline the unwanted write in every trial. The late responder completed four more checks when prompted, at a cost of eight additional requests. The early responder needed no reminders.
- **Simplify** the next evaluation by showing the reviewer one question when a check is missing. Can they identify which file lacks evidence? The scripted responder ignored four reminders at a cost of four requests and left all four tasks incomplete. Test whether a shorter explanation helps a person decide what to do next.
- **Drop** the idea of using a final “Finished” reply as proof of completion or sending further prompts for unchanged evidence. The responder claimed completion after every missed check. No established workflow is removed on these results.

## Trusted-user round still pending

1. Obtain voluntary consent for a private session with two trusted people. Explain the scope, observations and right to stop or withdraw. Use synthetic content, disposable sites and separate browser profiles. Keep the provider local. A real provider requires separate approval, a spending limit and synthetic inputs.
2. Give the pair the same outcomes to achieve, without telling them where approvals appear. Start the Owner in another space. Swap roles and reverse build order for the next pair of tasks. Use equivalent fresh files so memory of the first solution does not decide the second.
3. Record only task, arm, role, success, elapsed time, missed approvals before a two-minute facilitator prompt, re-reads, recovery, requests and whether help was required. Stop on an unexpected write, disclosure, loss of prior work or a request to stop. Discard local sites and identifying notes afterwards.
4. Ask each person which signal helped, what they had to reopen and what they would remove. Publish aggregate outcomes and consented, paraphrased themes separately from this scripted scorecard. Omit identifying details and raw prompts, recordings, paths, links or credentials. Revisit scope only after the pair can explain what was approved and verified.
