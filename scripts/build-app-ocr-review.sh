#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
test -s public/ocr/review-manifest.json
test -s public/ocr/tesseract.min.js
test -s public/ocr/worker.min.js
for lang in ara eng; do test -s "public/ocr/lang/$lang.traineddata"; done
VITE_WARAQAH_LOCAL_OCR=1 bun run build
diff -qr public/ocr .output/public/ocr
