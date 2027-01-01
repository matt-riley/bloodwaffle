# Run policy and interruption

This document is the normative run policy for Bloodwaffle ([#203](https://github.com/matt-riley/bloodwaffle/issues/203), Initiative [#202](https://github.com/matt-riley/bloodwaffle/issues/202)). It specifies how human intent, permissions, pending decisions, interruption, settlement, and external classifier calls constrain an agent run across the server (`src/`), browser client (`web/`), and native Mac client (`mac/`).

Server invariants apply to every eligible run (Activation A). This specification introduces no new policy file, public hook interface, replacement state machine, modified role hierarchy, planning shell, reusable approval cache, or executable extension. It grants no new permission.

## Ownership and boundaries

Keep policy enforcement, record ownership, and cancellation in trusted Blood code at the existing boundaries:

| Boundary | Code location | Responsibility |
| --- | --- | --- |
| Admission | [`start_turn`](../src/workers.blood), [`approved_plan_prompt`](../src/planning.blood), [`replay_send`](../src/sends.blood) | Check access and storage, replay receipts, resolve unexpanded intent and run purpose, bind reviewed model/folder/plan state, and mint the turn token (`${instance}:${next}`). |
| Effective policy | [`settings`](../src/workers.blood), [`specifications`](../src/messages.blood), [`coding_enabled`](../src/messages.blood) | Intersect inherited owner `Coding` settings with run purpose and current access. One effective `Coding` policy serves both model schema construction and tool dispatch. |
| Active controls | [`control`](../src/workers.blood) | Validate live turn token, actor eligibility, and storage; record `abort`, `dialog`, `steer`, and `follow_up`; publish any provisional answer before a steer. |
| Tick scheduler | [`pump`](../src/workers.blood), [`tick`](../src/workers.blood), [`stop_pending_work`](../src/workers.blood) | Enforce precedence, recheck access and queued inputs on every tick, enforce monotonic timers and request limits, and advance one bounded transition at a time. |
| Tool dispatch | [`handle_tool`](../src/workers.blood), [`record_tool`](../src/workers.blood) | Recheck policy, steer preemption, reviewer login, and risk (`REFUSE` / `REVIEW`); journal intent before launch (`JobSave.Intent`) and result after completion (`JobSave.Result`). |
| Inspection and settlement | [`inspection_step`](../src/inspections.blood), [`complete_response`](../src/workers.blood), [`finish`](../src/workers.blood), [`repair_history`](../src/workers.blood), [`job_checkpoint`](../src/recovery.blood) | Reconcile delivered inputs, run bounded drift/shell/settlement checks, preserve provisional answers, coalesce verification reminders under one ceiling, and repair interrupted history without replaying calls. |
| Audience projection | [`snapshot`](../src/views.blood), [`plan_actions`](../src/planning.blood) | Filter durable events and live turn state identically by viewer role and machine access. |

Neither web nor Mac reconstructs effective tool policy or transition authority from the transcript. Both clients render the server's projection in the existing composer and decision surfaces and expose one understandable stop reason.

## 1. Intent and admission

1. **Resolve raw intent before expansion.** Inspect the unexpanded human text and selected operation (`prompt`, `plan`, `approve`, `approve-plan`, `request`) at admission. Never infer permission or widen a mode from a prompt template, skill body, attachment, file contents, or model message.
2. **Keep policy metadata separate from model-visible content.** Record session (`id`), actor (`who`), login (`login`), request identity (`requestId` receipt digest), project identity (`folder`), run purpose (`Inspect`, `Plan`, `Code`, `Chat-only`), and selected provider scope (`model.scope`, `model.name`, `thinking`, `modelCatalog`) in typed server state (`Job`, `Place`, `SendReceipt`), never by appending prose instructions.
3. **Preserve dual attribution on teammate requests.** When a participant without machine access submits `op: "request"` and a machine participant runs `op: "approve"`, the resulting run remains attributable to both the requester (original request event author) and the authoriser (`Job.who`, `Job.login`, and the approval notice). Approving a request never delegates permission to approve a plan or exit planning.
4. **Reject unsafe downgrades from older clients.** If a client cannot express a required restriction (such as read-only inspection) or omits required `reviewed-model` evidence on `approve` or `approve-plan`, reject the action without mutating the session and preserve the user's draft.
5. **Deduplicate with receipts before live-turn checks.** [`replay_send`](../src/sends.blood) compares the sender's `requestId` and payload digest (preserving legacy and v2 formats, up to 256 receipts per sender for one day) before checking whether the session is running. An identical retry returns the original answer with no second run; a changed payload with the same `requestId` fails with a conflict.

## 2. Run purposes and effective tool policy

Compute one effective `Coding` policy by intersecting:

```
effective_policy = inherited_owner_settings(place) ∩ run_purpose ∩ current_access(actor, place)
```

Re-evaluate `effective_policy` on every tick, before building model tool schemas (`request_model`), before dispatching every tool (`handle_tool`), and before accepting any background search or inspection worker result (`scans.epoch`, `coding.read`, output limits).

| Run purpose | Trigger | Offered & dispatched tools | Stored effects | Boundaries |
| --- | --- | --- | --- | --- |
| **Inspect** | Explicit Inspect mode, read-only review/explore starters, or approved read-only request | `read`, `repo_map`, `code_search`, `file_outline`, `find_definition`, `find_references` (only when owner `coding.read` is enabled) | Session transcript & read observations only. No project mutations, no plan document creation/updates. | Rejects `write`, `edit`, `bash`, and any external side-effect tool before approval or launch. No verification auto-checks. No Jev calls. |
| **Plan** | `op: "plan"`, `/plan`, or approved `/plan` request; persists across follow-ups and restarts while `plan.active` | Same read and navigation tools as **Inspect** (intersected with owner `coding.read`) | May create or revise the session's versioned plan document through [`save_plan`](../src/planning.blood) on explicit draft/revise turns only. No project file mutations or shell execution. | Discussion turns and steered revisions leave the plan document unchanged. Implementation requires an explicit `approve-plan` bound to `(document, version, folder, reviewed-model)`. No Jev calls. |
| **Code** | Ordinary `prompt` in coding mode, `approve` of a coding request, or `approve-plan` | Owner's enabled subset of `read`/search, `write`, `edit`, `bash` | Project file edits/writes, shell side effects, `lastRun` paths, `observed` hashes, `TurnJournal`, and verification reports. | Subject to `tool_risk` (`REFUSE` / `REVIEW`), `coding.confirm`, fresh-read-before-write/edit, and recovery confirmation gate. Only mode that may invoke scoped Jev paths (#222/#226). |
| **Chat-only** | All four owner `Coding` flags disabled (`!read && !write && !edit && !bash`) | None (empty tool list; brief chat system prompt) | Transcript messages only. | Plain explanation takes one reply. Schedules no plan, verification check, filesystem worker, Jev call, or follow-up. |

## 3. Single decision table (precedence and transitions)

Each tick executes at most one bounded transition. Higher-priority rows always preempt lower-priority rows.

| Priority | Condition / Event | Boundary | Effect on in-flight & queued work | Stop reason / Result |
| --- | --- | --- | --- | --- |
| 1 | **Disk sync pending** (`rt.syncPending`) | `tick`, `start_turn`, `control` | Freeze all state mutations; `stop_pending_work` still aborts timed-out children and revoked/stopping jobs; non-`abort` API calls fail with unavailable. | `"Waiting for disk sync. Refresh before making changes."` (or `JobSave` error on failing job) |
| 2 | **Explicit Stop** (`op: "abort"` / `job.stopping`) | `control`, `tick`, `finish` | Disconnect model stream and abort running child process; clear unstarted calls as not started; mark in-flight journaled call uncertain; preserve partial text (unless provisional answer awaits verification) as `[Interrupted response]`; mark queued inputs `unsent`. | `"Stopped."` |
| 3 | **Access loss or archived space** (`!can_run(db, job.who, job.id)`) | `pump`, `stop_pending_work` | Terminate job before any further tool, inspection, or model dispatch; mark queued inputs `unsent`. | `"Machine access was revoked or this space was archived."` |
| 4 | **Invalid project destination** (`canonical(opts.folder) != opts.folder \|\| inside_data`) | `inspection_step`, `handle_tool` | Refuse inspection or tool execution; terminate job. | `"The project folder is no longer available."` |
| 5 | **Hard limits** | `pump`, `start_turn`, `control` | **Approval expiry**: `uptime >= waitingSince + 1,800,000 ms` (30 min, monotonic uptime; pauses 1-hour active clock). **Active turn limit**: `uptime >= started + 3,600,000 ms` (1 hour). **Request limit**: `job.round >= 80`. **Capacity**: 12 active jobs, 16 queued messages per job. | `"Approval expired after 30 minutes. The tool was not started."` / `"The agent reached its one-hour limit."` / `"The agent reached its 80-request limit."` |
| 6 | **Pending decision** (`!job.flow.dialogs.is_empty()`) | `control`, `handle_tool` | Blocks tool dispatch until answered, superseded by `steer`, cancelled by tool disablement, or expired. Turning off `coding.confirm` does not auto-approve an open dialog. | Awaits explicit `dialog` reply; denial records `tool-error` (`"A person declined this tool call. Do not retry it."`). |
| 7 | **Reviewer / author login revocation** | `pump` (`recheck_inputs`), `handle_tool` | Queued `steer`/`follow_up` whose author lost `has_login` or `can_run` becomes `unsent`. Approved tool whose `approvedBy`/`approvedLogin` lost access is rejected before launch. | Queued input dropped (`unsent`); tool fails with `"The approving device or account no longer has access."` |
| 8 | **Steering** (`!job.steer.is_empty()`) | `control`, `handle_tool`, `inspection_step`, `pump` | Publishes any `journal.provisional` answer before the steer event; cancels open approval dialog; skips unstarted calls in the current batch (`"Skipped before execution because a person steered the agent."`); cancels `BeforeShell`; switches active `revisePlan` to discussion; may narrow remaining run purpose, never widen; delivers before `follow_up`. | Next model request receives steered text (expanded against current project trust at delivery). |
| 9 | **Mandatory refusal or disabled tool** | `handle_tool` | `!coding_enabled(opts.coding, call.name)` or `tool_risk == REFUSE` rejects before approval or launch. | `tool-error` (`"This tool is disabled."` or `"Blocked. <reason>"`). |
| 10 | **In-flight stream, tool, or inspection** | `pump`, `receive_model`, `handle_tool`, `inspection_step` | Advance current model stream, child process (`poll_bash`), scan worker, or inspection (`Drift`, `BeforeShell`, `AfterShell`, `Settle`). An interrupted in-flight command or provider request has an uncertain outcome. | Normal completion, timeout, or provider/tool error. |
| 11 | **Settlement** (`calls.is_empty() && steer.is_empty() && follow.is_empty()`) | `inspection_step(.Settle)`, `complete_response` | Reconcile delivered inputs (`sent`); run verification verdict once; if edits need evidence and `gate.reminders < 3 && round < 80`, save `journal.provisional` and queue one coalesced reminder charged to the same 80-request budget; otherwise publish verification report, save plan (if `plan.active`), publish assistant answer, and end if no follow-up. | Normal completion or single coalesced reminder round. |
| 12 | **Queued follow-up** (`!job.follow.is_empty()`) | `pump` | Consumed only after `round > 0 && tools.is_empty() && reminder.is_empty() && steer.is_empty()`. Resets `activeFrom` and `compact`; preserves session plan/mode restrictions. | Next model request starts follow-up turn within the same job budget. |
| 13 | **Explicit widening or implementation** | `start_turn` | Requires a new idle turn with its own admission check (`approve-plan` or a fresh Code `prompt`). | New job with fresh `turn` token. |

## 4. Pending decisions on the wire

Keep at most **one** pending decision per active job, bound to `(turn, decision/call id, reviewer eligibility)`:

- **Tool approval** (`op: "dialog"`, `method: "confirm"`): carries `token` (live turn `${instance}:${next}`), `name` (decision ID `${started}-${round}-${next}`), `flag` (consent), and `kind` (`"cancel"` declines). Declining clears any response text.
- **Clarification** (distinct dialog `method` / wire kind): used when the agent asks a bounded clarifying question. Answering a clarification never approves a tool call, plan, or mode widening.
- **Plan approval** (`op: "approve-plan"`, `kind: "reviewed-model"`): valid only when the session is idle, `plan.active` is true, `folder == plan.folder`, `subject == plan.document`, `version == doc.version`, and the document contains a valid `## Verification` heading with checks.
- **Teammate request approval** (`op: "approve"`, `kind: "reviewed-model"`): carries `subject` (request event ID), `serial` (active plan doc ID, `0` if none), `version` (plan version, `0` if none), and `flag` (`plan.active`), preventing a discussion request from silently becoming a full-permission run after someone exits planning.

**Conflict and expiry rules:**
- On conflicting or duplicate replies to a pending decision, consume at most one. The first valid reply clears `flow.dialogs`; any subsequent reply fails with `404`/`409`.
- A denial, 30-minute timeout, revoked login, lost machine access, or server restart grants nothing.
- A stale `turn` token (from an earlier turn or previous server instance) is always rejected.

## 5. Settlement, recovery, and audience filtering

### Settlement and budgets
- Settle once per completed model response with no tool calls, steers, or follow-ups.
- Reconcile delivered queued inputs (`sending` -> `sent`) as soon as the provider completes the response.
- Preserve the provisional answer (`Place.journal.provisional`):
  - For `anthropic-messages`, keep verification reminders and provisional messages append-only so signed thinking blocks replay intact.
  - If a `steer` arrives while a provisional answer is held, publish the provisional answer before the steer event in the same snapshot and close the replacement window.
- Coalesce all evidence and verification reminders into the existing allowance of **3 reminders** (`gate.reminders < 3`) and charge every reminder dispatch to the same **80-request** and **1-hour** turn budgets.
- Never add an unbounded background retry or an automatic model switch. Before any bounded provider retry, `tick` verifies that `choose_model(rt, selected)` still equals `job.model` and `dispatch_model` verifies the request fingerprint (`retryInputs`).

### Crash and restart recovery
- `handle_tool` writes `TurnJournal.pending` via `job_checkpoint(..., .Intent)` before starting a tool, and moves it to `completed` via `job_checkpoint(..., .Result)` after completion.
- On crash, stop, or server restart, `repair_history` inserts a synthetic error `tool` message for every unanswered call in the last assistant message:
  - If the call is in `journal.pending` (or `!journal.active`): `"Interrupted. Outcome uncertain. Inspect the current state before retrying."`
  - Otherwise (never started): `"Interrupted. This queued call was not started."`
- No tool, file restore, queued message, or expired approval is ever replayed automatically.
- While `Place.recovery` is non-empty after an interrupted run, `handle_tool` requires explicit review before any `write`, `edit`, or `REVIEW`-level command, prompting the user to inspect the project first.

### Event audience and projection filtering
[`snapshot`](../src/views.blood) applies identical access filtering to durable events and live turn state:

| Viewer class | Durable events visible | Durable redactions | Live `Snapshot.live` fields |
| --- | --- | --- | --- |
| **Owner** (`who == OWNER`, machine access) | All events including `recovery`, `drift`, `verification`, `tool`, `tool-error`, `error` | None (tool output still credential-redacted at capture) | Full `partial`, `tool`, `turn`, `model`, `waitingForModel`, `progress`, `dialogs`, `approvalMs` |
| **Machine participant** (`work && role >= PARTICIPATE`, non-owner) | All events including `recovery`, `drift`, `verification`, `tool`, `tool-error` | `error` text replaced with generic host-details message; `detail` (attachment labels) cleared on `prompt`/`steer`/`follow_up` authored by others | Same as Owner (dialogs shown only when `awaiting_tool && can_run(who) && can_run(job.who)`) |
| **Non-machine participant / viewer** (`!work \|\| role < PARTICIPATE`) | Public conversation (`prompt`, `assistant`, `request`, `notice`, `message`, `steer`, `follow_up`) only; `recovery`, `drift`, `verification` omitted | `tool` and `tool-error` text and `detail` stripped; `error` replaced with generic message; `detail` on `prompt`/`steer`/`follow_up` cleared | `partial` only (and `tool: "Verifying…"` only when provisional text is displayed); no `turn`, `model`, `waitingForModel`, `progress`, `dialogs`, or `approvalMs` |

## 6. External classifier boundaries (Jev — #222, #226, #217)

When TypeSafe System One (Jev) is enabled, the primary coding model remains selected and all external classifier traffic passes through the single Blood adapter (#222), charged before dispatch under #217:

| Jev path (#226) | Allowed run purposes | Disclosure & consent | Standing permission? |
| --- | --- | --- | --- |
| **Direct** (`Ask Jev` or agent-proposed `typesafe_ask`) | **Code** (or direct submission outside a turn) | Fresh exact disclosure preview of questions, state, model, and destination for every batch | Never. A "Send once" receipt never grants standing permission. |
| **Automatic categories** (server-built skill, failure, claim, and context inputs) | **Code** only | Scoped owner category opt-in; no per-call review when enabled and within cap | Scoped to enabled category and current cap; subject to turn opt-out and revocation. |
| **Specialist actions** (explicit non-mutating user action on a completed plan or review) | Separate user action with its own admission | Fresh exact disclosure preview before dispatch | Never. |

**Mandatory Jev invariants:**
- Zero Jev calls inside **Inspect**, **Plan**, or **Chat-only**.
- Reject dispatch on any of: forged or unknown category, per-turn opt-out, stale snapshot/target, lower inherited cap, missing/revoked owner credential or category toggle.
- A Jev score or judgement never grants tool authority, bypasses review, or alters verification truth.
- When disabled, Jev adds zero network requests and zero prompt text.

## 7. Transition traces (contract examples)

All six traces are validated offline using a disposable Blood server with a loopback scripted provider (zero paid requests) and must produce identical outcomes on web and Mac.

### Trace 1 — Teammate request, Inspect restriction, and lost client reply (two accounts)

Accounts: `Bob` (Participant, `work = false`), `Alice` (Participant, `work = true`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience | Stop reason / State |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `Bob` sends `op: "request"` ("Review `src/auth.blood`, do not edit") | `Bob` | — | None | `Bob`, `Alice`: `request` event; `Alice` row shows `pending = 1` | Idle; awaiting machine approval |
| 2 | `Alice` sends `op: "approve"` (`kind: "reviewed-model"`, `requestId: "req-1"`, Inspect mode); HTTP reply is lost | `Alice` (for `Bob`) | `read`, `repo_map`, `code_search`, `file_outline`, `find_definition`, `find_references` (no `write`/`edit`/`bash`) | `request_model` (round 1) | `Bob`, `Alice`: approval `notice` (attributable to `Alice` approving `Bob`'s request) | Running (`turn = "${inst}:N"`); receipt `"req-1"` saved |
| 3 | `Alice`'s client retries identical `op: "approve"` with `requestId: "req-1"` | `Alice` | Unchanged | None (`replay_send` matches receipt before live-turn check) | No duplicate event | Returns original `Answer { id }`; no second job |
| 4 | Model attempts fabricated `edit` call, then `read` | Model | Inspect subset only | `edit` rejected by `handle_tool` (`tool-error`: disabled); `read` succeeds | `Alice`: `tool-error`, `tool`; `Bob`: redacted tool entries only (no paths/output) | Running |
| 5 | Model returns review findings (no tool calls) | Model | Inspect subset only | None (no `Settle` verification checks, no plan save, no Jev calls) | `Bob`, `Alice`: `assistant` review reply | Normal completion (`running = false`) |

*Reference fixtures*: [`tests/server.test.mjs`](../tests/server.test.mjs) ("reviewed sends survive an unchanged reload on a second device and replay once", "request and plan approvals bind the session, draft and inherited settings through collaborative edits").

### Trace 2 — Steer during pending tool review (narrowing and cancellation)

Accounts: `Alice` (Owner, `work = true`, `coding.confirm = true`), `Carol` (Machine participant, `work = true`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience | Stop reason / State |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `Alice` starts Code `prompt`; model returns `[write("steer-pending.txt"), bash("echo hi")]` | `Alice` | `read`/search, `write`, `edit`, `bash` | None yet; `handle_tool` opens `confirm` dialog for `write` (`waitingSince` set, 1-hour timer paused) | `Alice`, `Carol`: `live.dialogs[0]` + `approvalMs`; `Bob` (`!work`): no dialog | Paused on approval (30-min TTL) |
| 2 | `Carol` sends `op: "dialog"` with wrong `turn` token | `Carol` | Unchanged | None | No event | `409 Conflict`; dialog stays pending |
| 3 | `Alice` queues `op: "follow_up"` ("Deliver later"), then `op: "steer"` ("Change course — inspect only") | `Alice` | Unchanged for batch | `follow_up` and `steer` saved as `queued`; pending dialog cancelled | `Alice`, `Carol`: `follow_up` and `steer` events (`queued`) | Running; `steer` preempts remaining batch |
| 4 | `pump` advances `handle_tool` on `write`, then `bash` | Server | Narrowed (no mutations) | Neither tool launches; both record `tool-error` ("Skipped before execution because a person steered the agent.") | `Alice`, `Carol`: two `tool-error` events; `steer-pending.txt` absent on disk | Batch drained |
| 5 | `Alice` sends stale `op: "dialog"` for the cancelled `write` | `Alice` | — | None | No event | `404`/`409`; grants nothing |
| 6 | `pump` dispatches `steer` (before `follow_up`), then after answer dispatches `follow_up` at idle boundary | Server | Narrowed Inspect subset (cannot widen) | Round 2 (`steer` -> `sent`), then Round 3 (`follow_up` -> `sent`) | All session viewers: `assistant` replies; `Alice`, `Carol`: `delivery = "sent"` | Normal completion (`running = false`) |

*Reference fixtures*: [`tests/server.test.mjs`](../tests/server.test.mjs) ("steering finishes the running call, skips unstarted calls and delivers before follow-ups", "steering cancels a pending approval and a stale dialog cannot start the tool"), [`mac/Swift/NativeIntegration/AgentTurns.swift`](../mac/Swift/NativeIntegration/AgentTurns.swift) (`verifyTurns`).

### Trace 3 — Stale plan approval, folder drift, and steered plan revision

Accounts: `Alice` (Owner, `work = true`), `Bob` (Participant, `work = false`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience | Stop reason / State |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `Alice` sends `op: "plan"` ("Add export command") | `Alice` | `read`/search only (`write`/`edit`/`bash` false) | `read` calls only; `save_plan` creates versioned plan doc v1 | `Alice`, `Bob`: plan doc v1 + `assistant` reply | Idle; `plan.active = true`, `plan.document = doc`, `version = 1` |
| 2 | `Bob` edits plan document to v2 | `Bob` | — | None | `Alice`, `Bob`: doc updated to v2 | Idle; `version = 2` |
| 3 | `Alice` submits `op: "approve-plan"` referencing `version: 1` (stale) | `Alice` | — | None | No event | `409 Conflict` ("The plan changed. Review the latest version before implementing it."); `plan.active` unchanged |
| 4 | `Alice` starts `Revise plan` (`op: "plan"`, `subject: doc`, `version: 2`), then sends `op: "steer"` mid-turn | `Alice` | `read`/search only | `pump` clears `revisePlan` and emits notice ("New input switched this revision to discussion. The draft stays unchanged.") | `Alice`, `Bob`: `notice` + `assistant` discussion reply; doc stays at v2 | Normal completion; v2 untouched |
| 5 | Owner changes project folder while `plan.active` is true; `Alice` tries `approve-plan` (v2) | `Alice` | — | None | `status`: "The project folder changed. Exit this plan and start a new one." | `409 Conflict`; implementation blocked |

*Reference fixtures*: [`tests/server.test.mjs`](../tests/server.test.mjs) ("plan mode survives restart, suppresses changes and binds implementation to an approved document version", "a draft revision in progress never overwrites a collaborator's newer plan", "steering a plan revision switches to discussion and offers a version-bound retry").

### Trace 4 — Provisional response under verification and interruption

Accounts: `Alice` (Owner, `work = true`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience | Stop reason / State |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `Alice` runs Code turn; model calls `edit("src/app.blood")`, then returns final prose without running tests | `Alice` | `read`/search, `write`, `edit`, `bash` | `edit` succeeds; `inspection_step(.Settle)` detects unverified edit | `Alice`: `tool` event; `live.partial` shows provisional answer with `live.tool = "Verifying…"` | `journal.provisional` set; coalesced reminder 1 of 3 queued |
| 2 | Before reminder round finishes, `Alice` sends `op: "steer"` ("Explain the change first") | `Alice` | Same or narrowed | `control` publishes provisional answer as `assistant` event before `steer` event in one snapshot; clears `journal.provisional` | All viewers: preserved `assistant` answer followed by `steer` event | Replacement window closed; steer delivered next |
| 3 | Model replies; if `Alice` instead sends `op: "abort"` while provisional is held | `Alice` | — | `finish_in_memory` does not overwrite provisional answer with `[Interrupted response]` | All viewers: preserved answer + `"Stopped."` notice | `"Stopped."`; total reminders ≤ 3, total rounds ≤ 80 |

*Reference fixtures*: [`tests/server.test.mjs`](../tests/server.test.mjs) ("steering during verification preserves the original answer before the new question", "stopping a reply preserves only marked text in both histories across restarts").

### Trace 5 — Crash / restart after dispatch and revoked reviewer login (two accounts)

Accounts: `Alice` (Owner, `work = true`), `Carol` (Machine participant, `work = true`, logged in on `phone`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience | Stop reason / State |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Model returns `[bash("make test"), write("out.txt")]`; `Carol` approves `bash` from `phone` | `Carol` | `read`/search, `write`, `edit`, `bash` | `job_checkpoint(.Intent)` persists `journal.pending = [bash]`; `launch_bash` starts child | `Alice`, `Carol`: approval `notice` | Running (`turn = "${inst1}:N"`) |
| 2 | Server crashes and restarts (new `rt.instance = inst2`) | Server | — | None (no automatic replay) | `Alice`, `Carol`: `recovery` event; `Bob` (`!work`): `recovery` hidden | Idle; `repair_history` marks `bash` as `"Interrupted. Outcome uncertain..."` and `write` as `"Interrupted. This queued call was not started."` |
| 3 | Web or Mac client sends `op: "abort"` or `op: "dialog"` with stale `token: "${inst1}:N"` | `Alice` / `Carol` | — | None | No event | `409 Conflict` ("This turn has finished.") |
| 4 | `Alice` starts a new turn while `Place.recovery` is set; model proposes `write` | `Alice` | Code tools | `handle_tool` forces `confirm` dialog ("Inspect the project first. The previous run was interrupted.") even if `coding.confirm` is false | `Alice`, `Carol`: `live.dialogs[0]` | Paused on recovery review |
| 5 | `Carol` approves `write` from `phone`; before next tick, `phone` login is revoked | `Carol` | Code tools | `handle_tool` checks `has_login(approvedBy, approvedLogin)` -> false; `write` never launches | `Alice`, `Carol`: `tool-error` ("The approving device or account no longer has access.") | Tool blocked; file untouched |

*Reference fixtures*: [`tests/server.test.mjs`](../tests/server.test.mjs) ("a killed server remembers finished and uncertain tools exactly once without replaying a batch"), [`src/workers.blood`](../src/workers.blood) ("a saved approval stops authorising work when its login ends before dispatch").

### Trace 6 — Jev guardrails and incompatible older client

Accounts: `Alice` (Owner, `work = true`), `Carol` (Machine participant, `work = true`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience | Stop reason / State |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `Alice` runs an **Inspect**, **Plan**, or **Chat-only** turn with Jev configured | `Alice` | Per mode table | Zero Jev calls | Normal mode audience | No external classifier traffic |
| 2 | In **Code**, an automatic Jev request arrives with a forged category, turn opt-out, stale snapshot, lower inherited cap, or revoked owner toggle | Server / Model | Code tools | Blocked before dispatch (zero Jev calls, zero charge) | No leaked classifier detail | Denied locally; primary model continues or stops cleanly |
| 3 | `Alice` approves one direct `typesafe_ask` ("Send once" receipt); model immediately proposes a second `typesafe_ask` | `Alice` / Model | Code tools | First batch charged and sent; second batch requires a fresh exact disclosure preview | `Alice`, `Carol`: fresh preview dialog | No standing permission granted by "Send once" |
| 4 | Older client without Inspect capability attempts to send a read-only review | `Carol` | — | None | No event | Rejected before admission; client preserves draft |

## 8. Validation and compatibility contract

- **Offline verification:** Every trace above is verifiable without a paid model request using the loopback scripted provider and disposable Blood server.
  - Server unit tests: `blood test`
  - End-to-end HTTP and browser contract tests: `npm test` (including `tests/server.test.mjs` and `tests/request-contract.mjs`)
  - Native Mac integration tests: `BW_NATIVE_SERVER=/abs/path/to/bloodwaffle node --test tests/native.mjs` (including `mac/Swift/NativeIntegration/AgentTurns.swift`)
- **Consuming issues:** Issues [#204](https://github.com/matt-riley/bloodwaffle/issues/204) (read-only inspection), [#205](https://github.com/matt-riley/bloodwaffle/issues/205) (verification evidence strength), [#206](https://github.com/matt-riley/bloodwaffle/issues/206) (repeated failed-fix diagnosis), and later Jev/limit issues ([#217](https://github.com/matt-riley/bloodwaffle/issues/217), [#222](https://github.com/matt-riley/bloodwaffle/issues/222), [#226](https://github.com/matt-riley/bloodwaffle/issues/226)) implement against this specification and must record any deliberate deviation here before release.
