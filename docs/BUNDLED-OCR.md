# Bundled OCR integration

`createBundledOcrEngine` is a local-only adapter, not an enabled OCR feature.
It accepts a Tesseract-compatible factory and passes explicit same-origin asset paths
with no fallback when assets are unavailable. Call it with the current page URL
and the application's configured Vite base path; never use document or user input
to select these locations. Keep creation lazy inside the existing OCR lifecycle.

Before wiring a button:

- Pin the OCR worker and core to compatible versions. Package their worker and
  all supported core variants, plus the Arabic and English compressed trained
  data, under the configured `ocr/` directory. Keep licenses and source hashes.
- Check the final WebView assets and verify Arabic, English, and mixed scans with
  synthetic documents and external connections blocked. Test a missing model
  and cancellation. Measuring installed size and a physical Android smoke test
  are still required.

References: [Tesseract.js local installation](https://github.com/naptha/tesseract.js/blob/master/docs/local-installation.md)
and [official fast language models](https://github.com/tesseract-ocr/tessdata_fast).

## Stage and verify the pinned files

In a temporary input directory, run
`npm pack tesseract.js@7.0.0 tesseract.js-core@7.0.0`. Save
`ara.traineddata`, `eng.traineddata`, and `LICENSE` from the official
[tessdata_fast 4.1.0 tag](https://github.com/tesseract-ocr/tessdata_fast/tree/4.1.0)
in the same directory. The Apache-2.0 model license and both npm package licenses
are staged alongside the assets. The npm archives and all upstream model files
are checked against pinned digests before any asset is extracted.

Run `node scripts/stage-bundled-ocr.mjs INPUT_DIRECTORY public/ocr` before a
local test build. The destination must not exist; keep generated binaries out
of Git. The script requires Node and tar and does not make network requests.
It stages the scalar, SIMD and relaxed-SIMD LSTM core variants used by the
adapter. Normal builds do not yet stage these assets automatically.

## Optional synthetic-image browser preview

Use `bash scripts/build-ocr-preview.sh ABSOLUTE_INPUT_DIR NEW_ABSOLUTE_OUTPUT_DIR`
with Node, Bun and tar installed. This packages a standalone local test page,
not a normal Waraqah app route. For a manual synthetic-image test, serve the
output over localhost and open its index page. For the scripted test, install
Playwright outside the app checkout and run:

```sh
node scripts/test-ocr-preview.mjs OUTPUT_DIR /path/to/playwright/index.mjs
```

It serves the page with an external-network-blocking CSP, blocks external browser
requests, and exercises English, Arabic, and mixed synthetic images through the
file picker and Recognize button. Normal CI, builds and Android syncs do not
include this preview. Use synthetic documents only.

## Experimental app review (not enabled by default)

On a separate test checkout, run
`bash scripts/stage-app-ocr-review.sh ABSOLUTE_INPUT_DIR`, then
`bash scripts/build-app-ocr-review.sh`. The first command validates the existing
official pins, stages raw model files to avoid Android asset rewriting, copies
license notices and writes the local review manifest. The second opts into the
app UI and checks that output OCR bytes match staging. Ordinary builds omit the
UI. Use a test-only debug setup and verify asset bytes again after Android sync;
the standard publishing/release workflow intentionally does not enable OCR.

Use the page actions in a scanned document. The panel is transient, supports
cancellation and only offers explicit copy after source review. It does not
write notes, edit the source page, populate invoices, change ZATCA or post
amounts. Arabic-Indic financial digits and punctuation are not reliably
recognized by the pinned models; compare dates, references and amounts with the
source rather than trusting a guess. Test only with synthetic pages.
