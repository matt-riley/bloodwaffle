import { activity, activityMarks, replyAnnouncement } from "./activity.js";
import { setupPanes, terminalDock, terminalColors } from "./panes.js";
import { workspaceSearch } from "./search.js";
import { toolRecord, reconcileTranscript, turnReview } from "./transcript.js";
import { markdown, draftPreview, evidencePlace } from "./prose.js";
import { fileTree, gitStatus, patchReview } from "./review.js";
import { setupReader, liveClock } from "./reading.js";
import { planSources } from "./plan.js";
import {
  downloadName,
  saveDownload,
  sandbox,
  sampleWidget,
} from "./widgets.js";
import {
  accessRequest,
  approvalRequest,
  promptRequest,
  turnRequest,
} from "./requests.js";
// All mutations and access decisions run on the Blood server. This adapter
// renders its per-person snapshot and keeps transient browser state.
const $ = (selector) => document.querySelector(selector);
const gate = $("#gate"),
  app = $("#app"),
  modal = $("#modal"),
  discard = $("#discard"),
  prompt = $("#prompt");
const touch = matchMedia("(any-pointer: coarse)");
const drawer = matchMedia("(width < 1024px)");
// WebKit can paint the new toggle before it updates a cached media query.
const drawerMode = () => getComputedStyle($("#rail")).position === "fixed";
const names = ["None", "Viewer", "Participant", "Editor", "Admin"];
const thinkingLabel = (t) =>
  t === "default" ? "Provider default" : t || "Inherit";
function thinkingLevels(name, inherited = state.inheritedModel) {
  const current =
    name || inherited || (!state.missingDefault && state.models[0]);
  return (
    state.modelOptions.find((entry) => entry.name === current)?.levels ?? [
      "",
      "default",
    ]
  );
}
const icons = {
  person:
    "M20 21v-2a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v2M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  widget: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  git: "M6 3v12m12-7v1a7 7 0 0 1-7 7H9m0 2a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm12-13a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  refresh:
    "M21 3v7h-7M3 21v-7h7M4 9a8 8 0 0 1 14-3l3 4M3 14l3 4a8 8 0 0 0 14-3",
  collapse: "M12 5l-7 7 7 7M20 5l-7 7 7 7",
  expand: "M4 5l7 7-7 7M12 5l7 7-7 7",
  plus: "M12 3v18M3 12h18",
  clip: "M20 12.5 11.5 21a6 6 0 0 1-8.5-8.5l10-10a4 4 0 0 1 5.7 5.7L9 17.9a2 2 0 0 1-2.8-2.8L15 6.3",
  list: "M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1",
  code: "M6 7l-5 5 5 5M18 7l5 5-5 5M15 3 9 21",
  flask:
    "M9 3h6M10 3v7L3.5 19a1.25 1.25 0 0 0 1 2h15a1.25 1.25 0 0 0 1-2L14 10V3M7 14h10",
  close: "M5 5l14 14M19 5 5 19",
  up: "M12 21V3M4 11l8-8 8 8",
  down: "M5 9l7 7 7-7",
  back: "M20 12H4M11 5l-7 7 7 7",
  right: "M9 5l7 7-7 7",
  folder:
    "M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z",
  file: "M14 2H5a1 1 0 0 0-1 1v18a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V8zM14 2v6h6",
  search: "M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0M17 17l5 5",
  share:
    "M14 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M12 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M16 3.4a4 4 0 0 1 0 7.2M17 15a5 5 0 0 1 5 5v1",
  terminal: "M2 4l8 8-8 8M12 20h10",
  chat: "M21 14a4 4 0 0 1-4 4H9l-6 4V6a3 3 0 0 1 3-3h11a4 4 0 0 1 4 4z",
  keyboard:
    "M2 5h20v14H2zM5 9h1m3 0h1m3 0h1m3 0h1M5 12h1m3 0h1m3 0h1m3 0h1M7 15h10",
  settings:
    "M9.5 2h5l.6 2.4 2.2 1.3 2.4-.6 2.4 4.3-1.8 1.7v2.2l1.8 1.6-2.5 4.2-2.4-.6-2.2 1.3-.5 2.2h-5L9 19.8l-2.2-1.3-2.4.6-2.5-4.2 1.8-1.6v-2.2L1.9 9.4l2.4-4.3 2.4.6 2.2-1.3zM15.6 12a3.6 3.6 0 1 1-7.2 0 3.6 3.6 0 0 1 7.2 0",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3",
  archive: "M2 3h20v5H2zM4 8v13h16V8M9 12h6",
  pin: "M5 3h14M8 3v8l-4 4h16l-4-4V3M12 15v7",
  edit: "M16 4l4 4M3 21l5-1L21 7l-4-4L4 16z",
  stop: "M5 5h14v14H5z",
  check: "M4 12l5 5L20 6",
  copy: "M8 8h13v13H8zM16 4V2H2v14h2",
  history: "M3 12a9 9 0 1 1 2 6M3 5v7h7M12 7v5l4 2",
  working: "M3 12h4l3-7 4 14 3-7h4",
  sidebar: "M3 4h18v16H3zM9 4v16",
  inbox: "M3 13l4-9h10l4 9v7H3zM3 13h5l1 3h6l1-3h5",
  link: "M10 14l4-4M9 7l3-3a5.6 5.6 0 0 1 8 8l-3 3M15 17l-3 3a5.6 5.6 0 0 1-8-8l3-3",
  home: "M2 11l10-9 10 9M5 9v12h5v-7h4v7h5V9",
  logout: "M11 3H4v18h7M9 12h13l-5-5M22 12l-5 5",
};
const escapeText = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
function icon(key) {
  if (!key) return "";
  const shape =
    key === "more"
      ? '<path stroke-width="3.6" d="M3 12h.1M12 12h.1M21 12h.1"/>'
      : '<path d="' + icons[key] + '"/>';
  return (
    '<svg viewBox="0 0 24 24" class="i" aria-hidden="true">' + shape + "</svg>"
  );
}
const esc = escapeText;
const ell = (value) => '<span class="ellipsis">' + esc(value) + "</span>";
const quantity = (value, unit) =>
  value.toLocaleString() + " " + unit + (value === 1 ? "" : "s");
function capacityLabel(count, limit, unit) {
  if (count == null) return unit + " unavailable";
  if (!limit) return count.toLocaleString() + " " + unit + " · limit unknown";
  return count.toLocaleString() + " of " + limit.toLocaleString() + " " + unit;
}
function fileSize(bytes) {
  if (bytes == null) return "Size unavailable";
  const exact = quantity(bytes, "byte");
  if (bytes < 1024) return exact;
  const mib = bytes >= 1024 ** 2;
  // Truncate the compact value so a file just below a limit stays below it.
  const tenths = Math.floor((bytes * 10) / (mib ? 1024 ** 2 : 1024));
  return (
    (tenths / 10).toLocaleString() + (mib ? " MiB" : " KiB") + " · " + exact
  );
}
const button = (
  act,
  text,
  glyph = "",
  id = "",
  cls = "row",
  pressed,
  labels = [],
) =>
  '<button type="button" data-act="' +
  act +
  '" data-id="' +
  esc(id) +
  '" class="' +
  cls +
  '"' +
  menuTrigger(act) +
  (pressed === undefined ? "" : ' aria-pressed="' + pressed + '"') +
  (act === "fold" ? ' aria-expanded="' + !folded.has(id) + '"' : "") +
  (act === "open"
    ? ' title="' +
      esc(text) +
      '"' +
      (id === selected ? ' aria-current="page"' : "")
    : "") +
  (labels.length
    ? ' aria-label="' +
      esc(text) +
      '" aria-description="' +
      labels.join(", ") +
      '"'
    : "") +
  ">" +
  icon(glyph) +
  ell(text) +
  (labels.length
    ? '<span class="activity-list" aria-hidden="true">' +
      activityMarks(labels) +
      "</span>"
    : "") +
  "</button>";
const menuTrigger = (act) =>
  [
    "menu",
    "create-menu",
    "compose-menu",
    "attach-menu",
    "model",
    "thinking",
  ].includes(act)
    ? ' aria-haspopup="menu" aria-expanded="false"'
    : "";
const ib = (act, text, glyph, id = "", cls = "") =>
  '<button type="button" data-act="' +
  act +
  '" data-id="' +
  esc(id) +
  '" class="icon ' +
  cls +
  '"' +
  menuTrigger(act) +
  ' aria-label="' +
  esc(text) +
  '" title="' +
  esc(text) +
  '">' +
  icon(glyph) +
  "</button>";
const avatar = (name) =>
  '<span class="avatar" aria-hidden="true">' +
  esc(Array.from(name)[0]?.toUpperCase() || "?") +
  "</span>";
const opt = (v, text, selected) =>
  '<option value="' +
  esc(v) +
  '"' +
  (v === selected ? " selected" : "") +
  ">" +
  esc(text) +
  "</option>";
const itemIcon = (p) =>
  p.isolated
    ? "lock"
    : {
        global: "home",
        session: "chat",
        document: "file",
        widget: "widget",
        project: "folder",
      }[p.kind];
const submit = (label) =>
  '<button class="primary" type="submit">' + esc(label) + "</button>";
const input = (label, name = "name", value = "", required = true) =>
  "<label>" +
  esc(label) +
  '<input name="' +
  name +
  '" value="' +
  esc(value) +
  '" ' +
  (required ? "required" : "") +
  ' autocomplete="off"></label>';
const roleSelect = (current, extra = false) =>
  names.map((name, i) => (i || extra ? opt(i, name, current) : "")).join("");
const storageKey = "bloodwaffle.auth";
// An inaccessible storage area is different from an empty one.
function readLocal(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return undefined;
  }
}
function writeLocal(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
// The server revokes the old login before the tab redeeming a link
// receives its replacement. Coordinate that write with 401 cleanup.
// Explicit sign-out must still take effect immediately.
async function updateLogin(callback) {
  if (readLocal(storageKey) === undefined) return callback();
  let started = false;
  try {
    const locks = navigator.locks;
    if (locks)
      return await locks.request(storageKey, () => {
        started = true;
        return callback();
      });
  } catch (error) {
    // A denied lock can fall back to local cleanup. Never retry a join.
    if (started || error.name !== "SecurityError") throw error;
  }
  return callback();
}
function removeLogin(credential) {
  if (!credential) return true;
  const saved = readLocal(storageKey);
  if (saved === undefined) return false;
  if (saved !== credential) return true;
  try {
    localStorage.removeItem(storageKey);
    return true;
  } catch {
    if (readLocal(storageKey) === credential) writeLocal(storageKey, "");
    return false;
  }
}
let auth = readLocal(storageKey) || "",
  memoryOnly = false,
  joining = null;
function currentCredential(credential) {
  if (credential !== auth) return false;
  if (!auth || memoryOnly) return true;
  const saved = readLocal(storageKey);
  if (saved !== undefined) return saved === credential;
  memoryOnly = true;
  renderWarning();
  return true;
}
const frame = crypto.randomUUID();
let widget,
  reads = 0;
let state,
  selected = 0,
  instance = "",
  panel = "",
  attachments = [],
  edit = null,
  widgetDraft = null,
  busy = false;
let model = "",
  level = "",
  overrides = {},
  promptReview = null,
  restored = null,
  picked = null,
  mode = "prompt",
  modeTurn = "",
  modalSubmit,
  approvalIsCurrent,
  sequence = 0,
  toastTimer,
  connected = true;
const drafts = new Map(),
  revisions = new Map(),
  pendingApprovals = new Set(),
  decisionDrafts = new Map(),
  folded = new Set();
const pendingSends = new Map();
let failedRoute = null,
  readFailure = "",
  startupRetry = null,
  navigation = null;
const row = (id) => state?.byId.get(Number(id));

function indexRows(next) {
  if (next.partialRows) {
    if (!state || next.instance !== state.instance || next.who !== state.who)
      throw new Error("Cannot apply changes to another workspace.");
    if (!next.rows.length) {
      next.rows = state.rows;
      next.byId = state.byId;
      next.children = state.children;
      return;
    }
  }
  next.byId = new Map(next.partialRows ? state.byId : []);
  for (const p of next.rows) next.byId.set(p.id, p);
  if (next.partialRows) next.rows = Array.from(next.byId.values());
  next.children = new Map();
  for (const p of next.rows) {
    if (!p.active || p.kind === "global") continue;
    if (!next.children.has(p.parent)) next.children.set(p.parent, []);
    next.children.get(p.parent).push(p);
  }
  const order = { document: 1, widget: 2, session: 3, project: 4 };
  for (const group of next.children.values())
    group.sort(
      (a, b) =>
        order[a.kind] - order[b.kind] ||
        (a.kind === "session" ? a.id - b.id : a.name.localeCompare(b.name)),
    );
}
const item = () => row(selected);
const owner = () => state?.who === 1;
const worker = (p) => state.work && p?.role >= 2 && p.active;
function space(p = item()) {
  while (p && p.kind !== "project" && p.kind !== "global") p = row(p.parent);
  return p;
}
function setHTML(el, markup) {
  if (el._markup !== markup) {
    el.innerHTML = markup;
    el._markup = markup;
  }
}
function toast(message, error = false) {
  let el = $("#toast");
  if (modal.open && $("#modalError")) {
    $(error ? "#modalStatus" : "#modalError").hidden = true;
    el = $(error ? "#modalError" : "#modalStatus");
  } else el.setAttribute("role", error ? "alert" : "status");
  el.textContent = message;
  el.hidden = false;
  if (el === $("#toast")) {
    clearTimeout(toastTimer);
    if (error) {
      el.insertAdjacentHTML(
        "beforeend",
        ib("dismiss-error", "Dismiss error", "close"),
      );
    } else toastTimer = setTimeout(clearToast, 3500);
  }
}
function clearToast() {
  clearTimeout(toastTimer);
  $("#toast").hidden = true;
  $("#toast").textContent = "";
}
function showError(error) {
  if (error.name !== "AbortError") toast(error.message || String(error), true);
}
function run(task) {
  Promise.resolve().then(task).catch(showError);
}
function focusHeading(heading) {
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}
let returnTarget, invitationTimer;
modal.addEventListener("close", () => {
  if (!modal.open) clearTimeout(invitationTimer);
  if (!modal.open && copying?.link) clearCopy();
  if (
    !modal.open &&
    (modal.classList.contains("settings") || modal.querySelector("#link"))
  ) {
    modal.replaceChildren();
    modalSubmit = null;
    settingsPath = [];
  }
  // WebKit can leave the insertion point in a closed dialog until the
  // next frame, especially when search handed off to another form.
  const outside = () =>
    document.activeElement !== document.body &&
    !modal.contains(document.activeElement);
  if (modal.open || discard.open || app.hidden || navigation || outside())
    return;
  if (returnTarget?.isConnected && returnTarget !== document.body)
    returnTarget.focus({ preventScroll: true });
  if (!outside())
    (app.classList.contains("open")
      ? $("#rail [data-act=rail]")
      : $("#currentPlace")
    )?.focus({ preventScroll: true });
});
function dialog(title, html, onSubmit = null, wide = false, alertMessage = "") {
  clearCopy();
  clearTimeout(invitationTimer);
  hideKeyHint();
  if (!modal.open) returnTarget = choiceMenu?.trigger || document.activeElement;
  closeChooser(false);
  widgetDraft = null;
  approvalIsCurrent = null;
  modalSubmit = onSubmit;
  modal.className = wide ? "wide" : "";
  if (alertMessage) {
    modal.setAttribute("role", "alertdialog");
    modal.setAttribute("aria-describedby", "dialogMessage");
  } else {
    modal.removeAttribute("role");
    modal.removeAttribute("aria-describedby");
  }
  modal.innerHTML =
    '<div class="dialogTitle"><h2 id="dialogTitle">' +
    esc(title) +
    "</h2>" +
    ib("close", "Close", "close", "", "end") +
    "</div>" +
    (alertMessage
      ? '<p hidden id="dialogMessage">' + esc(alertMessage) + "</p>"
      : "") +
    '<form id="dialogForm">' +
    html +
    '<p id="modalStatus" role="status" hidden></p>' +
    '<p id="modalError" role="alert" class="error" hidden></p></form>';
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
  if (alertMessage) return focusHeading(modal.querySelector("h2"));
  (
    modal.querySelector(
      "input:not([type=checkbox]):enabled,textarea,select:enabled",
    ) || modal.querySelector("button")
  )?.focus();
}
modal.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!modalSubmit) return;
  const data = Object.fromEntries(new FormData(e.target));
  const save = e.target.querySelector('[type="submit"]');
  if (save?.disabled) return;
  if (save) save.disabled = true;
  const form = e.target;
  const settings = !!form.dirty;
  if (settings) {
    form.saving = true;
    form.setAttribute("aria-busy", "true");
    for (const field of form.querySelectorAll("input,textarea,select"))
      field.inert = true;
  }
  const handler = modalSubmit;
  run(async () => {
    try {
      await handler(data);
    } catch (error) {
      if (!settings || (modal.open && form.isConnected)) throw error;
    } finally {
      if (save) save.disabled = false;
      if (settings) {
        form.saving = false;
        form.removeAttribute("aria-busy");
        for (const field of form.querySelectorAll("input,textarea,select"))
          field.inert = false;
        form.validate?.();
      }
    }
  });
});
// A separate dialog keeps the editor, its undo history and the exact selection
// intact. A delayed dismissal can only apply to the draft it described.
async function mayDiscard(draft) {
  if (!draft?.dirty) return !draft?.saving;
  if (draft.saving || discard.open) return false;
  const widget = draft === widgetDraft;
  const field = widget ? $('#dialogForm [name="text"]') : $("#editor");
  const name =
    widget && draft.creating
      ? $('#dialogForm [name="name"]').value.trim()
      : row(draft.id)?.name;
  const type = widget ? (draft.creating ? "new widget" : "widget") : "document";
  $("#discardTitle").textContent =
    "Discard changes to " + type + (name ? " “" + name + "”" : "") + "?";
  $("#discardEffect").textContent =
    "You’ll lose the unsaved changes in this browser.";
  discard.returnValue = "";
  const selection = field && [
    field.selectionStart,
    field.selectionEnd,
    field.selectionDirection,
  ];
  const closed = new Promise((resolve) =>
    discard.addEventListener("close", resolve, { once: true }),
  );
  discard.showModal();
  discard.querySelector("[autofocus]").focus();
  await closed;
  $("#discardTitle").textContent = "";
  if (draft !== (widget ? widgetDraft : edit) || draft.saving) return false;
  if (discard.returnValue === "discard") return true;
  if (!widget && !modal.open) setDrawer(false);
  if (field?.isConnected && (widget || !modal.open)) {
    field.focus({ preventScroll: true });
    field.setSelectionRange(...selection);
  }
  return false;
}
async function canLeaveWidget() {
  if (widgetDraft?.saving) return false;
  if (widgetDraft?.dirty && !(await mayDiscard(widgetDraft))) return false;
  widgetDraft = null;
  return true;
}
async function closeDialog() {
  const form = $("#dialogForm");
  if ((await canLeaveWidget()) && (await leaveSettings()) && form?.isConnected)
    modal.close();
}
modal.addEventListener("cancel", (e) => {
  if (widgetDraft || $("#dialogForm")?.dirty) {
    e.preventDefault();
    run(closeDialog);
  }
});
modal.addEventListener("click", (e) => {
  if (e.target === modal) {
    const b = modal.getBoundingClientRect();
    if (
      e.clientX < b.left ||
      e.clientX > b.right ||
      e.clientY < b.top ||
      e.clientY > b.bottom
    )
      run(closeDialog);
  }
});

// A promise can settle during WebKit's resize delivery. Let it finish before
// changing the size or visibility of the observed prompt and transcript.
function afterResize() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
function post(op, body, credential) {
  return fetch("/api", {
    method: "POST",
    keepalive: op === "logout" || op === "logoutAll",
    headers: {
      "Content-Type": "application/json",
      ...(credential ? { Authorization: "Bearer " + credential } : {}),
    },
    body: JSON.stringify({ ...body, op }),
    signal: AbortSignal.timeout(
      op === "upload" || body.files?.length ? 60000 : 12000,
    ),
  });
}
async function api(op, body = {}) {
  const credential = auth;
  if (
    state?.capabilities?.includes("decisions") &&
    ["prompt", "plan", "approve", "approve-plan"].includes(op)
  ) {
    body = { ...body, decisions: true };
  }
  if (
    ["prompt", "approve", "approve-plan"].includes(op) &&
    state?.capabilities?.includes("repeatChecks")
  )
    body = { ...body, repeatChecks: true };
  const r = await post(op, body, credential);
  if (r.status === 204) return null;
  const data = await r.json().catch((error) => {
    if (r.ok) throw error;
    return { error: "Server returned " + r.status };
  });
  if (op === "state") await afterResize();
  if (!currentCredential(credential)) {
    throw new DOMException("Account changed.", "AbortError");
  }
  if (!r.ok) {
    if (r.status === 401 && op !== "join") {
      const expired =
        "Your session expired or was revoked. Local drafts have been cleared. Sign in with a fresh link.";
      // Purge this peer's view and drafts immediately. Only deleting the
      // shared key can wait for an in-flight login in another tab.
      if (!joining || discard.open) signOut(expired, false);
      const notice = $("#gate .error");
      await updateLogin(() => {
        if (credential === auth && currentCredential(credential))
          signOut(expired);
        else if (!removeLogin(credential) && notice?.isConnected)
          notice.textContent += cleanupWarning;
      });
    }
    const e = new Error(
      r.status === 401 && op !== "join"
        ? "Sign in again."
        : data.error || "The request failed.",
    );
    e.status = r.status;
    throw e;
  }
  if (op === "state") data.instance = r.headers.get("x-instance") || "";
  return data;
}
function execute({ op, ...fields }) {
  return api(op, fields);
}
const draftKey = "bloodwaffle.tabDrafts";
let restoreDrafts = false,
  recoverDrafts = !!auth,
  draftOwner = 0;
function clearTabDrafts() {
  restoreDrafts = false;
  recoverDrafts = false;
  draftOwner = 0;
  try {
    sessionStorage.removeItem(draftKey);
    return true;
  } catch {
    try {
      sessionStorage.setItem(draftKey, "");
    } catch {}
    return false;
  }
}
function saveTabDrafts() {
  if (!restoreDrafts || !state || state.who !== draftOwner) return;
  const texts = new Map();
  // Persist only text, audience and review flags. Files, document IDs,
  // project paths and turn tokens stay in memory.
  function remember(
    id,
    { text, mode, modeTurn, restored, attachments, picked },
  ) {
    if (!text || !(row(id)?.role >= 2)) return;
    texts.set(id, [
      text,
      mode,
      {
        files: !!(
          restored?.files ||
          attachments?.length ||
          pendingFiles.get(attachments)?.size
        ),
        turn: !!(restored?.turn || modeTurn || queuedMode(mode)),
        ...(picked && { picked }),
      },
    ]);
  }
  for (const [id, draft] of drafts) remember(id, draft);
  if (selected) {
    texts.delete(selected);
    remember(selected, {
      text: prompt.value,
      mode,
      modeTurn,
      restored,
      attachments,
      picked,
    });
  }
  try {
    sessionStorage.setItem(
      draftKey,
      JSON.stringify({ who: state.who, texts: [...texts] }),
    );
  } catch {
    clearTabDrafts();
    toast("Draft storage unavailable. Text will only be kept in memory.");
  }
}
function loadTabDrafts() {
  if (!recoverDrafts || draftOwner) return;
  try {
    const value = JSON.parse(sessionStorage.getItem(draftKey));
    if (!value) return;
    if (value.who !== state.who) return clearTabDrafts();
    draftOwner = state.who;
    restoreDrafts = true;
    for (const [id, [text, mode, flags]] of value.texts)
      if (
        row(id)?.role >= 2 &&
        typeof text === "string" &&
        [
          "prompt",
          "inspect",
          "review",
          "message",
          "request",
          "request_inspect",
          "steer",
          "steer_inspect",
          "follow_up",
          "choose",
        ].includes(mode)
      )
        drafts.set(id, {
          text,
          mode:
            !worker(row(id)) && mode !== "message" && !requestMode(mode)
              ? "choose"
              : mode,
          restored: {
            plan: /^\s*\/plan(?:\s|$)/.test(text),
            files: !!flags?.files,
            turn: !!flags?.turn || queuedMode(mode),
          },
          picked:
            typeof flags?.picked?.command === "string" ? flags.picked : null,
        });
    // Recovered text has no current policy review. Require deliberate opt-in.
    for (const id of drafts.keys()) jevOptOut.add(id);
    if (!prompt.value) prompt.value = drafts.get(selected)?.text || "";
  } catch {
    clearTabDrafts();
  }
}
prompt.addEventListener("input", () => {
  if (!prompt.value) restored = null;
  // Typing another name drops the choice, so the text means what it says.
  if (picked && !chosenCommand()) picked = null;
  if (promptMode()) {
    if (!prompt.value) modeTurn = "";
    else if (item()?.running) modeTurn ||= state.live.turn;
  }
  if (!/^\s*\/plan(?:\s|$)/.test(prompt.value)) {
    revisions.delete(selected);
    if (restored) restored.plan = false;
  }
  saveTabDrafts();
});
window.addEventListener("pagehide", saveTabDrafts);
window.addEventListener("storage", (e) => {
  if (e.key === storageKey || e.key === null) {
    const saved = readLocal(storageKey);
    if ((saved ?? e.newValue ?? "") === auth) return;
    signOut("This browser signed out. Local drafts have been cleared.", false);
    if (saved) location.replace("/");
  }
});
function unsavedWork() {
  return (
    edit?.dirty ||
    widgetDraft?.dirty ||
    prompt.value ||
    attachments.length ||
    drafts.size ||
    pendingSends.size
  );
}
const lossWarning =
  "You will lose unsaved edits, messages and attachments in this browser.";
const cleanupWarning =
  " Could not verify browser storage cleanup. Clear site data before sharing this device.";
function signOut(message = "", remove = true) {
  clearCopy();
  clearToast();
  discard.close("keep");
  returnTarget = null;
  cancelStartupRetry();
  const credential = auth;
  const clearedDrafts = clearTabDrafts();
  clock.stop();
  reader.reset();
  renderDelivery(null);
  $("#updates").textContent = "";
  pendingSends.clear();
  failedRoute = null;
  readFailure = "";
  overrides = {};
  promptReview = null;
  restored = picked = null;
  modeTurn = "";
  widgetDraft = null;
  clearSuggestions();
  sequence++;
  endNavigation();
  closePanel();
  reviews.clear();
  for (const session of terminals.values()) disposeTerminal(session);
  stopWidget();
  auth = "";
  memoryOnly = false;
  renaming = null;
  closeChooser(false);
  state = null;
  selected = 0;
  edit = null;
  docHistory = null;
  drafts.clear();
  decisionDrafts.clear();
  jevDrafts.clear();
  jevOptOut.clear();
  revisions.clear();
  prompt.value = "";
  folded.clear();
  railFilter = "";
  clearTimeout(railDeadline);
  model = level = instance = "";
  attachments = [];
  document.title = "Bloodwaffle";
  for (const selector of [
    "#bar",
    "#transcript",
    "#document",
    "#tree",
    "#account",
    "#contextActions",
    "#warning",
    "#waitingTools",
    "#pendingReview",
    "#toast",
    "#audience",
    "#sendActions",
    "#audienceHint",
    "#composeNote",
    "#attachmentStatus",
    "#where",
    "#attachment",
    "#shortcuts",
    "#recentSessions",
    "#welcomeContext",
    "#welcomeAction",
    "#readOnly",
  ])
    setHTML($(selector), "");
  modal.replaceChildren();
  modalSubmit = null;
  approvalIsCurrent = null;
  clearTimeout(decisionTimer);
  const cleanup =
    (remove && !removeLogin(credential)) || !clearedDrafts
      ? cleanupWarning
      : "";
  history.replaceState(null, "", "/");
  modal.close();
  login(message + cleanup);
  return cleanup;
}
async function logout(op, credential) {
  // Start revocation with the old token but clear local access immediately.
  // A delayed response may update only this sign-out notice.
  const pending = post(op, {}, credential);
  const cleanup = signOut("Signed out locally. Checking server sign-out…");
  const notice = $("#gate .error");
  const confirmed = await pending
    .then(async (r) => r.ok && typeof (await r.json()).id === "number")
    .catch(() => false);
  if (!auth && notice?.isConnected)
    notice.textContent =
      (confirmed
        ? op === "logoutAll"
          ? "Signed out on all devices."
          : "Signed out on this device."
        : "Signed out locally. Could not confirm sign-out on the server. Review your devices from another session.") +
      cleanup;
}
function login(message = "", link = null, failed = false) {
  app.hidden = true;
  gate.hidden = false;
  const invite = link?.kind === "invite";
  gate.innerHTML =
    '<section class="login"><h1><img src="/waffle-24.svg" alt="" width="24" height="24">Bloodwaffle</h1>' +
    "<p>Discuss work with your team and supervise a coding agent.</p>" +
    (link ? "<strong>" + esc(location.host) + "</strong>" : "") +
    (message && !failed ? '<p class="error">' + esc(message) + "</p>" : "") +
    (link?.kind === "login"
      ? "<p>Only continue if you or the owner created this link for your account. It works once and expires after 15 minutes.</p><form>" +
        submit("Sign in on this device") +
        "</form>"
      : invite
        ? (auth
            ? "<p>Accept as " +
              (state
                ? "<strong>" + esc(state.name) + "</strong>"
                : "the current account") +
              ". Wrong account? Go back to your workspace and sign out first.</p><form>"
            : "<p>Choose the name your teammates will see.</p><form>" +
              input("Your name")) +
          submit("Accept invitation") +
          "</form>"
        : '<form><label>Sign-in or invitation link<input name="link" type="password" autocomplete="off" required></label>' +
          submit("Sign in") +
          "</form><p>Hosting Bloodwaffle? Run this on the server for a private owner link.</p><code>bloodwaffle login</code>") +
    (auth ? button("return", "Back to workspace", "back") : "") +
    "</section>";
  const first = $("#gate form input, #gate form button");
  if (failed) loginError(first, message);
  else first.focus();
  $("#gate form").onsubmit = (e) => {
    e.preventDefault();
    const data = new FormData(e.target);
    if (link) run(() => join(link, data.get("name") || ""));
    else {
      const field = e.target.elements.namedItem("link");
      field.value = "";
      try {
        const url = new URL(data.get("link"));
        if (url.origin !== location.origin || !parseLink(url.hash))
          throw new Error();
        run(() => boot(url.hash));
      } catch {
        loginError(
          field,
          "Paste the full link for this server, including everything after #.",
        );
      }
    }
  };
}
function loginError(field, message) {
  gate.querySelector(".error")?.remove();
  const error = document.createElement("p");
  error.id = "linkError";
  error.className = "error";
  error.setAttribute("role", "alert");
  error.textContent = message;
  (field.closest("label") || field).after(error);
  field.setAttribute("aria-invalid", "true");
  field.setAttribute("aria-describedby", error.id);
  field.focus();
  field.form.scrollIntoView({ block: "nearest" });
  field.scrollIntoView({ block: "nearest" });
  field.addEventListener(
    "input",
    () => {
      field.removeAttribute("aria-invalid");
      field.removeAttribute("aria-describedby");
      error.remove();
    },
    { once: true },
  );
}
function parseLink(hash) {
  const m = /^#(owner|invite|login)=([a-f0-9]{64})$/.exec(hash);
  return m && { kind: m[1], token: m[2] };
}
async function join(link, name = "") {
  if (joining === link) return;
  const prior = auth;
  joining = link;
  try {
    if (
      auth &&
      unsavedWork() &&
      !(await ask("Discard unsaved work?", lossWarning, "Discard and continue"))
    )
      return;
    const browser = /Firefox/.test(navigator.userAgent)
      ? "Firefox"
      : /Edg/.test(navigator.userAgent)
        ? "Edge"
        : /Chrome/.test(navigator.userAgent)
          ? "Chrome"
          : /Safari/.test(navigator.userAgent)
            ? "Safari"
            : "WebKit";
    const destination = await updateLogin(async () => {
      if (!currentCredential(prior) || joining !== link) return;
      const r = await api("join", {
        ...link,
        name,
        text: browser + " · " + navigator.platform,
      });
      if (joining !== link) return;
      if (auth) signOut("", false);
      else clearTabDrafts();
      auth = r.token;
      // Replace the token in one write so other tabs never see a spurious logout.
      memoryOnly =
        readLocal(storageKey) === undefined || !writeLocal(storageKey, auth);
      if (memoryOnly && prior) removeLogin(prior);
      history.replaceState(null, "", "/");
      return r.destination || 2;
    });
    if (destination && joining === link) await navigate(destination, true);
  } catch (e) {
    if (e.name === "AbortError" || joining !== link || prior !== auth) return;
    if (e.status === 401 && link.kind === "invite") {
      signOut();
      login(e.message, link, true);
    } else
      login(
        e.message +
          (e.status === 410 && link.kind !== "owner"
            ? " Ask the sender for a new link."
            : ""),
        null,
        true,
      );
  } finally {
    if (joining === link) joining = null;
  }
}
function routeUrl() {
  return selected ? "/#" + selected : "/";
}
async function leaveEditor() {
  if (
    discard.open ||
    !(await leaveSettings()) ||
    edit?.saving ||
    docHistory?.saving ||
    (edit?.dirty && !(await mayDiscard(edit))) ||
    (widgetDraft && !(await canLeaveWidget()))
  ) {
    history.replaceState(null, "", routeUrl());
    return false;
  }
  return true;
}
async function boot(hash = location.hash) {
  cancelStartupRetry();
  const link = parseLink(hash);
  if (link) {
    history.replaceState(null, "", "/");
    if (!(await leaveEditor())) return;
    sequence++;
    endNavigation();
    modal.close();
    edit = null;
    if (link.kind === "owner") await join(link);
    else login("", link);
  } else if (auth) {
    const id = /^#[1-9]\d*$/.test(hash) ? Number(hash.slice(1)) : 0;
    return navigate(Number.isSafeInteger(id) && id ? id : selected || 2, true);
  } else login();
}
function purgeRevoked(next) {
  if (!state) return false;
  if (next.partialRows && state.work === next.work) return false;
  const roles = next.byId;
  const reduced = new Set(
    state.rows
      .filter((r) => r.role > (roles.get(r.id)?.role || 0))
      .map((r) => r.id),
  );
  const machine = state.work && !next.work;
  for (const session of terminals.values()) {
    if (
      machine ||
      (roles.get(session.id)?.role || 0) < 2 ||
      !roles.get(session.id)?.active
    )
      disposeTerminal(session);
  }
  if (!reduced.size && !machine) return false;
  if (discard.open && reduced.has((widgetDraft || edit)?.id))
    discard.close("keep");
  for (const [key, review] of reviews)
    if (machine || reduced.has(review.id) || reduced.has(review.document))
      reviews.delete(key);
  const lost = (id) => (roles.get(id)?.role || 0) < 2;
  const inaccessible = (file) => file.document && !roles.has(file.document);
  // Keep the opaque document reference so a later send cannot silently
  // omit it. Labels are resolved only against the current visible rows.
  for (const [id, revision] of revisions) {
    if (machine || lost(id) || lost(revision.subject)) revisions.delete(id);
  }
  for (const [id, draft] of drafts) {
    if (lost(id)) drafts.delete(id);
    else if (machine) {
      if (draft.mode !== "message" && !requestMode(draft.mode))
        draft.mode = "choose";
      if (
        draft.attachments?.length ||
        pendingFiles.get(draft.attachments)?.size
      )
        draft.restored = { ...draft.restored, files: true };
      draft.attachments = [];
      draft.modeTurn = "";
      draft.overrides = {};
      draft.promptReview = null;
      draft.picked = null;
    }
  }
  for (const [id, { body }] of pendingSends) {
    if (
      lost(id) ||
      lost(body.id) ||
      (machine && !["message", "request"].includes(body.op)) ||
      body.files?.some(inaccessible)
    )
      pendingSends.delete(id);
  }
  if (failedRoute && !roles.has(failedRoute.id)) failedRoute = null;
  clearSuggestions();
  // Search and sharing dialogs may contain data from several rows. A widget
  // editor has one explicit source, so a change elsewhere cannot discard it.
  if (!widgetDraft || reduced.has(widgetDraft.id)) {
    widgetDraft = null;
    modal.close();
    modal.replaceChildren();
    modalSubmit = null;
    approvalIsCurrent = null;
  }
  const revoked = lost(selected);
  if (machine || revoked) {
    clearCopy();
    clearToast();
    closePanel();
    if (revoked) {
      stopWidget();
      edit = null;
      setHTML($("#document"), "");
    }
    setHTML($("#transcript"), "");
    $("#updates").textContent = "";
    model = level = "";
    overrides = {};
    promptReview = null;
  }
  if (revoked || machine) picked = null;
  if (revoked) {
    prompt.value = "";
    restored = null;
  } else if (machine) {
    if (mode !== "message" && !requestMode(mode))
      mode = prompt.value ? "choose" : "message";
    if (attachments.length || pendingFiles.get(attachments)?.size)
      restored = { ...restored, files: true };
    modeTurn = "";
  }
  if (revoked || machine) {
    attachments = [];
    setHTML($("#attachment"), "");
    setHTML($("#audienceHint"), "");
    setHTML($("#where"), "");
    setHTML($("#composeNote"), "");
    attachmentStatus("");
  }
  return revoked;
}
// Display only locally recognised categories. A proxy can return arbitrary
// text, including credentials, even when the normal service scrubs errors.
function diagnostic(error) {
  return Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status <= 599
    ? "HTTP " + error.status
    : "No usable response from the workspace.";
}
function details(text) {
  return (
    "<details><summary>Technical details</summary>" + esc(text) + "</details>"
  );
}
// Normalise before appending, copying or announcing anything from a provider.
function prepareRecovery(next) {
  if (next.modelError && !next.modelError.startsWith("Add a provider")) {
    next.modelError =
      next.who !== 1
        ? "A model provider is unavailable. Ask the host for help."
        : next.modelError.includes("environment variable")
          ? "Provider unavailable. Check the key environment variable."
          : "Provider unavailable. Check the configured models and connection settings.";
    next.providerIssue = true;
  }
  for (const event of next.events) {
    if (event.kind !== "error") continue;
    const status = /^Model provider returned HTTP ([1-5]\d\d)\./.exec(
      event.text,
    )?.[1];
    if (
      !status &&
      !/^(?:Model provider error\.|Model connection failed|The model connection timed out)/.test(
        event.text,
      )
    )
      continue;
    event.detail = next.who === 1 && status ? "HTTP " + status : "";
    event.text =
      next.who === 1
        ? "The model provider couldn’t complete the reply. Check Providers before sending again."
        : "The agent encountered an error. Ask the host for details.";
    event.providerIssue = true;
  }
}
function renderWarning() {
  const warning = $("#warning");
  const messages = [];
  if (memoryOnly)
    messages.push(
      "Browser storage unavailable. This sign-in is in memory only. Reloading will require a new link.",
    );
  if (failedRoute) {
    messages.push(
      "Couldn’t open " +
        esc(row(failedRoute.id)?.name || "that item") +
        ". Still viewing " +
        esc(item()?.name || "the workspace") +
        ". " +
        button("retry-read", "Retry connection", "refresh", "", "secondary") +
        button("stay-here", "Stay here", "", "", "secondary") +
        details(failedRoute.detail),
    );
  } else if (!connected) {
    messages.push(
      "Connection interrupted in " +
        esc(item()?.name || "this workspace") +
        ". Drafts are unsaved. " +
        button("retry-read", "Retry connection", "refresh", "", "secondary") +
        details(readFailure),
    );
  }
  const pending = pendingSends.get(selected);
  if (pending?.failure)
    messages.push(
      "Delivery unconfirmed in " +
        esc(row(pending.body.id)?.name || "this workspace") +
        ". Original in this tab only. " +
        button("review-send", "Review message", "", "", "secondary") +
        details(pending.failure),
    );
  const failure = state?.events.findLast((event) =>
    ["prompt", "assistant", "error"].includes(event.kind),
  );
  if (state?.providerIssue || failure?.providerIssue) {
    const message = state.providerIssue
      ? state.modelError
      : "The model provider couldn’t complete the reply.";
    messages.push(
      esc(
        owner() ? message : "The agent is unavailable. Ask the host for help.",
      ) +
        (owner() && connected
          ? " " + button("providers", "Providers", "", "", "secondary")
          : "") +
        (owner() && failure?.providerIssue && failure.detail
          ? details(failure.detail)
          : ""),
    );
  }
  if (state?.syncPending)
    messages.push(
      "Waiting for disk sync. Changes are visible. Do not repeat them.",
    );
  else if (state?.failed)
    messages.push("Changes are in memory. Could not write to disk. Retrying…");
  setHTML(
    warning,
    messages.map((message) => "<div>" + message + "</div>").join(""),
  );
  warning.hidden = messages.length === 0;
}
async function refresh(force = false, route = null) {
  if (!auth || (!force && reads) || navigation !== route) return;
  const target = route?.id ?? selected;
  const seq = ++sequence;
  reads++;
  try {
    const after = force || state?.selected !== target ? 0 : state.revision;
    const documentVersion =
      after && row(target)?.kind === "document" ? row(target).version : 0;
    const next = await api("state", {
      id: target,
      kind: "delta",
      subject: state?.who || 0,
      after,
      version: documentVersion,
      token: instance,
      cursor: state?.selected === target ? state.cursor : "",
      name: frame,
    });
    if (seq !== sequence || !auth) return;
    if (route) failedRoute = null;
    const reconnecting = !connected;
    if (reconnecting) {
      connected = true;
      readFailure = "";
      app.classList.remove("offline");
      widget?.setConnected(true);
      if (!next) restoreControls();
      renderWarning();
    }
    if (!next) return;
    if (next.live?.approvalMs)
      next.live.approvalDeadline = performance.now() + next.live.approvalMs;
    if (next.live?.repeatGrant)
      next.live.repeatGrant.deadline =
        performance.now() + next.live.repeatGrant.expiresMs;
    indexRows(next);
    if (next.unchangedContent) {
      const current = next.byId.get(target);
      if (
        !documentVersion ||
        !next.partialRows ||
        next.selected !== target ||
        current?.kind !== "document" ||
        current.version !== documentVersion ||
        current.role !== row(target)?.role ||
        next.work !== state.work ||
        !next.append ||
        next.cursor !== state.cursor
      ) {
        if (!force) return refresh(true, route);
        throw new Error("Cannot reuse the previous document.");
      }
      next.text = state.text;
      next.html = state.html;
    }
    prepareRecovery(next);
    if (next.append)
      next.events = next.events.length
        ? state.events.concat(next.events)
        : state.events;
    if (!next.work || next.byId.get(next.selected)?.role < 2)
      next.events = next.events.filter((event) => event.kind !== "jev");
    const old = row(state?.selected);
    const lost = purgeRevoked(next);
    if (route || selected !== next.selected || state?.folder !== next.folder)
      knownChanges.clear();
    if (state && suggestionScope(state) !== suggestionScope(next))
      clearSuggestions();
    if (route || selected !== next.selected) {
      clearCopy();
      clearToast();
      if (selected && !lost) {
        if (
          prompt.value ||
          attachments.length ||
          pendingFiles.get(attachments)?.size
        )
          drafts.set(selected, {
            text: prompt.value,
            attachments,
            mode,
            modeTurn,
            overrides,
            promptReview,
            restored,
            picked,
          });
        else drafts.delete(selected);
      }
      hideTerminal(false);
      closePanel(true);
      stopWidget();
      clearSuggestions();
      edit = null;
      docHistory = null;
      selected = next.selected;
      const draft = drafts.get(selected);
      attachments = draft?.attachments || [];
      attachmentStatus("");
      prompt.value = draft?.text || "";
      history[
        route && !route.replace && selected ? "pushState" : "replaceState"
      ](null, "", routeUrl());
    }
    instance = next.instance;
    const previous = state;
    state = next;
    for (const [id, draft] of decisionDrafts) {
      if (
        !row(id)?.awaitingTool ||
        (id === selected &&
          (state.live.turn !== draft.turn ||
            !state.live.dialogs.some((d) => d.id === draft.name)))
      ) {
        decisionDrafts.delete(id);
      }
    }
    if (!previous) loadTabDrafts();
    let finished = false;
    if (previous?.selected === state.selected) {
      const earlier = activity(old, previous).join(", ");
      const labels = activity(item(), state);
      const current = labels.join(", ");
      const dialog = state.live?.dialogs?.find(
        (d) =>
          state.live.turn !== previous.live?.turn ||
          !previous.live?.dialogs?.some((old) => old.id === d.id),
      );
      const last = previous.events?.at(-1)?.id || 0;
      const reply = state.events?.findLast(
        (e) => e.id > last && ["assistant", "error"].includes(e.kind),
      );
      finished =
        !route &&
        !reconnecting &&
        old?.running &&
        labels[0] === "Finished" &&
        reply?.kind === "assistant";
      const request =
        worker(item()) &&
        state.events?.some((e) => e.id > last && e.kind === "request");
      if (dialog || request || reply || (current && earlier !== current))
        $("#updates").replaceChildren(
          document.createTextNode(
            dialog
              ? (dialog.method === "select"
                  ? "Question. "
                  : "Approval required. ") + toolQuestion(dialog)
              : request
                ? "A teammate is waiting for review."
                : reply
                  ? replyAnnouncement(labels, reply)
                  : current,
          ),
        );
    } else $("#updates").textContent = "";
    if (!state.selected && state.rows.length) {
      // If the fallback request fails, leave no revoked content on screen or in tab recovery.
      saveTabDrafts();
      render();
      const first =
        state.rows.find((r) => r.active && r.kind === "project") ||
        state.rows.find((r) => r.active) ||
        state.rows[0];
      return navigate(first.id, true);
    }
    if (!state.selected) selected = 0;
    const p = item();
    if (route) {
      railFilter = "";
      for (const parent of ancestors(p)) folded.delete(parent.id);
    }
    // A background poll cannot count as opening a changed draft for review.
    if (p?.kind === "document" && route) {
      const recovery = drafts.get(p.parent)?.restored;
      if (recovery?.plan) recovery.viewed = { id: p.id, version: p.version };
    }
    if (route || !old || old.id !== p?.id) {
      overrides = drafts.get(selected)?.overrides || {};
      promptReview = drafts.get(selected)?.promptReview || null;
      restored = drafts.get(selected)?.restored || null;
      picked = drafts.get(selected)?.picked || null;
      mode = drafts.get(selected)?.mode || (worker(p) ? "prompt" : "message");
      modeTurn = drafts.get(selected)?.modeTurn || "";
    }
    model = overrides.model ?? state.model;
    level = overrides.thinking ?? state.thinking;
    for (const s of terminals.values()) {
      if (
        s.root !== instance ||
        (s.id === selected &&
          (!worker(p) || (s.token && s.folder !== state.folder)))
      )
        disposeTerminal(s);
    }
    if (!worker(p) && panel) closePanel();
    if (panel === "plan" && planDocument()?.id !== activeReview?.document)
      closePanel();
    saveTabDrafts();
    if (
      edit &&
      (!p || p.id !== edit.id || p.role < 2 || (!p.active && !edit.dirty))
    )
      edit = null;
    gate.hidden = true;
    app.hidden = false;
    render(
      previous?.rows === state.rows &&
        previous.selected === state.selected &&
        previous.name === state.name &&
        previous.work === state.work,
      next.unchangedContent && !edit && old?.active === p?.active,
    );
    if (finished && !reducedMotion.matches) {
      const mark = $("#bar .activity svg");
      mark?.classList.add("finished");
      mark?.addEventListener(
        "animationend",
        () => mark.classList.remove("finished"),
        { once: true },
      );
    }
    checkChooser();
    if (route) revealRow();
  } catch (e) {
    if (seq !== sequence || !auth) return;
    connected = false;
    readFailure = diagnostic(e);
    if (route) failedRoute = { id: route.id, detail: readFailure };
    clock.stop();
    app.classList.add("offline");
    widget?.setConnected(false);
    if (!app.hidden) {
      renderWarning();
      restoreControls();
    }
    if (force) throw new Error("Couldn’t refresh the workspace.");
  } finally {
    reads--;
  }
}
function restoreControls() {
  const place = item();
  if (!place) return;
  if (!$("#composer").hidden) renderComposer(place);
  if (edit && $("#docState")) documentStatus(place);
  const tail = $("#transcript .live");
  if (place.running && connected && !document.hidden && tail && !tail.hidden)
    clock.show(tail, state.live, activity(place, state)[0]);
}
function endNavigation() {
  clearTimeout(navigation?.placeholder);
  clearTimeout(navigation?.delay);
  $("#opening").hidden = true;
  $("#opening").textContent = "";
  navigation = null;
  app.inert = false;
  app.removeAttribute("aria-busy");
}
function cancelStartupRetry() {
  clearTimeout(startupRetry?.timer);
  startupRetry = null;
}
// Only retry the numeric workspace route, never the one-use link exchange.
function retryStartup(route, error) {
  const delay = [500, 1500][route.attempt];
  startupRetry = route;
  gate.hidden = false;
  gate.innerHTML =
    '<section class="login"><h1>Workspace unavailable</h1><p role="alert">' +
    esc(error.message) +
    "</p><p>" +
    (delay ? "Retrying…" : "Automatic retries paused.") +
    "</p>" +
    button("retry-route", "Retry now", "refresh") +
    button("logout", "Sign out", "logout") +
    "</section>";
  if (delay)
    route.timer = setTimeout(() => {
      if (startupRetry === route && auth)
        run(() => navigate(route.id, true, route.attempt + 1));
    }, delay);
}
async function navigate(id, replace = false, attempt = 0) {
  closeChooser(false);
  if (
    (edit ||
      widgetDraft ||
      discard.open ||
      docHistory ||
      $("#dialogForm")?.dirty) &&
    !(await leaveEditor())
  )
    return;
  cancelStartupRetry();
  clearCopy();
  modal.close();
  setDrawer(false);
  const route = { id: Number(id), replace, attempt };
  if (navigation) endNavigation();
  navigation = route;
  app.inert = true;
  app.setAttribute("aria-busy", "true");
  document.title = "Bloodwaffle";
  const opening = $("#opening");
  if (!app.hidden) {
    route.placeholder = setTimeout(() => {
      opening.hidden = false;
      opening.textContent = "Opening…";
    }, 250);
    route.delay = setTimeout(() => {
      opening.textContent =
        "Still waiting for " +
        (row(route.id)?.name || "the workspace") +
        " to load…";
    }, 3000);
  }
  try {
    await refresh(true, route);
    if (navigation === route) {
      sizePrompt();
      scrollToLatest();
      return true;
    }
  } catch (error) {
    if (navigation !== route || !auth) return;
    if (app.hidden) retryStartup(route, error);
    else document.title = (item() ? item().name + " · " : "") + "Bloodwaffle";
  } finally {
    if (navigation === route) {
      endNavigation();
      history.replaceState(
        null,
        "",
        startupRetry === route ? "/#" + route.id : routeUrl(),
      );
    }
  }
}
window.addEventListener("popstate", () => run(revisit));
let pollTimer,
  pollGeneration = 0,
  offlineDelay = 0;
