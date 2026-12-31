import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { classify, gate, jobs, select } from "../scripts/ci-select.mjs";

const meta = ["lint-meta"];
const web = [...meta, "build-linux-amd64", "web"];
const widgets = [...web, "test-linux-amd64", "mac"];
const mac = [...meta, "mac"];
const container = [...meta, "container"];

const change = (filename, status = "modified") => ({ filename, status });
const renamed = (previous_filename, filename) => ({
  filename,
  previous_filename,
  status: "renamed",
});
const environment = (count, extra) => ({
  EVENT_NAME: "pull_request",
  EVENT_ACTION: "synchronize",
  BASE_CHANGED: "false",
  DRAFT: "false",
  CHANGED_FILES: String(count),
  HEAD_BRANCH: "fix/typing",
  ...extra,
});
const picked = (result) => jobs.filter((job) => result[job]);
const sorted = (list) => jobs.filter((job) => list.includes(job));
const route = (files, extra) =>
  picked(select([files], environment(files.length, extra)));

test("every tracked file is classified", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  // Every domain other than the full matrix, spelled out independently.
  const expected = (file) => {
    if (
      /^(README|CHANGELOG|CONTRIBUTING|SECURITY)\.md$|^docs\//.test(file) ||
      /^tests\/(publish|signing|workflow|build|ci-select|native-inputs|web-activity)\.test\.mjs$/.test(
        file,
      )
    )
      return meta;
    if (/^tests\/(toolchain|terminal-dependency)\.test\.mjs$/.test(file))
      return mac;
    if (
      /^web\/(activity|app|appearance|panes|plan|prose|reading|search|transcript)\.js$/.test(
        file,
      ) ||
      /^(web\/(frame\.html|style\.css)|tests\/((ci-)?browser[^/]*\.mjs|browser\/[^/]+\.mjs))$/.test(
        file,
      )
    )
      return web;
    if (file === "web/widgets.js") return widgets;
    if (/^mac\/.*\.blood$/.test(file)) return [...mac, "blood-scan"];
    if (
      /^mac\/|^tests\/(mac[^/]*|native\.mjs|native-build\.mjs|native-inputs\.mjs|ci-native\.mjs)$/.test(
        file,
      ) ||
      /^scripts\/(mac\.sh|macos-credentials\.mjs|icons?\.(sh|mjs)|compile-icon\.sh|check-mac-bundle\.sh|install-mac\.c|select-xcode\.sh|verify-terminal\.mjs)$/.test(
        file,
      )
    )
      return mac;
    if (
      [
        "Dockerfile",
        "compose.yaml",
        ".dockerignore",
        "scripts/image-health.sh",
        "tests/compose.sh",
        "tests/direct-image.sh",
        "tests/compose.test-override.yaml",
      ].includes(file)
    )
      return container;
    return jobs;
  };
  assert(files.length > 100);
  for (const file of files)
    assert.deepEqual(sorted(classify(file)), sorted(expected(file)), file);
});

test("shared, unknown and unusual paths run everything", () => {
  for (const file of [
    "src/server.blood",
    "src/host.c",
    "package.json",
    "package.lock",
    "mise.toml",
    "version.txt",
    "LICENSE",
    ".gitignore",
    ".codex/environments/environment.toml",
    ".github/workflows/ci.yml",
    "scripts/ci-select.mjs",
    "scripts/mac-ci.mjs",
    "scripts/package.sh",
    "tests/native.c",
    "tests/fixture.mjs",
    "tests/activity.json",
    "tests/server.test.mjs",
    "tests/fixture-port.test.mjs",
    "web/index.html",
    "web/requests.js",
    "web/review.js",
    "web/manifest.webmanifest",
    "web/icon.svg",
    "web/new-file.js",
    "new-directory/file",
    "docs/../src/host.c",
    "docs//file.md",
    "docs/note.md\nweb=false",
    "mac/a b.swift",
    undefined,
  ])
    assert.deepEqual(route([change(file)]), jobs, String(file));
});

