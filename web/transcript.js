import { activity } from "./activity.js";

// A tool record is already the server's per-reader, scrubbed projection.
// Never look up extra inputs or correlate an approval from nearby text.
const verbs = new Map([
  ["read", "Read"],
  ["code_search", "Search"],
  ["repo_map", "Map project"],
  ["file_outline", "Outline"],
  ["find_definition", "Find definition"],
  ["find_references", "Find references"],
  ["edit", "Edit"],
  ["write", "Write"],
  ["bash", "Run command"],
]);

function toolFields(event) {
  if (!event.detail) return {};
  try {
    const input = JSON.parse(event.detail);
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      "withheld" in input
    )
      return {};
    const target =
      event.name === "bash"
        ? input.command
        : event.name === "code_search"
          ? input.query
          : (input.path ?? input.symbol ?? input.file);
    return {
      input: event.detail,
      target: typeof target === "string" ? target : "",
    };
  } catch {
    // The projected detail can end mid-JSON at the server's byte cap.
    return { incomplete: true };
  }
}

function startsTurn(event) {
  return (
    event.author > 0 &&
    (event.kind === "prompt" ||
      (event.kind === "notice" &&
        (event.text === "Approved the request to run the agent." ||
          /^Approved plan version \d+ for implementation\.$/.test(event.text))))
  );
}

// Each new job records a prompt or a human approval notice. An event ID
// is site-wide, so a gap alone does not mean the session changed turns.
// A retained prefix without its opening event has no reliable boundary.
export function transcriptGroups(events) {
  const groups = [];
  let inTurn = false,
    last = 0;
  for (const event of events) {
    const valid = Number.isSafeInteger(event.id) && event.id > last;
    last = event.id;
    if (!valid) inTurn = false;
    else if (startsTurn(event)) inTurn = true;
    else if (event.kind === "notice")
      inTurn =
        inTurn && event.author > 0 && /^(Approved|Declined) /.test(event.text);
    else if (
      ![
        "tool",
        "tool-error",
        "message",
        "request",
        "approved",
        "dismissed",
        "steer",
        "follow_up",
        "verification",
        "changes",
        "drift",
      ].includes(event.kind)
    )
      inTurn = false;
    let category;
    if (
      inTurn &&
      event.kind === "tool" &&
      event.author === 0 &&
      [
        "read",
        "code_search",
        "find_definition",
        "find_references",
        "file_outline",
      ].includes(event.name) &&
      toolFields(event).target?.trim() &&
      !event.detail.includes("[redacted]") &&
      !event.text.includes("[redacted]")
    ) {
      category = ["read", "file_outline"].includes(event.name)
        ? "reads"
        : "searches";
    }
    const previous = groups.at(-1);
    if (category && category === previous?.category)
      previous.records.push(event);
    else groups.push({ category, records: [event] });
  }
  return groups;
}

const VALID_RESULTS = new Set([
  "tested",
  "static",
  "static_only",
  "failed",
  "unverified",
  "unsupported",
  "partial",
]);
const VALID_EVIDENCE = new Set(["tests", "static", "none"]);