async function poll(force = false) {
  const generation = ++pollGeneration;
  clearTimeout(pollTimer);
  // A read failure already has a persistent notice. Announcing it again
  // with a toast would cover the very draft we're trying to preserve.
  if (state && !app.hidden && !document.hidden)
    await refresh(force).catch((error) => {
      if (connected) showError(error);
    });
  if (generation !== pollGeneration || document.hidden) return;
  offlineDelay =
    connected || !state
      ? 0
      : Math.min(15000, offlineDelay ? offlineDelay * 2 : 2000);
  const interval =
    item()?.running || state?.loading ? 240 : widget ? 550 : 1800;
  pollTimer = setTimeout(poll, offlineDelay || interval);
}
function resumePolling() {
  if (document.hidden) return clock.stop();
  shell?.wake?.();
  run(() => poll(true));
}
document.addEventListener("visibilitychange", resumePolling);
window.addEventListener("online", resumePolling);
function fitDraft() {
  // Measuring the draft briefly makes the transcript taller, which can move
  // its scroll position. Put the reader back once the draft has its height.
  const saved = reader.capture();
  prompt.style.height = "auto";
  if (prompt.value) prompt.style.height = prompt.scrollHeight + "px";
  reader.restore(saved);
}
function sizePrompt() {
  fitDraft();
  if (item() && !$("#composer").hidden) renderComposer(item());
}
prompt.addEventListener("input", sizePrompt);
let promptWidth = 0;
new ResizeObserver(([entry]) => {
  if (entry.contentRect.width === promptWidth) return;
  promptWidth = entry.contentRect.width;
  // Changing the observed textarea's height during delivery creates a
  // ResizeObserver loop, even when WebKit reflows a single line by 1 px.
  if (promptWidth && prompt.value) requestAnimationFrame(fitDraft);
}).observe(prompt);
const viewport = window.visualViewport;
function fitViewport() {
  // A software keyboard can shrink the visible viewport without changing dvh.
  const visible = viewport?.scale === 1;
  const inset = visible ? Math.max(0, innerHeight - viewport.height) : 0;
  document.documentElement.style.setProperty("--keyboard-inset", inset + "px");
  app.style.top = visible ? viewport.offsetTop + "px" : "";
  app.classList.toggle("short", innerHeight - inset <= 520);
}
viewport?.addEventListener("resize", fitViewport);
viewport?.addEventListener("scroll", fitViewport);
fitViewport();
function syncRail() {
  const visible = drawerMode()
    ? app.classList.contains("open")
    : !app.classList.contains("collapsed");
  for (const toggle of [
    $("#rail .brand button"),
    $("#scrim"),
    $("#bar .collapse"),
  ]) {
    if (!toggle) continue;
    toggle.setAttribute("aria-controls", "rail");
    toggle.setAttribute("aria-expanded", String(visible));
  }
}
function setDrawer(open) {
  app.classList.toggle("open", open);
  syncRail();
  $("#work").inert = open;
  if (open) {
    $("#rail [data-act=rail]").focus();
    revealRow();
  } else if (drawerMode() && $("#rail").contains(document.activeElement))
    $("#bar .collapse")?.focus();
}
drawer.addEventListener("change", () => {
  // The new toggle may already have been used before the media event arrives.
  if (drawer.matches) syncRail();
  else setDrawer(false);
});

let railFilter = "",
  railDeadline;
const railLabels = { needs: "Needs you", working: "Working", recent: "Recent" };
const placeTypes = {
  global: "Workspace",
  project: "Space",
  session: "Session",
  document: "Document",
  widget: "Widget",
};
function ancestors(p) {
  const path = [];
  for (let parent = row(p?.parent); parent; parent = row(parent.parent))
    path.unshift(parent);
  return path;
}
function placePath(p) {
  return [...ancestors(p), p].map((r) => r.name).join(" / ");
}
function revealRow() {
  $("#tree .canonical .branch.selected")?.scrollIntoView({ block: "nearest" });
}
function waitingTool(p) {
  return (
    worker(p) &&
    p.awaitingTool &&
    p.running &&
    (p.id !== selected ||
      (state.live?.dialogs?.length &&
        state.live.approvalDeadline > performance.now()))
  );
}
function decisions() {
  const result = [];
  for (const p of state.rows) {
    if (!worker(p)) continue;
    if (waitingTool(p)) result.push({ p, tool: true });
    if (p.pendingEvent && p.pending) result.push({ p, tool: false });
  }
  return result;
}
function decisionButton({ p, tool }) {
  const kind = tool
    ? p.awaitingQuestion
      ? "Question"
      : "Tool approval"
    : p.pending + (p.pending === 1 ? " request" : " requests");
  const label = tool ? kind + " · " + p.name : p.name + " · " + kind;
  const where = row(p.parent)?.name || "Direct access";
  const detail = where + " · #" + p.id;
  return button(
    tool ? "review-tool" : "hit",
    label,
    tool ? "inbox" : itemIcon(p),
    tool ? p.id : p.id + "-" + p.pendingEvent,
    "row decision",
  )
    .replace(
      "<button ",
      () =>
        '<button aria-label="' +
        esc(label) +
        '" aria-description="' +
        esc(detail) +
        '" title="' +
        esc(placePath(p)) +
        '" ',
    )
    .replace(
      ell(label),
      () =>
        '<span class="location">' +
        ell(p.name) +
        "<small>" +
        esc(kind) +
        " · " +
        esc(detail) +
        "</small></span>",
    );
}
function approvalItems() {
  return (
    decisions().map(decisionButton).join("") ||
    "<p>No outstanding approvals.</p>"
  );
}
function branch(p, depth, canonical) {
  const labels = activity(p, state);
  const path = placePath(p);
  const disclosure =
    canonical && state.children.has(p.id)
      ? ib(
          "fold",
          (folded.has(p.id) ? "Expand " : "Collapse ") + p.name,
          folded.has(p.id) ? "right" : "down",
          p.id,
          "disclosure",
        ).replace(
          "<button ",
          '<button aria-expanded="' + !folded.has(p.id) + '" ',
        )
      : "";
  const where = row(p.parent)?.name;
  const title = button(
    "open",
    p.name,
    itemIcon(p),
    p.id,
    "item",
    undefined,
    labels,
  )
    .replace(' title="' + esc(p.name) + '"', () => ' title="' + esc(path) + '"')
    .replace(
      "<button ",
      '<button aria-roledescription="' + placeTypes[p.kind] + '" ',
    )
    .replace(ell(p.name), () =>
      !canonical && where
        ? '<span class="location">' +
          ell(p.name) +
          '<small class="ellipsis">' +
          esc(where) +
          "</small></span>"
        : ell(p.name),
    );
  return (
    '<div class="branch ' +
    (p.id === selected ? "selected" : "") +
    '" style="--level:' +
    Math.min(depth, 3) +
    '">' +
    disclosure +
    title +
    (waitingTool(p)
      ? ib(
          "review-tool",
          "Review tool in " + p.name,
          "inbox",
          p.id,
          "reviewTool",
        )
      : "") +
    ib("menu", p.name + " options", "more", p.id, "more") +
    "</div>"
  );
}
function tree(rows, canonical = true) {
  const stack = [{ rows, index: 0 }];
  const html = ['<ul role="list">'];
  while (stack.length) {
    const frame = stack.at(-1);
    if (frame.index === frame.rows.length) {
      stack.pop();
      html.push(stack.length ? "</ul></li>" : "</ul>");
      continue;
    }
    const p = frame.rows[frame.index++];
    html.push("<li>", branch(p, stack.length - 1, canonical));
    const children = canonical && state.children.get(p.id);
    if (children && !folded.has(p.id)) {
      html.push('<ul role="list">');
      stack.push({ rows: children, index: 0 });
    } else html.push("</li>");
  }
  return html.join("");
}
function filterResults(waiting) {
  if (railFilter === "needs")
    return waiting.length
      ? '<ul role="list">' +
          waiting
            .map((entry) => "<li>" + decisionButton(entry) + "</li>")
            .join("") +
          "</ul>"
      : "<p>No decisions waiting.</p>";
  const sessions = state.rows.filter(
    (p) =>
      p.active &&
      p.kind === "session" &&
      (railFilter !== "working" || p.running),
  );
  if (railFilter === "recent")
    sessions.sort((a, b) => b.updated - a.updated || b.id - a.id);
  return sessions.length ? tree(sessions, false) : "<p>No sessions.</p>";
}
const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl ";
const sendKey = () => (touch.matches ? modifier + "Enter" : "Enter");
const searchCommand = { label: "Search", shortcut: modifier + "K" };
const helpCommand = {
  key: "keyboard",
  label: "Keyboard shortcuts",
  icon: "keyboard",
};
const saveKey = modifier + "S";

function railShortcuts(waiting) {
  const canCreate = state.rows.some(
    (r) => r.active && r.role >= 2 && ["global", "project"].includes(r.kind),
  );
  const shortcuts = $("#shortcuts");
  setHTML(
    shortcuts,
    (canCreate
      ? '<div class="create">' +
        button("new", "New session", "plus", "", "row primary") +
        ib("create-menu", "Create in a space", "down") +
        "</div>"
      : "") +
      '<button class="row" data-act="search" aria-label="Search" aria-keyshortcuts="Meta+k Control+k">' +
      icon("search") +
      'Search<kbd class="end">' +
      searchCommand.shortcut +
      "</kbd></button>" +
      Object.entries(railLabels)
        .map(
          ([id, label]) =>
            '<button class="row" data-act="filter" data-id="' +
            id +
            '" aria-label="' +
            label +
            '">' +
            icon(
              { needs: "inbox", working: "working", recent: "history" }[id],
            ) +
            label +
            '<span class="end count"></span></button>',
        )
        .join(""),
  );
  for (const filter of shortcuts.querySelectorAll("[data-act=filter]")) {
    const id = filter.dataset.id;
    filter.setAttribute("aria-pressed", String(railFilter === id));
    const count =
      id === "needs"
        ? waiting.reduce(
            (n, entry) => n + (entry.tool ? 1 : entry.p.pending),
            0,
          )
        : id === "working"
          ? state.rows.filter((r) => r.active && r.running).length
          : 0;
    const label = count ? count.toLocaleString() : "";
    filter.setAttribute("aria-description", label);
    filter.querySelector(".count").textContent = label;
  }
}
function renderRail() {
  const root = row(1),
    p = space(),
    waiting = decisions();
  const pins = state.rows.filter((r) => r.pinned && r.active);
  const inbox = $("#approvalItems");
  if (inbox && modal.open) setHTML(inbox, approvalItems());
  railShortcuts(waiting);
  const groups = [
    ...(state.children.get(1) || []),
    ...(state.children.get(0) || []),
  ];
  const showRoot =
    root &&
    (selected === 1 ||
      root.pinned ||
      groups.some((r) => r.parent === 1 && r.kind !== "project"));
  const rows = showRoot ? [root, ...groups.filter((r) => !r.parent)] : groups;
  const nav = railFilter
    ? '<div class="section">' +
      railLabels[railFilter] +
      "</div>" +
      '<div class="results">' +
      filterResults(waiting) +
      "</div>"
    : (pins.length
        ? '<div class="section">Pinned</div><div class="pins">' +
          tree(pins, false) +
          "</div>"
        : "") +
      '<div class="section">Spaces' +
      (root?.role >= 3 || p?.role >= 3
        ? ib("new-project", "New space", "plus", root?.role >= 3 ? 1 : p.id)
        : "") +
      '</div><div class="canonical">' +
      tree(rows) +
      "</div>" +
      (state.rows.some((r) => !r.active)
        ? button("archive", "Archive", "archive", "", "row archive")
        : "");
  const treeElement = $("#tree");
  const focused = document.activeElement;
  const action = treeElement.contains(focused) && focused.dataset.act;
  const scope = focused.closest(".pins,.results,.canonical")?.className;
  const y = action && focused.getBoundingClientRect().top;
  setHTML(treeElement, nav);
  renaming?.sync(focused);
  if (action && !focused.isConnected) {
    const group = scope && treeElement.querySelector("." + scope);
    const match = Array.from(
      (group || treeElement).querySelectorAll("[data-act]"),
    ).find(
      (b) => b.dataset.act === action && b.dataset.id === focused.dataset.id,
    );
    if (match) treeElement.scrollTop += match.getBoundingClientRect().top - y;
    (
      match ||
      $("#shortcuts [aria-pressed=true]") ||
      $("#rail [data-act=rail]")
    ).focus({ preventScroll: true });
  }
  setHTML(
    $("#account"),
    avatar(state.name) +
      '<div class="user">' +
      ellAccount(state.name) +
      "<small>" +
      (owner() ? "Owner" : names[item()?.role || 0]) +
      "</small></div>" +
      ib(helpCommand.key, helpCommand.label, helpCommand.icon, "", "end") +
      ib("settings", "Settings", "settings"),
  );
  clearTimeout(railDeadline);
  const remaining = state.live?.approvalDeadline - performance.now();
  if (remaining > 0)
    railDeadline = setTimeout(() => {
      renderRail();
      renderBar(item());
    }, remaining + 1);
}
$("#tree").addEventListener("keydown", (e) => {
  const b = e.target.closest(".branch .item");
  if (
    !b ||
    e.defaultPrevented ||
    e.isComposing ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey
  )
    return;
  const rows = [...$("#tree").querySelectorAll(".branch:not([hidden]) .item")];
  const index = rows.indexOf(b);
  const entry = b.closest("li");
  const toggle = entry.querySelector(":scope > .branch .disclosure");
  let next;
  switch (e.key) {
    case "ArrowUp":
      next = rows[index - 1];
      break;
    case "ArrowDown":
      next = rows[index + 1];
      break;
    case "Home":
      next = rows[0];
      break;
    case "End":
      next = rows.at(-1);
      break;
    case "ArrowRight":
      if (toggle?.getAttribute("aria-expanded") === "false") toggle.click();
      else next = entry.querySelector(":scope > ul > li > .branch .item");
      break;
    case "ArrowLeft":
      if (toggle?.getAttribute("aria-expanded") === "true") toggle.click();
      else next = entry.parentElement.closest("li")?.querySelector(".item");
      break;
    default:
      return;
  }
  e.preventDefault();
  next?.focus();
});
function ellAccount(name) {
  return '<strong class="ellipsis">' + esc(name) + "</strong>";
}
function renderBar(p) {
  const pending = edit || panel ? state.rows.filter(waitingTool) : [];
  const toolsBanner = $("#waitingTools");
  toolsBanner.hidden = !pending.length;
  setHTML(
    toolsBanner,
    pending.length === 1
      ? '<strong class="ellipsis">' +
          esc(pending[0].name) +
          "</strong>" +
          button(
            "review-tool",
            pending[0].awaitingQuestion
              ? "Review question"
              : "Review waiting tool",
            "inbox",
            pending[0].id,
            "outline small",
          )
      : pending.length
        ? button(
            "inbox",
            (pending.some((p) => p.awaitingQuestion)
              ? "Review decisions ("
              : "Review waiting tools (") +
              pending.length.toLocaleString() +
              ")",
            "inbox",
            "",
            "outline small",
          )
        : "",
  );
  const online = [
    ...new Set(
      state.online.filter((x) => x.id !== state.who).map((x) => x.name),
    ),
  ].join(", ");
  const place = p
    ? '<span class="place-icon">' + icon(itemIcon(p)) + "</span>"
    : "";
  const sharing =
    p?.role === 4 ? button("share", "Share", "share", p.id, "outline") : "";
  const tools = worker(p)
    ? '<span class="rule"></span>' +
      ib(
        "files",
        "Files",
        "file",
        "",
        ["files", "changes", "plan"].includes(panel) ? "on" : "",
      ) +
      ib("terminal", "Terminal", "terminal", "", shell ? "on" : "")
    : "";
  setHTML(
    $("#bar"),
    ib("rail", "Show sidebar", "sidebar", "", "collapse").replace(
      "</button>",
      '<span class="count"></span></button>',
    ) +
      place +
      '<div class="bar-title">' +
      '<h1 id="currentPlace" tabindex="-1" title="' +
      esc(p ? placePath(p) : "Bloodwaffle") +
      '">' +
      esc(p?.name || "Bloodwaffle") +
      '</h1><div class="details">' +
      (p?.parent
        ? '<small class="path ellipsis">' +
          esc(
            ancestors(p)
              .map((r) => r.name)
              .join(" / "),
          ) +
          "</small>"
        : "") +
      '<div class="activity-list"></div></div></div>' +
      '<span class="end"></span>' +
      '<small class="presence ellipsis" hidden></small>' +
      sharing +
      tools +
      (p ? ib("menu", "Item options", "more", p.id, "item-options") : ""),
  );
  const count = $("#shortcuts [data-id=needs] .count")?.textContent || "";
  const toggle = $("#bar .collapse");
  toggle.querySelector(".count").textContent = count;
  toggle.setAttribute(
    "aria-description",
    count ? count + " awaiting review" : "",
  );
  // A peer can leave between pointer-down and pointer-up. Keep the
  // pressed controls mounted when only the presence label changes.
  setHTML($("#bar .activity-list"), activityMarks(activity(p, state)));
  const presence = $("#bar .presence");
  if (presence.textContent !== online) {
    presence.textContent = online;
    presence.hidden = !online;
  }
  syncRail();
  for (const toggle of $("#bar").querySelectorAll(
    '[data-act="files"],[data-act="terminal"]',
  )) {
    toggle.setAttribute(
      "aria-controls",
      toggle.dataset.act === "terminal" ? "terminalDock" : "panel",
    );
    toggle.setAttribute(
      "aria-expanded",
      String(toggle.classList.contains("on")),
    );
  }
}
// The server supplies the available actions and the exact version reviewed.
const actionButton = (a) =>
  button(
    "agent-action",
    a.op === "approve-plan" ? "Review v" + a.version : a.label,
    a.op === "compose" ? "list" : "",
    JSON.stringify(a),
    "outline small",
  );
function render(unchangedRows = false, unchangedDocument = false) {
  // Composer controls and approval banners can change the available height
  // temporarily. Restore the reading position only after they have settled.
  const saved = reader.capture();
  if (planView && !planView.current()) planView.invalidate();
  if (modal.open && approvalIsCurrent && !approvalIsCurrent()) {
    approvalIsCurrent = null;
    if (modal.classList.contains("toolDecision")) {
      modal.close();
      toast("This approval is no longer active. Review the current turn.");
    } else {
      for (const control of modal.querySelectorAll(
        '[type="submit"], .decisionActions button:not([data-act=close])',
      ))
        control.disabled = true;
      toast(
        "The request, draft or session settings changed. Close this dialog and review again.",
      );
    }
  }
  const p = item(),
    start = p?.kind === "global" || p?.kind === "project",
    doc = p?.kind === "document",
    applet = p?.kind === "widget";
  document.title = (p ? p.name + " · " : "") + "Bloodwaffle";
  if (!unchangedRows || p?.awaitingTool) renderRail();
  else if (p?.kind === "session") {
    const labels = activity(p, state);
    for (const marks of $("#tree").querySelectorAll(
      ".branch.selected .activity-list",
    )) {
      setHTML(marks, activityMarks(labels));
      marks.parentElement.setAttribute("aria-description", labels.join(", "));
    }
  }
  renderBar(p);
  const strip = $("#contextActions");
  const plan = p?.kind === "session" && worker(p) && planDocument();
  strip.hidden = !state.status || !!edit;
  setHTML(
    strip,
    strip.hidden
      ? ""
      : "<strong>" +
          icon("list") +
          esc(state.status) +
          "</strong>" +
          (plan
            ? button("show-plan", "Review plan", "list", "", "outline small")
            : state.actions.map(actionButton).join("")),
  );
  const canWrite = p && p.role >= 2 && p.active;
  $("#room").classList.toggle("start", Boolean(start));
  $("#welcome").hidden = !start || !canWrite;
  const recent = $("#recentSessions");
  const sessions =
    start && p.active
      ? (state.children.get(p.id) || [])
          .filter((child) => child.kind === "session")
          .sort((a, b) => b.updated - a.updated || b.id - a.id)
          .slice(0, 3)
      : [];
  recent.hidden = !sessions.length;
  setHTML(
    recent,
    sessions.length
      ? '<span class="dim">Recent sessions</span>' +
          sessions
            .map(
              (s) =>
                '<a href="#' +
                s.id +
                '" class="ellipsis" aria-label="Resume ' +
                esc(s.name) +
                '">' +
                esc(s.name) +
                "</a>",
            )
            .join("")
      : "",
  );
  if (!start || !canWrite) {
    setHTML($("#welcomeContext"), "");
    setHTML($("#welcomeAction"), "");
  }
  $("#transcript").hidden = p?.kind !== "session";
  $("#document").hidden = !doc;
  $("#widget").hidden = !applet;
  if (!applet) stopWidget();
  if (!doc) {
    docHistory = null;
    setHTML($("#document"), "");
  }
  if (p?.kind !== "session") {
    clock.stop();
    reader.reset();
    setHTML($("#transcript"), "");
  }
  $("#composer").hidden = doc || applet || !canWrite;
  renderPendingReview(p);
  renderDelivery(p);
  $("#readOnly").hidden = !!(canWrite || doc || applet);
  renderWarning();
  if (!p) {
    setHTML(
      $("#readOnly"),
      "No spaces are shared with you. Ask the owner for an invitation.",
    );
    setHTML($("#document"), "");
    setHTML($("#transcript"), "");
    return;
  }
  if (!canWrite)
    setHTML(
      $("#readOnly"),
      p.active
        ? start
          ? "View only · Open a session or document from the sidebar."
          : "View only · Ask an admin for permission to reply."
        : "Archived · " +
            (p.archived && p.role >= 3
              ? button("restore", "Restore", "archive", p.id, "outline")
              : "Restore its parent to continue."),
    );
  if (doc && !unchangedDocument) renderDocument(p);
  if (applet) renderWidget(p);
  if (!doc && !applet && canWrite) renderComposer(p);
  if (p.kind === "session") renderChat(p, saved);
  if (modal.open && $("#keyReference"))
    setHTML($("#keyReference"), shortcutReference());
  if (hintOwner && (!hintOwner.isConnected || hintOwner.disabled))
    hideKeyHint();
}
const starters = [
  {
    label: "Explore code",
    icon: "code",
    mode: "inspect",
    text: "Give me a tour of this project. Where does it start, and how do the main pieces fit together?",
  },
  {
    label: "Review changes",
    icon: "git",
    mode: "review",
    text: "Review the uncommitted changes for bugs and missing tests. Point to the relevant files and lines without editing anything.",
  },
  {
    label: "Find tests",
    icon: "flask",
    text: "Where are the tests for this project? Show me how to run a single test and the full suite.",
  },
];
function renderWelcome(p, canRun, setup) {
  const chat = mode === "message";
  setHTML(
    $("#welcomeContext"),
    "New session in <strong>" +
      esc(p.name) +
      "</strong> · " +
      esc(state.name) +
      " · " +
      (owner() ? "Owner" : names[p.role]),
  );
  $("#welcome h2").textContent = chat
    ? "Start a conversation"
    : setup
      ? "Set up your workspace"
      : "What shall we build?";
  const hint = $("#welcome p");
  if (!canRun)
    hint.textContent =
      "Send a message to start a session. You can then request an agent run for review.";
  else if (setup) {
    hint.textContent = owner()
      ? "Connect a local or hosted model to run the agent, or start with your team."
      : "Ask the owner to connect a model.";
  } else if (chat)
    hint.textContent = "Everyone in this session can read your message.";
  else if (!state.folder)
    hint.textContent = owner()
      ? "Choose a project folder in the space settings to work with files."
      : "Ask the owner to choose a project folder to work with files.";
  else hint.textContent = "";
  hint.hidden = !hint.textContent;
  setHTML(
    $("#welcomeAction"),
    setup && canRun
      ? button("mode", "Write a team message", "chat", "message", "outline")
      : "",
  );
}
const promptMode = (m = mode) =>
  m === "prompt" || m === "inspect" || m === "review";
const requestMode = (m = mode) => m === "request" || m === "request_inspect";
const supportsInspect = () => !!state?.capabilities?.includes("inspect");
const supportsReview = () =>
  supportsInspect() && !!state?.capabilities?.includes("review-changes");
const planningDraft = () => /^\/plan(?:\s|$)/.test(prompt.value.trim());
const inspectTextMode = (m = mode) =>
  promptMode(m) || requestMode(m) || queuedMode(m);
const inspectCommand = (text) =>
  /^\/(?:inspect|builtin:review)(?:\s|$)/.test(text.trim()) ||
  // The server keeps built-in Review read-only in every mode.
  (!!chosenCommand(text) && !!picked.inspect);
const inspectDraft = (m = mode, text = prompt.value) =>
  m === "inspect" ||
  m === "review" ||
  m === "request_inspect" ||
  m === "steer_inspect" ||
  (inspectTextMode(m) && inspectCommand(text));
const audienceLabel = (p) =>
  ({
    message: "Message team",
    request: planningDraft() ? "Request a plan" : "Request a run",
    request_inspect: "Request inspection",
    steer: "Steer agent",
    steer_inspect: "Steer · Inspect",
    follow_up: "Queue follow-up",
    prompt: p.running ? "Queue follow-up" : "Ask agent",
    inspect: p.running ? "Queue follow-up" : "Inspect",
    review: "Review · Inspect",
    choose: "Choose audience",
  })[mode];
function reviewHint() {
  const { model } = destination(state, overrides);
  return (
    "Review · HEAD to working tree · Selected changes may reach " +
    (model || "the chosen model") +
    " · Read-only tools"
  );
}
function audienceHint(p) {
  if (mode === "choose")
    return "Machine access changed. Choose an audience for this draft.";
  if (mode === "message")
    return "Everyone in the session can read this message. It isn’t sent as a prompt. Session history may reach the provider later.";
  if (mode === "request_inspect")
    return "Everyone in the session can read this request. Someone with machine access must approve read-only inspection (writes, edits and Bash disabled).";
  if (mode === "request")
    return (
      "Everyone in the session can read this request. Someone with machine access must approve " +
      (planningDraft() ? "read-only planning." : "it.")
    );
  if (mode === "review")
    return (
      reviewHint() +
      ". Staged, unstaged and untracked changes are compared together. Everyone in the session can read your prompt. Writes, edits and Bash are disabled."
    );
  if (mode === "inspect" || mode === "steer_inspect")
    return "Read-only inspection. Writes, edits and Bash are disabled. No plan document is created.";
  const target = p.running
    ? state.live.model
    : destination(state, overrides).model;
  return (
    "Everyone in the session can read your prompt. " +
    (target ? target + " receives" : "The selected provider receives") +
    " prompts, attachments and tool results. Session history may also reach the provider."
  );
}
function composerChoice(act, label) {
  return button(act, label, "", "", "choice").replace(
    "</button>",
    icon("down") + "</button>",
  );
}
function thinkingSummary(target) {
  const label = thinkingLabel(target.thinking || "default");
  return !level && target.thinking ? "Inherited · " + label : label;
}
function modelProblem(p) {
  if (inspectDraft() && !supportsInspect())
    return "This server does not support read-only inspection. Update the server or choose another mode.";
  if (mode === "review") {
    if (!supportsReview())
      return "This server cannot compare current changes. Update the server or choose another mode.";
    if (p.running) return "Wait for the turn to finish to review changes.";
    if (planningDraft())
      return "Remove /plan to review changes, or choose Ask agent.";
  }
  if (!promptMode() || p.running) return "";
  const target = destination(state, overrides);
  if (!state.models.length)
    return owner()
      ? ""
      : "No model connected. You can still message your team.";
  if (!state.models.includes(target.model))
    return "Choose an available model before sending.";
  if (!thinkingLevels(target.model).includes(target.thinking))
    return (
      target.model +
      " does not support " +
      target.thinking +
      ". Choose a supported thinking level."
    );
  return "";
}
// A session can start another turn (or the server can restart) while this
// control is on screen. Capture the displayed turn, including its instance.
const turnControl = (id, name) =>
  JSON.stringify({ id, token: state.live.turn, name });
const currentTurn = ({ id, token }) =>
  !!token &&
  id === selected &&
  item()?.running &&
  worker(item()) &&
  token === state.live.turn;
