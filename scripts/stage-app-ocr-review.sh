#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
input="$(realpath "${1:?Pass the pinned OCR asset input directory}")"
destination="${2:-$PWD/public/ocr}"
[[ "$destination" == /* && ! -e "$destination" ]] || { echo "OCR destination must be a new absolute path" >&2; exit 1; }
mkdir -p "$(dirname "$destination")"
temp="$(mktemp -d "$(dirname "$destination")/.app-ocr.XXXXXX")"
trap 'rm -rf "$temp"' EXIT
node scripts/stage-bundled-ocr.mjs "$input" "$temp/ocr"
gunzip "$temp/ocr/lang/ara.traineddata.gz" "$temp/ocr/lang/eng.traineddata.gz"
for lang in ara eng; do cmp "$input/$lang.traineddata" "$temp/ocr/lang/$lang.traineddata"; done
archive="$input/tesseract.js-7.0.0.tgz"
tar -xOf "$archive" package/dist/tesseract.min.js > "$temp/ocr/tesseract.min.js"
tar -xOf "$archive" package/dist/tesseract.min.js.LICENSE.txt > "$temp/ocr/tesseract.min.js.LICENSE.txt"
node --input-type=module - "$temp/ocr" <<'JS'
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2];
const digest = createHash("sha256").update(readFileSync(join(dir, "tesseract.min.js"))).digest("base64");
writeFileSync(join(dir, "review-manifest.json"), JSON.stringify({
  schema: 1, modelFormat: "raw", clientIntegrity: "sha256-" + digest,
}) + "\n");
JS
mv "$temp/ocr" "$destination"
