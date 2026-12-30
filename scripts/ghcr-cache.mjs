// A content-addressed cache for same-repository pull requests, kept in GHCR so
// stacked branches can share what GitHub's per-ref Actions cache cannot.
//
//   node scripts/ghcr-cache.mjs restore|save <name> <sha256-key> <path>
//
// The key must digest every input of the cached files. Every failure is a
// cache miss: this command never fails a build. GITHUB_TOKEN needs packages
// read to restore and packages write to save.
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const registry = "https://ghcr.io";
const limit = 1024 ** 3;
const manifestType = "application/vnd.oci.image.manifest.v1+json";
const layerType = "application/vnd.bloodwaffle.cache.v1+gzip";
const emptyType = "application/vnd.oci.empty.v1+json";
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// Only pull requests from this repository may read or write. Releases and
// forks must never consume or publish an entry, whatever the workflow says.
export function allowed(env) {
  if (env.GITHUB_EVENT_NAME !== "pull_request") return false;
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const head = event.pull_request?.head?.repo?.full_name;
  return Boolean(env.GITHUB_REPOSITORY) && head === env.GITHUB_REPOSITORY;
}

// Regular files and directories only. There are no links to follow and every
// name is checked before anything is written.
export function pack(path) {
  const entries = [];
  const bodies = [];
  const add = (at, name) => {
    const stat = lstatSync(at);
    if (stat.isDirectory()) {
      if (name) entries.push({ name, type: "directory" });
      for (const child of readdirSync(at).sort())
        add(join(at, child), name ? name + "/" + child : child);
    } else if (stat.isFile()) {
      const body = readFileSync(at);
      entries.push({
        name,
        type: "file",
        size: body.length,
        executable: (stat.mode & 0o111) !== 0,
      });
      bodies.push(body);
    } else throw new Error("Only files and directories can be cached");
  };
  add(path, "");
  const header = Buffer.from(JSON.stringify(entries));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return gzipSync(Buffer.concat([length, header, ...bodies]), { level: 6 });
}