function verificationSummary(event) {
  if (typeof event.detail === "string" && event.detail.trim()) {
    try {
      const parsed = JSON.parse(event.detail);
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        VALID_RESULTS.has(parsed.result) &&
        VALID_EVIDENCE.has(parsed.evidence)
      ) {
        const failed = parsed.failed === true || parsed.result === "failed";
        const staticOnly =
          parsed.result === "static_only" ||
          (Array.isArray(parsed.staticOnly) && parsed.staticOnly.length > 0);
        const text = (value) => (typeof value === "string" ? value : "");
        const checks = Array.isArray(parsed.checks)
          ? parsed.checks.flatMap((entry) =>
              entry && typeof entry === "object" && !Array.isArray(entry)
                ? [
                    {
                      command: text(entry.command),
                      kind: text(entry.kind),
                      outcome: text(entry.outcome),
                      scope: text(entry.scope),
                      source: text(entry.source),
                      reason: text(entry.reason),
                      matched: text(entry.matched),
                    },
                  ]
                : [],
            )
          : [];
        const suggestions = Array.isArray(parsed.suggestions)
          ? parsed.suggestions.flatMap((entry) =>
              entry && typeof entry === "object" && !Array.isArray(entry)
                ? [
                    {
                      path: text(entry.path),
                      command: text(entry.command),
                      kind: text(entry.kind),
                      source: text(entry.source),
                      reason: text(entry.reason),
                    },
                  ]
                : [],
            )
          : [];
        const review = Array.isArray(parsed.review)
          ? parsed.review.flatMap((entry) =>
              entry &&
              typeof entry === "object" &&
              !Array.isArray(entry) &&
              text(entry.rule)
                ? [
                    {
                      path: text(entry.path),
                      line:
                        Number.isSafeInteger(entry.line) && entry.line > 0
                          ? entry.line
                          : 0,
                      rule: text(entry.rule),
                      detail: text(entry.detail),
                      confidence: text(entry.confidence) || "high",
                    },
                  ]
                : [],
            )
          : [];
        return {
          result: parsed.result,
          evidence: parsed.evidence,
          failed,
          staticOnly,
          checks,
          suggestions,
          review,
          incomplete:
            parsed.incomplete === true ||
            failed ||
            staticOnly ||
            review.length > 0,
        };
      }
    } catch {
      // Fall back to legacy warning prefixes for older verification events without JSON detail.
    }
  }
  const text = event.text ?? "";
  const failed = /^Failed · /m.test(text);
  const gap =
    /^(Unverified · |No tests ran · |Exited successfully, test count unknown · |No recognised check · |Review debug markers · |Review warning · |Partial scan\.)/m.test(
      text,
    );
  return {
    result: "none",
    evidence: "none",
    failed,
    staticOnly: false,
    checks: [],
    suggestions: [],
    review: [],
    incomplete: failed || gap,
  };
}

function changeEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
  const text = (value) => (typeof value === "string" ? value : null);
  const path = text(entry.path),
    operation = text(entry.operation),
    confidence = text(entry.confidence),
    origin = text(entry.origin);
  if (!path || !operation || !confidence || !origin) return;
  return {
    path,
    operation,
    confidence,
    origin,
    before: text(entry.before) ?? "",
    current: text(entry.current) ?? "",
    revision: text(entry.revision) ?? "",
    complete: entry.complete !== false,
  };
}

function changeSummary(event) {
  try {
    const parsed = JSON.parse(event.detail ?? "");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return null;
    if (!Array.isArray(parsed.direct) || !Array.isArray(parsed.observed))
      return null;
    const map = (list) => {
      const out = [];
      for (const item of list) {
        const entry = changeEntry(item);
        if (!entry || !["tool", "observed"].includes(entry.origin)) return null;
        out.push(entry);
      }
      return out;
    };
    const direct = map(parsed.direct),
      observed = map(parsed.observed);
    if (!direct || !observed) return null;
    const truncated = parsed.truncated === true;
    const partial = parsed.partial === true || truncated;
    return {
      direct,
      observed,
      truncated,
      partial,
      incomplete:
        partial ||
        direct.some((entry) => !entry.complete) ||
        observed.some((entry) => !entry.complete),
    };
  } catch {
    return null;
  }
}

