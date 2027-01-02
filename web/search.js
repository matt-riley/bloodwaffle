// Results contain untrusted names, paths and message excerpts. Build the
// highlighted spans from text nodes, even for a query containing markup.
function highlight(parent, text, pattern) {
  let offset = 0;
  if (pattern)
    for (const match of text.matchAll(pattern)) {
      const mark = document.createElement("mark");
      mark.textContent = match[0];
      parent.append(text.slice(offset, match.index), mark);
      offset = match.index + match[0].length;
    }
  parent.append(text.slice(offset));
}

export function workspaceSearch({
  modal,
  dialog,
  icon,
  recent,
  commands,
  lookup,
  describe,
  open,
}) {
  dialog(
    "Search",
    '<input id="query" role="combobox" aria-label="Search" aria-controls="results" aria-autocomplete="list" aria-expanded="false" aria-describedby="searchHelp" placeholder="Find places and messages…" autocomplete="off">' +
      '<div id="searchScope" role="group" aria-label="Search in">' +
      ["All", "Places", "Messages"]
        .map(
          (label) =>
            '<button type="button" aria-pressed="false">' + label + "</button>",
        )
        .join("") +
      '</div><p id="searchHelp" class="dim">Type &gt; for commands</p>' +
      '<div id="results" role="listbox" aria-label="Search results" hidden></div>' +
      '<div id="searchHint" class="small dim" role="status" aria-atomic="true"></div>',
  );
  const query = modal.querySelector("#query"),
    results = modal.querySelector("#results"),
    hint = modal.querySelector("#searchHint"),
    scopes = modal.querySelector("#searchScope"),
    help = modal.querySelector("#searchHelp");
  let scope = "All",
    request = 0,
    options = [],
    active,
    openFirst = false,
    timer,
    composing = false;
  function select(option) {
    active?.setAttribute("aria-selected", "false");
    active = option;
    active.setAttribute("aria-selected", "true");
    query.setAttribute("aria-activedescendant", active.id);
    active.scrollIntoView({ block: "nearest" });
  }
  function section(title, rows, pattern) {
    if (!rows.length) return;
    const group = document.createElement("div");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", title);
    const heading = document.createElement("div");
    heading.className = "resultSection";
    heading.setAttribute("aria-hidden", "true");
    heading.textContent = title;
    group.append(heading);
    for (const result of rows) {
      const choice = document.createElement("button");
      choice.type = "button";
      choice.className = "row";
      choice.id = "result" + options.length;
      choice.setAttribute("role", "option");
      choice.setAttribute("aria-selected", "false");
      choice.tabIndex = -1;
      choice.innerHTML = icon(result.icon);
      const content = document.createElement("span");
      content.className = "user";
      const label = document.createElement("span");
      label.className = "ellipsis";
      highlight(label, result.label, pattern);
      content.append(label);
      for (const line of [result.detail, result.snippet]) {
        if (!line) continue;
        const small = document.createElement("small");
        small.className = "ellipsis";
        highlight(small, line, pattern);
        content.append(small);
      }
      choice.title = [result.label, result.detail, result.snippet]
        .filter(Boolean)
        .join("\n");
      choice.append(content);
      choice.onclick = () => {
        if (modal.open && choice.isConnected && !composing) open(result);
      };
      group.append(choice);
      options.push(choice);
    }
    results.append(group);
  }
  function clear() {
    clearTimeout(timer);
    request++;
    options = [];
    active = null;
    openFirst = false;
    query.removeAttribute("aria-activedescendant");
    query.setAttribute("aria-expanded", "false");
    results.hidden = true;
    results.replaceChildren();
    hint.textContent = "";
  }
  function update() {
    clear();
    const id = request;
    const current = () => request === id && query.isConnected && modal.open;
    const value = query.value.trim(),
      command = value.startsWith(">");
    const text = command ? value.slice(1).trim() : value;
    scopes.hidden = command;
    help.textContent = command ? "Choose a command" : "Type > for commands";
    for (const b of scopes.children)
      b.setAttribute("aria-pressed", String(b.textContent === scope));
    if (composing) return;
    if (command) {
      const rows = commands().filter((r) =>
        r.label.toLowerCase().includes(text.toLowerCase()),
      );
      show(rows, false);
    } else if (!text) show(scope === "Messages" ? [] : recent(), false);
    else {
      hint.textContent = "Searching…";
      timer = setTimeout(async () => {
        if (!current()) return;
        try {
          const hits = await lookup(text);
          if (current())
            show(
              hits.map(describe).filter(Boolean),
              hits.length === 100,
              hits.length === 0,
            );
        } catch (error) {
          if (current()) hint.textContent = error.message;
        }
      }, 100);
    }
    function show(rows, partial, empty = false) {
      const pattern =
        text && text.length <= 256
          ? new RegExp(text.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"), "giu")
          : null;
      if (command) section("Commands", rows, pattern);
      else if (!text) section("Recent places", rows, null);
      else {
        if (scope !== "Messages")
          section(
            "Places",
            rows.filter((r) => !r.event),
            pattern,
          );
        if (scope !== "Places")
          section(
            "Messages",
            rows.filter((r) => r.event),
            pattern,
          );
      }
      if (!options.length) {
        if (empty) {
          hint.innerHTML =
            '<div class="scene" aria-hidden="true"></div><h3>No results.</h3> Try a shorter search.';
          return;
        }
        hint.textContent = partial
          ? "No " +
            (scope === "All" ? "accessible results" : scope.toLowerCase()) +
            " in the first 100 matches. Narrow your search."
          : command
            ? "No available commands match."
            : !text
              ? scope === "Messages"
                ? "Type a message to search for."
                : "No recent places."
              : "No results. Try a shorter search.";
        return;
      }
      results.hidden = false;
      results.scrollTop = 0;
      query.setAttribute("aria-expanded", "true");
      select(options[0]);
      hint.textContent =
        options.length +
        (options.length === 1 ? " result" : " results") +
        (partial ? " · First 100 matches only" : "");
      const instructions = document.createElement("span");
      instructions.textContent = " · ↑ ↓ to select · Enter to open";
      hint.append(instructions);
      if (openFirst && document.activeElement === query) active.click();
    }
  }
  scopes.onclick = (e) => {
    if (e.target.tagName !== "BUTTON") return;
    scope = e.target.textContent;
    query.focus();
    update();
  };
  query.oninput = update;
  query.addEventListener("compositionstart", () => {
    composing = true;
    clear();
  });
  query.addEventListener("compositionend", () => {
    composing = false;
    update();
  });
  query.onkeydown = (e) => {
    if (
      e.isComposing ||
      composing ||
      e.keyCode === 229 ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey
    )
      return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.repeat) return;
      if (active) active.click();
      else openFirst = true;
    } else if (active && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const direction = e.key === "ArrowDown" ? 1 : -1;
      select(
        options[
          (options.indexOf(active) + direction + options.length) %
            options.length
        ],
      );
    }
  };
  update();
  // Commands loaded after opening join the list while it is on screen.
  return () => {
    if (query.isConnected && query.value.trim().startsWith(">")) update();
  };
}
