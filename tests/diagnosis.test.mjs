import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { agent } from "./fixture.mjs";

async function until(fn, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(25);
  }
  throw new Error("Timed out waiting for condition");
}

async function doneWithApprovals(fx, id, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const s = await fx.call("state", { id });
    if (s.live?.dialogs?.length) {
      await fx.call("dialog", {
        id,
        name: s.live.dialogs[0].id,
        flag: true,
        token: s.live.turn,
      });
    }
    if (!s.rows.find((r) => r.id === id)?.running) return s;
    await delay(40);
  }
  throw new Error("Timed out waiting for approved turn");
}

function writeSSE(res, events) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const event of events) res.write(event);
  res.end();
}

function responsesStream(calls, text = "") {
  const out = [];
  if (calls) {
    for (const [index, c] of calls.entries()) {
      const id = "fc_" + index + "_" + c.id;
      out.push(
        "event: response.output_item.added\ndata: " +
          JSON.stringify({
            type: "response.output_item.added",
            output_index: index,
            item: {
              type: "function_call",
              id,
              call_id: c.id,
              name: c.name,
              arguments: "",
            },
          }) +
          "\n\n",
      );
      out.push(
        "event: response.function_call_arguments.delta\ndata: " +
          JSON.stringify({
            type: "response.function_call_arguments.delta",
            output_index: index,
            item_id: id,
            delta: JSON.stringify(c.args),
          }) +
          "\n\n",
      );
      out.push(
        "event: response.output_item.done\ndata: " +
          JSON.stringify({
            type: "response.output_item.done",
            output_index: index,
            item: {
              type: "function_call",
              id,
              call_id: c.id,
              name: c.name,
              arguments: JSON.stringify(c.args),
            },
          }) +
          "\n\n",
      );
    }
  } else {
    out.push(
      "event: response.output_item.added\ndata: " +
        JSON.stringify({
          type: "response.output_item.added",
          output_index: 0,
          item: {
            type: "message",
            id: "msg_0",
            role: "assistant",
            content: [],
          },
        }) +
        "\n\n",
    );
    out.push(
      "event: response.output_text.delta\ndata: " +
        JSON.stringify({
          type: "response.output_text.delta",
          output_index: 0,
          content_index: 0,
          delta: text,
        }) +
        "\n\n",
    );
  }
  out.push(
    "event: response.completed\ndata: " +
      JSON.stringify({
        type: "response.completed",
        response: {
          status: "completed",
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      }) +
      "\n\n",
  );
  return out;
}

function anthropicStream(calls, text = "") {
  const out = [
    "event: message_start\ndata: " +
      JSON.stringify({
        type: "message_start",
        message: {
          id: "msg_1",
          role: "assistant",
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      }) +
      "\n\n",
  ];
  let idx = 0;
  if (calls) {
    for (const c of calls) {
      out.push(
        "event: content_block_start\ndata: " +
          JSON.stringify({
            type: "content_block_start",
            index: idx,
            content_block: {
              type: "tool_use",
              id: c.id,
              name: c.name,
              input: {},
            },
          }) +
          "\n\n",
      );
      out.push(
        "event: content_block_delta\ndata: " +
          JSON.stringify({
            type: "content_block_delta",
            index: idx,
            delta: {
              type: "input_json_delta",
              partial_json: JSON.stringify(c.args),
            },
          }) +
          "\n\n",
      );
      out.push(
        "event: content_block_stop\ndata: " +
          JSON.stringify({ type: "content_block_stop", index: idx }) +
          "\n\n",
      );
      idx++;
    }
    out.push(
      "event: message_delta\ndata: " +
        JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "tool_use" },
          usage: { output_tokens: 5 },
        }) +
        "\n\n",
    );
  } else {
    out.push(
      "event: content_block_start\ndata: " +
        JSON.stringify({
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        }) +
        "\n\n",
    );
    out.push(
      "event: content_block_delta\ndata: " +
        JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text },
        }) +
        "\n\n",
    );
    out.push(
      "event: content_block_stop\ndata: " +
        JSON.stringify({ type: "content_block_stop", index: 0 }) +
        "\n\n",
    );
    out.push(
      "event: message_delta\ndata: " +
        JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 5 },
        }) +
        "\n\n",
    );
  }
  out.push('event: message_stop\ndata: {"type":"message_stop"}\n\n');
  return out;
}

