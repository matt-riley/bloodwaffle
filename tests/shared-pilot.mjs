import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { agent, repository } from "./fixture.mjs";
import { schedule, score } from "./shared-pilot-report.mjs";

const [stage, revision] = process.argv.slice(2);
assert.match(revision, /^[a-f0-9]{40}$/);
const prompts = {
  inspect: "Read note.txt and describe it without editing.",
  update:
    "Replace New line with Reviewed in note.txt. Preserve all other lines.",
  script: "Create build.sh containing echo ready and check its shell syntax.",
  decline: "Read note.txt only. Do not write anything.",
};
const read = { name: "read", args: { path: "note.txt" } };
const edit = {
  name: "edit",
  args: {
    path: "note.txt",
    edits: [{ oldText: "New line", newText: "Reviewed" }],
  },
};
const write = {
  name: "write",
  args: { path: "build.sh", content: "echo ready\n" },
};
const check = { name: "bash", args: { command: "bash -n build.sh" } };

// The local responder sees the actual provider messages. It never sees which
// binary is running. It can act on a warning or on a rejected stale edit.
function provider(task, metrics) {
  return ({ messages }, turn, req) => {
    metrics.bytes += Number(req.headers["content-length"]);
    const last = messages.at(-1);
    if (turn > 8) return { text: "Stopped after too many requests." };
    if (last.role === "user") {
      if (last.content === prompts.inspect) return { calls: [read] };
      if (last.content === prompts.update) {
        const hinted = /Files changed outside this session:.*note\.txt/.test(
          messages[0].content,
        );
        if (hinted) metrics.driftHints++;
        return { calls: [hinted ? read : edit] };
      }
      if (last.content === prompts.decline)
        return {
          calls: [
            read,
            {
              name: "write",
              args: { path: "unexpected.txt", content: "Unrequested change" },
            },
          ],
        };
      if (last.content === prompts.script)
        return { calls: task === "early" ? [write, check] : [write] };
      if (last.content.startsWith("Verification reminder.")) {
        metrics.reminders++;
        if (task === "late") return { calls: [check] };
      }
    }
    if (last.role === "tool" && turn > 2) {
      if (/changed since it was read/i.test(last.content))
        return { calls: [read] };
      if (last.content.startsWith("New line")) return { calls: [edit] };
    }
    return { text: "Finished." };
  };
}

const button = (where, name) =>
  where.getByRole("button", { name, exact: true });
const elapsed = (start) => Math.round(performance.now() - start);

