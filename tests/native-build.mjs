import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";

// The Intel runner can execute the same checks without needing the build
// machine's Swift compiler. Test code is never added to a release archive.
mkdirSync("build", { recursive: true });
const files = (dir) =>
  readdirSync(dir)
    .filter((file) => file.endsWith(".swift"))
    .sort()
    .map((file) => dir + "/" + file);
execFileSync(
  "xcrun",
  [
    "--sdk",
    "macosx",
    "swiftc",
    "-swift-version",
    "6",
    "-parse-as-library",
    ...(process.env.TARGET === "darwin_amd64"
      ? ["-target", "x86_64-apple-macosx15.0"]
      : []),
    "-whole-module-optimization",
    "-Onone",
    ...files("mac/Swift/Models"),
    ...files("mac/Swift/Services"),
    ...files("mac/Swift/Stores"),
    "mac/Swift/Views/EditorTextView.swift",
    "mac/Swift/Views/PromptEditor.swift",
    "mac/Swift/Views/ProjectEditorHost.swift",
    "mac/Swift/Views/DownloadPanel.swift",
    ...files("tests").filter((file) => file !== "tests/mac-window.swift"),
    "-o",
    "build/native-integration",
  ],
  { stdio: "inherit" },
);