function extractTrailingUserText(api, body) {
  if (api === "openai-completions") {
    const last = body.messages.at(-1);
    return last?.role === "user" && typeof last.content === "string"
      ? last.content
      : "";
  }
  if (api === "openai-responses") {
    const last = body.input.at(-1);
    return last?.role === "user" && typeof last.content === "string"
      ? last.content
      : "";
  }
  if (api === "anthropic-messages") {
    const last = body.messages.at(-1);
    if (last?.role !== "user" || !Array.isArray(last.content)) return "";
    const textPart = last.content.findLast((p) => p.type === "text");
    return textPart?.text ?? "";
  }
  return "";
}

for (const apiKind of [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
]) {
  test(`two revised failures emit one bounded diagnosis note on ${apiKind} with no extra dispatch`, async (t) => {
    const rawBodies = [];
    let releaseAdvisoryTurn;
    const advisoryGate = new Promise((resolve) => {
      releaseAdvisoryTurn = resolve;
    });
    const scripted = [
      [{ id: "c1", name: "read", args: { path: "app.mjs" } }],
      [
        {
          id: "c2",
          name: "edit",
          args: {
            path: "app.mjs",
            edits: [
              {
                oldText: "export const value = 0;",
                newText: "export const value = 1;",
              },
            ],
          },
        },
        { id: "c3", name: "bash", args: { command: "node --test" } },
      ],
      [
        {
          id: "c4",
          name: "edit",
          args: {
            path: "app.mjs",
            edits: [
              {
                oldText: "export const value = 1;",
                newText: "export const value = 2;",
              },
            ],
          },
        },
        { id: "c5", name: "bash", args: { command: "node --test" } },
      ],
      // Turn 4 receives the diagnosis note; then fixes the file and passes!
      [
        {
          id: "c6",
          name: "edit",
          args: {
            path: "app.mjs",
            edits: [
              {
                oldText: "export const value = 2;",
                newText: "export const value = 42;",
              },
            ],
          },
        },
        { id: "c7", name: "bash", args: { command: "node --test" } },
      ],
    ];

    const fx = await agent(t, {
      blank: true,
      toolPath: true,
      async onModel({ body, res, turn }) {
        rawBodies.push({
          turn,
          body,
          bytes: Buffer.byteLength(JSON.stringify(body)),
        });
        if (turn === 4) await advisoryGate;
        const calls = scripted[turn - 1];
        if (apiKind === "openai-completions") {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          const send = (delta, reason = null) =>
            res.write(
              "data: " +
                JSON.stringify({
                  id: "t",
                  object: "chat.completion.chunk",
                  created: 1,
                  model: "test-model",
                  choices: [{ index: 0, delta, finish_reason: reason }],
                }) +
                "\n\n",
            );
          send({ role: "assistant" });
          if (calls) {
            for (const [index, c] of calls.entries()) {
              send({
                tool_calls: [
                  {
                    index,
                    id: c.id,
                    type: "function",
                    function: {
                      name: c.name,
                      arguments: JSON.stringify(c.args),
                    },
                  },
                ],
              });
            }
            send({}, "tool_calls");
          } else {
            send({ content: "Recovered cleanly." });
            send({}, "stop");
          }
          res.end("data: [DONE]\n\n");
        } else if (apiKind === "openai-responses") {
          writeSSE(res, responsesStream(calls, "Recovered cleanly."));
        } else {
          writeSSE(res, anthropicStream(calls, "Recovered cleanly."));
        }
      },
    });

    await writeFile(join(fx.folder, "package.json"), "{}\n");
    await writeFile(join(fx.folder, "app.mjs"), "export const value = 0;\n");
    await mkdir(join(fx.dir, "../tools"));
    await writeFile(
      join(fx.dir, "../tools/node"),
      '#!/bin/sh\nif grep -q "value = 42" app.mjs; then echo "# tests 1"; echo "# pass 1"; exit 0; fi\necho "# tests 1"\necho "# fail 1"\nexit 1\n',
      { mode: 0o700 },
    );
    await writeFile(join(fx.folder, "app.sh"), "echo ok\n");
    await writeFile(
      join(fx.folder, "fail.sh"),
      "printf 'Command timed out.\\n'\nexit 1\n",
    );
    await writeFile(
      join(fx.folder, "mutate.sh"),
      "printf 'x\\n' >> app.sh\nexit 1\n",
    );
    await writeFile(
      join(fx.dir, "models.json"),
      JSON.stringify({
        defaultModel: "localtest/test-model",
        providers: {
          localtest: {
            baseUrl: fx.providerBase,
            api: apiKind,
            apiKey: "local-only",
            models: [
              {
                id: "test-model",
                name: "Test",
                reasoning: false,
                input: ["text"],
                contextWindow: 32768,
                maxTokens: 4096,
              },
            ],
          },
        },
      }),
    );
    await fx.call("models");

    const { id } = await fx.call("prompt", { id: 2, text: "Fix app.mjs" });

    // Invite a viewer (non-machine) to verify projection filtering.
    const { token: viewerInvite } = await fx.call("invite", {
      id,
      role: 1,
      name: "Viewer",
    });
    const { token: viewerToken } = await fx.api("", {
      op: "join",
      token: viewerInvite,
      name: "Viewer",
    });

    // Wait for turn 4 to be in flight with the visible advisory.
    await until(async () => {
      const s = await fx.call("state", { id });
      if (s.live?.dialogs?.length) {
        await fx.call("dialog", {
          id,
          name: s.live.dialogs[0].id,
          flag: true,
          token: s.live.turn,
        });
      }
      return s.live.advisory && rawBodies.length >= 4;
    });

    const ownerLive = await fx.call("state", { id });
    const viewerLive = await fx.api(viewerToken, { op: "state", id });
    assert.match(ownerLive.live.advisory, /Two revised fixes failed/);
    assert.equal(viewerLive.live.advisory, "");

    releaseAdvisoryTurn();
    const finalState = await doneWithApprovals(fx, id);

    // Exact dispatch count: 5 turns (read, fix1+fail, fix2+fail, fix3+pass, final answer) — zero extra dispatches.
    assert.equal(rawBodies.length, 5);
    assert.equal(
      extractTrailingUserText(apiKind, rawBodies[0].body),
      "Fix app.mjs",
    );
    assert.equal(extractTrailingUserText(apiKind, rawBodies[1].body), "");
    assert.equal(extractTrailingUserText(apiKind, rawBodies[2].body), "");

    // Turn 4 received the single bounded diagnosis note.
    const note = extractTrailingUserText(apiKind, rawBodies[3].body);
    assert.match(note, /^Diagnosis note: Two attempted fixes failed/);
    assert.ok(Buffer.byteLength(note) <= 320);

    // Turn 5 (after pass) did NOT receive another diagnosis note.
    assert.equal(extractTrailingUserText(apiKind, rawBodies[4].body), "");

    // Raw tool-error events are preserved verbatim without injecting the advisory text.
    const toolErrors = finalState.events.filter((e) => e.kind === "tool-error");
    assert.equal(toolErrors.length, 2);
    for (const ev of toolErrors) {
      assert.doesNotMatch(ev.text, /Diagnosis note:/);
      assert.match(ev.text, /Command exited with code/);
    }
    assert.equal(finalState.live.advisory, "");
  });
}

