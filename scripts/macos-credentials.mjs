// Run only on the maintainer's Mac. Keep the signing key outside the checkout.
import { spawnSync } from "node:child_process";
import {
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  X509Certificate,
} from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

const root = join(homedir(), "Library/Application Support/Bloodwaffle Signing");
const service = "me.mattriley.bloodwaffle.developer-id";
const openssl = "/usr/bin/openssl";
const security = "/usr/bin/security";
const repo = "matt-riley/bloodwaffle";
const environment = "macos-signing";

// Never include input, output or command arguments in an error message.
function run(program, args, input, message) {
  const { status, stdout } = spawnSync(program, args, { input, stdio: "pipe" });
  if (status !== 0) throw new Error(message);
  return stdout;
}

function passwordFor(id) {
  return run(
    security,
    ["find-generic-password", "-s", service, "-a", id, "-w"],
    undefined,
    "Could not read the signing key password from the login Keychain",
  )
    .toString()
    .trim();
}

function request(email) {
  if (!/^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9.-]+$/.test(email ?? ""))
    throw new Error(
      "Provide the email address to include in the Apple request",
    );
  const id = randomBytes(8).toString("hex");
  const folder = join(root, id);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(folder, { mode: 0o700 });
  const path = join(folder, "signing.key");
  const csr = join(
    homedir(),
    "Downloads",
    `Bloodwaffle-${id}.certSigningRequest`,
  );
  const passphrase = randomBytes(32).toString("hex");
  // Send the random password over a private pipe, never in the argument list.
  run(
    security,
    ["-i"],
    `add-generic-password -s ${service} -a ${id} -w ${passphrase}\n`,
    "Could not save the password in the login Keychain",
  );
  if (passwordFor(id) !== passphrase) throw new Error("Keychain check failed");
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: {
      type: "pkcs8",
      format: "pem",
      cipher: "aes-256-cbc",
      passphrase,
    },
  });
  writeFileSync(path, privateKey, { flag: "wx", mode: 0o600 });
  const data = run(
    openssl,
    [
      "req",
      "-new",
      "-sha256",
      "-key",
      path,
      "-passin",
      "stdin",
      "-subj",
      `/CN=Bloodwaffle Developer ID Application/emailAddress=${email}`,
    ],
    passphrase + "\n",
    "Could not create the certificate request",
  );
  run(
    openssl,
    ["req", "-verify", "-noout"],
    data,
    "Certificate request verification failed",
  );
  writeFileSync(csr, data, { flag: "wx", mode: 0o600 });
  console.log("Verified certificate request", csr);
}

export function verifyEnvironment(settings, rules) {
  const policy = settings.deployment_branch_policy;
  const [branch] = rules.branch_policies;
  if (
    settings.name !== environment ||
    !policy?.custom_branch_policies ||
    policy.protected_branches !== false ||
    rules.total_count !== 1 ||
    branch?.type !== "branch" ||
    branch.name !== "main"
  )
    throw new Error(
      "The macos-signing environment must allow only the main branch",
    );
}

function github(path) {
  return JSON.parse(
    run(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        `repos/${repo}/environments/${environment}${path}`,
      ],
      undefined,
      "Could not verify GitHub environment settings",
    ),
  );
}

