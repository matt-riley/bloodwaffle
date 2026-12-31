import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { btn, browserName } from "./helpers.mjs";

// Reviewed sRGB swatches from #142. Check the same design on each engine
// independently, away from antialiased glyphs, icons and rounded corners.
const palette = {
  light: { brand: "b9331b", focus: "255691" },
  dark: { brand: "ff8265", focus: "a9ceff" },
};

// The changing elapsed and remaining seconds are the only masked regions.
// Their text and role are checked in the live page before capturing.
const shot = {
  animations: "disabled",
  style: "[role=timer] { visibility:hidden }",
};

async function paint(page, box, theme, issues) {
  const x = Math.round(box.x),
    y = Math.round(box.y + box.height / 2);
  const clip = { x: x - 4, y: y - 4, width: 12, height: 8 };
  const png = await page.screenshot({ ...shot, clip });
  const actual = await page.evaluate(async (png) => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
    const colors = (start, end) => {
      const result = [];
      for (let y = 0; y < image.height; y++)
        for (let x = start; x < end; x++) {
          const pos = (y * image.width + x) * 4;
          result.push(
            Array.from(pixels.slice(pos, pos + 3), (v) =>
              v.toString(16).padStart(2, "0"),
            ).join(""),
          );
        }
      return result;
    };
    return { focus: colors(0, 2), brand: colors(6, 8) };
  }, png.toString("base64"));
  for (const [name, pixels] of Object.entries(actual)) {
    const expected = palette[theme][name];
    const different = pixels.filter((pixel) => pixel !== expected);
    if (different.length)
      issues.push(
        name +
          " paint expected #" +
          expected +
          ", actual #" +
          different[0] +
          " (" +
          different.length +
          "/" +
          pixels.length +
          " pixels differ)",
      );
  }
}

export async function capture(page, scene, issues = [], measurements = {}) {
  const { width, height } = page.viewportSize();
  const id = [
    browserName,
    scene.role,
    scene.name,
    scene.theme,
    width + "x" + height,
  ].join("-");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth,
  );
  if (overflow > width)
    issues.push("page overflow: expected <= " + width + ", actual " + overflow);
  const output = process.env.BW_GRIDDLE_SHOTS;
  if (output || issues.length) {
    // Reject unexpected paths or links before writing a screenshot, even on failure.
    for (const frame of page.frames()) {
      const unsafe = await frame.evaluate(() => {
        const sensitive =
          /bloodwaffle-integration-|#(?:owner|invite|login)=|Bearer\s+|[a-f0-9]{64}/i;
        return (
          sensitive.test(document.body.innerText) ||
          Array.from(
            document.querySelectorAll("input, textarea"),
            (control) => control.value,
          ).some((value) => sensitive.test(value))
        );
      });
      if (unsafe) throw new Error("Unsafe Griddle capture");
    }
    const folder = issues.length
      ? await mkdtemp(join(tmpdir(), "griddle-"))
      : output;
    await mkdir(folder, { recursive: true });
    const path = join(folder, id);
    const details = {
      id,
      scene,
      width,
      height,
      measurements,
      issues,
      locale: "en-GB",
      timezone: "UTC",
      scale: 1,
      motion: "reduce",
      engine: page.context().browser().version(),
    };
    // Only the synthetic scene, fixed labels, pixel values and dimensions
    // are recorded. Never serialise a request, console message or URL.
    await page.screenshot({ ...shot, path: path + ".png" });
    await writeFile(path + ".json", JSON.stringify(details, null, 2));
    if (issues.length) assert.fail(id + "\n" + issues.join("\n") + "\n" + path);
  }
}

export async function check(page, scene) {
  const issues = [],
    measurements = {};
  const { width, height } = page.viewportSize();
  const theme = await page.locator("html").getAttribute("data-theme");
  if (theme !== scene.theme)
    issues.push("appearance expected " + scene.theme + ", actual " + theme);
  const controls = [scene.audience, scene.action];
  if (scene.name === "decision") controls.push("Review");
  if (scene.action === "Queue text") controls.push("Stop agent");
  for (const name of controls) {
    const button = btn(
      name === "Review"
        ? page.getByRole("region", { name: "Pending review" })
        : page,
      name,
    );
    const count = await button.count();
    if (count !== 1 || !(await button.isVisible())) {
      issues.push(
        name +
          " expected one visible button, actual " +
          (count === 1 ? "hidden" : count),
      );
      continue;
    }
    const box = await button.boundingBox();
    if (!box) {
      issues.push(name + " missing bounds");
      continue;
    }
    measurements[name] = box;
    if (
      box.x < 0 ||
      box.y < 0 ||
      box.x + box.width > width ||
      box.y + box.height > height
    )
      issues.push(name + " outside viewport " + JSON.stringify(box));
    const minimum = scene.touch ? 44 : 24;
    if (box.width < minimum || box.height < minimum)
      issues.push(
        name +
          " expected minimum " +
          minimum +
          ", actual " +
          JSON.stringify(box),
      );
    const hit = await button.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return el.contains(
        document.elementFromPoint(x + width / 2, y + height / 2),
      );
    });
    if (!hit) issues.push(name + " obscured");
    if (
      name === scene.audience &&
      (await button.evaluate(
        (el) =>
          el.scrollWidth > el.clientWidth + 1 ||
          el.scrollHeight > el.clientHeight + 1,
      ))
    )
      issues.push(name + " clipped");
    if (name === scene.action) {
      const expected = scene.touch ? 44 : 36;
      if (box.width !== expected || box.height !== expected)
        issues.push(
          name +
            " size expected " +
            expected +
            ", actual " +
            JSON.stringify(box),
        );
      await button.focus();
      const focused = await button.evaluate((el) =>
        el.matches(":focus-visible"),
      );
      if (!focused) issues.push(name + " focus missing");
      if (!scene.forced && !scene.zoom && !issues.length)
        await paint(page, box, scene.theme, issues);
    }
  }
  await capture(page, scene, issues, measurements);
}
