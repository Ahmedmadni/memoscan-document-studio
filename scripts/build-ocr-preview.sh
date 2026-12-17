#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
input=${1:?Pass the pinned OCR input directory}
output=${2:?Pass a new absolute test output directory}
[[ "$output" == /* && ! -e "$output" ]] || { echo "Output must be a new absolute directory" >&2; exit 1; }
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
node scripts/stage-bundled-ocr.mjs "$input" "$stage/ocr"
tar -xOf "$input/tesseract.js-7.0.0.tgz" package/dist/tesseract.min.js > "$stage/tesseract.min.js"
tar -xOf "$input/tesseract.js-7.0.0.tgz" package/dist/tesseract.min.js.LICENSE.txt > "$stage/tesseract.min.js.LICENSE.txt"
bun build scripts/ocr-preview.ts --target browser --outfile "$stage/ocr-preview.js"
cp scripts/ocr-preview.html "$stage/index.html"
mkdir "$output"
cp -R "$stage/." "$output/"
