import { sourceBlock } from "./prose.js";

function element(tag, name, text) {
  const node = document.createElement(tag);
  if (name) node.className = name;
  if (text) node.textContent = text;
  return node;
}

function treeKeys(tree, activate) {
  function focus(item) {
    if (!item) return;
    tree.querySelector('[tabindex="0"]')?.setAttribute("tabindex", "-1");
    item.tabIndex = 0;
    item.focus();
  }
  tree.onkeydown = (event) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey)
      return;
    const item = event.target.closest('[role="treeitem"]');
    if (!item) return;
    const expanded = item.getAttribute("aria-expanded");
    const rows = [...tree.querySelectorAll('[role="treeitem"]')].filter(
      (row) => row.getClientRects().length,
    );
    const index = rows.indexOf(item);
    switch (event.key) {
      case "ArrowUp":
        focus(rows[index - 1]);
        break;
      case "ArrowDown":
        focus(rows[index + 1]);
        break;
      case "Home":
        focus(rows[0]);
        break;
      case "End":
        focus(rows.at(-1));
        break;
      case "ArrowRight":
        if (expanded === "false") activate(item);
        else if (expanded === "true") focus(rows[index + 1]);
        break;
      case "ArrowLeft":
        if (expanded === "true") activate(item);
        else focus(item.parentElement.closest('[role="treeitem"]'));
        break;
      case "Enter":
      case " ":
        activate(item);
        break;
      default:
        return;
    }
    event.preventDefault();
  };
  return focus;
}