test("changed files select the union of their domains", () => {
  assert.deepEqual(route([change("README.md")]), meta);
  assert.deepEqual(
    route([change("web/app.js"), change("mac/main.blood")]),
    sorted([...web, "mac", "blood-scan"]),
  );
  assert.deepEqual(
    route([change("Dockerfile"), change("tests/browser.mjs", "added")]),
    sorted([...web, "container"]),
  );
  assert.deepEqual(route([change("web/app.js"), change("src/host.c")]), jobs);
});

test("an edit to the harness inputs test stays on lint-meta", () => {
  assert.deepEqual(route([change("tests/native-inputs.test.mjs")]), [
    "lint-meta",
  ]);
});

test("renames cover both names and deletions count", () => {
  assert.deepEqual(route([renamed("web/app.js", "docs/page.md")]), sorted(web));
  assert.deepEqual(route([renamed("src/host.c", "docs/page.md")]), jobs);
  assert.deepEqual(route([renamed("docs/page.md", "src/page.md")]), jobs);
  assert.deepEqual(route([change("web/app.js", "removed")]), sorted(web));
  assert.deepEqual(route([change("src/host.c", "removed")]), jobs);
  assert.deepEqual(route([change("README.md", "removed")]), jobs);
  assert.deepEqual(route([renamed("README.md", "docs/readme.md")]), jobs);
});

test("incomplete or malformed file lists run everything", () => {
  const doc = change("docs/a.md");
  const full = (pages, count, extra) =>
    assert.deepEqual(
      picked(select(pages, environment(count, extra))),
      jobs,
      JSON.stringify([pages?.length, count, extra]),
    );
  const pages = (count) =>
    Array.from({ length: Math.ceil(count / 100) }, (_, page) =>
      Array.from({ length: Math.min(100, count - page * 100) }, (_, i) =>
        change("docs/" + page + "/" + i + ".md"),
      ),
    );
  assert.deepEqual(picked(select(pages(2999), environment(2999))), meta);
  full(pages(3000), 3000);
  full(pages(3001), 3001);
  for (const count of [0, 2, "", "1.0", "-1", undefined])
    full([[doc]], count, { CHANGED_FILES: count });
  for (const input of [
    undefined,
    null,
    {},
    { message: "Not Found" },
    [],
    [[]],
    [doc],
    [[null]],
    [[change("docs/a.md", "copied")]],
    [[change("docs/a.md", "renamed")]],
    [[{ ...doc, previous_filename: "docs/b.md" }]],
  ])
    full(input, 1);
  full([[doc, doc]], 2);
  for (const branch of ["release-please--branches--main", "", undefined])
    full([[doc]], 1, { HEAD_BRANCH: branch });
});

test("only pull requests are narrowed", () => {
  for (const EVENT_NAME of [
    "push",
    "merge_group",
    "workflow_dispatch",
    "schedule",
    "",
    undefined,
  ])
    assert.deepEqual(route([change("README.md")], { EVENT_NAME }), jobs);
});

test("title edits skip everything but base changes do not", () => {
  const files = [change("web/app.js")];
  const edited = { EVENT_ACTION: "edited" };
  assert.deepEqual(route(files, edited), []);
  for (const BASE_CHANGED of ["true", "", undefined])
    assert.deepEqual(route(files, { ...edited, BASE_CHANGED }), sorted(web));
  // Release pull requests are no exception for a new base.
  assert.deepEqual(
    route(files, {
      ...edited,
      BASE_CHANGED: "true",
      HEAD_BRANCH: "release-please--branches--main",
    }),
    jobs,
  );
});

test("packaging inputs and unreadable lists select the packaging steps", () => {
  const packaging = (files, extra) =>
    select([files], environment(files.length, extra)).packaging;
  for (const file of [
    "scripts/mac.sh",
    "scripts/macos-credentials.mjs",
    "scripts/package.sh",
    "scripts/notices.sh",
    "scripts/sign-macos.mjs",
    "mac/Info.plist",
    "LICENSE",
    "notices/ghostty.txt",
  ]) {
    assert.equal(packaging([change(file)]), true, file);
    assert.equal(packaging([renamed(file, "docs/moved.md")]), true, file);
  }
  assert.equal(packaging([change("mac/main.blood")]), false);
  assert.equal(packaging([change("src/host.c")]), false);
  assert.equal(packaging([change("docs/a.md")], { CHANGED_FILES: "2" }), true);
  assert.equal(select(undefined, environment(1)).packaging, true);
  assert.equal(select(undefined, { EVENT_NAME: "push" }).packaging, true);
  assert.equal(
    packaging([change("LICENSE")], { EVENT_ACTION: "edited" }),
    false,
  );
});

