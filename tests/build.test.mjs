import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";

function checkout(t) {
  const cwd = mkdtempSync(join(tmpdir(), "bw-build-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  for (const file of ["scripts", "package.blood", "package.lock", "src", "web"])
    cpSync(file, join(cwd, file), {
      recursive: true,
      filter: (path) => path !== "web/vendor",
    });
  symlinkSync(resolve("node_modules"), join(cwd, "node_modules"));
  const file = join(cwd, "working-cli");
  writeFileSync(file, "known-good");
  // A compiler failure after output creation must leave the published CLI intact.
  writeFileSync(
    join(cwd, "blood"),
    '#!/bin/sh\nfor output in "$@"; do :; done\nprintf partial > "$output"\nexit 86\n',
    { mode: 0o700 },
  );
  const run = (TARGET, env) =>
    spawnSync(process.execPath, ["scripts/build.mjs"], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        TARGET,
        BW_BINARY: file,
        BW_BUILD_STAGE: "",
        CI: "",
        PATH: cwd + ":" + process.env.PATH,
        ...env,
      },
    });
  return { cwd, file, run };
}

test("unrecognised or incompatible targets fail before copying assets", (t) => {
  const { cwd, file, run } = checkout(t);
  for (const target of [
    "arm64_typo",
    "darwin_amd64",
    process.platform === "linux" ? "darwin_arm64" : "linux_arm64",
  ]) {
    const result = run(target);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unsupported TARGET/);
    assert(!existsSync(join(cwd, "web/vendor")));
    assert.equal(readFileSync(file, "utf8"), "known-good");
  }
});

test("a failed standalone build and unsafe raw strings preserve a working binary", (t) => {
  const { cwd, file, run } = checkout(t);
  const failed = run("");
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /86/);
  assert.equal(readFileSync(file, "utf8"), "known-good");
  writeFileSync(join(cwd, "web/index.html"), 'unsafe"###');
  assert.match(run("").stderr, /Cannot embed index\.html/);
  assert.equal(readFileSync(file, "utf8"), "known-good");
});

// A compiler which records where it ran and publishes successfully.
function recordingCompiler(cwd) {
  writeFileSync(
    join(cwd, "blood"),
    '#!/bin/sh\nfor output in "$@"; do :; done\npwd -P > "$output"\n',
  );
}

test("CI and BW_BUILD_STAGE reuse a cleaned stage and keep rename safety", (t) => {
  const { cwd, file, run } = checkout(t);
  const failing = readFileSync(join(cwd, "blood"));
  const stage = join(realpathSync(cwd), ".build/blood-stage");
  recordingCompiler(cwd);
  for (const env of [{ CI: "true" }, { BW_BUILD_STAGE: stage }]) {
    const first = run("", env);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(readFileSync(file, "utf8"), stage + "\n");
    writeFileSync(join(stage, "src/stale.blood"), "stale");
    writeFileSync(join(stage, "stale"), "stale");
    assert.equal(run("", env).status, 0);
    assert(!existsSync(join(stage, "src/stale.blood")));
    assert(!existsSync(join(stage, "stale")));
    assert(existsSync(join(stage, "src/embedded.blood")));
    assert(!existsSync(stage + ".lock"));
  }

  writeFileSync(file, "known-good");
  writeFileSync(join(cwd, "blood"), failing);
  assert.match(run("", { CI: "true" }).stderr, /86/);
  assert.equal(readFileSync(file, "utf8"), "known-good");
  assert(!existsSync(stage + ".lock"));

  // A compiler that succeeds without output makes rename() itself fail.
  writeFileSync(join(cwd, "blood"), "#!/bin/sh\n");
  assert.match(run("", { CI: "true" }).stderr, /ENOENT.*rename/);
  assert.equal(readFileSync(file, "utf8"), "known-good");
});

