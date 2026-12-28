import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import icon from "../../../../build/icon.svg?raw";
import { Logo } from "./Logo";

const FIXED_VIEW_BOX = "0 0 64 64";
const FIXED_SHAPES = [
  { tag: "rect", attributes: { x: "0.5", y: "0.5", width: "63", height: "63", rx: "15", fill: "#0b6b66" } },
  { tag: "path", attributes: { fill: "#ffffff", d: "M30 10C27 28 20 43 9 53H23C28 43 31 28 30 10Z" } },
  { tag: "path", attributes: { fill: "#ffffff", d: "M34 10C35 28 43 44 56 53H42C36 44 33 30 34 10Z" } },
  { tag: "path", attributes: { fill: "#7fe0cf", d: "M32 33C33 41 35 48 39 53H26C30 47 32 41 32 33Z" } },
];

function elementsOf(markup: string) {
  return [...markup.matchAll(/<([a-z][\w:-]*)([^>]*)>/gi)].map(([, tag, attributes = ""]) => ({
    tag,
    attributes: Object.fromEntries([...attributes.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value])),
  }));
}

const logo = renderToStaticMarkup(createElement(Logo));

describe.each([
  ["icon.svg", icon],
  ["the logo in the app", logo],
])("%s", (_name, markup) => {
  const [root, ...shapes] = elementsOf(markup);

  it("has exactly the shapes and colours of the fixed drawing", () => {
    expect(shapes).toEqual(FIXED_SHAPES);
  });

  it("uses the frame of the fixed drawing", () => {
    expect(root?.tag).toBe("svg");
    expect(root?.attributes["viewBox"]).toBe(FIXED_VIEW_BOX);
  });
});

describe("the logo in the app", () => {
  it("keeps its size, its class and its place outside the accessibility tree", () => {
    expect(elementsOf(logo)[0]?.attributes).toMatchObject({ class: "logo", width: "28", height: "28", "aria-hidden": "true" });
  });

  it("does not take colours from the theme", () => {
    expect(logo).not.toContain("var(");
  });
});