export function fileTree(
  el,
  { read, actions, icon, statuses, back, upload, root },
) {
  el.classList.add("filesLayout");
  const browser = element("div", "fileBrowser");
  const preview = element("section", "filePreview");
  const listing = element("div", "fileListing");
  const tree = element("div", "fileTree");
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "Project files");
  const filter = element("input");
  filter.type = "search";
  filter.placeholder = "Filter loaded names";
  filter.setAttribute("aria-label", filter.placeholder);
  const none = element("p", "blank", "No matching loaded names.");
  none.hidden = true;
  const location = element("p", "fileLocation");
  const controls = element("div", "file-actions");
  controls.innerHTML = upload;
  const entries = new Map();
  let selected,
    shown,
    currentFolder = "",
    request = 0;
  browser.append(filter, location, controls, listing);
  listing.append(tree, none);
  preview.hidden = true;
  el.append(browser, preview);

  function chooseFolder(path) {
    currentFolder = path;
    location.textContent = [root, ...path.split("/").filter(Boolean)].join(
      " / ",
    );
  }

  function applyFilter() {
    const query = filter.value.trim().toLowerCase();
    let matches = 0;
    for (const [item, entry] of [...entries].reverse()) {
      const match = entry.name.toLowerCase().includes(query);
      if (match) matches++;
      item.hidden =
        !match &&
        !entry.group?.querySelector('[role="treeitem"]:not([hidden])');
      if (entry.group) {
        const expanded = entry.open || !!query;
        entry.group.hidden = !expanded;
        if (item.hasAttribute("aria-expanded")) setOpen(item, entry, expanded);
      }
    }
    none.hidden = !query || matches > 0;
    const tab = tree.querySelector('[tabindex="0"]');
    if (!tab?.getClientRects().length && browser.getClientRects().length) {
      if (tab) tab.tabIndex = -1;
      const first = [...entries.keys()].find(
        (item) => item.getClientRects().length,
      );
      if (first) first.tabIndex = 0;
    }
  }
  filter.oninput = applyFilter;

  function setOpen(item, entry, open) {
    if (item.getAttribute("aria-expanded") === String(open)) return;
    item.setAttribute("aria-expanded", String(open));
    entry.group.hidden = !open;
    entry.arrow.innerHTML = icon(open ? "down" : "right");
  }

  async function load(group, path, item) {
    const loading = element("p", "dim", "Reading folder…");
    group.replaceChildren(loading);
    try {
      const result = await read(path);
      if (!result || !loading.isConnected) return;
      if (!result.directory) throw new Error("This folder is now a file.");
      const files = result.files.filter((f) => f.name.toLowerCase() !== ".git");
      files.sort(
        (a, b) =>
          Number(b.directory) - Number(a.directory) ||
          a.name.localeCompare(b.name),
      );
      const rows = document.createDocumentFragment();
      if (result.truncated) {
        const note = element(
          "p",
          "dim",
          "Showing only the first 5,000 entries. This folder has more items.",
        );
        note.setAttribute("role", "status");
        rows.append(note);
      }
      if (files.length < result.files.length)
        rows.append(element("p", "dim", "Git internals hidden."));
      if (!files.length && !result.files.length)
        rows.append(element("p", "blank", "Empty folder"));
      for (const file of files) {
        const child = element("div", "fileItem");
        const id = path ? path + "/" + file.name : file.name;
        const row = element("button", "row");
        row.type = "button";
        row.tabIndex = -1;
        row.dataset.act = file.directory ? "folder" : "path";
        row.dataset.id = id;
        row.title = id;
        row.setAttribute("aria-label", file.name);
        child.setAttribute("role", "treeitem");
        child.setAttribute("aria-label", file.name);
        child.tabIndex = -1;
        const level = item ? entries.get(item).level + 1 : 0;
        const entry = {
          path: id,
          name: file.name,
          directory: file.directory,
          level,
        };
        row.style.setProperty("--depth", Math.min(level, 5));
        if (file.directory) {
          entry.arrow = element("span", "disclosure");
          entry.arrow.innerHTML = icon("right");
          row.append(entry.arrow);
          child.setAttribute("aria-expanded", "false");
        }
        row.insertAdjacentHTML(
          "beforeend",
          icon(file.directory ? "folder" : "file"),
        );
        row.append(element("span", "ellipsis", file.name));
        const status = statuses.get(id);
        if (status) {
          child.setAttribute("aria-description", status);
          row.append(element("small", "", status));
        }
        child.append(row);
        rows.append(child);
        entries.set(child, entry);
      }
      group.replaceChildren(rows);
      if (item && !files.length) {
        item.removeAttribute("aria-expanded");
        entries.get(item).arrow.replaceChildren();
      } else if (item) setOpen(item, entries.get(item), true);
      applyFilter();
    } catch (error) {
      if (!loading.isConnected) return;
      group.replaceChildren(
        problem("Cannot list this folder. Refresh to try again.", error),
      );
    }
  }

  // Reveal the whole line in place. It is a position in the current file,
  // which can have moved on since somebody referred to it.
  function revealLine(pre, text, line) {
    const note = element("p", "dim", "Line " + line.toLocaleString());
    note.setAttribute("role", "status");
    pre.closest(".fence").before(note);
    const lines = text.split("\n");
    if (line > lines.length - Number(text.endsWith("\n"))) {
      note.textContent += " is past the end of this file. It may have changed.";
      return;
    }
    const start = lines
      .slice(0, line - 1)
      .reduce((n, value) => n + value.length + 1, 0);
    const mark = element("mark", "evidenceLine", lines[line - 1] || " ");
    const code = pre.querySelector("code");
    code.replaceChildren(
      text.slice(0, start),
      mark,
      text.slice(start + lines[line - 1].length),
    );
    mark.scrollIntoView({ block: "center" });
  }

  async function openFile(item, entry, line) {
    const serial = ++request;
    selected?.removeAttribute("aria-current");
    selected = item;
    shown = { entry, line };
    item?.setAttribute("aria-current", "true");
    const heading = element(
      "h3",
      "fileLocation",
      entry.path.split("/").join(" / "),
    );
    heading.tabIndex = -1;
    preview.hidden = back.hidden = false;
    el.classList.add("previewing");
    preview.replaceChildren(heading, element("p", "dim", "Reading file…"));
    heading.focus();
    preview.scrollTop = 0;
    try {
      const result = await read(entry.path);
      if (!result || serial !== request || !heading.isConnected) return;
      if (result.directory) throw new Error("This file is now a folder.");
      preview.lastChild.remove();
      actions(preview, entry.path, result);
      if (result.preview) preview.append(element("p", "blank", result.preview));
      else if (!result.text)
        preview.append(element("p", "blank", "Empty file"));
      else {
        const pre = element("pre", "fileSource", result.text);
        preview.append(pre);
        sourceBlock(pre, entry.name);
        if (line) revealLine(pre, result.text, line);
      }
    } catch (error) {
      if (serial !== request || !heading.isConnected) return;
      preview.replaceChildren(
        heading,
        problem("Cannot open this file. Refresh to try again.", error),
      );
    }
  }

  function activate(item) {
    const entry = entries.get(item);
    if (!entry || !el.isConnected) return;
    focus(item);
    if (!entry.directory) return openFile(item, entry);
    if (entry.group) {
      if (!item.hasAttribute("aria-expanded")) return chooseFolder(entry.path);
      entry.open = entry.group.hidden;
      setOpen(item, entry, entry.open);
      chooseFolder(
        entry.open ? entry.path : entry.path.split("/").slice(0, -1).join("/"),
      );
      return;
    }
    entry.group = element("div", "fileGroup");
    entry.group.setAttribute("role", "group");
    item.append(entry.group);
    entry.open = true;
    setOpen(item, entry, true);
    chooseFolder(entry.path);
    return load(entry.group, entry.path, item);
  }
  const focus = treeKeys(tree, activate);
  chooseFolder("");
  load(tree, "");
  return {
    activate,
    show: (path, line) =>
      openFile(null, { path, name: path.split("/").at(-1) }, line),
    folder: () => currentFolder,
    back() {
      request++;
      preview.hidden = back.hidden = true;
      preview.replaceChildren();
      el.classList.remove("previewing");
      if (selected?.getClientRects().length) focus(selected);
      else filter.focus();
    },
    refresh() {
      if (!preview.hidden) return openFile(selected, shown.entry, shown.line);
      const item = [...entries.keys()].find(
        (item) => entries.get(item).path === currentFolder,
      );
      const group = entries.get(item)?.group || tree;
      for (const row of group.querySelectorAll('[role="treeitem"]'))
        entries.delete(row);
      return load(group, currentFolder, item);
    },
  };
}