// The server records checks as text and structured detail. Keep the report
// intact and surface its warnings ahead of it. Neither the report nor the
// write list binds a check to the checkout as it exists now.
export function turnReview(snapshot, row) {
  if (
    snapshot.work !== true ||
    row.kind !== "session" ||
    row.id !== snapshot.selected ||
    row.active !== true ||
    !(row.role >= 2) ||
    row.running !== false
  )
    return;
  const start = snapshot.events.findLastIndex(startsTurn);
  if (start < 0) return;
  const events = snapshot.events.slice(start);
  if (
    events.some(
      (e, i) => !Number.isSafeInteger(e.id) || e.id <= (events[i - 1]?.id ?? 0),
    )
  )
    return;
  const machine = events.filter((e) => e.author === 0);
  const [outcome] = activity(row, { selected: row.id, events });
  if (!["Finished", "Stopped", "Failed"].includes(outcome)) return;
  const verifications = machine.filter((e) => e.kind === "verification");
  const reports = verifications.map((e) => e.text);
  const summaries = verifications.map(verificationSummary);
  const drift = machine.filter((e) => e.kind === "drift").map((e) => e.text);
  const changes = {
    direct: [],
    observed: [],
    truncated: false,
    partial: false,
    incomplete: false,
  };
  for (const event of machine.filter((e) => e.kind === "changes")) {
    const summary = changeSummary(event);
    if (!summary) {
      changes.incomplete = true;
      continue;
    }
    changes.direct.push(...summary.direct);
    changes.observed.push(...summary.observed);
    changes.truncated ||= summary.truncated;
    changes.partial ||= summary.partial;
    changes.incomplete ||= summary.incomplete;
  }
  const run =
    snapshot.lastRun?.folder === snapshot.folder ? snapshot.lastRun : undefined;
  const failed = summaries.some((s) => s.failed);
  const staticOnly = summaries.some((s) => s.staticOnly);
  const evidence = summaries.some((s) => s.evidence === "tests")
    ? "tests"
    : summaries.some((s) => s.evidence === "static")
      ? "static"
      : "none";
  const result =
    summaries.length === 0
      ? "none"
      : failed
        ? "failed"
        : summaries.some((s) => s.result === "unverified")
          ? "unverified"
          : staticOnly
            ? "static_only"
            : summaries.some((s) => s.result === "unsupported")
              ? "unsupported"
              : summaries.some((s) => s.result === "partial")
                ? "partial"
                : summaries.some((s) => s.result === "tested")
                  ? "tested"
                  : summaries.some((s) => s.result === "static")
                    ? "static"
                    : "none";
  const lastReport = machine.findLastIndex((e) => e.kind === "verification");
  const laterActivity =
    lastReport >= 0 &&
    machine
      .slice(lastReport + 1)
      .some((e) => ["tool", "tool-error", "drift"].includes(e.kind));
  const incomplete =
    outcome !== "Finished" ||
    failed ||
    summaries.some((s) => s.incomplete) ||
    machine.some(
      (e) =>
        e.kind === "notice" &&
        e.text ===
          "Verification was interrupted. This is the last complete answer.",
    ) ||
    laterActivity;
  return {
    outcome,
    result,
    evidence,
    staticOnly,
    failed,
    incomplete,
    reports,
    checks: summaries.flatMap((s) => s.checks ?? []),
    suggestions: summaries.flatMap((s) => s.suggestions ?? []),
    review: summaries.flatMap((s) => s.review ?? []),
    drift,
    changes,
    run,
  };
}

function textPart(tag, value, cls) {
  const el = document.createElement(tag);
  el.textContent = value;
  if (cls) el.className = cls;
  return el;
}

