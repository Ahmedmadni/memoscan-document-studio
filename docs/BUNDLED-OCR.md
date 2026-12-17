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
