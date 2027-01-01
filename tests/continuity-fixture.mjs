import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agent } from "./fixture.mjs";

// A fixed 30-turn session for requests that no longer fit. Every byte comes
// from here, so two servers can be compared at identical window sizes.
export const KINDS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
];
export const GOAL = "Build an export command for the waffle settings.";
export const CONSTRAINT =
  "Preserve the public exportWaffle() signature. Never rename it.";
export const CORRECTION = "Actually, write CSV instead of JSON.";
export const LAST = "Finish the last fix.";
export const HEADER = "[Earlier messages from people in this task";

const sse = (res, events) => {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const event of events)
    res.write("data: " + JSON.stringify(event) + "\n\n");
  res.end("data: [DONE]\n\n");
};

export function answer(res, body, { text = "", calls = [], signature } = {}) {
  if (body.input)
    return sse(res, [
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [
            ...(text
              ? [{ type: "message", content: [{ type: "output_text", text }] }]
              : []),
            ...calls.map(({ id, name, args }) => ({
              type: "function_call",
              call_id: id,
              name,
              arguments: JSON.stringify(args),
            })),
          ],
        },
      },
    ]);
  if (!body.stream_options) {
    const blocks = [
      ...(signature
        ? [{ type: "thinking", thinking: "private thought", signature }]
        : []),
      ...(text ? [{ type: "text", text }] : []),
      ...calls.map(({ id, name, args }) => ({
        type: "tool_use",
        id,
        name,
        input: args,
      })),
    ];
    return sse(res, [
      ...blocks.flatMap((content_block, index) => [
        { type: "content_block_start", index, content_block },
        { type: "content_block_stop", index },
      ]),
      {
        type: "message_delta",
        delta: { stop_reason: calls.length ? "tool_use" : "end_turn" },
      },
      { type: "message_stop" },
    ]);
  }
  const chunk = (delta, finish_reason = null) => ({
    choices: [{ index: 0, delta, finish_reason }],
  });
  sse(res, [
    ...(text ? [chunk({ content: text })] : []),
    ...calls.map(({ id, name, args }, index) =>
      chunk({
        tool_calls: [
          { index, id, function: { name, arguments: JSON.stringify(args) } },
        ],
      }),
    ),
    chunk({}, calls.length ? "tool_calls" : "stop"),
  ]);
}

// One shape for the three protocols: role, text, call IDs and results.
export function messages(body) {
  const system = body.instructions ?? body.system;
  const out = system ? [{ role: "system", text: system }] : [];
  for (const m of body.input ?? body.messages) {
    if (m.type === "function_call") {
      out.push({ role: "assistant", text: "", calls: [m.call_id] });
      continue;
    }
    if (m.type === "function_call_output") {
      out.push({ role: "tool", text: m.output, result: m.call_id });
      continue;
    }
    if (typeof m.content === "string") {
      out.push({
        role: m.role,
        text: m.content,
        calls: m.tool_calls?.map((c) => c.id),
        result: m.tool_call_id,
      });
      continue;
    }
    for (const part of m.content) {
      if (part.type === "tool_result")
        out.push({
          role: "tool",
          text: part.content,
          result: part.tool_use_id,
        });
      else if (part.type === "tool_use")
        out.push({ role: m.role, text: "", calls: [part.id] });
      else if (part.text !== undefined)
        out.push({ role: m.role, text: part.text });
    }
  }
  return out;
}

export const brief = (body) =>
  messages(body).find((m) => m.role === "user" && m.text.startsWith(HEADER))
    ?.text ?? "";

export const count = (text, part) => text.split(part).length - 1;

export function pairs(body) {
  const list = messages(body);
  assert.deepEqual(
    list.filter((m) => m.result).map((m) => m.result),
    list.flatMap((m) => m.calls ?? []),
  );
}

// A signature is valid only after exactly the input that produced it.
export function signer() {
  const issued = new Map();
  const fixed = ({ system, tools }) => JSON.stringify([system, tools]);
  let replayed = 0;
  return {
    get replayed() {
      return replayed;
    },
    sign(body) {
      for (const [i, m] of body.messages.entries())
        for (const part of m.content)
          if (part.type === "thinking") {
            replayed++;
            const source = issued.get(part.signature);
            assert(source, "unknown signature");
            assert.equal(fixed(body), fixed(source));
            assert.deepEqual(body.messages.slice(0, i), source.messages);
          }
      const signature = "signature-" + issued.size;
      issued.set(signature, body);
      return signature;
    },
  };
}

export const window = { contextWindow: 8192, maxTokens: 1024 };
export const inputBudget = ({ contextWindow, maxTokens }) =>
  contextWindow - maxTokens;
export const allowance = (w) => Math.min(1024, Math.floor(inputBudget(w) / 20));

export function promptAt(turn) {
  if (turn === 1) return GOAL;
  if (turn === 2) return CONSTRAINT;
  if (turn === 20) return CORRECTION;
  if (turn === 30) return LAST;
  return "Step " + turn + ". Show the next part of the plan.";
}

// Turns 5, 15 and 25 read a small file. Turn 30 reads a large one.
export async function thirty(t, kinds, options = {}) {
  const size = options.window ?? window;
  const seen = [];
  const signatures = signer();
  const fixture = await agent(t, {
    blank: true,
    executable: options.executable,
    onModel({ body, res, turn }) {
      const raw = JSON.stringify(body);
      seen.push({ body, bytes: Buffer.byteLength(raw) });
      const list = messages(body);
      const last = list.at(-1);
      const signature = body.max_tokens ? signatures.sign(body) : undefined;
      const step = last.text.match(/^Step (\d+)/)?.[1];
      if (last.role === "user" && (step % 10 === 5 || last.text === LAST))
        return answer(res, body, {
          signature,
          calls: [
            {
              id: "call_" + turn,
              name: "read",
              args: { path: last.text === LAST ? "large.txt" : "small.txt" },
            },
          ],
        });
      answer(res, body, {
        signature,
        text: "Reply " + turn + ". " + "Batter 漢🙂 settles. ".repeat(24),
      });
    },
  });
  await writeFile(join(fixture.folder, "small.txt"), "A small recipe.\n");
  await writeFile(join(fixture.folder, "large.txt"), "payload ".repeat(5000));
  for (const kind of kinds)
    await fixture.call("add-provider", {
      name: kind,
      kind,
      folder: fixture.providerBase,
      model: "coder",
      flag: kind === "anthropic-messages",
      ...size,
    });
  let id = 2;
  const turns = [];
  for (let turn = 1; turn <= 30; turn++) {
    const kind = kinds[(turn - 1) % kinds.length];
    const first = seen.length;
    ({ id } = await fixture.call("prompt", {
      id,
      text: promptAt(turn),
      model: kind + "/coder",
      thinking: kind === "anthropic-messages" ? "high" : "",
    }));
    const state = await fixture.done(id);
    assert.equal(state.events.at(-1).kind, "assistant", "turn " + turn);
    turns.push({ turn, state, requests: seen.slice(first) });
    await options.after?.({ turn, id, ...fixture });
  }
  return { ...fixture, id, seen, turns, signatures };
}
