# Reviewed requests

Bloodwaffle uses a flat JSON object at `POST /api`. Start with [the web builders](../web/requests.js) or [the Swift builders](../mac/Swift/Models/ReviewedRequests.swift). Each builder takes the values the person reviewed. The caller owns navigation, confirmation, network delivery and retries. The server still checks permissions and the live target.

| Operation | Evidence carried by the request |
| --- | --- |
| `prompt`, `plan` | `id` identifies the session or parent space. Send `kind: "reviewed-model"`, the model catalogue in `token`, the effective model in `name`, effective thinking in `cursor` and the selected project in `folder`. Include both `subject` (document ID) and `version` for a plan revision. A web `/plan` prompt is converted to a plan by the server before receipt comparison. |
| `prompt` with `review: "changes"` | The same fields plus `purpose: "inspect"`. Starts one [changes review](run-policy.md#changes-review). The server rejects the field on any other operation, with `purpose: "code"` or with another value. |
| `prompt`, `steer` or `follow_up` with `command` | The identity that `suggestions` returned for the command that starts the text. The server answers 409 if that command now resolves differently. Omit it for typed commands. Other operations reject it. |
| `approve`, `approve-plan` | Take the same model fields from the session's approval target. `subject` identifies the shared request or plan document. `serial` holds the active plan document, `version` its reviewed version and `flag` the planning state. Retain zero and false when there is no plan. The server reads the original shared text. |
| `steer`, `follow_up`, `abort`, `dialog` | `token` identifies the displayed live turn, including its server instance. `dialog` adds the decision ID in `name`. For a confirmation, `flag: true` allows one call. Legacy `kind: "cancel"` declines without an explanation. |
| `invite`, `withdraw`, `grant`, `inherit`, `privacy` | `id` identifies the shared place and `token` is the stamp returned by its `share` call. Invitation roles are 1 through 4. A direct grant may use 0. Removing a grant uses `inherit`. |
| `work`, `block`, `member`, `group`, `retire`, administrator `pair` | `token` is the directory stamp from `share` on id 1. `member` uses the group ID and person subject. `retire` includes the displayed name and kind. Pairing your own device outside the directory does not require admin access. |

Omitting `model` or `thinking` keeps the saved selection. An explicit empty string restores inheritance. These values are independent of the effective model and thinking captured for review. A model selection is limited to 256 UTF-8 bytes.

Use up to 65,536 UTF-8 bytes of prompt or queued text and a nonempty `requestId` of up to 100 bytes. Send at most eight attachments, 4 MiB total and 256 KiB for each text item. A document carries its ID and version. A project file carries its path and the listing's `root` transfer token. A local file carries its name and base64 bytes. Never substitute a turn or instance token for a file root.

## Typed decisions

When the snapshot advertises `decisions`, send `decisions: true` on a run start to enable interactive questions. Only the starting account and login can answer. A `select` dialog carries the question in `title`, its two to four options in `options` and the addressee in `recipient`. Send `kind: "answer"` with an exact option, `kind: "custom"` with free text or `kind: "skip"` with empty text. Omit `flag`. For a `confirm` dialog, `kind: "decline"` accepts an optional explanation. Both kinds require the original live turn token. Text is limited to 1,024 UTF-8 bytes.

The first valid response consumes the dialog. Steering, Stop, expiry, loss of access and restart invalidate it. The model receives the attributed answer or refusal as a tool result. The public transcript records the outcome without the private text.

A client supporting `repeatChecks` sends `repeatChecks: true` when starting a coding turn. The owner marks one trusted project test with `repeatable: true` in the `checks` list. When a confirmation includes a complete `repeatCheck` preview, only the starting login can select `kind: "repeat"` with `flag: true`, the current turn token and the decision ID. Revoke a visible grant with `op: "revoke_repeat"`, the current turn token and `live.repeatGrant.id` in `name`. A repeat choice cannot answer a clarification or a Jev disclosure.

## Compatibility and retries

Save the original command before delivery. A lost response can be retried with that same command. A changed payload requires a new request ID. The server compares its [existing receipt projection](../src/sends.blood) before a live-turn check, so a replay can succeed even after the turn ends. It retains up to 256 receipts per sender for one day. The legacy and first native receipt formats remain readable.

Send `review` only if the session's `capabilities` include `review-changes`. Keep `review`, `decisions`, `repeatChecks` and the Jev settings (`jevClient`, `jevStamp` and `jevOptOut`) unchanged when retrying a request. Changing any of these settings under the same request ID returns a conflict. Read-only reviews never offer interactive questions or Ask Jev, even when the client supports them. Earlier receipts remain valid.

`command` is also part of the receipt. Treat it as opaque and send at most 300 bytes. Each template from `suggestions` can carry one, along with a `source` and the composer `mode` that a [built-in workflow](run-policy.md#built-in-workflows) selects. An older server returns no `command`, so there is nothing to send. Older clients send the text alone, and its first word is resolved at delivery. After a 409, keep the draft and ask for a new choice. Never replace the identity on a pending command.

Older clients can omit optional model, turn and access guards on ordinary sends, controls and access edits. A reviewed approval requires its model evidence. The current builders require the appropriate guards. If a reviewed action conflicts, reload the relevant view and ask for another action. Never replace a stale token on a pending command.

## Verification

[Fixture inputs and expected payloads](../tests/request-contract.json) are shared by both clients. A null result requires client-side rejection. [The live scenarios](../tests/request-contract.mjs) exercise real, disposable Blood servers with a loopback model. After building, run `node --test --test-name-pattern='request contract' tests/server.test.mjs`. On macOS include `tests/native.mjs` with `BW_NATIVE_SERVER` set to the absolute path of the server binary.

Request construction is independent of the server's receipt and state-transition code. Any future change to that code needs separate replay and restart evidence.