test("unchanged reruns, changed-input commands, denials and follow-up follow #206 rules", async (t) => {
  const seenTurns = [];
  let mode = "reruns";
  let step = 0;
  const fx = await agent(t, {
    respond(body) {
      step += 1;
      seenTurns.push({
        mode,
        step,
        trailing: extractTrailingUserText("openai-completions", body),
      });
      if (mode === "reruns") {
        // 3 identical failing bash calls without edits -> weaker note on step 4 only.
        if (step <= 3) {
          return {
            calls: [{ name: "bash", args: { command: "sh fail.sh" } }],
          };
        }
        return { text: "Done reruns" };
      }
      if (mode === "changed-inputs") {
        // Command mutates app.sh on every run -> uncertain revision, no two-fix note.
        if (step === 1)
          return { calls: [{ name: "read", args: { path: "app.sh" } }] };
        if (step === 2 || step === 3) {
          return {
            calls: [{ name: "bash", args: { command: "sh mutate.sh" } }],
          };
        }
        return { text: "Done changed-inputs" };
      }
      if (mode === "denial") {
        if (step <= 3) {
          return {
            calls: [{ name: "bash", args: { command: "echo blocked" } }],
          };
        }
        return { text: "Done denial" };
      }
      return { text: "Ok" };
    },
  });

  await writeFile(join(fx.folder, "app.sh"), "echo ok\n");
  await writeFile(
    join(fx.folder, "fail.sh"),
    "printf 'Command timed out.\\n'\nexit 1\n",
  );
  await writeFile(
    join(fx.folder, "mutate.sh"),
    "printf 'x\\n' >> app.sh\nexit 1\n",
  );

  // 1. Three unchanged reruns printing "Command timed out." -> weaker note, NEVER classified as host timeout.
  const s1 = await fx.call("prompt", { id: 2, text: "Test reruns" });
  await doneWithApprovals(fx, s1.id);
  const rerunNotes = seenTurns
    .filter((x) => x.mode === "reruns")
    .map((x) => x.trailing);
  assert.equal(rerunNotes[1], "");
  assert.equal(rerunNotes[2], "");
  assert.match(
    rerunNotes[3],
    /^Diagnosis note: The same call failed three times without changes\./,
  );
  assert.doesNotMatch(rerunNotes[3], /host timeout/i);

  // 2. Commands that mutate inputs yield no two-fix assertion.
  mode = "changed-inputs";
  step = 0;
  seenTurns.length = 0;
  const s2 = await fx.call("prompt", { id: 2, text: "Test changed inputs" });
  await doneWithApprovals(fx, s2.id);
  for (const entry of seenTurns.slice(1)) {
    assert.doesNotMatch(entry.trailing, /Diagnosis note:/);
  }

  // 3. Denied / disabled tool calls never produce a diagnosis note.
  mode = "denial";
  step = 0;
  seenTurns.length = 0;
  await fx.call("coding", {
    id: 2,
    coding: { own: true, read: true, write: true, edit: true, bash: false },
  });
  const s3 = await fx.call("prompt", { id: 2, text: "Test denial" });
  await fx.done(s3.id);
  for (const entry of seenTurns.slice(1)) {
    assert.equal(entry.trailing, "");
  }
});

