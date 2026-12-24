# Independent recognition candidate: Unicode preflight and frozen receipt-field evaluation

Research only for draft #33; **no production OCR, PDF, UI, amount-gate, native
dependency or APK package change.** This candidate is the unrelated ieasybooks
Waraqa reader, not Ahmed's Waraqah application.

## Character feasibility checked before any benchmark

- EasyOCR official Arabic gen1 output characters at
  [pinned config](https://github.com/JaidedAI/EasyOCR/blob/2f77e2e8125d666af859a57d49014731ecbf40c6/easyocr/config.py)
  contain U+0660–0669 but **not U+066B or U+066C**. The raw config SHA-256 is
  `9c36d6c674fe32b05bda27192211ff6b63bf22f00b8439d40d33b35e3e2c1f8d`.
  No benchmark; changing its alphabet without retraining would mislabel outputs.
- Arabic OCR Nano
  [pinned actual vocab](https://huggingface.co/ahmadsy/arabic-ocr-nano/blob/f0061b7ba3af8328ad6c12d2fa25e1bd1c5aa06e/arabic_ocr_nano/weights/vocab.json),
  SHA-256 `669a3c3a1126d72f4c51345946fd25f986ef1aa4781755c9aab0f17c6d5745fb`,
  similarly lacks the two separators; no benchmark.
- ScienceSoft's [pinned dictionary](https://huggingface.co/ScienceSoft/scnsoft-ocr-rec-multilingual/blob/c330961cc1e79c98d3a73f8daf3afad1b3d360e9/dict-multi.txt)
  contains all twelve, but its [licence](https://huggingface.co/ScienceSoft/scnsoft-ocr-rec-multilingual/blob/c330961cc1e79c98d3a73f8daf3afad1b3d360e9/README.md#licence)
  expressly does not grant production, modification or redistribution rights.
  Not selected for this evaluation.
- Selected [ieasybooks-org/waraqa v1](https://huggingface.co/ieasybooks-org/waraqa/tree/e4832897906b6de6fdbe4245653031ddc70ede33),
  Apache-2.0, 11.78M asymmetric CNN/Transformer visual CTC, independently
  different from PP-OCRv5 and not a re-export of those weights. CPU ONNX
  inference. Actual ONNX weights SHA-256:
  `4b365feb518204c465543c94174d839234c07d3f00444d1ed9b7d963ee3b65d5`.
  Inspected the **actual model metadata** `alphabet`, not a language claim.
  223 symbols plus blank match the real 224-class output. Explicit CTC indices:
  Arabic-Indic ٠–٩ = 186–195, ٬ U+066C = 169, ٫ U+066B = 172.
  Western 0–9, period, comma, and space are also all present. All 25 requested
  characters present, no missing class. No claim about learned accuracy follows
  merely from structural support. Source contract:
  [upstream recognizer](https://github.com/ieasybooks/waraqa/blob/2e3eff45614d9c2c0d44189faa6a71556ca032b4/src/waraqa/ocr.py).
- Also checked all six font cmaps for the 25 required glyphs: a preliminary
  Reem Kufi fixture font lacked U+066B/U+066C, so it was excluded and replaced
  by Mada **before any validation or final inference**, with a fresh generated
  dataset directory. No model results informed this correction.

## Frozen protocol (before inference)

Independent new font families (validation Almarai/Changa/Lateef; test
Scheherazade New/Mada/Markazi Text), entirely disjoint from previous
PaddleOCR experiment and across these splits. New seeds 468291327 and
732095841, new field geometry, text sizes, recipe, negatives; PNG byte hashes
and manifest digests recorded. 480 validation (240 valid/240 invalid) and
960 final test (480 valid/480 invalid). Targets only in final positives (12
each); no previous corpus reused. Fixed field crop from simulated receipts,
varying perspective, local shadows, resolution, blur, sensor noise and JPEG.
Not actual physical receipts or a full-page detector test. All fonts and
model SHA-256 pinned. Preflight verifies both actual model dictionary and the
fonts against all required Unicode code points before inference. Font data,
model weights and benchmark images are not shipped in the APK.

Raw CTC greedy visual sequence, appropriate to an isolated LTR numeric
field. Contrast/ink crop is based only on pixels, including malformed and
alphabetic characters; no known text, width, length, token class, answer
list, script, or label provided to inference. No normalization, substitution,
spelling correction, strip/reordering or substring selection. Validation-only
threshold using minimum per-character peak score; full token grammar used
only to reject unsuitable outputs. Lock threshold before final predictions.
Exact code-point match, coverage, accepted wrong values and false acceptance
reported. Predeclared gate: zero incorrect accepted valid amounts and zero
accepted invalid fields in the final split, at least 80% accepted-correct
coverage overall and 70% within each valid category. Even passing does not
authorize deployment: physical phone, independent photographed receipts,
full-page crops and package/licence review would still be required.

Reproduction on Linux x86-64 / Python 3.12:

```sh
python -m venv .venv
. .venv/bin/activate
pip install onnxruntime==1.21.1 Pillow==11.3.0 numpy==2.2.6 fonttools==4.59.0
ROOT=/tmp/waraqah-ieasybooks-eval
for stage in acquire preflight freeze infer-val calibrate infer-test report; do
  python scripts/research/arabic-amount-ieasybooks.py "$stage" "$ROOT"
done
```

All model/font downloads occur during acquire. No network at inference.

## Actual result (locked threshold 0.999, chosen on validation only)

The validation/test manifest SHA-256 values are respectively
`85fc604e0029cf35f00f1d3166885d337736a49f9c6f9159d252e21b6536a2cb` and
`2e260e37e8d18f6fbcfa0198851d69c4888be9330c3415ec056320cf721cd0e4`.
No shared image digest between the validation and test splits;
different source font families, seed and crop dimensions from the PaddleOCR test.
Raw token accuracy and acceptance are different outcomes.

| Group | Exact raw | Accepted correct | Confident wrong |
|---|---:|---:|---:|
| Validation | 105/240 | 2/240 | 0 |
| Final test, all valid | 189/480 | 2/480 (0.42%) | 2 |
| Arabic-Indic | 31/120 | 2/120 | 0 |
| Western | 89/120 | 0/120 | 0 |
| Mixed | 24/120 | 0/120 | 2 |
| Grouped with spaces | 45/120 | 0/120 | 0 |
| Target ٢٤٫٧٥ | 8/12 | 1/12 | 0 |
| Target ١٬٢٣٤٫٥٠ | 0/12 | 0/12 | 0 |

False acceptance among **invalid fields**: 0/480 at the locked threshold.
However, two genuine mixed-script amounts were accepted incorrectly:

- `٣0٦٫٤4` → `٣٦٫٤4`, min peak score 0.9991419: dropped a zero and
  materially changed the amount.
- `٣3٨٬٦2٦٫٩7` → `٣3٨٦2٦٫٩7`, min peak score 0.9993865: dropped
  the group separator, violating exact Unicode even where numerical value
  could remain unchanged.

Validation at 0.70 accepted 86 correct, 12 wrong and 7 invalid;
at 0.995 still 4 wrong accepted. Threshold 0.999 was the highest-coverage
zero-error operating point in validation, only 2/240 good, and failed on the
independent test. **Rejected for financial use**, both on safety and coverage.
No adjustment of threshold after seeing the final split; this split is
retired for candidate selection. No legitimate comparison of model accuracy
with PP-OCRv5 can be made across different corpora. The structural check
worked, but structural support does not establish financial safety.

## Next proposed approach, not implemented

One small offline recognizer trained specifically for whole amount fields:
a compact 0.5–1.5M parameter CNN + temporal/CTC head, explicit exact output
alphabet with both digit scripts, separators, spaces, blank and reject/
nonamount coverage (including nuisance letters/symbols). Use original
synthetic invoices and licensed font assets; generate at least 100k diverse
training crops, including paired confusable strings, blanks, bad separators,
reference and occluded fields; keep distinct training/validation images,
font families and layouts, plus a completely new frozen final holdout.
Choose a rejection policy on validation only. Require the same 80% overall,
70% per-group coverage and zero accepted errors/invalids on final; separately
test new physical phone captures, realistic document detection and latency
before any experimental Android integration. Preserve the manual review
gate even if the candidate succeeds. Font/receipt distribution, image region
selection, exact separator retention, real-world out-of-distribution
behaviour and device resource costs remain limitations. This is a proposal
only. **No training, model packaging or app implementation in this PR;
await Muse's review before starting lengthy training.**

Existing PDF word selection/Arabic Unicode, original images, mixed-line
warning and reviewed UTF-8 fallback remain unchanged. Physical phone,
complete mixed logical line and other reader checks remain acceptance gates.
