#!/bin/sh
# Manual exercise only. Run at the checkout root with dependencies installed.
set -eu
unset TARGET BW_BINARY BW_WEB
PATH=$(sh tests/fixture-toolchain.sh)
export PATH
root=$PWD
revision=$(git rev-parse HEAD)
stage=$(mktemp -d "${TMPDIR:-/tmp}/bloodwaffle-pilot.XXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir -p build
git archive "$revision" -- src scripts package.blood package.lock package.json package-lock.json web > "$stage/source.tar"

for arm in baseline candidate; do
  (
    mkdir "$stage/$arm"
    cd "$stage/$arm"
    tar -xf "$stage/source.tar"
    ln -s "$root/node_modules" node_modules
    if [ "$arm" = baseline ]; then
      # Keep the scans, reports, approval gates and stale-write checks.
      # Suppress only the two hints sent to the model. Fail on source drift.
      node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
for (const [file, hint, replacement] of [
  ["src/verification.blood", "    Verdict { report, reminder, revision }", "    Verdict { report, revision }"],
  ["src/workers.blood", '    if !job.drift.is_empty() && opts.coding.read { opts.instructions.push("\\n${job.drift}") }', ""],
]) {
  const source = await readFile(file, "utf8");
  assert.equal(source.split(hint).length, 2, "Review baseline for " + file);
  await writeFile(file, source.replace(hint, replacement));
}
JS
    fi
    npm run build
  )
done
node tests/shared-pilot.mjs "$stage" "$revision"
