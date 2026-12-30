import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function simplePath(path) {
  return (
    typeof path === "string" &&
    !path.includes("..") &&
    path.split("/").every((part) => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part))
  );
}

function documentation(path) {
  return (
    simplePath(path) &&
    (/^(README|CHANGELOG|CONTRIBUTING|SECURITY)\.md$/.test(path) ||
      /^docs\/.+\.(md|png|jpe?g|svg|webp|gif)$/.test(path))
  );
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
    return "arm64";
  const seen = new Set();
  for (const page of pages) {
    if (!Array.isArray(page) || !page.length || page.length > 100)
      return "arm64";
    for (const file of page) {
      if (!["added", "modified", "removed", "renamed"].includes(file?.status))
        return "arm64";
      const { filename, previous_filename: previous, status } = file;
      if (
        seen.has(filename) ||
        filename === previous ||
        (status === "renamed") !== (previous !== undefined)
      )
        return "arm64";
      seen.add(filename);
      if (
        !documentation(filename) ||
        (status === "renamed" && !documentation(previous))
      )
        return "arm64";
    }
  }
  return seen.size === Number(expected) ? "none" : "arm64";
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
