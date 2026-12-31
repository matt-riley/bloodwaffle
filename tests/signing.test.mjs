import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyEnvironment } from "../scripts/macos-credentials.mjs";
import {
  securityInput,
  signAndNotarise,
  checkDistribution,
} from "../scripts/sign-macos.mjs";

test("standalone Mac staging rejects invalid tag and commit inputs before creating a staging directory", (t) => {
  const script = resolve("scripts/sign-macos.mjs");
  const valid = "a".repeat(40);
  for (const [TAG, RELEASE_SHA] of [
    ["0.1.6", valid],
    ["v0.1.6-rc.1", valid],
    ["v0.1.6", "short"],
    ["v0.1.6", undefined],
  ]) {
    const cwd = mkdtempSync(join(tmpdir(), "bw-invalid-signing-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const command = "stage";
    const result = spawnSync(process.execPath, [script, command], {
      cwd,
      encoding: "utf8",
      env: { TAG, RELEASE_SHA },
    });
    assert.notEqual(result.status, 0);
    assert.equal(existsSync(join(cwd, "staged")), false);
    assert.match(result.stderr, /release identity/i);
  }
});

test("Mac staging refuses missing and corrupt archives before extraction", (t) => {
  const script = resolve("scripts/sign-macos.mjs");
  const command = "stage",
    arch = "arm64";
  for (const corrupt of [false, true]) {
    const cwd = mkdtempSync(join(tmpdir(), "bw-archive-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    mkdirSync(join(cwd, "dist"));
    const file = "bloodwaffle_darwin_" + arch + ".tar.gz";
    if (corrupt) writeFileSync(join(cwd, "dist", file), "not an archive");
    const result = spawnSync(process.execPath, [script, command], {
      cwd,
      encoding: "utf8",
      env: { TAG: "v0.1.7", RELEASE_SHA: "a".repeat(40) },
    });
    assert.notEqual(result.status, 0);
    assert(result.stderr.includes(file), result.stderr);
    assert.match(result.stderr, corrupt ? /failed: tar/i : /ENOENT/);
    assert(!existsSync(join(cwd, "staged", arch)));
  }
});

test("credential upload requires an environment restricted to the main branch", () => {
  const settings = {
    name: "macos-signing",
    deployment_branch_policy: {
      custom_branch_policies: true,
      protected_branches: false,
    },
  };
  const rules = {
    total_count: 1,
    branch_policies: [{ type: "branch", name: "main" }],
  };
  verifyEnvironment(settings, rules);
  for (const change of [
    { total_count: 2 },
    { branch_policies: [{ type: "tag", name: "main" }] },
    { branch_policies: [{ type: "branch", name: "*" }] },
  ])
    assert.throws(
      () => verifyEnvironment(settings, { ...rules, ...change }),
      /main/,
    );
  assert.throws(
    () =>
      verifyEnvironment({ ...settings, deployment_branch_policy: null }, rules),
    /main/,
  );
});

const team = "ABCDEF0123";
const credentials = {
  MACOS_P12_BASE64: "Zml4dHVyZQ==",
  MACOS_P12_PASSWORD: "fixture",
  APPLE_NOTARY_KEY_BASE64: "Zml4dHVyZQ==",
  APPLE_NOTARY_KEY_ID: "KEY0123456",
  APPLE_NOTARY_ISSUER_ID: "00000000-0000-0000-0000-000000000000",
  APPLE_TEAM_ID: team,
};
const identity = `1) ${"A".repeat(40)} "Developer ID Application: Fixture (${team})"`;
const signature = `Authority=Developer ID Application: Fixture (${team})
TeamIdentifier=${team}
CodeDirectory v=20500 flags=0x10000(runtime)
Timestamp=Dec 27, 2026`;

function fixture(
  t,
  { status = "Accepted", signer = identity, fail = "" } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "waffle-sign-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const run = (program, ...args) => {
    const command = [program, ...args].join(" ");
    calls.push(command);
    if (fail && command.startsWith(fail)) throw new Error("simulated failure");
    if (args[0] === "find-identity") return signer;
    if (args[0] === "notarytool")
      return JSON.stringify({
        id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        status,
      });
    if (args[0] === "--display") return signature;
    return "";
  };
  return { root, calls, run };
}

test("codesign can find the temporary identity and cleanup restores the search list", (t) => {
  for (const fail of ["", "codesign --force"]) {
    const { root, run } = fixture(t, { fail });
    const original = ["/Users/runner/login.keychain-db", "/tmp/other keychain"];
    let search = [...original];
    let signatures = 0;
    const execute = (program, ...args) => {
      if (args[0] === "list-keychains") {
        assert.deepEqual(args.slice(1, 3), ["-d", "user"]);
        if (args[3] === "-s") search = args.slice(4);
        return search.map((path) => `    "${path}"`).join("\n");
      }
      if (program === "codesign" && args[0] === "--force") {
        const keychain = args[args.indexOf("--keychain") + 1];
        assert.deepEqual(search, [keychain, ...original]);
        signatures++;
      }
      return run(program, ...args);
    };
    const sign = () => signAndNotarise(root, credentials, execute);
    if (fail) assert.throws(sign, /simulated failure/);
    else sign();
    assert.equal(signatures, fail ? 1 : 3);
    assert.deepEqual(search, original);
  }
});

test("sign the Mac package inside out and staple only after acceptance", (t) => {
  const { root, run, calls } = fixture(t);
  assert.equal(
    signAndNotarise(root, credentials, run),
    "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  );
  const signs = calls.filter((c) => c.startsWith("codesign --force"));
  assert.equal(signs.length, 3);
  for (const command of signs) {
    assert.match(command, /--options runtime/);
    assert.match(command, /--timestamp/);
    assert.doesNotMatch(command, /--deep/);
  }
  const arch = "arm64";
  const files = signs.filter((c) => c.includes("/" + arch + "/"));
  assert.equal(files.length, 3);
  const server = files.findIndex((c) =>
    c.endsWith("/MacOS/bloodwaffle-server"),
  );
  assert(
    server >= 0 &&
      server < files.findIndex((c) => c.endsWith("/Bloodwaffle.app")),
  );
  assert(files.some((c) => c.endsWith("/bloodwaffle")));
  const submitted = calls.findIndex((c) =>
    c.startsWith("xcrun notarytool submit"),
  );
  assert(submitted > calls.indexOf(signs.at(-1)));
  assert.match(calls[submitted], /--wait/);
  assert.equal(
    calls
      .slice(submitted + 1)
      .filter((c) => c.startsWith("xcrun stapler staple ")).length,
    1,
  );
  assert(calls.some((c) => c.startsWith("security delete-keychain")));
});

test("a missing secret or wrong team prevents the first signature", (t) => {
  const { root, run, calls } = fixture(t, {
    signer: identity.replace(team, "9999999999"),
  });
  for (const key of Object.keys(credentials)) {
    assert.throws(
      () => signAndNotarise(root, { ...credentials, [key]: "" }, run),
      /Missing/,
    );
  }
  assert.equal(calls.length, 0);
  assert.throws(() => signAndNotarise(root, credentials, run), /Developer ID/);
  assert(!calls.some((c) => c.startsWith("codesign")));
  assert(calls.some((c) => c.startsWith("security delete-keychain")));
});

test("rejection, timeout and stapling errors stop the release and clean up credentials", (t) => {
  for (const options of [
    { status: "Invalid" },
    { status: "In Progress" },
    { fail: "security import" },
    { fail: "codesign --force" },
    { fail: "xcrun notarytool" },
    { fail: "xcrun stapler staple" },
  ]) {
    const { root, run, calls } = fixture(t, options);
    assert.throws(
      () => signAndNotarise(root, credentials, run),
      /simulated failure|notari/i,
    );
    if (options.status)
      assert(!calls.some((c) => c.startsWith("xcrun stapler")));
    assert(calls.some((c) => c.startsWith("security delete-keychain")));
    const file = calls
      .find((c) => c.startsWith("security import "))
      .split(" ")[2];
    assert(!existsSync(file));
  }
});

test("distribution checks reject ad-hoc code, missing tickets and Gatekeeper failures", (t) => {
  const good = fixture(t);
  checkDistribution(good.root, team, good.run);
  for (const fail of [
    "codesign --verify",
    "xcrun stapler validate",
    "spctl --assess",
    "syspolicy_check distribution",
  ]) {
    const { root, run } = fixture(t, { fail });
    assert.throws(
      () => checkDistribution(root, team, run),
      /simulated failure/,
    );
  }
  for (const invalid of [
    "Signature=adhoc",
    signature.replace(team, "Z"),
    signature.replace("runtime", ""),
    signature.replace("Timestamp=", ""),
  ]) {
    assert.throws(
      () => checkDistribution(good.root, team, () => invalid),
      /signature/i,
    );
  }
});
test("notary diagnostics expose only a valid submission ID and safe status", (t) => {
  const { root, run } = fixture(t);
  for (const id of [
    "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    "bad\n::warning::secret",
  ]) {
    const exec = (program, ...args) =>
      args[0] === "notarytool"
        ? JSON.stringify({ status: "Invalid", id })
        : run(program, ...args);
    assert.throws(
      () => signAndNotarise(root, credentials, exec),
      (error) => {
        assert.doesNotMatch(error.message, /secret/);
        if (id.startsWith("aaa")) assert(error.message.includes(id));
        return true;
      },
    );
  }
});
test("secret-bearing security commands use one stdin line", () => {
  for (const command of [
    "import",
    "unlock-keychain",
    "set-key-partition-list",
    "create-keychain",
  ]) {
    assert.equal(
      securityInput([command, "-p", "abcd", "/tmp/test"]),
      command + " -p abcd /tmp/test\n",
    );
    assert.throws(() => securityInput([command, "bad\nhelp"]), /Unexpected/);
  }
  assert.equal(securityInput(["delete-keychain", "file"]), undefined);
});