function problem(message, error) {
  const panel = element("div", "reviewProblem");
  const details = element("details");
  details.append(
    element("summary", "", "Details"),
    element("pre", "", error.message),
  );
  panel.append(element("p", "error", message), details);
  return panel;
}

export function gitStatus(status) {
  if (status === "??") return "Untracked";
  if (status === "!!") return "Ignored";
  if (/^(DD|AU|UD|UA|DU|AA|UU)$/.test(status)) return "Conflict";
  if (status.length === 1)
    return { A: "Added", D: "Deleted", M: "Modified" }[status] || status;
  return (
    ["Staged", "Unstaged"]
      .filter((_, i) => status[i] && status[i] !== " ")
      .join(" · ") || "Changed"
  );
}

function hunkHeader(line) {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: |$)/.exec(line);
  if (!match) return null;
  const old = Number(match[1]),
    next = Number(match[3]);
  const before = Number(match[2] ?? 1),
    after = Number(match[4] ?? 1);
  if (
    ![old, next, before, after, old + before, next + after].every(
      Number.isSafeInteger,
    ) ||
    (!old && before) ||
    (!next && after)
  )
    return null;
  return { old, next, before, after };
}

// Pages have byte offsets. A very long line can straddle a page, so its
// fragments stay unnumbered until a fresh header establishes both sides.
function parsePatch(result, previous) {
  const lines = result.patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const page = {
    ...result,
    rows: [],
    partial: previous?.partial || false,
    hunk: previous?.hunk && { ...previous.hunk },
    fragment: result.patchTruncated && !result.patch.endsWith("\n"),
    binary: false,
  };
  let inside = !!previous?.inside;
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r$/, "");
    const row = { line };
    const fragment =
      (index === 0 && previous?.fragment) ||
      (index === lines.length - 1 && page.fragment);
    if (!fragment && line.startsWith("@@")) {
      if (page.hunk?.before || page.hunk?.after) page.partial = true;
      page.hunk = hunkHeader(line);
      if (!page.hunk) page.partial = true;
      inside = true;
      row.style = "hunk";
    } else if (fragment) {
      page.partial = true;
      page.hunk = null;
      row.style = "unknown";
    } else if (!inside) {
      if (/^(Binary files .* differ|GIT binary patch|Binary file)/i.test(line))
        page.binary = true;
      continue;
    } else if (line === "\\ No newline at end of file") {
      row.style = "note";
    } else {
      const sign = line[0];
      const old = sign === "-" || sign === " ";
      const next = sign === "+" || sign === " ";
      const hunk = page.hunk;
      row.style = sign === "-" ? "removed" : sign === "+" ? "added" : "context";
      if (
        !hunk ||
        (!old && !next) ||
        (old && !hunk.before) ||
        (next && !hunk.after)
      ) {
        page.hunk = null;
        page.partial = true;
        row.style = "unknown";
      } else {
        if (old) {
          row.old = hunk.old++;
          hunk.before--;
        }
        if (next) {
          row.next = hunk.next++;
          hunk.after--;
        }
      }
    }
    page.rows.push(row);
  }
  page.inside = inside;
  if (!page.patchTruncated && (page.hunk?.before || page.hunk?.after))
    page.partial = true;
  return page;
}

function patchButton(label) {
  const button = element("button", "small outline", label);
  button.type = "button";
  return button;
}

function sideLabel({ old, next }) {
  if (old && next) return "Old line " + old + ", new line " + next;
  return old ? "Old line " + old : "New line " + next;
}

