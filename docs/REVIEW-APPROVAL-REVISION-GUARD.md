# Searchable PDF approval revision guard

Scope: the on-device searchable-PDF review stack, on top of Draft #36
(`afbb4096676c97a618e83dfbd079b6dfe6bf34df`). No OCR engine, threshold,
training data, sealed holdout, PDF embedding, or amount-review decision is changed.

## Reproduction

The document route accepts a page approval, closes the dialog immediately,
and hashes the immutable processed image asynchronously. Previously, reopening
the page removed only the currently stored approval. An unresolved hash from an
older review could still write an approval after the page was re-opened and
the amount was marked uncertain; it could also replace a newer approval.

Run `bunx vitest run src/test/doc-ocr-approval-race.test.tsx`. The test renders the
actual document route and actual PageOcrReview, uses synthetic OCR geometry and
page storage, and controls the asynchronous SHA-256 completion order. The PDF
export boundary is a spy, so the test can assert the actual word values handed
to the exporter. It is not an OCR accuracy test or a physical-device test.

- On the original #36 code, the old approval returned after an uncertain
  re-review and enabled searchable export; a delayed original approval
  overwrote the newly approved literal `١٬٢٣٤٫٥٠` with `٢٤٫٧٥`.
- Every new page-review entry now immediately invalidates earlier approvals
  and any in-flight completion for that page. Only the current revision may
  commit the hash and approved words. Route changes invalidate pending work.
- Normal approval remains available, while reopening invalidates the approved
  page and any cached searchable PDF until a fresh manual approval.
- The existing image hash comparison at export and the human review, amount
  decision and position confirmation gates remain in place.

Physical-phone airplane-mode acceptance and the owner's merge decision remain
mandatory. Do not merge or deploy based on these automated tests alone.
