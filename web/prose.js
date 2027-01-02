const languages = new Map([
  ["js", "JavaScript"],
  ["javascript", "JavaScript"],
  ["jsx", "JSX"],
  ["ts", "TypeScript"],
  ["typescript", "TypeScript"],
  ["tsx", "TSX"],
  ["json", "JSON"],
  ["swift", "Swift"],
  ["go", "Go"],
  ["rs", "Rust"],
  ["rust", "Rust"],
  ["py", "Python"],
  ["python", "Python"],
  ["c", "C"],
  ["cpp", "C++"],
  ["java", "Java"],
  ["blood", "Blood"],
  ["sh", "Shell"],
  ["shell", "Shell"],
  ["bash", "Bash"],
  ["zsh", "Zsh"],
  ["html", "HTML"],
  ["css", "CSS"],
  ["xml", "XML"],
  ["md", "Markdown"],
  ["markdown", "Markdown"],
  ["yaml", "YAML"],
  ["yml", "YAML"],
  ["toml", "TOML"],
  ["sql", "SQL"],
  ["diff", "Diff"],
]);

function region(el, label) {
  el.tabIndex = 0;
  el.setAttribute("role", "region");
  el.setAttribute("aria-label", label);
}

// Only colour tokens in a complete JSON document. Never reserialise
// values, interpret HTML or split very large samples into thousands of nodes.
function highlightJSON(code) {
  const text = code.textContent;
  if (text.length > 32768) return;
  try {
    JSON.parse(text);
  } catch {
    return;
  }
  const tokens =
    /"(?:\\.|[^"\\])*"|true|false|null|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi;
  const result = document.createDocumentFragment();
  let end = 0;
  for (const match of text.matchAll(tokens)) {
    result.append(text.slice(end, match.index));
    const value = match[0],
      span = document.createElement("span");
    end = match.index + value.length;
    span.className = value.startsWith('"')
      ? /^\s*:/.test(text.slice(end))
        ? "syntaxName"
        : "syntaxString"
      : /^[-0-9]/.test(value)
        ? "syntaxNumber"
        : "syntaxKeyword";
    span.textContent = value;
    result.append(span);
  }
  result.append(text.slice(end));
  code.replaceChildren(result);
}

function codeBlock(pre, language, crlf) {
  const block = document.createElement("div");
  block.className = "fence";
  const header = document.createElement("div");
  header.className = "codeHeader";
  const label = document.createElement("span");
  label.textContent = language;
  const wrap = document.createElement("button");
  wrap.type = "button";
  wrap.dataset.act = "wrap-code";
  wrap.setAttribute("aria-pressed", "false");
  wrap.textContent = "Wrap";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.dataset.act = "copy-code";
  copy.setAttribute("aria-label", "Copy code");
  copy.textContent = "Copy";
  header.append(label, wrap, copy);
  region(pre, language + " code");
  const code = document.createElement("code");
  code.textContent = pre.textContent;
  if (language === "JSON") highlightJSON(code);
  if (crlf) pre.dataset.crlf = "";
  pre.replaceChildren(code);
  pre.replaceWith(block);
  block.append(header, pre);
}
export function sourceBlock(pre, name) {
  const language = languages.get(name.split(".").at(-1).toLowerCase());
  const text = pre.textContent;
  codeBlock(pre, language || "Plain text", false);
  pre.setAttribute("aria-label", name);
  const numbers = document.createElement("span");
  numbers.className = "lineNumbers";
  numbers.setAttribute("aria-hidden", "true");
  const count = text.split("\n").length - Number(text.endsWith("\n"));
  numbers.textContent = Array.from({ length: count }, (_, i) => i + 1).join(
    "\n",
  );
  pre.before(numbers);
}

// A review reports each defect as a list item or paragraph that opens with a
// bold severity and a code reference. Both come from a model, so accept only
// these words and a plain project path. Anything else stays ordinary prose.
const severities = new Set(["High", "Medium", "Low"]);
export function evidencePlace(text) {
  const match = /^([^:]{1,512}):([1-9]\d{0,6})(?:-[1-9]\d{0,6})?$/.exec(text);
  if (!match) return null;
  const [, path, line] = match;
  if (
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\]/u.test(path) ||
    path.trim() !== path ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    return null;
  return { path, line: Number(line) };
}
function markFindings(root, linked) {
  for (const strong of root.querySelectorAll("li > strong, p > strong")) {
    const code = strong.nextElementSibling;
    let between = strong.nextSibling,
      before = strong.previousSibling;
    while (before && !before.textContent.trim())
      before = before.previousSibling;
    if (between !== code && !between?.textContent.trim())
      between = between?.nextSibling;
    if (
      before ||
      between !== code ||
      code?.tagName !== "CODE" ||
      !severities.has(strong.textContent) ||
      !evidencePlace(code.textContent)
    )
      continue;
    const label = document.createElement("span");
    label.className = "severity " + strong.textContent.toLowerCase();
    label.textContent = strong.textContent;
    strong.replaceWith(label);
    if (!linked) continue;
    const link = document.createElement("button");
    link.type = "button";
    link.className = "evidence";
    link.dataset.act = "evidence";
    link.dataset.id = link.textContent = code.textContent;
    link.title = "Open " + code.textContent + " in Files";
    code.replaceWith(link);
  }
}