function upload(id, certificate, apiKey, issuer) {
  const keyId = /^AuthKey_([A-Z0-9]{10,})\.p8$/.exec(basename(apiKey))?.[1];
  if (
    !/^[a-f0-9]{16}$/.test(id) ||
    !keyId ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(issuer)
  )
    throw new Error(
      "Check the request ID, AuthKey filename and Team Key Issuer ID",
    );
  const cert = new X509Certificate(readFileSync(certificate));
  const team = /^OU=([A-Z0-9]{10})$/m.exec(cert.subject)?.[1];
  if (
    !team ||
    !/^CN=Developer ID Application: /m.test(cert.subject) ||
    !/^CN=Developer ID Certification Authority$/m.test(cert.issuer) ||
    !/^OU=G2$/m.test(cert.issuer)
  )
    throw new Error(
      "Expected an Apple Developer ID Application certificate from G2",
    );
  // Include the intermediate in the identity so a new runner has the chain.
  const intermediate = new X509Certificate(
    run(
      "/usr/bin/curl",
      [
        "-fsS",
        "--max-time",
        "30",
        "https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer",
      ],
      undefined,
      "Could not download Apple's G2 certificate",
    ),
  );
  if (
    intermediate.fingerprint256.replaceAll(":", "").toLowerCase() !==
      "f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a" ||
    !cert.verify(intermediate.publicKey)
  )
    throw new Error(
      "Could not verify issuance by Apple's Developer ID G2 authority",
    );
  const ca = join(root, id, "DeveloperIDG2CA.cer");
  writeFileSync(ca, intermediate.raw);
  run(
    security,
    ["verify-cert", "-p", "codeSign", "-c", certificate, "-c", ca, "-q"],
    undefined,
    "The Apple code signing trust check failed. Check the certificate and G2 intermediate",
  );
  const key = join(root, id, "signing.key");
  const passphrase = passwordFor(id);
  if (
    !cert.checkPrivateKey(
      createPrivateKey({ key: readFileSync(key), passphrase }),
    )
  )
    throw new Error(
      "Apple certificate does not match this request's private key",
    );
  const apiData = readFileSync(apiKey);
  if (
    createPrivateKey(apiData).asymmetricKeyDetails?.namedCurve !== "prime256v1"
  )
    throw new Error("Expected an App Store Connect API key");
  run(
    "/usr/bin/xcrun",
    [
      "notarytool",
      "history",
      "--key",
      apiKey,
      "--key-id",
      keyId,
      "--issuer",
      issuer,
      "--output-format",
      "json",
    ],
    undefined,
    "Apple did not validate the Team Key and Issuer ID for notarisation",
  );
  console.log("Verified the signing identity and Apple notary access");

  // LibreSSL reads the input and output passwords on consecutive lines.
  // The PKCS#12 never touches disk on the maintainer's Mac.
  const password = randomBytes(32).toString("hex");
  const archive = run(
    openssl,
    [
      "pkcs12",
      "-export",
      "-inkey",
      key,
      "-passin",
      "stdin",
      "-passout",
      "stdin",
      "-certpbe",
      "PBE-SHA1-3DES",
      "-keypbe",
      "PBE-SHA1-3DES",
    ],
    `${passphrase}\n${password}\n${cert.toString()}\n${intermediate.toString()}\n`,
    "Could not package the Developer ID identity",
  );
  verifyEnvironment(github(""), github("/deployment-branch-policies"));
  const secrets = {
    APPLE_TEAM_ID: team,
    APPLE_NOTARY_KEY_ID: keyId,
    APPLE_NOTARY_ISSUER_ID: issuer,
    APPLE_NOTARY_KEY_BASE64: apiData.toString("base64"),
    MACOS_P12_PASSWORD: password,
    MACOS_P12_BASE64: archive.toString("base64"),
  };
  for (const [name, value] of Object.entries(secrets)) {
    run(
      "gh",
      [
        "secret",
        "set",
        name,
        "--repo",
        "github.com/" + repo,
        "--env",
        environment,
      ],
      value,
      "Could not store " + name + ". Rerun the upload before releasing.",
    );
  }
  const names = new Set(github("/secrets").secrets.map(({ name }) => name));
  if (Object.keys(secrets).some((name) => !names.has(name)))
    throw new Error("GitHub did not confirm all environment secrets");
  console.log(
    `Configured ${repo} / ${environment}. Certificate expires ${cert.validTo}`,
  );
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    if (process.platform !== "darwin" || process.env.CI)
      throw new Error("Run on the maintainer's Mac outside CI");
    process.umask(0o077);
    const [, , command, ...args] = process.argv;
    if (command === "request" && args.length === 1) request(...args);
    else if (command === "upload" && args.length === 4) upload(...args);
    else
      throw new Error(
        "Usage: node scripts/macos-credentials.mjs request EMAIL | upload REQUEST_ID CERTIFICATE.cer AuthKey_ID.p8 ISSUER_ID",
      );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
