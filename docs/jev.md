# Ask Jev

Use Ask Jev for a narrow judgement such as whether a symptom fits a proposed explanation. The selected coding model stays in place. A prediction cannot approve a tool, change a file or count as a passing check.

## Setup

1. Set `TYPESAFE_API_KEY` in the server process environment and restart the server. Keep it out of project files, provider URLs and command arguments. Bloodwaffle reads this dedicated variable only. A key alone enables nothing.
2. Select the project and confirm its trusted folder. In **Settings → Providers → TypeSafe · Ask Jev** review the project, pinned model and destination, then enable direct questions. The key status is local. Setup makes no probe.
3. In a session, the owner can disable inherited access in Providers. Access needs current machine and participation rights, project read and a trusted root. A different project, a replaced folder or a rotated key needs fresh setup. A running turn cannot acquire new permission.

The server sends a single bearer-authenticated POST to [TypeSafe System One](https://docs.typesafe.ai/api/system-one) at `https://api.typesafe.ai/v1/systemone` using `jev-1.14.0`. Redirects and retries are disabled. TypeSafe can charge for submitted requests even if the answer never arrives. Review the provider's data terms before sending.

## Ask a question

In an idle session choose the coding audience and **Ask Jev**. Edit the example, then choose **Review disclosure**. Check the complete JSON, destination, model, number of questions, byte count and audience. Choose **Cancel** or **Send once**. Closing a review leaves it pending for up to 30 minutes. Stop cancels it. Only the initiating login can confirm the exact batch.

A direct submission starts its own limited turn without calling the coding model. Its answer stays in authorised machine activity. In an eligible coding turn the model can propose `typesafe_ask`. That preview explains that the advisory result returns to the coding model. A continuation needs its own admission. Neither path automatically attaches files, transcript, terminal output or other context. Inspect, Plan, chat-only sessions and legacy clients cannot invoke this integration.

```json
{
  "state": { "symptom": "The test times out before a response arrives." },
  "questions": {
    "plausible": { "type": "noul", "instructions": "Is a network delay plausible?" },
    "cause": {
      "type": "choice", "instructions": "Which explanation best fits?",
      "criteria": { "slow": "Slow network", "unknown": "Insufficient evidence" }
    },
    "impact": {
      "type": "score", "instructions": "How severe is the symptom?",
      "criteria": ["Cosmetic", "Blocking"]
    }
  }
}
```

State can be text, an object or an array. Use 1–8 independent questions with unique ASCII names of up to 64 letters, digits, hyphens or underscores. Use plain text for instructions and criteria. Backticks refer to named state fields, including dotted paths. Choice and Score take 2–32 alternatives. Noul estimates the probability of yes. Choice selects a named option. Score gives a position on the ordered levels starting at zero. The activity entry preserves reported distributions and confidence. Noul near 0.5 or confidence below 0.5 carries an uncertainty label for display only. Missing answers are marked individually.

Limits are 32 KiB of outbound JSON, 64 KiB of response, 15 seconds and one direct batch per turn. Local checks reject suspected credentials, protected paths, unsupported shapes and oversize inputs. Review everything yourself too. Request bytes are transient. The existing session retains the advisory result and usage under its event retention policy. Search and guest views exclude judgement events. An interrupted attempt keeps its possible charge and unknown usage. Restart never retries it.

## Owner permissions and optional judgements

Direct questions, reviewed specialist actions and each automatic category have independent grants. Every permission starts off. A grant belongs to the reviewed trusted project, directory identity, credential, destination, model and data contract. Saving a stale settings form cannot restore revoked access. Other projects using the same folder get no permission. A participant with machine access can skip automatic judgements for a turn. Only the owner can expand the project policy.

The first delivery ships direct questions. The following specialist and automatic consumers stay unavailable until their separate rollout in Agent 04B. Disabled controls show which features the server supports. The deterministic test build simulates these four version 1 contracts.

| Category | Disclosure shown by the server |
| --- | --- |
| Skill ranking | When matching skills, send up to 1024 bytes of your task and 2–30 skill names and descriptions. Ask which fits best. |
| Failure triage | After a failed local check, send its family, exit category, revision status and up to 2000 bytes of diagnostic text. Ask for the likely cause. |
| Completion claims | When checking a completion claim, send up to 2048 bytes of the passage and its evidence status. Ask about a pass, a verification gap and remote success. |
| Context ranking | When selecting context, send up to 1024 bytes of your task and 2–8 observation IDs and descriptions. Ask which observations are relevant. |

Candidate descriptions are limited to 256 bytes each. The server supplies fixed questions. Attachments, shared requests, plans, slash commands, legacy clients and stale policies cannot start automation. Later steering and follow-ups revoke the turn's automatic access. A model cannot override a purpose or construct an automatic payload. A specialist action requires an explicit scope and a separate **Send once** review. An isolated snapshot has its own admission and no coding-model continuation.

All purposes share a maximum of six attempts per turn, limited further by the owner's request, elapsed-time and token settings. At most one request can be in flight. One direct batch, one batch per distinct reviewed specialist action and at most one automatic attempt per category can fit. Automatic requests together may wait up to five seconds. The server reserves capacity for the next required coding response. A skipped or failed judgement leaves the local outcome unchanged.

Activity shows purpose, actor, model, source revision, consent basis, time, usage and whether the answer was used. A missing count means unknown. The durable activity summary is bounded to 2 KiB. For oversized distributions the server keeps up to twelve full typed results in memory for authorised views until restart or eviction. A reviewed result sent to the coding model remains part of its existing tool history. No request body or provider reasoning is stored. Interrupted requests keep the possible charge and never restart.

## Local verification

Run `blood test -k Jev` and `npm run test:jev` after installing the project's dependencies, preparing web assets and installing Chromium. The fixtures build disposable executables with a loopback-only transport and synthetic credential. On macOS, set `BW_JEV_NATIVE` to the built NativeIntegration executable to exercise the same example through the Swift store.
