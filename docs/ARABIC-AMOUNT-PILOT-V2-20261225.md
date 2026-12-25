# Diagnosis and bounded Arabic-Indic amount OCR v2 (research only)

Muse rejected #34 and authorized one diagnostic phase followed, only if viable,
by one bounded research pilot. **No application change, APK, merge, deployment,
long/full training, or access to the sealed final holdout.** #34 is immutable.
This draft is stacked directly on #34 at
`37fb60ad69badb650dbb640819d55b1ff90d3ee1`. Original application integration
order remains #18, #20, #25, #29, #30, #32, #33 (each diff on actual main and
retested); #34 and this draft are research records, not release prerequisites.

## Diagnosis before pilot

The original pipeline's literal code-point labels and per-character LTR
rendering are deliberate for isolated numeric fields. The CTC blank uses index
0; all 25 characters including literal space have nonzero unique indices.
A synthetic CTC path with repeated characters, blanks, Arabic-Indic digits,
both separators, a literal space and Western digits decoded exactly without
normalization. The separate rejection head is retained.

Replayed v1 geometry over 256 positive train-generator fixtures and 192
positive validation-generator fixtures, using their own old seeds/fonts/layouts.
Conservative projected glyph bounds identified one clipped punctuation risk in
train (level 3, `٦٨٤ ٩٠٨٫٢٣`, decimal separator), none in the sampled validation
fixtures. The visual crop confirms the decimal mark is very close to the bottom.
This is a concrete label-integrity risk, **not proof that clipping caused all
v1 errors**; the sampled fixtures are not the full historical frozen manifests.

A matched 24-sample train-only micro-overfit (12 valid and 12 negative; mixed
groups and fonts; same 24 images for both architectures) established the
pipeline can learn. The old architecture at step 25 emitted blanks at 100%
of time positions, step 50 about 90%, then recovered to 12/12 whole-token
exact and 12/12 negative-head classification at step 75. V2 had exact 0/12 at
steps 25/50, then 12/12 and 12/12 rejection at step 75; loss 0.012933.
Local runtime 7.01 s for the v2 micro-overfit (CPU). This demonstrates local
memorization and early blank collapse risk, not generalization or a unique
causal diagnosis. Both can overfit; the sparse historical validation result
could also reflect insufficient training, font shift, crop variability and
the previous loss/alignment dynamics. Exact results and curves, including
the historical architecture diagnostic, are committed in the local JSON.

Corrections selected before v2 training: preserve aspect ratio; use
background-relative left-aligned input with image-width-derived time mask
(exclude artificial padding from CTC); retain three vertical feature bins
rather than erasing punctuation position by height averaging; reduce initial
blank bias; assert CTC minimum feasible alignment includes repeated labels;
use a bounded camera transform and verify that every positive glyph's
projected box fits in the detector crop. Camera resampling keeps the original
token; explicit bad/occluded negatives remain. Geometry used only in synthetic
generation and audit, never for inference. No recognition post-processing,
script conversion, answer/length hints, inferred digits or corrections.

## Bounded single experiment, fixed before training

- Exactly 8,000 synthetic training fields (5,600 positives + 2,400 negatives)
  and 800 new validation fields (400 positives + 400 negatives); 4 train and
  4 independent validation families with full verified charset and pinned
  source/license SHA256, OFL-1.1. New validation fonts Harmattan, Lateef,
  Rakkas, Scheherazade New were **not** #34 validation or sealed-final fonts.
  Tajawal, Aref Ruqaa, Reem Kufi excluded because both U+066B and U+066C
  were absent in the pinned files. Train and val seeds/Layout IDs disjoint,
  both new vs #34; exact image digests must not overlap.
- Numerals ٠١٢٣٤٥٦٧٨٩ and 0123456789, U+066C ٬ and U+066B ٫, ASCII . , and
  space. Explicit binary reject/nonamount class. Realistic synthetic original
  receipt context, script mixing, decimal/thousands separators, whitespace,
  confusable pairs, reference/nonamount/blank/occlusion, perspective, blur,
  shadow, noise, JPEG and independently jittered crops. Targets ٢٤٫٧٥ and
  ١٬٢٣٤٫٥٠ reserved for validation, 20 each.
- One fixed fresh CPU model, seed 93264179 (+1 for pilot weights), batch 32,
  four threads, maximum 12 epochs or 600 s, including curves (reserve
  reporting margin at end); no longer training, no alternative models or
  selected checkpoint. Diagnostic itself ≤300 steps/90 s on a tiny train-only
  sample; stops before pilot if <90% exact or <11/12 correct validity/rejection.
- Training curve: fixed 320-item train-monitor sample plus all 800 validation
  items per epoch, exact whole-token and loss. No validation-based changes
  during training. After final weights, run image-only predictions;
  lock threshold on validation alone to maximize exact accepted coverage
  subject to zero confident errors and zero false accepts. Raw errors
  retained, fixed score grid in evidence. No final evaluation implemented.
- #34's **existing seal metadata only** is copied for comparison; the
  576-sample archive is not downloaded, opened, regenerated, evaluated or
  scored. Its SHA remains
  `e8799a5cfd8eaa77f6961da301c191f48f68bcff021896d67ab65d7a41e3bb50`.
  Final gate remains 0 confident wrong and 0 false accepted, 80% overall
  and 70% each group, not evaluated. Zero coverage is not passing.
- CI is the **only** full v2 execution. Local run was diagnostic only.
  If CI diagnostic fails, record rejection and do not train v2. CI green
  means the scoped experiment was properly executed/recorded, not model
  acceptance. No APK and no change to application. APK #33 remains isolated
  com.ahmedelmadni.waraqah.searchpdf; amount review/manual gate and mixed
  logical-line warning remain. Actual handset airplane-mode synthetic
  receipt, full mixed logical line and other PDF readers remain unverified.
  Synthetic fields differ from genuine camera detection, glare, handwriting,
  thermal receipts, and document diversity. CPU proxy latency is not phone
  performance. Stop after this one experiment for Muse decision.

## Reproduction (micro diagnosis only, no complete pilot rerun)

Pinned dependencies torch 2.7.1+cpu, Pillow 11.3.0, numpy 2.2.6, fonttools
4.59.0; Python 3.12, Pillow RAQM. Run audit, micro generation, v2 diagnostic,
and matched baseline, each against fresh directories:

```sh
python scripts/research/arabic-amount-pilot-v2-audit.py /tmp/v2-audit
python scripts/research/arabic-amount-pilot-v2-data.py /tmp/v2-micro --micro
python scripts/research/arabic-amount-pilot-v2-train.py /tmp/v2-micro /tmp/v2-diag --diagnostic-only
python scripts/research/arabic-amount-pilot-v2-baseline.py /tmp/v2-micro /tmp/v2-baseline.json
```

CI records the one independent experiment's actual data seal, per-group
validation statistics, exact raw predictions, errors, curves, model size,
CPU training/latency/resource evidence, and licensing. Weights are research
artifacts only. CPU floating-point results may vary; no claim of bitwise
identity. Neither rejected #34 evidence nor its seal has been altered.
