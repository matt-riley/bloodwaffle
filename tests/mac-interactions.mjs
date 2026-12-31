// Each case gets its own extracted app process, actual local Blood server,
// empty home and synthetic provider. An app failure only ends that case.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { arch } from "node:os";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { agent, repository, until } from "./fixture.mjs";
import { mac, executable, interact } from "./mac-fixture.mjs";

async function mixedReply(t) {
  const site = await agent(t, {
    executable,
    respond: () => ({
      text: [
        "> Keep the release notes while checking the archive.",
        "- [x] Read the samples\n- [ ] Rebuild the test project",
        "Check each example in the same project before publishing. Retain the original until the replacement opens successfully.",
        "| Language | Result | Count | Notes |\n|---|---|---:|---|\n| Swift | Passed | 32 | Checked the whole workspace |\n| Blood || 4 | New tests |\n| Short |",
        '```swift\nlet name = "Scratch"\nprint(name)\n```',
      ].join("\n\n"),
    }),
  });
  const { id } = await site.call("prompt", {
    id: 2,
    text: "Which checks passed?",
  });
  await site.done(id);
  return { site, id };
}

test("native layout checks the live workspace, search and Settings", async (t) => {
  const { site, id } = await mixedReply(t);
  await site.call("profile", { name: "Layout owner" });
  await site.call("create", { id: 2, kind: "session", name: "First draft" });
  const invite = await site.call("invite", { id, role: 2 });
  const guest = await site.api("", {
    op: "join",
    token: invite.token,
    name: "Reviewer",
  });
  await site.api(guest.token, {
    op: "request",
    id,
    text: "Check the examples",
  });
  const report = await interact(site, "layout", id);
  assert.match(report, /Clipped control rejected/);
  const contrast = [...report.matchAll(/^Search contrast (\S+) ([\d.]+)$/gm)];
  assert.equal(contrast.length, 8);
  for (const [, scene, ratio] of contrast) {
    assert(Number(ratio) >= 4.5, scene);
    t.diagnostic(scene + " " + Number(ratio).toFixed(2) + ":1");
  }
  for (const line of report.matchAll(/^Frame unavailable .+$/gm))
    t.diagnostic(line[0]);
  const ax = report.includes("Accessibility hierarchy unavailable")
    ? "unavailable"
    : "checked";
  if (ax === "unavailable")
    t.diagnostic(
      "AX access unavailable. Accessibility hierarchy checks remain open.",
    );
  else assert.match(report, /Accessibility hierarchy checked/);
  const output = process.env.BW_LAYOUT_OUTPUT;
  if (!output) return;
  assert(isAbsolute(output), "Use a new absolute capture directory");
  const source = join(dirname(site.dir), "captures");
  const frames = JSON.parse(
    await readFile(join(source, "frames.json"), "utf8"),
  );
  const expected = [];
  for (const appearance of ["light", "dark"]) {
    for (const width of [810, 876, 1190, 1440]) {
      for (const scene of ["mixed", "empty"])
        expected.push(scene + "-" + width + "-" + appearance);
      if (width === 810 || width === 1190) {
        expected.push("search-" + width + "-" + appearance);
        for (const scene of ["mixed", "search"])
          expected.push(scene + "-" + width + "-" + appearance + "-contrast");
      }
    }
    for (const width of [520, 760]) {
      for (const page of [
        "account",
        "agent",
        "coding-tools",
        "drafts",
        "people-and-groups",
        "providers",
      ])
        expected.push("settings-" + width + "-" + appearance + "-" + page);
    }
  }
  assert.deepEqual(
    frames.map(({ file }) => file).sort(),
    expected.map((name) => name + ".png").sort(),
  );
  const digest = async (file) =>
    createHash("sha256")
      .update(await readFile(join(mac, file)))
      .digest("hex");
  const metadata = {
    revision: process.env.BW_LAYOUT_REVISION ?? "unrecorded",
    app: await digest("Bloodwaffle"),
    server: await digest("bloodwaffle-server"),
    os: execFileSync("/usr/bin/sw_vers", ["-productVersion"], {
      encoding: "utf8",
    }).trim(),
    osBuild: execFileSync("/usr/bin/sw_vers", ["-buildVersion"], {
      encoding: "utf8",
    }).trim(),
    architecture: arch(),
    locale: "en-GB",
    timeZone: "UTC",
    role: "local owner",
    ax,
    mode: "hidden AppKit windows",
    searchHighlight: "simulated pale yellow",
    markerContrast: Object.fromEntries(
      contrast.map(([, scene, ratio]) => [scene, Number(ratio)]),
    ),
    unavailableFrames: [...report.matchAll(/^Frame unavailable (.+)$/gm)].map(
      ([, size]) => size,
    ),
    increaseContrast: "appearance override",
    keyWindow: frames.some(({ key }) => key) ? "observed" : "unavailable",
    unverified: [
      "VoiceOver",
      "Full Keyboard Access",
      "physical displays",
      "system accent",
      "system text size",
      "Increase Contrast",
      "Reduce Motion",
      "Reduce Transparency",
      "other macOS versions",
    ],
    frames,
  };
  await mkdir(output, { mode: 0o700 });
  for (const { file } of frames) {
    assert.match(file, /^[a-z0-9-]+[.]png$/);
    await copyFile(join(source, file), join(output, file));
  }
  await writeFile(
    join(output, "manifest.json"),
    JSON.stringify(metadata, null, 2) + "\n",
  );
});

