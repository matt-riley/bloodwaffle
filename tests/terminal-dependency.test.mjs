import assert from "node:assert/strict";
import {
  readFileSync,
  mkdtempSync,
  symlinkSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  chmodSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  verifyPins,
  verifyBinaryInput,
  verifyWorkspaceArtifact,
} from "../scripts/verify-terminal.mjs";

const resolved = JSON.parse(readFileSync("mac/Swift/Package.resolved"));

test("notices follow the selected standalone Blood compiler without mise", (t) => {
  const root = mkdtempSync(join(tmpdir(), "bw-notices-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["bin", "compiler", "web/vendor", "notices"])
    mkdirSync(join(root, dir), { recursive: true });
  for (const source of [
    "LICENSE",
    "notices/dependency",
    "web/vendor/LICENSE-fit",
    "web/vendor/LICENSE-xterm",
    "compiler/LICENSE",
    "compiler/UNICODE-LICENSE.txt",
    "compiler/THIRD-PARTY-NOTICES.md",
  ]) {
    writeFileSync(join(root, source), "Fixture " + source + "\n");
  }
  const compiler = join(root, "compiler", "blood");
  writeFileSync(compiler, "#!/bin/sh\nexit 1\n");
  chmodSync(compiler, 0o755);
  symlinkSync(compiler, join(root, "bin", "blood"));
  const build = (dest, vars = {}) =>
    execFileSync("sh", [resolve("scripts/notices.sh"), dest], {
      cwd: root,
      env: { PATH: join(root, "bin") + ":/usr/bin:/bin", ...vars },
      stdio: "pipe",
    });
  build("legal");
  const notice = readFileSync(join(root, "legal/NOTICE.txt"), "utf8");
  assert.match(notice, /Fixture compiler\/LICENSE/);
  assert.match(notice, /Fixture web\/vendor\/LICENSE-xterm/);
  assert.throws(
    () => build("missing", { BLOOD_TOOLCHAIN_DIR: root }),
    /Missing Blood/,
  );
  build("explicit", { BLOOD_TOOLCHAIN_DIR: join(root, "compiler") });
  assert.equal(readFileSync(join(root, "explicit/NOTICE.txt"), "utf8"), notice);
  const mise = join(root, "bin", "mise");
  writeFileSync(
    mise,
    '#!/bin/sh\n[ "$*" = "which blood" ] || exit 1\nprintf "%s\\n" "$PWD/compiler/blood"\n',
    { mode: 0o755 },
  );
  const shims = join(root, "shims");
  mkdirSync(shims);
  symlinkSync(mise, join(shims, "blood"));
  build("shim", { PATH: shims + ":" + join(root, "bin") + ":/usr/bin:/bin" });
  assert.equal(readFileSync(join(root, "shim/NOTICE.txt"), "utf8"), notice);
});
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
