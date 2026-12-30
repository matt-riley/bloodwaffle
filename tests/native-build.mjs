import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";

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
    "-target",
    "arm64-apple-macosx26.0",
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
