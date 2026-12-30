import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// The version constant, native declarations and exported Swift entry points
// live beside otherwise routine source files.
const nativeInputs = new Set([
  "src/main.blood",
  "src/storage.blood",
  "src/embedded.blood",
  "mac/Swift/App/Application.swift",
  "mac/Swift/App/ServerQuit.swift",
  "mac/Swift/App/StartupReport.swift",
]);

function simplePath(path) {
  return (
    typeof path === "string" &&
    !path.includes("..") &&
    path.split("/").every((part) => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part))
  );
}

function target(path) {
  if (
    !simplePath(path) ||
    nativeInputs.has(path) ||
    /\/(package\.blood|Package\.swift)$/.test(path)
  )
    return "both";
  if (
    /^(README|CHANGELOG|CONTRIBUTING|SECURITY)\.md$/.test(path) ||
    /^docs\/.+\.(md|png|jpe?g|svg|webp|gif)$/.test(path)
  )
    return "none";
  if (
    /^web\/[^/]+\.(js|css|html|svg|webmanifest)$/.test(path) ||
    /^src\/[^/]+\.blood$/.test(path) ||
    /^mac\/Swift\/(App|Models|Services|Stores|Views)\/[^/]+\.swift$/.test(
      path,
    ) ||
    /^tests\/[A-Z][A-Za-z0-9]*\.swift$/.test(path) ||
    /^tests\/(browser|ci-server|fixture|fixture-port(\.test)?|native|request-contract|sampling\.test|server\.test)\.mjs$/.test(
      path,
    ) ||
    path === "tests/request-contract.json"
  )
    return "arm64";
  // Build scripts, packaging, workflows, dependencies and unknown files.
  return "both";
}

// gh api --paginate --slurp produces one array per page. Count file entries,
// not paths, because a rename must also cover the original build input.
// At the API's 3,000-file cap we can't rule out truncation.
export function macChecks(pages, expected, branch) {
  if (
    !simplePath(branch) ||
    branch.startsWith("release-please") ||
    !/^[1-9]\d*$/.test(expected) ||
    Number(expected) >= 3000 ||
    !Array.isArray(pages)
  )
    return "both";
  const seen = new Set();
  let result = "none";
  for (const page of pages) {
    if (!Array.isArray(page) || !page.length || page.length > 100)
      return "both";
    for (const file of page) {
      if (!["added", "modified", "removed", "renamed"].includes(file?.status))
        return "both";
      const { filename, previous_filename: previous, status } = file;
      if (
        seen.has(filename) ||
        filename === previous ||
        (status === "renamed") !== (previous !== undefined)
      )
        return "both";
      seen.add(filename);
      for (const path of status === "renamed"
        ? [filename, previous]
        : [filename]) {
        const check = target(path);
        if (check === "both") return "both";
        if (check === "arm64") result = "arm64";
      }
    }
  }
  return seen.size === Number(expected) ? result : "both";
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let pages;
  try {
    pages = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    // Missing or malformed API output requires the full build.
  }
  const mac = macChecks(
    pages,
    process.env.CHANGED_FILES,
    process.env.HEAD_BRANCH,
  );
  console.log("mac=" + mac);
}