function emphasize(before, after) {
  const a = before.textContent,
    b = after.textContent;
  if (a.length > 180 || b.length > 180) return;
  const words = (text) => text.slice(1).split(/(\s+)/);
  const old = words(a),
    next = words(b);
  if (old.length !== next.length) return;
  const changed = old.findIndex((s, i) => s !== next[i]);
  if (
    changed < 0 ||
    !old[changed] ||
    !next[changed] ||
    old.some((s, i) => i !== changed && s !== next[i]) ||
    /\s/.test(old[changed] + next[changed])
  )
    return;
  for (const [node, tokens] of [
    [before, old],
    [after, next],
  ]) {
    node.replaceChildren(
      node.textContent[0] + tokens.slice(0, changed).join(""),
      element("mark", "", tokens[changed]),
      tokens.slice(changed + 1).join(""),
    );
  }
}

function patchLines(page, choose) {
  const rows = element("div", "patchLines");
  let previous;
  for (const [index, line] of page.rows.entries()) {
    const row = element("span", line.style, line.line);
    if (line.old || line.next) {
      const content = element("span", "", line.line);
      row.replaceChildren(content);
      row.setAttribute("role", "button");
      row.tabIndex = -1;
      row.dataset.old = line.old || "";
      row.dataset.new = line.next || "";
      row.setAttribute("aria-label", sideLabel(line) + " · " + line.line);
      row.onclick = () => choose(row, line);
      if (
        line.style === "added" &&
        previous?.className === "removed" &&
        page.rows[index - 2]?.style !== "removed" &&
        page.rows[index + 1]?.style !== "added"
      )
        emphasize(previous.firstElementChild, content);
    } else if (line.style === "unknown") {
      row.setAttribute("aria-label", "Unknown line · " + line.line);
    } else if (line.style === "hunk") row.tabIndex = -1;
    rows.append(row);
    previous = row;
  }
  const first = rows.querySelector('[role="button"]');
  if (first) first.tabIndex = 0;
  rows.onkeydown = (event) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey)
      return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.target.click();
      return;
    }
    const keys = ["ArrowUp", "ArrowDown", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const lines = [...rows.querySelectorAll('[role="button"]')];
    const index = lines.indexOf(event.target);
    const target =
      event.key === "Home"
        ? lines[0]
        : event.key === "End"
          ? lines.at(-1)
          : lines[index + (event.key === "ArrowUp" ? -1 : 1)];
    if (target) {
      event.target.tabIndex = -1;
      target.tabIndex = 0;
      target.focus();
    }
  };
  return rows;
}

