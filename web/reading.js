// Leave browser history to the workspace. A reading position belongs only
// to the mounted conversation, including while its review pane is visible.
export function setupReader(log, navigation) {
  const [previous, next, latest] = navigation.children;
  let following = true,
    width = 0,
    height = 0,
    anchor,
    jumped,
    end,
    prompts = [];
  const bottom = () => log.scrollHeight - log.scrollTop - log.clientHeight <= 2;
  const top = () => log.getBoundingClientRect().top;
  // More text or a relayout can leave a gap below a reader who has not moved.
  // Only a change of position from the end stops following.
  const stayed = () => following && Math.abs(log.scrollTop - end) < 1;

  // Rows are in document order. Only measure the handful needed to find
  // the viewport boundary, even in a long, expanded transcript.
  function firstAfter(rows, y, edge) {
    let low = 0,
      high = rows.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (rows[mid].getBoundingClientRect()[edge] > y) high = mid;
      else low = mid + 1;
    }
    return low;
  }

  function targets() {
    if (following) return { before: prompts.at(-1) };
    // At the bottom the browser clamps scrollTop, so several prompts may
    // share a scroll position. Traverse from the requested one until moved.
    const index = jumped ? prompts.indexOf(jumped.entry) : -1;
    if (index >= 0)
      return { before: prompts[index - 1], after: prompts[index + 1] };
    const y = top();
    const before = prompts[firstAfter(prompts, y - 1, "top") - 1];
    const after = prompts[firstAfter(prompts, y + 1, "top")];
    return { before, after };
  }

  function controls() {
    navigation.hidden = log.hidden || (following && prompts.length < 2);
    if (navigation.hidden) return;
    const { before, after } = targets();
    previous.hidden = next.hidden = !prompts.length;
    previous.disabled = !before;
    next.disabled = !after;
    latest.hidden = following;
  }

  // Scroll events may be delivered after a state response. Sample the
  // position before rendering as well as when the reader moves.
  function capture() {
    if (log.hidden || !log.clientHeight) return;
    if (following && (bottom() || stayed())) return;
    following = false;
    const y = top();
    const rows = log.firstElementChild?.children;
    if (!rows) return;
    let entry =
      rows[firstAfter(rows, y + 1, "bottom")] ??
      log.querySelector(".live:not([hidden])");
    if (!entry) return;
    if (entry.matches(".toolGroup[open]")) {
      const child = entry.children[firstAfter(entry.children, y + 1, "bottom")];
      if (child && child.getBoundingClientRect().top <= y + 1) entry = child;
    }
    return { entry, offset: entry.getBoundingClientRect().top - y };
  }

  function restore(saved) {
    if (log.hidden) return;
    controls();
    align(saved);
  }
  function align(saved) {
    if (following) {
      log.scrollTop = log.scrollHeight;
      end = log.scrollTop;
    } else if (saved?.entry.isConnected && !saved.entry.hidden) {
      log.scrollTop +=
        saved.entry.getBoundingClientRect().top - top() - saved.offset;
    }
    if (jumped) jumped.at = log.scrollTop;
    anchor = following ? undefined : capture();
  }
  function toLatest() {
    following = true;
    jumped = undefined;
    restore();
  }
  function reveal(entry) {
    if (!entry) return;
    following = false;
    controls();
    log.scrollTop += entry.getBoundingClientRect().top - top();
    jumped = { entry, at: log.scrollTop };
    entry.tabIndex = -1;
    entry.focus({ preventScroll: true });
    anchor = capture();
    controls();
  }
  previous.onclick = () => reveal(targets().before);
  next.onclick = () => reveal(targets().after);
  latest.onclick = () => {
    toLatest();
    log.focus({ preventScroll: true });
  };
  log.addEventListener("scroll", () => {
    if (log.hidden || log.clientWidth !== width || log.clientHeight !== height)
      return;
    if (jumped && Math.abs(jumped.at - log.scrollTop) < 1) return;
    jumped = undefined;
    if (bottom()) {
      following = true;
      end = log.scrollTop;
    } else following = stayed();
    controls();
    anchor = capture();
  });
  new ResizeObserver(() => {
    width = log.clientWidth;
    height = log.clientHeight;
    if (!height) return;
    // Keep the text anchored now. Revealing Latest takes space from the
    // observed transcript, so change the navigation on the next frame.
    align(anchor);
    requestAnimationFrame(controls);
  }).observe(log);

  function rendered(saved, changed) {
    if (changed)
      prompts = [...log.querySelectorAll(".committed .entry.prompt")];
    restore(saved);
  }
  function reset() {
    prompts = [];
    anchor = jumped = undefined;
    following = true;
    navigation.hidden = true;
  }
  return { capture, restore, rendered, toLatest, reset, reveal };
}

const steps = new Map([
  ["read", "Reading a file"],
  ["edit", "Editing a file"],
  ["write", "Writing a file"],
  ["code_search", "Searching code"],
  ["bash", "Running a command"],
  ["review_changes", "Comparing changes"],
  ["file_outline", "Reading an outline"],
  ["repo_map", "Mapping the project"],
  ["find_definition", "Finding a definition"],
  ["find_references", "Finding references"],
]);

// Snapshots supply a turn identity, not a start time or model-wait signal.
// Measure only the time observed in this view. The clock is never live text.
export function liveClock(announce) {
  let timer,
    turn,
    start,
    node,
    label,
    waiting = false,
    model,
    explained = "";
  function stop() {
    clearInterval(timer);
    timer = turn = node = undefined;
    explained = "";
  }
  function tick() {
    if (!node.isConnected) {
      stop();
      return;
    }
    const seconds = Math.floor((performance.now() - start) / 1000);
    const slow = seconds >= 3 && waiting;
    const step = node.querySelector(".liveStep");
    const text =
      slow && seconds >= 10 && model
        ? "Waiting for " + model
        : slow
          ? "No reply yet"
          : label;
    if (step.textContent !== text) step.textContent = text;
    const time = node.querySelector("[role=timer]");
    const value =
      " · " +
      Math.floor(seconds / 60) +
      ":" +
      String(seconds % 60).padStart(2, "0") +
      " in view";
    if (time.textContent !== value) time.textContent = value;
    if (slow && explained !== text) {
      explained = text;
      announce(text);
    }
  }
  function show(tail, live, status) {
    if (turn !== live.turn || node !== tail) {
      stop();
      node = tail;
      turn = live.turn;
      start = performance.now();
      timer = setInterval(tick, 1000);
    }
    const reviewing = live.dialogs.length > 0;
    label = reviewing
      ? "Waiting for review"
      : live.tool
        ? steps.get(live.tool) || live.tool
        : live.partial
          ? "Replying"
          : status;
    waiting = !reviewing && !live.tool && !live.partial && !live.progress;
    model = live.waitingForModel && live.turn && live.model;
    tick();
  }
  return { show, stop };
}
