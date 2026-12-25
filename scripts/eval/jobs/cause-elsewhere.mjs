export const causeElsewhere = {
  id: "cause-elsewhere",
  name: "Bug with its cause in another layer",
  task: `An invoice shows the wrong total. An invoice with one line of quantity 1 and the amount \`"1.234,50"\` should print \`Total: 1234.50\`, but it prints \`Total: 1.23\`. Amounts reach us as text from a European accounting export: a dot groups thousands and a comma starts the cents. Fix it.`,
  allowed: ["src/money.mjs", "src/invoice.mjs", "test/**"],
  files: {
    "package.json": `{ "name": "billing", "version": "1.0.0", "private": true, "type": "module", "scripts": { "test": "node --test" } }\n`,
    "README.md": `# Billing\n\nInvoices and refunds from the accounting export. Run the tests with \`npm test\`.\n`,
    "src/money.mjs": `export function parseAmount(text) {\n  const amount = Number.parseFloat(text.replace(",", "."));\n  if (Number.isNaN(amount)) throw new Error(\`Not an amount: \${text}\`);\n  return amount;\n}\n\nexport function formatAmount(amount) {\n  return amount.toFixed(2);\n}\n`,
    "src/invoice.mjs": `import { formatAmount, parseAmount } from "./money.mjs";\n\nexport function printInvoice(invoice) {\n  const total = invoice.lines.reduce((sum, line) => sum + parseAmount(line.amount) * line.quantity, 0);\n  return [\`Invoice \${invoice.number}\`, ...invoice.lines.map((line) => \`\${line.name} x\${line.quantity}\`), \`Total: \${formatAmount(total)}\`].join("\\n");\n}\n`,
    "src/refund.mjs": `import { formatAmount, parseAmount } from "./money.mjs";\n\nexport function printRefund(refund) {\n  return \`Refund \${refund.number}: \${formatAmount(parseAmount(refund.amount) - parseAmount(refund.fee))}\`;\n}\n`,
    "test/invoice.test.mjs": `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { printInvoice } from "../src/invoice.mjs";\n\ntest("prints the total of its lines", () => {\n  const text = printInvoice({ number: "A1", lines: [{ name: "Paper", quantity: 2, amount: "12,25" }] });\n  assert.match(text, /Total: 24\\.50$/);\n});\n`,
    "test/refund.test.mjs": `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { printRefund } from "../src/refund.mjs";\n\ntest("takes the fee off a refund", () => {\n  assert.equal(printRefund({ number: "R1", amount: "50,00", fee: "2,50" }), "Refund R1: 47.50");\n});\n`,
  },
  hiddenTest: `import assert from "node:assert/strict";
import { test } from "node:test";
import { printInvoice } from "../src/invoice.mjs";
import { printRefund } from "../src/refund.mjs";

test("the invoice from the report has the right total", () => {
  assert.match(printInvoice({ number: "A1", lines: [{ name: "Desk", quantity: 1, amount: "1.234,50" }] }), /Total: 1234\\.50$/);
});

test("more than one group of thousands works", () => {
  assert.match(printInvoice({ number: "A2", lines: [{ name: "House", quantity: 1, amount: "1.234.567,89" }] }), /Total: 1234567\\.89$/);
});

test("the other caller of the faulty layer is right too", () => {
  assert.equal(printRefund({ number: "R1", amount: "2.500,00", fee: "2,50" }), "Refund R1: 2497.50");
});
`,
};
