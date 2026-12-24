# Offline Arabic amount recognizer: rejected on held-out receipt fields

**Research only — no model or dependency added to the application, no OCR/PDF
behavior changed, no amount gate weakened.** Companion to the existing draft
#33 experimental searchable PDF. The pipeline still requires review against the
original image; the corrected UTF-8 sidecar is the safe whole-line alternative.

## Protocol frozen before inference

- Independent pretrained recognizer: PaddlePaddle's `arabic_PP-OCRv5_mobile_rec_onnx`
  ([official model revision](https://huggingface.co/PaddlePaddle/arabic_PP-OCRv5_mobile_rec_onnx/tree/14aaedcd75825982689ecf5cd64ab33ee083215a)).
  CPU ONNX Runtime, no Tesseract or previously trained glyph classifier. We
  measured the recognition stage on a fixed amount-column crop, not a full
  page detector or Android deployment. Numeric fields use the raw CTC sequence
  (visual left-to-right), not Arabic sentence reversal. No digit conversion,
  correction, substring extraction, oracle token length or expected text.
- Pinned model and font revisions and individual SHA-256 checks in
  [script](../scripts/research/arabic-amount-onnx.py). Six open font families,
  disjoint across validation (Noto Naskh/Sans/Kufi) and final test
  (Amiri/Cairo/Tajawal); independent seeds. Font assets and model weights are
  downloaded during setup only, not committed or included in builds.
- Synthetic full receipts with fixed amount-cell geometry; same crop for all
  classes. Random size/position, projective distortion, paper shadows, sensor
  noise, blur, resolution and JPEG artifacts at four severity levels. These
  are camera simulations, **not** real camera images, receipt scans or
  evaluation of detection. 480 validation images (240 valid, 240 negatives);
  960 final test images (480 valid, 480 negatives). Negatives balance wrong
  separators/letters, references/dates, blanks/nonamount text and occluded
  fields. Valid cases include Arabic-Indic, Western, mixed digits and spaces
  as grouping separators; target amounts held for test.
- Each PNG has a SHA-256 and a separate labelled manifest. Validation manifest
  `4d29a442e47e1fc81f310b4c5dec0178cda72be9180594e102d3333926cb183b`;
  test manifest `1f52bb8fbf063ed86af5f3c5389cb7e1c6203909f99f93f47d6862996e50177c`.
  No identical PNG hash crossed splits. The generator parameters were fixed
  before inference; model predictions only access opaque image filenames and
  pixels, never labels. Validation was completed and threshold locked before
  opening final-test predictions or selecting based on final test.
- Strict exact whole Unicode token match; grammar used for **rejection only**.
  Acceptance requires entire decoded string matching the money syntax and
  minimum CTC selected-character confidence meeting the validation-only
  threshold. Predeclared eligibility: zero accepted wrong values, zero accepted
  negative fields, at least 80% of all valid fields accepted correctly and
  at least 70% per valid group, then separate real-phone/real-receipt validation.
  A high-confidence rejection policy that accepts nearly nothing is not useful.
  Currency-looking reference numbers also require original context and review.

## Results (validation locked confidence 0.95, never tuned on test)

| Split | Exact raw token | Accepted correct | Accepted wrong | False acceptance |
|---|---:|---:|---:|---:|
| Validation | 43/240 | 2/240 | 0/240 | 0/240 negatives |
| Final test | 83/480 | 5/480 (1.04% coverage) | 0/480 | 0/480 negatives |

Final test groups:

| Group | Raw exact | Accepted correct |
|---|---:|---:|
| Arabic-Indic | 0/120 | 0/120 |
| Western | 82/120 | 5/120 |
| Mixed digits | 0/120 | 0/120 |
| Grouped with spaces | 1/120 | 0/120 |
| Target ٢٤٫٧٥ | 0/12 | 0/12 |
| Target ١٬٢٣٤٫٥٠ | 0/12 | 0/12 |

Validation at 0.70 accepted 21 correct, one wrong and one invalid field;
even 0.90 accepted one wrong amount. At the locked 0.95 final threshold
475/480 valid fields are rejected. Zero observed wrong accepts is **not**
a proof of safety, and comes with intolerable rejection. Examples of raw
failed recognition include ٢٤٫٧٥ → `٢٤٧O` (Amiri), ١٬٢٣٤٫٥٠ → `١٣٤`
(Amiri); no transformation is allowed to hide them. This test is not a
like-for-like comparison with the earlier 720-crop glyph benchmark.

**Decision: rejected.** No integration or PDF change. Retain #30's manual
amount review and #33's explicit mixed-line limitation. No claim of improved
automatic recognition. Keep exact Arabic-Indic Unicode in the PDF, do not
rewrite it into Western digits. Independent whole-word reader selection and
same-image checks remain mandatory in the unchanged Android review job.
Physical phone airplane-mode testing, complete mixed-script line selection,
other readers, real receipts and on-device performance remain unverified.

## Reproduction

Linux x86-64, Python 3.12, Pillow 11.3.0 (RAQM 0.10.1, FreeType 2.13.3,
libjpeg-turbo 3.1.1), NumPy 2.2.6, ONNX Runtime 1.21.1, PyYAML 6.0.2.
The report records versions, manifest digests, locked policy and all group
counts. The CI research job checks the frozen manifest hashes and reproduces
the counts; exported artifacts include all images, labels and predictions.
The CI job being green means the *rejection finding* is reproduced, not
that the model is suitable or that anybody deployed it.

```sh
python -m venv .venv
. .venv/bin/activate
pip install onnxruntime==1.21.1 Pillow==11.3.0 numpy==2.2.6 PyYAML==6.0.2
ROOT=/tmp/waraqah-onnx-eval
for stage in acquire freeze infer-val calibrate infer-test report; do
  python scripts/research/arabic-amount-onnx.py "$stage" "$ROOT"
done
```

No network calls are used after acquire. The benchmark edits neither the existing
app nor the original PDF image; use synthetic files only.