test("a locked stage is left alone and the build falls back", (t) => {
  const { cwd, file, run } = checkout(t);
  recordingCompiler(cwd);
  const stage = join(cwd, ".build/blood-stage");
  mkdirSync(stage + ".lock", { recursive: true });
  mkdirSync(stage);
  writeFileSync(join(stage, "in-use"), "other build");
  const result = run("", { CI: "true" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /stage is locked/);
  assert.match(readFileSync(file, "utf8"), /bloodwaffle-build-/);
  assert(existsSync(join(stage, "in-use")));
  assert(existsSync(stage + ".lock"));
});

test("a dangerous or unrecognised BW_BUILD_STAGE is never cleaned", (t) => {
  const { cwd, file, run } = checkout(t);
  recordingCompiler(cwd);
  const other = join(cwd, "other");
  mkdirSync(other);
  writeFileSync(join(other, "keep"), "keep");
  symlinkSync(cwd, join(other, "checkout"));
  for (const BW_BUILD_STAGE of [
    ".",
    "..",
    "/",
    "src/stage",
    "web",
    other,
    join(other, "checkout"),
  ]) {
    const result = run("", { BW_BUILD_STAGE });
    assert.notEqual(result.status, 0, BW_BUILD_STAGE);
    assert.match(result.stderr, /Refusing/, BW_BUILD_STAGE);
  }
  assert.match(
    run("", { BW_BUILD_STAGE: other, HOME: join(other, "home") }).stderr,
    /Refusing unsafe/,
  );
  assert.equal(readFileSync(join(other, "keep"), "utf8"), "keep");
  assert(existsSync(join(cwd, "src/main.blood")));
  assert.equal(readFileSync(file, "utf8"), "known-good");
});

for (const [file, side] of [
  ["icon.svg", 16],
  ["waffle-20.svg", 20],
  ["waffle-24.svg", 24],
]) {
  test(file + " has nine centred, whole-pixel pockets", () => {
    const svg = readFileSync("web/" + file, "utf8");
    assert.ok(svg.includes(`viewBox="0 0 ${side} ${side}"`));
    assert.ok(svg.includes('fill="#F6B946"'));
    assert.doesNotMatch(svg, /transform=|\d\.\d/);
    const pockets = [
      ...svg.matchAll(
        /<rect x="(\d+)" y="(\d+)" width="(\d+)" height="\3" rx="0" fill="#271A21"/g,
      ),
    ].map(([, x, y, width]) => [Number(x), Number(y), Number(width)]);
    assert.equal(pockets.length, 9);
    const [start, , width] = pockets[0];
    const step = pockets[1][0] - start;
    assert.ok(start > 1 && step > width);
    assert.equal(2 * start + 2 * step + width, side);
    for (const [index, pocket] of pockets.entries()) {
      assert.deepEqual(pocket, [
        start + (index % 3) * step,
        start + Math.floor(index / 3) * step,
        width,
      ]);
    }
  });
}

test("the icon compiler resolves the current checkout even with a different working directory", (t) => {
  const stage = mkdtempSync(join(tmpdir(), "bw icon "));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  writeFileSync(
    join(stage, "xcrun"),
    '#!/bin/sh\ncd /\nprintf "%s\\n" "$@"\n',
    {
      mode: 0o700,
    },
  );
  const result = spawnSync(
    "sh",
    ["scripts/compile-icon.sh", relative(process.cwd(), stage)],
    {
      encoding: "utf8",
      env: { ...process.env, PATH: stage + ":" + process.env.PATH },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const args = result.stdout.trimEnd().split("\n");
  assert.equal(args[args.indexOf("--compile") + 1], realpathSync(stage));
  assert.equal(
    args[args.indexOf("--output-partial-info-plist") + 1],
    join(realpathSync(stage), "Info.plist"),
  );
  assert.equal(args.at(-1), join(realpathSync("."), "mac/Bloodwaffle.icon"));
});

test("the legacy icon contains all Mac sizes", () => {
  const icon = readFileSync("mac/Bloodwaffle.icns");
  assert.equal(icon.toString("ascii", 0, 4), "icns");
  assert.equal(icon.readUInt32BE(4), icon.length);
  const types = new Set();
  for (let offset = 8; offset < icon.length;) {
    types.add(icon.toString("ascii", offset, offset + 4));
    const length = icon.readUInt32BE(offset + 4);
    assert.ok(length > 8 && offset + length <= icon.length);
    offset += length;
  }
  for (const type of [
    "ic04",
    "ic05",
    "ic07",
    "ic08",
    "ic09",
    "ic10",
    "ic11",
    "ic12",
    "ic13",
    "ic14",
  ])
    assert.ok(types.has(type), type);
});
