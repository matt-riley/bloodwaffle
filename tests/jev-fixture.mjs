// Build a disposable test executable. The shipped adapter has no test mode,
// credential fallback or destination override. Intercept only after the C
// boundary has identified the fixed endpoint and checked the synthetic header.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export async function jevFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "bloodwaffle-jev-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const path of ["package.blood", "package.lock", "src"])
    await cp(path, join(dir, path), { recursive: true });
  const path = join(dir, "src/transport.c");
  const source = await readFile(path, "utf8");
  const marker = "    SET(URL, address);";
  if (!source.includes(marker))
    throw new Error("Missing test transport boundary");
  await writeFile(
    path,
    source
      .replace(
        marker,
        `
    if (system_one) {
        const char *port = getenv("BW_STUB_PORT");
        if (!port || !*port || strspn(port, "0123456789") != strlen(port) ||
            strcmp(address,"https://api.typesafe.ai/v1/systemone") ||
            !memmem(headers,h,"Bearer stub-only",16)) goto fail;
        char stub[96];
        snprintf(stub,sizeof(stub),"http://127.0.0.1:%s/v1/systemone",port);
        free(address);
        address = strdup(stub);
        if (!address) goto fail;
    }
    if (strncmp(address,"http://127.0.0.1:",17)) goto fail;
` + marker,
      )
      .replace(
        "#include <curl/curl.h>",
        "#define _GNU_SOURCE\n#include <curl/curl.h>",
      ),
  );
  const executable = join(dir, "bloodwaffle");
  execFileSync("blood", ["build", "--offline", "-o", executable], {
    cwd: dir,
    stdio: "inherit",
  });
  return { executable, jevStub: true, web: resolve("web") };
}
