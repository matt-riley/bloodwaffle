import { writeFile } from "node:fs/promises";

// Each grid has a transparent margin, an ink outline and a gold rim.
function mark(size, margin, outline, pocket, gap) {
  const edge = margin + outline;
  const start = (size - pocket * 3 - gap * 2) / 2;
  const rect = (x, y, width, radius, fill) =>
    `  <rect x="${x}" y="${y}" width="${width}" height="${width}" rx="${radius}" fill="${fill}"/>`;
  const ink = "#271A21";
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`,
    rect(margin, margin, size - margin * 2, outline * 3, ink),
    rect(edge, edge, size - edge * 2, outline * 2, "#F6B946"),
  ];
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      const x = start + column * (pocket + gap);
      const y = start + row * (pocket + gap);
      lines.push(rect(x, y, pocket, 0, ink));
    }
  }
  return lines.join("\n") + "\n</svg>\n";
}

await writeFile("web/icon.svg", mark(16, 0, 1, 2, 2));
await writeFile("web/waffle-20.svg", mark(20, 0, 1, 4, 2));
await writeFile("web/waffle-24.svg", mark(24, 1, 1, 4, 3));
await writeFile(
  "mac/Bloodwaffle.icon/Assets/Waffle.svg",
  mark(1024, 176, 12, 144, 48),
);
