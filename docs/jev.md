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

## Local verification

Run `blood test -k Jev` and `node --test tests/jev.mjs tests/jev-adapters.mjs tests/jev-browser.mjs` after installing the project's dependencies, preparing web assets and installing Chromium. The fixtures build disposable executables with a loopback-only transport and synthetic credential. On macOS, set `BW_JEV_NATIVE` to the built NativeIntegration executable to exercise the same example through the Swift store.