const queuedMode = (mode) =>
  mode === "steer" || mode === "steer_inspect" || mode === "follow_up";
const attachmentLabel = (file) =>
  file.path || file.name || row(file.document)?.name || "Unavailable document";
function attachmentChip(file, index) {
  const label = attachmentLabel(file);
  const doc = file.document && row(file.document);
  const version = file.document ? " · v" + file.version.toLocaleString() : "";
  const size = fileSize(
    file.document
      ? doc?.version === file.version
        ? doc.documentBytes
        : null
      : file.size,
  );
  const description = label + version + " · " + size;
  return (
    '<button type="button" data-act="detach" data-id="' +
    index +
    '" aria-label="' +
    esc("Remove " + description) +
    '" title="' +
    esc(description) +
    '">' +
    icon("close") +
    ell(label + version) +
    "<small>" +
    size +
    "</small>" +
    "</button>"
  );
}
function composerNotice(p, problem) {
  if (problem) return problem;
  if (mode === "choose") return audienceHint(p);
  if (blockedQueue(p))
    return "Attachments stay with your next prompt. Choose Queue follow-up to send text only.";
  if (mode === "steer_inspect")
    return "Inspect · Read-only tools (writes, edits and Bash disabled)";
  if (!promptMode() && !requestMode()) return "";
  const pending = pendingFiles.get(attachments);
  if (promptMode() && pending?.size)
    return (
      "Reading " +
      [...pending]
        .flat()
        .map((f) => f.name)
        .join(", ") +
      "…"
    );
  if (
    promptMode() &&
    attachments.some(
      (file) => file.document && row(file.document)?.version !== file.version,
    )
  )
    return "A document changed or is unavailable. Remove it and review the current revision.";
  if (planningDraft()) return "Planning · Read-only tools";
  if (mode === "review") return reviewHint();
  if (inspectDraft())
    return "Inspect · Read-only tools (writes, edits and Bash disabled)";
  return "";
}
// Disclosure drafts never enter history, localStorage or the coding prompt.
const jevDrafts = new Map();
const jevOptOut = new Set();
function jevLabels(jev) {
  return (jev.categories ?? []).map(
    (key) => jev.catalog?.find((item) => item.key === key)?.title ?? key,
  );
}

function jevSummary(jev) {
  return [
    ...(jev.direct ? ["Direct questions"] : []),
    ...(jev.specialist ? ["Specialist actions"] : []),
    ...jevLabels(jev),
  ].join(", ");
}

function jevAutomation(p) {
  const jev = state.jev;
  if (
    !jev?.categories?.length ||
    !worker(p) ||
    p.running ||
    mode !== "prompt" ||
    attachments.length ||
    prompt.value.trim().startsWith("/")
  )
    return "";
  const names = jevLabels(jev);
  if (!names.length) return "";
  return (
    "<div>Automatic Jev · " +
    esc(names.join(", ")) +
    '<label class="line"><input type="checkbox" name="jevOptOut" ' +
    (jevOptOut.has(p.id) ? "checked" : "") +
    ">Skip automatic Jev for this turn</label></div>"
  );
}

$("#composeNote").onchange = (event) => {
  if (event.target.name !== "jevOptOut") return;
  if (event.target.checked) jevOptOut.add(selected);
  else jevOptOut.delete(selected);
};
const jevExample = JSON.stringify(
  {
    state: { symptom: "The test times out before a response arrives." },
    questions: {
      plausible: {
        type: "noul",
        instructions: "Is a network delay plausible?",
      },
      cause: {
        type: "choice",
        instructions: "Which explanation best fits?",
        criteria: { slow: "Slow network", unknown: "Insufficient evidence" },
      },
      impact: {
        type: "score",
        instructions: "How severe is the symptom?",
        criteria: ["Cosmetic", "Blocking"],
      },
    },
  },
  null,
  2,
);
function askJev() {
  const id = selected,
    credential = auth;
  if (
    !state.jev?.direct ||
    mode !== "prompt" ||
    item()?.running ||
    item()?.kind !== "session"
  )
    return;
  dialog(
    "Ask Jev",
    "<p>Only this JSON goes to TypeSafe after you review it. The answer stays in machine activity. Your coding draft is unchanged.</p>" +
      '<label>State and named questions<textarea rows="16" spellcheck="false" name="batch" required></textarea></label>' +
      '<p class="dim">Up to 8 questions and 32 KiB. Noul estimates yes probability. Choice selects a named option. Score uses ordered levels starting at zero.</p>' +
      submit("Review disclosure"),
    async ({ batch }) => {
      if (
        id !== selected ||
        credential !== auth ||
        !state.jev?.direct ||
        mode !== "prompt"
      )
        return;
      await update("ask-jev", {
        id,
        jevClient: true,
        purpose: "code",
        text: batch,
      });
      const d = state.live.dialogs[0];
      if (id === selected && d?.method === "disclosure")
        agentDialog({ id, token: state.live.turn, name: d.id });
    },
    true,
  );
  const field = $("#dialogForm textarea");
  field.value = jevDrafts.get(id) ?? jevExample;
  field.oninput = () => jevDrafts.set(id, field.value);
}
function jevSettings() {
  const { jev, folder } = state,
    id = selected,
    credential = auth;
  if (!owner() || !jev?.project) return;
  const session = item().kind === "session";
  const available = jev.available ?? [];
  const catalog = jev.catalog ?? [];
  const ready = jev.configured && jev.trusted;
  const field = (key, title, caption, enabled) => {
    const active = available.includes(key);
    return (
      '<label class="line"><input type="checkbox" name="' +
      esc(key) +
      '" ' +
      (active && enabled ? "checked " : "") +
      (active && ready ? "" : "disabled ") +
      ">" +
      esc(title) +
      "</label><p>" +
      (active ? esc(caption) : "Unavailable on this server.") +
      "</p>"
    );
  };
  const options = catalog
    .map(({ key, title, disclosure }) =>
      field(key, title, disclosure, jev.grants?.includes(key)),
    )
    .join("");
  dialog(
    "TypeSafe · Ask Jev",
    "<p>" +
      esc(row(jev.project)?.name ?? folder) +
      " · " +
      esc(folder) +
      "</p><p>https://api.typesafe.ai/v1/systemone · " +
      esc(jev.model) +
      " · " +
      (jev.configured
        ? "Dedicated key configured"
        : "Set TYPESAFE_API_KEY on the server and restart") +
      "</p><p>Effective access · " +
      esc(jevSummary(jev) || "Off") +
      "</p>" +
      (!jev.trusted
        ? "<p>Trust the project folder in settings first.</p>"
        : "") +
      "<p>Direct and specialist batches require Send once for the exact state and questions. Tool answers also return to the coding model. Each request may incur charges. Machine activity retains advisory results and usage with the session history.</p>" +
      "<p>Up to six attempts per turn within run limits. One direct batch, one per reviewed specialist action and up to four automatic judgements, once per category and five seconds total. Automatic judgements apply only to eligible coding turns.</p>" +
      (session
        ? '<label><input name="disabled" type="checkbox" ' +
          (jev.disabled ? "checked" : "") +
          "> Disable for this session</label>"
        : '<label class="line"><input type="checkbox" name="direct" ' +
          (jev.directGrant ? "checked " : "") +
          (ready ? "" : "disabled ") +
          ">Enable direct questions for this project</label>" +
          field(
            "specialist",
            "Specialist actions",
            "Review the selected scope and exact batch before each send.",
            jev.specialistGrant,
          ) +
          "<h3>Automatic judgements</h3>" +
          options) +
      submit("Save Jev settings") +
      (!session &&
      (jev.directGrant || jev.specialistGrant || jev.grants?.length)
        ? '<button type="button" class="outline" id="disableJev">Disable Jev</button>'
        : ""),
    async (data) => {
      if (
        id !== selected ||
        credential !== auth ||
        state.folder !== folder ||
        state.jev?.stamp !== jev.stamp
      )
        throw new Error("Review the project again.");
      await update("jev-settings", {
        id,
        folder,
        name: jev.model,
        token: jev.stamp,
        jev: {
          direct: !!data.direct,
          disabled: !!data.disabled,
          specialist: !!data.specialist,
          categories: catalog
            .filter(({ key }) => data[key])
            .map(({ key }) => key),
        },
      });
    },
  );
  const disable = $("#disableJev");
  if (disable)
    disable.onclick = () => {
      for (const field of disable.form.querySelectorAll(
        'input[type="checkbox"]',
      ))
        field.checked = false;
      disable.form.requestSubmit();
    };
}
function renderComposer(p) {
  const canRun = worker(p),
    isRoom = p.kind === "session";
  if (!canRun && mode !== "message" && !requestMode() && mode !== "choose")
    mode = prompt.value ? "choose" : "message";
  if (!p.running && queuedMode(mode) && !prompt.value) mode = "prompt";
  if (!prompt.value && promptMode()) modeTurn = "";
  trackPrompt();
  const setup = promptMode() && !p.running && !state.models.length;
  if (!isRoom) renderWelcome(p, canRun, setup);
  const ideas = $("#starters");
  ideas.hidden =
    !promptMode() ||
    setup ||
    !canRun ||
    !state.folder ||
    p.running ||
    !!p.pending ||
    (isRoom && !!state.events.length);
  if (!ideas.hidden)
    setHTML(
      ideas,
      starters
        .map((s, i) => button("starter", s.label, s.icon, i, "outline"))
        .join(""),
    );
  prompt.placeholder = {
    message: isRoom
      ? "Write to everyone in this session…"
      : "Write a message to your team…",
    request: "Ask the host to run this prompt…",
    request_inspect: "Ask the host for a read-only inspection…",
    prompt: setup
      ? "Draft a task to send after setup…"
      : "Ask about your code…",
    inspect: setup
      ? "Draft a read-only inspection to send after setup…"
      : "Inspect code or request a read-only review…",
    review: "Review current changes without editing…",
    steer: "Guide the next step…",
    steer_inspect: "Narrow the remaining turn to read-only inspection…",
    follow_up: "Queue a follow-up…",
    choose: "Choose an audience before sending…",
  }[mode];
  updateReference?.();
  const label = audienceLabel(p);
  const problem = modelProblem(p);
  const loading = promptMode() && pendingFiles.get(attachments)?.size;
  setHTML(
    $("#audience"),
    (canRun || isRoom || mode === "choose"
      ? composerChoice("compose-menu", label)
      : "<strong>" + esc(label) + "</strong>") +
      (canRun && promptMode() && !p.running && !setup
        ? ib("attach-menu", "Attach files", "clip")
        : ""),
  );
  const keys = touch.matches
    ? "Use Send."
    : "Enter sends. Shift+Enter inserts a line break.";
  const project =
    canRun && promptMode() && !p.running && state.folder
      ? " Project folder · " + state.folder + "."
      : "";
  setHTML(
    $("#audienceHint"),
    esc(label + ". " + audienceHint(p) + project + " " + keys),
  );
  let actions = "";
  if (isRoom && canRun && !p.running && mode === "prompt" && state.jev?.direct)
    actions += button("ask-jev", "Ask Jev", "", "", "secondary");
  if (p.running && canRun)
    actions += ib("abort", "Stop agent", "stop", turnControl(p.id), "danger");
  if (setup && owner()) {
    actions += button(
      "add-provider",
      "Add provider",
      "plus",
      "",
      "primary setup",
    );
  } else
    actions +=
      '<button class="primary" type="submit" aria-label="' +
      (p.running && promptMode() ? "Queue text" : "Send") +
      '">' +
      icon("up") +
      "</button>";
  const sendActions = $("#sendActions");
  setHTML(sendActions, actions);
  // Replacing Send just to toggle disabled can briefly collapse this row.
  // WebKit then clamps the transcript and treats it as a scroll away.
  const submit = sendActions.querySelector("button[type=submit]");
  const stop = sendActions.querySelector('[data-act="abort"]');
  if (stop) stop.disabled = !connected;
  if (submit) {
    submit.disabled = Boolean(
      !connected ||
      busy ||
      blockedQueue(p) ||
      mode === "choose" ||
      problem ||
      loading,
    );
    if (submit.disabled) prompt.removeAttribute("aria-keyshortcuts");
    else
      prompt.setAttribute(
        "aria-keyshortcuts",
        touch.matches ? "Meta+Enter Control+Enter" : "Enter",
      );
  } else prompt.removeAttribute("aria-keyshortcuts");
  $("#attachment").hidden = !attachments.length || !promptMode();
  setHTML($("#attachment"), attachments.map(attachmentChip).join(""));
  const settings = canRun && promptMode() && !p.running && !setup;
  const target = destination(state, overrides);
  setHTML(
    $("#where"),
    settings
      ? composerChoice("model", target.model || "Choose model") +
          composerChoice("thinking", thinkingSummary(target)) +
          state.actions
            .filter((a) => a.op === "compose" && !state.status)
            .map(actionButton)
            .join("")
      : "",
  );
  const note = $("#composeNote");
  const status = composerNotice(p, problem);
  const automation = jevAutomation(p);
  setHTML(note, esc(status) + automation);
  note.hidden = !status && !automation;
}
const timeString = (e) =>
  new Date(e.time).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
const deliveryLabels = {
  queued: "Queued",
  sending: "Sending",
  sent: "Sent",
  unsent: "Unsent",
  unconfirmed: "Delivery unconfirmed",
};
const deliveryActions = { steer: "Steer", follow_up: "Follow-up" };
const deliveryWarning = "Check the session before sending again.";
const delivery = $("#delivery");
let deliveryView = { events: [] };
const deliveryLabel = (e) =>
  deliveryActions[e.kind] + " · " + deliveryLabels[e.delivery];
modal.addEventListener("close", () => {
  if (modal.open || !modal.classList.contains("deliveryReview")) return;
  delivery.setAttribute("aria-expanded", "false");
  modal.replaceChildren();
  modal.classList.remove("deliveryReview");
  if (
    delivery.hidden &&
    !$("#composer").hidden &&
    document.activeElement === document.body
  )
    prompt.focus({ preventScroll: true });
});

function showDelivery() {
  if (delivery.hidden) return;
  delivery.focus({ preventScroll: true });
  dialog(
    "Message delivery",
    "<p>Only messages in view are counted. Steering can skip pending tools. Follow-ups wait for a reply with no further tool calls. Both send text only.</p>" +
      '<div id="deliveryList" role="list"></div><span class="sr" role="status"></span>',
  );
  modal.classList.add("deliveryReview");
  delivery.setAttribute("aria-expanded", "true");
  renderDeliveryList(deliveryView.events);
}

function renderDeliveryList(events) {
  const list = $("#deliveryList");
  // Keep the outcome of an item already being inspected until dismissal.
  const existing = new Map(
    [...list.children].map((row) => [Number(row.dataset.id), row]),
  );
  const focused = list.contains(document.activeElement);
  let previous;
  for (const e of events) {
    let row = existing.get(e.id);
    if (!row && e.delivery === "sent") continue;
    existing.delete(e.id);
    if (!row) {
      row = document.createElement("div");
      row.dataset.id = e.id;
      row.setAttribute("role", "listitem");
      row.innerHTML =
        '<button type="button" class="row" data-act="delivery-original" data-id="' +
        e.id +
        '"></button>';
    }
    const preview = Array.from(
      e.text.slice(0, 400).trim().replace(/\s+/g, " "),
    );
    setHTML(
      row.firstElementChild,
      "<strong>" +
        esc(deliveryLabel(e)) +
        '</strong><span class="ellipsis">' +
        esc(
          preview.slice(0, 100).join("") + (preview.length > 100 ? "…" : ""),
        ) +
        "</span>" +
        (e.delivery === "unconfirmed"
          ? "<span>" + deliveryWarning + "</span>"
          : ""),
    );
    row.classList.toggle(
      "attention",
      ["unsent", "unconfirmed"].includes(e.delivery),
    );
    if (
      row !== (previous ? previous.nextElementSibling : list.firstElementChild)
    )
      list.insertBefore(
        row,
        previous ? previous.nextElementSibling : list.firstElementChild,
      );
    previous = row;
  }
  for (const stale of existing.values()) stale.remove();
  if (focused && !list.contains(document.activeElement))
    (list.querySelector("button") || modal.querySelector("button")).focus();
}

