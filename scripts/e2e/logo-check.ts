import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { APP_DIR, buildAppWhenOutdated, sleep, withIsolatedApp } from "../lib/app-harness.mjs";
import { createState, PROJECTS } from "./task-detail-samples.mjs";

const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-logo-shots-")));
const ICON = join(APP_DIR, "build", "icon.png");
const VIEWPORT = { width: 1600, height: 950 };
const DRAWING_SIZE = 64;
const ICON_SIZE = 512;
const LOGO_SIZE = 28;
const LOGO_ZOOM = 8;
const TRANSITION_MS = 400;
const TEAL = "11,107,102,255";
const WHITE = "255,255,255,255";
const LIGHT_TEAL = "127,224,207,255";
const COLOUR_POINTS = [
  { name: "background, top", x: 32, y: 5, colour: TEAL },
  { name: "background between the sails", x: 32, y: 22, colour: TEAL },
  { name: "left sail", x: 20, y: 48, colour: WHITE },
  { name: "right sail", x: 46, y: 48, colour: WHITE },
  { name: "middle sail", x: 32, y: 48, colour: LIGHT_TEAL },
];
const CORNER_POINTS = [
  { name: "top left corner", x: 0.2, y: 0.2 },
  { name: "top right corner", x: 63.8, y: 0.2 },
  { name: "bottom left corner", x: 0.2, y: 63.8 },
  { name: "bottom right corner", x: 63.8, y: 63.8 },
];
const THEMES = [
  { theme: "light", label: "Light", rail: "rgb(255, 255, 255)" },
  { theme: "dark", label: "Dark", rail: "rgb(27, 28, 31)" },
];

interface Point {
  name: string;
  x: number;
  y: number;
}

interface Picture {
  width: number;
  height: number;
  colours: string[];
}

interface MainProcess {
  evaluate(expression: string): Promise<Picture>;
  close(): void;
}

const results: boolean[] = [];
function check(name: string, passed: boolean, detail = "") {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function readPicture(main: MainProcess, png: string, points: Point[]) {
  return main.evaluate(`(() => {
    const image = require("electron").nativeImage.createFromBuffer(Buffer.from(${JSON.stringify(png)}, "base64"));
    const { width, height } = image.getSize();
    const bgra = image.toBitmap();
    const colours = ${JSON.stringify(points)}.map(({ x, y }) => {
      const start = (Math.floor((y * height) / ${DRAWING_SIZE}) * width + Math.floor((x * width) / ${DRAWING_SIZE})) * 4;
      return [bgra[start + 2], bgra[start + 1], bgra[start], bgra[start + 3]].join(",");
    });
    return { width, height, colours };
  })()`);
}

function checkColours(name: string, colours: string[]) {
  COLOUR_POINTS.forEach((point, index) => check(`${name}, ${point.name} (${point.x}, ${point.y})`, colours[index] === point.colour, `rgba ${colours[index]}, expected ${point.colour}`));
}

async function checkIcon(main: MainProcess) {
  const { width, height, colours } = await readPicture(main, readFileSync(ICON).toString("base64"), [...COLOUR_POINTS, ...CORNER_POINTS]);
  check(`icon.png is ${ICON_SIZE}x${ICON_SIZE}`, width === ICON_SIZE && height === ICON_SIZE, `${width}x${height}`);
  checkColours("icon.png", colours);
  CORNER_POINTS.forEach((point, index) => {
    const colour = colours[COLOUR_POINTS.length + index];
    check(`icon.png, ${point.name} is transparent`, colour?.split(",")[3] === "0", `rgba ${colour}`);
  });
}

await buildAppWhenOutdated();
try {
  await withIsolatedApp({ name: "logo", projects: PROJECTS, createState, shotsDir: SHOTS, viewport: VIEWPORT }, async ({ page, openMain }) => {
    const main: MainProcess = await openMain();
    try {
      await checkIcon(main);
      const shown: string[] = [];
      for (const { theme, label, rail } of THEMES) {
        await page.type("theme-select", theme);
        await sleep(TRANSITION_MS);
        await page.shoot(`app-${theme}`);
        const { box, choice, railColour } = await page.evaluate(`(() => {
          const { x, y, width, height } = document.querySelector(".brand .logo").getBoundingClientRect();
          const choice = document.querySelector('[data-testid="theme-select"]').selectedOptions[0].textContent;
          return { box: { x, y, width, height }, choice, railColour: getComputedStyle(document.querySelector(".rail")).backgroundColor };
        })()`);
        const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { ...box, scale: LOGO_ZOOM } });
        const { colours } = await readPicture(main, data, COLOUR_POINTS);
        shown.push(colours.join(" "));
        checkColours(`app ${theme}`, colours);
        check(`app ${theme}, the logo keeps its size`, box.width === LOGO_SIZE && box.height === LOGO_SIZE, `${box.width}x${box.height}`);
        check(`app ${theme}, the theme control shows ${label} and the left bar follows`, choice === label && railColour === rail, `control "${choice}", left bar ${railColour}, expected ${rail}`);
      }
      check("the logo has the same colours in light and dark", shown[0] === shown[1], shown.join(" | "));
    } finally {
      main.close();
    }
  });
} catch (error) {
  check("the check runs to its end", false, error instanceof Error ? error.stack : String(error));
}
const passedCount = results.filter(Boolean).length;
const isPassed = passedCount === results.length;
console.log(`Screenshots in ${SHOTS}`);
console.log(`${isPassed ? "PASS" : "FAIL"} ${passedCount}/${results.length} checks passed`);
process.exit(isPassed ? 0 : 1);
