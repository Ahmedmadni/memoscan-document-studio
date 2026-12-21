import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const [directory, playwrightPath] = process.argv.slice(2);
if (!directory || !playwrightPath) {
  throw new Error("Usage: node scripts/test-ocr-preview.mjs PREVIEW_DIR PLAYWRIGHT_ENTRY");
}
const root = resolve(directory);
const { chromium } = await import(pathToFileURL(resolve(playwrightPath)).href);
const csp =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'self' blob: data:";
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, "http://127.0.0.1");
    const file = resolve(root, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": types[extname(file)] ?? "application/octet-stream",
      "Content-Security-Policy": csp,
    });
    createReadStream(file).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  for (const [lang, fixture, expected] of [
    ["eng", "Invoice 12345", ["Invoice", "12345"]],
    ["ara", "فاتورة ضريبية", ["فاتورة", "ضريبية"]],
    ["ara+eng", "Invoice 12345\nفاتورة", ["Invoice", "12345", "فاتورة"]],
  ]) {
    const context = await browser.newContext();
    const external = [];
    const modelRequests = [];
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        external.push(url.href);
        return route.abort();
      }
      if (url.pathname.endsWith(".traineddata.gz")) modelRequests.push(url.pathname);
      return route.continue();
    });
    try {
      const page = await context.newPage();
      await page.goto(origin);
      const base64 = await page.evaluate((sample) => {
        const canvas = document.createElement("canvas");
        canvas.width = 1100;
        canvas.height = 480;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#000";
        ctx.textAlign = "center";
        ctx.font = 'bold 88px "DejaVu Sans", sans-serif';
        sample.split("\n").forEach((line, index) => ctx.fillText(line, 550, 170 + index * 145));
        return canvas.toDataURL("image/png").split(",")[1];
      }, fixture);
      await page.getByLabel("Language").selectOption(lang);
      await page.getByLabel("Image").setInputFiles({
        name: "synthetic.png",
        mimeType: "image/png",
        buffer: Buffer.from(base64, "base64"),
      });
      await page.getByRole("button", { name: "Recognize", exact: true }).click();
      // Wait via a locator instead of evaluating a serialized JS predicate;
      // Chromium must keep the preview's no-unsafe-eval CSP intact.
      await page
        .getByRole("status")
        .filter({
          hasText: /^(Done|Recognition failed|Cancelled or timed out)$/,
        })
        .waitFor({ state: "attached", timeout: 50_000 });
      assert.equal(await page.getByRole("status").textContent(), "Done");
      const recognized = await page.getByLabel("Recognized text").textContent();
      for (const token of expected)
        assert.ok(recognized.includes(token), `Missing ${token}: ${recognized}`);
      for (const model of lang.split("+"))
        assert.ok(modelRequests.includes(`/ocr/lang/${model}.traineddata.gz`));
      assert.deepEqual(external, []);
      console.log(`${lang}: ${recognized.trim().replaceAll("\n", " / ")} (zero external requests)`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