export function markdown(html, source = "", { evidence } = {}) {
  // Blood's md escapes raw HTML. Limit the fragment to presentation tags too.
  const t = document.createElement("template");
  t.innerHTML = html;
  const allowed = new Set(
    "A H1 H2 H3 H4 H5 H6 P BR STRONG EM DEL S OL UL LI CODE PRE BLOCKQUOTE HR TABLE TH TD TR THEAD TBODY".split(
      " ",
    ),
  );
  const fences = new Map();
  for (const el of t.content.querySelectorAll("*")) {
    if (!allowed.has(el.tagName)) {
      if (el.tagName === "IMG") el.replaceWith(el.getAttribute("alt") || "");
      else if (el.matches('input[type="checkbox"][disabled]'))
        el.replaceWith(el.checked ? "☑" : "☐");
      else el.replaceWith(el.textContent);
      continue;
    }
    if (el.tagName === "CODE" && el.parentElement?.tagName === "PRE") {
      const name = /^language-([\w+#-]+)$/i.exec(el.className)?.[1];
      fences.set(el.parentElement, languages.get(name?.toLowerCase()));
    }
    const align = el.style?.textAlign;
    const href = el.getAttribute("href") || "",
      start = el.getAttribute("start") || "";
    for (const attr of [...el.attributes]) el.removeAttribute(attr.name);
    if (el.tagName === "TH" || el.tagName === "TD") {
      if (["left", "center", "right"].includes(align))
        el.style.textAlign = align;
      if (el.tagName === "TH") el.scope = "col";
    }
    // The workspace title owns level one. Retain the document hierarchy
    // beneath it, including inline links and formatting in each heading.
    if (/^H[1-6]$/.test(el.tagName)) {
      const heading = document.createElement(
        "h" + Math.min(6, Number(el.tagName[1]) + 1),
      );
      heading.append(...el.childNodes);
      el.replaceWith(heading);
    }
    if (el.tagName === "OL" && /^\d{1,9}$/.test(start))
      el.start = Number(start);
    if (el.tagName === "A" && /^(https?:\/\/|mailto:)/i.test(href)) {
      el.href = href;
      el.target = "_blank";
      el.rel = "noopener noreferrer";
    }
  }
  if (evidence !== undefined) markFindings(t.content, evidence);
  const crlf = source.includes("\r\n") && !/(^|[^\r])\n/.test(source);
  for (const pre of t.content.querySelectorAll("pre"))
    codeBlock(pre, fences.get(pre) || "Plain text", crlf);
  for (const table of t.content.querySelectorAll("table")) {
    const scroll = document.createElement("div");
    scroll.className = "tableScroll";
    region(scroll, "Table");
    table.replaceWith(scroll);
    scroll.append(table);
  }
  return t.innerHTML;
}

// The draft never enters an HTML parser. Recognise a small Markdown subset
// locally and keep unknown syntax, including link targets, as literal text.
export function draftPreview(source) {
  const fragment = document.createDocumentFragment();
  const inline = (parent, text) => {
    let end = 0;
    for (const match of text.matchAll(
      /\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|`([^`\n]+)`/g,
    )) {
      parent.append(text.slice(end, match.index));
      const span = document.createElement(
        match[1] ? "strong" : match[2] ? "em" : "code",
      );
      span.textContent = match[1] || match[2] || match[3];
      parent.append(span);
      end = match.index + match[0].length;
    }
    parent.append(text.slice(end));
  };
  const lines = source.split(/\r?\n/);
  let group;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      group = null;
      continue;
    }
    if (/^```[\w+#-]*\s*$/.test(line)) {
      const start = i;
      while (++i < lines.length && !/^```\s*$/.test(lines[i])) {}
      const pre = document.createElement("pre");
      pre.textContent = lines
        .slice(i === lines.length ? start : start + 1, i)
        .join("\n");
      pre.tabIndex = 0;
      pre.setAttribute("aria-label", "Source code");
      fragment.append(pre);
      group = null;
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const list = /^(?:[-*+]|(\d+)\.)\s+(.+)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    const tag = heading
      ? "h" + Math.min(heading[1].length + 1, 6)
      : list
        ? list[1]
          ? "ol"
          : "ul"
        : quote
          ? "blockquote"
          : "p";
    if (group?.localName !== tag || heading) {
      group = document.createElement(tag);
      if (list?.[1]) group.start = Number(list[1]);
      fragment.append(group);
    } else if (!list) group.append("\n");
    if (list) {
      const item = document.createElement("li");
      inline(
        item,
        list[2].replace(/^\[([ xX])\] /, (_, checked) =>
          checked === " " ? "☐ " : "☑ ",
        ),
      );
      group.append(item);
    } else inline(group, heading?.[2] ?? quote?.[1] ?? line);
  }
  return fragment;
}