function renderDelivery(p) {
  const scope =
    p?.kind === "session" && p.active && p.role >= 2
      ? JSON.stringify([instance, state.who, p.id, p.role, state.work])
      : null;
  const changed = scope !== deliveryView.scope;
  if (!changed && deliveryView.source === state?.events) return;
  const open = modal.open && modal.classList.contains("deliveryReview");
  if (open && changed) modal.close();
  if (changed) $("#deliveryUpdate").textContent = "";
  const events = scope
    ? state.events.filter(
        (e) =>
          e.author &&
          Object.hasOwn(deliveryActions, e.kind) &&
          Object.hasOwn(deliveryLabels, e.delivery),
      )
    : [];
  const outstanding = events.filter((e) => e.delivery !== "sent");
  const uncertain = outstanding.some((e) => e.delivery === "unconfirmed");
  const failed = outstanding.some((e) => e.delivery === "unsent");
  const statuses = new Set(outstanding.map((e) => e.delivery));
  let status = "Delivery";
  if (uncertain) status = deliveryLabels.unconfirmed;
  else if (failed) status = deliveryLabels.unsent;
  else if (statuses.size === 1)
    status = deliveryLabels[outstanding[0].delivery];
  const focused = delivery === document.activeElement;
  delivery.hidden = !outstanding.length;
  delivery.setAttribute(
    "aria-description",
    uncertain ? deliveryWarning : "Show message delivery",
  );
  if (open && !changed && delivery.hidden && !$("#composer").hidden)
    returnTarget = prompt;
  const count = outstanding.length + " in view";
  if (outstanding.length)
    delivery.setAttribute("aria-label", status + " · " + count);
  else delivery.removeAttribute("aria-label");
  setHTML(
    delivery,
    outstanding.length
      ? '<span class="fullDelivery">' +
          (uncertain || failed ? "<strong>" + status + "</strong>" : status) +
          " · " +
          count +
          '</span><span class="shortDelivery">' +
          (uncertain
            ? "<strong>Unconfirmed</strong>"
            : failed
              ? "<strong>Unsent</strong>"
              : status) +
          " · " +
          outstanding.length +
          "</span>" +
          icon("right")
      : "",
  );
  if (focused && delivery.hidden && !$("#composer").hidden)
    prompt.focus({ preventScroll: true });
  if (open && !changed) renderDeliveryList(events);
  if (!changed && scope) {
    const previous = new Map(
      deliveryView.events.map((e) => [e.id, e.delivery]),
    );
    const updates = events.filter((e) =>
      previous.has(e.id)
        ? previous.get(e.id) !== e.delivery
        : e.delivery !== "sent",
    );
    if (updates.length)
      $(open ? "#modal .sr" : "#deliveryUpdate").textContent = updates
        .map(
          (e) =>
            deliveryLabel(e) +
            (e.delivery === "unconfirmed" ? ". " + deliveryWarning : ""),
        )
        .join(". ");
  }
  deliveryView = { scope, events, source: state?.events };
}
function canResend(e, p) {
  return (
    e?.author === state.who &&
    (e.delivery === "unsent" || e.delivery === "unconfirmed") &&
    worker(p) &&
    !p.running
  );
}
function eventHTML(e, p) {
  const canFold =
    e.kind === "prompt" &&
    (e.text.length > 800 || e.text.split("\n", 10).length >= 10);
  const tag = {
    jev: "Advisory · " + e.detail,
    message: "Team message",
    prompt: "Prompt",
    assistant: "Agent",
    ...deliveryActions,
    request: "Run request · Awaiting approval",
    approved: "Approved",
    dismissed: "Declined",
  }[e.kind];
  const meta =
    (tag ? " · " + tag : "") +
    (Object.hasOwn(deliveryLabels, e.delivery)
      ? " · " + deliveryLabels[e.delivery]
      : "") +
    (["prompt", "steer", "follow_up"].includes(e.kind) && e.detail
      ? " · " + e.detail
      : "");
  return (
    '<article class="entry ' +
    esc(e.kind) +
    '" data-event="' +
    e.id +
    '"><div class="author">' +
    (e.author
      ? avatar(e.name)
      : '<img width="20" height="20" alt="" src="/waffle-20.svg">') +
    "<h2>" +
    esc(e.name) +
    "</h2><small>" +
    esc(timeString(e) + meta) +
    "</small>" +
    ib("copy-event", "Copy message", "copy", e.id, "end") +
    "</div>" +
    (canFold
      ? '<button type="button" class="promptToggle small" data-act="fold-prompt" aria-expanded="true" aria-controls="prompt-' +
        e.id +
        '">Collapse prompt</button>'
      : "") +
    (e.kind === "assistant"
      ? '<div class="prose">' +
        markdown(e.detail, e.text, { evidence: worker(p) }) +
        "</div>"
      : '<div class="body"' +
        (canFold ? ' id="prompt-' + e.id + '"' : "") +
        ">" +
        esc(e.text) +
        "</div>") +
    (e.delivery === "unconfirmed"
      ? '<div class="deliveryWarning">' + deliveryWarning + "</div>"
      : "") +
    (canResend(e, p)
      ? '<div class="resend">' +
        button("resend", "Edit and resend", "", e.id, "outline small") +
        "</div>"
      : "") +
    (e.kind === "request" && worker(p)
      ? '<div class="line">' +
        button("approve", "Review this request", "inbox", e.id, "outline") +
        "</div>"
      : "") +
    "</article>"
  );
}
// Keep the newest reply visible across resizes without pulling readers
// back to the bottom while they are reviewing an earlier message.
const transcript = $("#transcript");
// Rove over actions, leaving real links and disclosure summaries in their
// ordinary reading order. Moving around a message never invokes its buttons.
function messageStop(button, focus = false) {
  const previous = transcript.querySelector(
    '.committed .entry button[tabindex="0"]',
  );
  if (previous && previous !== button) previous.tabIndex = -1;
  if (!button) return;
  button.tabIndex = 0;
  if (focus) {
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: "nearest" });
  }
}
transcript.addEventListener("focusin", (e) => {
  if (e.target.matches(".committed .entry button")) messageStop(e.target);
});
transcript.addEventListener("keydown", (e) => {
  if (
    e.defaultPrevented ||
    e.isComposing ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    e.shiftKey
  )
    return;
  const control = e.target.closest(".committed .entry button");
  if (e.key === "Escape" && e.target !== transcript) {
    e.preventDefault();
    transcript.focus({ preventScroll: true });
    return;
  }
  if (!control && !(e.target === transcript && e.key === "Enter")) return;
  const rows = [...transcript.querySelectorAll(".committed .entry")];
  const entry = control?.closest(".entry");
  const index = rows.indexOf(entry);
  let next;
  if (!control) {
    const top = transcript.getBoundingClientRect().top;
    next =
      rows.find((row) => row.getBoundingClientRect().bottom > top) ||
      rows.at(-1);
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const actions = [...entry.querySelectorAll("button:enabled")];
    const delta = e.key === "ArrowLeft" ? -1 : 1;
    e.preventDefault();
    messageStop(
      actions[
        (actions.indexOf(control) + delta + actions.length) % actions.length
      ],
      true,
    );
    return;
  } else if (e.key === "ArrowUp") next = rows[index - 1];
  else if (e.key === "ArrowDown") next = rows[index + 1];
  else if (e.key === "Home") next = rows[0];
  else if (e.key === "End") next = rows.at(-1);
  else return;
  e.preventDefault();
  if (next) messageStop(next.querySelector("button"), true);
});
const reader = setupReader(transcript, $("#readingNav"));
const clock = liveClock((text) => ($("#updates").textContent = text));
const scrollToLatest = reader.toLatest;
function renderEvents(el, p) {
  const actions = worker(p) + ":" + p.running;
  if (el._events === state.events && el._actions === actions) return;
  reconcileTranscript(
    el,
    state.events,
    (e) => (e.kind === "request" && worker(p)) || canResend(e, p),
    (e) => {
      if (e.kind === "tool" || e.kind === "tool-error")
        return toolRecord(e, toolPreview, showToolPreview, copy);
      const t = document.createElement("template");
      t.innerHTML = eventHTML(e, p);
      const entry = t.content.firstElementChild;
      for (const action of entry.querySelectorAll("button"))
        action.tabIndex = -1;
      return entry;
    },
  );
  if (!el.querySelector('.entry button[tabindex="0"]'))
    messageStop(el.querySelector(".entry button"));
  el._events = state.events;
  el._actions = actions;
  return true;
}
function streamText(el, text) {
  const old = el.textContent;
  if (text === old) return;
  if (el.firstChild && text.startsWith(old))
    el.firstChild.appendData(text.slice(old.length));
  else el.textContent = text;
}
function reviewHTML(p) {
  const review = turnReview(state, p);
  const changesButton =
    worker(p) &&
    !p.running &&
    state.lastRun &&
    state.lastRun.folder === state.folder
      ? button(
          "review-project",
          "Review project changes",
          "git",
          p.id,
          "outline",
        )
      : "";
  if (!review)
    return changesButton
      ? '<div role="group" aria-label="Turn evidence">Turn linkage unknown</div>' +
          changesButton
      : "";
  const {
    outcome,
    result,
    evidence,
    staticOnly,
    failed,
    incomplete,
    reports,
    checks = [],
    suggestions = [],
    review: reviewItems = [],
    drift,
    changes,
    run,
  } = review;
  const changed =
    changes?.direct.length ||
    changes?.observed.length ||
    changes?.truncated ||
    changes?.partial ||
    changes?.incomplete;
  const changeLine = (entry, label) =>
    '<div class="record">' +
    esc(
      (label ? label + " · " : "") +
        entry.path +
        " · " +
        entry.operation +
        " · " +
        entry.confidence +
        (entry.complete ? "" : " · incomplete"),
    ) +
    "</div>";
  const observed = run?.paths.length || run?.partial || drift.length;
  const outcomeLabel = (value) =>
    value === "passed"
      ? "Passed"
      : value === "failed"
        ? "Failed"
        : value === "empty"
          ? "No tests ran"
          : value === "unknown"
            ? "Activity unknown"
            : value;
  const checkLine = (entry) =>
    '<div class="record">' +
    esc(
      outcomeLabel(entry.outcome) +
        " · " +
        entry.kind +
        " · " +
        entry.command +
        " · " +
        (entry.source === "configured" ? "configured" : "inferred") +
        (entry.matched
          ? " · matched path " + entry.matched
          : entry.scope
            ? " · scope " + entry.scope
            : " · scope project") +
        (entry.reason ? " · " + entry.reason : ""),
    ) +
    "</div>";
  const reviewLine = (entry) =>
    '<div class="record attention">' +
    esc(
      "Review warning · " +
        entry.rule +
        (entry.detail ? " · " + entry.detail : "") +
        (entry.path
          ? " · " + entry.path + (entry.line ? ":" + entry.line : "")
          : "") +
        " · " +
        entry.confidence,
    ) +
    "</div>";
  const suggestionLine = (entry) =>
    '<div class="record">' +
    esc(
      (entry.kind || "check") +
        " · " +
        entry.command +
        " · " +
        (entry.source === "configured" ? "configured" : "inferred") +
        (entry.path ? " · path " + entry.path : "") +
        (entry.reason ? " · " + entry.reason : ""),
    ) +
    "</div>";
  const details =
    reports.length ||
    observed ||
    changed ||
    checks.length ||
    reviewItems.length ||
    suggestions.length
      ? "<details><summary>Evidence</summary>" +
        (reports.length
          ? "<strong>Recorded checks</strong>" +
            reports
              .map((text) => '<div class="record">' + esc(text) + "</div>")
              .join("")
          : "") +
        (checks.length
          ? "<strong>Matched checks</strong>" + checks.map(checkLine).join("")
          : "") +
        (reviewItems.length
          ? "<strong>Review warnings</strong>" +
            reviewItems.map(reviewLine).join("")
          : "") +
        (suggestions.length
          ? "<strong>Suggested checks</strong>" +
            suggestions.map(suggestionLine).join("")
          : "") +
        (changed
          ? "<strong>Changes</strong>" +
            (changes.direct.length
              ? "<div>Edited by a tool</div>" +
                changes.direct.map((entry) => changeLine(entry)).join("")
              : "") +
            (changes.observed.length
              ? "<div>Observed during commands</div>" +
                changes.observed
                  .map((entry) => changeLine(entry, "observed"))
                  .join("")
              : "") +
            (changes.truncated || changes.partial || changes.incomplete
              ? '<div class="attention">Change record incomplete. Some paths or observations may be missing or uncertain.</div>'
              : "")
          : "") +
        (observed
          ? "<strong>Observed activity</strong>" +
            drift
              .map((text) => '<div class="record">' + esc(text) + "</div>")
              .join("") +
            (run?.paths.length
              ? '<div>Direct writes and edits</div><div class="record">' +
                esc(run.paths.join("\n")) +
                "</div>"
              : "") +
            (run?.partial
              ? '<div class="attention">Some paths may be missing.</div>'
              : "")
          : "") +
        "</details>"
      : "";
  return (
    '<div class="outcome" role="group" aria-label="Turn outcome"><strong>' +
    outcome +
    "</strong></div>" +
    '<div role="group" aria-label="Turn evidence">' +
    (incomplete
      ? '<span class="attention">Verification incomplete</span> · '
      : "") +
    (failed
      ? '<span class="failure">Check failed</span> · '
      : staticOnly
        ? '<span>Static check passed</span> · <span class="attention">' +
          (evidence === "tests"
            ? "No confirmed tests for some changes"
            : "No confirmed behavioural tests") +
          "</span> · "
        : result === "static"
          ? "<span>Static check passed</span> · "
          : "") +
    (reports.length
      ? "<span>Current status unknown</span>"
      : "<span>No recorded checks</span>") +
    details +
    "</div>" +
    changesButton
  );
}
function renderChat(p, saved) {
  const el = transcript,
    live = state.live;
  const same = el.firstElementChild?.dataset.room === String(p.id);
  if (!same) reader.reset();
  const layout =
    '<div class="committed" data-room="' +
    p.id +
    '"></div><div class="blank"></div>' +
    '<div class="runReview"></div>' +
    '<article class="entry live"><div class="author"><img width="20" height="20" alt="" src="/waffle-20.svg"><h2>Bloodwaffle</h2><small><span class="liveStep"></span><span role="timer" aria-live="off"></span></small></div>' +
    '<p class="liveAdvisory" hidden></p><div class="body"></div><details><summary>Progress</summary><pre></pre></details></article>';
  setHTML(el, layout);
  const changed = renderEvents(el.firstElementChild, p);
  setHTML(el.querySelector(".runReview"), reviewHTML(p));
  const blank = el.querySelector(".blank");
  blank.hidden = p.running || !!state.events.length;
  const introduction =
    !p.active || p.role < 2
      ? "No messages yet."
      : worker(p)
        ? "Start the conversation. Everyone in this session can read it."
        : "Message the team or request an agent run for review.";
  setHTML(
    blank,
    blank.hidden
      ? ""
      : "<strong>" +
          esc(p.name) +
          "</strong><br>" +
          esc(state.name) +
          " · " +
          (owner() ? "Owner" : names[p.role]) +
          "<p>" +
          introduction +
          "</p>",
  );
  const tail = el.lastElementChild;
  tail.hidden = !p.running;
  if (p.running && !document.hidden && connected)
    clock.show(tail, live, activity(p, state)[0]);
  else clock.stop();
  const advisory = tail.querySelector(".liveAdvisory");
  advisory.hidden = !live.advisory;
  advisory.textContent = live.advisory || "";
  // Only committed snapshots contain server-rendered Markdown. A growing
  // fence or link stays literal until that trusted fragment is available.
  streamText(tail.querySelector(".body"), live.partial);
  const progress = tail.querySelector("details");
  progress.hidden = !live.progress;
  if (progress.hidden) progress.open = false;
  streamText(progress.querySelector("pre"), live.progress);
  reader.rendered(same ? saved : undefined, changed);
}
let docHistory = null;
function renderDocument(p) {
  const el = $("#document");
  if (docHistory && !historyCurrent(docHistory)) {
    docHistory = null;
    toast("The document changed. Open history again.");
  }
  if (edit?.compared && (edit.compared !== p.version || !p.active)) {
    edit.compared = null;
    edit.view = "source";
    previewDraft();
  }
  const editing = edit && edit.id === p.id;
  const reading = !editing && !docHistory;
  if (editing && !$("#editor")) {
    el.innerHTML =
      '<div class="docToolbar"></div><div class="docPanes">' +
      '<section id="docSource" aria-label="Document source"><textarea id="editor" class="mono" aria-label="Edit document"></textarea></section>' +
      '<section id="docPreview" aria-label="Draft preview" tabindex="0"><article class="prose"></article></section>' +
      '<section id="docHistory" aria-label="History" hidden></section></div>';
    el._markup = null;
    const editor = $("#editor");
    editor.value = edit.text;
    editor.setSelectionRange(0, 0);
    editor.oninput = () => {
      edit.text = editor.value;
      edit.dirty = true;
      previewDraft();
      documentStatus(item());
    };
    previewDraft();
    editor.focus();
  } else if (
    !editing &&
    (el.dataset.id !== String(p.id) ||
      !el.querySelector(".docPanes") ||
      $("#editor"))
  ) {
    el.innerHTML =
      '<div class="docToolbar"></div><div class="docPanes">' +
      '<article class="prose"></article><section id="docHistory" aria-label="History" hidden></section></div>';
    el._markup = null;
  }
  el.dataset.id = p.id;
  el.classList.toggle("editing", !!editing);
  el.classList.toggle("history", !!docHistory);
  if (reading) {
    const article = el.querySelector("article");
    if (article.dataset.version !== String(p.version)) {
      article.dataset.version = p.version;
      article.innerHTML =
        markdown(state.html, state.text) ||
        '<p class="dim">This document is empty.</p>';
    }
  }
  if (editing) {
    const editor = $("#editor");
    editor.readOnly = !p.active;
    if (canSaveDocument())
      editor.setAttribute("aria-keyshortcuts", "Meta+s Control+s");
    else editor.removeAttribute("aria-keyshortcuts");
  }
  const tab = (view, label) =>
    '<button type="button" role="tab" data-act="doc-tab" data-id="' +
    view +
    '" aria-controls="doc' +
    (view === "source" ? "Source" : "Preview") +
    '">' +
    label +
    "</button>";
  const tabs =
    editing && !docHistory
      ? '<div role="tablist" aria-label="Document view">' +
        tab("source", edit.compared ? "My draft" : "Edit") +
        tab(
          "preview",
          edit.compared
            ? "Shared v" + edit.compared.toLocaleString()
            : "Preview",
        ) +
        "</div>"
      : "";
  const history = docHistory
    ? button("close-history", "Close history", "close", "", "outline")
    : button("versions", "History", "history", p.id, "outline");
  let actions = "";
  if (editing && !docHistory) {
    actions =
      button("cancel-edit", "Cancel", "", "", "") +
      button("save-doc", "Save", "check", "", "primary");
    if (edit.compared)
      actions =
        '<p class="docNotice">Continue editing to use v' +
        edit.compared +
        " as the base for your next save.</p>" +
        button("copy-draft", "Copy my draft", "copy", "", "outline") +
        button("reload-doc", "Use the shared revision", "", "", "outline") +
        button("merge-doc", "Continue editing my draft", "", "", "primary");
    else if (!p.active)
      actions += button("copy-draft", "Copy my draft", "copy", "", "outline");
  } else if (reading && p.role >= 2 && p.active)
    actions = button("edit", "Edit", "edit", "", "outline");
  setHTML(
    el.querySelector(".docToolbar"),
    '<div class="docStatus" role="status"><span id="docRevision"></span><span id="docState"></span></div>' +
      tabs +
      history +
      actions,
  );
  documentStatus(p);
  $("#docHistory").hidden = !docHistory;
  if (!docHistory) $("#docHistory").replaceChildren();
  if (editing) syncDocumentTabs();
  else el.querySelector("article").hidden = !!docHistory;
}
function documentStatus(p) {
  const status = $("#docState");
  const label = !p.active
    ? "Archived"
    : edit?.saving || docHistory?.saving
      ? "Saving…"
      : !edit
        ? "Saved"
        : edit.version !== p.version
          ? "Newer revision · v" + p.version.toLocaleString()
          : edit.dirty
            ? "Unsaved"
            : "Editing";
  const revision = "Revision " + (edit?.version ?? p.version).toLocaleString();
  if ($("#docRevision").textContent !== revision)
    $("#docRevision").textContent = revision;
  if (status.textContent !== label) status.textContent = label;
  const history = $('#document [data-act="versions"]');
  if (history) history.disabled = !!edit?.saving;
  const save = $('#document [data-act="save-doc"]');
  if (save) {
    save.disabled = !connected || !p.active || !!edit.saving;
    $('#document [data-act="cancel-edit"]').disabled = !!edit.saving;
  }
}
function previewDraft() {
  const preview = $("#docPreview");
  if (edit.compared) return;
  if (!preview.querySelector("article"))
    preview.innerHTML = '<article class="prose"></article>';
  const article = preview.querySelector("article");
  article.replaceChildren(draftPreview(edit.text));
  if (!edit.text) article.textContent = "This document is empty.";
}
function syncDocumentTabs() {
  $("#document").dataset.view = edit.view;
  for (const tab of $("#document").querySelectorAll('[role="tab"]')) {
    const selected = tab.dataset.id === edit.view;
    if (tab.getAttribute("aria-selected") !== String(selected)) {
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
  }
}
function showDocumentTab(view) {
  if (!edit || docHistory) return;
  const editor = $("#editor");
  if (edit.view === "source" && view !== "source")
    edit.scroll = editor.scrollTop;
  edit.view = view;
  syncDocumentTabs();
  if (view === "source") {
    editor.focus({ preventScroll: true });
    if (edit.scroll != null) editor.scrollTop = edit.scroll;
  } else
    ($("#docPreview textarea") || $("#docPreview")).focus({
      preventScroll: true,
    });
}

function canSaveDocument() {
  return (
    connected &&
    !navigation &&
    edit &&
    !edit.saving &&
    !edit.compared &&
    !docHistory &&
    edit.id === item()?.id &&
    item().active &&
    item().role >= 2
  );
}
async function saveDoc() {
  if (!canSaveDocument()) return;
  const current = edit;
  current.saving = true;
  renderDocument(item());
  const draft = { ...edit };
  try {
    const r = await api("edit", {
      id: draft.id,
      text: draft.text,
      version: draft.version,
    });
    if (edit !== current) return;
    edit.version = r.version;
    await refresh(true);
    if (edit === current && edit.text === draft.text) {
      edit = null;
      render();
      toast("Document saved");
    }
  } catch (e) {
    if (edit !== current) return;
    if (e.status !== 409) throw e;
    await refresh(true);
    if (edit !== current) return;
    if (!item().active || item().version === edit.version) throw e;
    edit.compared = item().version;
    edit.scroll = $("#editor").scrollTop;
    const preview = $("#docPreview");
    preview.innerHTML =
      '<textarea class="mono" aria-label="Shared v' +
      edit.compared +
      '" readonly></textarea>';
    preview.querySelector("textarea").value = state.text;
    edit.view = "preview";
    renderDocument(item());
    showDocumentTab("preview");
  } finally {
    current.saving = false;
    if (edit === current) renderDocument(item());
  }
}
window.addEventListener("beforeunload", (e) => {
  if (
    edit?.dirty ||
    widgetDraft?.dirty ||
    docHistory?.saving ||
    (modal.open && $("#dialogForm")?.dirty?.())
  ) {
    e.preventDefault();
    e.returnValue = "";
  }
});
function blockedQueue(p) {
  return (
    p.running &&
    promptMode() &&
    (attachments.length || pendingFiles.get(attachments)?.size)
  );
}
// A new session inherits the settings of the space in which it is created.
// On an existing session, an explicit empty choice falls back to its parent.
function destination(snapshot, choices = {}) {
  const space = snapshot.byId.get(snapshot.selected)?.kind !== "session";
  return {
    catalog: snapshot.modelCatalog,
    folder: snapshot.folder,
    ...(snapshot.jev?.specialist || snapshot.jev?.categories?.length
      ? { jevStamp: snapshot.jev.stamp, jev: jevSummary(snapshot.jev) }
      : {}),
    model:
      (choices.model ?? snapshot.model) ||
      (space && snapshot.model) ||
      snapshot.inheritedModel ||
      (snapshot.missingDefault ? "" : snapshot.models[0]),
    thinking:
      (choices.thinking ?? snapshot.thinking) ||
      (space && snapshot.thinking) ||
      snapshot.inheritedThinking ||
      "",
  };
}
function trackPrompt() {
  if (!prompt.value && !attachments.length) promptReview = null;
  else if (
    state &&
    !promptReview &&
    promptMode() &&
    worker(item()) &&
    !item().running &&
    state.models.length
  )
    promptReview = destination(state, overrides);
}
// A draft composed while idle may have its own model override. A follow-up
// goes to the running job instead, even if saved defaults have changed again.
function changedQueueDestination() {
  if (!promptReview || !prompt.value.trim() || !item()?.running) return null;
  const active = destination(state, { model: state.live.model });
  return JSON.stringify(active) === JSON.stringify(promptReview)
    ? null
    : active;
}
function destinationText(target) {
  return [
    "Model · " + (target.model || "Unavailable"),
    "Thinking · " +
      (target.thinking ? thinkingLabel(target.thinking) : "Provider default"),
    "Project folder · " + (target.folder || "Unavailable"),
    ...(target.jev ? ["TypeSafe · " + target.jev] : []),
  ].join("\n");
}
function reviewApproval(action, request, view) {
  const source = view?.snapshot ?? state;
  const target = source.approval;
  const valid =
    target &&
    target.id === action.id &&
    (request ||
      (target.document === action.subject &&
        target.version === action.version)) &&
    state.models.includes(target.model) &&
    thinkingLevels(target.model).includes(target.thinking);
  if (!valid && !request)
    return toast(
      "Check the session, plan and available models before approving.",
    );
  const id = selected;
  const credential = auth;
  const sessionName = row(action.id)?.name;
  const sameTarget = (snapshot) =>
    JSON.stringify(target) === JSON.stringify(snapshot.approval) &&
    snapshot.text === source.text &&
    snapshot.actions.some(
      (a) =>
        a.op === action.op &&
        a.id === action.id &&
        a.subject === action.subject &&
        a.version === action.version,
    );
  const current = () =>
    id === selected &&
    credential === auth &&
    !navigation &&
    row(action.id)?.name === sessionName &&
    worker(row(action.id)) &&
    (request
      ? JSON.stringify(target) === JSON.stringify(state.approval) &&
        state.events.some(
          (e) =>
            e.id === request.id &&
            e.kind === "request" &&
            e.text === request.text,
        )
      : view
        ? view.current()
        : sameTarget(state));
  const planning = request && /^\/plan(?:\s|$)/.test(request.text.trim());
  const inspecting = request && !planning && request.purpose === "inspect";
  const access = planning
    ? "Read-only planning. Implementation needs separate approval."
    : inspecting
      ? "Read-only inspection. Writes, edits and Bash are disabled. No plan document is created."
      : request && target?.planning
        ? "Read-only discussion. The draft stays unchanged."
        : "This run uses the session’s normal tool permissions.";
  const preview = (label, text) =>
    "<strong>" +
    esc(label) +
    '</strong><pre class="review" tabindex="0">' +
    esc(text) +
    "</pre>";
  const evidence =
    (valid
      ? preview(row(target.id).name, destinationText(target)) +
        "<p>" +
        access +
        "</p>"
      : "<p>Wait for the current turn to finish and check the available models before running this request.</p>") +
    (request
      ? preview("Shared input from " + request.name, request.text)
      : "") +
    (valid && request && target.document
      ? preview("Shared draft v" + target.version, target.draft)
      : "");
  const answer = async (approve = true) => {
    if (!current())
      return toast("The review changed. Close this dialog and review again.");
    const body = approve
      ? approvalRequest(target, request?.id, inspecting ? "inspect" : undefined)
      : { op: "dismiss", id, subject: request.id };
    modal.close();
    try {
      const result = await execute(body);
      if (selected === id && result.id !== selected && approve)
        await navigate(result.id);
      else await refresh(true);
    } catch (error) {
      if (error.status === 409) await refresh(true);
      throw error;
    }
  };
  if (request) {
    const form = decisionDialog(
      request.name +
        (planning
          ? " requested a plan"
          : inspecting
            ? " requested an inspection"
            : " requested a run"),
      evidence +
        (valid
          ? "<p>The provider receives this request and may receive session history.</p>"
          : ""),
      button("decline-request", "Decline", "", "", "outline danger") +
        (valid
          ? button(
              "run-request",
              planning
                ? "Run plan request"
                : inspecting
                  ? "Run inspection"
                  : "Run request",
              "",
              "",
              "allow",
            )
          : ""),
    );
    for (const control of form.querySelectorAll(
      ".decisionActions button:not([data-act=close])",
    )) {
      control.onclick = (event) => {
        event.stopPropagation();
        if (!control.disabled && form.isConnected && modal.open)
          run(() => answer(control.dataset.act === "run-request"));
      };
    }
  } else {
    const form = decisionDialog(
      "Review v" + action.version + " for implementation",
      evidence +
        "<strong>Exact plan source · v" +
        action.version +
        '</strong><pre class="review planSource" tabindex="0"></pre>',
      button("implement", action.label, "", "", "allow"),
    );
    form.querySelector(".planSource").textContent = source.text;
    const implement = form.querySelector("[data-act=implement]");
    implement.onclick = (event) => {
      event.stopPropagation();
      if (implement.disabled || !current()) return;
      implement.disabled = true;
      run(async () => {
        // A peer may have edited the source or destination since our last
        // poll. Check again before dispatch. The server still enforces the
        // reviewed version, model, thinking, catalog and project folder.
        const fresh = await api("state", {
          id: action.subject,
          kind: "review",
        });
        if (!form.isConnected || !modal.open || approvalIsCurrent !== current)
          return;
        if (
          !current() ||
          fresh.instance !== instance ||
          fresh.selected !== action.subject ||
          fresh.rows.find((r) => r.id === action.id)?.name !== sessionName ||
          !sameTarget(fresh)
        ) {
          if (view) view.invalidate();
          toast(
            "The plan or its destination changed. Close this dialog and review again.",
          );
          return;
        }
        await answer();
      });
    };
  }
  approvalIsCurrent = current;
}
function reviewPrompt() {
  const current = destination(state, overrides);
  if (
    !current.catalog ||
    !current.model ||
    !state.models.includes(current.model)
  )
    throw new Error("Choose an available model before sending.");
  if (!promptReview || JSON.stringify(promptReview) === JSON.stringify(current))
    return current;
  const id = selected,
    credential = auth;
  dialog(
    "Review changed destination",
    "<p>The provider, thinking level, project folder or Jev permissions changed. Review these settings before sending your draft.</p>" +
      '<pre class="review">' +
      esc(destinationText(current)) +
      "</pre>" +
      submit("Use current settings"),
    () => {
      if (selected !== id || credential !== auth) return;
      modal.close();
      if (
        JSON.stringify(current) !==
        JSON.stringify(destination(state, overrides))
      )
        return reviewPrompt();
      promptReview = current;
      prompt.focus();
    },
  );
  return null;
}
// Keep one immutable envelope per surface until the user resolves it.
// Polling is read-only and can never confirm or repeat a send.
function reviewSend() {
  const id = selected;
  const request = pendingSends.get(id);
  if (!request?.failure || busy) return;
  const { body } = request;
  const target = row(body.id);
  if (!target) return;
  dialog(
    "Review message",
    "<p>" +
      esc(request.audience) +
      " · <strong>" +
      esc(target.name) +
      "</strong>" +
      (body.name ? " · " + esc(body.name) : "") +
      "</p>" +
      "<p>Check the conversation first. Retrying uses the original message and request ID.</p>" +
      '<p class="reviewMessage">' +
      esc(body.text) +
      "</p>" +
      (body.files?.length
        ? "<p>Attachments · " +
          body.files.map((file) => esc(attachmentLabel(file))).join(", ") +
          "</p>"
        : "") +
      '<div class="reviewActions">' +
      button("close", "Cancel", "", "", "outline") +
      button("dismiss-send", "Dismiss warning", "", "", "outline") +
      (connected
        ? submit("Retry original send")
        : "<p>Reconnect before retrying.</p>") +
      "</div>",
    async () => {
      if (
        !modal.open ||
        selected !== id ||
        request !== pendingSends.get(id) ||
        navigation ||
        busy
      )
        return;
      if (!connected) return toast("Reconnect before retrying.", true);
      modal.close();
      await send(request);
    },
  );
}
async function deliver(id, request) {
  pendingSends.set(id, request);
  try {
    const result = await execute(request.body);
    if (pendingSends.get(id) !== request) return null;
    pendingSends.delete(id);
    return result;
  } catch (error) {
    if (pendingSends.get(id) !== request) return null;
    if (error.status >= 400 && error.status < 500 && error.status !== 408) {
      pendingSends.delete(id);
      if (
        error.status === 409 &&
        request.body.op === "prompt" &&
        id === selected &&
        !request.widget
      ) {
        await refresh(true);
        if (id === selected && !modal.open && !reviewPrompt()) return null;
      }
      throw error;
    }
    request.failure = diagnostic(error);
    return null;
  } finally {
    if (state && id === selected) renderWarning();
  }
}
function newSend(p, text) {
  if (inspectDraft(mode, text) && !supportsInspect())
    throw new Error(
      "This server does not support read-only inspection. Update the server or choose another mode.",
    );
  const op =
    p.running && promptMode()
      ? "follow_up"
      : mode === "inspect" || mode === "review"
        ? "prompt"
        : mode === "request_inspect"
          ? "request"
          : mode === "steer_inspect"
            ? "steer"
            : mode;
  const purpose =
    mode === "inspect" ||
    mode === "review" ||
    mode === "request_inspect" ||
    mode === "steer_inspect"
      ? "inspect"
      : undefined;
  const revision =
    op === "prompt" && /^\/plan\s/.test(text) ? revisions.get(p.id) : undefined;
  if (op === "prompt") checkAttachments([]);
  const token = promptMode() ? modeTurn || state.live.turn : modeTurn;
  if (
    (queuedMode(op) || (promptMode() && modeTurn)) &&
    !currentTurn({ id: p.id, token })
  )
    throw new Error(
      "This turn has finished. Choose a message mode for your draft.",
    );
  if (promptMode() && queuedMode(op) && changedQueueDestination()) {
    choices();
    return null;
  }
  const target = op === "prompt" ? reviewPrompt() : null;
  if (op === "prompt" && !target) return null;
  const message = { id: p.id, text, requestId: crypto.randomUUID() };
  const body = target
    ? promptRequest(op, {
        ...message,
        target,
        revision,
        ...overrides,
        files: attachments,
        purpose,
        review: mode === "review" ? "changes" : undefined,
        command: chosenCommand(text),
      })
    : queuedMode(op)
      ? turnRequest(op, {
          ...message,
          turn: token,
          purpose,
          command: chosenCommand(text),
        })
      : {
          op,
          ...message,
          kind: op === "message" && p.kind !== "session" ? "session" : "",
          files: [],
          ...(purpose && { purpose }),
        };
  const jev = state.jev;
  if (
    op === "prompt" &&
    mode === "prompt" &&
    (jev?.direct || jev?.specialist || jev?.categories?.length)
  ) {
    body.jevClient = true;
    if (jev.specialist || jev.categories?.length) {
      body.jevStamp = target.jevStamp;
      body.jevOptOut =
        jevOptOut.has(p.id) ||
        attachments.length > 0 ||
        text.trimStart().startsWith("/");
    }
  }
  return {
    mode,
    body,
    audience: audienceLabel(p),
    attachments: [...attachments],
  };
}
function needsDraftReview() {
  if (!restored || mode === "message" || requestMode()) return false;
  if (restored.turn) {
    toast("Choose a message mode for your restored draft before sending.");
    return true;
  }
  if (restored.plan) {
    const action = state.actions.find((a) => a.op === "compose");
    toast(
      "Review the current plan and choose " +
        (action?.label || "a planning action") +
        " again before sending.",
    );
    return true;
  }
  if (!restored.files) return false;
  const review = restored;
  dialog(
    "Review restored draft",
    "<p>Attachments were not restored. Add the files again or explicitly choose what to send with this draft.</p>" +
      (attachments.length
        ? "<strong>Current attachments</strong><ul>" +
          attachments
            .map((file) => "<li>" + esc(attachmentLabel(file)) + "</li>")
            .join("") +
          "</ul>"
        : "") +
      '<div class="line">' +
      button("close", "Back to draft", "", "", "outline") +
      submit(attachments.length ? "Use these attachments" : "Use text only") +
      "</div>",
    () => {
      if (restored !== review) return;
      restored.files = false;
      saveTabDrafts();
      modal.close();
      prompt.focus();
    },
  );
  return true;
}
async function send(original = null) {
  const p = item();
  if (navigation || !p || busy || !connected || !p.active || p.role < 2) return;
  if (original && pendingSends.get(p.id) !== original) return;
  if (!original && pendingSends.has(p.id)) return reviewSend();
  const text = original?.body.text ?? prompt.value.trim();
  if (!original) {
    if (!text || $("#composer").hidden || mode === "choose") return;
    if (blockedQueue(p))
      return toast(
        "Follow-ups are text only. Keep the attachments for the next prompt or choose Queue follow-up explicitly.",
      );
    if (promptMode() && pendingFiles.get(attachments)?.size)
      return toast("Wait for your files to finish loading.");
    if (modelProblem(p)) return;
    if (needsDraftReview()) return;
    if (promptMode() && !p.running && !state.models.length) {
      if (owner()) addProvider();
      else toast("Ask the owner to configure a model provider.");
      return;
    }
  }
  const request = original || newSend(p, text);
  if (!request) return;
  busy = true;
  if (!$("#composer").hidden) renderComposer(p);
  try {
    const result = await deliver(p.id, request);
    if (!result) return;
    if (request.widget) return await refresh(true);
    const id =
      request.body.op === "prompt" ? result.id : result.destination || p.id;
    // A reply may arrive after an edit, switch, or a follow-up for a new turn.
    const files =
      p.id === selected ? attachments : drafts.get(p.id)?.attachments || [];
    if (
      (p.id === selected ? prompt.value : drafts.get(p.id)?.text)?.trim() !==
        text ||
      files.length !== request.attachments.length ||
      files.some((file, i) => file !== request.attachments[i])
    ) {
      await refresh(true);
      return;
    }
    const sentPrompt = request.body.op === "prompt";
    if (sentPrompt) jevOptOut.delete(p.id);
    revisions.delete(p.id);
    if (p.id !== selected || navigation) {
      const draft = drafts.get(p.id);
      if (p.id === selected) {
        if (prompt.value.trim() === text) prompt.value = "";
        if (sentPrompt) attachments = [];
      } else if (draft?.text.trim() === text) {
        if (!sentPrompt && draft.attachments?.length) draft.text = "";
        else drafts.delete(p.id);
      }
      saveTabDrafts();
      await refresh(true);
      return;
    }
    drafts.delete(selected);
    if (prompt.value.trim() === text) {
      prompt.value = "";
      restored = picked = null;
    }
    attachmentStatus("");
    if (sentPrompt) attachments = [];
    // Stay read-only until the person picks a mode that can edit.
    if (mode === "review") mode = "inspect";
    saveTabDrafts();
    sizePrompt();
    if (id !== selected) await navigate(id);
    else await refresh(true);
    scrollToLatest();
    prompt.focus();
  } finally {
    busy = false;
    if (item() && !$("#composer").hidden) renderComposer(item());
  }
}
$("#composer").onsubmit = (e) => {
  e.preventDefault();
  run(send);
};
prompt.onkeydown = (e) => {
  if (
    e.isComposing ||
    e.keyCode === 229 ||
    e.altKey ||
    e.defaultPrevented ||
    (e.ctrlKey && e.metaKey)
  )
    return;
  if (!$("#mentions").hidden && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    if (e.key === "Escape") {
      e.preventDefault();
      clearSuggestions();
      return;
    }
    if (choicesAtCursor.length && ["ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      highlight(e.key === "ArrowDown" ? 1 : -1);
      return;
    }
    // A spelling hint starts unselected, so Enter and Tab keep their meaning.
    if (
      choicesAtCursor.length &&
      highlighted >= 0 &&
      (e.key === "Tab" || e.key === "Enter")
    ) {
      e.preventDefault();
      run(() => selectSuggestion(highlighted));
      return;
    }
  }
  if (
    e.key === "Enter" &&
    !e.shiftKey &&
    (!touch.matches || e.metaKey || e.ctrlKey)
  ) {
    e.preventDefault();
    if (!e.repeat) run(send);
  }
};

function newPlace(parent, kind) {
  if (kind === "widget") {
    widgetEditor(parent);
    return;
  }
  const title = {
    project: "New space",
    session: "New session",
    document: "New document",
  }[kind];
  const path =
    kind === "project" && owner()
      ? input("Project folder (absolute path, optional)", "folder", "", false)
      : "";
  dialog(
    title,
    input("Name") +
      path +
      (parent.role === 4
        ? '<label class="line"><input type="checkbox" name="private">Private · stop inherited access</label>'
        : "") +
      '<p class="dim">In ' +
      esc(parent.name) +
      "</p>" +
      submit("Create"),
    async (data) => {
      const r = await api("create", {
        id: parent.id,
        kind,
        name: data.name,
        folder: data.folder || "",
        flag: !!data.private,
      });
      folded.delete(parent.id);
      await navigate(r.id);
      if (kind === "document") beginEditing();
    },
  );
}
function beginEditing() {
  if (edit || docHistory) return;
  const p = item();
  if (!p?.active || p.role < 2 || p.kind !== "document") return;
  docHistory = null;
  edit = {
    id: p.id,
    text: state.text,
    version: p.version,
    dirty: false,
    view: "source",
  };
  render();
}
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
reducedMotion.addEventListener("change", () => {
  if (reducedMotion.matches) $("#bar .finished")?.classList.remove("finished");
});
const chooser = document.createElement("div");
chooser.id = "chooser";
chooser.hidden = true;
chooser.setAttribute("role", "menu");
chooser.tabIndex = -1;
document.body.append(chooser);
let choiceMenu;
function closeChooser(restore = true) {
  if (!choiceMenu) {
    if (!restore) chooser.replaceChildren();
    return;
  }
  const { trigger, fallback } = choiceMenu;
  choiceMenu = null;
  trigger.setAttribute("aria-expanded", "false");
  trigger.removeAttribute("aria-controls");
  chooser.hidden = true;
  chooser.inert = true;
  chooser.setAttribute("aria-hidden", "true");
  // Retire keyboard access immediately. A closing menu may finish fading
  // only while this same menu is still closed.
  const exit =
    restore &&
    chooser.getAnimations().find((a) => a.transitionProperty === "opacity");
  if (exit) {
    exit.finished
      .catch(() => {})
      .then(() => {
        if (!choiceMenu) chooser.replaceChildren();
      });
  } else chooser.replaceChildren();
  if (restore) {
    const target =
      trigger.isConnected &&
      trigger.getClientRects().length &&
      !trigger.closest("[inert]")
        ? trigger
        : $(fallback);
    const available =
      target?.getClientRects().length && !target.closest("[inert]");
    (available ? target : $("#bar .collapse") || $("#currentPlace"))?.focus({
      preventScroll: true,
    });
  }
}
function placeChooser() {
  if (!choiceMenu) return;
  let { trigger } = choiceMenu;
  if (trigger.closest("#where") && !trigger.getClientRects().length) {
    // Keep an open model or thinking menu anchored as controls fold.
    trigger.removeAttribute("aria-controls");
    trigger.setAttribute("aria-expanded", "false");
    trigger = choiceMenu.trigger = $("#audience button");
    trigger?.setAttribute("aria-controls", chooser.id);
    trigger?.setAttribute("aria-expanded", "true");
  }
  if (
    !trigger?.isConnected ||
    !trigger.getClientRects().length ||
    trigger.closest("[inert]")
  )
    return closeChooser();
  const box = trigger.getBoundingClientRect();
  const view = window.visualViewport;
  const left = (view?.offsetLeft || 0) + 8;
  const top = (view?.offsetTop || 0) + 8;
  const right = left + (view?.width || innerWidth) - 16;
  const bottom = top + (view?.height || innerHeight) - 16;
  const above = box.top - top - 4;
  const below = bottom - box.bottom - 4;
  const width = Math.min(
    chooser.classList.contains("wide") ? 400 : 284,
    right - left,
  );
  chooser.style.width = width + "px";
  const height = chooser.scrollHeight + 2;
  const flip = below < height && above > below;
  const space = flip ? above : below;
  const sheet =
    space < Math.min(height, 144) || box.bottom < top || box.top > bottom;
  chooser.classList.toggle("sheet", sheet);
  const maxHeight = sheet ? bottom - top : space;
  const x = sheet
    ? (left + right - width) / 2
    : Math.max(left, Math.min(box.left, right - width));
  const y = sheet
    ? bottom - Math.min(maxHeight, height)
    : flip
      ? box.top - 4 - Math.min(maxHeight, height)
      : box.bottom + 4;
  Object.assign(chooser.style, {
    left: x + "px",
    top: y + "px",
    width: width + "px",
    maxHeight: maxHeight + "px",
  });
}
function menuItems() {
  return [...chooser.querySelectorAll(".row:not(:disabled):not([hidden])")];
}
function chooseFrom(trigger, title, list, valid, wide = false) {
  closeChooser(false);
  if (!trigger?.isConnected || modal.open || $("#discard")?.open) return;
  const fallback = trigger.closest("#rail")
    ? "#rail [data-act=rail]"
    : trigger.closest("#bar")
      ? "#currentPlace"
      : "#prompt";
  choiceMenu = { trigger, valid, fallback };
  trigger.setAttribute("aria-expanded", "true");
  trigger.setAttribute("aria-controls", chooser.id);
  chooser.className = wide ? "wide" : "";
  chooser.style.maxHeight = "";
  chooser.setAttribute("aria-label", title);
  chooser.innerHTML =
    '<div class="chooserTitle"><strong>' +
    esc(title) +
    "</strong>" +
    ib("dismiss-chooser", "Close", "close") +
    "</div>" +
    list;
  for (const option of chooser.querySelectorAll("button")) {
    const radio = option.hasAttribute("aria-pressed");
    option.setAttribute("role", radio ? "menuitemradio" : "menuitem");
    if (radio) {
      option.setAttribute("aria-checked", option.getAttribute("aria-pressed"));
      option.removeAttribute("aria-pressed");
    }
    if (option.disabled) option.setAttribute("aria-disabled", "true");
    option.tabIndex = -1;
    if (option.classList.contains("row"))
      option.insertAdjacentHTML(
        "afterbegin",
        '<span class="check" aria-hidden="true">' + icon("check") + "</span>",
      );
  }
  chooser.inert = false;
  chooser.removeAttribute("aria-hidden");
  chooser.hidden = false;
  placeChooser();
  (
    chooser.querySelector('[aria-checked="true"]') ||
    menuItems()[0] ||
    chooser
  ).focus();
  return choiceMenu;
}
function checkChooser() {
  if (!choiceMenu) return;
  if (
    choiceMenu.loading &&
    !choiceMenu.trigger.isConnected &&
    choiceMenu.valid()
  )
    return;
  if (!choiceMenu.valid()) {
    closeChooser();
    toast("This item has changed. Reopen its options.");
  } else placeChooser();
}
chooser.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey)
    return;
  if (
    e.target.matches("input") &&
    !["ArrowDown", "ArrowUp", "Escape", "Tab"].includes(e.key)
  )
    return;
  const items = menuItems();
  const index = items.indexOf(document.activeElement);
  let next;
  switch (e.key) {
    case "ArrowUp":
      next =
        items[index - 1] ||
        (index === 0 && chooser.querySelector("input")) ||
        items.at(-1);
      break;
    case "ArrowDown":
      next = items[index + 1] || items[0];
      break;
    case "Home":
      next = items[0];
      break;
    case "End":
      next = items.at(-1);
      break;
    case "Escape":
      closeChooser();
      break;
    case "Tab":
      closeChooser();
      return;
    default:
      return;
  }
  e.preventDefault();
  e.stopPropagation();
  next?.focus();
});
document.addEventListener(
  "pointerdown",
  (e) => {
    if (choiceMenu && !chooser.contains(e.target) && e.button === 0)
      e.preventDefault();
  },
  true,
);
document.addEventListener(
  "click",
  (e) => {
    if (!choiceMenu) return;
    const option = e.target.closest("button");
    if (
      option &&
      chooser.contains(option) &&
      option.dataset.act !== "dismiss-chooser" &&
      choiceMenu.valid()
    ) {
      closeChooser();
      // Actions distinguish an option from a still-mounted toolbar trigger.
      chooser.replaceChildren();
      return;
    }
    if (chooser.contains(e.target) && !option) return;
    closeChooser();
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  true,
);
window.addEventListener("resize", placeChooser);
window.addEventListener(
  "scroll",
  (e) => {
    if (!chooser.contains(e.target)) placeChooser();
  },
  true,
);
window.visualViewport?.addEventListener("resize", placeChooser);
window.visualViewport?.addEventListener("scroll", placeChooser);
$("#tree").addEventListener("contextmenu", (e) => {
  const more = e.target.closest(".branch")?.querySelector(".more");
  if (!more || e.shiftKey) return;
  e.preventDefault();
  closeChooser(false);
  more.click();
});
$("#tree").addEventListener("keydown", (e) => {
  if (
    e.isComposing ||
    e.defaultPrevented ||
    (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey))
  )
    return;
  const more = e.target.closest(".branch")?.querySelector(".more");
  if (!more) return;
  e.preventDefault();
  more.click();
});
function itemMenu(p, trigger, creation = false) {
  let list = "";
  const add = (act, text, glyph) => (list += button(act, text, glyph, p.id));
  if (p.active) {
    if (p.kind === "project" || p.kind === "global") {
      if (p.role >= 2) add("new-chat", "New session", "plus");
      if (p.role >= 3) add("new-project", "New space here", "folder");
    }
    if (!["document", "widget"].includes(p.kind) && p.role >= 3) {
      add("new-doc", "New document", "file");
      add("new-widget", "New widget", "widget");
    }
    if (creation)
      return chooseFrom(trigger, "Create in " + p.name, list, valid);
    if (state.children.has(p.id))
      add("fold", folded.has(p.id) ? "Expand" : "Collapse", "down");
    add("pin", p.pinned ? "Unpin" : "Pin", "pin");
    if (p.id === selected) add("access-info", "Your access", "person");
    if (p.role >= 3 && p.id !== 1) add("rename", "Rename", "edit");
    if (p.role === 4) {
      add("share", "Share", "share");
      if (!["document", "widget"].includes(p.kind) && owner()) {
        add("defaults", "Settings", "settings");
        add("coding", "Coding tools", "terminal");
        add("run-limits", "Run limits", "settings");
      }
      if (p.id !== 1)
        add("privacy", p.isolated ? "Inherit access" : "Make private", "lock");
    }
    if (p.role >= 3 && p.id !== 1) add("archive-item", "Archive", "archive");
  } else if (p.archived && p.role >= 3) add("restore", "Restore", "archive");
  if (
    trigger.closest("#bar") &&
    p.id === selected &&
    worker(p) &&
    $("#bar [data-act=files]")?.offsetWidth === 0
  ) {
    add("files", "Files", "file");
    add("terminal", "Terminal", "terminal");
  }
  if (!list)
    list =
      '<button type="button" class="row" disabled>Restore the parent space to access this item.</button>';
  chooseFrom(trigger, p.name, list, valid);
  function valid() {
    const current = row(p.id);
    return (
      current &&
      current.active === p.active &&
      current.role === p.role &&
      current.name === p.name &&
      current.pinned === p.pinned &&
      current.isolated === p.isolated &&
      current.archived === p.archived
    );
  }
}
let renaming;
function renamePlace(place) {
  const { id, name: expectedName } = place;
  const origin = instance;
  const valid = () => {
    const current = row(id);
    return (
      instance === origin &&
      current?.active &&
      current.role >= 3 &&
      current.parent === place.parent &&
      current.name === expectedName
    );
  };
  const changed =
    "This item or your access changed. Reopen Rename to review it.";
  const fieldLabel =
    (place.kind === "session" ? "Rename session " : "Rename ") + expectedName;
  const group = document.activeElement.closest(".pins,.results,.canonical");
  if (place.kind !== "session" || !group) {
    dialog(
      "Rename",
      input("Name", "name", expectedName) + submit("Save"),
      (d) => {
        if (!valid()) throw new Error(changed);
        if (d.name.trim() === expectedName || d.name === expectedName)
          return modal.close();
        return update("rename", { id, text: expectedName, ...d });
      },
    );
    const field = $("#dialogForm input");
    field.setAttribute("aria-label", fieldLabel);
    field.select();
    return;
  }
  renaming?.cancel(false);
  // Match the exact occurrence. A pinned row also appears in Spaces.
  const selector = "#tree ." + group.className + ' .more[data-id="' + id + '"]';
  const form = document.createElement("form");
  form.className = "sessionRename";
  form.innerHTML =
    input("Rename session", "name", expectedName, false) +
    '<div role="alert" id="renameError" hidden></div>' +
    '<div class="line"><button type="button">Cancel</button>' +
    submit("Save") +
    "</div>";
  const field = form.elements.namedItem("name");
  field.setAttribute("aria-label", fieldLabel);
  field.setAttribute("aria-describedby", "renameError");
  const error = form.querySelector('[role="alert"]');
  const save = form.querySelector('[type="submit"]');
  const cancel = (restore) => {
    if (renaming?.form !== form) return;
    renaming = null;
    form.remove();
    const trigger = $(selector);
    if (trigger) trigger.closest(".branch").hidden = false;
    if (restore) (trigger || $("#rail [data-act=rail]")).focus();
  };
  function sync(focused) {
    const branch = $(selector)?.closest(".branch");
    if (!branch || !valid()) {
      cancel(form.contains(focused));
      if (!save.disabled) toast(changed);
      return;
    }
    if (!form.isConnected) {
      branch.hidden = true;
      branch.after(form);
      if (form.contains(focused)) focused.focus({ preventScroll: true });
    }
  }
  const fail = (message) => {
    error.textContent = message;
    error.hidden = false;
    field.focus();
  };
  const discard = form.querySelector('[type="button"]');
  discard.onclick = () => cancel(true);
  form.onkeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      if (!save.disabled) cancel(true);
    }
  };
  field.oninput = () => {
    error.hidden = true;
    field.removeAttribute("aria-invalid");
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (composingTarget === field || save.disabled) return;
    if (!valid()) return fail(changed);
    const name = field.value.trim();
    if (!validName(name)) {
      field.setAttribute("aria-invalid", "true");
      return fail("Enter a single line of 1–160 bytes.");
    }
    if (field.value === expectedName || name === expectedName)
      return cancel(true);
    const focused = form.contains(document.activeElement);
    save.disabled = discard.disabled = field.readOnly = true;
    try {
      await api("rename", { id, name, text: expectedName });
      cancel(
        form.contains(document.activeElement) ||
          (focused && document.activeElement === document.body),
      );
      await refresh(true);
    } catch (e) {
      if (!form.isConnected) return;
      save.disabled = discard.disabled = field.readOnly = false;
      if ([403, 404, 409].includes(e.status)) {
        cancel(true);
        toast(changed);
        await refresh(true);
      } else fail("Rename not confirmed. Check the session and try again.");
    }
  };
  renaming = { form, sync, cancel };
  sync();
  field.focus();
  field.select();
}
function validName(value) {
  return (
    !!value &&
    new TextEncoder().encode(value).length <= 160 &&
    !/[\x00-\x1f\x7f]/.test(value)
  );
}
async function update(op, data) {
  const form = $("#dialogForm");
  const r = await api(op, data);
  if (!form || form.isConnected) modal.close();
  await refresh(true);
  return r;
}
let copying;
function clearCopy() {
  if (!copying) return;
  clearTimeout(copying.timer);
  copying.source.removeAttribute("data-copied");
  copying.label?.remove();
  copying.status.textContent = "";
  copying.status.hidden = copying.link;
  copying = null;
}
async function copy(text, source) {
  clearCopy();
  const link = source.dataset.act === "copy-link";
  const status = $(link ? "#modalStatus" : "#copyStatus");
  const pending = (copying = { source, status, link });
  const current = () =>
    copying === pending &&
    source.isConnected &&
    modal.open === link &&
    !discard.open &&
    !source.closest("[hidden], [inert]");
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    if (!current()) return;
    clearCopy();
    if (link) {
      $("#link").focus();
      $("#link").select();
      toast(
        "Clipboard access was denied. Copy the selected link manually.",
        true,
      );
      return;
    }
    dialog(
      "Copy text",
      '<p>Clipboard access was denied. Copy the selected text manually.</p><textarea aria-label="Text to copy" readonly rows="6"></textarea>',
    );
    const field = $("#modal textarea");
    field.value = text;
    field.select();
    return;
  }
  if (!current()) return;
  if (link) {
    $("#modalError").hidden = true;
    status.hidden = false;
  } else {
    if (!source.hasAttribute("aria-label"))
      source.setAttribute("aria-label", source.textContent);
    pending.label = document.createElement("span");
    pending.label.className = "copyFeedback";
    pending.label.setAttribute("aria-hidden", "true");
    pending.label.textContent = "Copied";
    source.append(pending.label);
  }
  source.dataset.copied = "";
  status.textContent = link ? "Copied" : "Copied to clipboard";
  pending.timer = setTimeout(clearCopy, 1500);
}
function inviteLink(key, kind = "invite", scope = "") {
  const device = kind === "login";
  const url =
    (state.publicHost ? "https://" + state.publicHost : location.origin) +
    "/#" +
    kind +
    "=" +
    key;
  dialog(
    device ? "Sign in on another device" : "Invite a teammate",
    (scope ? "<p><strong>" + esc(scope) + "</strong></p>" : "") +
      (device
        ? "<p>Anyone with this link can sign in as the account holder. Keep it private. It works once and expires in 15 minutes.</p>"
        : "<p>Send this link privately. Anyone with it can accept the invitation. It works once and expires in 24 hours. Copy it now. You won’t see it again.</p>") +
      (state.publicHost
        ? ""
        : "<p><strong>Local link.</strong> This address only works on this machine. Set up an HTTPS host before sharing across devices.</p>") +
      '<input aria-label="' +
      (device ? "Device sign-in link" : "Invitation link") +
      '" readonly id="link" value="' +
      esc(url) +
      '">' +
      '<div class="copyLink">' +
      button("copy-link", "Copy link", "copy", "", "primary") +
      "</div>",
  );
  $(".copyLink").append($("#modalStatus"));
}
async function devices(form) {
  const rows = await api("devices");
  if (!form.isConnected || !modal.open) return;
  const html = rows
    .map(
      (d) =>
        '<div class="member"><div class="user"><strong>' +
        esc(
          (d.pending ? "Unused sign-in link for " : "") +
            (d.name || "Browser") +
            (d.current ? " · This device" : ""),
        ) +
        "</strong><small>" +
        (d.created
          ? "Signed in " + esc(new Date(d.created).toLocaleString()) + " · "
          : "") +
        "Expires " +
        esc(new Date(d.expires).toLocaleString()) +
        "</small></div>" +
        (d.current
          ? ""
          : button(
              "revoke",
              d.pending ? "Revoke link" : "Sign out device",
              "",
              d.id,
              "danger",
            )) +
        "</div>",
    )
    .join("");
  settingsPanel(
    "devices",
    "Devices",
    "<p>Signing out another device ends its terminals and agent runs. Signing out here keeps active runs going. Unsent instructions and unused approvals expire with the device.</p>" +
      (html || "<p>No devices or sign-in links to show.</p>") +
      "<hr>" +
      button(
        "login-link",
        "Sign in on another device",
        "link",
        state.who,
        "row outline",
      ) +
      "<p>Ends all your runs and terminals and invalidates unused sign-in links, including on this device.</p>" +
      button(
        "logoutAll",
        "Sign out on all devices",
        "logout",
        "",
        "row danger",
      ),
  );
}
const roleDescriptions = [
  "None blocks ordinary inherited access for this recipient. Ancestor Admins retain access.",
  "Viewers can read shared items and use widgets.",
  "Participants can read, chat, start sessions, request agent runs, use widgets and edit documents and widget HTML.",
  "Editors have all Participant permissions. They can also create spaces, documents and widgets, rename items and archive them.",
  "Admins have all Editor permissions. They can manage sharing and keep access to private items inside this one.",
];
function roleSource(source) {
  switch (source) {
    case "owner":
      return "Workspace owner";
    case "direct":
      return "Direct grant here";
    case "group":
      return "Group grant here";
    case "ancestor":
      return "Grant on a parent";
    case "ancestor-group":
      return "Group grant on a parent";
    default:
      return "Source unavailable";
  }
}
function yourAccess(id) {
  const place = item();
  if (!place || place.id !== id || state.selected !== id) return;
  dialog(
    "Your access to " + place.name,
    "<p><strong>" +
      names[place.role] +
      " · " +
      roleSource(state.accessSource) +
      "</strong></p><p>" +
      roleDescriptions[place.role] +
      "</p>" +
      (place.role === 4
        ? "<p>Ancestor Admins retain access even to private items.</p>"
        : "") +
      '<p class="dim">Machine access is separate. ' +
      (worker(place)
        ? "You can use the host account’s shell here."
        : "You can’t open a terminal here.") +
      "</p>",
  );
}
async function openAccess(id, render) {
  const previous = $("#dialogForm");
  const place = selected;
  const open = modal.open;
  const credential = auth;
  const current = () =>
    !navigation &&
    credential === auth &&
    place === selected &&
    previous === $("#dialogForm") &&
    open === modal.open;
  let data;
  try {
    data = await api("share", { id });
  } catch (error) {
    if (!current()) return;
    if (previous?.dataset.section === "people") throw error;
    dialog(
      "Sharing",
      '<p role="alert">Could not load access for this item.</p>' +
        button("share", "Retry", "", id, "outline"),
    );
    return;
  }
  if (current()) render(data);
}
// Bind every edit (including a later confirmation) to this exact panel.
// Only an explicit second action may use the refreshed stamp after a conflict.
const accessScroll = () => modal.querySelector(":scope > section") || modal;
function accessChanges(id, data, render) {
  const form = $("#dialogForm");
  const credential = auth;
  async function commit(op, body, focus, confirmation) {
    let active = form;
    // ask() closes its own form before resolving a decision.
    const current = () =>
      active.isConnected &&
      credential === auth &&
      modal.open === (active === form);
    if (!current() || form.inert) return;
    if (!data.stamp) throw new Error("Reopen the access list to make changes.");
    const scroll = accessScroll().scrollTop;
    function restore(target) {
      const field = modal.querySelector(target);
      if (field?.getClientRects().length) {
        field.focus({ preventScroll: true });
        accessScroll().scrollTop = scroll;
      } else {
        focusHeading($("#sectionTitle") || $("#dialogTitle"));
      }
    }
    form.inert = true;
    for (const control of form.elements) control.disabled = true;
    if (confirmation) {
      const [title, detail, action, removal] = confirmation;
      const decision = ask(title, detail, action, detail, removal);
      active = $("#dialogForm");
      if (!(await decision)) {
        if (current()) {
          render(data);
          restore(
            op === "retire"
              ? '[data-act=retire][data-id="' + body.subject + '"]'
              : focus,
          );
        }
        return;
      }
      if (!current()) return;
    }
    let result, error;
    try {
      result = await execute(accessRequest(op, body, data.stamp));
    } catch (e) {
      error = e;
    }
    if (!current()) return;
    if (result?.token && (op === "invite" || op === "pair")) {
      if (op === "pair")
        inviteLink(
          result.token,
          "login",
          data.rows.find((r) => r.id === body.subject)?.name,
        );
      else
        inviteLink(
          result.token,
          "invite",
          names[body.role] + " · " + (row(id)?.name || "Shared item"),
        );
      return;
    }
    let next;
    try {
      next = await api("share", { id });
    } catch (e) {
      if (!current()) return;
      modal.close();
      throw error || e;
    }
    if (!current()) return;
    render(next, op === "group" ? result?.id : undefined);
    restore(focus);
    if (error) {
      showError(error);
      const field = modal.querySelector(focus);
      const target = field?.closest(".member, label, .line") || field;
      target?.after($("#modalError"));
      $("#modalError").scrollIntoView({ block: "nearest" });
    }
    if (["grant", "inherit", "privacy"].includes(op)) await refresh(true);
  }
  return (...args) => commit(...args).catch(showError);
}
// A link may expire while this panel stays open. Never retain the capability.
function pendingLinks(entries) {
  const panel = $("#pendingLinks");
  if (!panel) return;
  const now = Date.now();
  let next = Infinity;
  for (const link of entries) {
    const target = panel.querySelector('[data-ticket="' + link.id + '"]');
    if (link.expires <= now) {
      target.querySelector("strong").textContent =
        (link.person ? "Device link" : names[link.role]) + " · Expired";
      target.querySelector("button")?.remove();
    } else {
      next = Math.min(next, link.expires);
    }
  }
  if (Number.isFinite(next)) {
    invitationTimer = setTimeout(() => {
      if (panel.isConnected && modal.open) pendingLinks(entries);
    }, next - now);
  }
}
function sharing(id, data, invitationRole = 1) {
  const place = row(id);
  if (!place || place.role !== 4) return modal.close();
  const me = data.rows.find((r) => r.id === state.who);
  const members = data.rows
    .filter((r) => r.id !== state.who)
    .map((r) => {
      const current = r.direct ? r.assigned : -1;
      const select =
        '<select aria-label="Role for ' +
        esc(r.name) +
        " on " +
        esc(place.name) +
        '" aria-describedby="recipient' +
        r.id +
        '" data-grant="' +
        r.id +
        '">' +
        opt(-1, "Inherit", current) +
        roleSelect(current, true) +
        "</select>";
      const description = r.isGroup
        ? "Group · Each member’s access can differ"
        : "Effective access · " +
          names[r.role] +
          (r.blocked
            ? " · Blocked"
            : r.role
              ? "<br>" + roleSource(r.accessSource)
              : "");
      return (
        '<div class="member accessRow">' +
        icon(r.isGroup ? "share" : "person") +
        '<span class="user"><strong>' +
        esc(r.name) +
        '</strong><small id="recipient' +
        r.id +
        '">' +
        description +
        "</small></span>" +
        (r.id === 1 ? "<small>Owner</small>" : select) +
        "</div>"
      );
    })
    .join("");
  const invites = data.invites
    .map(
      (t) =>
        '<div class="member accessRow" data-ticket="' +
        t.id +
        '"><span class="user"><strong>' +
        (t.person ? "Device link" : names[t.role]) +
        ' · Pending</strong><small id="expiry' +
        t.id +
        '">Expiry · ' +
        esc(new Date(t.expires).toLocaleString()) +
        "</small></span>" +
        button("withdraw", "Revoke link", "", t.id, "outline danger") +
        "</div>",
    )
    .join("");
  dialog(
    "Share " + place.name,
    "<p><strong>Your access · " +
      (owner() ? "Owner" : names[me?.role ?? place.role]) +
      "</strong> · " +
      roleSource(me?.accessSource) +
      '</p><p class="dim">Item roles alone never grant machine access. Ancestor Admins retain access even to private items.</p>' +
      (id !== 1
        ? '<div class="member"><span class="user">' +
          (data.isolated
            ? "Private · Ordinary parent roles stop here."
            : "This item inherits access from its parent.") +
          "</span>" +
          button(
            "privacy",
            data.isolated ? "Inherit access" : "Make private",
            "lock",
            id,
            "outline",
          ) +
          "</div>"
        : "") +
      '<hr><h3>Invitations</h3><label>Invitation role<select name="role" aria-describedby="roleDescription">' +
      roleSelect(invitationRole) +
      "</select></label>" +
      '<p id="roleDescription" aria-live="polite">' +
      roleDescriptions[invitationRole] +
      "</p>" +
      '<p class="dim">Anyone with the link can join once within 24 hours. People with access to a session can read its prompts and replies.</p>' +
      submit("Create invitation link") +
      (invites ? '<div id="pendingLinks">' + invites + "</div>" : "") +
      "<hr><h3>People and groups</h3>" +
      (data.rows.some((r) => r.id !== 1 && r.id !== state.who)
        ? '<p class="dim">Choose a role to review the change. <strong>Inherit</strong> removes a role set here. <strong>None</strong> blocks ordinary inherited access for that recipient.</p>'
        : "") +
      (members || '<p class="dim">No other people or groups to show.</p>') +
      (data.capacity
        ? '<p class="dim capacity">' +
          capacityLabel(
            data.capacity.grants,
            data.capacity.maxGrants,
            "explicit roles in this workspace",
          ) +
          "</p>"
        : ""),
    (d) => change("invite", { id, role: Number(d.role) }, '[name="role"]'),
    true,
  );
  pendingLinks(data.invites);
  const role = modal.querySelector('[name="role"]');
  const change = accessChanges(id, data, (next) =>
    sharing(id, next, Number(role.value)),
  );
  role.onchange = () => {
    $("#roleDescription").textContent = roleDescriptions[role.value];
  };
  for (const select of modal.querySelectorAll("[data-grant]"))
    select.onchange = () => {
      const value = Number(select.value);
      const subject = Number(select.dataset.grant);
      const target = data.rows.find((r) => r.id === subject);
      const label = value === -1 ? "Inherit" : names[value];
      const explanation =
        value === -1
          ? "Remove the explicit role here. Access will depend on other grants."
          : roleDescriptions[value];
      change(
        value === -1 ? "inherit" : "grant",
        { id, subject, role: Math.max(value, 0) },
        '[data-grant="' + subject + '"]',
        [
          "Set " +
            (target.isGroup ? "group " : "") +
            target.name +
            " to " +
            label +
            " on " +
            place.name +
            "?",
          "Current role here is " +
            (target.direct ? names[target.assigned] : "Inherit") +
            ". " +
            explanation +
            " Other grants and ancestor Admins can still apply. Machine access stays separate.",
          "Set " + label,
          value <= 0,
        ],
      );
    };
  for (const button of modal.querySelectorAll("[data-act=withdraw]")) {
    button.setAttribute("aria-describedby", "expiry" + button.dataset.id);
  }
  $("#dialogForm").onclick = (e) => {
    const button = e.target.closest("[data-act]");
    if (!button) return;
    e.stopPropagation();
    if (button.dataset.act === "privacy")
      change("privacy", { id, flag: !data.isolated }, "[data-act=privacy]", [
        data.isolated
          ? "Restore inherited access to " + place.name + "?"
          : "Make " + place.name + " private?",
        data.isolated
          ? "People with ordinary access to a parent may regain access to this item and its descendants. Explicit roles stay in place."
          : "People relying on ordinary inherited access may lose this item and its descendants. Explicit roles and ancestor Admins retain access.",
        button.textContent.trim(),
        !data.isolated,
      ]);
    else if (button.dataset.act === "withdraw") {
      const link = data.invites.find((t) => t.id === Number(button.dataset.id));
      const label = link.person
        ? "device link"
        : names[link.role] + " invitation";
      change(
        "withdraw",
        { id, subject: link.id },
        '[data-act=withdraw][data-id="' + link.id + '"]',
        [
          "Withdraw " + label + " to " + place.name + "?",
          "The link expiring on " +
            new Date(link.expires).toLocaleString() +
            " will stop working. Existing members keep their access.",
          link.person ? "Withdraw link" : "Withdraw invitation",
          true,
        ],
      );
    }
  };
}
function people(data, selectedGroup = 0, draft = "", query = "") {
  const persons = data.rows.filter((r) => !r.isGroup && r.id !== 1);
  const groups = data.rows.filter((r) => r.isGroup);
  const c = data.capacity;
  const capacity = c
    ? '<p class="dim capacity">' +
      [
        capacityLabel(c.people, c.maxPeople, "accounts"),
        capacityLabel(c.groups, c.maxGroups, "groups"),
        capacityLabel(c.memberships, c.maxMemberships, "memberships"),
        capacityLabel(c.grants, c.maxGrants, "explicit roles"),
      ].join(" · ") +
      "</p>"
    : "";
  const remove = (r) =>
    button(
      "retire",
      r.isGroup ? "Remove group" : "Remove account",
      "",
      r.id,
      "outline danger",
    );
  const rows = persons
    .map(
      (r) =>
        '<div class="member accessRow" role="group" aria-labelledby="account' +
        r.id +
        '">' +
        icon("person") +
        '<span class="user"><strong id="account' +
        r.id +
        '">' +
        esc(r.name) +
        "</strong><small>" +
        (r.blocked
          ? "Blocked"
          : r.work
            ? "Machine access granted"
            : "No machine access") +
        "</small></span>" +
        (r.blocked
          ? ""
          : button(
              r.work ? "no-work" : "work",
              r.work ? "Revoke machine access" : "Grant machine access",
              "terminal",
              r.id,
              r.work ? "outline danger" : "outline",
            )) +
        (r.blocked
          ? ""
          : ib(
              "login-link",
              "Create sign-in link for " + r.name,
              "link",
              r.id,
            )) +
        button(
          r.blocked ? "unblock" : "block",
          r.blocked ? "Unblock" : "Block",
          "",
          r.id,
          r.blocked ? "outline" : "danger",
        ) +
        (r.blocked ? remove(r) : "") +
        "</div>",
    )
    .join("");
  // Render one group's membership controls at a time, even at capacity.
  const team = groups.find((g) => g.id === selectedGroup) || groups[0];
  const teams = team
    ? '<label>Manage group<select id="groupSelect">' +
      groups
        .map((g) =>
          opt(
            g.id,
            g.name + " · " + quantity(g.members.length, "member"),
            team.id,
          ),
        )
        .join("") +
      '</select></label><div class="menu">' +
      data.rows
        .filter((p) => !p.isGroup && (p.id !== 1 || team.members.includes(1)))
        .map(
          (p) =>
            '<label class="line"><input type="checkbox" data-member="' +
            p.id +
            '" ' +
            (team.members.includes(p.id) ? "checked" : "") +
            ">" +
            esc(p.name) +
            (p.blocked ? " · blocked" : "") +
            "</label>",
        )
        .join("") +
      "</div>" +
      (!team.members.length ? remove(team) : "")
    : "";
  settingsPanel(
    "people",
    "People and groups",
    capacity +
      "<p><strong>Machine access applies across the workspace.</strong> Wherever someone is a Participant or higher, they can run the agent and open a terminal with the server account’s full access, including files outside the project.</p>" +
      (rows
        ? '<label>Find a person<input type="search" autocomplete="off" id="personFilter" value="' +
          esc(query) +
          '"></label><div id="peopleList">' +
          rows +
          '</div><p role="status" id="noPeople" hidden>No matching people.</p>'
        : '<p class="dim">No other accounts yet. People appear here after they accept an invitation.</p>') +
      '<hr><h3>Groups</h3><p class="dim">Create a group, add people, then use Share to give the group a role. Membership changes apply immediately across the workspace.</p>' +
      teams +
      input("New group", "name", draft) +
      submit("Create group"),
    (d) => change("group", d, "#groupSelect"),
  );
  const form = $("#dialogForm");
  const name = form.elements.namedItem("name");
  // Only a new group name is a draft. Filters and auto-saved membership
  // checkboxes must never trigger the discard prompt.
  form.dirty = () => name.value !== "";
  const filter = $("#personFilter");
  if (filter) {
    filter.oninput = () => {
      const term = filter.value.trim().toLocaleLowerCase();
      const entries = form.querySelectorAll("#peopleList .member");
      entries.forEach((entry, i) => {
        entry.hidden = !persons[i].name.toLocaleLowerCase().includes(term);
      });
      $("#noPeople").hidden = !!form.querySelector(
        "#peopleList .member:not([hidden])",
      );
    };
    filter.oninput();
    filter.onkeydown = (event) => {
      if (event.key === "Enter") event.preventDefault();
    };
  }
  const change = accessChanges(1, data, (next, created) =>
    people(next, created || team?.id, created ? "" : name.value, filter?.value),
  );
  const picker = form.querySelector("#groupSelect");
  if (picker)
    picker.onchange = () => {
      if (form.inert || !form.isConnected) return;
      const scroll = accessScroll().scrollTop;
      people(data, Number(picker.value), name.value, filter?.value);
      $("#groupSelect").focus({ preventScroll: true });
      accessScroll().scrollTop = scroll;
    };
  for (const checkbox of form.querySelectorAll("[data-member]"))
    checkbox.onchange = () => {
      const subject = Number(checkbox.dataset.member);
      change(
        "member",
        { id: team.id, subject, flag: checkbox.checked },
        '[data-member="' + subject + '"]',
      );
    };
  form.onclick = (e) => {
    const button = e.target.closest("[data-act]");
    if (!button) return;
    e.stopPropagation();
    const { act, id } = button.dataset;
    const subject = Number(id);
    const target = data.rows.find((row) => row.id === subject);
    if (!target) return;
    const focus = '[data-id="' + subject + '"]';
    switch (act) {
      case "work":
      case "no-work":
        change(
          "work",
          { subject, flag: act === "work" },
          "[data-act=work]" + focus + ",[data-act=no-work]" + focus,
          act === "work"
            ? [
                "Grant machine access?",
                "This gives " +
                  target.name +
                  " a shell with your operating system account’s authority, including access outside the project folder. Only proceed if you trust them with the entire machine.",
                "Grant machine access",
              ]
            : [
                "Revoke machine access for " + target.name + "?",
                "This ends their terminals and removes machine permissions across the workspace. Ordinary roles remain.",
                "Revoke machine access",
                true,
              ],
        );
        break;
      case "login-link":
        run(async () => {
          if (await leaveSettings())
            await change("pair", { subject }, "[data-act=login-link]" + focus);
        });
        break;
      case "block":
      case "unblock":
        change(
          "block",
          { subject, flag: act === "block" },
          "[data-act=block]" + focus + ",[data-act=unblock]" + focus,
          act === "block" && [
            "Block " + target.name + "?",
            "They will lose access across the workspace and be signed out on every device. Terminals and machine access will end. Unblocking restores item roles only.",
            "Block",
            true,
          ],
        );
        break;
      case "retire": {
        const what = target.isGroup ? "group" : "account";
        change(
          "retire",
          {
            subject,
            name: target.name,
            kind: target.isGroup ? "group" : "person",
          },
          "#groupSelect",
          [
            "Remove " + what + " " + target.name + "?",
            target.isGroup
              ? "Permanently remove this empty group and its roles across the workspace."
              : "Permanently remove this blocked account, its access and group memberships. Past messages keep their author. A new invitation creates a separate account.",
            "Remove " + what,
            true,
          ],
        );
        break;
      }
    }
  };
}
const settingsSections = {
  account: "Account",
  devices: "Devices",
  defaults: "Workspace defaults",
  providers: "Providers",
  agent: "Agent",
  coding: "Coding tools",
  "run-limits": "Run limits",
  people: "People and groups",
};
const compactSettings = matchMedia("(width < 760px)");
let settingsPath = [];

