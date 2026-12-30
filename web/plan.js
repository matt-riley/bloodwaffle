// Compare the authorized text as lines. Keep the two complete sources
// separate from the annotations so selecting the plan never includes signs.
function compare(before, after) {
  const a = before.split("\n"),
    b = after.split("\n");
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (start < endA && start < endB && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const left = a.slice(start, endA),
    right = b.slice(start, endB);
  const oldLines = [],
    newLines = [];
  // Bound memory and work on large or entirely rewritten plans. A contiguous
  // replacement still shows every changed line in order on both sides.
  const columns = right.length + 1;
  const block = (left.length + 1) * columns > 250000;
  if (block) {
    return {
      oldLines: left.map((s) => "− " + s),
      newLines: right.map((s) => "+ " + s),
      block,
    };
  }
  const table = new Uint32Array((left.length + 1) * columns);
  for (let i = left.length - 1; i >= 0; i--)
    for (let j = right.length - 1; j >= 0; j--) {
      const k = i * columns + j;
      table[k] =
        left[i] === right[j]
          ? 1 + table[k + columns + 1]
          : Math.max(table[k + columns], table[k + 1]);
    }
  for (let i = 0, j = 0; i < left.length || j < right.length;) {
    const k = i * columns + j;
    if (i < left.length && j < right.length && left[i] === right[j]) {
      oldLines.push("  " + left[i++]);
      newLines.push("  " + right[j++]);
    } else if (
      j === right.length ||
      (i < left.length && table[k + columns] >= table[k + 1])
    ) {
      oldLines.push("− " + left[i++]);
    } else {
      newLines.push("+ " + right[j++]);
    }
  }
  return { oldLines, newLines, block };
}

function node(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}

function source(label, text) {
  const pre = node("pre", text);
  pre.tabIndex = 0;
  pre.setAttribute("role", "region");
  pre.setAttribute("aria-label", label);
  return pre;
}

export function planSources(container, plan, text, history, current) {
  const original = node("details");
  original.append(
    node("summary", "Plan source"),
    source("Source for v" + plan.version, text),
  );
  container.append(original);
  if (plan.version <= 1) return;
  const unavailable = () => {
    if (current())
      container.append(node("p", "Earlier revisions are unavailable."));
  };
  history(0)
    .then(({ versions }) => {
      if (!current()) return;
      if (versions.at(-1)?.version !== plan.version) return unavailable();
      const earlier = versions
        .filter((v) => v.version > 0 && v.version < plan.version)
        .reverse();
      if (!earlier.length) return;
      const comparison = node("details");
      const label = node("label", "Earlier revision ");
      const select = node("select");
      for (const entry of earlier)
        select.add(new Option("v" + entry.version, String(entry.version)));
      label.append(select);
      const output = node("div");
      const feedback = node("p");
      feedback.setAttribute("role", "status");
      comparison.append(
        node("summary", "Compare revisions"),
        label,
        feedback,
        output,
      );
      container.prepend(comparison);
      let load = 0,
        displayed;
      async function compareWith() {
        const version = Number(select.value);
        if (!comparison.open || !current() || version === displayed) return;
        const request = ++load;
        output.replaceChildren();
        feedback.textContent = "Reading v" + version + "…";
        try {
          const result = await history(version);
          if (!current() || request !== load) return;
          if (
            result.versions.at(-1)?.version !== plan.version ||
            !result.versions.some((v) => v.version === version)
          ) {
            feedback.textContent =
              "Revisions changed. Refresh before comparing.";
            return;
          }
          const { oldLines, newLines, block } = compare(result.text, text);
          const versions = node("div");
          versions.className = "planVersions";
          for (const [title, lines] of [
            ["Earlier v" + version + " · Removed (−)", oldLines],
            ["Current v" + plan.version + " · Added (+)", newLines],
          ]) {
            const section = node("section");
            section.append(
              node("h3", title),
              source(
                title,
                lines.length ? lines.join("\n") : "No changed lines.",
              ),
            );
            versions.append(section);
          }
          feedback.textContent = block
            ? "Large revision. The changed section is shown as one replacement."
            : oldLines.length || newLines.length
              ? "Showing the changed section."
              : "These revisions are identical.";
          const prior = node("details");
          prior.append(
            node("summary", "Earlier source · v" + version),
            source("Source for v" + version, result.text),
          );
          output.append(versions, prior);
          displayed = version;
        } catch {
          if (current() && request === load)
            feedback.textContent = "This earlier revision is unavailable.";
        }
      }
      comparison.ontoggle = compareWith;
      select.onchange = () => {
        displayed = undefined;
        compareWith();
      };
    })
    .catch(unavailable);
}