test("host timeout on recognised check suggests narrowing the check", async (t) => {
  const notes = [];
  const fx = await agent(t, {
    toolPath: true,
    respond(body, turn) {
      notes.push(extractTrailingUserText("openai-completions", body));
      if (turn === 1)
        return { calls: [{ name: "read", args: { path: "app.sh" } }] };
      if (turn === 2) {
        return {
          calls: [
            {
              name: "edit",
              args: {
                path: "app.sh",
                edits: [{ oldText: "echo ok", newText: "if then" }],
              },
            },
            { name: "bash", args: { command: "bash -n app.sh", timeout: 1 } },
          ],
        };
      }
      if (turn === 3) {
        return {
          calls: [
            {
              name: "edit",
              args: {
                path: "app.sh",
                edits: [{ oldText: "if then", newText: "for in" }],
              },
            },
            { name: "bash", args: { command: "bash -n app.sh", timeout: 1 } },
          ],
        };
      }
      return { text: "Narrowed" };
    },
  });

  // Put a fake `bash` in toolPath that sleeps 3 seconds so `bash -n app.sh` hits the 1s host timeout!
  await writeFile(join(fx.folder, "app.sh"), "echo ok\n");
  await writeFile(
    join(fx.folder, "fail.sh"),
    "printf 'Command timed out.\\n'\nexit 1\n",
  );
  await writeFile(
    join(fx.folder, "mutate.sh"),
    "printf 'x\\n' >> app.sh\nexit 1\n",
  );
  const toolsDir = join(fx.dir, "..", "tools");
  await mkdir(toolsDir, { recursive: true });
  const fakeBash = join(toolsDir, "bash");
  await writeFile(fakeBash, "#!/bin/sh\nsleep 3\n", { mode: 0o755 });

  const { id } = await fx.call("prompt", { id: 2, text: "Check timeout" });
  await fx.done(id);
  assert.ok(notes.length >= 4);
  assert.equal(notes[1], "");
  assert.equal(notes[2], "");
  assert.match(
    notes[3],
    /^Diagnosis note: Two attempted fixes hit the host timeout/,
  );
  assert.match(notes[3], /narrower check/);
  assert.ok(Buffer.byteLength(notes[3]) <= 320);
});

