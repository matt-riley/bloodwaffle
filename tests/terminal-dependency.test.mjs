import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  verifyPins,
  verifyBinaryInput,
  verifyWorkspaceArtifact,
} from "../scripts/verify-terminal.mjs";

const resolved = JSON.parse(readFileSync("mac/Swift/Package.resolved"));
test("terminal package and transitive lock match the reviewed input exactly", () => {
  verifyPins(resolved);
  for (const change of [
    (pins) => pins.pop(),
    (pins) => pins.push(pins[0]),
    (pins) => (pins[0].state.revision = "a".repeat(40)),
    (pins) => (pins[1].state.version = "2.3.0"),
    (pins) => (pins[1].location = "https://example.invalid/another.git"),
  ]) {
    const different = structuredClone(resolved);
    change(different.pins);
    assert.throws(() => verifyPins(different), /terminal dependency/);
  }
});

test("altered terminal artefacts and unreviewed download locations fail before staging", () => {
  const identity = {
    targetName: "libghostty",
    source: {
      type: "remote",
      url: "https://github.com/Lakr233/libghostty-spm/releases/download/upstream.5123a918e0fc/GhosttyKit.xcframework.zip",
      checksum:
        "912230b02123410c73223bfbc200bcd6e25f2de3aeb7a234d23dfa02c6df7ae1",
    },
  };
  verifyWorkspaceArtifact([identity]);
  for (const field of ["checksum", "type", "url"]) {
    const altered = structuredClone(identity);
    altered.source[field] += "changed";
    assert.throws(
      () => verifyWorkspaceArtifact([altered]),
      /terminal dependency/,
    );
  }
  for (const name of [
    "Info.plist",
    "macos-arm64_x86_64/libghostty.a",
    "macos-arm64_x86_64/Headers/Licenses/manifest.json",
  ]) {
    assert.throws(
      () => verifyBinaryInput(name, Buffer.from("changed")),
      /terminal dependency/,
    );
  }
});
