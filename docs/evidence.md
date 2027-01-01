# Evidence semantics

This document is the normative evidence contract for Bloodwaffle ([#207](https://github.com/matt-riley/bloodwaffle/issues/207), Initiative [#202](https://github.com/matt-riley/bloodwaffle/issues/202)). It keeps the actor, revision, strength, audience and lifetime of a fact consistent across the server, the session snapshot, the model request and both clients. It grants no new permission and introduces no second persistent store, repository sidecar or independent settle hook.

## Ownership and boundaries

| Boundary | Code location | Responsibility |
| --- | --- | --- |
| Observation and publication | [`src/tools.blood`](../src/tools.blood), [`src/sampling.blood`](../src/sampling.blood), [`src/evidence.blood`](../src/evidence.blood) | Record direct tool publications, sampled command-window changes, before/after fingerprints and bounded change summaries. |
| Verification | [`src/verification.blood`](../src/verification.blood), [`src/checks.blood`](../src/checks.blood), [`src/review_tests.blood`](../src/review_tests.blood), [`src/review_signals.blood`](../src/review_signals.blood) | Bind check results to input revisions, kind, scope and source; invalidate stale results; derive review warnings without running linters. |
| Projection and authorization | [`src/views.blood`](../src/views.blood), [`src/workers.blood`](../src/workers.blood) | Filter events and summaries by viewer, current access and participation before they reach clients or model requests. |
| Retention and recovery | [`src/retention.blood`](../src/retention.blood), [`src/recovery.blood`](../src/recovery.blood), [`src/storage.blood`](../src/storage.blood) | Preserve the journal and backup-before-trim policy; expire compact evidence with its parent event. |
| Client presentation | [`web/transcript.js`](../web/transcript.js), [`mac/Swift/Models/TurnReview.swift`](../mac/Swift/Models/TurnReview.swift), [`mac/Swift/Views/TurnReviewView.swift`](../mac/Swift/Views/TurnReviewView.swift) | Render outcome, checks, changes, suggestions and review warnings separately; tolerate absent fields and filtered records. |

## 1. Identity

Stable durable records use the session identity and event identity; live controls use the active turn token. An array index or a model tool ID alone is never a durable identity. A durable record associates the human instruction, acting account, reviewer when applicable, opaque project identity and revision. A link removed by history trimming is reported as unavailable rather than reconstructed from prose.

## 2. Publication and attribution

1. A successful direct `write` or `edit` records the canonical project-relative path, operation, before/after fingerprints, event reference and actor reference. Non-code edits are included. Byte-identical writes are no net change. Contiguous edits fold; exact reverts are marked separately.
2. Differences sampled around Bash are labelled as observed during a command. They are not attributed to the command as its cause. Partial scans, discontinuities and missing read permission are labelled; a missing sample never synthesises a deletion or replaces the last complete read.
3. An attribution gap is preserved when before/after endpoints do not describe one uninterrupted change (for example a concurrent human save). A hash or patch never authorises a write.
4. A pure read leaves no change record.

## 3. Checks and validity

Each check record carries its command identity, kind (`project tests`, `static`, `lint`, `syntax`), scope, matched path, source (`configured`, `builtin` or `inferred`), input revision, execution outcome and parser activity. Candidate reach from the import graph is separate from execution and never counts as a pass.

Success, failure, empty activity, unknown activity, stale results and incomplete evidence remain distinct:

- Exit zero with unknown activity is not a test pass.
- A static check remains static and does not satisfy a behavioural gap.
- A later differing input invalidates earlier checks.
- Missing data (`partial`, `unknown`, missing baseline, disabled reads) never becomes success.
- A source event evicted by retention cannot keep granting access or silently confer authority.

## 4. Review warnings

Added-line review warnings are derived from already permitted before and current text, without retaining raw bodies. They cover new JS/TS skips and focus, unqualified suppression directives, deleted test files and a narrow table of reduced numeric test thresholds, plus possible net assertion loss when both sides and moves are understood. Each warning includes path, line when meaningful, rule, detail and confidence, and is capped per file and overall with overflow reported. Strings, comments, fixtures, reasoned suppressions, unchanged markers, moves and reverted edits do not create warnings.

A warning is shown separately from a successful execution. It never starts a separate model round, never silently edits a test, and shares the existing verification reminder budget. A missing baseline produces uncertainty, not a clean verdict.

## 5. Interruption, projection and lifetime

At interruption pending and finished calls remain distinct; reopening offers inspection only. A compact result belongs to the same durable generation as its event. Records are bounded (256 changed entries, 16 check records per edit, tighter durable byte budgets, at most 16 review items), expire with their parent and never store reasoning blocks, raw logs or file originals.

Every projection applies the same audience rules: current machine access plus participation for private detail, and re-evaluated read access and folder identity for file data. Lists, search, cursors, reconnect state and model requests use the same filtering. Unfiltered paths or hashes never reach guest views, search or event cursors.

Both clients render outcome, evidence strength and missing/partial/stale state separately from failure and completion. Opening an old snapshot without valid structured fields starts no work and makes no new claim.

## Conformance

Executable coverage lives with the delivery issues:

- Direct and observed change records, interruption and retention: [`src/evidence.blood`](../src/evidence.blood), [`tests/diagnosis.test.mjs`](../tests/diagnosis.test.mjs), [`tests/turn-review.json`](../tests/turn-review.json).
- Checks, configured mappings and affected-test suggestions: [`src/checks.blood`](../src/checks.blood), [`src/affected.blood`](../src/affected.blood), [`src/review_signals.blood`](../src/review_signals.blood), [`tests/server.test.mjs`](../tests/server.test.mjs).
- Browser and native projections: [`tests/web-activity.test.mjs`](../tests/web-activity.test.mjs), [`tests/browser/settings.test.mjs`](../tests/browser/settings.test.mjs), [`mac/Swift/NativeIntegration`](../mac/Swift/NativeIntegration).

Run `npm test`, `npm run test:browser` and `blood test` after changing evidence producers or projections.
