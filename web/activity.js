// The tree has no turn history. Only the selected session has a transcript,
// a planning status and the current approval deadline.
export function activity(row, snapshot, now = performance.now()) {
  if (row?.kind !== "session") return [];
  const selected = row.id === snapshot.selected;
  const reviewer =
    snapshot.work === true && row.active === true && row.role >= 2;
  const waiting =
    reviewer &&
    row.running === true &&
    row.awaitingTool === true &&
    (!selected ||
      (snapshot.live?.dialogs?.length > 0 &&
        snapshot.live.approvalDeadline > now));
  const request = reviewer && row.pending > 0 && row.pendingEvent > 0;
  let label = "Unknown";
  if (waiting) label = "Needs you";
  else if (row.running === true)
    label =
      selected && snapshot.status === "Planning · Read-only tools"
        ? "Planning"
        : "Working";
  else if (row.running === false) {
    label = "Ready";
    if (selected) {
      const result = snapshot.events?.findLast(
        (event) =>
          event.author === 0 &&
          (["error", "recovery", "assistant"].includes(event.kind) ||
            (event.kind === "notice" && event.text === "Stopped.")),
      );
      if (result?.kind === "notice") label = "Stopped";
      else if (
        result?.kind === "assistant" &&
        !result.text?.startsWith("[Interrupted response]")
      )
        label = "Finished";
      else if (result) label = "Failed";
      else if (!snapshot.events) label = "Unknown";
    }
  }
  return request && !waiting ? [label, "Needs you"] : [label];
}

// A request can accompany a failed or stopped turn. Never treat a second
// label as evidence of completion, or read an interrupted reply as complete.
export function replyAnnouncement(labels, reply) {
  const [primary, ...other] = labels;
  const result =
    reply.kind === "error"
      ? "Failed"
      : primary === "Finished"
        ? "Reply complete"
        : primary || "New response";
  return [result, ...other, reply.text.slice(0, 240)].join(". ");
}

const patterns = {
  Ready: "ooooooooo",
  Planning: "xxx...xxx",
  Working: "..x.x.x..",
  "Needs you": "x.xx.xx.x",
  Finished: "xxxxxxxxx",
  Failed: "x.x.x.x.x",
  Stopped: "....x....",
  Unknown: ".........",
};

export function activityMarks(labels) {
  return labels
    .map((label) => {
      const cells = Array.from(patterns[label], (cell, index) => {
        if (cell === ".") return "";
        const x = 1 + (index % 3) * 5;
        const y = 1 + Math.floor(index / 3) * 5;
        const outline =
          cell === "o"
            ? ' fill="none" stroke="currentColor" stroke-width="1"'
            : "";
        return `<rect x="${x}" y="${y}" width="4" height="4"${outline}/>`;
      }).join("");
      return `<span class="activity${label === "Needs you" ? " attention" : ""}"><svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true">${cells}</svg>${label}</span>`;
    })
    .join("");
}
