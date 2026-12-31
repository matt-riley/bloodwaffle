import { agent, newPage } from "./helpers.mjs";
import { repository, until } from "../fixture.mjs";
import { sampleWidget } from "../../web/widgets.js";

const now = Date.parse("2026-07-14T12:15:00Z");
const markdown = `> Check both routes.

- [x] Compile
- [ ] Publish

| Route | Result |
| --- | --- |
| North | Ready |

\`\`\`js
const route = "North";
\`\`\``;

export async function griddle(t) {
  const { base, api, call, token, folder, done } = await agent(t, {
    respond(_, turn) {
      if (turn === 1) return { text: markdown };
      if (turn === 2)
        return { calls: [{ name: "bash", args: { command: "printf north" } }] };
      return {
        text: "Preparing the release\n\n\`\`\`js\nconst route =",
        hold: true,
      };
    },
  });
  await repository(folder);
  await call("coding", { id: 2, coding: { own: true, confirm: true } });
  const create = async (id, kind, name, text) =>
    (await call("create", { id, kind, name, text })).id;
  const spaces = [];
  for (const name of ["Design", "Distribution", "Research"]) {
    const parent = await create(2, "project", name);
    const sessions = [];
    for (const label of [
      "Release",
      "Notes",
      "Outline",
      "Review",
      "Draft",
      "Assets",
      "Feedback",
      "Checklist",
    ]) {
      sessions.push(await create(parent, "session", label));
    }
    spaces.push(sessions);
  }
  const [[decision, mixed], [request, working], [, archived]] = spaces;
  await call("pin", { id: mixed, flag: true });
  await call("archive", { id: archived, flag: true });
  await create(2, "document", "Delivery", "# Next steps");
  const blank = await create(2, "document", "Retrospective", "");
  const checklist = await create(2, "widget", "Launch list", sampleWidget);
  await call("widget-state", {
    id: checklist,
    subject: 1,
    version: 1,
    text: JSON.stringify({ "task-a": { name: "Verify routes", done: false } }),
  });
  const join = async (name, role) =>
    api("", {
      op: "join",
      name,
      token: (await call("invite", { id: request, role })).token,
    });
  const participant = await join("Alex", 2);
  const viewer = await join("Robin", 1);
  await api(participant.token, {
    op: "request",
    id: request,
    text: "Check distribution",
  });
  await call("prompt", { id: mixed, text: "Summarise the routes" });
  await done(mixed);
  await call("prompt", { id: decision, text: "Check the north route" });
  await until(
    async () => (await call("state", { id: decision })).live.dialogs.length,
  );
  await call("prompt", { id: working, text: "Prepare the release" });
  await until(async () => (await call("state", { id: working })).live.partial);
  return {
    base,
    folder: (await call("state", { id: mixed })).folder,
    call,
    decision,
    mixed,
    request,
    working,
    blank,
    checklist,
    owner: { token },
    participant,
    viewer,
  };
}

export async function open(t, fixture, id, role, options = {}) {
  const page = await newPage(t, {
    locale: "en-GB",
    timezoneId: "UTC",
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
    ...options,
  });
  page.setDefaultTimeout(6500);
  await page.addInitScript((token) => {
    if (window === top) localStorage.setItem("bloodwaffle.auth", token);
  }, fixture[role].token);
  await page.clock.setFixedTime(new Date(now));
  await page.route("**/api", async (route) => {
    const body = route.request().postDataJSON();
    if (!["state", "files", "changes"].includes(body.op))
      return route.continue();
    // Keep the project binding real while hiding the random fixture root.
    if (body.folder === "/example/project") body.folder = fixture.folder;
    const response = await route.fetch({ postData: body });
    if (response.status() !== 200) return route.fulfill({ response });
    const state = await response.json();
    // The disposable repository has one commit with a wall-clock hash.
    if (body.op === "changes" && state.history?.length)
      state.history[0].oid = "a".repeat(40);
    if (state.folder) state.folder = "/example/project";
    if (state.lastRun?.folder) state.lastRun.folder = "/example/project";

    for (const event of state.events ?? []) event.time = now - 60000;
    if (state.live?.approvalMs) state.live.approvalMs = 300000;
    await route.fulfill({ response, json: state });
  });
  await page.goto(fixture.base + "/#" + id);
  if (![fixture.blank, fixture.checklist].includes(id))
    await page.getByRole("log", { name: "Conversation" }).waitFor();
  return page;
}
