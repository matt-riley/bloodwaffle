import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { pack, run, unpack } from "../scripts/ghcr-cache.mjs";

const key = "a".repeat(64);
const secret = "ghs_fixture_secret";

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "bw-ghcr-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function environment(
  root,
  event = "pull_request",
  head = "Owner/Repo",
  repository = "Owner/Repo",
) {
  writeFileSync(
    join(root, "event.json"),
    JSON.stringify({ pull_request: { head: { repo: { full_name: head } } } }),
  );
  return {
    GITHUB_EVENT_NAME: event,
    GITHUB_EVENT_PATH: join(root, "event.json"),
    GITHUB_REPOSITORY: repository,
    GITHUB_TOKEN: secret,
  };
}

// The parts of the OCI distribution API that the cache uses.
function fakeRegistry() {
  const blobs = new Map();
  const manifests = new Map();
  const requests = [];
  const fetch = async (target, { method = "GET", body } = {}) => {
    const url = new URL(target);
    assert.equal(url.origin, "https://ghcr.io");
    requests.push(method + " " + url.pathname);
    if (url.pathname === "/token") return Response.json({ token: "session" });
    const path = url.pathname.replace("/v2/owner/repo/ci-cache/", "");
    if (path === "blobs/uploads/")
      return new Response(null, {
        status: 202,
        headers: { location: "/v2/owner/repo/ci-cache/blobs/uploads/1" },
      });
    if (path === "blobs/uploads/1") {
      blobs.set(url.searchParams.get("digest"), Buffer.from(body));
      return new Response(null, { status: 201 });
    }
    const [kind, name] = path.split("/");
    const store = kind === "blobs" ? blobs : manifests;
    if (method === "PUT") {
      store.set(name, body);
      return new Response(null, { status: 201 });
    }
    if (!store.has(name)) return new Response(null, { status: 404 });
    return new Response(method === "HEAD" ? null : store.get(name));
  };
  return { fetch, blobs, manifests, requests };
}

function fixture(root) {
  const source = join(root, "waffle-ui");
  mkdirSync(join(source, "Resources.bundle", "empty"), { recursive: true });
  writeFileSync(join(source, "lib.a"), "archive");
  writeFileSync(join(source, "Resources.bundle", "tool"), "run");
  chmodSync(join(source, "Resources.bundle", "tool"), 0o755);
  return source;
}

test("a saved directory and executable restore exactly", async (t) => {
  const root = workspace(t);
  const env = environment(root);
  const registry = fakeRegistry();
  const source = fixture(root);
  const args = (action, path) => [action, "waffle-ui", key, path];
  const target = join(root, "restored");
  assert.equal(await run(args("restore", target), env, registry.fetch), false);
  assert.equal(await run(args("save", source), env, registry.fetch), true);
  assert.equal(await run(args("save", source), env, registry.fetch), false);
  assert.equal(await run(args("restore", target), env, registry.fetch), true);
  assert.equal(readFileSync(join(target, "lib.a"), "utf8"), "archive");
  assert(statSync(join(target, "Resources.bundle", "tool")).mode & 0o100);
  assert(existsSync(join(target, "Resources.bundle", "empty")));

  const file = join(root, "single");
  unpack(pack(join(source, "Resources.bundle", "tool")), file);
  assert.equal(readFileSync(file, "utf8"), "run");
  assert(statSync(file).mode & 0o100);
});

test("forks, dispatches and other events never reach the registry", async (t) => {
  const root = workspace(t);
  const source = fixture(root);
  for (const env of [
    environment(root, "workflow_dispatch"),
    environment(root, "push"),
    environment(root, "pull_request", "Fork/Repo"),
  ]) {
    const registry = fakeRegistry();
    for (const action of ["restore", "save"])
      assert.equal(
        await run([action, "waffle-ui", key, source], env, registry.fetch),
        false,
      );
    assert.deepEqual(registry.requests, []);
  }
});

test("errors and tampering are misses that leave no files", async (t) => {
  const root = workspace(t);
  const env = environment(root);
  const registry = fakeRegistry();
  await run(["save", "waffle-ui", key, fixture(root)], env, registry.fetch);
  const output = join(root, "output");
  const log = t.mock.method(console, "log", () => {});
  const restore = (fetch) =>
    run(
      ["restore", "waffle-ui", key, join(root, "target")],
      { ...env, GITHUB_OUTPUT: output },
      fetch,
    );
  for (const [digest] of registry.blobs)
    registry.blobs.set(digest, Buffer.from("tampered"));
  assert.equal(await restore(registry.fetch), false);
  assert.equal(
    await restore(async () => {
      throw new Error("offline");
    }),
    false,
  );
  assert.equal(
    await restore(async () => new Response(null, { status: 403 })),
    false,
  );
  assert.equal(existsSync(join(root, "target")), false);
  assert.equal(readFileSync(output, "utf8"), "cache-hit=false\n".repeat(3));
  const lines = log.mock.calls.map((call) => call.arguments.join(" ")).join();
  assert(!lines.includes(secret) && !lines.includes("session"), lines);
});

test("archives cannot write outside their target", (t) => {
  const root = workspace(t);
  const archive = (entries, body = "") => {
    const header = Buffer.from(JSON.stringify(entries));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    return gzipSync(Buffer.concat([length, header, Buffer.from(body)]));
  };
  const file = (name) => ({ name, type: "file", size: 1 });
  for (const name of ["../escape", "/escape", "a/../../escape", "a\\b", "."]) {
    const target = join(root, "target");
    assert.throws(
      () => unpack(archive([file(name), file("ok")], "xx"), target),
      /outside its target/,
    );
    assert.equal(existsSync(target), false);
  }
  assert.throws(
    () => unpack(archive([{ name: "a", type: "link" }]), join(root, "target")),
    /unknown entry/,
  );
  assert.deepEqual(readdirSync(root), []);
  symlinkSync("elsewhere", join(root, "link"));
  assert.throws(() => pack(join(root, "link")), /Only files/);
});