function settingsPanel(section, title, html, onSubmit = null) {
  if (section && !owner() && !["account", "devices"].includes(section)) return;
  if (!modal.open || !modal.classList.contains("settings")) {
    settingsPath = [];
    dialog("Settings", "");
    modal.classList.add("settings");
    const link = (key) =>
      button("settings-section", settingsSections[key], "", key);
    modal.querySelector("#dialogForm").outerHTML =
      '<nav aria-label="Settings sections"><h3>Personal</h3>' +
      link("account") +
      link("devices") +
      (owner()
        ? "<h3>Workspace</h3>" +
          ["defaults", "providers", "agent", "coding", "run-limits", "people"]
            .map(link)
            .join("")
        : "") +
      '</nav><section aria-labelledby="sectionTitle"></section>';
  }
  const nav = modal.querySelector("nav");
  const detail = modal.querySelector("section");
  nav.hidden = !!section && compactSettings.matches;
  detail.hidden = !section;
  for (const link of nav.querySelectorAll("button")) {
    if (link.dataset.id === section) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  modalSubmit = onSubmit;
  modal.querySelector("#dialogTitle").textContent = "Settings";
  detail.innerHTML = section
    ? '<div class="line">' +
      button("settings-back", "Back", "", "", "outline") +
      '<h3 id="sectionTitle">' +
      esc(title) +
      "</h3></div>" +
      '<form id="dialogForm" data-section="' +
      section +
      '">' +
      html +
      '<p id="modalStatus" role="status" hidden></p>' +
      '<p id="modalError" role="alert" class="error" hidden></p></form>'
    : '<form id="dialogForm" data-section="" hidden></form>';
  const form = $("#dialogForm");
  const back = modal.querySelector('[data-act="settings-back"]');
  if (back) back.hidden = !compactSettings.matches && !settingsPath.length;
  modal.scrollTop = detail.scrollTop = 0;
  if (section) focusHeading($("#sectionTitle"));
  else nav.querySelector("button").focus();
  if (onSubmit) trackSettings(form);
  return form;
}

function trackSettings(form) {
  for (const field of form.querySelectorAll("input,textarea,select")) {
    field.setAttribute(
      "aria-describedby",
      (field.getAttribute("aria-describedby") || "") + " modalError",
    );
  }
  const snapshot = () =>
    JSON.stringify(
      Array.from(form.elements, (field) =>
        field.type === "checkbox"
          ? field.checked
          : field.type === "password"
            ? !!field.value
            : field.value,
      ),
    );
  const initial = snapshot();
  form.dirty = () =>
    snapshot() !== initial ||
    Array.from(form.elements).some((field) => field.validity?.badInput);
  form.addEventListener("input", (event) => {
    $("#modalStatus").hidden = $("#modalError").hidden = true;
    if (!form.validate) event.target.removeAttribute("aria-invalid");
  });
  form.addEventListener(
    "invalid",
    (event) => {
      if (form.querySelector(":invalid") !== event.target) return;
      event.target.setAttribute("aria-invalid", "true");
      toast(event.target.validationMessage, true);
    },
    true,
  );
}
compactSettings.addEventListener("change", () => {
  if (!modal.open || !modal.classList.contains("settings")) return;
  const section = $("#dialogForm").dataset.section;
  if (!section && !compactSettings.matches) return settings("account");
  const nav = modal.querySelector("nav");
  if (compactSettings.matches && nav.contains(document.activeElement))
    focusHeading($("#sectionTitle"));
  nav.hidden = compactSettings.matches;
  const back = modal.querySelector('[data-act="settings-back"]');
  if (back) back.hidden = !compactSettings.matches && !settingsPath.length;
});

async function leaveSettings() {
  const form = $("#dialogForm");
  if (!modal.open || !form) return true;
  if (form.inert || form.saving || discard.open) return false;
  if (!form.dirty?.()) return true;
  const field = document.activeElement;
  $("#discardTitle").textContent = "Discard unsaved settings?";
  $("#discardEffect").textContent =
    "Your changes to " +
    ($("#sectionTitle") || $("#dialogTitle")).textContent +
    " will be lost.";
  discard.returnValue = "";
  const closed = new Promise((resolve) =>
    discard.addEventListener("close", resolve, { once: true }),
  );
  discard.showModal();
  discard.querySelector("[autofocus]").focus();
  await closed;
  if (!modal.open || !form.isConnected) return false;
  if (discard.returnValue === "discard") return true;
  field?.focus({ preventScroll: true });
  return false;
}

async function settings(
  section = compactSettings.matches ? "" : "account",
  back = false,
) {
  const current =
    modal.open && modal.classList.contains("settings")
      ? $("#dialogForm")
      : null;
  if (
    current &&
    !back &&
    current.dataset.section === section &&
    !current.dataset.step
  )
    return;
  if (!(await leaveSettings())) return;
  if (current && (!current.isConnected || !modal.open)) return;
  if (!current) settingsPath = [];
  const previous = back ? settingsPath.pop() : null;
  if (back) section = previous?.section ?? "";
  else if (current?.dataset.section && !current.dataset.step)
    settingsPath.push({ section: current.dataset.section });
  else if (current?.dataset.step && current.dataset.section === section)
    settingsPath.pop();
  if (!section) {
    settingsPanel("", "", "");
    modal
      .querySelector('[data-id="' + current?.dataset.section + '"]')
      ?.focus();
    return;
  }
  if (section === "account") return accountSettings();
  if (!owner() && section !== "devices") return;
  const form = settingsPanel(
    section,
    settingsSections[section],
    '<p role="status">Loading ' +
      settingsSections[section].toLowerCase() +
      "…</p>",
  );
  const active = () => form.isConnected && modal.open;
  try {
    if (section === "devices") await devices(form);
    else if (section === "providers") await providers(form);
    else if (section === "people") await openAccess(1, people);
    else if (section === "coding") await codingTools(row(1), form);
    else if (section === "run-limits") await runLimits(row(1), form);
    else await defaults(row(1), form);
    if (
      previous?.focus &&
      modal.open &&
      $("#dialogForm")?.dataset.section === section
    )
      modal.querySelector(previous.focus)?.focus();
  } catch (error) {
    if (!active()) return;
    form.innerHTML =
      '<p role="alert">Could not load ' +
      settingsSections[section].toLowerCase() +
      ".</p>" +
      button("settings-retry", "Retry", "", section, "outline");
  }
}

function providerStep(title, html, onSubmit, action) {
  const parent =
    modal.open && modal.classList.contains("settings") && $("#dialogForm");
  const form = settingsPanel("providers", title, html, onSubmit);
  settingsPath.push({
    section: "providers",
    focus: parent ? '[data-act="' + action + '"]' : "",
  });
  modal.querySelector('[data-act="settings-back"]').hidden = false;
  form.dataset.step = action;
  return form;
}

function accountSettings() {
  const form = settingsPanel(
    "account",
    "Account",
    input("Display name", "name", state.name) +
      '<p id="nameError" class="error" hidden></p>' +
      submit("Save name") +
      '<hr><h3>On this browser</h3><p class="dim">Appearance and draft preferences apply immediately.</p>' +
      '<label>Appearance<select id="appearance">' +
      ["System", "Light", "Dark"]
        .map((label) =>
          opt(
            label.toLowerCase(),
            label,
            document.documentElement.dataset.appearance,
          ),
        )
        .join("") +
      "</select></label>" +
      '<label class="line"><input type="checkbox" id="tabDrafts" ' +
      (restoreDrafts ? "checked" : "") +
      '>Restore draft text in this tab</label><p class="dim">Stores unsent text in this tab’s session storage. Files stay in memory. Signing out clears saved drafts.</p>' +
      "<hr><p>Sign out on this device only. Active runs continue.</p>" +
      button("logout", "Sign out", "logout", "", "row outline"),
    async ({ name }) => {
      toast("Saving name…");
      try {
        await api("profile", { name: name.trim() });
      } catch {
        if (form.isConnected && modal.open)
          toast(
            "Could not save your name. Check your name and try again.",
            true,
          );
        return;
      }
      if (!form.isConnected || !modal.open) return;
      saved = name.trim();
      field.value = saved;
      toast("Name saved");
      await refresh(true);
    },
  );
  let saved = state.name;
  const field = form.elements.namedItem("name");
  const save = form.querySelector('[type="submit"]');
  const error = $("#nameError");
  field.setAttribute("aria-describedby", "nameError modalError");
  form.dirty = () => field.value.trim() !== saved;
  form.validate = () => {
    const value = field.value.trim();
    const valid = validName(value);
    field.setAttribute("aria-invalid", String(!valid));
    error.hidden = !!valid;
    error.textContent = valid ? "" : "Enter a single line of 1–160 bytes.";
    save.disabled = !valid || !form.dirty() || !!form.saving;
  };
  field.oninput = form.validate;
  form.validate();
  field.focus();
  $("#tabDrafts").onchange = (e) => {
    if (e.target.checked) {
      restoreDrafts = true;
      draftOwner = state.who;
      saveTabDrafts();
    } else clearTabDrafts();
    e.target.checked = restoreDrafts;
  };
}
function modelTitle(id) {
  const name = id.slice(id.indexOf("/") + 1).replace(/[-_]+/g, " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}
function modelDescription(id) {
  return id
    ? "<strong>" +
        esc(modelTitle(id)) +
        "</strong> <code>" +
        esc(id) +
        "</code>"
    : "No model available";
}
const checkKinds = ["test", "static", "lint", "syntax", "build", "check"];
const checkRow = (recipe = {}, index = 0) =>
  '<fieldset class="check-row" data-check-row>' +
  "<legend>Check " +
  (index + 1) +
  "</legend>" +
  '<label>Command<input name="check-command-' +
  index +
  '" value="' +
  esc(recipe.command ?? "") +
  '" maxlength="1024" required placeholder="npm test"></label>' +
  '<label>Directory<input name="check-directory-' +
  index +
  '" value="' +
  esc(recipe.directory ?? "") +
  '" maxlength="256" placeholder="Project root"></label>' +
  '<label>Path prefix<input name="check-prefix-' +
  index +
  '" value="' +
  esc(recipe.prefix ?? "") +
  '" maxlength="256" placeholder="Whole project"></label>' +
  '<label>Kind<select name="check-kind-' +
  index +
  '">' +
  checkKinds.map((kind) => opt(kind, kind, recipe.kind || "test")).join("") +
  "</select></label>" +
  (state.capabilities?.includes("repeatChecks")
    ? '<label class="line"><input type="checkbox" data-repeat-check ' +
      (recipe.repeatable ? "checked" : "") +
      ">Offer repeat approval for this test</label>"
    : "") +
  button("remove-check", "Remove check", "close", "", "row danger") +
  "</fieldset>";
function checksEditor(data) {
  const checks = Array.isArray(data.checks) ? data.checks : [];
  const listings = Array.isArray(data.effectiveChecks)
    ? data.effectiveChecks
    : [];
  return (
    "<h3>Project checks</h3>" +
    '<p class="dim">Literal foreground commands for this trusted project folder, scoped by directory and affected path prefix. They are suggestions and match completed runs only; nothing is started automatically.</p>' +
    (state.capabilities?.includes("repeatChecks")
      ? "<p>Choose one trusted root test such as node --test item.test.mjs for repeat approval. Each turn needs a separate choice. Edited code can run with your host account’s authority.</p>"
      : "") +
    (data.checksError
      ? '<p class="error" role="alert">' + esc(data.checksError) + "</p>"
      : "") +
    "<div data-check-rows>" +
    checks.map(checkRow).join("") +
    "</div>" +
    button("add-check", "Add check", "plus", "", "outline") +
    '<div aria-live="polite"><h3>Effective checks</h3>' +
    (listings.length
      ? listings
          .map(
            (entry) =>
              '<div class="member" data-effective-check><div class="user"><strong>' +
              esc(entry.command) +
              "</strong><small>Kind: " +
              esc(entry.kind) +
              " · Source: " +
              esc(entry.source) +
              "</small><small>Directory: " +
              esc(entry.directory || "project root") +
              " · Path prefix: " +
              esc(entry.prefix || "whole project") +
              "</small><small>" +
              esc(entry.reason || "Configured project check") +
              " · " +
              esc(entry.identity) +
              "</small></div></div>",
          )
          .join("")
      : '<p class="dim">No configured project checks. Built-in hints still apply.</p>') +
    "</div>"
  );
}
function readChecks(form) {
  return Array.from(form.querySelectorAll("[data-check-row]")).map((row) => ({
    command: row.querySelector('[name^="check-command-"]').value,
    directory: row.querySelector('[name^="check-directory-"]').value,
    prefix: row.querySelector('[name^="check-prefix-"]').value,
    kind: row.querySelector('[name^="check-kind-"]').value,
    ...(state.capabilities?.includes("repeatChecks") && {
      repeatable: row.querySelector("[data-repeat-check]").checked,
    }),
  }));
}
async function defaults(p, form) {
  const data = await api("share", { id: p.id });
  if (form && (!form.isConnected || !modal.open)) return;
  const section = form?.dataset.section;
  const instructions =
    '<label>Instructions<textarea name="text" rows="7">' +
    esc(data.instructions) +
    "</textarea></label>";
  const save = async (d) => {
    const current = $("#dialogForm");
    const project = p.kind === "project";
    if (project) {
      for (const key of Object.keys(d)) {
        if (key.startsWith("check-")) delete d[key];
      }
    }
    const fields = {
      id: p.id,
      model: data.model,
      thinking: data.thinking,
      text: data.instructions,
      ...d,
      flag: !!d.trust,
    };
    if (section) {
      // The server saves all defaults together. Preserve the other section’s
      // current values if another device made a change since this form opened.
      const latest = await api("share", { id: p.id });
      if (!current.isConnected || !modal.open) return;
      if (section === "agent") {
        fields.model = latest.model;
        fields.thinking = latest.thinking;
      } else fields.text = latest.instructions;
    }
    if (!current.isConnected || !modal.open) return;
    if (project) {
      const checks = readChecks(current);
      if (JSON.stringify(checks) !== JSON.stringify(data.checks ?? []))
        await api("checks", { id: p.id, checks });
    }
    await update("defaults", fields);
    if (section) toast("Settings saved");
  };
  if (section === "agent") {
    settingsPanel(
      "agent",
      "Agent",
      "<p>These workspace instructions apply to the agent’s next turn. Spaces and sessions can add their own instructions.</p>" +
        instructions +
        submit("Save settings"),
      save,
    );
    return;
  }
  const options = (name, selected) => {
    const levels = thinkingLevels(name, data.inheritedModel);
    const effective = levels.includes(selected) ? selected : "default";
    return levels.map((t) => opt(t, thinkingLabel(t), effective)).join("");
  };
  const models = [...new Set([...state.models, data.model].filter(Boolean))];
  const render = section ? settingsPanel.bind(null, section) : dialog;
  render(
    section ? settingsSections[section] : p.name + " settings",
    (p.kind === "project"
      ? input("Project folder (absolute path)", "folder", data.folder, false)
      : "") +
      (p.kind === "project"
        ? '<label class="line"><input type="checkbox" name="trust" ' +
          (data.trusted ? "checked" : "") +
          ">Load project instructions, skills and templates</label><p>Review these files first. They can tell the agent what to do. Changing the folder turns this off.</p>"
        : "") +
      (p.kind === "project" ? checksEditor(data) : "") +
      '<label>Default model<select name="model" aria-describedby="modelSource">' +
      opt("", p.id === 1 ? "Server default" : "Inherit", data.model) +
      models
        .map((m) => opt(m, modelTitle(m) + " · " + m, data.model))
        .join("") +
      '</select></label><p id="modelSource"></p>' +
      '<label>Thinking<select name="thinking">' +
      options(data.model, data.thinking) +
      "</select></label>" +
      (section ? "" : instructions) +
      (p.id === 1
        ? '<p class="dim">These defaults apply across the workspace. Spaces and sessions can override them.</p>'
        : '<p class="dim">Choose Inherit to use the parent defaults. The agent uses these instructions alongside inherited ones on its next turn.</p>') +
      submit("Save settings"),
    save,
    true,
  );
  if (!section) trackSettings($("#dialogForm"));
  const modelInput = modal.querySelector('[name="model"]');
  const levels = modal.querySelector('[name="thinking"]');
  const describe = () => {
    const selected = modelInput.value;
    const fallback =
      data.inheritedModel || (!state.missingDefault && state.models[0]);
    const source = selected
      ? p.id === 1
        ? "Workspace default"
        : "Override for " + p.name
      : data.inheritedModel
        ? "Inherited from the workspace or a parent space"
        : p.id === 1
          ? "Server default"
          : "Inherited server default";
    $("#modelSource").innerHTML =
      esc(source) + " · " + modelDescription(selected || fallback);
  };
  describe();
  modelInput.onchange = () => {
    levels.innerHTML = options(modelInput.value, levels.value);
    describe();
  };
  const folder = modal.querySelector('[name="folder"]');
  if (folder)
    folder.oninput = () => {
      modal.querySelector('[name="trust"]').checked = false;
      for (const check of modal.querySelectorAll("[data-repeat-check]"))
        check.checked = false;
    };
  const checkRows = modal.querySelector("[data-check-rows]");
  if (checkRows) {
    const refreshRepeats = () => {
      for (const check of checkRows.querySelectorAll("[data-repeat-check]")) {
        const row = check.closest("[data-check-row]");
        check.disabled =
          !data.trusted ||
          !modal.querySelector('[name="trust"]').checked ||
          row.querySelector('[name^="check-kind-"]').value !== "test" ||
          !!row.querySelector('[name^="check-directory-"]').value ||
          !!row.querySelector('[name^="check-prefix-"]').value ||
          !row
            .querySelector('[name^="check-command-"]')
            .value.startsWith("node --test ");
        if (check.disabled) check.checked = false;
      }
    };
    refreshRepeats();
    modal.querySelector('[name="trust"]').onchange = refreshRepeats;
    const add = modal.querySelector('[data-act="add-check"]');
    add.onclick = () => {
      checkRows.insertAdjacentHTML(
        "beforeend",
        checkRow({}, checkRows.querySelectorAll("[data-check-row]").length),
      );
      refreshRepeats();
      $("#dialogForm").dispatchEvent(new Event("input", { bubbles: true }));
    };
    checkRows.oninput = ({ target }) => {
      const row = target.closest("[data-check-row]");
      if (!row) return;
      const check = row.querySelector("[data-repeat-check]");
      if (!check) return;
      refreshRepeats();
      if (target !== check) check.checked = false;
      else if (check.checked)
        for (const other of checkRows.querySelectorAll("[data-repeat-check]"))
          if (other !== check) other.checked = false;
    };
    checkRows.onclick = (event) => {
      const remove = event.target.closest('[data-act="remove-check"]');
      if (!remove) return;
      remove.closest("[data-check-row]").remove();
      $("#dialogForm").dispatchEvent(new Event("input", { bubbles: true }));
    };
  }
}
function workspaceCommands() {
  const commands = [];
  if (
    state.rows.some(
      (r) => r.active && r.role >= 2 && ["global", "project"].includes(r.kind),
    )
  )
    commands.push({ key: "new", label: "New session", icon: "plus" });
  if (worker(item())) {
    if (panel !== "changes")
      commands.push({ key: "changes", label: "Show Changes", icon: "git" });
    if (panel !== "files")
      commands.push({ key: "browse", label: "Show Files", icon: "file" });
    if (planDocument() && panel !== "plan")
      commands.push({ key: "show-plan", label: "Show Plan", icon: "list" });
  }
  if (decisions().length)
    commands.push({ key: "inbox", label: "Needs you", icon: "inbox" });
  if (item()?.active && item().role === 4)
    commands.push({ key: "share", label: "Share", icon: "share" });
  commands.push(
    { key: "settings", label: "Settings", icon: "settings" },
    helpCommand,
  );
  return commands;
}
// Workflows and project templates draft a prompt, so they need an idle agent.
const canDraftCommand = () =>
  worker(item()) &&
  !item().running &&
  !$("#composer").hidden &&
  !!state.models.length &&
  !!state.folder;
function draftCommand(pick) {
  if (!canDraftCommand())
    return toast("This command is unavailable here. Reopen search.", true);
  if (prompt.value || attachments.length)
    return toast("Send or clear the current draft before choosing a command.");
  const token = "/" + pick.name;
  if (!promptMode()) mode = "prompt";
  chooseCommand(pick, token);
  modeTurn = "";
  prompt.value = token + " ";
  saveTabDrafts();
  clearSuggestions();
  sizePrompt();
  renderComposer(item());
  prompt.focus();
  prompt.setSelectionRange(prompt.value.length, prompt.value.length);
}
function shortcutReference() {
  const groups = [];
  function group(title, rows) {
    groups.push(
      "<section><h3>" +
        esc(title) +
        "</h3><dl>" +
        rows
          .map(
            ([label, keys]) =>
              "<div><dt>" +
              esc(label) +
              "</dt><dd><kbd>" +
              esc(keys) +
              "</kbd></dd></div>",
          )
          .join("") +
        "</dl></section>",
    );
  }
  group("Navigation", [
    [searchCommand.label, searchCommand.shortcut],
    ["Close menu or dialog", "Escape"],
  ]);
  if (!$("#composer").hidden) {
    const send = $("#sendActions [type=submit]:enabled");
    const rows = [
      ["Insert a line break", touch.matches ? "Enter" : "Shift + Enter"],
    ];
    if (send) rows.unshift([send.getAttribute("aria-label"), sendKey()]);
    group("Composing", rows);
  }
  if (worker(item()))
    group("Review", [
      ["Terminal controls from shell", "F6"],
      ["Hide from terminal controls", "Escape"],
    ]);
  if (canSaveDocument())
    group("Editing", [
      ["Save in the document editor", saveKey],
      ["Switch tabs in the editor", "← / →"],
    ]);
  return groups.join("");
}
const keyHint = document.createElement("div");
keyHint.id = "keyHint";
keyHint.setAttribute("role", "tooltip");
keyHint.hidden = true;
document.body.append(keyHint);
let hintTimer, hintOwner;
function hideKeyHint() {
  clearTimeout(hintTimer);
  hintOwner?.removeAttribute("aria-describedby");
  hintOwner = null;
  keyHint.hidden = true;
}
function showKeyHint(e) {
  const target = e.target.closest?.("button:enabled");
  if (
    !target ||
    target === hintOwner ||
    modal.open ||
    (e.type === "focusin"
      ? !target.matches(":focus-visible")
      : e.pointerType === "touch")
  )
    return;
  const key =
    {
      search: searchCommand.shortcut,
      "save-doc": saveKey,
      "term-hide": "Escape",
    }[target.dataset.act] ||
    (target.matches("#sendActions [type=submit]") && sendKey());
  if (!key) return;
  hideKeyHint();
  hintOwner = target;
  hintTimer = setTimeout(() => {
    if (modal.open || !target.getClientRects().length || target.disabled)
      return;
    keyHint.innerHTML =
      esc(target.getAttribute("aria-label") || target.textContent) +
      " <kbd>" +
      key +
      "</kbd>";
    keyHint.hidden = false;
    const rect = target.getBoundingClientRect();
    const width = keyHint.offsetWidth;
    const height = keyHint.offsetHeight;
    keyHint.style.left =
      Math.max(
        6,
        Math.min(innerWidth - width - 6, rect.left + (rect.width - width) / 2),
      ) + "px";
    keyHint.style.top =
      (rect.top > height + 6 ? rect.top - height - 6 : rect.bottom + 6) + "px";
    target.setAttribute("aria-describedby", keyHint.id);
  }, 400);
}
document.addEventListener("focusin", showKeyHint);
document.addEventListener("pointerover", showKeyHint);
document.addEventListener("focusout", (e) => {
  if (e.target === hintOwner) hideKeyHint();
});
document.addEventListener("pointerout", (e) => {
  if (hintOwner?.contains(e.target) && !hintOwner.contains(e.relatedTarget))
    hideKeyHint();
});
document.addEventListener("pointerdown", hideKeyHint);
document.addEventListener("scroll", hideKeyHint, true);
window.addEventListener("resize", hideKeyHint);

function keyboardHelp() {
  dialog(
    helpCommand.label,
    '<div id="keyReference">' + shortcutReference() + "</div>",
  );
}
function search() {
  const place = selected,
    start = instance,
    folder = state.folder;
  const duplicates = new Set();
  const names = new Set();
  for (const p of state.rows) {
    if (names.has(p.name)) duplicates.add(p.name);
    names.add(p.name);
  }
  function describe(hit) {
    // Resolve every part of the path against the current permission-filtered
    // snapshot. A direct grant is allowed to have no parent at all.
    const p = row(hit.id);
    if (!p) return;
    const type = hit.event ? "Message" : placeTypes[p.kind];
    const path = ancestors(p)
      .map((parent) => parent.name)
      .join(" / ");
    return {
      id: p.id,
      event: hit.event || 0,
      icon: hit.event ? "chat" : itemIcon(p),
      label: p.name,
      detail: [
        type,
        path,
        duplicates.has(p.name) ? "#" + p.id : "",
        p.active ? "" : "Archived",
      ]
        .filter(Boolean)
        .join(" · "),
      snippet: hit.snippet?.replace(/^#{1,6}\s+/, ""),
    };
  }
  let drafts = [];
  const listed = async () =>
    (await api("suggestions", { id: place })).filter(
      (c) => c.kind === "template",
    );
  const reload = workspaceSearch({
    modal,
    dialog,
    icon,
    commands: () => [
      ...workspaceCommands(),
      ...(canDraftCommand() ? drafts : []),
    ],
    describe,
    recent: () =>
      state.rows
        .filter((p) => p.active)
        .sort(
          (a, b) =>
            Number(b.id === selected) - Number(a.id === selected) ||
            b.updated - a.updated ||
            a.id - b.id,
        )
        .slice(0, 12)
        .map(describe),
    lookup: (text) => api("search", { text }),
    open(result) {
      if (
        navigation ||
        selected !== place ||
        start !== instance ||
        (result.pick
          ? folder !== state.folder
          : result.key
            ? !workspaceCommands().some((c) => c.key === result.key) ||
              folder !== state.folder
            : !row(result.id))
      ) {
        toast("This result changed. Reopen search.", true);
        return;
      }
      if (result.key === helpCommand.key) return keyboardHelp();
      modal.close();
      setDrawer(false);
      if (result.pick)
        return run(async () => {
          // Project files can change without a workspace revision.
          const now = await listed();
          if (navigation || selected !== place || start !== instance) return;
          if (
            !now.some(
              (c) =>
                c.name === result.pick.name &&
                c.command === result.pick.command,
            )
          )
            return toast("This command changed. Reopen search.", true);
          draftCommand(result.pick);
        });
      if (!result.key)
        return run(() => act("hit", result.id + "-" + result.event));
      if (["show-plan", "changes", "browse"].includes(result.key)) {
        if (activeReview && activeReview.folder !== folder) {
          closePanel();
          return toast("The project folder changed. Reopen review.", true);
        }
        reviewFolder = folder;
      }
      run(() => act(result.key, String(place)));
    },
  });
  if (!canDraftCommand()) return;
  // Without this list the remaining commands still work.
  listed().then(
    (rows) => {
      drafts = rows.map((pick) => ({
        pick,
        label: "/" + pick.name,
        detail: commandDetail(pick),
        icon: "chat",
      }));
      reload();
    },
    () => {},
  );
}
function attachmentChoices(trigger) {
  const p = item();
  if (!worker(p) || p.running || !promptMode()) return;
  const docs = state.rows.filter((r) => r.active && r.kind === "document");
  let list =
    button("attach-device", "Attach from this device", "up") +
    button("attach-project", "Browse project files", "folder") +
    '<p class="dim">Attach up to eight items, 256 KiB per text file or document and 4 MiB in total. Images can be PNG, JPEG, GIF or WebP. The model receives their contents, and answers are visible to everyone in this session.</p>';
  if (docs.length)
    list +=
      '<hr><p class="dim">Attach a document</p>' +
      docs
        .map((d) =>
          button("attach", d.name, "file", JSON.stringify(documentFile(d))),
        )
        .join("");
  chooseFrom(
    trigger,
    "Attach files",
    list,
    () =>
      selected === p.id &&
      worker(item()) &&
      !item().running &&
      promptMode() &&
      docs.every((d) => row(d.id)?.active && row(d.id).version === d.version),
  );
}
function choices(trigger) {
  const p = item();
  const canRun = worker(p);
  const turn = state.live.turn;
  let list = button(
    "mode",
    "Message team",
    "chat",
    "message",
    "row",
    mode === "message",
  );
  if (canRun && p.running) {
    const queueChoices = [
      ["steer", "Steer agent", "right"],
      ...(supportsInspect()
        ? [["steer_inspect", "Steer · Inspect", "search"]]
        : []),
      ["follow_up", "Queue follow-up", "plus"],
    ];
    for (const [name, label, glyph] of queueChoices) {
      list += button(
        "queue-mode",
        label,
        glyph,
        turnControl(p.id, name),
        "row",
        audienceLabel(p) === label,
      );
    }
  } else if (canRun) {
    list +=
      button(
        "mode",
        "Ask agent",
        "terminal",
        "prompt",
        "row",
        mode === "prompt",
      ) +
      button(
        "mode",
        "Inspect · Read-only",
        "search",
        "inspect",
        "row",
        mode === "inspect",
      );
    if (supportsReview())
      list += button(
        "mode",
        "Review changes · Read-only",
        "git",
        "review",
        "row",
        mode === "review",
      );
  }
  if (p.kind === "session") {
    list +=
      button(
        "mode",
        "Request a run",
        "inbox",
        "request",
        "row",
        mode === "request" && !planningDraft(),
      ) +
      button(
        "mode",
        "Request inspection",
        "search",
        "request_inspect",
        "row",
        mode === "request_inspect",
      ) +
      button(
        "mode",
        "Request a plan",
        "list",
        "request-plan",
        "row",
        mode === "request" && planningDraft(),
      );
  }
  const active = changedQueueDestination();
  if (active)
    return dialog(
      "Compose",
      "<p>The running agent uses different settings. Review this destination before queuing your draft.</p>" +
        '<pre class="review" tabindex="0">' +
        esc(destinationText(active)) +
        '</pre><div class="menu">' +
        list +
        "</div>",
    );
  list += '<p class="dim">' + esc(audienceHint(p)) + "</p>";
  if (!touch.matches)
    list += '<p class="dim">Enter sends. Shift+Enter inserts a line break.</p>';
  if (canRun && promptMode() && !p.running) {
    const target = destination(state, overrides);
    list +=
      "<hr>" +
      button("model", "Model · " + (target.model || "Choose model")) +
      button("thinking", "Thinking · " + thinkingSummary(target)) +
      state.actions
        .filter((a) => a.op === "compose" && !state.status)
        .map((a) => button("agent-action", a.label, "list", JSON.stringify(a)))
        .join("") +
      '<p class="dim">Project folder · ' +
      esc(state.folder || "Unavailable") +
      "</p>";
  }
  const displayed = JSON.stringify(destination(state, overrides));
  chooseFrom(
    trigger,
    "Audience",
    list,
    () =>
      item()?.id === p.id &&
      item().role === p.role &&
      item().running === p.running &&
      state.live.turn === turn &&
      worker(item()) === canRun &&
      JSON.stringify(destination(state, overrides)) === displayed,
  );
}
function limitSummary(limits) {
  return [
    quantity(limits.requests, "request"),
    quantity(limits.minutes, "active minute"),
    limits.tokens ? quantity(limits.tokens, "token") : "No token threshold",
  ].join(" · ");
}

function usageNote() {
  const u = state.usage;
  if (!u?.contextWindow && !u?.run && !state.limits)
    return '<p class="dim">No context estimate available.</p>';
  function counts(label, report) {
    const n = report.requests;
    const parts = [label];
    if (n) parts.push(quantity(n, "request"));
    for (const [field, name] of [
      ["input", "input"],
      ["output", "output"],
      ["cached", "cached"],
      ["creation", "cache creation"],
    ]) {
      const value = report[field + "Tokens"];
      const reported = n
        ? report[field + "Reports"]
        : report[field + "Known"] || value > 0;
      if (reported) {
        const observed =
          n && reported < n
            ? " (" +
              reported.toLocaleString() +
              "/" +
              n.toLocaleString() +
              " reported)"
            : "";
        parts.push(quantity(value, name + " token") + observed);
      } else if (field === "input" || field === "output") {
        parts.push("unknown " + name + " tokens");
      }
    }
    return parts.join(" · ");
  }
  const lines = [];
  if (state.limits)
    lines.push("Current limits · " + limitSummary(state.limits));
  if (u.run) {
    const { limits, elapsedMs, reason } = u.run;
    const attempts = (u.turn?.requests || 0) + (u.jev?.requests || 0);
    lines.push(
      "Run · " +
        attempts +
        " of " +
        quantity(limits.requests, "request") +
        " · " +
        quantity(Math.floor(elapsedMs / 1000), "active second") +
        " of " +
        quantity(limits.minutes, "minute") +
        (limits.tokens
          ? " · " + quantity(limits.tokens, "token") + " threshold"
          : ""),
    );
    if (reason) lines.push(reason);
  }
  if (u.contextWindow) lines.push(counts("Last request", u));
  if (worker(item()) && u.jev?.requests)
    lines.push(counts("Jev · Advisory", u.jev));
  if (u.turn?.requests) lines.push(counts("Turn", u.turn));
  if (u.session?.requests) lines.push(counts("Session", u.session));
  const budget = [
    "Estimated input",
    u.estimatedInput == null ? "unknown" : quantity(u.estimatedInput, "token"),
    u.contextWindow
      ? "Context window " + quantity(u.contextWindow, "token")
      : "Context window unknown",
    "Output limit " +
      (u.outputLimit ? quantity(u.outputLimit, "token") : "unknown"),
  ];
  if (u.omitted) budget.push(quantity(u.omitted, "older message") + " omitted");
  if (u.shortened)
    budget.push(quantity(u.shortened, "tool result") + " shortened");
  if (u.contextWindow || u.estimatedInput) lines.push(budget.join(" · "));
  return (
    lines.map((line) => '<p class="dim usage">' + esc(line) + "</p>").join("") +
    (shortenedContext(u)
      ? button("context", "Context shortened", "list", "", "row")
      : "")
  );
}
// Servers without this record still report the counts.
const shortenedContext = (u) =>
  !!(u?.omitted || u?.shortened || u?.recall?.sources?.length);
const sourceKinds = {
  task: "Task as first requested",
  plan: "Approved plan",
  correction: "Correction",
  constraint: "Instruction",
  check: "Failed check",
  interrupted: "Interrupted work",
};
const sourceStates = {
  included: "Included for the model",
  omitted: "Did not fit",
  unavailable: "No longer stored",
  excluded: "Left out after an access change",
};
function showContext() {
  const u = state.usage;
  if (!shortenedContext(u)) return;
  const recall = u.recall || {};
  const sources = recall.sources || [];
  const counts = [];
  if (u.omitted) counts.push(quantity(u.omitted, "older message") + " omitted");
  if (u.shortened)
    counts.push(quantity(u.shortened, "tool result") + " shortened");
  const notes = [
    (counts.length ? counts.join(" and ") + " in the last request. " : "") +
      "The conversation here is unchanged.",
  ];
  if (recall.unclear)
    notes.push(
      "The start of this task is unclear, so some earlier instructions may not have been carried over.",
    );
  if (recall.dropped)
    notes.push(
      quantity(recall.dropped, "earlier instruction") + " no longer tracked.",
    );
  if (recall.tokens)
    notes.push(
      "Earlier messages quoted for the model · about " +
        quantity(recall.tokens, "token"),
    );
  const canQuote = item()?.role >= 2 && !$("#composer").hidden;
  const rows = sources.map((source) => {
    // Event zero means that no message records this source.
    const e = source.event && state.events.find((e) => e.id === source.event);
    const preview = e
      ? Array.from(e.text.slice(0, 400).trim().replace(/\s+/g, " "))
      : [];
    return (
      '<div role="listitem" class="contextSource"><strong>' +
      esc(sourceKinds[source.kind] || "Earlier message") +
      '</strong><span class="dim">' +
      esc(sourceStates[source.state] || "Not included") +
      "</span>" +
      (e
        ? "<span>" +
          esc(
            (e.name ? e.name + " · " : "") +
              preview.slice(0, 160).join("") +
              (preview.length > 160 ? "…" : ""),
          ) +
          '</span><div class="line">' +
          button("context-open", "Open message", "", e.id) +
          (canQuote && source.state !== "excluded"
            ? button("context-quote", "Quote in draft", "", e.id)
            : "") +
          "</div>"
        : source.event
          ? "<span>Original message unavailable.</span>"
          : "<span>No message records this.</span>") +
      "</div>"
    );
  });
  dialog(
    "Context shortened",
    notes.map((note) => "<p>" + esc(note) + "</p>").join("") +
      (rows.length
        ? '<div id="contextSources" role="list" aria-label="Earlier messages">' +
          rows.join("") +
          "</div>"
        : ""),
  );
  modal.dataset.context = selected;
}
// Resolve against the current snapshot. The dialog can outlive a message
// or the reader's access to it.
function contextEvent(trigger, id) {
  if (
    !modal.open ||
    !modal.contains(trigger) ||
    Number(modal.dataset.context) !== selected ||
    !state.usage?.contextWindow
  )
    return;
  const e = state.events.find((e) => e.id === id);
  if (!e) {
    const status = $("#modalError");
    status.textContent = "This message is no longer available.";
    status.hidden = false;
  }
  return e;
}
function quoteText(e) {
  const when = new Date(e.time).toLocaleString();
  return (
    "Quoted from " +
    (e.name || "Bloodwaffle") +
    " · message " +
    e.id +
    " · " +
    when +
    "\n" +
    e.text
      .split(/\r\n|\r|\n/)
      .map((line) => "> " + line)
      .join("\n") +
    "\n\n"
  );
}
function catalogue() {
  const groups = new Map();
  for (const name of state.models) {
    const provider = name.split("/")[0];
    if (!groups.has(provider)) groups.set(provider, []);
    groups
      .get(provider)
      .push(button("pick-model", name, "", name, "row", name === model));
  }
  const search =
    state.models.length > 8
      ? '<input type="search" aria-label="Search models" placeholder="Search models" autocomplete="off"><p role="status" hidden>No matching models</p>'
      : "";
  const choices = [...groups]
    .map(
      ([provider, options]) =>
        '<p class="providerName">' + esc(provider) + "</p>" + options.join(""),
    )
    .join("");
  return search + choices;
}
function filterModels(e) {
  const term = e.target.value.trim().toLowerCase();
  const rows = [...chooser.querySelectorAll('[data-act="pick-model"]')];
  for (const row of rows)
    row.hidden = !row.textContent.toLowerCase().includes(term);
  for (const heading of chooser.querySelectorAll(".providerName")) {
    let row = heading.nextElementSibling;
    while (row?.matches('[data-act="pick-model"][hidden]'))
      row = row.nextElementSibling;
    heading.hidden = !row?.matches('[data-act="pick-model"]');
  }
  chooser.querySelector('[role="status"]').hidden = rows.some(
    (row) => !row.hidden,
  );
  placeChooser();
}
async function models(trigger) {
  const id = selected;
  const title = "Choose a model";
  const valid = () =>
    selected === id && worker(item()) && !item().running && promptMode();
  const compact = !!trigger.closest("#audience");
  const loading = chooseFrom(
    trigger,
    title,
    '<p role="status">Reading configured models…</p>',
    valid,
    true,
  );
  if (!loading) return;
  loading.loading = true;
  try {
    await api("models");
    await refresh(true);
  } catch (error) {
    if (choiceMenu === loading) closeChooser();
    throw error;
  }
  if (choiceMenu !== loading) return;
  trigger =
    state.models.length && (compact || !$("#where").getClientRects().length)
      ? $("#audience button")
      : $("#where [data-act=model]");
  if (!trigger) {
    closeChooser();
    if (!state.models.length)
      toast("No models available. You can still message your team.");
    return;
  }
  const catalog = state.modelCatalog;
  let list =
    '<p class="dim">' + esc(audienceHint(item())) + "</p>" + usageNote();
  if (state.models.length && !state.missingDefault)
    list += button("pick-model", "Default model", "", "", "row", !model);
  list += catalogue();
  if (state.models.length && state.modelError && owner())
    list += '<p class="error">' + esc(state.modelError) + "</p>";
  if (!state.models.length)
    list +=
      '<p class="dim">' +
      esc(
        owner()
          ? state.modelError || "Add a provider to run the agent."
          : "Ask the owner to connect a model. You can still message your team.",
      ) +
      "</p>";
  if (owner())
    list += "<hr>" + button("providers", "Model providers", "settings");
  const menu = chooseFrom(
    trigger,
    title,
    list,
    () => valid() && state.modelCatalog === catalog,
    true,
  );
  const search = chooser.querySelector("input");
  if (menu && search) {
    search.addEventListener("input", filterModels);
    search.focus();
  }
}
function chooseModel(value) {
  model = overrides.model = value;
  if (promptReview) {
    const choice = destination(state, overrides);
    promptReview.model = choice.model;
    if (overrides.thinking !== undefined)
      promptReview.thinking = choice.thinking;
  }
  modal.close();
  renderComposer(item());
  prompt.focus();
}
// Display only the server's scrubbed strings. A malformed or withheld
// preview must never fall back to raw arguments or a local file.
function toolPreview(d) {
  let args;
  try {
    args = JSON.parse(d.message);
  } catch {
    return null;
  }
  const text = (value) => typeof value === "string";
  if (!args || typeof args !== "object" || "withheld" in args) return null;
  if (d.title === "Allow bash?" && text(args.command) && args.command.trim()) {
    const blocks = [["Command", args.command]];
    if (args.timeout !== undefined) {
      if (!Number.isSafeInteger(args.timeout)) return null;
      blocks.push(["Timeout", args.timeout + " seconds"]);
    }
    return blocks;
  }
  if (!text(args.path) || !args.path) return null;
  const blocks = [["Path", args.path]];
  if (d.title === "Allow write?" && text(args.content))
    return [...blocks, ["File contents", args.content]];
  if (d.title !== "Allow edit?") return null;
  const edits = args.edits === undefined ? [args] : args.edits;
  if (!Array.isArray(edits) || !edits.length) return null;
  for (const [index, edit] of edits.entries()) {
    if (!text(edit?.oldText) || !text(edit?.newText)) return null;
    const label = "Replacement " + (index + 1);
    blocks.push(
      [label + " · Old text", edit.oldText],
      [label + " · New text", edit.newText],
    );
  }
  return blocks;
}
function showToolPreview(container, blocks) {
  if (!blocks) {
    container.textContent =
      "No safe preview is available. Decline this operation and ask for a new proposal.";
    return;
  }
  for (const [label, text] of blocks) {
    const title = document.createElement("strong");
    title.textContent = label + (text ? "" : " (empty)");
    const block = document.createElement("pre");
    block.className = "review";
    block.tabIndex = 0;
    block.setAttribute("role", "region");
    block.setAttribute("aria-label", label);
    if (!text) block.setAttribute("aria-description", "Empty");
    // Keep literal markup, CRLF and even a leading newline intact.
    block.textContent = text;
    container.append(title, block);
  }
}
function toolQuestion(d) {
  if (d.method === "select") return d.title;
  if (d.method === "disclosure") return d.title;
  return (
    {
      "Allow bash?": "Run this command?",
      "Allow write?": "Write this file?",
      "Allow edit?": "Apply this edit?",
    }[d.title] || "Review tool request"
  );
}
function remainingTime(deadline) {
  const left = Math.ceil((deadline - performance.now()) / 1000);
  return left > 0
    ? Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") + " left"
    : "Expired";
}
let decisionTimer;
function renderPendingReview(p) {
  const strip = $("#pendingReview");
  clearTimeout(decisionTimer);
  const focused = strip.contains(document.activeElement);
  let html = "";
  if (p?.kind === "session" && worker(p)) {
    const request = state.events.find(
      (e) => e.id === p.pendingEvent && e.kind === "request",
    );
    if (request) {
      const verb = /^\/plan(?:\s|$)/.test(request.text.trim())
        ? "a plan"
        : "a run";
      const more = p.pending > 1 ? " · " + p.pending + " requests" : "";
      html +=
        '<div class="line"><div class="summary"><strong>' +
        esc(request.name + " requested " + verb + more) +
        "</strong>" +
        ell(request.text) +
        "</div>" +
        button("approve", "Review request", "", request.id, "outline") +
        "</div>";
    }
    const grant = state.live.repeatGrant;
    if (grant && grant.deadline > performance.now()) {
      html +=
        '<div class="line"><div class="summary"><strong>' +
        esc(
          grant.reviewer +
            " · " +
            grant.remaining +
            " start" +
            (grant.remaining === 1 ? "" : "s") +
            " remaining",
        ) +
        '</strong><span class="approvalTime repeatTime" role="timer"></span>' +
        ell(grant.preview.split("\n")[0]) +
        "</div>" +
        button(
          "revoke-repeat",
          "Revoke",
          "",
          turnControl(p.id, grant.id),
          "outline",
        ) +
        "</div>";
    }
    if (waitingTool(p)) {
      const d = state.live.dialogs[0];
      const target =
        d.method === "select"
          ? d.recipient
          : d.method === "disclosure"
            ? d.reason
            : toolPreview(d)?.[0][1] || "Preview unavailable";
      html +=
        '<div class="line"><div class="summary"><strong>' +
        esc(toolQuestion(d)) +
        '</strong><span class="approvalTime" role="timer"></span>' +
        ell(target) +
        (d.reason ? ell(d.reason) : "") +
        "</div>" +
        button(
          "agent-dialog",
          "Review",
          "",
          turnControl(p.id, d.id),
          "outline",
        ) +
        "</div>";
    }
  }
  strip.hidden = !html;
  setHTML(strip, html);
  for (const control of strip.querySelectorAll("button")) {
    const summary = control.previousElementSibling;
    summary.id = "pending-" + control.dataset.act;
    control.setAttribute("aria-describedby", summary.id);
  }
  if (focused && !strip.contains(document.activeElement))
    prompt.focus({ preventScroll: true });
  const timers = strip.querySelectorAll(".approvalTime");
  if (!timers.length) return;
  function tick() {
    const now = performance.now();
    let wait = 1000;
    for (const timer of timers) {
      const deadline = timer.classList.contains("repeatTime")
        ? state.live.repeatGrant?.deadline
        : state.live.approvalDeadline;
      if (!deadline || deadline <= now) return render();
      timer.textContent = remainingTime(deadline);
      wait = Math.min(wait, deadline - now);
    }
    decisionTimer = setTimeout(tick, wait);
  }
  tick();
}
function decisionDialog(title, evidence, actions) {
  dialog(
    title,
    '<div class="decisionEvidence">' +
      evidence +
      '</div><div class="line decisionActions">' +
      button("close", "Review later", "", "", "") +
      actions +
      "</div>",
    null,
    true,
  );
  modal.classList.add("decisionReview");
  focusHeading($("#dialogTitle"));
  return $("#dialogForm");
}
// A document editor and the project panel must stay mounted while a different
// session asks for approval. Read its decision without navigating or moving
// presence. Recheck that exact decision before submitting its turn token.
async function reviewInPlace(id) {
  const source = selected,
    form = modal.open && $("#dialogForm");
  const review = await api("state", { id, kind: "review" });
  if (
    source !== selected ||
    navigation ||
    (form ? !form.isConnected || !modal.open : modal.open)
  )
    return;
  if (
    review.instance !== instance ||
    review.selected !== id ||
    !review.live.dialogs.length
  )
    return toast("This approval is no longer active.");
  review.live.approvalDeadline = performance.now() + review.live.approvalMs;
  agentDialog(
    { id, token: review.live.turn, name: review.live.dialogs[0].id },
    review,
  );
}
function agentDialog(turn, review = null) {
  const credential = auth;
  const d = (review || state).live.dialogs.find((d) => d.id === turn.name);
  const folder = (review || state).folder;
  const matches = (entry) =>
    entry.id === turn.name &&
    entry.method === d.method &&
    entry.recipient === d.recipient &&
    JSON.stringify(entry.options) === JSON.stringify(d.options) &&
    entry.message === d.message &&
    entry.reason === d.reason &&
    entry.repeatCheck === d.repeatCheck &&
    entry.title === d.title;
  const current = () =>
    credential === auth &&
    !navigation &&
    (review
      ? review.instance === instance &&
        worker(row(turn.id)) &&
        row(turn.id).awaitingTool &&
        review.live.approvalDeadline > performance.now()
      : currentTurn(turn) &&
        waitingTool(item()) &&
        state.folder === folder &&
        state.live.dialogs.some(matches));
  if (!d || !turn.token || !current()) return;
  const disclosure = d.method === "disclosure";
  const confirm = d.method === "confirm";
  const question = d.method === "select";
  const typed = !disclosure && state.capabilities?.includes("decisions");
  if (!confirm && !question && !disclosure) return;
  const control =
    (question
      ? '<label>Choose an option<select name="choice"><option value="">Choose…</option>' +
        d.options.map((o) => opt(o, o, null)).join("") +
        "</select></label>"
      : "") +
    (typed
      ? "<label>" +
        (question ? "Or enter your own answer" : "Reason for declining") +
        ' (optional)<textarea name="text" rows="2"></textarea></label>'
      : "");
  const preview = disclosure
    ? [["Exact outbound JSON", d.message]]
    : confirm
      ? toolPreview(d)
      : [];
  const repeat = confirm && preview && d.repeatCheck;
  const key = JSON.stringify([turn.id, turn.token, turn.name]);
  // Escape can dismiss the review while its response is still in flight.
  if (pendingApprovals.has(key)) return toast("Updating approvals…");
  const form = decisionDialog(
    confirm ? toolQuestion(d) : d.title || "Approval required",
    '<p class="approvalTime" role="timer"></p>' +
      '<p class="dim">' +
      esc(
        row(turn.id).name +
          " · " +
          folder +
          (d.recipient ? " · " + d.recipient : ""),
      ) +
      "</p>" +
      (d.reason ? "<p>" + esc(d.reason) + "</p>" : "") +
      '<div class="toolPreview"></div>' +
      (repeat ? '<p class="review">' + esc(repeat) + "</p>" : "") +
      control,
    button(
      "agent-dialog-cancel",
      disclosure ? "Cancel" : question ? "Skip" : "Decline",
      "",
      "",
      question ? "outline" : "outline danger",
    ) +
      (repeat
        ? button(
            "agent-dialog-repeat",
            "Allow up to 3 starts",
            "",
            "",
            "outline",
          )
        : "") +
      (preview
        ? button(
            "agent-dialog-accept",
            disclosure ? "Send once" : confirm ? "Allow once" : "Answer",
            "",
            "",
            "allow",
          )
        : ""),
  );
  modal.classList.add("toolDecision");
  approvalIsCurrent = () => form.inert || current();
  if (confirm || disclosure)
    showToolPreview(form.querySelector(".toolPreview"), preview);
  const choice = form.elements.namedItem("choice");
  const field = form.elements.namedItem("text");
  const accept = form.querySelector("[data-act=agent-dialog-accept]");
  const decline = form.querySelector("[data-act=agent-dialog-cancel]");
  if (field) {
    const draft = decisionDrafts.get(turn.id);
    if (draft?.key === key) {
      field.value = draft.text;
      if (choice) choice.value = draft.choice;
    }
    const update = (event) => {
      if (choice && event?.target === choice && choice.value) field.value = "";
      if (choice && event?.target === field && field.value) choice.value = "";
      const long = new TextEncoder().encode(field.value).length > 1024;
      field.setCustomValidity(long ? "Enter up to 1 KiB of text." : "");
      if (question)
        accept.disabled = long || !(choice.value || field.value.trim());
      else decline.disabled = long;
      decisionDrafts.set(turn.id, {
        ...turn,
        key,
        text: field.value,
        choice: choice?.value,
      });
    };
    form.oninput = update;
    update();
  }
  function showTime() {
    if (!form.isConnected || !modal.open) return;
    const timer = form.querySelector(".approvalTime");
    if (!current()) {
      if (!form.inert) {
        modal.close();
        toast("This approval is no longer active. Review the current turn.");
      }
      return;
    }
    const deadline = (review || state).live.approvalDeadline;
    if (!deadline) return;
    timer.textContent = remainingTime(deadline);
    setTimeout(showTime, Math.min(1000, deadline - performance.now()));
  }
  showTime();
  decline.onclick = (e) => {
    e.stopPropagation();
    run(() =>
      respond(
        false,
        question ? "skip" : typed ? "decline" : undefined,
        question ? "" : field?.value,
      ),
    );
  };
  if (preview)
    accept.onclick = (e) => {
      e.stopPropagation();
      run(() =>
        question
          ? respond(
              false,
              choice.value ? "answer" : "custom",
              choice.value || field.value,
            )
          : respond(true),
      );
    };
  if (repeat)
    form.querySelector("[data-act=agent-dialog-repeat]").onclick = (e) => {
      e.stopPropagation();
      run(() => respond(true, "repeat"));
    };
  async function respond(flag, kind, text = "") {
    if (form.inert || !form.isConnected || !modal.open || credential !== auth)
      return;
    form.inert = true;
    pendingApprovals.add(key);
    try {
      const checked =
        review && (await api("state", { id: turn.id, kind: "review" }));
      if (!form.isConnected || !modal.open || credential !== auth) return;
      if (
        !current() ||
        (review &&
          (checked.instance !== review.instance ||
            checked.selected !== turn.id ||
            checked.folder !== review.folder ||
            checked.live.turn !== turn.token ||
            !checked.live.approvalMs ||
            !checked.live.dialogs.some(matches)))
      ) {
        modal.close();
        return toast(
          "This approval is no longer active. Review the current turn.",
        );
      }
      const decision = turnRequest("dialog", {
        id: turn.id,
        turn: turn.token,
        name: turn.name,
        kind,
        flag,
        text: disclosure && flag ? d.message : text,
      });
      if (disclosure) decision.kind = flag ? "send-once" : "cancel";
      await execute(decision);
      decisionDrafts.delete(turn.id);
      // Keep the form inert and the old approval behind the modal until
      // the session exposes the next decision, even if its title is identical.
      await refresh(true);
    } finally {
      pendingApprovals.delete(key);
      if (form.isConnected) modal.close();
    }
  }
}

const terminals = new Map();
let shell,
  folderRoot = "";
const syncPanel = setupPanes(app, readLocal, writeLocal);

// Keep the room in the URL. The opaque history handle resolves only during
// this login in this tab, and only to a freshly authorised review root.
const reviews = new Map();
let planView,
  activeReview,
  restoringReview,
  traversal = 0;
function planDocument() {
  const action = state.actions.find(
    (a) => a.op === "open" && row(a.id)?.kind === "document",
  );
  return action && row(action.id);
}
function rememberReview(kind) {
  const current = reviews.get(history.state?.review);
  const replace = current?.id === selected;
  const key = replace ? history.state.review : crypto.randomUUID();
  activeReview = {
    id: selected,
    instance,
    folder: reviewFolder,
    kind,
    document: kind === "plan" ? planDocument()?.id : null,
  };
  reviews.set(key, activeReview);
  if (reviews.size > 80) reviews.delete(reviews.keys().next().value);
  if (!replace) history.pushState({ review: key }, "", routeUrl());
}
function dismissPanel() {
  if (activeReview && activeReview === reviews.get(history.state?.review))
    history.back();
  else closePanel();
}
async function revisit() {
  const visit = ++traversal;
  const key = history.state?.review;
  const target = reviews.get(key);
  const same =
    auth && !app.hidden && !navigation && location.hash === "#" + selected;
  if (same && (key || activeReview || restoringReview) && !widgetDraft) {
    if (!(await leaveSettings())) return;
    // The dirty editor and conversation stay mounted across a pane change.
    setDrawer(false);
    modal.close();
    closePanel(true);
    if (!key) return;
    restoringReview = visit;
    try {
      await refresh(true);
    } finally {
      if (restoringReview === visit) restoringReview = undefined;
    }
    if (visit !== traversal || history.state?.review !== key || navigation)
      return;
  } else {
    if (
      !(await boot()) ||
      !key ||
      visit !== traversal ||
      navigation ||
      !auth ||
      app.hidden
    )
      return;
  }
  if (
    !target ||
    reviews.get(key) !== target ||
    selected !== target.id ||
    instance !== target.instance ||
    state.folder !== target.folder ||
    !worker(item()) ||
    (target.kind === "plan" && target.document !== planDocument()?.id)
  ) {
    history.replaceState(null, "", routeUrl());
    toast(
      "Review unavailable. Check the current space and reopen review.",
      true,
    );
    return;
  }
  history.replaceState({ review: key }, "", routeUrl());
  reviewFolder = state.folder;
  if (target.kind === "files") await files();
  else if (target.kind === "changes") await changes();
  else if (target.kind === "plan") await showPlan();
}
const { capture: readingAnchor, restore: restoreReading } = reader;
const terminalUI = terminalDock(readLocal, writeLocal);
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const control = (name) => $("#terminalDock [data-act=term-" + name + "]");
const terminalBody = $("#terminalBody");
function terminalStatus(s) {
  if (s !== shell) return;
  const status = s.closing ? "Ending…" : s.status;
  if ($("#terminalStatus").textContent !== status)
    $("#terminalStatus").textContent = status;
  const notice = $("#terminalNotice");
  notice.hidden = !s.notice;
  if (notice.textContent !== s.notice) notice.textContent = s.notice;
  control("end").hidden = s.ended;
  control("end").disabled = s.closing || !s.token;
  control("restart").hidden = !s.ended;
  control("reader").setAttribute("aria-pressed", String(s.reader));
  control("reset").textContent = s.size;
  control("smaller").disabled = s.size <= 10;
  control("larger").disabled = s.size >= 26;
}
function refit(s) {
  if (!s?.term || s !== shell) return;
  cancelAnimationFrame(s.frame);
  s.frame = requestAnimationFrame(() => {
    if (s === shell && s.el.clientWidth && s.el.clientHeight) s.fit.fit();
  });
}
function applyTerminalTheme() {
  if (!shell?.term) return;
  shell.term.options.theme = terminalColors();
  shell.term.options.cursorBlink = !motion.matches;
  refit(shell);
}
new MutationObserver(applyTerminalTheme).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme"],
});
motion.addEventListener("change", applyTerminalTheme);
function showTerminal(s) {
  const anchor = readingAnchor();
  shell = s;
  $("#terminalFolder").textContent = s.folder;
  $("#terminalFolder").title = s.folder;
  terminalBody.replaceChildren(s.el);
  terminalStatus(s);
  terminalUI.show(true);
  renderBar(item());
  restoreReading(anchor);
  if (!s.term) return control("hide").focus();
  s.resize.observe(s.el);
  applyTerminalTheme();
  s.fit.fit();
  if (s.ended) control("restart").focus();
  else s.term.focus();
  s.wake();
}
function hideTerminal(focus = true) {
  if (!shell) return;
  const anchor = readingAnchor();
  shell.resize?.disconnect();
  shell = null;
  terminalUI.show(false);
  terminalBody.replaceChildren();
  $("#terminalFolder").textContent =
    $("#terminalFolder").title =
    $("#terminalNotice").textContent =
      "";
  if (state) renderBar(item());
  restoreReading(anchor);
  if (focus) {
    const trigger = $('#bar [data-act="terminal"]');
    (trigger?.getClientRects().length
      ? trigger
      : $("#bar .item-options") || $("#currentPlace")
    )?.focus({ preventScroll: true });
  }
}
function disposeTerminal(session) {
  if (terminals.get(session.id) !== session) return;
  terminals.delete(session.id);
  if (shell === session) hideTerminal(false);
  session.cancel?.();
  cancelAnimationFrame(session.frame);
  session.resize?.disconnect();
  session.term?.dispose();
}
async function endTerminal() {
  const session = shell;
  if (!session?.token || session.closing || session.ended) return;
  // WebKit can leave the body focused after a pointer click.
  const origin = control("end");
  origin.focus({ preventScroll: true });
  const warning =
    "Ending this shell stops its running jobs and discards pending input. Hide it to return later while the session is still available.";
  if (
    !(await ask(
      "End shell?",
      session.folder + "\n\n" + warning,
      "End shell",
      warning,
    ))
  ) {
    // The dialog dispatches close asynchronously. Respect a newer focus
    // choice, especially when the next key is meant for a dock control.
    if (
      shell === session &&
      !session.ended &&
      !modal.open &&
      document.activeElement === origin
    )
      session.term.focus();
    return;
  }
  if (session !== shell || session.ended || session.closing) return;
  session.closing = true;
  terminalStatus(session);
  session.cancel();
  // Let the current packet finish before closing the server handle.
  await session.pending?.catch(() => {});
  if (terminals.get(session.id) !== session) return;
  if (!session.ended) {
    try {
      await api("term-close", { id: session.id, token: session.token });
    } catch (e) {
      if (e.status !== 404) {
        session.closing = false;
        session.notice = "Could not end shell. " + e.message;
        terminalStatus(session);
        session.wake();
        throw e;
      }
    }
  }
  if (shell === session) hideTerminal();
  disposeTerminal(session);
}
function closePanel(transition = false) {
  if (!panel) return;
  planView = null;
  const anchor = readingAnchor();
  const restore = panel === "plan" ? "show-plan" : "files";
  const returnFocus = $("#panel").contains(document.activeElement);
  if (!transition && activeReview && history.state?.review)
    history.replaceState(null, "", routeUrl());
  activeReview = null;
  if (!transition) reviewFolder = "";
  filesView = updateReference = null;
  if (!transition || reviewFolder !== state?.folder) knownChanges.clear();
  panel = "";
  folderRoot = reviewPath = reviewCommit = "";
  $("#panel").hidden = true;
  syncPanel();
  restoreReading(anchor);
  $("#panel").replaceChildren();
  if (state) renderBar(item());
  if (returnFocus) {
    const trigger =
      restore === "show-plan"
        ? $('#contextActions [data-act="show-plan"]')
        : $('#bar [data-act="' + restore + '"]');
    (trigger?.getClientRects().length
      ? trigger
      : $("#bar .item-options") || $("#currentPlace")
    )?.focus({ preventScroll: true });
  }
}
function panelBase(kind, title, back = false) {
  const anchor = readingAnchor();
  rememberReview(kind);
  panel = kind;
  renderBar(item());
  $("#panel").hidden = false;
  const filesTab = kind === "files";
  const pane =
    kind === "changes"
      ? "Changes"
      : kind === "plan"
        ? "Plan"
        : filesTab
          ? "Files"
          : "Terminal";
  const destinations = [
    ["files", "browse", "Browse files"],
    ["changes", "changes", "Changes"],
    ...(planDocument() ? [["plan", "show-plan", "Plan"]] : []),
  ];
  $("#panel").setAttribute("aria-label", pane);
  $("#panel").innerHTML =
    '<nav class="destinations" aria-label="Review">' +
    destinations
      .map(
        ([name, act, label]) =>
          '<button data-act="' +
          act +
          '"' +
          (kind === name ? ' aria-current="true"' : "") +
          ">" +
          label +
          "</button>",
      )
      .join("") +
    "</nav>" +
    '<div class="panelbar line">' +
    (back ? ib(filesTab ? "parent" : "review-back", "Back", "back") : "") +
    icon(
      filesTab
        ? "file"
        : kind === "changes"
          ? "git"
          : kind === "plan"
            ? "list"
            : "terminal",
    ) +
    '<strong class="ellipsis" title="' +
    esc(title) +
    '">' +
    esc(title) +
    '</strong><span class="end"></span>' +
    ib("reload-panel", "Refresh", "refresh") +
    ib("panel-close", "Close panel", "close") +
    '</div><div id="panelbody" tabindex="-1"></div>';
  syncPanel();
  restoreReading(anchor);
  $("#panel [data-act=panel-close]").focus();
  return $("#panelbody");
}
// Plan documents can have their own settings. The implementation always
// runs in the parent session, independent of any unsent composer override.
function planContext() {
  const session = item();
  const plan = planDocument();
  if (!worker(session) || !plan) return;
  return JSON.stringify([
    instance,
    session.id,
    session.name,
    session.running,
    plan.id,
    plan.version,
    plan.role,
    destination(state),
  ]);
}
async function showPlan() {
  const plan = planDocument();
  if (!plan || !worker(item())) return;
  if (!activeReview) reviewFolder = state.folder;
  const context = planContext();
  closePanel(true);
  const el = panelBase("plan", "Plan · v" + plan.version);
  el.textContent = "Reading plan…";
  try {
    const snapshot = await api("state", { id: plan.id, kind: "review" });
    if (!el.isConnected) return;
    const doc = snapshot.rows.find((r) => r.id === plan.id);
    if (
      snapshot.selected !== plan.id ||
      snapshot.instance !== instance ||
      doc?.parent !== selected ||
      doc.version !== plan.version ||
      context !== planContext()
    ) {
      el.textContent =
        "This plan changed. Refresh to see the current revision.";
      return;
    }
    const approve = snapshot.actions.find(
      (a) =>
        a.op === "approve-plan" &&
        a.id === selected &&
        a.subject === plan.id &&
        a.version === plan.version,
    );
    const revise = state.actions.find(
      (a) =>
        a.op === "compose" &&
        a.subject === plan.id &&
        a.version === plan.version,
    );
    const exit = state.actions.find((a) => a.op === "cancel-plan");
    let stale = false;
    const view = (planView = {
      snapshot,
      current: () =>
        !stale &&
        view === planView &&
        el.isConnected &&
        context === planContext(),
      invalidate() {
        if (stale || !el.isConnected) return;
        stale = true;
        const status = el.querySelector(".planStatus");
        status.textContent =
          "The plan or its destination changed. Refresh to review the current revision.";
        status.classList.add("stale");
        for (const control of el.querySelectorAll(
          ".planActions button,.planSources select",
        ))
          control.disabled = true;
      },
    });
    if (restored?.plan)
      restored.viewed = { id: plan.id, version: plan.version };
    el.innerHTML =
      '<div class="planStatus" role="status">' +
      esc(snapshot.status || state.status) +
      "</div>" +
      '<div class="line planActions">' +
      (approve
        ? button("review-plan", "Review v" + plan.version, "", "", "outline")
        : "") +
      (revise ? actionButton(revise) : "") +
      '</div><div class="planSources"></div>' +
      '<article class="prose">' +
      markdown(snapshot.html, snapshot.text) +
      "</article>" +
      '<div class="line planLinks">' +
      button("open", "Open plan document", "file", plan.id, "outline small") +
      (exit ? actionButton(exit) : "") +
      "</div>";
    const review = el.querySelector('[data-act="review-plan"]');
    if (review)
      review.onclick = (event) => {
        event.stopPropagation();
        if (view.current() && !navigation) {
          review.focus({ preventScroll: true });
          reviewApproval(approve, null, view);
        }
      };
    planSources(
      el.querySelector(".planSources"),
      plan,
      snapshot.text,
      (version) => api("history", { id: plan.id, version }),
      view.current,
    );
  } catch (error) {
    await panelError(el, error);
  }
}
async function panelError(el, error) {
  if (!el.isConnected) return;
  if (error.status !== 409) {
    el.textContent = error.message;
    return;
  }
  const id = selected,
    credential = auth;
  closePanel();
  try {
    await refresh(true);
  } catch (e) {
    return showError(e);
  }
  if (id === selected && credential === auth) toast(error.message);
}
const knownChanges = new Map();
let filesView,
  updateReference,
  reviewFolder = "",
  reviewCommit = "",
  reviewPath = "";
async function changes(commit = "", path = "") {
  const id = selected,
    folder = reviewFolder,
    run = state.lastRun;
  closePanel(true);
  reviewCommit = commit;
  reviewPath = path;
  const el = panelBase(
    "changes",
    path || (commit ? commit.slice(0, 8) : "Changes"),
    !!(commit || path),
  );
  el.innerHTML = '<p class="blank">Reading repository…</p>';
  try {
    const current = () => el.isConnected && selected === id && worker(item());
    async function read(after = 0, cursor = "") {
      let r = await api("changes", {
        id,
        folder,
        name: commit,
        text: path,
        after,
        cursor,
      });
      while (r.pending) {
        await new Promise((resolve) => {
          if (!document.hidden) return setTimeout(resolve, 65);
          const wake = () => {
            clearTimeout(timer);
            document.removeEventListener("visibilitychange", wake);
            resolve();
          };
          const timer = setTimeout(wake, 1000);
          document.addEventListener("visibilitychange", wake);
        });
        if (!current()) {
          await api("changes", { id, token: r.pending, kind: "cancel" }).catch(
            () => {},
          );
          return null;
        }
        r = await api("changes", { id, token: r.pending });
      }
      if (current() && folder !== state.folder)
        throw Object.assign(
          new Error("The project folder changed. Reopen review."),
          { status: 409 },
        );
      return current() ? r : null;
    }
    const r = await read();
    if (!r) return;
    if (!commit) {
      knownChanges.clear();
      for (const f of r.files) knownChanges.set(f.path, gitStatus(f.status));
    }
    const comparison = commit
      ? "Commit " + commit.slice(0, 8)
      : "Working tree vs. HEAD";
    if (path) {
      const canInsert = () =>
        current() &&
        folder === state.folder &&
        connected &&
        !navigation &&
        !busy &&
        !pendingSends.has(selected) &&
        !$("#composer").hidden &&
        !item().running &&
        promptMode() &&
        !modeTurn;
      updateReference = patchReview(el, r, {
        read,
        path,
        comparison,
        canInsert,
        copy,
        async insert(reference) {
          try {
            await refresh(true);
            if (!canInsert())
              return toast(
                "Check the project and audience before inserting a reference.",
                true,
              );
            const suffix =
              (prompt.value && !prompt.value.endsWith("\n") ? "\n" : "") +
              reference;
            prompt.setRangeText(
              suffix,
              prompt.value.length,
              prompt.value.length,
              "end",
            );
            prompt.dispatchEvent(new Event("input", { bubbles: true }));
            toast("Reference added to the draft.");
          } catch (e) {
            showError(e);
          }
        },
      });
      return;
    }
    const title = commit ? r.history.at(-1).subject : "Current project changes";
    const recorded =
      !commit && run?.folder === folder
        ? "<div data-run-files><strong>Last run · direct writes and edits</strong>" +
          (run.paths.length
            ? "<ul>" +
              run.paths
                .map((path) => "<li><code>" + esc(path) + "</code></li>")
                .join("") +
              "</ul>"
            : "<p>None recorded.</p>") +
          (run.partial
            ? "<p>The list is incomplete. Shell activity and some paths may be missing.</p>"
            : "") +
          "</div>"
        : "";
    const clean =
      !commit &&
      r.statusComplete === true &&
      !r.truncated &&
      !r.historyIncomplete &&
      !r.patchTruncated &&
      !r.warning &&
      !r.repository?.partial &&
      !r.repository?.operation;
    el.innerHTML =
      "<h3>" +
      esc(title) +
      '</h3><p class="dim comparison">' +
      esc(comparison) +
      "</p>" +
      (commit
        ? ""
        : '<p class="dim checkoutNote">This checkout can include earlier work and edits by others, even in files the agent touched.</p>' +
          recorded) +
      (r.files
        .map(
          (f) =>
            '<button class="row" data-act="patch" data-id="' +
            esc(f.path) +
            '">' +
            ell(f.path) +
            "<small>" +
            esc(gitStatus(f.status)) +
            "</small>" +
            "</button>",
        )
        .join("") ||
        (commit
          ? '<p class="blank">No changes</p>'
          : clean
            ? '<div class="blank"><div class="scene" aria-hidden="true"></div><h3>No changes</h3></div>'
            : '<p class="blank">Review incomplete</p>')) +
      (r.truncated
        ? '<p class="blank">Showing the first 2,000 paths.</p>'
        : "") +
      (r.historyIncomplete
        ? '<p class="blank">History is incomplete in this checkout. Only commits with available comparisons are shown.</p>'
        : "") +
      (commit || !r.history.length
        ? ""
        : "<h3>Recent commits</h3>" +
          r.history
            .map(
              (h) =>
                '<button class="row" data-act="commit" data-id="' +
                esc(h.oid) +
                '"><code>' +
                esc(h.oid.slice(0, 7)) +
                "</code>" +
                ell(h.subject) +
                "</button>",
            )
            .join(""));
  } catch (e) {
    if (e.status === 409 || !el.isConnected) return panelError(el, e);
    el.innerHTML =
      '<p class="error">Changes unavailable. Refresh to try again.</p><details><summary>Details</summary><pre>' +
      esc(e.message) +
      "</pre></details>";
  }
}
function files() {
  const id = selected;
  if (!activeReview) reviewFolder = state.folder;
  const folder = reviewFolder;
  closePanel(true);
  const el = panelBase("files", "Files", true);
  const back = $("#panel [data-act=parent]");
  back.hidden = true;
  filesView = fileTree(el, {
    root: folder.split("/").at(-1) || "Project",
    icon,
    back,
    upload: button("upload", "Upload here", "up", "", "outline"),
    statuses: knownChanges,
    async read(path) {
      try {
        const r = await api("files", { id, text: path, folder });
        if (!el.isConnected || id !== selected || !worker(item())) return;
        if (state.folder !== folder || (folderRoot && r.root !== folderRoot))
          throw Object.assign(
            new Error("The project folder changed. Reopen Files."),
            { status: 409 },
          );
        folderRoot = r.root;
        return r;
      } catch (e) {
        if (e.status === 409) return panelError(el, e);
        throw e;
      }
    },
    actions(preview, path, r) {
      const controls = document.createElement("div");
      controls.className = "file-actions";
      controls.innerHTML =
        button("download", "Download", "down", path, "outline") +
        (!$("#composer").hidden && !item()?.running && promptMode()
          ? button("attach-path", "Attach to prompt", "plus", path, "outline")
          : "");
      preview.append(controls);
      const attachButton = controls.querySelector('[data-act="attach-path"]');
      if (attachButton) {
        attachButton.dataset.size = r.size;
        if (!r.preview && r.size > textLimit) {
          attachButton.disabled = true;
          const note = document.createElement("p");
          note.setAttribute("role", "status");
          note.textContent = textLimitMessage;
          preview.append(note);
        }
      }
    },
  });
}
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement("script");
    el.src = src;
    el.onload = resolve;
    el.onerror = () => reject(new Error("Could not load " + src));
    document.head.append(el);
  });
}
async function terminal() {
  const id = selected,
    folder = state.folder,
    root = instance;
  const previous = terminals.get(id);
  if (previous && previous.folder === folder && previous.root === root) {
    showTerminal(previous);
    return;
  }
  if (previous) disposeTerminal(previous);
  const el = document.createElement("div");
  el.className = "shell";
  const s = {
    id,
    folder,
    root,
    el,
    size: 13,
    reader: readLocal("bloodwaffle.terminalReader") === "1",
    status: "Connecting…",
    notice: "",
    ended: false,
    closing: false,
    pending: null,
  };
  // Reserve the slot before loading the scripts. A hide and immediate return
  // during term-open must not create two processes.
  terminals.set(id, s);
  showTerminal(s);
  const current = () => terminals.get(id) === s;
  try {
    if (!window.Terminal) await loadScript("/xterm.js");
    if (!window.FitAddon) await loadScript("/fit.js");
    if (!current()) return;
    s.token = (await api("term-open", { id, folder, root })).token;
  } catch (e) {
    if (!current()) return;
    if (e.status === 409) {
      disposeTerminal(s);
      await refresh(true);
      if (id === selected) toast(e.message);
    } else {
      s.status = "Could not connect";
      s.ended = true;
      s.notice = e.message;
      terminalStatus(s);
    }
    return;
  }
  const token = s.token;
  if (!current()) {
    if (instance === root) await api("term-close", { id, token });
    return;
  }
  const term = (s.term = new window.Terminal({
    fontSize: s.size,
    fontFamily: "Menlo, monospace",
    cursorBlink: !motion.matches,
    theme: terminalColors(),
    screenReaderMode: s.reader,
  }));
  const fit = (s.fit = new window.FitAddon.FitAddon());
  term.loadAddon(fit);
  term.open(el);
  term.textarea.setAttribute("aria-label", "Terminal in " + folder);
  term.textarea.setAttribute("aria-describedby", "terminalHelp");
  term.attachCustomKeyEventHandler((e) => {
    if (e.key !== "F6" || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return true;
    if (e.type === "keydown") {
      if (e.isComposing || e.keyCode === 229 || e.repeat) return false;
      e.preventDefault();
      control("hide").focus();
    }
    return false;
  });
  s.resize = new ResizeObserver(() => refit(s));
  if (s === shell) {
    s.resize.observe(el);
    fit.fit();
    if (!modal.open && !document.hidden && !$("#terminalDock").hidden)
      term.focus();
  }
  let input = "",
    packet = null,
    serial = 0,
    delay = 0,
    timer;
  s.cancel = () => clearTimeout(timer);
  s.wake = () => {
    clearTimeout(timer);
    run(exchange);
  };
  function finish(status, notice) {
    s.status = status;
    s.notice = notice;
    s.ended = true;
    term.options.disableStdin = true;
    terminalStatus(s);
  }
  term.onData((d) => {
    if (s.ended || s.closing || s !== shell) return;
    if (input.length + d.length > 65536) {
      s.notice =
        "Terminal input is full. New input was discarded. Check the command before continuing.";
      terminalStatus(s);
      return;
    }
    input += d;
    if (delay) return;
    clearTimeout(timer);
    run(exchange);
  });
  async function exchange() {
    if (!current() || s.pending || s.ended || s.closing) return;
    try {
      if (!packet) {
        packet = {
          id,
          token,
          kind: s === shell && !document.hidden ? "" : "drain",
          serial: ++serial,
          text: input,
          subject: term.cols,
          version: term.rows,
        };
        input = "";
      }
      s.pending = api("term", packet);
      const r = await s.pending;
      if (!current()) return;
      delay = 0;
      if (r.ended) {
        finish(
          "Exited",
          "The process exited. Pending input may not have been delivered.",
        );
        return;
      }
      if (r.serial !== serial) {
        finish(
          "Disconnected",
          "Terminal response was out of order. Check for pending changes before restarting.",
        );
        return;
      }
      if (s.status !== "Connected") {
        s.status = "Connected";
        terminalStatus(s);
      }
      const busy = r.data || packet.text;
      packet = null;
      if (r.data)
        term.write(Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)));
      const foreground = s === shell && !document.hidden;
      timer = setTimeout(
        () => run(exchange),
        input ? 0 : busy ? 25 : foreground ? 140 : 1200,
      );
    } catch (e) {
      if (!current()) return;
      if (
        !e.status ||
        e.status === 408 ||
        e.status === 429 ||
        e.status >= 500
      ) {
        s.status = "Reconnecting…";
        terminalStatus(s);
        delay = Math.min(5000, delay ? delay * 2 : 250);
        timer = setTimeout(() => run(exchange), delay);
        return;
      }
      if (e.status === 401 || e.status === 403) {
        disposeTerminal(s);
        throw e;
      }
      finish(
        e.status === 404 ? "Expired" : "Disconnected",
        (e.status === 404 ? "This shell is no longer available." : e.message) +
          " Input delivery is uncertain. Check your work before restarting.",
      );
    } finally {
      s.pending = null;
    }
  }
  terminalStatus(s);
  await exchange();
}
function selectList(title, rows, action) {
  dialog(
    title,
    '<div class="menu">' +
      rows.map((r) => button(action, r.name, itemIcon(r), r.id)).join("") +
      "</div>",
  );
}
const placeActions = new Set([
  "open",
  "menu",
  "fold",
  "pin",
  "restore",
  "archive-item",
  "review-tool",
  "rename",
  "new-project",
  "new-chat",
  "new-doc",
  "new-widget",
  "widget-code",
  "versions",
  "defaults",
  "coding",
  "run-limits",
  "privacy",
  "share",
]);
async function act(key, value, size, trigger) {
  if (navigation) return;
  const id = Number(value),
    p = placeActions.has(key) ? row(id) : item();
  if (!p && placeActions.has(key))
    return toast("This item is no longer available.");
  switch (key) {
    case "retry-read":
      if (failedRoute) await navigate(failedRoute.id);
      else await poll(true);
      if (auth && document.activeElement === document.body)
        ($("#composer").hidden ? $("#currentPlace") : prompt).focus({
          preventScroll: true,
        });
      break;
    case "stay-here":
      failedRoute = null;
      renderWarning();
      if (!connected) await poll(true);
      break;
    case "dismiss-send":
      if (modal.open && pendingSends.get(selected)?.failure && !busy) {
        pendingSends.delete(selected);
        modal.close();
        renderWarning();
        prompt.focus();
      }
      break;
    case "review-send":
      reviewSend();
      break;
    case "retry-route":
      if (startupRetry && auth) await navigate(startupRetry.id, true);
      break;
    case "dismiss-error":
      clearToast();
      if (document.activeElement === document.body)
        ($("#prompt").getClientRects().length
          ? $("#prompt")
          : $("#currentPlace")
        )?.focus({ preventScroll: true });
      break;
    case "close":
      await closeDialog();
      break;
    case "skip-nav":
      if (drawerMode()) setDrawer(true);
      else if (app.classList.contains("collapsed")) await act("rail");
      else $("#rail [data-act=rail]").focus();
      break;
    case "skip-content":
      ($("#room").inert
        ? $("#panelbody")
        : $("#editor") ||
          $("#room > :is(#transcript,#document,#widget):not([hidden])") ||
          $("#currentPlace")
      )?.focus({ preventScroll: true });
      break;
    case "skip-prompt":
      prompt.focus();
      break;
    case "rail":
      if (drawerMode()) setDrawer(!app.classList.contains("open"));
      else {
        app.classList.toggle("collapsed");
        syncRail();
        $(
          app.classList.contains("collapsed")
            ? "#bar .collapse"
            : "#rail [data-act=rail]",
        ).focus();
        writeLocal(
          "collapsed",
          app.classList.contains("collapsed") ? "1" : "0",
        );
      }
      break;
    case "open":
      await navigate(id);
      break;
    case "agent-action": {
      const a = state.actions.find((x) => JSON.stringify(x) === value);
      if (!a || edit) return;
      if (a.op === "compose") {
        if (mode !== "prompt" && prompt.value)
          return toast(
            "Choose Ask agent before using this draft for planning.",
          );
        if (
          a.version &&
          restored?.plan &&
          (restored.viewed?.id !== a.subject ||
            restored.viewed.version !== a.version)
        )
          return toast(
            "Open the plan and review its latest revision before revising.",
          );
        if (a.version)
          revisions.set(a.id, { subject: a.subject, version: a.version });
        else revisions.delete(a.id);
        if (a.version && panel === "plan") closePanel();
        mode = "prompt";
        if (restored) restored.plan = false;
        if (!prompt.value.startsWith(a.text))
          prompt.value = a.text + prompt.value;
        saveTabDrafts();
        sizePrompt();
        prompt.focus();
      } else if (a.op === "open") {
        await navigate(a.id);
      } else if (a.op === "approve-plan") {
        reviewApproval(a);
      } else {
        const current = selected;
        const result = await api(a.op, {
          id: a.id,
          subject: a.subject,
          version: a.version,
        });
        if (selected === current && result.id !== selected)
          await navigate(result.id);
        else await refresh(true);
      }
      break;
    }
    case "return": {
      // Reopen the conversation, or its space after leaving a document.
      // A directly shared item may have no visible parent.
      const current = item();
      const parent = ["document", "widget"].includes(current?.kind)
        ? space(current)
        : null;
      await navigate(parent?.id || selected || 2, true);
      break;
    }
    case "hit": {
      const [target, event] = value.split("-").map(Number);
      if (!(await navigate(target))) break;
      const message =
        event && target === selected
          ? $('#transcript [data-event="' + event + '"]')
          : null;
      if (message) {
        message.querySelector('.promptToggle[aria-expanded="false"]')?.click();
        message.scrollIntoView({ block: "center" });
        focusHeading(message);
      } else {
        focusHeading($("#currentPlace"));
        if (event || selected !== target)
          toast("This result is no longer available.", true);
      }
      break;
    }
    case "filter":
      railFilter = railFilter === value ? "" : value;
      renderRail();
      $("#tree").scrollTop = 0;
      break;
    case "create-menu": {
      const target = space();
      const parent =
        target?.role >= 2 && target.active
          ? target
          : state.rows.find(
              (r) =>
                r.active &&
                r.role >= 2 &&
                ["global", "project"].includes(r.kind),
            );
      if (parent) itemMenu(parent, trigger, true);
      break;
    }
    case "menu":
      itemMenu(p, trigger);
      break;
    case "fold":
      if (!state.children.has(id)) return modal.close();
      if (folded.has(id)) folded.delete(id);
      else folded.add(id);
      modal.close();
      renderRail();
      break;
    case "pin":
      await update("pin", { id, flag: !p.pinned });
      break;
    case "restore":
      await update("archive", { id, flag: false });
      await navigate(id);
      break;
    case "archive-item":
      dialog(
        "Archive " + p.name + "?",
        "<p>You can restore it later from Archive. Active turns in this place will stop.</p>" +
          submit("Archive"),
        async () => {
          await update("archive", { id, flag: true });
          if (selected === id) await navigate(p.parent || id);
        },
      );
      break;
    case "archive":
      selectList(
        "Archive",
        state.rows.filter((r) => !r.active),
        "open",
      );
      break;
    case "inbox":
      dialog(
        "Awaiting approval",
        '<div class="menu" id="approvalItems">' + approvalItems() + "</div>",
      );
      break;
    case "review-tool":
      if (!waitingTool(p)) return;
      if (edit || panel) return reviewInPlace(id);
      await navigate(id);
      if (selected !== id) return;
      if (!state.live.dialogs.length)
        return toast("This approval is no longer active.");
      agentDialog({
        id,
        token: state.live.turn,
        name: state.live.dialogs[0].id,
      });
      break;
    case "rename":
      renamePlace(p);
      break;
    case "new-project":
      newPlace(p, "project");
      break;
    case "new-chat":
      newPlace(p, "session");
      break;
    case "new-doc":
      newPlace(p, "document");
      break;
    case "new-widget":
      newPlace(p, "widget");
      break;
    case "widget-code":
      widgetEditor(p, state.text);
      break;
    case "versions":
      await versions(p);
      break;
    case "version":
      await versions(item(), id);
      break;
    case "close-history":
      closeDocumentHistory();
      break;
    case "restore-doc":
      if (trigger.isConnected) await restoreDocument();
      break;
    case "new": {
      const target = space();
      if (target?.role >= 2 && target.active) {
        if (target.id === selected && prompt.value.trim())
          newPlace(target, "session");
        else {
          await navigate(target.id);
          prompt.focus();
        }
      } else
        selectList(
          "Choose a space",
          state.rows.filter(
            (r) =>
              r.active && r.role >= 2 && ["global", "project"].includes(r.kind),
          ),
          "open",
        );
      break;
    }
    case "keyboard":
      keyboardHelp();
      break;
    case "search":
      search();
      break;
    case "settings":
      await settings();
      break;
    case "settings-section":
      await settings(value);
      break;
    case "settings-back":
      await settings("", true);
      break;
    case "settings-retry":
      $("#dialogForm").dataset.section = "";
      await settings(value);
      break;
    case "defaults":
      if (p.id === 1) await settings("defaults");
      else await defaults(p);
      break;
    case "run-limits":
      if (p.id === 1) await settings("run-limits");
      else await runLimits(p);
      break;
    case "coding":
      if (p.id === 1) await settings("coding");
      else await codingTools(p);
      break;
    case "ask-jev":
      askJev();
      break;
    case "jev-settings":
      jevSettings();
      break;
    case "providers":
      await settings("providers");
      break;
    case "add-provider":
      addProvider();
      break;
    case "provider-check":
      await checkProvider();
      break;
    case "provider-limits": {
      const form = $("#dialogForm");
      const provider = (await api("providers")).find((p) => p.name === value);
      if (!form.isConnected || !modal.open || !owner()) break;
      if (provider) {
        const override =
          provider.api === "anthropic-messages" && provider.reasoning;
        providerStep(
          "Model limits · " + value,
          limitFields(provider) +
            (override ? thinkingField(provider.thinkingMode) : "") +
            submit("Save limits"),
          async (d) => {
            await update("provider-limits", {
              name: value,
              thinking: d.thinking,
              ...modelLimits(d),
            });
            toast("Model limits updated");
          },
          "provider-limits",
        );
        bindPresets();
      }
      break;
    }
    case "remove-provider":
      if (
        await ask(
          "Remove " + value + "?",
          "Future prompts using this provider will need a different model. Your session history will stay here.",
          "Remove",
        )
      ) {
        await api("remove-provider", { name: value });
        await refresh(true);
        await settings("providers");
      }
      break;
    case "access-info":
      yourAccess(id);
      break;
    case "privacy":
    case "share":
      dialog("Sharing", '<p role="status">Loading access…</p>');
      await openAccess(id, (data) => sharing(id, data));
      break;
    case "revoke": {
      const form = $("#dialogForm");
      try {
        await api("revoke", { id });
        if (form.isConnected && modal.open) await devices(form);
      } catch {
        if (form.isConnected && modal.open)
          toast(
            "Could not confirm the device change. Reopen Devices to check its status.",
            true,
          );
      }
      break;
    }
    case "login-link": {
      const form = $("#dialogForm");
      if (id === state.who) {
        const { token } = await api("pair", { subject: id });
        if (form.isConnected && modal.open) inviteLink(token, "login");
      }
      break;
    }
    case "copy-link":
      await copy($("#link").value, trigger);
      break;
    case "logout":
    case "logoutAll": {
      if (!(await leaveSettings())) return;
      const credential = auth;
      const unsaved = unsavedWork();
      if (
        key === "logout" &&
        unsaved &&
        !(await ask(
          "Discard unsaved work?",
          lossWarning,
          "Discard and sign out",
        ))
      )
        return;
      if (
        key === "logoutAll" &&
        !(await ask(
          "Sign out on all devices?",
          "This includes this device. All your agent runs and terminals will stop, and unused device links will stop working." +
            (unsaved ? " " + lossWarning : ""),
          "Sign out everywhere",
        ))
      )
        return;
      if (currentCredential(credential)) await logout(key, credential);
      break;
    }
    case "compose-menu":
      choices(trigger);
      break;
    case "attach-menu":
      attachmentChoices(trigger);
      break;
    case "starter": {
      const starter = starters[id];
      if (starter && !$("#starters").hidden && !prompt.value) {
        // Older servers can still inspect, but they cannot read the diff.
        if (starter.mode === "review")
          mode = supportsReview() ? "review" : "inspect";
        else if (starter.mode) mode = starter.mode;
        else if (mode === "review") mode = "prompt";
        prompt.value = starter.text;
        picked = null;
        saveTabDrafts();
        sizePrompt();
        renderComposer(item());
        prompt.focus();
      }
      break;
    }
    case "queue-mode":
    case "mode": {
      const target = key === "queue-mode" ? JSON.parse(value) : null;
      modal.close();
      if (target && !currentTurn(target))
        return toast("This turn has finished. Review the current turn.");
      mode = target?.name || value;
      if (value === "request-plan") {
        mode = "request";
        if (!planningDraft()) prompt.value = "/plan " + prompt.value;
      } else if (value === "request" && planningDraft()) {
        prompt.value = prompt.value.trimStart().slice(5).trimStart();
      }
      modeTurn = target?.token || "";
      attachmentStatus("");
      if (restored) restored.turn = false;
      saveTabDrafts();
      sizePrompt();
      prompt.focus();
      break;
    }
    case "attach":
      attach([JSON.parse(value)]);
      break;
    case "suggestion":
      selectSuggestion(id);
      break;
    case "attach-path":
      if (!trigger.isConnected || reviewFolder !== state.folder)
        return toast("The project folder changed. Reopen Files.", true);
      attach([{ path: value, size, root: folderRoot }]);
      break;
    case "attach-device":
      chooseFiles(false);
      break;
    case "attach-project":
      modal.close();
      await files();
      break;
    case "detach":
      attachments.splice(id, 1);
      attachmentStatus("");
      saveTabDrafts();
      renderComposer(item());
      break;
    case "upload":
      chooseFiles(true);
      break;
    case "download":
      if (!trigger.isConnected || reviewFolder !== state.folder)
        return toast("The project folder changed. Reopen Files.", true);
      await downloadFile(value);
      break;
    case "model":
      await models(trigger.isConnected ? trigger : $("#audience button"));
      break;
    case "pick-model":
      chooseModel(value);
      break;
    case "thinking": {
      const current = model;
      const id = selected;
      const catalog = state.modelCatalog;
      chooseFrom(
        trigger.isConnected ? trigger : $("#audience button"),
        "Thinking",
        thinkingLevels(model)
          .map((t) =>
            button("level", thinkingLabel(t), "", t, "row", t === level),
          )
          .join(""),
        () =>
          selected === id &&
          model === current &&
          state.modelCatalog === catalog &&
          worker(item()),
      );
      break;
    }
    case "level":
      level = overrides.thinking = value;
      if (promptReview)
        promptReview.thinking = destination(state, overrides).thinking;
      modal.close();
      renderComposer(item());
      prompt.focus();
      break;
    case "approve": {
      const request = state.events.find(
        (e) => e.id === id && e.kind === "request",
      );
      if (request && worker(p)) {
        trigger?.focus({ preventScroll: true });
        reviewApproval({ op: key, id: selected, subject: id }, request);
      }
      break;
    }
    case "revoke-repeat": {
      const turn = JSON.parse(value);
      if (
        !connected ||
        !currentTurn(turn) ||
        state.live.repeatGrant?.id !== turn.name
      )
        return toast("This repeat approval has ended.");
      await execute(
        turnRequest("revoke_repeat", {
          id: turn.id,
          turn: turn.token,
          name: turn.name,
        }),
      );
      await refresh(true);
      break;
    }
    case "agent-dialog":
      trigger?.focus({ preventScroll: true });
      agentDialog(JSON.parse(value));
      break;
    case "abort": {
      if (!connected) return;
      const turn = JSON.parse(value);
      if (!currentTurn(turn))
        return toast("This turn has finished. Review the current turn.");
      await execute(turnRequest("abort", { id: turn.id, turn: turn.token }));
      await refresh(true);
      break;
    }
    case "resend": {
      const entry = state.events.find((e) => e.id === id);
      if (busy || !canResend(entry, p)) break;
      if (prompt.value || attachments.length) {
        toast("Send or clear the current draft before restoring a message.");
        break;
      }
      mode = entry.purpose === "inspect" ? "inspect" : "prompt";
      prompt.value = entry.text;
      picked = null;
      saveTabDrafts();
      clearSuggestions();
      sizePrompt();
      prompt.focus();
      break;
    }
    case "delivery":
      showDelivery();
      break;
    case "delivery-original": {
      if (
        !modal.open ||
        !modal.contains(trigger) ||
        !deliveryView.events.some((e) => e.id === id)
      )
        break;
      const original = transcript.querySelector(
        '.entry[data-event="' + id + '"]',
      );
      modal.close();
      reader.reveal(original);
      break;
    }
    case "context":
      showContext();
      break;
    case "context-open": {
      if (!contextEvent(trigger, id)) break;
      const original = transcript.querySelector('[data-event="' + id + '"]');
      modal.close();
      for (
        let parent = original;
        (parent = parent?.parentElement?.closest("details"));
      )
        parent.open = true;
      original?.querySelector('.promptToggle[aria-expanded="false"]')?.click();
      reader.reveal(original);
      break;
    }
    case "context-quote": {
      const source = contextEvent(trigger, id);
      if (!source || !(item()?.role >= 2)) break;
      // Add to the draft. The person decides whether and where to send it.
      const gap =
        !prompt.value || prompt.value.endsWith("\n\n")
          ? ""
          : prompt.value.endsWith("\n")
            ? "\n"
            : "\n\n";
      const text = prompt.value + gap + quoteText(source);
      if (new TextEncoder().encode(text).length > 65536) {
        const status = $("#modalError");
        status.textContent = "This quote does not fit in the draft.";
        status.hidden = false;
        break;
      }
      modal.close();
      prompt.value = text;
      saveTabDrafts();
      clearSuggestions();
      sizePrompt();
      prompt.focus();
      prompt.setSelectionRange(text.length, text.length);
      break;
    }
    case "fold-prompt": {
      const body = trigger.closest(".entry").querySelector(".body");
      body.hidden = !body.hidden;
      trigger.textContent = body.hidden
        ? "Show full prompt"
        : "Collapse prompt";
      trigger.setAttribute("aria-expanded", String(!body.hidden));
      break;
    }
    case "wrap-code": {
      const block = trigger.closest(".fence");
      trigger.setAttribute(
        "aria-pressed",
        String(block.classList.toggle("wrap")),
      );
      break;
    }
    case "copy-code": {
      const pre = trigger.closest(".fence").querySelector("pre");
      await copy(
        pre.hasAttribute("data-crlf")
          ? pre.textContent.replaceAll("\n", "\r\n")
          : pre.textContent,
        trigger,
      );
      break;
    }
    case "copy-event": {
      const event = state.events.find((e) => e.id === id);
      if (!event) return toast("This message is no longer available.");
      await copy(event.text, trigger);
      break;
    }
    case "edit":
      beginEditing();
      break;
    case "doc-tab":
      if (trigger.isConnected) showDocumentTab(value);
      break;
    case "save-doc":
      await saveDoc();
      break;
    case "cancel-edit":
    case "reload-doc": {
      if (!trigger.isConnected || !edit || edit.saving) return;
      const compared = edit.compared;
      if (!(await mayDiscard(edit))) return;
      if (
        key === "reload-doc" &&
        (!compared || edit.compared !== compared || item().version !== compared)
      )
        return;
      edit = null;
      modal.close();
      render();
      ($('#document [data-act="edit"]') || $("#currentPlace"))?.focus();
      break;
    }
    case "merge-doc":
      if (
        !trigger.isConnected ||
        !edit?.compared ||
        edit.saving ||
        edit.compared !== item().version ||
        !item().active
      )
        return;
      edit.version = edit.compared;
      edit.compared = null;
      edit.dirty = true;
      previewDraft();
      renderDocument(item());
      showDocumentTab("source");
      break;
    case "copy-draft":
      if (edit) await copy(edit.text, trigger);
      break;
    case "files":
      if (activeReview) dismissPanel();
      else await files();
      break;
    case "reload-panel":
      if (panel === "changes") await changes(reviewCommit, reviewPath);
      else if (panel === "plan") await showPlan();
      else await filesView?.refresh();
      break;
    case "show-plan":
      await showPlan();
      break;
    case "browse":
      await files();
      break;
    case "evidence": {
      // The reference is model text. Only the ordinary file request, with its
      // own access and path checks, decides what it can open.
      const place = evidencePlace(value);
      if (!place || !worker(p) || !state.folder)
        return toast("This file is unavailable.", true);
      if (!activeReview) reviewFolder = state.folder;
      files();
      await filesView?.show(place.path, place.line);
      break;
    }
    case "review-project":
      if (
        selected !== id ||
        !worker(p) ||
        p.running ||
        !state.lastRun ||
        state.lastRun.folder !== state.folder
      )
        return;
      reviewFolder = state.folder;
      await changes();
      break;
    case "changes":
      await changes();
      break;
    case "commit":
      await changes(value);
      break;
    case "patch":
      await changes(reviewCommit, value);
      break;
    case "review-back":
      await changes(reviewPath ? reviewCommit : "");
      break;
    case "term-size":
      terminalUI.toggle();
      refit(shell);
      break;
    case "term-hide":
      hideTerminal();
      break;
    case "term-smaller":
    case "term-reset":
    case "term-larger":
      if (shell) {
        shell.size =
          key === "term-reset"
            ? 13
            : Math.max(
                10,
                Math.min(26, shell.size + (key === "term-smaller" ? -1 : 1)),
              );
        if (shell.term) shell.term.options.fontSize = shell.size;
        terminalStatus(shell);
        refit(shell);
      }
      break;
    case "term-reader":
      if (shell) {
        shell.reader = !shell.reader;
        writeLocal("bloodwaffle.terminalReader", shell.reader ? "1" : "0");
        if (shell.term) shell.term.options.screenReaderMode = shell.reader;
        terminalStatus(shell);
      }
      break;
    case "term-restart":
      if (shell?.ended && worker(item())) {
        disposeTerminal(shell);
        await terminal();
      }
      break;
    case "term-end":
      await endTerminal();
      break;
    case "terminal":
      if (shell) hideTerminal();
      else await terminal();
      break;
    case "panel-close":
      dismissPanel();
      break;
    case "parent":
      filesView?.back();
      break;
    case "folder":
    case "path":
      if (trigger.isConnected)
        await filesView?.activate(trigger.closest('[role="treeitem"]'));
      break;
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (b) {
    e.preventDefault();
    run(() =>
      act(b.dataset.act, b.dataset.id || "", Number(b.dataset.size || 0), b),
    );
  }
});
// Some browsers finish an IME session with a keydown that lacks isComposing.
let composingTarget;
document.addEventListener("compositionstart", (e) => {
  composingTarget = e.target;
});
document.addEventListener("compositionend", () => {
  composingTarget = null;
});
document.addEventListener("focusout", () => {
  composingTarget = null;
});
document.addEventListener(
  "keydown",
  (e) => {
    if (e.target.closest?.(".xterm")) return;
    if (e.isComposing || e.keyCode === 229 || e.target === composingTarget)
      e.stopPropagation();
    else if (e.repeat && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true,
);
function accelerator(e, key) {
  return (
    e.metaKey !== e.ctrlKey &&
    !e.shiftKey &&
    !e.altKey &&
    e.key.toLowerCase() === key
  );
}
document.addEventListener("keydown", (e) => {
  if (
    navigation ||
    !state ||
    app.hidden ||
    e.defaultPrevented ||
    e.repeat ||
    discard.open ||
    choiceMenu ||
    $("#sizes").matches(":popover-open") ||
    e.target.closest?.(".xterm")
  )
    return;
  if (
    e.key === "Escape" &&
    !keyHint.hidden &&
    !e.shiftKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.ctrlKey
  ) {
    hideKeyHint();
    e.preventDefault();
    return;
  }
  hideKeyHint();
  if (modal.open) {
    if (e.target === $("#query") && accelerator(e, "k")) {
      e.preventDefault();
      e.target.select();
    }
    return;
  }
  if (accelerator(e, "k")) {
    if (
      (!modal.contains(e.target) &&
        (e.target.isContentEditable ||
          e.target.matches?.("input,textarea:not(#prompt),select"))) ||
      (e.target === prompt && !$("#mentions").hidden)
    )
      return;
    e.preventDefault();
    search();
    return;
  }
  if (accelerator(e, "s") && e.target === $("#editor") && canSaveDocument()) {
    e.preventDefault();
    run(saveDoc);
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (
    e.target.closest?.('#document [role="tab"]') &&
    ["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)
  ) {
    e.preventDefault();
    const tabs = [...$("#document").querySelectorAll('[role="tab"]')];
    const tab =
      e.key === "Home"
        ? tabs[0]
        : e.key === "End"
          ? tabs.at(-1)
          : tabs.find((t) => t !== e.target);
    showDocumentTab(tab.dataset.id);
    tab.focus();
  }
  if (e.key === "Escape") {
    if (app.classList.contains("open")) {
      setDrawer(false);
      $("#bar .collapse").focus();
    } else if (shell && $("#terminalDock").contains(e.target)) hideTerminal();
    else if (docHistory && $("#document").contains(e.target))
      closeDocumentHistory();
    else if (panel) dismissPanel();
    else if (docHistory) closeDocumentHistory();
  }
});
for (const elem of document.querySelectorAll("[data-icon]"))
  elem.innerHTML = icon(elem.dataset.icon);
app.classList.toggle("collapsed", readLocal("collapsed") === "1");
run(boot);
poll();

function stopWidget() {
  if (modal.querySelector("[data-widget-proposal]")) modal.close();
  if (widget) widget.close();
  widget = null;
  $("#widget").replaceChildren();
}
// Widget messages can arrive while a person is already typing or clicking.
// Only a fresh interaction with the visible decision button can accept one.
function askWidget(title, text, accept) {
  // VoiceOver can retain its cursor in the frame even after DOM focus moves.
  const result = ask(
    title,
    text,
    accept,
    "A widget needs your approval. Press Escape to cancel.",
  );
  const control = modal.querySelector('[type="submit"]');
  const form = control.form;
  form.dataset.widgetProposal = "";
  control.disabled = true;
  let pointer = false,
    confirmed = false;
  const timer = setTimeout(() => {
    control.disabled = false;
  }, 500);
  modal.addEventListener("close", () => clearTimeout(timer), { once: true });
  control.addEventListener("pointerdown", (e) => {
    pointer = !control.disabled && e.isTrusted && e.button === 0 && e.isPrimary;
  });
  control.addEventListener("keydown", (e) => {
    if ((e.repeat || e.isComposing) && ["Enter", " "].includes(e.key))
      e.preventDefault();
  });
  control.addEventListener("blur", () => {
    pointer = false;
  });
  control.addEventListener("pointercancel", () => {
    pointer = false;
  });
  // Keyboard and assistive activation can produce a trusted click without
  // pointer events. A script cannot authorise a submit using a held pointer.
  control.addEventListener("click", (e) => {
    e.preventDefault();
    const fresh = e.detail === 0 || pointer;
    pointer = false;
    const box = control.getBoundingClientRect();
    const visible = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2,
    );
    if (
      !fresh ||
      !e.isTrusted ||
      control.disabled ||
      !control.isConnected ||
      !control.contains(visible) ||
      !document.hasFocus() ||
      document.hidden ||
      !modal.open ||
      navigation
    )
      return;
    confirmed = true;
    form.requestSubmit(control);
    confirmed = false;
  });
  form.addEventListener("submit", (e) => {
    if (!confirmed || e.submitter !== control) {
      e.preventDefault();
      e.stopPropagation();
    }
    confirmed = false;
  });
  return result;
}
function ask(title, text, accept, alertMessage = "", removal = false) {
  return new Promise((resolve) => {
    dialog(
      title,
      '<pre class="review">' +
        esc(text) +
        '</pre><div class="line">' +
        button("close", "Cancel", "", "", "outline") +
        (removal
          ? '<button class="outline danger" type="submit">' +
            esc(accept) +
            "</button>"
          : submit(accept)) +
        "</div>",
      () => {
        resolve(true);
        modal.close();
      },
      false,
      alertMessage,
    );
    modal.addEventListener("close", () => resolve(false), { once: true });
  });
}
async function widgetSend(p, text, alive) {
  if (navigation || modal.open) return false;
  const chat = row(p.parent);
  if (!chat || chat.kind !== "session" || chat.role < 2 || !chat.active)
    throw new Error("This widget needs a writable session.");
  const op = worker(chat) ? "prompt" : "request";
  // The target is the parent session. Ignore settings on the widget itself.
  const target =
    op === "prompt" ? destination({ ...state, model: "", thinking: "" }) : null;
  const message = "From " + p.name + " · Revision " + p.version + "\n" + text;
  if (
    !(await askWidget(
      (op === "prompt" ? "Run the agent in " : "Request a run in ") +
        chat.name +
        "?",
      target ? destinationText(target) + "\n\n" + message : message,
      op === "prompt" ? "Run request" : "Request",
    )) ||
    !alive()
  )
    return false;
  const fields = {
    id: chat.id,
    text: message,
    requestId: crypto.randomUUID(),
  };
  const body = target
    ? promptRequest(op, { ...fields, target })
    : { op, ...fields };
  if (pendingSends.has(p.id)) {
    reviewSend();
    return false;
  }
  const audience = op === "prompt" ? "Ask agent" : "Request a run";
  if (!(await deliver(p.id, { body, widget: true, audience })) || !alive())
    return false;
  toast(op === "prompt" ? "Sent to the agent" : "Sent for approval");
  await refresh(true);
  return true;
}
function renderWidget(p) {
  const restarted = widget?.id === p.id && widget.instance !== state.instance;
  if (
    widget?.id === p.id &&
    !restarted &&
    widget.version === p.version &&
    widget.active === p.active &&
    widget.role === p.role
  ) {
    widget.update(state);
    return;
  }
  // The pending question and the frame that opened it are both going away.
  const replacingProposal =
    widget?.id === p.id &&
    modal.open &&
    modal.querySelector("[data-widget-proposal]");
  stopWidget();
  if (replacingProposal) focusHeading($("#currentPlace"));
  const section = $("#widget");
  section.innerHTML =
    '<div class="line"><strong>Widget</strong><small>Revision ' +
    p.version.toLocaleString() +
    '</small><span class="end"></span>' +
    (p.version > 1 ? ib("versions", "History", "history", p.id) : "") +
    button(
      "widget-code",
      p.role >= 2 && p.active ? "Edit HTML" : "Source",
      "edit",
      p.id,
      "outline",
    ) +
    "</div>";
  if (!p.active) return;
  widget = sandbox(section, p, state, {
    api,
    frame,
    refresh,
    ask: askWidget,
    send: widgetSend,
  });
  widget.active = p.active;
  widget.role = p.role;
  if (restarted && !modal.open)
    toast("Server restarted. The widget has been reloaded.");
}
function widgetEditor(p, source) {
  const creating = p.kind !== "widget",
    write = creating || (p.role >= 2 && p.active);
  const draft = {
    creating,
    id: p.id,
    version: p.version,
    dirty: false,
    saving: false,
    conflict: null,
  };
  dialog(
    creating ? "New widget" : "Widget HTML",
    (creating ? input("Name") : "") +
      '<label>HTML<textarea aria-label="HTML" ' +
      (write ? "" : "readonly") +
      ' class="mono" name="text" rows="14" required spellcheck="false">' +
      esc(source ?? sampleWidget) +
      "</textarea></label>" +
      '<div id="widgetConflict" hidden></div>' +
      "<p>Inline HTML, CSS and JavaScript run inside a sandbox. Everyone with access can interact with the shared state. Only enter data you trust the widget’s authors with.</p>" +
      (write ? submit(creating ? "Create" : "Save revision") : ""),
    async (data) => {
      if (!write || draft.saving || draft.conflict) return;
      draft.saving = true;
      editor.readOnly = true;
      if (name) name.readOnly = true;
      try {
        const { id } = creating
          ? await api("create", { ...data, id: p.id, kind: "widget" })
          : await api("edit", {
              text: data.text,
              id: p.id,
              version: draft.version,
            });
        if (widgetDraft !== draft) return;
        widgetDraft = null;
        modal.close();
        if (creating) {
          folded.delete(p.id);
          await navigate(id);
        } else await refresh(true);
      } catch (error) {
        if (creating || error.status !== 409) throw error;
        await refresh(true);
        if (widgetDraft !== draft || selected !== p.id) return;
        const shared = { version: item().version, text: state.text };
        draft.conflict = shared;
        save.hidden = true;
        compare.hidden = false;
        compare.innerHTML =
          "<p>The shared widget changed. Compare your draft above with revision " +
          shared.version.toLocaleString() +
          ' before saving.</p><label>Latest shared revision<textarea class="mono" readonly rows="6"></textarea></label>' +
          '<button type="button" class="row" id="keepWidget">Continue editing my draft</button>' +
          '<button type="button" class="row" id="reloadWidget">Use the shared revision</button>';
        compare.querySelector("textarea").value = shared.text;
        const resume = async (reload) => {
          if (reload) {
            if (!(await mayDiscard(draft))) return;
            editor.value = shared.text;
          }
          editor.defaultValue = shared.text;
          draft.dirty = editor.value !== shared.text;
          // Bind the next save only to the version the author compared.
          draft.version = shared.version;
          draft.conflict = null;
          save.hidden = false;
          compare.hidden = true;
          compare.replaceChildren();
          editor.focus();
        };
        $("#keepWidget").onclick = () => resume(false);
        $("#reloadWidget").onclick = () => resume(true);
        compare.scrollIntoView({ block: "nearest" });
      } finally {
        draft.saving = false;
        editor.readOnly = false;
        if (name) name.readOnly = false;
      }
    },
    true,
  );
  if (!write) return;
  widgetDraft = draft;
  const form = $("#dialogForm"),
    editor = form.elements.namedItem("text"),
    name = form.elements.namedItem("name"),
    compare = $("#widgetConflict"),
    save = form.querySelector('[type="submit"]');
  editor.setAttribute("aria-keyshortcuts", "Meta+s Control+s");
  editor.onkeydown = (event) => {
    if (
      widgetDraft !== draft ||
      !modal.open ||
      discard.open ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.defaultPrevented ||
      !accelerator(event, "s")
    )
      return;
    event.preventDefault();
    if (
      !event.repeat &&
      draft.dirty &&
      !draft.saving &&
      !draft.conflict &&
      !save.disabled &&
      connected &&
      selected === p.id &&
      item()?.active &&
      item().role >= (creating ? 3 : 2)
    )
      form.requestSubmit(save);
  };
  form.oninput = () => {
    draft.dirty = editor.value !== editor.defaultValue || !!name?.value;
  };
}
function closeDocumentHistory() {
  if (!docHistory || docHistory.saving) return;
  docHistory = null;
  renderDocument(item());
  if (edit?.scroll != null) $("#editor").scrollTop = edit.scroll;
  $('#document [data-act="versions"]').focus();
}
function historyCurrent(review) {
  return (
    review === docHistory &&
    !navigation &&
    review.id === selected &&
    item()?.version === review.base &&
    item().active === review.active &&
    item().role === review.role
  );
}
function historyEntries(versions, current) {
  return versions
    .reverse()
    .map((v) =>
      button(
        "version",
        "Revision " +
          v.version.toLocaleString() +
          " · " +
          new Date(v.time).toLocaleString(),
        v.version === current ? "check" : "",
        v.version,
      ),
    )
    .join("");
}
async function documentVersions(p, version) {
  if (p.id !== selected || edit?.saving || docHistory?.saving) return;
  if (edit && !docHistory && edit.view === "source")
    edit.scroll = $("#editor").scrollTop;
  const previous = docHistory?.version;
  const review = {
    id: p.id,
    base: p.version,
    active: p.active,
    role: p.role,
    version,
  };
  docHistory = review;
  renderDocument(p);
  const panel = $("#docHistory");
  panel.innerHTML = '<p role="status">Loading history…</p>';
  focusHeading(panel);
  const result = await api("history", { id: p.id, version }).catch(() => {
    if (!historyCurrent(review)) return;
    panel.innerHTML =
      '<p role="alert">Could not load document history.</p>' +
      button("versions", "Retry", "", p.id, "outline");
  });
  if (!result || !historyCurrent(review)) return;
  if (result.versions.at(-1)?.version !== p.version) {
    closeDocumentHistory();
    await refresh(true);
    return toast("The document changed. Open history again.");
  }
  if (!version) {
    panel.innerHTML =
      "<h2>History</h2>" + historyEntries(result.versions, p.version);
  } else {
    review.text = result.text;
    const restore = version < p.version && p.role >= 2 && p.active;
    panel.innerHTML =
      "<h2>Revision " +
      version.toLocaleString() +
      "</h2>" +
      '<textarea class="mono" aria-label="Previous revision" rows="12" readonly></textarea>' +
      (restore
        ? "<p>Restore this text as revision " +
          (p.version + 1).toLocaleString() +
          ". Revision " +
          p.version.toLocaleString() +
          " stays in history.</p>"
        : "") +
      '<div class="line">' +
      button("versions", "Back", "back", p.id, "outline") +
      (restore
        ? button("restore-doc", "Restore as new revision", "", "", "primary")
        : "") +
      "</div>";
    panel.querySelector("textarea").value = review.text;
  }
  panel.scrollTop = 0;
  if (!version && previous)
    panel.querySelector('[data-id="' + previous + '"]')?.focus();
  else focusHeading(panel.querySelector("h2"));
}
async function restoreDocument() {
  const review = docHistory;
  if (
    !review ||
    !historyCurrent(review) ||
    review.saving ||
    !review.active ||
    review.role < 2 ||
    !review.version ||
    review.version >= review.base ||
    review.text === undefined
  )
    return;
  if (edit?.dirty && !(await mayDiscard(edit))) return;
  if (!historyCurrent(review)) return;
  review.saving = true;
  documentStatus(item());
  const controls = $("#document").querySelectorAll("button");
  for (const control of controls) control.disabled = true;
  try {
    await api("edit", {
      id: review.id,
      version: review.base,
      text: review.text,
    });
    if (!historyCurrent(review)) return;
    docHistory = null;
    edit = null;
    await refresh(true);
    if (selected === review.id && !navigation) {
      toast("Revision restored");
      focusHeading($("#currentPlace"));
    }
  } catch (error) {
    if (!historyCurrent(review)) return;
    if (error.status === 409) {
      await refresh(true);
      if (docHistory !== review) return;
    }
    throw error;
  } finally {
    review.saving = false;
    if (historyCurrent(review)) documentStatus(item());
    for (const control of controls) control.disabled = false;
  }
}
async function versions(p, version = 0) {
  if (p?.kind === "document") return documentVersions(p, version);
  const r = await api("history", { id: p.id, version });
  if (p.id !== selected) return;
  if (!version) {
    dialog("History", historyEntries(r.versions, p.version));
  } else {
    const restore = version < p.version && p.role >= 2 && p.active;
    dialog(
      "Revision " + version.toLocaleString(),
      '<textarea class="mono" aria-label="Previous revision" rows="12" readonly>' +
        esc(r.text) +
        "</textarea>" +
        (restore
          ? "<p>Restoring this code creates a new revision. Shared data stays in place. Browser participants can run the restored code.</p>"
          : "") +
        '<div class="line">' +
        button("versions", "Back", "back", p.id, "outline") +
        (restore ? submit("Restore as new revision") : "") +
        "</div>",
      async () => {
        if (restore)
          await update("edit", { id: p.id, version: p.version, text: r.text });
      },
      true,
    );
  }
}

const pendingFiles = new WeakMap();
function attachmentStatus(text, error = false) {
  const status = $("#attachmentStatus");
  status.classList.toggle("error", error);
  setHTML(status, "<span>" + esc(text) + "</span>");
  status.hidden = !text;
}
const textLimit = 256 * 1024;
const textLimitMessage =
  "Limit each text attachment to 256 KiB. Larger attachments must be PNG, JPEG, GIF or WebP.";
const documentFile = (doc) => ({ document: doc.id, version: doc.version });
function checkAttachments(files) {
  const all = [...attachments, ...files];
  for (const batch of pendingFiles.get(attachments) || []) all.push(...batch);
  if (all.length > 8) throw new Error("Attach up to eight items.");
  for (const file of all) {
    if (!file.document) continue;
    const doc = row(file.document);
    if (!doc?.active || !file.version || doc.version !== file.version)
      throw new Error(
        "An attached document changed or is unavailable. Remove it and review the current revision.",
      );
    if (doc.documentBytes > textLimit) throw new Error(textLimitMessage);
  }
  const bytes = all.reduce(
    (n, f) => n + (f.document ? row(f.document)?.documentBytes || 0 : f.size),
    0,
  );
  if (bytes > 4194304) throw new Error("Attachments exceed 4 MiB in total.");
}
function attach(files, announce = true) {
  const p = item();
  if (!worker(p) || p.running || busy || $("#composer").hidden || !promptMode())
    return;
  checkAttachments(files);
  attachments.push(...files);
  if (announce)
    attachmentStatus("Attached " + files.map(attachmentLabel).join(", "));
  saveTabDrafts();
  modal.close();
  closePanel();
  renderComposer(p);
  prompt.focus();
}
async function loadFile(file, validate = false) {
  if (file.size > 4194304) throw new Error("The file limit is 4 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (validate) {
    // Match image_type's prefixes. The server verifies all submitted bytes.
    const header = String.fromCharCode(...bytes.subarray(0, 12));
    const image =
      header.length === 12 &&
      (header.startsWith("\x89PNG\r\n\x1a\n") ||
        header.startsWith("\xff\xd8\xff") ||
        header.startsWith("GIF8") ||
        (header.startsWith("RIFF") && header.endsWith("WEBP")));
    if (!image) {
      if (file.size > textLimit) throw new Error(textLimitMessage);
      try {
        if (bytes.includes(0)) throw new Error();
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error(
          file.name + " requires UTF-8 text, PNG, JPEG, GIF or WebP.",
        );
      }
    }
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { name: file.name, size: file.size, data: btoa(binary) };
}
function chooseFiles(upload) {
  const picker = document.createElement("input"),
    id = selected,
    root = folderRoot,
    folder = filesView?.folder();
  picker.type = "file";
  picker.multiple = !upload;
  picker.onchange = () =>
    run(async () => {
      if (!picker.files.length || selected !== id) return;
      if (upload) {
        const file = await loadFile(picker.files[0]);
        if (
          selected !== id ||
          panel !== "files" ||
          filesView?.folder() !== folder
        )
          return;
        if (
          !(await ask(
            "Upload to this project?",
            (folder ? folder + "/" : "") +
              file.name +
              "\nExisting files will be kept.",
            "Upload",
          ))
        )
          return;
        await api("upload", {
          id,
          root,
          folder,
          name: file.name,
          text: file.data,
        });
        if (
          selected === id &&
          panel === "files" &&
          filesView?.folder() === folder
        )
          await filesView.refresh();
      } else await attachLocal([...picker.files], id);
    });
  picker.click();
}
async function attachLocal(files, id) {
  if (id !== selected || busy) return;
  if (!worker(item()) || item().running || !promptMode())
    return attachmentStatus(
      "Choose Ask agent or Inspect when the session is idle to attach files.",
      true,
    );
  const target = attachments,
    pending = pendingFiles.get(target) || new Set();
  pendingFiles.set(target, pending);
  try {
    checkAttachments(files);
    pending.add(files);
    attachmentStatus("");
    renderComposer(item());
    // The Reading notice can still be resizing the transcript.
    const contents = await Promise.all(
      files.map((file) => loadFile(file, true)),
    ).finally(afterResize);
    pending.delete(files);
    if (selected === id && target === attachments) {
      if (promptMode() && !item().running) {
        // A later drop can fail preflight while this batch is still reading.
        // Keep its error visible when the earlier files finish.
        attach(contents, !$("#attachmentStatus").classList.contains("error"));
      } else
        attachmentStatus(
          "Choose Ask agent or Inspect and attach the files again.",
          true,
        );
    } else if (drafts.get(id)?.attachments === target && worker(row(id))) {
      target.push(...contents);
      saveTabDrafts();
    }
  } catch (error) {
    if (selected === id && target === attachments)
      attachmentStatus(error.message, true);
  } finally {
    pending.delete(files);
    if (selected === id && target === attachments) renderComposer(item());
  }
}
async function downloadFile(path) {
  const id = selected,
    root = folderRoot;
  const r = await api("download", { id, root, folder: path });
  if (
    id !== selected ||
    !worker(item()) ||
    root !== folderRoot ||
    reviewFolder !== state.folder
  )
    return;
  const bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
  saveDownload(bytes, downloadName(path.split("/").at(-1)));
}
prompt.addEventListener("paste", (e) => {
  if (!e.clipboardData?.files.length) return;
  e.preventDefault();
  const files = [...e.clipboardData.files],
    id = selected;
  run(() => attachLocal(files, id));
});
$("#composer").addEventListener("dragover", (e) => {
  if (!e.dataTransfer.types.includes("Files")) return;
  e.preventDefault();
  const allowed = worker(item()) && !item().running && promptMode() && !busy;
  e.dataTransfer.dropEffect = allowed ? "copy" : "none";
  $("#composer").classList.toggle("dropping", allowed);
  attachmentStatus(
    allowed
      ? "Drop to attach files to this prompt."
      : "Choose Ask agent when the session is idle to attach files.",
  );
});
$("#composer").addEventListener("dragleave", (e) => {
  if (e.currentTarget.contains(e.relatedTarget)) return;
  e.currentTarget.classList.remove("dropping");
  attachmentStatus("");
});
$("#composer").addEventListener("drop", (e) => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  e.currentTarget.classList.remove("dropping");
  const files = [...e.dataTransfer.files],
    id = selected;
  run(() => attachLocal(files, id));
});

async function runLimits(p, form) {
  const { limits, inheritedLimits, effectiveLimits } = await api("share", {
    id: p.id,
  });
  if (form && (!form.isConnected || !modal.open)) return;
  const render = form ? settingsPanel.bind(null, "run-limits") : dialog;
  const field = (name, label, max) =>
    "<label>" +
    label +
    '<input name="' +
    name +
    '" type="number" min="1" max="' +
    max +
    '" value="' +
    (limits[name] || "") +
    '"' +
    (name === "tokens" ? ' placeholder="Optional"' : " required") +
    "></label>";
  render(
    form ? "Run limits" : p.name + " · Run limits",
    (p.id === 1
      ? ""
      : "<p>Inherited · " + limitSummary(inheritedLimits) + "</p>") +
      "<p>Effective · " +
      limitSummary(effectiveLimits) +
      "</p>" +
      field("requests", "Maximum requests", 80) +
      field("minutes", "Active minutes", 60) +
      field("tokens", "Token threshold", Number.MAX_SAFE_INTEGER) +
      "<p>The lowest limits apply. Retries and verification count. Approval pauses active time. Lower limits apply to running turns. Increases apply to new turns.</p>" +
      "<p>Leave tokens blank to inherit. The agent checks reported usage, estimated input and reserved output before sending. Missing counts stop further requests. Actual usage can exceed the threshold.</p>" +
      submit("Save limits"),
    async (d) => {
      await update("run-limits", {
        id: p.id,
        limits: {
          requests: Number(d.requests),
          minutes: Number(d.minutes),
          tokens: Number(d.tokens),
        },
      });
      toast("Run limits updated");
    },
  );
  if (!form) trackSettings($("#dialogForm"));
}

async function codingTools(p, form) {
  const { coding, effective } = await api("share", { id: p.id });
  if (form && (!form.isConnected || !modal.open)) return;
  const fields = [
    ["read", "Read files and search code"],
    ["write", "Write files"],
    ["edit", "Edit files"],
    ["bash", "Run Bash commands"],
    ["confirm", "Review every write, edit and Bash command"],
  ];
  const toggle = (key, label, on) =>
    '<label class="line"><input type="checkbox" name="' +
    key +
    '" ' +
    (on ? "checked" : "") +
    ">" +
    label +
    "</label>";
  const render = form ? settingsPanel.bind(null, "coding") : dialog;
  render(
    form ? "Coding tools" : p.name + " · Coding tools",
    (p.id !== 1
      ? toggle("own", "Override inherited settings", coding.own)
      : "") +
      '<fieldset id="policy">' +
      fields
        .map(([key, label]) => toggle(key, label, effective[key]))
        .join("") +
      "<p>Even when off, you must still approve changes to control files and dependency manifests, along with commands the server flags as risky. Approval applies once. You cannot override a server block.</p>" +
      "<p>These settings apply only to the agent. Bash and the interactive terminal can reach files outside the project.</p>" +
      '<label>Maximum output lines<input name="maxLines" type="number" min="100" max="100000" value="' +
      effective.maxLines +
      '" required></label>' +
      '<label>Maximum output bytes<input name="maxBytes" type="number" min="4096" max="10485760" value="' +
      effective.maxBytes +
      '" required></label></fieldset>' +
      submit("Save tools"),
    async (d) => {
      const own = p.id === 1 || !!d.own;
      const next = { own };
      if (own) {
        for (const [key] of fields) next[key] = !!d[key];
        next.maxLines = Number(d.maxLines);
        next.maxBytes = Number(d.maxBytes);
      }
      await update("coding", { id: p.id, coding: next });
      toast("Coding tools updated");
    },
  );
  if (!form) trackSettings($("#dialogForm"));
  const own = modal.querySelector('[name="own"]');
  if (own) {
    own.onchange = () => ($("#policy").disabled = !own.checked);
    own.onchange();
  }
}

async function providers(form) {
  const managed = await api("providers");
  await api("models");
  await refresh(true);
  if (!form.isConnected || !modal.open || !owner()) return;
  const rows = managed
    .map(
      (p) =>
        '<div class="member"><div class="user"><strong>' +
        esc(p.name) +
        '</strong><small class="ellipsis">' +
        esc(p.baseUrl) +
        "</small><small>" +
        p.models
          .map((model) => modelDescription(p.name + "/" + model))
          .join("<br>") +
        (p.credential ? " · Key set" : "") +
        "</small></div>" +
        button("provider-limits", "Limits", "", p.name, "outline") +
        button("remove-provider", "Remove", "", p.name, "danger") +
        "</div>",
    )
    .join("");
  const provisioned = state.models.filter(
    (m) => !managed.some((p) => m.startsWith(p.name + "/")),
  );
  settingsPanel(
    "providers",
    "Providers",
    "<p>Choose a provider you trust with your project. It receives prompts, attachments and tool results. Switching providers can also send earlier session history to the new one.</p>" +
      (state.models.length && !state.missingDefault
        ? "<p>Server default · " + modelDescription(state.models[0]) + "</p>"
        : "") +
      (state.modelError
        ? '<p class="dim">' + esc(state.modelError) + "</p>"
        : "") +
      (provisioned.length
        ? "<div><h3>From models.json</h3><p>" +
          provisioned.map(modelDescription).join("<br>") +
          "</p></div>"
        : "") +
      rows +
      (state.jev?.project && ["project", "session"].includes(item()?.kind)
        ? button(
            "jev-settings",
            "TypeSafe · Ask Jev · " + (jevSummary(state.jev) ? "On" : "Off"),
          )
        : "") +
      (state.models.length
        ? button("provider-check", "Check connection", "link")
        : "") +
      button("add-provider", "Add provider", "plus", "", "row primary"),
  );
}
async function checkProvider() {
  const form = $("#dialogForm");
  const targets = await api("provider-targets");
  if (!form.isConnected || !modal.open || !owner()) return;
  if (!targets.length) throw new Error("Choose a configured model.");
  providerStep(
    "Check connection",
    '<label>Model<select name="name">' +
      targets
        .map((t) =>
          opt(t.name, modelTitle(t.name) + " · " + t.name, targets[0].name),
        )
        .join("") +
      '</select></label><p>Destination</p><p id="providerEndpoint" class="dim"></p>' +
      "<p>Send “Reply OK.” with a limit of 16 output tokens. Your provider may charge for this request. No workspace content or tools are sent.</p>" +
      submit("Send check"),
    async ({ name }) => {
      const { endpoint, catalog } = targets.find((t) => t.name === name);
      picker.disabled = true;
      $("#modalError").hidden = true;
      const save = modal.querySelector('[type="submit"]');
      save.textContent = "Checking…";
      try {
        let { pending } = await api("check-provider", {
          kind: "start",
          name,
          folder: endpoint,
          token: catalog,
        });
        while (pending) {
          await new Promise((resolve) => setTimeout(resolve, 125));
          ({ pending } = await api("check-provider", {
            kind: "status",
            token: pending,
          }));
        }
        if (modal.open && picker.isConnected) {
          modal.close();
          toast("Connection verified");
        }
      } catch (error) {
        if (modal.open && picker.isConnected) throw error;
      } finally {
        save.textContent = "Send check";
        picker.disabled = false;
      }
    },
    "provider-check",
  );
  const picker = modal.querySelector('[name="name"]');
  picker.onchange = () => {
    $("#providerEndpoint").textContent = targets.find(
      (t) => t.name === picker.value,
    ).endpoint;
    $("#modalError").hidden = true;
  };
  picker.onchange();
}
function thinkingField(mode = "") {
  return (
    '<label id="thinkingMode">Thinking mode<select name="thinking">' +
    opt("", "Automatic", mode) +
    opt("adaptive", "Adaptive", mode) +
    opt("manual", "Manual budget", mode) +
    "</select></label>"
  );
}
function limitFields({ contextWindow = 32768, maxTokens = 8192 } = {}) {
  return (
    '<label>Apply token preset<select id="limitPreset"><option value="">Keep current values</option><option value="compact">8,192 context · 2,048 output</option><option value="standard">32,768 context · 8,192 output</option></select></label>' +
    '<label>Context window (tokens)<input type="number" min="2048" max="2000000" name="contextWindow" required value="' +
    contextWindow +
    '"></label><label>Maximum output tokens<input type="number" min="64" max="128000" name="maxTokens" required value="' +
    maxTokens +
    '"></label><p class="dim">These limits apply to all models on this provider. Leave room for prompts, tools and history.</p>'
  );
}
function bindPresets() {
  const preset = $("#limitPreset");
  preset.onchange = () => {
    if (!preset.value) return;
    const compact = preset.value === "compact";
    modal.querySelector('[name="contextWindow"]').value = compact
      ? 8192
      : 32768;
    modal.querySelector('[name="maxTokens"]').value = compact ? 2048 : 8192;
    preset.value = "";
  };
}
function modelLimits(d) {
  return {
    contextWindow: Number(d.contextWindow),
    maxTokens: Number(d.maxTokens),
  };
}
function addProvider() {
  const formats = [
    [
      "openai-completions",
      "OpenAI-compatible chat",
      "https://api.openai.com/v1",
    ],
    ["openai-responses", "OpenAI Responses", "https://api.openai.com/v1"],
    ["anthropic-messages", "Anthropic Messages", "https://api.anthropic.com"],
  ];
  if (!owner()) return;
  providerStep(
    "Add model provider",
    "<p>Use a local server or hosted API. This provider can receive prompts, attachments, tool results and earlier session history.</p>" +
      input("Provider name") +
      '<label>API format<select name="kind">' +
      formats
        .map(([value, label]) => opt(value, label, formats[0][0]))
        .join("") +
      "</select></label>" +
      input("Base URL", "folder", formats[0][2]) +
      '<p class="dim">Use the base URL without the endpoint path. For local chat, try <code>http://127.0.0.1:1234/v1</code>.</p>' +
      input("Model IDs, separated by commas", "model") +
      '<p class="dim">Use the exact IDs from your provider. Choose models that support streaming and tool calls.</p>' +
      '<details open><summary>Advanced model settings</summary><div class="stack">' +
      limitFields() +
      '<label class="line"><input type="checkbox" name="reasoning">These models support thinking levels</label>' +
      thinkingField() +
      "</div></details>" +
      '<label>API key or $VARIABLE (optional)<input name="text" type="password" autocomplete="new-password"></label>' +
      '<p class="dim">Enter a variable set on the server, such as <code>$MODEL_API_KEY</code>. Pasted keys are stored in plain text in <code>providers.json</code>.</p>' +
      submit("Save provider"),
    async (d) => {
      try {
        await api("add-provider", {
          ...d,
          ...modelLimits(d),
          flag: !!d.reasoning,
        });
      } catch (error) {
        if (d.text && error.message.includes(d.text))
          throw new Error("Check the provider details and credential.");
        throw error;
      }
      if (!picker.isConnected || !modal.open) return;
      modal.querySelector('[type="password"]').value = "";
      await refresh(true);
      if (!picker.isConnected || !modal.open) return;
      modal.close();
      toast("Provider added");
      prompt.focus();
    },
    "add-provider",
  );
  bindPresets();
  const picker = modal.querySelector('[name="kind"]');
  const url = modal.querySelector('[name="folder"]');
  const reasoning = modal.querySelector('[name="reasoning"]');
  const updateThinking = () => {
    const hidden = picker.value !== "anthropic-messages" || !reasoning.checked;
    $("#thinkingMode").hidden = hidden;
    modal.querySelector('[name="thinking"]').disabled = hidden;
  };
  reasoning.onchange = updateThinking;
  updateThinking();
  let edited = false;
  url.oninput = () => {
    edited = true;
  };
  picker.onchange = () => {
    if (!edited) url.value = formats.find((f) => f[0] === picker.value)[2];
    updateThinking();
  };
}

let choicesAtCursor = [],
  highlighted = 0,
  mentionStart = 0,
  suggestTimer,
  suggestSeq = 0;
function clearSuggestions() {
  clearTimeout(suggestTimer);
  suggestSeq++;
  choicesAtCursor = [];
  $("#mentions").hidden = true;
  $("#mentions").replaceChildren();
  prompt.setAttribute("aria-expanded", "false");
  prompt.removeAttribute("aria-activedescendant");
}
// Project settings, including trust, update the project row. Access and folder
// changes alter the same key, so an open list cannot outlive either.
function suggestionScope(source) {
  let place = source.byId.get(source.selected);
  while (place && place.kind !== "project")
    place = source.byId.get(place.parent);
  return source.folder + "\n" + (place?.id || 0) + "\n" + (place?.updated || 0);
}
// One insertion, deletion, substitution or adjacent swap, ignoring case.
function nearName(a, b) {
  a = a.toLowerCase();
  b = b.toLowerCase();
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    a.slice(i) === b.slice(i + 1) ||
    a.slice(i + 1) === b.slice(i) ||
    (a[i] === b[i + 1] &&
      a[i + 1] === b[i] &&
      a.slice(i + 2) === b.slice(i + 2))
  );
}
const sourceLabels = { project: "Project", builtin: "Built-in" };
const sourceLabel = (source = "project") => sourceLabels[source] || source;
const commandDetail = (c) =>
  sourceLabel(c.source) + (c.description ? " · " + c.description : "");
// A choice covers the draft only while its name still opens the text.
const chosenCommand = (text = prompt.value) =>
  picked && text.trim().split(/\s/, 1)[0] === picked.token
    ? picked.command
    : undefined;
// Built-in workflows name a mode. They can narrow the draft, never widen it,
// and a project command leaves the selected mode alone.
function chooseCommand(pick, token) {
  const builtin = pick.source === "builtin";
  picked = pick.command
    ? {
        token,
        command: pick.command,
        inspect: builtin && pick.mode === "review",
      }
    : null;
  if (!builtin) return;
  if (pick.mode === "review") mode = supportsReview() ? "review" : "inspect";
  else if (pick.mode === "inspect" || mode === "review") mode = "inspect";
}
const knownCommands = ["plan", "inspect"];
// A lone first path segment looks like a command. Never correct common roots.
const pathRoots =
  /^(?:applications|bin|boot|dev|etc|home|lib|library|media|mnt|opt|private|proc|root|run|sbin|srv|sys|system|tmp|users|usr|var|volumes)$/i;
function spellingHints(text, caret, names) {
  const match = /^([/@])([a-z0-9][\w.-]{2,119})(?=\s|$)/i.exec(text);
  // Wait for the whole token, so choosing a name replaces all of it.
  if (match?.[0].length !== caret) return [];
  const [, prefix, name] = match;
  if (prefix === "/" && (knownCommands.includes(name) || pathRoots.test(name)))
    return [];
  return names.filter((other) => nearName(name, other)).slice(0, 3);
}
function highlight(step) {
  const rows = $("#mentions").querySelectorAll("button");
  if (!rows.length) return;
  if (highlighted < 0 && step < 0) highlighted = 0;
  highlighted = (highlighted + step + rows.length) % rows.length;
  [...rows].forEach((el, i) => {
    el.classList.toggle("chosen", i === highlighted);
    el.setAttribute("aria-selected", String(i === highlighted));
  });
  prompt.setAttribute("aria-activedescendant", rows[highlighted].id);
  rows[highlighted].scrollIntoView({ block: "nearest" });
}
function selectSuggestion(index) {
  const pick = choicesAtCursor[index];
  if (!pick) return;
  const file = pick.kind === "document" && documentFile(pick);
  if (file) checkAttachments([file]);
  const token = (pick.kind === "template" ? "/" : "@") + pick.name;
  prompt.setRangeText(token + " ", mentionStart, prompt.selectionStart, "end");
  if (pick.kind === "template") chooseCommand(pick, token);
  saveTabDrafts();
  clearSuggestions();
  sizePrompt();
  renderComposer(item());
  if (file) attach([file]);
  prompt.focus();
}
prompt.addEventListener("blur", clearSuggestions);
$("#mentions").onpointerdown = (e) => e.preventDefault();
prompt.addEventListener("input", () => {
  clearSuggestions();
  if (!worker(item()) || item().running || !promptMode()) return;
  const value = prompt.value.slice(0, prompt.selectionStart);
  const match =
    /^\/([^\s/]*)$/.exec(value) || /(?:^|\s)@([^\s@]*)$/.exec(value);
  if (!match) return;
  const pos = value.length - match[1].length - 1,
    prefix = value[pos];
  const term = match[1].toLowerCase(),
    seq = suggestSeq;
  suggestTimer = setTimeout(
    () =>
      run(async () => {
        const picks = await api("suggestions", { id: selected });
        if (seq !== suggestSeq || document.activeElement !== prompt) return;
        if (prefix === "@")
          for (const d of state.rows.filter(
            (p) => p.kind === "document" && p.active,
          ))
            picks.push({ ...d, description: "Attach document" });
        const eligible = picks.filter(
          (c) =>
            (c.kind === "template") === (prefix === "/") &&
            (c.kind !== "skill" || pos === 0),
        );
        choicesAtCursor = eligible.filter((c) =>
          c.name.toLowerCase().includes(term),
        );
        const unknown = !choicesAtCursor.length;
        if (unknown && pos === 0) {
          const commands = eligible.filter((c) => c.kind !== "document");
          const near = spellingHints(
            prompt.value,
            value.length,
            commands.map((c) => c.name),
          );
          choicesAtCursor = commands.filter((c) => near.includes(c.name));
        }
        mentionStart = pos;
        highlighted = unknown ? -1 : 0;
        const box = $("#mentions");
        const missing =
          prefix === "/" ? "No matching commands" : "No matching mentions";
        const capped = picks.some((c) => c.capped)
          ? '<p role="status">First 100 project entries. Others may not be listed.</p>'
          : "";
        if (!choicesAtCursor.length) {
          box.innerHTML = '<p role="status">' + missing + "</p>" + capped;
          box.hidden = false;
          prompt.setAttribute("aria-expanded", "true");
          return;
        }
        box.innerHTML =
          (unknown
            ? '<p role="status">' + missing + ". Did you mean?</p>"
            : "") +
          choicesAtCursor
            .map(
              (c, i) =>
                '<button type="button" class="row" data-act="suggestion" data-id="' +
                i +
                '" id="pick' +
                i +
                '" role="option" aria-selected="false" tabindex="-1" title="' +
                esc(c.path || "") +
                '">' +
                icon(
                  c.kind === "document"
                    ? "file"
                    : c.kind === "template"
                      ? "chat"
                      : "terminal",
                ) +
                '<div class="user">' +
                ell(prefix + c.name) +
                '<small class="ellipsis">' +
                esc(c.kind === "document" ? c.description : commandDetail(c)) +
                "</small></div></button>",
            )
            .join("") +
          capped;
        box.hidden = false;
        prompt.setAttribute("aria-expanded", "true");
        if (!unknown) highlight(0);
      }),
    90,
  );
});
