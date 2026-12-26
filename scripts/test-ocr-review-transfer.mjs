import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const require = createRequire(resolve(process.env.WARAQAH_READER_MODULES || ".", "package.json"));
const { chromium } = require("playwright");
const evidence = resolve(process.env.WARAQAH_TRANSFER_EVIDENCE || "/tmp/waraqah-transfer-evidence");
await mkdir(evidence, { recursive: true });
const server = await createServer({
  configFile: false,
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": resolve("src") } },
  server: { host: "127.0.0.1", port: 0, hmr: false },
  logLevel: "error",
});
await server.listen();
const port = server.httpServer.address().port;
const origin = "http://127.0.0.1:" + port;
let browser;
const results = [];
const blockedRequests = [];
try {
  browser = await chromium.launch({
    executablePath: process.env.WARAQAH_READER_CHROMIUM || undefined,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const context = await browser.newContext({
    viewport: { width: 900, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    blockedRequests.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  const sentinel = "clipboard-sentinel";
  const read = () => page.evaluate(() => navigator.clipboard.readText());
  const seed = () => page.evaluate((value) => navigator.clipboard.writeText(value), sentinel);
  const record = (name, actual, expected) =>
    results.push({ name, actual, expected, pass: actual === expected });
  const extract = () => page.getByRole("button", { name: "Extract text on device" }).click();
  const editor = () => page.getByRole("textbox", { name: "Text to review and correct" });
  const open = async () => {
    await page.goto(origin + "/scripts/ocr-review-transfer-fixture.html");
    await extract();
    await editor().waitFor();
  };
  await open();
  const before = await editor().inputValue();
  await page.getByRole("checkbox", { name: /I checked the amounts/ }).check();
  await page.getByRole("radio", { name: /An amount is missing/ }).check();
  await editor().focus();
  await page.keyboard.press("Control+a");
  await seed();
  await page.keyboard.press("Control+c");
  record("uncertain Ctrl+C clipboard", await read(), sentinel);
  await seed();
  await page.keyboard.press("Control+x");
  record("uncertain Ctrl+X clipboard", await read(), sentinel);
  record("uncertain Ctrl+X draft remains", await editor().inputValue(), before);

  await open();
  await page.getByRole("combobox", { name: "OCR source image" }).selectOption("original");
  await extract();
  await editor().waitFor();
  const raw = page.getByText("UNVERIFIED TOTAL 999.99", { exact: true });
  await raw.waitFor();
  const bounds = await raw.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2, width: rect.width };
  });
  await seed();
  await page.mouse.move(bounds.x + 1, bounds.y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 1, bounds.y, { steps: 15 });
  await page.mouse.up();
  await page.keyboard.press("Control+c");
  record("unapproved comparison mouse selection clipboard", await read(), sentinel);
  await page.getByRole("checkbox", { name: /I checked the amounts/ }).check();
  await page.getByRole("radio", { name: /I compared each amount/ }).check();
  // Cross-selection is deliberately injected only to exercise the capture guard,
  // because ordinary pointer selection is disabled on the unreviewed comparison.
  await raw.evaluate((element) => {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await seed();
  await page.keyboard.press("Control+c");
  record("unapproved comparison even after current review", await read(), sentinel);
  await editor().focus();
  await page.keyboard.press("Control+a");
  await seed();
  await page.keyboard.press("Control+c");
  record("approved current Ctrl+C exact Unicode", await read(), "ORIGINAL TOTAL ٢٤٫٧٥");
  await editor().fill("ORIGINAL TOTAL ١٬٢٣٤٫٥٠");
  await editor().focus();
  await page.keyboard.press("Control+a");
  await seed();
  await page.keyboard.press("Control+x");
  record("edit invalidates approval before Ctrl+X", await read(), sentinel);
  record("edited draft remains", await editor().inputValue(), "ORIGINAL TOTAL ١٬٢٣٤٫٥٠");
  await page.screenshot({ path: resolve(evidence, "review.png") });
  await context.close();
} finally {
  await browser?.close();
  await server.close();
  await writeFile(
    resolve(evidence, "transfer-results.json"),
    JSON.stringify({ results, blockedRequests }, null, 2),
  );
  console.log(JSON.stringify({ results, blockedRequests }, null, 2));
}
assert(
  results.length === 8 && results.every((result) => result.pass),
  "clipboard transfer regression",
);
