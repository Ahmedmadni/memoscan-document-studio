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
