# Searchable PDF review: image mutation invalidation

Base: Draft #37 (`1835e6067f4aaa398e98cbce19f1af38d195dc22`). The
manual text/amount/position gates, existing processed-image SHA-256 export check,
OCR engine, evaluation threshold, and sealed data are unchanged.

## Proven defect

Image edits should invalidate searchable-PDF approval. The document route
previously retained the approval and the in-flight revision when replacing a page,
saving an edit, or applying a filter. Build checked only the processed-image SHA-256.

In a deterministic actual document-route and PageOcrReview integration test,
replacement retained the page ID, changed its original, and returned an identical
processed byte sequence (the test controls the image-processing boundary,
representing a potentially identical crop). Real SHA-256 digests of both processed
byte sequences matched. The route called the PDF exporter with the replaced
original and the old reviewed words `Total ٢٤٫٧٥`. This was a stale approval, not a
hash collision. A separate delayed hash also resurrected approval after replacement.
Quick filtering, single-page editor save and editor apply-all kept the approval
enabled on the old route.

Run `bunx vitest run src/test/doc-ocr-approval-race.test.tsx`. The test uses synthetic
page storage, recognizer geometry and controlled canvas/processing boundaries; it
does not claim a real-device scanning or OCR accuracy result. Before the fix,
3 of the initial 8 scenarios passed and the 5 mutation regressions failed.
The final suite also checks that a different page remains approved and that a
failed replacement preserves the existing approval.

## Fix

After a successful page-image mutation commit, invalidate the affected page's
stored and in-flight approval before reloading. Batch filters invalidate all page
approvals. Reordering or other document metadata does not call the invalidation.
The existing #37 revision guard prevents delayed completions from restoring the
old approval. The page must undergo fresh manual text, amount and position review
before being eligible for searchable PDF export.

No new OCR model, training, threshold change, sealed holdout access, merge,
deployment or release. Physical-phone airplane-mode acceptance and owner approval
are still mandatory.