function safeName(name, root) {
  if (root) return name === "";
  return (
    typeof name === "string" &&
    !name.includes("\0") &&
    !name.includes("\\") &&
    name.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

export function unpack(data, path) {
  if (existsSync(path)) throw new Error("The restore target already exists");
  const raw = gunzipSync(data, { maxOutputLength: limit });
  let offset = 4 + raw.readUInt32BE(0);
  const entries = JSON.parse(raw.subarray(4, offset).toString());
  const single = entries.length === 1 && entries[0].name === "";
  // Write beside the target so a partial archive never appears under it.
  mkdirSync(dirname(resolve(path)), { recursive: true });
  const temporary = resolve(path) + "." + randomUUID();
  try {
    if (!single) mkdirSync(temporary);
    for (const entry of entries) {
      if (!safeName(entry.name, single))
        throw new Error("The archive has a path outside its target");
      const at = single ? temporary : join(temporary, entry.name);
      if (entry.type === "directory" && !single) mkdirSync(at);
      else if (entry.type === "file") {
        const { size } = entry;
        if (
          !Number.isSafeInteger(size) ||
          size < 0 ||
          offset + size > raw.length
        )
          throw new Error("The archive is truncated");
        writeFileSync(at, raw.subarray(offset, offset + size), { flag: "wx" });
        chmodSync(at, entry.executable ? 0o755 : 0o644);
        offset += size;
      } else throw new Error("The archive has an unknown entry");
    }
    if (offset !== raw.length) throw new Error("The archive has trailing data");
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

async function client(env, actions, fetch) {
  const repository = env.GITHUB_REPOSITORY.toLowerCase() + "/ci-cache";
  if (!env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN is not set");
  const basic = Buffer.from("x-access-token:" + env.GITHUB_TOKEN);
  const login = await fetch(
    `${registry}/token?service=ghcr.io&scope=repository:${repository}:${actions}`,
    {
      headers: { authorization: "Basic " + basic.toString("base64") },
      signal: AbortSignal.timeout(30000),
    },
  );
  if (!login.ok) throw new Error("GHCR sign-in returned " + login.status);
  const { token } = await login.json();
  return (target, options = {}) => {
    const url = new URL(target, `${registry}/v2/${repository}/`);
    // Upload locations come from the server. The token stays with GHCR.
    if (url.origin !== registry) throw new Error("Unexpected registry host");
    return fetch(url, {
      ...options,
      headers: { authorization: "Bearer " + token, ...options.headers },
      signal: AbortSignal.timeout(180000),
    });
  };
}

function expect(response, status, what) {
  if (response.status !== status)
    throw new Error(what + " returned " + response.status);
  return response;
}

export async function restore({ tag, path, env, fetch }) {
  const request = await client(env, "pull", fetch);
  const found = await request("manifests/" + tag, {
    headers: { accept: manifestType },
  });
  if (found.status === 404) return false;
  const manifest = await expect(found, 200, "Manifest").json();
  const [layer] = manifest.layers ?? [];
  if (
    manifest.annotations?.["me.mattriley.cache.tag"] !== tag ||
    layer?.mediaType !== layerType ||
    !/^sha256:[0-9a-f]{64}$/.test(layer.digest) ||
    !(layer.size <= limit)
  )
    throw new Error("Unexpected cache manifest");
  const blob = expect(await request("blobs/" + layer.digest), 200, "Download");
  const data = Buffer.from(await blob.arrayBuffer());
  if ("sha256:" + sha256(data) !== layer.digest)
    throw new Error("The download does not match its digest");
  unpack(data, path);
  return true;
}

async function upload(request, data) {
  const digest = "sha256:" + sha256(data);
  const found = await request("blobs/" + digest, { method: "HEAD" });
  if (found.status !== 200) {
    const started = expect(
      await request("blobs/uploads/", { method: "POST" }),
      202,
      "Upload start",
    );
    const location = new URL(started.headers.get("location"), registry);
    location.searchParams.set("digest", digest);
    expect(
      await request(location, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: data,
      }),
      201,
      "Upload",
    );
  }
  return { digest, size: data.length };
}

export async function save({ tag, path, env, fetch }) {
  const data = pack(path);
  const request = await client(env, "pull,push", fetch);
  const found = await request("manifests/" + tag, {
    method: "HEAD",
    headers: { accept: manifestType },
  });
  if (found.status === 200) return false;
  const manifest = {
    schemaVersion: 2,
    mediaType: manifestType,
    config: {
      mediaType: emptyType,
      ...(await upload(request, Buffer.from("{}"))),
    },
    layers: [{ mediaType: layerType, ...(await upload(request, data)) }],
    annotations: {
      // Links the package to this repository and its permissions.
      "org.opencontainers.image.source":
        "https://github.com/" + env.GITHUB_REPOSITORY,
      "me.mattriley.cache.tag": tag,
    },
  };
  expect(
    await request("manifests/" + tag, {
      method: "PUT",
      headers: { "content-type": manifestType },
      body: JSON.stringify(manifest),
    }),
    201,
    "Publish",
  );
  return true;
}

export async function run(
  [action, name, key, path],
  env = process.env,
  fetch = globalThis.fetch,
) {
  let done = false;
  try {
    if (
      !["restore", "save"].includes(action) ||
      !/^[a-z][a-z-]*$/.test(name ?? "") ||
      !/^[0-9a-f]{64}$/.test(key ?? "") ||
      !path
    )
      throw new Error("Usage: restore|save <name> <sha256-key> <path>");
    if (!allowed(env))
      console.log("GHCR cache is only for same-repository pull requests");
    else {
      const tag = `${name}-${process.arch}-${key}`;
      done = await { restore, save }[action]({ tag, path, env, fetch });
      console.log(`GHCR cache ${action}: ${done ? "done" : "nothing to do"}`);
    }
  } catch (err) {
    console.log(`::warning::GHCR cache ${action} skipped: ${err.message}`);
  }
  if (action === "restore" && env.GITHUB_OUTPUT)
    appendFileSync(env.GITHUB_OUTPUT, `cache-hit=${done}\n`);
  return done;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await run(process.argv.slice(2));
