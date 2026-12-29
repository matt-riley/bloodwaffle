import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { agent, until } from "./fixture.mjs";

const MiB = 1024 ** 2;
const seed = 66090;
const sizes = [
  { size: "small", revisions: 0, pageKiB: 0, attachments: 1, fileKiB: 1 },
  { size: "pilot", revisions: 4, pageKiB: 240, attachments: 2, fileKiB: 16 },
  { size: "stress", revisions: 16, pageKiB: 256, attachments: 6, fileKiB: 6 },
];
const workloads = [
  { editors: 1, turns: 0 },
  { editors: 1, turns: 1 },
  { editors: 2, turns: 3 },
];

export function distribution(values) {
  assert(values.length > 0 && values.every(Number.isFinite));
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p) => sorted[Math.ceil(sorted.length * p) - 1];
  return { p50: rank(0.5), p95: rank(0.95), max: sorted.at(-1) };
}

export function decision(runs) {
  const pilot = runs.filter(
    (r) =>
      r.version === "candidate" &&
      r.size === "pilot" &&
      r.turns === 3 &&
      r.editors === 2,
  );
  if (pilot.length !== 3) return "incomplete";
  const misses = pilot.filter(
    (r) =>
      r.peakMiB > 256 ||
      r.shutdown > 2000 ||
      ["edit", "read", "terminal"].some((key) => {
        const { p95, max } = distribution(r[key]);
        return max > 250 || p95 > (key === "edit" ? 100 : 50);
      }),
  );
  return misses.length >= 2 ? "prototype" : "retain";
}

function payload(index, kiB) {
  const block = "seed-" + seed + "-" + index + " ";
  const bytes = kiB * 1024;
  return block.repeat(Math.ceil(bytes / block.length)).slice(0, bytes);
}

async function peak(pid) {
  assert(Number.isSafeInteger(pid) && pid > 0);
  if (platform() === "darwin") {
    const bytes = Number(
      execFileSync(process.env.BW_MEMORY, [String(pid)], { encoding: "utf8" }),
    );
    assert(bytes > 0);
    return bytes / MiB;
  }
  const status = await readFile("/proc/" + pid + "/status", "utf8");
  return Number(status.match(/^VmHWM:\s+(\d+) kB$/m)[1]) / 1024;
}

async function elapsed(task) {
  const then = performance.now();
  await task();
  return performance.now() - then;
}