export function patchReview(
  el,
  first,
  { read, path, comparison, canInsert, insert, copy },
) {
  const pages = [parsePatch(first)];
  let index = 0,
    selected,
    hunk = 0,
    pending = false,
    stale = false;
  el.classList.add("patchView");
  const controls = element("div", "patchControls");
  const title = element("strong", "patchTitle", comparison);
  const navigation = element("div", "file-actions");
  const previous = patchButton("Previous hunk");
  const next = patchButton("Next hunk");
  const prevPage = patchButton("Previous page");
  const nextPage = patchButton("Next page");
  const status = element("p", "dim");
  status.setAttribute("role", "status");
  const reference = element("div", "file-actions reference");
  const lineLabel = element("span");
  const side = element("select");
  side.setAttribute("aria-label", "Reference side");
  side.append(new Option("Old", "old"), new Option("New", "next"));
  const add = patchButton("Insert reference");
  const local = patchButton("Copy reference");
  const diff = element("div", "diff");
  diff.tabIndex = 0;
  diff.setAttribute("role", "region");
  diff.setAttribute("aria-label", "Patch for " + path);
  navigation.append(previous, next, prevPage, nextPage);
  reference.append(lineLabel, side, add, local);
  controls.append(title, navigation, status, reference);
  el.replaceChildren(controls, diff);

  function updateReference() {
    reference.hidden = !selected || stale;
    if (reference.hidden) return;
    add.hidden = !canInsert();
    add.disabled = pending;
    const label =
      side.value === "old"
        ? "Old line " + selected.old
        : "New line " + selected.next;
    lineLabel.textContent = label;
  }
  function text() {
    const name = /[\u0000-\u001f\u007f]/.test(path)
      ? JSON.stringify(path)
      : path;
    return name + " · " + lineLabel.textContent.toLowerCase();
  }
  local.onclick = () => copy(text(), local);
  side.onchange = updateReference;
  add.onclick = async () => {
    if (!selected || pending || stale) return;
    pending = add.disabled = true;
    try {
      await insert(text());
    } finally {
      pending = false;
      updateReference();
    }
  };

  function choose(row, line) {
    diff
      .querySelector('[aria-pressed="true"]')
      ?.removeAttribute("aria-pressed");
    diff.querySelector('[tabindex="0"]')?.setAttribute("tabindex", "-1");
    row.setAttribute("aria-pressed", "true");
    row.tabIndex = 0;
    row.focus({ preventScroll: true });
    selected = line;
    side.hidden = !(line.old && line.next);
    side.value = line.next ? "next" : "old";
    updateReference();
  }

  function buttons() {
    const page = pages[index];
    const headers = diff.querySelectorAll(".hunk");
    previous.disabled = pending || stale || (!index && hunk <= 0);
    next.disabled =
      pending || stale || (hunk >= headers.length - 1 && !page.patchTruncated);
    previous.hidden = next.hidden = !page.inside;
    prevPage.hidden = !index;
    nextPage.hidden = !page.patchTruncated;
    prevPage.disabled = nextPage.disabled = pending || stale;
  }
  function show(pageIndex, target = 0) {
    index = pageIndex;
    selected = null;
    updateReference();
    const page = pages[index];
    const rows = patchLines(page, choose);
    const raw = element("details", "rawPatch");
    raw.append(
      element("summary", "", "Raw patch and metadata"),
      element("pre", "", page.patch),
    );
    diff.replaceChildren(rows);
    if (page.patch) diff.append(raw);
    if (!page.patch) status.textContent = "This file no longer has changes.";
    else if (page.binary)
      status.textContent = "Binary file · No text comparison.";
    else if (!page.inside && !page.partial)
      status.textContent = "File metadata only.";
    else if (page.partial)
      status.textContent =
        "Partial patch · Unknown line numbers are marked with ?.";
    else if (page.patchTruncated)
      status.textContent = "More of this patch is available.";
    else status.textContent = "";
    if (page.patchTruncated || index) {
      title.textContent = comparison + " · Page " + (index + 1);
    } else if (page.inside && !page.partial && !page.binary) {
      const count = (style) =>
        page.rows.filter((row) => row.style === style).length;
      title.textContent =
        comparison + " · +" + count("added") + " −" + count("removed");
    }
    const headings = rows.querySelectorAll(".hunk");
    hunk = target < 0 ? headings.length - 1 : target;
    const header = headings[hunk];
    diff.scrollTop = header ? header.offsetTop : 0;
    if (header && pending) header.focus({ preventScroll: true });
    buttons();
  }

  async function move(direction, byHunk) {
    if (pending || stale) return;
    const headings = diff.querySelectorAll(".hunk");
    const target = hunk + direction;
    if (byHunk && headings[target]) {
      selected = null;
      updateReference();
      diff
        .querySelector('[aria-pressed="true"]')
        ?.removeAttribute("aria-pressed");
      hunk = target;
      diff.scrollTop = headings[hunk].offsetTop;
      headings[hunk].focus({ preventScroll: true });
      buttons();
      return;
    }
    pending = true;
    buttons();
    updateReference();
    try {
      let i = index;
      do {
        const page = pages[i];
        if ((direction > 0 && !page.patchTruncated) || (direction < 0 && !i))
          break;
        i += direction;
        if (!pages[i]) {
          const bytes = new TextEncoder().encode(page.patch).length;
          const start = pages[i - 2]?.nextOffset || 0;
          if (!page.patchCursor || page.nextOffset !== start + bytes)
            throw new Error("The patch offset is unavailable.");
          const result = await read(page.nextOffset, page.patchCursor);
          if (!result || !el.isConnected) return;
          if (
            !result.patch ||
            ((result.patchCursor || result.patchTruncated) &&
              result.patchCursor !== page.patchCursor)
          )
            throw new Error("The patch changed.");
          pages.push(parsePatch(result, page));
        }
      } while (byHunk && !pages[i].rows.some((row) => row.style === "hunk"));
      if (i !== index) show(i, byHunk && direction < 0 ? -1 : 0);
    } catch (error) {
      if (!el.isConnected) return;
      stale = true;
      status.textContent =
        "This patch changed or is unavailable. Refresh to review it again.";
      diff.prepend(problem("Cannot load this page.", error));
      diff.scrollTop = 0;
    } finally {
      pending = false;
      buttons();
      updateReference();
    }
  }
  previous.onclick = () => move(-1, true);
  next.onclick = () => move(1, true);
  prevPage.onclick = () => move(-1, false);
  nextPage.onclick = () => move(1, false);
  show(0);
  return updateReference;
}
