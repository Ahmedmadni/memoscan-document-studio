# Bind approval to the original reference image as well as corrected pixels

Base: Draft #40, `44cec36963b02928baf2dd78a6c980ebf2125c80`.
Keep the existing human amounts/dates/references and word-position gates,
document completeness/ownership checks, export revision, and transfer guards.

## Proven gap on the accepted base

The document route previously recorded only the processed image digest for a
manual review. Even though #38 invalidates the current route's explicit image
mutations, a different storage session can update the original reference with
identical corrected bytes, after which a normal metadata rename reloads the
page. The complete page-ID snapshot still matches; the old processed hash
also matches; the previous manual approval nevertheless refers to a different
original photograph. The prior route passed the old approved amount
`٢٤٫٧٥` to the searchable PDF exporter. The route also permitted export
when the original image became unreadable after review.

Run `bunx vitest run src/test/doc-ocr-approval-race.test.tsx`.
The regression uses actual IndexedDB functions (`putDoc`, `appendPage`,
`savePageEdits`, `getPage`, `getPages`) against isolated fake IndexedDB,
actual document and review UI, existing synthetic JPEG fixtures, real SHA-256
over those bytes, and an exporter spy (synthetic OCR geometry). It commits
an independent reference-photo change, then executes the actual rename/reload
control. Exact fixture SHA-256:

- Original before (A): `59c9f39b51386f7212416f0d51f4d71151f940da7dc01d74c04f4bafc263b3d9`
- Original after (B): `c3ea67400bc7f49dba1c2d718e5b60b8abb82bb9751f1ca15f75bd7e2da765ef`
- Corrected before and after (C): `84021f4cdf654109915b7e41d3ccecf69c8d7bdf6afbcb020f23aecc97736cb2`

(The corrected fixture SHA-256 is verified by the test using the actual bytes;
the evidence logs contain the computed values.)
The base passed one of the three focused cases (unchanged original and corrected
images after a metadata reload); the changed/unreadable-original cases failed.

## Fix

Store the SHA-256 of both the original reference and the corrected scan when
the user approves text and positions. At the existing pre-export verification
boundary, compare both fingerprints. If either differs or cannot be read, revoke
the affected page's approval, withhold the PDF and require fresh manual review.
Identical images after a storage reread keep the approval. The existing
revision guards are checked after each asynchronous image read and digest;
do not commit or publish superseded work. Hash sequentially, and reuse a
digest only when both roles actually refer to the same immutable Blob,
rather than allocating a concatenated full-image buffer.

No OCR model, accuracy threshold, training, sealed holdout, storage migration,
PDF embedding or release changes. This is a controlled verification test,
not a production incident or physical-phone result. Actual phone airplane-mode
acceptance and the owner's decision remain mandatory.
