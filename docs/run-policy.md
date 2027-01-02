# Run policy and interruption

This document is the normative run policy for Bloodwaffle ([#203](https://github.com/matt-riley/bloodwaffle/issues/203), Initiative [#202](https://github.com/matt-riley/bloodwaffle/issues/202)). It specifies how human intent, permissions, pending decisions, interruption, settlement, and external classifier calls constrain an agent run across the server (`src/`), browser client (`web/`), and native Mac client (`mac/`).

Server invariants apply by default to every agent run admitted for a current machine participant (`work && role >= PARTICIPATE`, including the owner) across all run purposes (`Inspect`, `Plan`, `Code`, and `Chat-only`). This specification introduces no new policy file, public hook interface, replacement state machine, modified role hierarchy, planning shell, reusable approval cache, or executable extension. It grants no new permission.

## Ownership and boundaries

Keep policy enforcement, record ownership, and cancellation in trusted Blood code at the existing boundaries:

| Boundary | Code location | Responsibility |
| --- | --- | --- |
| Admission | [`start_turn`](../src/workers.blood), [`approved_plan_prompt`](../src/planning.blood), [`replay_send`](../src/sends.blood) | Check access and storage, replay receipts, resolve unexpanded intent and run purpose, bind reviewed model/folder/plan state, and mint the turn token (`${instance}:${next}`). |
| Effective policy | [`settings`](../src/workers.blood), [`specifications`](../src/messages.blood), [`coding_enabled`](../src/messages.blood), [`task_specifications`, `tool_enabled`](../src/review_tool.blood) | Intersect inherited owner `Coding` settings with run purpose and current access. One effective `Coding` policy serves both model schema construction and tool dispatch. |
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
| **Inspect** | Explicit Inspect mode, read-only review/explore starters, or approved read-only request | `read`, `repo_map`, `code_search`, `file_outline`, `find_definition`, `find_references` (only when owner `coding.read` is enabled). A [changes review](#changes-review) adds `review_changes`. | Session transcript & read observations only. No project mutations, no plan document creation/updates. | Rejects `write`, `edit`, `bash`, and any external side-effect tool before approval or launch. No verification auto-checks. No Jev calls. |
| **Plan** | `op: "plan"`, `/plan`, or approved `/plan` request; persists across follow-ups and restarts while `plan.active` | Same read and navigation tools as **Inspect** (intersected with owner `coding.read`) | May create or revise the session's versioned plan document through [`save_plan`](../src/planning.blood) on explicit draft/revise turns only. No project file mutations or shell execution. | Discussion turns and steered revisions leave the plan document unchanged. Implementation requires an explicit `approve-plan` bound to `(document, version, folder, reviewed-model)`. No Jev calls. |
| **Code** | Ordinary `prompt` in coding mode, `approve` of a coding request, or `approve-plan` | Owner's enabled subset of `read`/search, `write`, `edit`, `bash` | Project file edits/writes, shell side effects, `lastRun` paths, `observed` hashes, `TurnJournal`, and verification reports. | Subject to `tool_risk` (`REFUSE` / `REVIEW`), `coding.confirm`, fresh-read-before-write/edit, and recovery confirmation gate. Only mode that may invoke scoped Jev paths (#222/#226). |
| **Chat-only** | All four owner `Coding` flags disabled (`!read && !write && !edit && !bash`) | None (empty tool list; brief chat system prompt) | Transcript messages only. | Plain explanation takes one reply. Schedules no plan, verification check, filesystem worker, Jev call, or follow-up. |

### Changes review

A prompt with `review: "changes"` runs as **Inspect** and adds one read-only tool, [`review_changes`](../src/review_tool.blood). The activation is typed state on the job (`Job.review`). Prompt text, templates, skills, project files and the model can't set it.

- **Admission.** Only a new `prompt` can carry the field. An active plan or disabled project reading rejects it before the prompt is saved.
- **Lifetime.** It lasts for one task, including steers. A follow-up starts without it. Nothing restores it after Stop or a restart.
- **Schema and dispatch.** `review_enabled` decides both. In every other task the tool is absent from the schema and refused if called, and the ordinary tool list is unchanged.
- **Scope.** The tool compares `HEAD` with the working tree, combining staged, unstaged and untracked changes. It reads the object store and files directly. It launches no process and writes neither the index nor the checkout. There is no fallback to Bash.
- **Eligibility.** A path must pass the read policy and the Git review exclusions, and the ignore rules in both `HEAD` and the working tree. Links and submodules are excluded, and an unstaged change inside a submodule isn't detected or counted. The listing stops at 2,000 available files and says so. It counts exclusions inside the project without naming them. It says when the project is nested in a larger repository, but doesn't count changes elsewhere.
- **Masking.** Each complete version is masked before comparison. Any line in either version that contains a value hidden in the other is hidden too, however short the value is. Pages are then cut between whole lines. If that can't be done safely, the patch is withheld.
- **Cursors.** A cursor binds the task, project identity, `HEAD`, branch, index, listed file versions, and output limits. If any of them changes, the page is refused as stale and the model must list again.
- **Consumption.** Work runs in the two shared scan workers. Before recording a result, the server checks access, settings, project identity, repository metadata, the selected file and every working ignore file that applies, including absent ones. A page is at most 50 KiB, the size the transcript keeps in full, or the owner's output limit if that is lower.
- **Evidence.** Results are untrusted data. They never count as a file read, so they can't permit or refresh a replacement. They are stored only as masked tool results in the session and follow the same [audience](#ownership-and-boundaries) rules.

### Built-in workflows

`/review`, `/debug`, `/test` and `/init` are fixed prompts in [`workflows.blood`](../src/workflows.blood). They work without project trust. Their text joins a person's message at delivery and never the system prompt.

- **Identity.** [`resolve_command`](../src/workflows.blood) reads the first word of the raw text. A trusted project template owns its plain name. `/builtin:<name>` always means the built-in, because a project name can't contain a colon. `/plan` and `/inspect` stay reserved.
- **Mode.** Built-in Review always runs as **Inspect**, even if the client sends `purpose: "code"`. It adds `review_changes` only with `review: "changes"`. The other three keep the selected purpose. A project command never changes it, whatever its name.
- **Authority.** The prompts grant no tool. Schema, dispatch, approval and the instruction-file gate are unchanged.
- **Stale choices.** A client can return the listed `command` identity, which covers source, name and content. Admission refuses a mismatch and saves nothing. Retries compare it through the receipt.
- **Queued input.** The job remembers what each queued command meant. Immediately before delivery the server resolves it again with current trust. Typed text is withheld if its name now belongs to another source or was replaced. A listed choice is withheld after any change. Withheld input becomes `unsent` with a notice, and the turn continues with what remains. Typed text whose command is gone is delivered as written.
- **Arguments.** They follow the built-in text literally. Placeholders and quoted commands in them have no effect.
- **Shared requests.** An approved request is delivered as reviewed, without expansion. A request that starts with `/builtin:review` still runs as **Inspect**.

The system prompt for **Code** includes one fixed completion check of 298 bytes. It asks the agent to compare the requested outcomes with the changes, callers, tests, documentation and open findings. **Inspect**, **Plan** and **Chat-only** omit it. It schedules nothing.

## 3. Single decision table (precedence and transitions)

Each tick executes at most one bounded transition. Higher-priority rows always preempt lower-priority rows. This table is the single source of truth for transition precedence, limits, and stop reasons; sections 4–7 reference rows here as `§3 #<priority>`.

| Priority | Condition / Event | Boundary | Effect on in-flight & queued work | Stop reason / Result |
| --- | --- | --- | --- | --- |
| 1 | **Disk sync pending** (`rt.syncPending`) | `tick`, `start_turn`, `control` | Freeze all state mutations; `stop_pending_work` still aborts timed-out children and revoked/stopping jobs; non-`abort` API calls fail with unavailable. | `"Waiting for disk sync. Refresh before making changes."` (or `JobSave` error on failing job) |
| 2 | **Explicit Stop** (`op: "abort"` / `job.stopping`) | `control`, `tick`, `finish` | Disconnect model stream and abort running child process; repair unanswered calls per §5; preserve partial text (unless `journal.provisional` awaits verification) as `[Interrupted response]`; mark queued inputs `unsent`. | `"Stopped."` |
| 3 | **Access loss or archived space** (`!can_run(db, job.who, job.id)`) | `pump`, `stop_pending_work` | Terminate job before any further tool, inspection, or model dispatch; mark queued inputs `unsent`. | `"Machine access was revoked or this space was archived."` |
| 4 | **Invalid project destination** (`canonical(opts.folder) != opts.folder \|\| inside_data`) | `inspection_step`, `handle_tool` | Refuse inspection or tool execution; terminate job. | `"The project folder is no longer available."` |
| 5 | **Run limits** | `pump`, `start_turn`, `control`, `reserve_request` | **Approval expiry**: `uptime >= waitingSince + 1,800,000 ms` (30 min, monotonic uptime; pauses the active clock). **Active turn limit**: `active_ms(job) >= limits.minutes * 60000` (up to 60 minutes). **Request limit**: `job.round + job.jevAttempts >= limits.requests` (up to 80). **Optional token threshold**: require complete prior usage and room for estimated input plus reserved output after fitting. **Capacity**: 12 active jobs, 16 queued messages per job. | `"Approval expired after 30 minutes. The tool was not started."` / `"The agent reached its one-hour limit."` (60 minutes) / `"The agent reached its {minutes}-minute active time limit."` / `"The agent reached its {requests}-request limit."` / token stop reasons below. |
| 6 | **Pending decision** (`!job.flow.dialogs.is_empty()`) | `control`, `handle_tool` | Blocks tool dispatch until answered (§4), superseded by `steer` (#8), cancelled by tool disablement (#9), or expired (#5). Turning off `coding.confirm` does not auto-approve an open dialog. | Awaits explicit `dialog` reply; denial records `tool-error` (`"A person declined this tool call. Do not retry it."`). |
| 7 | **Reviewer / author login revocation** | `pump` (`recheck_inputs`), `handle_tool` | Queued `steer`/`follow_up` whose author lost `has_login` or `can_run` becomes `unsent`. Approved tool whose `approvedBy`/`approvedLogin` lost access is rejected before launch. | Queued input dropped (`unsent`); tool fails with `"The approving device or account no longer has access."` |
| 8 | **Steering** (`!job.steer.is_empty()`) | `control`, `handle_tool`, `inspection_step`, `pump` | Publishes any `journal.provisional` answer before the steer event in the same snapshot and closes the replacement window; cancels open approval dialog; skips unstarted calls in the current batch (`"Skipped before execution because a person steered the agent."`); cancels `BeforeShell`; switches active `revisePlan` to discussion; may narrow remaining run purpose, never widen; delivers before `follow_up`. | Next model request receives steered text (expanded against current project trust at delivery). |
| 9 | **Mandatory refusal or disabled tool** | `handle_tool` | `!coding_enabled(opts.coding, call.name)` or `tool_risk == REFUSE` rejects before approval or launch. | `tool-error` (`"This tool is disabled."` or `"Blocked. <reason>"`). |
| 10 | **In-flight stream, tool, or inspection** | `pump`, `receive_model`, `handle_tool`, `inspection_step` | Advance current model stream, child process (`poll_bash`), scan worker, or inspection (`Drift`, `BeforeShell`, `AfterShell`, `Settle`). Interrupted in-flight calls follow §5 recovery rules. | Normal completion, timeout, or provider/tool error. |
| 11 | **Settlement** (`calls.is_empty() && steer.is_empty() && follow.is_empty()`) | `inspection_step(.Settle)`, `complete_response` | Settle once per completed response: reconcile delivered inputs (`sending` -> `sent`); run verification verdict once; if edits need evidence and `gate.reminders < 3 && round < 80`, hold `journal.provisional` and queue one coalesced reminder subject to the same run limits (#5); otherwise publish verification report, save plan (if `plan.active`), publish assistant answer, and end if no follow-up. See §5 for provider replay invariants. | Normal completion or single coalesced reminder round. |
| 12 | **Queued follow-up** (`!job.follow.is_empty()`) | `pump` | Consumed only after `round > 0 && tools.is_empty() && reminder.is_empty() && steer.is_empty()`. Resets `activeFrom` and `compact`; preserves session plan/mode restrictions. | Next model request starts follow-up turn within the same job budget. |
| 13 | **Explicit widening or implementation** | `start_turn` | Requires a new idle turn with its own admission check (`approve-plan` or a fresh Code `prompt`). | New job with fresh `turn` token. |

The owner sets limits with `op: "run-limits"`, `id` and `limits` containing integer `requests` (1–80), `minutes` (1–60) and `tokens` (0 for inheritance or 1–9,007,199,254,740,991). Omitted fields use the server defaults. The most restrictive ancestor applies. A running job retains lower limits even if the owner subsequently raises them. An admission refusal records the reason and leaves unstarted calls and queued inputs unsent.

The server substitutes the effective limit for each placeholder. With a token threshold, it reports the specific reason the run stopped.

| Condition | Stop reason |
| --- | --- |
| Reported usage reached the threshold | `The agent reached its {tokens}-token stopping threshold.` |
| The next request and its reservations would exceed the threshold | `The next request would exceed the {tokens}-token stopping threshold.` |
| A previous request lacks input or output counts | `Prior token usage is incomplete. The agent stopped before another request.` |
| Input or reserved output cannot be estimated | `A token estimate or output reservation is unavailable.` |

Primary requests and Jev attempts share the request and token limits. The Jev adapter (§6) reserves room for any required primary reply before dispatch and records Jev usage separately at settlement. With Jev disabled, these counters stay at zero.

## 4. Pending decisions on the wire

Keep at most **one** pending decision per active job, bound to `(turn, decision/call id, reviewer eligibility)`:

- **Tool approval** (`op: "dialog"`, `method: "confirm"`): carries `token` (live turn `${instance}:${next}`), `name` (decision ID `${started}-${round}-${next}`), `flag` (consent), and `kind` (`"cancel"` declines). Declining clears any response text.
- **Clarification** (distinct dialog `method` / wire kind): used when the agent asks a bounded clarifying question. Answering a clarification never approves a tool call, plan, or mode widening.
- **Repeat approval** requires a client advertising `repeatChecks` at turn start, an eligible project check and `kind: "repeat"` with `flag: true` on the exact live confirmation. Only the starting login can grant it. `revoke_repeat` takes the current turn token and the grant ID as `name`. The transient grant can cover the approved start and two matching requests over ten minutes. Each launch still needs the ordinary policy checks and a durable journal intent.
- **Plan approval** (`op: "approve-plan"`, `kind: "reviewed-model"`): valid only when the session is idle, `plan.active` is true, `folder == plan.folder`, `subject == plan.document`, `version == doc.version`, and the document contains a valid `## Verification` heading with checks.
- **Teammate request approval** (`op: "approve"`, `kind: "reviewed-model"`): carries `subject` (request event ID), `serial` (active plan doc ID, `0` if none), `version` (plan version, `0` if none), and `flag` (`plan.active`), preventing a discussion request from silently becoming a full-permission run after someone exits planning.

**Conflict and token rules:**
- On conflicting or duplicate replies to a pending decision, consume at most one. The first valid reply clears `flow.dialogs`; any subsequent reply fails with `404`/`409`.
- A stale `turn` token (from an earlier turn or previous server instance) is always rejected (`409 Conflict`).
- Denial, expiry, revocation, steer cancellation, and restart grant nothing (see `§3 #5–#8` and `§5`).

## 5. Provider replay, recovery, and audience filtering

### Provider replay and retry invariants
Settlement, provisional answer preservation, and the 3-reminder / 80-request / 1-hour budgets are defined in `§3 #5`, `§3 #8`, and `§3 #11`. In addition:
- For `anthropic-messages`, keep verification reminders and provisional messages append-only so signed thinking blocks replay intact.
- Never add an unbounded background retry or an automatic model switch. Before any bounded provider retry, `tick` verifies that `choose_model(rt, selected)` still equals `job.model` and `dispatch_model` verifies the request fingerprint (`retryInputs`).

### Crash and restart recovery
- `handle_tool` writes `TurnJournal.pending` via `job_checkpoint(..., .Intent)` before starting a tool, and moves it to `completed` via `job_checkpoint(..., .Result)` after completion.
- On crash, stop (`§3 #2`), or server restart, `repair_history` inserts a synthetic error `tool` message for every unanswered call in the last assistant message:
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

All six traces are validated offline using a disposable Blood server with a loopback scripted provider (zero paid requests) and must produce identical outcomes on web and Mac. Each step references the canonical rule in §§1–6 rather than restating it.

### Trace 1 — Teammate request, Inspect restriction, and lost client reply (two accounts)

Accounts: `Bob` (Participant, `work = false`), `Alice` (Participant, `work = true`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience (§5) | Stop reason / Rule |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `Bob` sends `op: "request"` ("Review `src/auth.blood`, do not edit") | `Bob` | — | None | `Bob`, `Alice`: `request`; `Alice` sees `pending = 1` | Idle; awaiting approval (§1.3) |
| 2 | `Alice` sends `op: "approve"` (`requestId: "req-1"`, Inspect mode); HTTP reply is lost | `Alice` (for `Bob`) | Inspect subset (§2) | `request_model` (round 1) | `Bob`, `Alice`: dual-attributed approval `notice` | Running; receipt `"req-1"` saved (§1.3, §4) |
| 3 | `Alice` retries identical `op: "approve"` with `requestId: "req-1"` | `Alice` | Unchanged | None | No duplicate event | Original `Answer { id }` replayed; no second job (§1.5) |
| 4 | Model attempts fabricated `edit`, then `read` | Model | Inspect subset (§2) | `edit` rejected; `read` runs | `Alice`: `tool-error`, `tool`; `Bob`: redacted per §5 | Disabled tool blocked (§2, §3 #9) |
| 5 | Model returns review findings (no tool calls) | Model | Inspect subset (§2) | None (no `Settle` checks, plan save, or Jev) | `Bob`, `Alice`: `assistant` reply | Normal completion (§2, §3 #11, §6) |

*Reference fixtures*: [`tests/server.test.mjs`](../tests/server.test.mjs) ("reviewed sends survive an unchanged reload on a second device and replay once", "request and plan approvals bind the session, draft and inherited settings through collaborative edits").

### Trace 2 — Steer during pending tool review (narrowing and cancellation)

Accounts: `Alice` (Owner, `work = true`, `coding.confirm = true`), `Carol` (Machine participant, `work = true`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience (§5) | Stop reason / Rule |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `Alice` starts Code `prompt`; model returns `[write("steer-pending.txt"), bash("echo hi")]` | `Alice` | Code subset (§2) | None; `confirm` dialog opened for `write` | `Alice`, `Carol`: `live.dialogs[0]` + `approvalMs`; `Bob` (`!work`): hidden | Paused on approval (§3 #5, #6; §4) |
| 2 | `Carol` sends `op: "dialog"` with wrong `turn` token | `Carol` | Unchanged | None | No event | `409 Conflict`; dialog stays pending (§4) |
| 3 | `Alice` queues `op: "follow_up"`, then `op: "steer"` ("Change course — inspect only") | `Alice` | Unchanged for batch | Both queued; open dialog cancelled | `Alice`, `Carol`: `follow_up` and `steer` (`queued`) | Steer preempts pending dialog and batch (§3 #8) |
| 4 | `pump` drains `[write, bash]` | Server | Narrowed to Inspect (§2) | Neither launches; both record `tool-error` | `Alice`, `Carol`: two `tool-error` events; file absent | Unstarted calls skipped (§3 #8) |
| 5 | `Alice` sends stale `op: "dialog"` for cancelled `write` | `Alice` | — | None | No event | `404`/`409`; grants nothing (§4) |
| 6 | `pump` dispatches `steer`, then `follow_up` at idle boundary | Server | Narrowed Inspect subset | Round 2 (`steer`), then Round 3 (`follow_up`) | All viewers: `assistant` replies; `Alice`, `Carol`: `sent` | Normal completion; cannot widen (§3 #8, #12, #13) |

*Reference fixtures*: [`tests/server.test.mjs`](../tests/server.test.mjs) ("steering finishes the running call, skips unstarted calls and delivers before follow-ups", "steering cancels a pending approval and a stale dialog cannot start the tool"), [`mac/Swift/NativeIntegration/AgentTurns.swift`](../mac/Swift/NativeIntegration/AgentTurns.swift) (`verifyTurns`).

### Trace 3 — Stale plan approval, folder drift, and steered plan revision

Accounts: `Alice` (Owner, `work = true`), `Bob` (Participant, `work = false`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience (§5) | Stop reason / Rule |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `Alice` sends `op: "plan"` ("Add export command") | `Alice` | Plan subset (§2) | `read` only; `save_plan` writes v1 | `Alice`, `Bob`: plan doc v1 + `assistant` | Idle; `plan.active = true`, `version = 1` (§2) |
| 2 | `Bob` edits plan document to v2 | `Bob` | — | None | `Alice`, `Bob`: doc updated to v2 | Idle; `version = 2` |
| 3 | `Alice` submits `op: "approve-plan"` with stale `version: 1` | `Alice` | — | None | No event | `409 Conflict`; `plan.active` unchanged (§4) |
| 4 | `Alice` starts `Revise plan` (v2), then sends `op: "steer"` mid-turn | `Alice` | Plan subset (§2) | `revisePlan` cleared; discussion reply only | `Alice`, `Bob`: `notice` + `assistant`; v2 untouched | Switched to discussion (§2, §3 #8) |
| 5 | Owner changes project folder; `Alice` tries `approve-plan` (v2) | `Alice` | — | None | Folder-changed status | `409 Conflict`; implementation blocked (§4) |

*Reference fixtures*: [`tests/server.test.mjs`](../tests/server.test.mjs) ("plan mode survives restart, suppresses changes and binds implementation to an approved document version", "a draft revision in progress never overwrites a collaborator's newer plan", "steering a plan revision switches to discussion and offers a version-bound retry").

### Trace 4 — Provisional response under verification and interruption

Accounts: `Alice` (Owner, `work = true`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience (§5) | Stop reason / Rule |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `Alice` runs Code turn; model calls `edit("src/app.blood")` and replies without tests | `Alice` | Code subset (§2) | `edit` runs; `Settle` holds `journal.provisional` and queues reminder 1 of 3 | `Alice`: `tool`; `live.partial` + `live.tool = "Verifying…"` | Coalesced reminder queued (§3 #11) |
| 2 | Before reminder finishes, `Alice` sends `op: "steer"` ("Explain the change first") | `Alice` | Same or narrowed | Provisional answer published before `steer` in one snapshot | All viewers: `assistant` followed by `steer` | Replacement window closed; steer next (§3 #8) |
| 3 | Alternate: `Alice` sends `op: "abort"` while provisional is held | `Alice` | — | Provisional answer preserved (not overwritten with `[Interrupted response]`) | All viewers: preserved `assistant` + `"Stopped."` | `"Stopped."` within budgets (§3 #2, #5, #11) |

*Reference fixtures*: [`tests/server.test.mjs`](../tests/server.test.mjs) ("steering during verification preserves the original answer before the new question", "stopping a reply preserves only marked text in both histories across restarts").

### Trace 5 — Crash / restart after dispatch and revoked reviewer login (two accounts)

Accounts: `Alice` (Owner, `work = true`), `Carol` (Machine participant, `work = true`, logged in on `phone`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience (§5) | Stop reason / Rule |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Model returns `[bash("make test"), write("out.txt")]`; `Carol` approves `bash` from `phone` | `Carol` | Code subset (§2) | `job_checkpoint(.Intent)` journals `bash`; `launch_bash` starts | `Alice`, `Carol`: approval `notice` | Running (`turn = "${inst1}:N"`) (§5) |
| 2 | Server crashes and restarts (`rt.instance = inst2`) | Server | — | None (no replay) | `Alice`, `Carol`: `recovery`; `Bob` (`!work`): hidden | `bash` marked uncertain, `write` not started (§5) |
| 3 | Web or Mac sends `op: "abort"` or `op: "dialog"` with stale `token: "${inst1}:N"` | `Alice` / `Carol` | — | None | No event | `409 Conflict` (§4) |
| 4 | `Alice` starts new turn while `Place.recovery` is set; model proposes `write` | `Alice` | Code subset (§2) | `handle_tool` forces `confirm` dialog even if `coding.confirm` is false | `Alice`, `Carol`: `live.dialogs[0]` | Paused on recovery review (§5) |
| 5 | `Carol` approves `write` from `phone`; `phone` login is revoked before dispatch | `Carol` | Code subset (§2) | `write` rejected before launch | `Alice`, `Carol`: `tool-error`; file untouched | Approving login revoked (§3 #7) |

*Reference fixtures*: [`tests/server.test.mjs`](../tests/server.test.mjs) ("a killed server remembers finished and uncertain tools exactly once without replaying a batch"), [`src/workers.blood`](../src/workers.blood) ("a saved approval stops authorising work when its login ends before dispatch").

### Trace 6 — Jev guardrails and incompatible older client

Accounts: `Alice` (Owner, `work = true`), `Carol` (Machine participant, `work = true`).

| Step | Trigger | Actor | Offered tools | Dispatched calls | Event audience (§5) | Stop reason / Rule |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `Alice` runs **Inspect**, **Plan**, or **Chat-only** with Jev configured | `Alice` | Per §2 | Zero Jev calls | Normal per §5 | No classifier traffic (§6) |
| 2 | In **Code**, automatic Jev request arrives with forged category, opt-out, stale snapshot, lower cap, or revoked toggle | Server / Model | Code subset (§2) | Blocked before dispatch (zero calls, zero charge) | No leaked classifier detail | Denied locally (§6) |
| 3 | `Alice` approves one `typesafe_ask` ("Send once"); model proposes a second | `Alice` / Model | Code subset (§2) | First sent; second paused for fresh exact disclosure preview | `Alice`, `Carol`: fresh preview dialog | No standing permission (§6) |
| 4 | Older client without Inspect capability sends a read-only review | `Carol` | — | None | No event | Rejected before admission; draft preserved (§1.4) |

## 8. Validation and compatibility contract

- **Offline verification:** Every trace above is verifiable without a paid model request using the loopback scripted provider and disposable Blood server.
  - Server unit tests: `blood test`
  - End-to-end HTTP and browser contract tests: `npm test` (including `tests/server.test.mjs` and `tests/request-contract.mjs`)
  - Native Mac integration tests: `BW_NATIVE_SERVER=/abs/path/to/bloodwaffle node --test tests/native.mjs` (including `mac/Swift/NativeIntegration/AgentTurns.swift`)
- **Consuming issues:** Issues [#204](https://github.com/matt-riley/bloodwaffle/issues/204) (read-only inspection), [#205](https://github.com/matt-riley/bloodwaffle/issues/205) (verification evidence strength), [#206](https://github.com/matt-riley/bloodwaffle/issues/206) (repeated failed-fix diagnosis), and later Jev/limit issues ([#217](https://github.com/matt-riley/bloodwaffle/issues/217), [#222](https://github.com/matt-riley/bloodwaffle/issues/222), [#226](https://github.com/matt-riley/bloodwaffle/issues/226)) implement against this specification and must record any deliberate deviation here before release.