export function toolRecord(event, preview, renderBlocks, copy) {
  const { input, target, incomplete } = toolFields(event);
  const failed = event.kind === "tool-error";
  const record = document.createElement("details");
  record.className = failed ? "tool error" : "tool";
  record.dataset.event = event.id;
  const summary = document.createElement("summary");
  summary.append(textPart("strong", verbs.get(event.name) || event.name));
  if (target) {
    const short = target.length > 96 ? target.slice(0, 95) + "…" : target;
    summary.append(" ", textPart("code", short, "toolTarget"));
  }
  summary.append(" ", textPart("small", failed ? "Failed" : "Finished"));
  if (failed)
    summary.append(
      textPart(
        "span",
        event.text.split("\n", 1)[0].slice(0, 200) || "Details unavailable.",
        "failure",
      ),
    );
  record.append(summary);
  if (!event.detail && !event.text) {
    record.append(textPart("p", "Details require machine access."));
    return record;
  }
  function section(title, value) {
    const header = textPart("h3", title);
    if (value) {
      const button = textPart("button", "Copy", "small");
      button.type = "button";
      button.setAttribute("aria-label", "Copy " + title.toLowerCase());
      button.addEventListener("click", () => copy(value, button));
      header.append(button);
    }
    record.append(header);
  }
  section("Inputs", input);
  if (input) {
    const blocks = preview({
      title: "Allow " + event.name + "?",
      message: input,
    });
    renderBlocks(record, blocks ?? [["Recorded input", input]]);
  } else if (incomplete && !/"withheld"\s*:/.test(event.detail)) {
    renderBlocks(record, [["Incomplete recorded input", event.detail]]);
  } else record.append(textPart("p", "Input unavailable."));
  section("Result", event.text);
  const result = textPart("pre", event.text);
  result.tabIndex = 0;
  result.setAttribute("role", "region");
  result.setAttribute("aria-label", "Result");
  if (!event.text) result.setAttribute("aria-description", "Empty");
  record.append(result);
  return record;
}

// Keep a lone result mounted when a second result arrives. Never close
// a disclosure under a reader inspecting the first result.
function toolSeries(series, category, records) {
  if (!series) {
    series = document.createElement("details");
    series.dataset.first = records[0].id;
    series.append(document.createElement("summary"));
  }
  const summary = series.firstElementChild;
  const single = records.length === 1;
  if (single) series.open = true;
  else if (summary.hidden)
    series.open =
      !!series.querySelector("details[open], :focus") ||
      series.contains(getSelection()?.anchorNode);
  summary.hidden = single;
  series.classList.toggle("toolGroup", !single);
  const label = single ? "" : records.length + " " + category;
  if (summary.textContent !== label) summary.textContent = label;
  return series;
}

function place(parent, previous, node) {
  const cursor = previous
    ? previous.nextElementSibling
    : parent.firstElementChild;
  if (node !== cursor) parent.insertBefore(node, cursor);
  return node;
}

function sameEvent(old, next) {
  return (
    old === next ||
    (Object.keys(old).length === Object.keys(next).length &&
      Object.keys(old).every((k) => next[k] === old[k]))
  );
}

// Leave unchanged nodes in their original DOM position. Replacing the list
// on every snapshot loses text selection, focus and open tool evidence.
export function reconcileTranscript(log, events, controls, render) {
  const existing = new Map(
    [...log.querySelectorAll("[data-event]")].map((node) => [
      Number(node.dataset.event),
      node,
    ]),
  );
  const runs = new Map(
    [...log.querySelectorAll("[data-first]")].map((node) => [
      Number(node.dataset.first),
      node,
    ]),
  );
  let previous;
  for (const { category, records } of transcriptGroups(events)) {
    let series, child;
    if (category) {
      const first = records[0].id;
      series = toolSeries(runs.get(first), category, records);
      runs.delete(first);
      previous = place(log, previous, series);
      child = series.firstElementChild;
    }
    for (const event of records) {
      let node = existing.get(event.id);
      existing.delete(event.id);
      const enabled = controls(event);
      if (
        !node ||
        node._controls !== enabled ||
        !sameEvent(node._event, event)
      ) {
        const next = render(event);
        next._controls = enabled;
        if (node?.open && next.matches("details")) next.open = true;
        node?.replaceWith(next);
        node = next;
      }
      node._event = event;
      if (series) child = place(series, child, node);
      else previous = place(log, previous, node);
    }
  }
  for (const stale of existing.values()) stale.remove();
  for (const stale of runs.values()) stale.remove();
}
