import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, extname, join } from "node:path";
import { createRequire } from "node:module";
import { PDFDocument } from "pdf-lib";
import { attachReviewedText } from "../src/lib/searchable-pdf.ts";

const require = createRequire(resolve(process.env.WARAQAH_READER_MODULES || ".", "package.json"));
const { chromium } = require("playwright");
const executablePath = process.env.WARAQAH_READER_CHROMIUM || undefined;
const dir = resolve(process.env.WARAQAH_PDF_EVIDENCE || "/tmp/waraqah-reader-evidence");
await mkdir(dir, { recursive: true });
const root = resolve(".");
const html = `<!doctype html><meta charset=utf-8><link rel="stylesheet" href="/node_modules/pdfjs-dist/legacy/web/pdf_viewer.css"><style>#viewerContainer{position:absolute;inset:0;overflow:auto}body{margin:0}</style><div id="viewerContainer"><div id="viewer" class="pdfViewer"></div></div><script type="module">
import * as pdfjsLib from '/node_modules/pdfjs-dist/legacy/build/pdf.mjs';
globalThis.pdfjsLib=pdfjsLib;
const { PDFViewer, EventBus, PDFLinkService, PDFFindController } = await import('/node_modules/pdfjs-dist/legacy/web/pdf_viewer.mjs');
pdfjsLib.GlobalWorkerOptions.workerSrc='/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs';
const bus=new EventBus(), link=new PDFLinkService({eventBus:bus}), find=new PDFFindController({eventBus:bus,linkService:link});
const viewer=new PDFViewer({container:document.querySelector('#viewerContainer'),viewer:document.querySelector('#viewer'),eventBus:bus,linkService:link,findController:find,textLayerMode:1});
link.setViewer(viewer);bus.on('pagesinit',()=>viewer.currentScale=0.8);
const pdf=await pdfjsLib.getDocument({url:'/sample.pdf'}).promise;viewer.setDocument(pdf);link.setDocument(pdf);window.viewer=viewer;window.find=find;window.bus=bus;
</script>`;
let bytes;
let originalBytes;
const srv = createServer(async (req, res) => {
  try {
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html");
      res.end("<!doctype html><body>local synthetic test</body>");
      return;
    }
    if (req.url === "/viewer") {
      res.setHeader("Content-Type", "text/html");
      res.end(html);
      return;
    }
    if (req.url === "/original.pdf") {
      res.setHeader("Content-Type", "application/pdf");
      res.end(Buffer.from(originalBytes));
      return;
    }
    if (req.url === "/sample.pdf") {
      res.setHeader("Content-Type", "application/pdf");
      res.end(Buffer.from(bytes));
      return;
    }
    const path = resolve(root, "." + req.url.split("?")[0]);
    assert(path.startsWith(join(root, "node_modules", "pdfjs-dist") + "/"));
    const contentType =
      {
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".wasm": "application/wasm",
      }[extname(path)] || "application/octet-stream";
    res.setHeader("Content-Type", contentType);
    res.end(await readFile(path));
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + srv.address().port;
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const context = await browser.newContext({
  viewport: { width: 1150, height: 1000 },
  permissions: ["clipboard-read", "clipboard-write"],
});
await context.route("**/*", (route) =>
  route.request().url().startsWith(base) ? route.continue() : route.abort(),
);
const p = await context.newPage();
const results = [];
const mixedLineResults = [];
try {
  await p.goto(base);
  // Each is an independently rendered fictitious invoice with ground-truth
  // positions and UTF-8 amounts; none of these values are real customer data.
  const all = await p.evaluate(() => {
    const samples = [
      [
        ["فاتورة", 430, 75],
        ["٢٤٫٧٥", 50, 145],
        ["١٬٢٣٤٫٥٠", 50, 215],
        ["SAR", 50, 285],
        ["٢٤٫٧٥", 180, 285],
        ["المبلغ", 410, 285],
        ["Invoice", 50, 355],
        ["AB-2049", 210, 355],
      ],
      [
        ["ضريبة", 430, 75],
        ["١٢٣٬٤٥٦٫٧٨", 50, 145],
        ["15.80", 50, 215],
        ["VAT", 50, 285],
        ["١٬٢٣٤٫٥٠", 180, 285],
        ["الإجمالي", 410, 285],
        ["Receipt", 50, 355],
        ["REF-93", 210, 355],
      ],
    ];
    return samples.map((seq) => {
      let c = document.createElement("canvas");
      c.width = 640;
      c.height = 480;
      let ctx = c.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, 640, 480);
      ctx.font = "32px DejaVu Sans, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = "#111";
      const words = seq.map(([text, x, y]) => {
        ctx.direction = /\p{Script=Arabic}/u.test(text) && !/^\p{Nd}/u.test(text) ? "rtl" : "ltr";
        ctx.fillText(text, x, y);
        const m = ctx.measureText(text);
        return {
          text,
          line: Math.round((y - 75) / 70),
          box: { x0: x / 640, x1: (x + m.width) / 640, y0: (y - 32) / 480, y1: (y + 8) / 480 },
        };
      });
      return { data: c.toDataURL("image/png").split(",")[1], words };
    });
  });
  const original = await PDFDocument.create();
  for (const sample of all) {
    const page = original.addPage([640, 480]);
    const image = await original.embedPng(Buffer.from(sample.data, "base64"));
    page.drawImage(image, { x: 0, y: 0, width: 640, height: 480 });
  }
  originalBytes = await original.save();
  await writeFile(join(dir, "image-only-original.pdf"), originalBytes);
  bytes = await attachReviewedText(
    originalBytes,
    all.map((s) => ({ words: s.words, image: { x: 0, y: 0, width: 640, height: 480 } })),
  );
  await writeFile(join(dir, "fictional-invoices.pdf"), bytes);
  await p.goto(base + "/viewer");
  await p.waitForFunction(
    () => document.querySelector(".page[data-page-number='1'] .textLayer span[dir]")?.textContent,
  );
  const pixelChecks = await p.evaluate(async () => {
    const [imagePdf, textPdf] = await Promise.all(
      ["/original.pdf", "/sample.pdf"].map((url) => window.pdfjsLib.getDocument({ url }).promise),
    );
    const out = [];
    for (let i = 1; i <= imagePdf.numPages; i++) {
      const renders = await Promise.all(
        [imagePdf, textPdf].map(async (doc) => {
          const page = await doc.getPage(i),
            viewport = page.getViewport({ scale: 1 });
          const canvas = document.createElement("canvas");
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
          return new Uint8Array(
            canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.buffer,
          );
        }),
      );
      out.push({
        page: i,
        pixelsEqual:
          renders[0].length === renders[1].length &&
          renders[0].every((v, j) => v === renders[1][j]),
      });
    }
    await Promise.all([imagePdf.cleanup(), textPdf.cleanup()]);
    return out;
  });
  assert.deepEqual(pixelChecks, [
    { page: 1, pixelsEqual: true },
    { page: 2, pixelsEqual: true },
  ]);
  await writeFile(join(dir, "image-order-results.json"), JSON.stringify(pixelChecks, null, 2));
  for (let i = 0; i < all.length; i++) {
    await p.evaluate((n) => {
      window.viewer.currentPageNumber = n;
    }, i + 1);
    const selector = `.page[data-page-number="${i + 1}"]`;
    await p.locator(selector).scrollIntoViewIfNeeded();
    await p.waitForFunction(
      (sel) => document.querySelector(sel + " .textLayer span[dir]")?.textContent,
      selector,
    );
    const pageRect = await p.locator(selector + " .canvasWrapper").boundingBox();
    assert(pageRect);
    for (const word of all[i].words) {
      // Drag over the raster coordinates, not programmatic DOM selection.
      const x1 = pageRect.x + word.box.x0 * pageRect.width,
        x2 = pageRect.x + word.box.x1 * pageRect.width,
        y = pageRect.y + ((word.box.y0 + word.box.y1) / 2) * pageRect.height;
      for (const reverse of [false, true]) {
        await p.evaluate(() => navigator.clipboard.writeText("not copied"));
        await p.mouse.click(5, 5);
        await p.mouse.move(reverse ? x2 - 2 : x1 + 2, y);
        await p.mouse.down();
        await p.mouse.move(reverse ? x1 + 2 : x2 - 2, y, { steps: 10 });
        await p.mouse.up();
        const selected = await p.evaluate(() => getSelection()?.toString());
        await p.keyboard.press("Control+c");
        const copied = await p.evaluate(() => navigator.clipboard.readText());
        results.push({ page: i + 1, expected: word.text, reverse, selected, copied });
        assert.equal(selected, word.text, JSON.stringify(results.at(-1)));
        assert.equal(copied, word.text, JSON.stringify(results.at(-1)));
      }
    }
    // Measure the currently unsupported full mixed-script line separately.
    // Logical reading order is right-to-left in these synthetic receipts.
    // Do not call this a full-line pass: readers may omit a boundary word.
    const mixed = all[i].words.filter((word) => word.line === 3);
    const expected = [...mixed]
      .reverse()
      .map((word) => word.text)
      .join(" ");
    const amount = mixed[1].text;
    const x1 = pageRect.x + Math.min(...mixed.map((word) => word.box.x0)) * pageRect.width;
    const x2 = pageRect.x + Math.max(...mixed.map((word) => word.box.x1)) * pageRect.width;
    const y = pageRect.y + ((mixed[0].box.y0 + mixed[0].box.y1) / 2) * pageRect.height;
    for (const reverse of [false, true]) {
      await p.evaluate(() => navigator.clipboard.writeText("not copied"));
      await p.mouse.click(5, 5);
      await p.mouse.move(reverse ? x2 - 2 : x1 + 2, y);
      await p.mouse.down();
      await p.mouse.move(reverse ? x1 + 2 : x2 - 2, y, { steps: 25 });
      await p.mouse.up();
      const selected = await p.evaluate(() => getSelection()?.toString());
      await p.keyboard.press("Control+c");
      const copied = await p.evaluate(() => navigator.clipboard.readText());
      const exactLogical = copied.replace(/\s+/gu, " ").trim() === expected;
      mixedLineResults.push({
        page: i + 1,
        reverse,
        expected,
        amount,
        selected,
        copied,
        exactLogical,
      });
      assert.equal(copied, selected);
      assert(copied.split(/\s+/u).includes(amount), "Mixed-line copy changed or lost the amount");
    }
    await p.screenshot({ path: join(dir, `page-${i + 1}-selected.png`) });
  }
  for (const query of ["٢٤٫٧٥", "١٬٢٣٤٫٥٠", "١٢٣٬٤٥٦٫٧٨", "فاتورة", "AB-2049", "الإجمالي"]) {
    await p.evaluate(
      (query) =>
        window.bus.dispatch("find", {
          source: window,
          query,
          type: "",
          caseSensitive: true,
          entireWord: false,
          highlightAll: true,
          findPrevious: false,
          matchDiacritics: true,
        }),
      query,
    );
    await p.waitForFunction(
      (q) =>
        window.find.state?.query === q &&
        window.find.pageMatches?.some((matches) => matches.length > 0),
      query,
    );
  }
  console.log("SEARCHABLE_PDF_DRAG_COPY_OK", results.length);
  console.log("SEARCHABLE_PDF_MIXED_LINE_DIAGNOSTIC", JSON.stringify(mixedLineResults));
} finally {
  await writeFile(join(dir, "reader-results.json"), JSON.stringify(results, null, 2));
  await writeFile(
    join(dir, "mixed-line-diagnostics.json"),
    JSON.stringify(mixedLineResults, null, 2),
  );
  await browser.close();
  await new Promise((r) => srv.close(r));
}