describe("mac interactions", { concurrency: 3 }, () => {
  test("Session rename edits the full pinned title without changing its duplicate", async (t) => {
    const site = await agent(t, { executable });
    const name = "Review design notes ".repeat(6).trim();
    const create = () => site.call("create", { id: 2, kind: "session", name });
    const { id } = await create();
    const duplicate = await create();
    await site.call("pin", { id, flag: true });
    await interact(site, "rename", id);
    const { rows } = await site.call("state", { id });
    assert.equal(rows.find((row) => row.id === id).name, "Team review");
    assert.equal(rows.find((row) => row.id === duplicate.id).name, name);
  });

  test("Workspace shows a mixed reply and keeps the selected draft through conversation text size changes", async (t) => {
    const { site, id } = await mixedReply(t);
    await interact(site, "reading", id);
  });

  test("Composer preserves the insertion point across resizing and sends only on explicit Command-Return", async (t) => {
    const site = await agent(t, { executable });
    const { id } = await site.call("create", {
      id: 2,
      kind: "session",
      name: "Compose",
    });
    await interact(site, "composer", id);
    const state = await site.done(id);
    assert.deepEqual(
      state.events
        .filter(({ kind }) => kind === "message")
        .map(({ text }) => text),
      ["First line\nSecond line"],
    );
  });

  test("a revealed message stays in view through compact and wide layouts", async (t) => {
    const site = await agent(t, { executable });
    const { id } = await site.call("create", {
      id: 2,
      kind: "session",
      name: "Release checklist",
    });
    for (let i = 0; i < 82; ++i) {
      await site.call("message", {
        id,
        requestId: "review-" + i,
        text:
          `Change ${i}. ` +
          "A note about the release test. Follow the remaining checks before sharing the project. " +
          "Review the changes. ".repeat((i + 1) % 13),
      });
    }
    await interact(site, "readingAnchor", id);
  });

  test("twenty reads disclose distinct outputs across a conversation refresh", async (t) => {
    const site = await agent(t, {
      executable,
      respond: (_body, n) =>
        n === 1
          ? {
              calls: Array.from({ length: 20 }, (_, i) => ({
                name: "read",
                args: { path: "sample-" + i + ".txt" },
              })),
            }
          : { text: "Finished" },
    });
    for (let i = 0; i < 20; ++i) {
      await writeFile(join(site.folder, "sample-" + i + ".txt"), "File " + i);
    }
    await site.call("coding", { id: 2, coding: { own: true, read: true } });
    const { id } = await site.call("prompt", { id: 2, text: "Read the files" });
    const state = await site.done(id);
    assert.equal(state.events.filter((e) => e.kind === "tool").length, 20);
    await interact(site, "grouping", id);
    await interact(site, "groupingCompact", id);
  });

  test("code wraps locally and copies the original source through a private pasteboard", async (t) => {
    await interact(await agent(t, { executable }), "code");
  });

  test("reading a previous prompt survives a streamed fence, another message and interruption", async (t) => {
    const finalFragment = Promise.withResolvers();
    const site = await agent(t, {
      executable,
      async onModel({ res, turn }) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        function send(content, reason = null) {
          res.write(
            "data: " +
              JSON.stringify({
                id: "stream",
                object: "chat.completion.chunk",
                created: 1,
                model: "test-model",
                choices: [
                  { index: 0, delta: { content }, finish_reason: reason },
                ],
              }) +
              "\n\n",
          );
        }
        if (turn === 1) {
          send("First answer", "stop");
          res.end("data: [DONE]\n\n");
          return;
        }
        send("# Result\n\n```swift\nlet value = ");
        await until(async () =>
          (await site.call("state", { id })).events.some(
            (event) => event.text === "Begin stream",
          ),
        );
        for (let i = 1; i <= 20; ++i) {
          send("\n// Update " + i + " " + "sample ".repeat(6));
          if (i === 10) {
            await site.call("message", { id, text: "New team message" });
          }
          await delay(310);
        }
        send("\n```\n\nFinal fragment");
        finalFragment.resolve();
      },
    });
    const { id } = await site.call("prompt", {
      id: 2,
      text: "Review these changes.\n".repeat(12),
    });
    await site.done(id);
    for (let i = 1; i <= 24; ++i) {
      await site.call("message", {
        id,
        text: "Sample " + i + " " + "Check the changes. ".repeat(6),
      });
    }
    await site.call("prompt", { id, text: "Continue the review" });
    const active = await until(async () => {
      const state = await site.call("state", { id });
      return state.live.partial && state;
    });
    const interruption = (async () => {
      // The app asks to interrupt only after reading the last fragment. Keep
      // launch, prompt navigation and the paced stream out of this deadline.
      await finalFragment.promise;
      await until(async () =>
        (await site.call("state", { id })).events.some(
          (event) => event.text === "Interrupt now",
        ),
      );
      await site.call("abort", { id, token: active.live.turn });
    })();
    await Promise.all([interact(site, "stream", id), interruption]);
    const state = await site.done(id);
    const answer = state.events.find((event) =>
      event.text.startsWith("[Interrupted response]"),
    );
    assert.ok(answer.text.includes("Final fragment"));
    assert.equal(state.events.at(-1).text, "Stopped.");
  });

  for (const scenario of ["decision", "decisionInline"])
    test(
      "A pending tool leaves the prompt active and requires a separate review " +
        scenario,
      async (t) => {
        const site = await agent(t, {
          executable,
          respond: (_body, n) =>
            n === 1
              ? {
                  calls: [
                    {
                      name: "write",
                      args: {
                        path: "long.txt",
                        content: "One line of a long write.\n".repeat(90),
                      },
                    },
                  ],
                }
              : { text: "Finished" },
        });
        await site.call("coding", {
          id: 2,
          coding: { own: true, confirm: true },
        });
        const { id } = await site.call("create", {
          id: 2,
          kind: "session",
          name: "Review a write",
        });
        await interact(site, scenario, id);
        const state = await site.done(id);
        assert.equal(
          state.events.filter(({ kind }) => kind === "tool-error").length,
          1,
        );
        assert.equal(
          state.events.filter(({ kind }) => kind === "tool").length,
          0,
        );
        assert.equal(
          state.events.filter(({ kind }) => kind === "prompt").length,
          1,
        );
        assert.equal(
          state.events.filter(({ kind }) => kind === "message").length,
          0,
        );
      },
    );

  test("A collaborator review loses stale evidence when another reviewer resolves it", async (t) => {
    const site = await agent(t, { executable });
    const { id } = await site.call("create", {
      id: 2,
      kind: "session",
      name: "Request review",
    });
    const invite = await site.call("invite", { id, role: 2 });
    const guest = await site.api("", {
      op: "join",
      token: invite.token,
      name: "Reviewer",
    });
    await site.api(guest.token, {
      op: "request",
      id,
      text: "Check the examples",
    });
    await interact(site, "requestReview", id);
    const state = await site.done(id);
    assert.deepEqual(
      state.events.map(({ kind }) => kind),
      ["dismissed"],
    );
  });

  test("Plan review keeps the draft and invalidates a changed revision", async (t) => {
    const site = await agent(t, {
      executable,
      respond: () => ({ text: "# Release\n## Verification\n- Check v1" }),
    });
    const { id } = await site.call("plan", { id: 2, text: "Plan the release" });
    const state = await site.done(id);
    const document = state.actions.find((action) => action.op === "open").id;
    await site.call("edit", {
      id: document,
      version: 1,
      text: "# Release\n## Verification\n- Check v2",
    });
    await interact(site, "planReview", id);
    const after = await site.done(id);
    assert.equal(after.rows.find((row) => row.id === document).version, 3);
    assert.equal(after.status, "Planning · Read-only tools");
    assert.equal(
      after.events.some((event) => event.text.includes("Approved plan")),
      false,
    );
    assert.equal(
      after.events.some((event) => event.text === "Keep my discussion"),
      false,
    );
  });

  test("ApprovalView approves exactly one harmless fixture command", async (t) => {
    const site = await agent(t, {
      executable,
      respond: (_body, n) =>
        n === 1
          ? {
              calls: [
                {
                  name: "bash",
                  args: { command: "printf interaction-fixture" },
                },
              ],
            }
          : { text: "Finished" },
    });
    await site.call("coding", { id: 2, coding: { own: true, confirm: true } });
    const { id } = await site.call("prompt", {
      id: 2,
      text: "Ask before printing",
    });
    await until(async () => (await site.call("state", { id })).live.dialogs[0]);
    await interact(site, "approval", id);
    const state = await site.done(id);
    const tools = state.events.filter(
      (event) => event.kind === "tool" || event.kind === "tool-error",
    );
    assert.equal(tools.length, 1);
    assert.equal(tools[0].kind, "tool");
    assert.equal(tools[0].text.trim(), "interaction-fixture");
  });

  test("ChangesView cancels staging with the same selection and index", async (t) => {
    const site = await agent(t, { executable });
    const git = await repository(site.folder);
    await unlink(join(site.folder, "extra.txt"));
    git("reset", "--quiet", "HEAD", "--", "note.txt");
    const index = join(site.folder, ".git", "index");
    const before = await readFile(index);
    await interact(site, "staging");
    assert.deepEqual(await readFile(index), before);
    assert.match(git("diff", "--", "note.txt").toString(), /\+Another/);
  });

  test("WorkspaceWindow cancels close with both drafts intact", async (t) => {
    await interact(await agent(t, { executable }), "close");
  });

  test("Settings stays with its workspace and retains rejected tool limits", async (t) => {
    const site = await agent(t, { executable });
    await interact(site, "settings");
  });

  test("AccountView blocks sign-out while a draft is open", async (t) => {
    const site = await agent(t, { executable });
    await interact(site, "account");
    assert.equal((await site.call("state", { id: 2 })).who, 1);
  });

  test("DocumentEditor isolates title and body undo and opens Find", async (t) => {
    await interact(await agent(t, { executable }), "document");
  });

  test("ProjectFileEditor routes Find and Undo to the active split pane", async (t) => {
    const site = await agent(t, { executable });
    for (const dir of ["Sources", "Tests"]) await mkdir(join(site.folder, dir));
    const paths = ["Sources/main.swift", "Tests/main.swift"];
    for (const path of paths)
      await writeFile(join(site.folder, path), "// " + path + "\n");
    await interact(site, "split");
    for (const path of paths)
      assert.equal(
        await readFile(join(site.folder, path), "utf8"),
        "// " + path + "\n",
      );
  });

  test("Terminal keeps the live shell across zoom, maximise, restore and a cancelled End", async (t) => {
    const site = await agent(t, { executable });
    await interact(site, "terminal");
    assert.equal(
      await readFile(join(site.folder, "terminal-session"), "utf8"),
      "kept\n",
    );
  });
});
