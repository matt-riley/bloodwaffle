import { copyFile, mkdir } from "node:fs/promises";
await mkdir("web/vendor", { recursive: true });
for (const [file, name] of [
  ["xterm/lib/xterm.js", "xterm.js"],
  ["xterm/css/xterm.css", "xterm.css"],
  ["addon-fit/lib/addon-fit.js", "fit.js"],
  ["xterm/LICENSE", "LICENSE-xterm"],
  ["addon-fit/LICENSE", "LICENSE-fit"],
])
  await copyFile("node_modules/@xterm/" + file, "web/vendor/" + name);
