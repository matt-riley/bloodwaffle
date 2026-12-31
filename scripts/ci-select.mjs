// Choose the CI jobs a pull request needs, and check that they passed.
//
// Select: CHANGED_FILES, HEAD_BRANCH, EVENT_NAME, EVENT_ACTION, BASE_CHANGED and
// DRAFT in the environment, paginated pull request files on stdin, and one
// "job=true|false" line per job on stdout, then "packaging=true|false" for the
// Mac job's release packaging steps.
// Gate: "node scripts/ci-select.mjs gate" with NEEDS set to toJSON(needs).
//
// Anything not listed here runs every job.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const jobs = [
  "lint-meta",
  "build-linux-amd64",
  "test-linux-amd64",
  "web",
  "linux_arm64",
  "mac",
  "container",
  "blood-scan",
];

const meta = ["lint-meta"];
const web = [...meta, "build-linux-amd64", "web"];
const widgets = [...web, "test-linux-amd64", "mac"];
const mac = [...meta, "mac"];
const container = [...meta, "container"];

const rules = [
  // Documentation is packaged, but no job depends on what it says.
  [/^(README|CHANGELOG|CONTRIBUTING|SECURITY)\.md$/, meta],
  [/^docs\/.+\.(md|png|jpe?g|svg|webp|gif)$/, meta],
  [
    /^tests\/(publish|signing|workflow|build|ci-select|native-inputs)\.test\.mjs$/,
    meta,
  ],
  [/^tests\/web-activity\.test\.mjs$/, meta],
  // The Mac job runs these two as well.
  [/^tests\/(toolchain|terminal-dependency)\.test\.mjs$/, mac],

  // Only files that nothing but the browser tests reads. The server tests read
  // index.html, requests.js, review.js, the manifest and the
  // icons, so those run everything.
  [
    /^web\/(activity|app|appearance|panes|plan|prose|reading|search|transcript)\.js$/,
    web,
  ],
  [/^web\/(frame\.html|style\.css)$/, web],
  [/^tests\/(ci-)?browser[^/]*\.mjs$/, web],
  [/^tests\/browser\/[^/]+\.mjs$/, web],
  // The native client test compares its checklist with this file.
  [/^web\/widgets\.js$/, widgets],

  [/^mac\/.+\.blood$/, [...mac, "blood-scan"]],
  [/^mac\//, mac],
  // tests/native.c also runs on Linux, so it is deliberately absent.
  [/^tests\/(mac[^/]*|native(-build|-inputs)?\.mjs|ci-native\.mjs)$/, mac],
  [
    /^scripts\/(mac\.sh|macos-credentials\.mjs|icons?\.(sh|mjs)|compile-icon\.sh|check-mac-bundle\.sh|install-mac\.c|select-xcode\.sh|verify-terminal\.mjs)$/,
    mac,
  ],

  [/^(Dockerfile|compose\.yaml|\.dockerignore)$/, container],
  [
    /^(scripts\/image-health|tests\/compose|tests\/direct-image)\.sh$/,
    container,
  ],
  [/^tests\/compose\.test-override\.yaml$/, container],
];

// A change to any of these rebuilds, packages and uploads the Mac app.
const packagingInputs =
  /^(scripts\/(mac.*|package\.sh|notices\.sh|sign-macos\.mjs)|mac\/Info\.plist|LICENSE|notices\/.*)$/;

function simplePath(path) {
  return (
    typeof path === "string" &&
    !path.includes("..") &&
    path.split("/").every((part) => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part))
  );
}

export function classify(path) {
  if (path === ".dockerignore") return container;
  if (!simplePath(path)) return jobs;
  return rules.find(([pattern]) => pattern.test(path))?.[1] ?? jobs;
}

// gh api --paginate --slurp produces one array per page. Count file entries,
// not paths, because a rename must also cover the original build input.
// At the API's 3,000-file cap we can't rule out truncation.
// Returns the changed paths, or nothing when the list can't be trusted.
function changedPaths(pages, expected) {
  if (
    !/^[1-9]\d*$/.test(expected) ||
    Number(expected) >= 3000 ||
    !Array.isArray(pages)
  )
    return;
  const seen = new Set();
  const all = [];
  for (const page of pages) {
    if (!Array.isArray(page) || !page.length || page.length > 100) return;
    for (const file of page) {
      if (!["added", "modified", "removed", "renamed"].includes(file?.status))
        return;
      const { filename, previous_filename: previous, status } = file;
      if (
        seen.has(filename) ||
        filename === previous ||
        (status === "renamed") !== (previous !== undefined)
      )
        return;
      seen.add(filename);
      const paths = status === "renamed" ? [filename, previous] : [filename];
      all.push(
        ...paths.map((path) => ({
          path,
          gone: path === (status === "removed" ? filename : previous),
        })),
      );
    }
  }
  return seen.size === Number(expected) ? all : undefined;
}

function changedJobs(paths, branch) {
  if (!paths || !simplePath(branch) || branch.startsWith("release-please"))
    return jobs;
  const selected = new Set();
  for (const { path, gone } of paths) {
    // Packaging fails without the README, so losing it is not a docs change.
    if (gone && path === "README.md") return jobs;
    for (const job of classify(path)) selected.add(job);
  }
  return [...selected];
}

export function select(pages, env) {
  let selected = jobs;
  let packaging = true;
  if (env.EVENT_NAME === "pull_request") {
    // Editing a title or description changes nothing to test.
    if (env.EVENT_ACTION === "edited" && env.BASE_CHANGED === "false") {
      selected = [];
      packaging = false;
    } else {
      const paths = changedPaths(pages, env.CHANGED_FILES);
      selected = changedJobs(paths, env.HEAD_BRANCH);
      packaging = paths?.some(({ path }) => packagingInputs.test(path)) ?? true;
      // Drafts never take a Mac runner. ready_for_review selects again.
      if (env.DRAFT === "true")
        selected = selected.filter((job) => job !== "mac");
    }
  }
  return Object.fromEntries([
    ...jobs.map((job) => [job, selected.includes(job)]),
    ["packaging", packaging],
  ]);
}

// Returns why the gate fails; an empty list passes.
export function gate(needs) {
  const selector = needs?.["ci-select"];
  if (selector?.result !== "success")
    return ["ci-select: " + (selector?.result ?? "missing")];
  const problems = [];
  for (const [name, need] of Object.entries(needs))
    if (!["success", "skipped"].includes(need?.result))
      problems.push(name + ": " + need?.result);
  for (const job of jobs) {
    const selected = selector.outputs?.[job];
    if (selected !== "true" && selected !== "false")
      problems.push(job + ": no selection");
    // The scanner has its own workflow, so it may be absent here.
    else if (job === "blood-scan" && !needs[job]) continue;
    else if (!needs[job]) problems.push(job + ": not in needs");
    else if (selected === "true" && needs[job].result === "skipped")
      problems.push(job + ": selected but skipped");
  }
  return problems;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv[2] === "gate") {
    let needs;
    try {
      needs = JSON.parse(process.env.NEEDS);
    } catch {
      // gate() reports the missing selection.
    }
    const problems = gate(needs);
    console.log(problems.join("\n") || "Every selected job passed.");
    process.exitCode = problems.length ? 1 : 0;
  } else {
    let pages;
    if (process.env.EVENT_NAME === "pull_request") {
      try {
        pages = JSON.parse(readFileSync(0, "utf8"));
      } catch {
        // Missing or malformed API output requires the full build.
      }
    }
    for (const [job, run] of Object.entries(select(pages, process.env)))
      console.log(job + "=" + run);
  }
}
