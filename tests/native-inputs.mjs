import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const swiftFiles = (path) =>
  statSync(path).isDirectory()
    ? readdirSync(path)
        .sort()
        .flatMap((name) => swiftFiles(join(path, name)))
    : path.endsWith(".swift")
      ? [path]
      : [];

// The Swift files compiled into a product: its target and the local targets
// that one depends on. The manifest is what "swift package dump-package"
// evaluated, so any Swift expression in Package.swift is already resolved.
export function swiftInputs(manifest, root, product) {
  const targets = new Map(manifest.targets.map((t) => [t.name, t]));
  const seen = new Set();
  const files = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const target = targets.get(name);
    if (!target?.path)
      throw new Error("Cannot find the sources of target " + name);
    const excluded = (target.exclude ?? []).map((path) =>
      join(root, target.path, path),
    );
    const found = (target.sources ?? ["."])
      .flatMap((path) => swiftFiles(join(root, target.path, path)))
      .filter(
        (file) =>
          !excluded.some(
            (path) => file === path || !relative(path, file).startsWith(".."),
          ),
      );
    if (!found.length) throw new Error("No Swift sources in target " + name);
    for (const file of found) files.add(file);
    for (const dependency of target.dependencies) {
      // External products are pinned by Package.resolved.
      if (dependency.product) continue;
      const local = (dependency.byName ?? dependency.target)?.[0];
      if (!local) throw new Error("Unknown dependency of target " + name);
      visit(local);
    }
  };
  visit(product);
  return [...files].sort();
}
