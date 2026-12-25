# Original synthetic amount recognizer — bounded validation-only pilot

Stacked **research-only** above #33 head `d4a5dca3a6a7bb75451f3385a3fe3ff5de123f32`.
No application source, APK/package name, PDF overlay, OCR engine, amount review
gate, production dependencies, or mixed-line warning changed. No Android
experiment or full training authorized. The candidate is not shipped.

## Frozen data and licence inventory

[Font sources, exact font and licence byte hashes](../scripts/research/amount-pilot-fonts.json)
and [pre-training seal](ARABIC-AMOUNT-PILOT-FREEZE-20261225.json) identify ten
distinct OFL-1.1 families from pinned Google Fonts revision
`ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9`. Both font and official OFL file
are fetched and SHA-256 verified before generation; actual cmap includes
every character. Tajawal lacked both Arabic separators in preflight and was
not used. The final families Alexandria, El Messiri and Vazirmatn were not
used in either earlier PaddleOCR or ieasybooks experiments.

| Split | Samples | Distinct families | Layout IDs | RNG seed |
|---|---:|---|---|---:|
| Train | 3520 (2560 amounts + 960 negatives) | Cairo, Noto Sans Arabic, IBM Plex Sans Arabic, Amiri | 0–3 | 90261741 |
| Validation | 480 (240 + 240) | Almarai, Changa, Markazi Text | 4–6 | 380251607 |
| Final sealed holdout | 576 (288 + 288) | Alexandria, El Messiri, Vazirmatn | 7–9 | 713902416 |

Generated **before any training** from original synthetic invoice field
layouts only, no real documents. All three image SHA sets disjoint, including
within splits. Each font samples all categories and four distortion levels.
Training target strings never equal the two explicit diagnostic targets;
validation contains 9 examples each, and final generation uses distinct
fonts, geometries, seeds, samples. Adjacent token pairs differ in confusable
digits and use independent rendering jitter. Currency-like references, extra
characters, bad separator/decimal patterns, blank/noise, and deliberately
occluded/poorly cropped fields have reject labels. Numeric strings use explicit
visual LTR character advances, preserving both digit scripts, decimal/grouping
marks and spaces; no Unicode script conversion in the recognizer. Receipts
simulate neighboring labels/rules, fixed layout field bounding boxes with
asymmetric margins and translation (not oracle word crops), perspective,
shadow, blur, downsample, sensor noise, JPEG. Font metrics and confusable
glyph appearance vary; no guarantee that distinct Unicode punctuation remains
visually distinguishable in every font.

**Exact output alphabet:** `٠١٢٣٤٥٦٧٨٩0123456789٬٫., ` (25 characters, trailing
ASCII space included); CTC blank index 0; indices 1–25 exact Unicode listed
in seal; separate binary valid/reject/nonamount output. No label length,
font, script, answer list, expected text, group, or ground-truth information
available at inference. Greedy raw CTC with confidence = minimum per-character
peak and binary validity probability; grammar may only reject, never correct,
strip, round, convert or substitute. Validation labels are loaded **after**
predictions are written. Final archive is generated, deterministically packed,
hashed and sealed before training; there is **no final evaluation entry point**
in this pilot. Trainer only receives the train/validation data directory and
seal metadata, never a final image or final manifest. Final archive byte hash
checked after training without extraction/read of labels.

| Frozen identity | SHA-256 |
|---|---|
| Train manifest | `95124eef7b64fc7e682575b2ab8bfd2ac930965aca3fb0c12c631ec8f0c6db81` |
| Validation manifest | `dd5ad880e4f158f9baf3afbe84bfd51f676e44cb37e32509691f6bc511056860` |
| Final manifest (sealed) | `35fa152cc35bf75d7be7404a72bd8a0036725e48369207ac1db1eedcb671bc15` |
| Final archive (do not extract) | `e8799a5cfd8eaa77f6961da301c191f48f68bcff021896d67ab65d7a41e3bb50` |

## Bounded execution and result

Fixed CNN + dilated temporal CTC and binary reject head (402,747 parameters),
seed 257160944, AdamW, 6 epochs maximum, 240 seconds training ceiling,
48 batch, 4 CPU threads. 3.52% of proposed 100k training images. No selection
among architectures or intermediate models with validation; one final model
and one validation pass. The separate binary validity head supplies a rejection
signal; sequence loss is applied to valid amounts only. No GPU, no pre-trained
weights and no full training. PyTorch CPU 2.7.1+cpu, Python 3.12, pinned Pillow
11.3.0, NumPy 2.2.6, fontTools 4.59.0. Results including timings and complete
threshold grid: [actual local report](ARABIC-AMOUNT-PILOT-LOCAL-20261225.json).