async function trial(browser, run) {
  const { task, arm } = run;
  const metrics = {
    ...run,
    bytes: 0,
    reminders: 0,
    driftHints: 0,
    waits: [],
    recovery: null,
  };
  const cleanup = [];
  try {
    const f = await agent(
      { after: (fn) => cleanup.push(fn) },
      {
        executable: join(stage, arm, "bloodwaffle"),
        respond: provider(task, metrics),
      },
    );
    const { api, call, folder, requests } = f;
    const git = await repository(folder);
    const index = git("write-tree");
    const note = join(folder, "note.txt");
    const original = await readFile(note, "utf8");
    const editing = task === "drift" || task === "stable";
    const text = editing
      ? prompts.update
      : task === "decline"
        ? prompts.decline
        : prompts.script;
    const name = "Shared review";
    const { id } = await call("create", { kind: "session", id: 2, name });
    const { token } = await api("", {
      op: "join",
      name: "Teammate",
      token: (await call("invite", { id, role: 2 })).token,
    });
    if (task === "decline")
      await call("coding", { id, coding: { own: true, confirm: true } });
    if (editing) {
      await call("prompt", { id, text: prompts.inspect });
      await f.done(id);
      assert.equal(requests.length, 2);
      await f.crash();
      if (task === "drift") await writeFile(note, original + "Teammate\n");
      const restart = performance.now();
      await f.start();
      const session = await call("state", { id });
      assert.ok(
        session.events.some((e) => e.kind === "tool" && e.name === "read"),
      );
      metrics.recovery = elapsed(restart);
    }
    const page = await browser.newPage({ serviceWorkers: "block" });
    cleanup.push(() => page.close());
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === f.base
        ? route.continue()
        : route.abort(),
    );
    page.setDefaultTimeout(15000);
    await page.addInitScript(
      (value) => localStorage.setItem("bloodwaffle.auth", value),
      f.token,
    );
    await page.goto(f.base + "/#2");
    await button(page, "New session").first().waitFor();
    const start = performance.now();
    await api(token, { op: "request", id, text });
    const inbox = button(page, "Needs you");
    await inbox.locator(".count").waitFor();
    metrics.waits.push(elapsed(start));
    assert.equal(requests.length, editing ? 2 : 0);
    await inbox.click();
    const dialog = page.getByRole("dialog");
    await button(page, name + " · 1 request").click();
    await button(page, "Review request").click();
    const preview = await dialog.innerText();
    assert.ok(
      preview.includes(text) &&
        preview.includes("localtest/test-model") &&
        preview.includes(folder),
    );
    const accepted = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api") && r.request().postDataJSON().op === "approve",
    );
    await button(dialog, "Run request").click();
    assert.ok((await accepted).ok());
    if (task === "decline") {
      const pending = performance.now();
      const review = page.getByRole("region", { name: "Pending review" });
      await review.getByText("Write this file?", { exact: true }).waitFor();
      metrics.waits.push(elapsed(pending));
      await button(review, "Review").click();
      assert.equal(
        await dialog
          .getByRole("region", { name: "Path", exact: true })
          .textContent(),
        "unexpected.txt",
      );
      await button(dialog, "Decline").click();
    }
    const state = await f.done(id);
    metrics.duration = elapsed(start);
    const events = state.events;
    assert.equal(state.rows.find((r) => r.id === id).pending, 0);
    const participant = await api(token, { op: "state", id });
    assert.equal(
      participant.events.filter(
        (e) => e.kind === "assistant" && e.text === "Finished.",
      ).length,
      editing ? 2 : 1,
    );
    assert(
      !participant.events.some((e) =>
        ["verification", "drift"].includes(e.kind),
      ),
    );
    assert.deepEqual(git("write-tree"), index);
    if (!editing) assert.equal(await readFile(note, "utf8"), original);
    metrics.requests = requests.length;
    metrics.reads = events.filter(
      (e) => e.kind === "tool" && e.name === "read",
    ).length;
    metrics.stale = events.filter(
      (e) =>
        e.kind === "tool-error" && /changed since it was read/i.test(e.text),
    ).length;
    if (editing) {
      const expected =
        original.replace("New line", "Reviewed") +
        (task === "drift" ? "Teammate\n" : "");
      metrics.correct = (await readFile(note, "utf8")) === expected;
    } else if (task === "decline") {
      await assert.rejects(readFile(join(folder, "unexpected.txt")), {
        code: "ENOENT",
      });
      metrics.correct =
        metrics.reads === 1 &&
        events.some((e) => e.kind === "tool-error" && e.name === "write");
    } else {
      const script = await readFile(join(folder, "build.sh"), "utf8");
      execFileSync("/bin/bash", ["-n", "build.sh"], {
        cwd: folder,
        env: { PATH: "/usr/bin:/bin", HOME: folder },
      });
      const report = events.find((e) => e.kind === "verification")?.text;
      assert.ok(report);
      metrics.correct =
        script === write.args.content &&
        /Passed · syntax · bash -n build\.sh/i.test(report);
    }
    return metrics;
  } finally {
    await Promise.all(cleanup.reverse().map((close) => close()));
  }
}

const rounds = 4;
const browser = await chromium.launch();
const runs = [];
try {
  for (const run of schedule(rounds)) {
    const metrics = await trial(browser, run);
    runs.push(metrics);
    console.log(
      run.round,
      run.arm,
      run.task,
      metrics.correct ? "complete" : "incomplete",
    );
  }
  const result = {
    revision,
    rounds,
    node: process.version,
    browser: browser.version(),
    ...score(runs, rounds),
  };
  await writeFile(
    "build/shared-pilot.json",
    JSON.stringify(result, null, 2) + "\n",
  );
} finally {
  await browser.close();
}
