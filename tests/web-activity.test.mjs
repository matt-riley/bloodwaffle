import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { activity, activityMarks, replyAnnouncement } from "../web/activity.js";
import { turnReview } from "../web/transcript.js";

test("turn review uses only the latest authorised records", async () => {
  const fixtures = JSON.parse(await readFile("tests/turn-review.json", "utf8"));
  for (const fixture of fixtures) {
    const row = {
      id: 3,
      role: fixture.role ?? 4,
      active: true,
      running: false,
      kind: "session",
    };
    const events = fixture.events.map((event, index) => ({
      id: index * 2 + 1,
      author: 0,
      name: "",
      text: "",
      ...event,
    }));
    const review = turnReview(
      {
        work: fixture.work ?? true,
        selected: 3,
        events,
        folder: fixture.folder,
        lastRun: fixture.lastRun,
      },
      row,
    );
    assert.equal(review?.outcome, fixture.outcome, fixture.name);
    assert.deepEqual(
      review?.reports ?? [],
      fixture.reports ?? [],
      fixture.name,
    );
    assert.deepEqual(
      review?.run?.paths ?? [],
      fixture.paths ?? [],
      fixture.name,
    );
    assert.equal(
      review?.incomplete ?? false,
      fixture.incomplete ?? false,
      fixture.name,
    );
    assert.equal(
      review?.failed ?? false,
      fixture.failed ?? false,
      fixture.name,
    );
    if (fixture.result !== undefined)
      assert.equal(review?.result, fixture.result, fixture.name);
    if (fixture.evidence !== undefined)
      assert.equal(review?.evidence, fixture.evidence, fixture.name);
    if (fixture.staticOnly !== undefined)
      assert.equal(review?.staticOnly, fixture.staticOnly, fixture.name);
    const format = (item) =>
      `${item.path} · ${item.operation} · ${item.confidence} · ${item.complete ? "complete" : "incomplete"} · ${item.origin}`;
    assert.deepEqual(
      review?.changes?.direct.map(format) ?? [],
      fixture.changeDirect ?? [],
      fixture.name,
    );
    assert.deepEqual(
      review?.changes?.observed.map(format) ?? [],
      fixture.changeObserved ?? [],
      fixture.name,
    );
    assert.equal(
      review?.changes?.incomplete ?? false,
      fixture.changeIncomplete ?? false,
      fixture.name,
    );
    if (fixture.review) {
      assert.deepEqual(
        review.review.map(
          (item) =>
            `${item.path}:${item.line} · ${item.rule} · ${item.detail} · ${item.confidence}`,
        ),
        fixture.review,
        fixture.name,
      );
    }
    if (fixture.checks) {
      assert.deepEqual(
        review.checks.map(
          (item) =>
            `${item.outcome} · ${item.kind} · ${item.source} · ${item.matched}`,
        ),
        fixture.checks,
        fixture.name,
      );
    }
  }
});

test("a review warning stays separate from a successful check", async () => {
  const fixtures = JSON.parse(await readFile("tests/turn-review.json", "utf8"));
  const fixture = fixtures.find(
    (item) => item.name === "structured review warning beside a successful run",
  );
  const events = fixture.events.map((event, index) => ({
    id: index * 2 + 1,
    author: 0,
    name: "",
    text: "",
    ...event,
  }));
  const review = turnReview(
    { work: true, selected: 3, events, folder: "" },
    { id: 3, role: 4, active: true, running: false, kind: "session" },
  );
  assert.equal(review.failed, false);
  assert.equal(review.result, "tested");
  assert.equal(review.incomplete, true);
  assert.equal(review.review[0].rule, "test.skip");
  assert.equal(review.review[0].path, "tests/app.test.mjs");
  assert.equal(review.review[0].line, 12);
  assert.equal(review.checks[0].source, "configured");
  assert.equal(review.checks[0].matched, "tests");
});

const activityFixtures = JSON.parse(
  await readFile(new URL("activity.json", import.meta.url), "utf8"),
);
for (const fixture of activityFixtures) {
  test("session activity: " + fixture.name, () => {
    const row = {
      id: 3,
      role: 4,
      kind: "session",
      active: true,
      running: false,
      ...fixture.row,
    };
    const snapshot = {
      work: fixture.work ?? true,
      selected: fixture.selected ?? 3,
      status: fixture.status,
      live: {
        dialogs: fixture.approvalMs === undefined ? [] : [{}],
        approvalDeadline: fixture.approvalMs,
      },
      events: fixture.event ? [{ author: 0, ...fixture.event }] : [],
    };
    const labels = activity(row, snapshot, 0);
    assert.deepEqual(labels, fixture.expected);
    const markup = activityMarks(labels);
    assert.equal(markup, activityMarks(activity(row, snapshot, 0)));
    assert.equal(
      markup.match(/aria-hidden="true"/g)?.length ?? 0,
      labels.length,
    );
    assert.doesNotMatch(markup, /animation|title=|aria-live/);
  });
}

test("an outstanding request never converts failure or interruption into a completed reply", () => {
  for (const [kind, label] of [
    ["error", "Failed"],
    ["assistant", "Stopped"],
    ["assistant", "Failed"],
    ["assistant", "Finished"],
  ]) {
    const message = replyAnnouncement([label, "Needs you"], {
      kind,
      text: "Details",
    });
    assert.equal(
      message,
      (label === "Finished" ? "Reply complete" : label) +
        ". Needs you. Details",
    );
  }
});
