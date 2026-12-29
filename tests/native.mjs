import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setup, repository } from "./fixture.mjs";

test("native store drives an isolated Blood server and streaming model", async (t) => {
  const turns = [];
  const { link, base, providerBase, requests, folder } = await setup(t, {
    blank: true,
    respond(body, _n, req) {
      turns.push({
        authorized:
          req.headers.authorization === "Bearer disposable-server-only",
        model: body.model,
        effort: body.reasoning_effort,
        tools: body.tools?.map((tool) => tool.function.name) ?? [],
      });
      const prompt = body.messages.at(-1).content;
      if (prompt === "Plan the release") return { text: "# Release\n\nDraft" };
      if (prompt.endsWith("Revise the release")) {
        return { text: "# Release\n\n## Verification\n- Test again" };
      }
      if (body.messages.at(-1).content === "Review tools") {
        return {
          calls: [
            { name: "read", args: { path: "note.txt" } },
            {
              name: "edit",
              args: {
                path: "note.txt",
                edits: [
                  { oldText: "New line\n", newText: "Approved\n" },
                  { oldText: "Another\n", newText: "Second\n" },
                ],
              },
            },
            {
              name: "write",
              args: {
                path: "declined.txt",
                content: "api_key=fixture_value\n",
              },
            },
          ],
        };
      }
    },
  });
  await repository(folder);
  const samples = join(folder, "Samples");
  await mkdir(samples);
  await writeFile(join(samples, "empty"), "");
  await writeFile(join(samples, "résumé.txt"), "A λ and a waffle 🧇\n");
  await writeFile(join(samples, "binary"), Buffer.from([0, 1, 2]));
  await writeFile(join(samples, "large"), Buffer.alloc(512 * 1024 + 1, 65));
  await writeFile(
    join(samples, "edit.swift"),
    'let title = "🧇" // café\r\nlet count = 42\r\n',
  );
  await writeFile(join(folder, "recovery.swift"), "let original = true\r\n");
  await writeFile(join(folder, "watch.swift"), "original\r\n");
  const binary = "build/native-integration";
  execFileSync("xcrun", [
    "--sdk",
    "macosx",
    "swiftc",
    "-swift-version",
    "6",
    "-parse-as-library",
    // The test executable is built from scratch. Parse the Swift sources
    // together while retaining debug checks and preconditions.
    "-whole-module-optimization",
    "-Onone",
    "mac/Swift/Models/Workspace.swift",
    "mac/Swift/Models/WorkspaceLayout.swift",
    "mac/Swift/Services/DraftArchive.swift",
    "mac/Swift/Models/ProjectFiles.swift",
    "mac/Swift/Models/ProjectNavigation.swift",
    "mac/Swift/Stores/TerminalSession.swift",
    "mac/Swift/Models/ToolReview.swift",
    "mac/Swift/Models/GitReview.swift",
    "mac/Swift/Models/GitSync.swift",
    "mac/Swift/Services/GitSyncRepository.swift",
    "mac/Swift/Services/GitSyncActions.swift",
    "mac/Swift/Services/GitProcess.swift",
    "mac/Swift/Services/GitRepository.swift",
    "mac/Swift/Models/AgentSettings.swift",
    "mac/Swift/Services/WorkspaceAPI.swift",
    "mac/Swift/Models/SourceSyntax.swift",
    "mac/Swift/Views/EditorTextView.swift",
    "mac/Swift/Views/ProjectEditorHost.swift",
    "mac/Swift/Models/ThreeWayMerge.swift",
    "mac/Swift/Services/ProjectFileWatcher.swift",
    "mac/Swift/Stores/EditorTab.swift",
    "mac/Swift/Stores/EditorTabs.swift",
    "mac/Swift/Stores/WorkspaceStore.swift",
    "tests/NativeIntegration.swift",
    "tests/WorkspaceRestoration.swift",
    "tests/DraftRecovery.swift",
    "tests/FileWatching.swift",
    "tests/GitChanges.swift",
    "tests/GitSyncIntegration.swift",
    "-o",
    binary,
  ]);
  await new Promise((resolve, reject) => {
    // Pass the one-use credential over stdin, never in argv or test output.
    const child = execFile(
      binary,
      {
        timeout: 120000,
        env: {
          ...process.env,
          HOME: join(folder, ".."),
          XDG_CONFIG_HOME: join(folder, "..", "config"),
        },
      },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || stdout || err.message));
        resolve();
      },
    );
    child.stdin.end([base + "/#owner=" + link, providerBase, ""].join("\n"));
  });
  const git = (...args) =>
    execFileSync("/usr/bin/git", args, {
      cwd: folder,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: join(folder, ".."),
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
  assert.equal(git("show", "HEAD:note.txt"), "Approved\nSecond\n");
  assert.equal(git("ls-tree", "-r", "--name-only", "HEAD"), "note.txt\n");
  assert.equal(
    await readFile(join(folder, "note.txt"), "utf8"),
    "Approved\nSecond\n",
  );
  assert.equal(
    await readFile(join(samples, "edit.swift"), "utf8"),
    'let title = "🧇" // café\r\nlet count = 43\r\n',
  );
  assert.equal(
    await readFile(join(folder, "recovery.swift"), "utf8"),
    "// unsaved\r\n// café 🧇\r\nlet original = true\r\n",
  );
  assert.equal(
    await readFile(join(folder, "watch.swift"), "utf8"),
    "closed\r\n",
  );
  await assert.rejects(stat(join(samples, "missing")), { code: "ENOENT" });
  assert.deepEqual(
    await readFile(join(samples, "binary")),
    Buffer.from([0, 1, 2]),
  );
  await assert.rejects(stat(join(folder, "declined.txt")), { code: "ENOENT" });
  assert.equal(
    requests.filter((messages) => messages.at(-1).content === "Review tools")
      .length,
    1,
  );
  const prompts = requests.map((messages) => messages.at(-1).content);
  assert.equal(
    prompts[0],
    "wait here",
    "team messages must not invoke a model",
  );
  const planning = prompts.indexOf("Plan the release");
  assert.ok(planning >= 0);
  for (const turn of turns.slice(planning, planning + 2)) {
    assert.ok(!turn.tools.includes("edit") && !turn.tools.includes("write"));
  }
  assert.match(
    prompts[planning + 1],
    /Revision request.*\nRevise the release$/,
  );
  assert.match(
    prompts[planning + 2],
    /^Implement this approved plan \(version 4\)[\s\S]*Test again\n- Native check 🧇$/,
  );
  assert.ok(turns[planning + 2].tools.includes("edit"));
  assert.equal(prompts.length, planning + 4);
  assert.ok(prompts.includes("Accepted request"));
  assert.ok(!prompts.includes("Declined request"));
  assert.ok(!JSON.stringify(requests).includes("fixture_value"));
  assert.deepEqual(
    turns.slice(0, 2).map((turn) => turn.model),
    ["test-model", "alternate"],
  );
  for (const turn of turns) {
    assert.ok(turn.authorized);
    assert.equal(turn.effort, "medium");
    assert.ok(turn.tools.includes("read"));
    assert.ok(!turn.tools.includes("bash"));
  }
  assert.match(requests[1][0].content, /Native settings integration/);
  assert.ok(!JSON.stringify(requests).includes("disposable-server-only"));
});