The local pilot completed 6 epochs / 444 updates in **127.30 seconds**, peak
RSS ~696 MiB, research model 1,636,369 bytes (~1.56 MiB). Median 5.59 ms and
P95 8.89 ms single-thread Linux CPU (60 validation crops, decode + preprocessing
included); not a measured Android/mobile latency. Training loss declined
from 5.321 to 1.175, which does NOT establish validation accuracy.

Chosen policy: highest accepted-correct coverage among thresholds with zero
incorrect accepted genuine amounts and zero accepted negative fields;
threshold 0.50 (all grid thresholds rejected everything), not a lowered
acceptance standard. **Validation only.**

| Validation category | Exact raw whole-token | Correct accepted / coverage | Confident wrong | False accepted |
|---|---:|---:|---:|---:|
| All valid | 0/240 | 0/240 (0%) | 0 | — |
| Arabic-Indic | 0/60 | 0/60 | 0 | — |
| Western | 0/60 | 0/60 | 0 | — |
| Mixed | 0/60 | 0/60 | 0 | — |
| Space grouping | 0/60 | 0/60 | 0 | — |
| Target ٢٤٫٧٥ | 0/9 | 0/9 | 0 | — |
| Target ١٬٢٣٤٫٥٠ | 0/9 | 0/9 | 0 | — |
| Malformed | — | — | — | 0/60 |
| Reference | — | — | — | 0/60 |
| Blank | — | — | — | 0/60 |
| Occluded | — | — | — | 0/60 |
| All negatives | — | — | — | 0/240 |

Zero accepted errors is vacuous at zero coverage. Raw predictions contain
all 25 output characters somewhere, but **0% exact whole-token accuracy**.
311/480 raw strings matched the grammar, including 111 negatives, illustrating
why grammar cannot prove correctness. Raw target examples: `٢٤٫٧٥` →
`٢٤٫31`; `١٬٢٣٤٫٥٠` → `١٢٣٤٫31`; both rejected, confidence ~0.067.
Many valid predictions ended in generic `31` (182/240) or `36` (48/240).
This is a systematic recognition/padding or alignment failure, not an amount
to "repair". We did not strip suffixes or tune the model on validation.
The data/training/inference/evidence pipeline runs end-to-end, but this
particular compact pilot **is rejected**. No useful safe coverage; do not
proceed to a long training run on this result. If Muse later approves a new
bounded experiment, investigate image-only width/padding masking and blank
alignment with a training-only diagnostic and a new validation corpus;
do not reuse the current validation to repeatedly select models. The sealed
final corpus remains untouched. No cross-corpus performance claims relative
to prior candidates.

**Final mandatory gate remains unchanged, NOT evaluated**: zero confidently
wrong valid tokens and zero accepted invalid fields, at least 80% accepted
correct overall and 70% in each valid group, on the fresh sealed final
holdout, before consideration of any isolated Android experiment. Passing
synthetic alone would not prove safety on actual phone photographs, variable
detector crops, clutter, mixed full logical PDF lines, or other PDF readers.
The separate manual review/amount-copy gate, original scan and literal Arabic
search/export remain unchanged; no automatic numeric improvement in the app.

## Reproduce the limited pilot only
```sh
python -m venv .venv
. .venv/bin/activate
pip install --index-url https://download.pytorch.org/whl/cpu torch==2.7.1+cpu
pip install Pillow==11.3.0 numpy==2.2.6 fonttools==4.59.0
ROOT=/tmp/waraqah-pilot-new
python scripts/research/arabic-amount-pilot-data.py acquire "$ROOT"
python scripts/research/arabic-amount-pilot-data.py freeze "$ROOT"
python scripts/research/arabic-amount-pilot-train.py "$ROOT/data" "$ROOT/pilot" "$ROOT/freeze-seal.json"
```
CI reproduces the bounded experiment once, retains the actual validation
report and predictions, rejects altered input identity, and verifies the
application diff is empty above #33. Runtime/FP hardware details may differ;
use the actual CI artifact for its observed measurements. Do not open the
separate sealed final artifact. Stop after this pilot pending Muse's decision.