async function trial(t, version, bin, size, workload, repeat) {
  const { editors, turns } = workload;
  const { api, call, done, requests, token, dir, stop, start } = await agent(
    t,
    {
      executable: bin.cli,
      respond(_, turn) {
        return turn === 1
          ? { text: "Stored." }
          : { text: "Waiting", hold: true };
      },
    },
  );
  const site = join(dir, "site.json");
  const create = async (name, kind = "document") =>
    (await call("create", { id: 2, kind, name })).id;
  const archive = await create("Unrelated history");
  for (let i = 0; i < size.revisions; i++)
    await call("edit", {
      id: archive,
      version: i + 1,
      text: payload(i, size.pageKiB),
    });
  const files = Array.from({ length: size.attachments }, (_, i) => ({
    name: "notes-" + i + ".txt",
    data: Buffer.from(payload(i, size.fileKiB)).toString("base64"),
  }));
  const history = await call("prompt", {
    id: 2,
    text: "Archive the notes",
    files,
  });
  assert.equal((await done(history.id)).events.at(-1).text, "Stored.");
  const pair = await call("pair", { subject: 1 });
  const phone = await api("", { op: "join", kind: "login", token: pair.token });
  const docs = [
    { id: 3, token, version: 1 },
    { id: await create("Second editor"), token: phone.token, version: 1 },
  ];
  const chat = await create("Messages", "session");
  const jobs = [];
  for (let i = 0; i < turns; i++)
    jobs.push((await call("prompt", { id: 2, text: "Background " + i })).id);
  await until(() => requests.length === 1 + turns);
  const term = await call("term-open", { id: 2 });
  let serial = 0;
  async function echo(n) {
    // The marker is produced by printf, never by echoing its command.
    let text = "printf 'bw:%s\\n' " + n + "\r",
      output = "";
    const deadline = performance.now() + 5000;
    while (!output.includes("bw:" + n)) {
      const reply = await call("term", {
        id: 2,
        token: term.token,
        serial: ++serial,
        subject: 80,
        version: 24,
        text,
      });
      assert(
        !reply.ended && performance.now() < deadline,
        "Terminal did not answer",
      );
      text = "";
      output += Buffer.from(reply.data, "base64").toString();
      if (!output.includes("bw:" + n)) await delay(1);
    }
  }
  await echo(0);
  const edit = [],
    read = [],
    terminal = [],
    message = [];
  let bytes = 0;
  for (let i = 1; i <= 21; i++) {
    const doc = docs[(i - 1) % editors];
    doc.text = "Change " + i;
    const timings = await Promise.all([
      elapsed(() =>
        api(doc.token, {
          op: "edit",
          id: doc.id,
          version: doc.version++,
          text: doc.text,
        }),
      ),
      elapsed(async () =>
        assert.equal((await call("state", { id: 2 })).selected, 2),
      ),
      elapsed(() => echo(i)),
    ]);
    if (i === 1) continue;
    edit.push(timings[0]);
    read.push(timings[1]);
    terminal.push(timings[2]);
    bytes += (await stat(site)).size;
  }
  // Separate full-site message saves from the consecutive-edit cache.
  for (let i = 0; i < 5; i++) {
    message.push(
      await elapsed(() => call("message", { id: chat, text: "Entry " + i })),
    );
    bytes += (await stat(site)).size;
  }
  const active = (await call("state", { id: 2 })).rows.filter(
    (row) => row.running,
  );
  assert.equal(active.length, turns);
  const peakMiB = await peak(
    JSON.parse(await readFile(join(dir, "server.json"))).pid,
  );
  const shutdown = await elapsed(stop);
  const snapshot = JSON.parse(await readFile(site));
  const place = (id) => snapshot.places.find((p) => p.id === id);
  for (const doc of docs.slice(0, editors))
    assert.equal(place(doc.id).text, doc.text);
  assert.equal(place(chat).events.length, 5);
  assert.equal(place(archive).editions.length, size.revisions);
  const content = place(history.id).conversation[0].text;
  for (let i = 0; i < size.attachments; i++)
    assert(content.includes(payload(i, size.fileKiB)));
  const scratch = join(dir, "..", "scratch");
  await mkdir(scratch, { mode: 0o700 });
  const costs = JSON.parse(
    execFileSync(bin.probe, [site, scratch], { encoding: "utf8" }),
  );
  assert.equal(costs.length, 5);
  const siteBytes = (await stat(site)).size;
  for (const measure of costs) assert.equal(measure.bytes, siteBytes);
  await start();
  const restarted = JSON.parse(await readFile(site));
  assert.deepEqual(restarted.places, snapshot.places);
  for (const doc of docs.slice(0, editors))
    assert.equal((await call("state", { id: doc.id })).text, doc.text);
  for (const id of jobs) {
    const s = await call("state", { id });
    assert.equal(s.events.filter((e) => e.text === "Stopped.").length, 1);
    assert(!s.rows.find((row) => row.id === id).running);
  }
  assert.equal(requests.length, 1 + turns);
  return {
    version,
    size: size.size,
    ...workload,
    repeat,
    siteBytes,
    edit,
    read,
    terminal,
    message,
    bytes,
    peakMiB,
    shutdown,
    costs,
  };
}

async function run() {
  const runs = [];
  const versions = ["baseline", "candidate"];
  for (let repeat = 1; repeat <= 3; repeat++) {
    for (const size of sizes)
      for (const workload of workloads) {
        for (const version of versions) {
          const root = join(process.env.BW_STAGE, version);
          const cleanup = [];
          try {
            const result = await trial(
              { after: (fn) => cleanup.push(fn) },
              version,
              { cli: join(root, "bloodwaffle"), probe: join(root, "probe") },
              size,
              workload,
              repeat,
            );
            runs.push(result);
            console.log(
              version,
              size.size,
              workload.turns,
              "turns, run",
              repeat,
              "verified",
            );
          } finally {
            for (const fn of cleanup.reverse()) await fn();
          }
        }
        versions.reverse();
      }
  }
  const env = {
    os: platform(),
    kernel: release(),
    arch: arch(),
    cpu: cpus()[0].model,
    logical: cpus().length,
    ramGiB: Math.round(totalmem() / MiB / 1024),
    node: process.version,
  };
  const report = {
    env,
    seed,
    sizes,
    baseline: process.env.BW_BASELINE,
    candidate: process.env.BW_CANDIDATE,
    decision: decision(runs),
    runs,
  };
  await writeFile(
    "build/storage-bench.json",
    JSON.stringify(report, null, 2) + "\n",
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await run();
