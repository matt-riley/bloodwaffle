import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const repeatCommand = "node --test item.test.mjs";
export const repeatModel = {
  toolPath: true,
  respond({ messages }) {
    const prompt = messages.at(-1).content;
    if (prompt === "Run four checks" || prompt === "Revoke repeats") {
      const check = {
        name: "bash",
        args: { command: repeatCommand, timeout: 30 },
      };
      return {
        calls: Array(prompt === "Run four checks" ? 4 : 2).fill(check),
      };
    }
    return { text: "Done" };
  },
};

export async function repeatRunner({ dir, folder }) {
  const tools = join(dir, "../tools");
  await mkdir(tools);
  await writeFile(join(folder, "item.test.mjs"), "// Disposable test\n");
  // Hold each start outside the project so the client can see the live
  // allowance before the next request, without changing project controls.
  await writeFile(
    join(tools, "node"),
    `#!/bin/sh
echo "$*" >> ../starts
number=$(wc -l < ../starts | tr -d ' ')
while [ ! -e "../release-$number" ]; do sleep 0.02; done
printf '# tests 1\\n# pass 1\\n'
`,
    { mode: 0o700 },
  );
  return {
    async starts() {
      const log = await readFile(join(folder, "../starts"), "utf8").catch(
        (error) => {
          if (error.code === "ENOENT") return "";
          throw error;
        },
      );
      return log.split("\n").filter(Boolean);
    },
    release: (n) => writeFile(join(folder, "../release-" + n), ""),
  };
}
