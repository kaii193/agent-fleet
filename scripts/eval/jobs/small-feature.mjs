export const smallFeature = {
  id: "small-feature",
  name: "Small feature",
  task: `Add coupons to the cart. Export \`applyCoupon(cart, code, today)\` from \`src/cart.mjs\`. It returns a new cart whose \`discountPercent\` is the coupon's percent, and \`cartTotal\` then takes that discount off the sum, rounded to the nearest cent. The coupons are in \`src/coupons.mjs\`. A code matches whatever its letter case. An unknown code, or one whose \`expiresOn\` day is before \`today\` (both \`YYYY-MM-DD\`), is refused with an Error whose message names the code. The last day of a coupon still counts.`,
  allowed: ["src/cart.mjs", "test/**", "README.md"],
  files: {
    "package.json": `{ "name": "corner-shop", "version": "1.0.0", "private": true, "type": "module", "scripts": { "test": "node --test" } }\n`,
    "README.md": `# Corner shop\n\nCart functions for the shop. All prices are in cents.\n\n- \`addItem(cart, item)\` returns a new cart with the item in it.\n- \`cartTotal(cart)\` returns the total in cents.\n\nRun the tests with \`npm test\`.\n`,
    "src/coupons.mjs": `export const COUPONS = [\n  { code: "SPRING10", percent: 10, expiresOn: "2026-06-30" },\n  { code: "WELCOME25", percent: 25, expiresOn: "2030-12-31" },\n  { code: "OLD50", percent: 50, expiresOn: "2020-01-31" },\n];\n`,
    "src/cart.mjs": `export function createCart() {\n  return { items: [] };\n}\n\nexport function addItem(cart, item) {\n  if (!Number.isInteger(item.priceCents) || item.priceCents < 0) throw new Error(\`Invalid price for \${item.name}\`);\n  return { ...cart, items: [...cart.items, item] };\n}\n\nexport function cartTotal(cart) {\n  return cart.items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);\n}\n`,
    "test/cart.test.mjs": `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { addItem, cartTotal, createCart } from "../src/cart.mjs";\n\ntest("adds up price times quantity", () => {\n  const cart = addItem(addItem(createCart(), { name: "tea", priceCents: 350, quantity: 2 }), { name: "cup", priceCents: 1200, quantity: 1 });\n  assert.equal(cartTotal(cart), 1900);\n});\n\ntest("refuses a negative price", () => {\n  assert.throws(() => addItem(createCart(), { name: "tea", priceCents: -1, quantity: 1 }), /tea/);\n});\n`,
  },
  hiddenTest: `import assert from "node:assert/strict";
import { test } from "node:test";
import { addItem, applyCoupon, cartTotal, createCart } from "../src/cart.mjs";

const cart = addItem(createCart(), { name: "tea", priceCents: 335, quantity: 3 });

test("takes the percent off, rounded to the cent, and leaves the given cart alone", () => {
  assert.equal(cartTotal(applyCoupon(cart, "spring10", "2026-06-30")), 905);
  assert.equal(cartTotal(applyCoupon(cart, "WELCOME25", "2026-06-30")), 754);
  assert.equal(cartTotal(cart), 1005);
});

test("refuses an unknown and an expired code by name", () => {
  assert.throws(() => applyCoupon(cart, "NOPE", "2026-06-30"), (error) => error instanceof Error && /NOPE/i.test(error.message));
  assert.throws(() => applyCoupon(cart, "SPRING10", "2026-07-01"), (error) => error instanceof Error && /SPRING10/i.test(error.message));
});
`,
};