test("drafts never select the Mac job", () => {
  assert.deepEqual(
    route([change("src/host.c")], { DRAFT: "true" }),
    jobs.filter((job) => job !== "mac"),
  );
});

test("server and native tests import no web file that skips them", () => {
  const read = (file) => readFileSync(file, "utf8");
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "tests/native*", "tests/server*", "tests/sampling*"],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  const found = new Set();
  for (const file of files)
    for (const [, name] of read(file).matchAll(/\.\.\/web\/([\w./-]+)/g)) {
      const job = /native/i.test(file) ? "mac" : "test-linux-amd64";
      assert(classify("web/" + name).includes(job), file + " reads " + name);
      found.add(name);
    }
  assert.deepEqual([...found].sort(), [
    "requests.js",
    "review.js",
    "widgets.js",
  ]);
  // The server tests also fetch these by URL.
  for (const [, name] of read("tests/server.test.mjs").matchAll(
    /"\/?([\w-]+\.(?:js|svg|html|css|webmanifest))"/g,
  ))
    if (name !== "style.css")
      assert(classify("web/" + name).includes("test-linux-amd64"), name);
});

const needs = (selected, results = {}) => ({
  "ci-select": {
    result: "success",
    outputs: Object.fromEntries(
      jobs.map((job) => [job, String(selected.includes(job))]),
    ),
  },
  ...Object.fromEntries(
    jobs.map((job) => [
      job,
      {
        result:
          results[job] ?? (selected.includes(job) ? "success" : "skipped"),
      },
    ]),
  ),
});

test("the gate requires every selected job", () => {
  assert.deepEqual(gate(needs(jobs)), []);
  assert.deepEqual(gate(needs(web)), []);
  assert.deepEqual(gate(needs([])), []);
  for (const result of ["failure", "cancelled", "skipped", "", undefined]) {
    const input = needs(web);
    input.web = { result };
    assert.notDeepEqual(gate(input), [], String(result));
  }
  for (const result of ["failure", "cancelled"])
    assert.notDeepEqual(gate(needs(web, { mac: result })), []);
  for (const result of ["failure", "cancelled", "skipped"]) {
    const input = needs([]);
    input["ci-select"].result = result;
    assert.notDeepEqual(gate(input), []);
  }
  const silent = needs(web);
  silent["ci-select"].outputs = {};
  assert.notDeepEqual(gate(silent), []);
  const missing = needs(web);
  delete missing.web;
  assert.notDeepEqual(gate(missing), []);
  const scanner = needs(jobs);
  delete scanner["blood-scan"];
  assert.deepEqual(gate(scanner), []);
  assert.notDeepEqual(gate(undefined), []);
});

test("the command line reads the API output and reports the gate", () => {
  const run = (args, input, env) =>
    spawnSync(process.execPath, ["scripts/ci-select.mjs", ...args], {
      input,
      env,
      encoding: "utf8",
    });
  const output = (selected, packaging) =>
    jobs.map((job) => job + "=" + selected.includes(job) + "\n").join("") +
    "packaging=" +
    packaging +
    "\n";
  const docs = JSON.stringify([[change("README.md")]]);
  assert.equal(run([], docs, environment(1)).stdout, output(meta, false));
  for (const input of ["", "not json"]) {
    const result = run([], input, environment(1));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, output(jobs, true));
  }
  assert.equal(run([], "", { EVENT_NAME: "push" }).stdout, output(jobs, true));
  const passed = run(["gate"], "", { NEEDS: JSON.stringify(needs(web)) });
  assert.equal(passed.status, 0, passed.stdout);
  assert.equal(run(["gate"], "", { NEEDS: "{" }).status, 1);
  assert.equal(run(["gate"], "", {}).status, 1);
});