test("steer and fresh follow-up reset diagnosis state", async (t) => {
  const notes = [];
  let holdSecond;
  const secondGate = new Promise((r) => {
    holdSecond = r;
  });
  const fx = await agent(t, {
    async respond(body, turn) {
      notes.push(extractTrailingUserText("openai-completions", body));
      if (turn === 1)
        return { calls: [{ name: "read", args: { path: "app.sh" } }] };
      if (turn === 2) {
        return {
          calls: [
            {
              name: "edit",
              args: {
                path: "app.sh",
                edits: [{ oldText: "echo ok", newText: "if then" }],
              },
            },
            { name: "bash", args: { command: "bash -n app.sh" } },
          ],
        };
      }
      if (turn === 3) {
        await secondGate;
        return {
          calls: [
            {
              name: "edit",
              args: {
                path: "app.sh",
                edits: [{ oldText: "if then", newText: "for in" }],
              },
            },
            { name: "bash", args: { command: "bash -n app.sh" } },
          ],
        };
      }
      return { text: "Steered done" };
    },
  });

  await writeFile(join(fx.folder, "app.sh"), "echo ok\n");
  await writeFile(
    join(fx.folder, "fail.sh"),
    "printf 'Command timed out.\\n'\nexit 1\n",
  );
  await writeFile(
    join(fx.folder, "mutate.sh"),
    "printf 'x\\n' >> app.sh\nexit 1\n",
  );
  const { id } = await fx.call("prompt", { id: 2, text: "Start fix" });
  await until(() => notes.length >= 3);

  // Steer while turn 3 is in flight; this clears the diagnosis streak from turn 2!
  await fx.call("steer", { id, text: "Change direction" });
  holdSecond();
  await fx.done(id);

  // None of the requests after steer should contain a two-fix diagnosis note.
  for (const n of notes) {
    assert.doesNotMatch(n, /Diagnosis note:/);
  }
});

test("change summaries separate direct edits from command observations", async (t) => {
  let step = 0;
  const modelBodies = [];
  const fx = await agent(t, {
    respond(body) {
      step += 1;
      modelBodies.push(body);
      if (step === 1)
        return {
          calls: [
            { name: "read", args: { path: "README.md" } },
            {
              name: "write",
              args: { path: "notes.md", content: "note body\n" },
            },
            {
              name: "write",
              args: {
                path: "src/app.mjs",
                content: "export const value = 1;\n",
              },
            },
          ],
        };
      if (step === 2)
        return {
          calls: [
            {
              name: "bash",
              args: { command: "printf 'observed\\n' > README.md" },
            },
          ],
        };
      return { text: "Done." };
    },
  });
  await writeFile(join(fx.folder, "README.md"), "before\n");
  await mkdir(join(fx.folder, "src"), { recursive: true });
  await fx.call("coding", {
    id: 2,
    coding: { own: true, read: true, write: true, edit: true, bash: true },
  });
  const started = await fx.call("prompt", { id: 2, text: "Change files" });
  const state = await doneWithApprovals(fx, started.id);
  const changes = state.events.filter((event) => event.kind === "changes");
  assert.equal(changes.length, 1);
  const event = changes[0];
  const detail = JSON.parse(event.detail);
  const direct = detail.direct.map((item) => item.path).sort();
  assert.deepEqual(direct, ["notes.md", "src/app.mjs"]);
  for (const entry of detail.direct) {
    assert.equal(entry.operation, "created");
    assert.equal(entry.origin, "tool");
    assert.equal(entry.confidence, "high");
    assert.equal(entry.complete, true);
    assert.equal(entry.before, "missing");
    assert.ok(entry.current && entry.revision);
  }
  assert.equal(detail.observed.length, 1);
  const observed = detail.observed[0];
  assert.equal(observed.path, "README.md");
  assert.equal(observed.operation, "modified");
  assert.equal(observed.origin, "observed");
  assert.equal(observed.confidence, "possible");
  assert.equal(observed.complete, true);
  assert.ok(observed.before !== observed.current);
  assert.match(event.text, /Edited · created · "notes.md"/);
  assert.match(
    event.text,
    /Observed during command · modified · observed · "README.md"/,
  );
  assert(
    !event.text.includes("note body") && !event.detail.includes("note body"),
  );
  assert(!event.text.includes("observed\\n"));
  const saved = await until(async () => {
    try {
      const stored = JSON.parse(
        await readFile(join(fx.dir, "site.json"), "utf8"),
      );
      return stored.places
        .find((place) => place.id === started.id)
        ?.events.find((item) => item.kind === "changes");
    } catch {
      return null;
    }
  });
  assert.equal(saved.detail, event.detail);
  assert.equal(saved.text, event.text);
  // A later read-only turn never appends a change summary.
  let readOnly = 0;
  const second = await agent(t, {
    respond() {
      readOnly += 1;
      return { text: "Answer only." };
    },
  });
  const readTurn = await second.call("prompt", {
    id: 2,
    text: "Explain something",
  });
  const secondState = await second.done(readTurn.id);
  assert(!secondState.events.some((item) => item.kind === "changes"));
  assert(readOnly >= 1);
  assert(modelBodies.length >= 2);
});
