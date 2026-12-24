# Experimental reviewed searchable PDF (after #32)

This is a local-only, opt-in QA build, not production OCR or a claim that Arabic-Indic
recognition is accurate. Review #32 and its dependencies before this stacked PR. No
migration or deployment. The isolated Android package is
`com.ahmedelmadni.waraqah.searchpdf`; the build asserts it from the APK manifest.
No installed production/normally-used package should be replaced.

## User workflow

1. Import synthetic receipt images; keep the original available. Arrange pages.
2. Each page menu → Extract text for review → corrected scan → run OCR.
3. Compare text and all amounts, dates and references against the original. Correct
   uncertain values manually without guessing; mark uncertain whenever doubt remains.
4. Check the existing review and amount decisions. Only if OCR detected usable word
   geometry, a positional preview appears. Check each word in place and explicitly
   approve the page. Correcting a word preserves its box; splitting/deleting/adding
   words, unmatched reading order or mixed-script tokens with ambiguous bidi block
   positional export. Only invisible LRM/RLM/ALM direction marks are removed.
5. Once **every page** has been approved during the session, use the separate
   experimental searchable PDF button. Normal image-only and separate reviewed UTF-8
   exports remain available. Reopen review after a page edit: the processed image's
   SHA-256 is checked again before building so stale coordinates cannot be reused.
   The text review does not write to the document or invoice database.
6. Share/download the actual PDF in page order. Cancel sharing; check that the local
   document survives. Review the visual image before trusting copied text. No online
   service, font download, or document upload is required.

The PDF builder retains the same raster image pages and geometry as the existing
image exporter (fit or A4 with image rectangle), appends invisible Type3 text
glyphs with nonzero user-space bounds, exact Unicode maps and logical ActualText.
A glyph maps a complete reviewed word, including its decimal/thousands punctuation;
there is no amount conversion. RTL Arabic words are encoded visually for readers
that perform bidi and carry logical ActualText for readers that consume it. Whole-word
drag selection is the supported experimental scope; partial-character selection,
all-reader support, complex bidirectional full-line order and all font/script
combinations are **not** promised. ID card combined layout is not supported for
searchable PDF; normal PDF works.

## Independent reader evidence

`scripts/test-searchable-pdf.mjs` renders two fictional invoice images, uses the
same production text-layer builder to append reviewed words at their real source
positions, and opens the actual PDF in PDF.js (the independent standard PDFViewer,
not an HTML substitute). Network outside localhost is blocked. Tests compare
raster rendering of both pages before and after the invisible overlay, drag the
mouse over actual image word positions (not DOM range injection) in both directions,
copy via keyboard, and compare the complete clipboard with the exact expected
Unicode. 16 tokens × 2 directions = 32 selections, including
٢٤٫٧٥, ١٬٢٣٤٫٥٠, ١٢٣٬٤٥٦٫٧٨, English numbers, Arabic words, Latin references and
isolated tokens within mixed-script rows. Search is also tested. Retain the
fixture PDF, image-only PDF, screenshot and results as CI evidence. Local PDFium
and MuPDF also returned these exact individual tokens, with positive text boxes.
Different readers may order mixed lines/whitespace differently; testing whole
tokens is not a guarantee of whole-line reading order.

The Android workflow retains existing on-device scanner/OCR/sidecar tests with
airplane mode/radios checked throughout. It tests the additional amount gate and
separate positional approval, generates and caches a PDF via the actual
document UI using a single synthetic English receipt (not hardcoded OCR text),
and parses its exact text. Physical phone testing and real-world receipt samples
are still required; a synthetic reader test is not physical-device proof.

## Arabic-Indic recognition benchmark: explicitly unresolved

Tested native Tesseract 5.5.0 with pinned fast Arabic & English, official script
Arabic fast/best, and three typefaces (DejaVu, Noto Naskh and Noto Sans Arabic).
Targets ٢٤٫٧٥ / ١٬٢٣٤٫٥٠ / ١٢٣٬٤٥٦٫٧٨. Cropped rows, grayscale, white padding,
raw vs 2x contrast/threshold and PSM 7/13: **0/108** exact complete tokens.
Mixed rows with both language orders and preprocessing: **0/36** exact targets.
E.g. raw OCR produced `0لارع` for ٢٤٫٧٥. No tested alternative earned release.
The same pinned on-device models remain. Geometry exposure and the reviewed PDF
layer do NOT constitute improved OCR accuracy. No silent digit replacement,
guessed reading or threshold change. Keep #30's review gate; PDF approval is
also blocked for uncertain amounts or mismatched word geometry.

Potential next step is to evaluate a genuinely Arabic-Indic-capable on-device
recognition model with a consented, representative labelled test corpus and a
holdout set; require exact whole-token accuracy, not digit normalization, before
replacing the existing model.

## Full-line reader diagnostic and safe fallback (24 December)

A follow-up on the exact word-layer implementation measured three synthetic
right-to-left rows containing Arabic words, Arabic-Indic amounts and Latin
currency/reference tokens. PDF.js and PDFium extraction returned the complete
tokens in physical left-to-right order; MuPDF returned the same amounts with
different whitespace/line breaks. Changing PDF stream order to reviewed logical
order did not fix PDFium extraction and introduced lost whitespace in PDF.js;
the candidate was rejected. No text-layer, amount-normalization or OCR-engine
change was made.

The existing PDF.js browser fixture now records actual full mixed-line drag and
clipboard results (two rows, both directions) separately in
`mixed-line-diagnostics.json`. It checks the exact amount in the copied
selection, but reports rather than claims exact logical full-line copying.
Whole-token selection, exact Unicode copy/search and equal image pixels remain
mandatory. The UI now explains the limit before positional approval and directs
the user to the separate reviewed UTF-8 text file when full-line order
matters. The image remains the authority for copied amounts; the preexisting
amount-review gate still applies to both outputs. This is not a claim of
improved automatic OCR or universal reader support.
