// Compare the fixed 30-turn session on two servers at the same window size.
// BW_BEFORE=/path/to/older/bloodwaffle node --test tests/continuity-report.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { KINDS, brief, thirty, window } from "./continuity-fixture.mjs";

const before = process.env.BW_BEFORE;
const sum = (list, value) => list.reduce((n, item) => n + value(item), 0);
// Each fixture has its own project folder, provider port and clock.
const stable = (body, { folder, providerBase }) =>
  JSON.stringify(body)
    .replaceAll(folder, "/project")
    .replaceAll(providerBase, "http://provider");

for (const kind of KINDS)
  test(
    "before and after for " + kind,
    { skip: !before && "Set BW_BEFORE to the older server." },
    async (t) => {
      const old = await thirty(t, [kind], { executable: before });
      const now = await thirty(t, [kind]);
      assert.equal(now.seen.length, old.seen.length, "No added requests");
      let same = 0;
      for (const [i, { body }] of now.seen.entries()) {
        const equal = stable(body, now) === stable(old.seen[i].body, old);
        if (equal) same++;
        else assert(brief(body), "Only a request with a quote may differ");
      }
      const row = ({ seen, turns }, name) => {
        const last = turns.at(-1);
        t.diagnostic(
          JSON.stringify({
            server: name,
            window,
            requests: seen.length,
            bytes: sum(seen, (r) => r.bytes),
            lastBytes: last.requests.at(-1).bytes,
            lastEstimate: last.state.usage.estimatedInput,
            maxEstimate: Math.max(
              ...turns.map((turn) => turn.state.usage.estimatedInput),
            ),
            omitted: last.state.usage.omitted,
            shortened: last.state.usage.shortened,
            recall: last.state.usage.recall,
          }),
        );
      };
      row(old, "before");
      row(now, "after");
      t.diagnostic(same + " of " + now.seen.length + " requests are identical");
    },
  );
