import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";

const files = (dir) =>
  readdirSync(dir)
    .filter((file) => file.endsWith(".swift"))
    .sort()
    .map((file) => dir + "/" + file);
const args = [
  "--sdk",
  "macosx",
  "swiftc",
  "-swift-version",
  "6",
  "-parse-as-library",
  "-target",
  "arm64-apple-macosx26.0",
  "-whole-module-optimization",
  // Generate code in parallel. The front end still sees the whole module.
  "-num-threads",
  String(availableParallelism()),
  "-Onone",
  ...files("mac/Swift/Models"),
  ...files("mac/Swift/Services"),
  ...files("mac/Swift/Stores"),
  "mac/Swift/Views/EditorTextView.swift",
  "mac/Swift/Views/PromptEditor.swift",
  "mac/Swift/Views/ReadingStyle.swift",
  "mac/Swift/Views/WaffleMark.swift",
  "mac/Swift/Views/ProjectEditorHost.swift",
  "mac/Swift/Views/DownloadPanel.swift",
  ...files("tests").filter((file) => file !== "tests/mac-window.swift"),
  "-o",
  "build/native-integration",
];

// Use the actual compiler arguments so changes to flags, filenames and the
// source list invalidate the harness without tracking unrelated app edits.
if (process.argv[2] === "--cache-key") {
  const hash = createHash("sha256");
  // The core count differs between machines without changing the harness. This
  // file, hashed below, covers how it is passed.
  const threads = args.indexOf("-num-threads") + 1;
  hash.update(JSON.stringify(args.toSpliced(threads, 1)));
  hash.update(readFileSync(new URL(import.meta.url)));
  hash.update(execFileSync("xcodebuild", ["-version"]));
  hash.update(execFileSync("xcrun", ["swiftc", "--version"]));
  hash.update(
    execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-build-version"]),
  );
  for (const file of args.filter((arg) => arg.endsWith(".swift")))
    hash.update(createHash("sha256").update(readFileSync(file)).digest());
  console.log(hash.digest("hex"));
} else {
  mkdirSync("build", { recursive: true });
  execFileSync("xcrun", args, { stdio: "inherit" });
}
