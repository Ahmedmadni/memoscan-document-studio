# PDF export snapshot guard

Base: Draft #38, `494e1fbe2173df1f51a6e59b8344594539ad46bb`.
The on-device review amount/date/reference and word-position gates, exact Unicode,
processed-image SHA-256 check, and #36–38 guards remain unchanged.

## Proven defect

While a PDF is being generated, the document route still permits export settings
to change. The previous cache invalidation only cleared the already stored PDF:
a late asynchronous result could resurface after changing layout, watermark or
size. The signing handoff could similarly receive a result for old settings.
A pending image hash could still lead to an exporter request with obsolete layout.

The actual document route and actual PageOcrReview component were exercised with
synthetic storage and OCR geometry, controlled hash/PDF completion and
download/signing boundary spies. In particular, the approved standard searchable
PDF containing the reviewed literal `٢٤٫٧٥` remained downloadable after the
user selected image-only ID Card layout (the searchable export control was hidden).
The test invoked Download and observed the obsolete PDF at the output boundary.
No OCR evaluation, camera use or physical-device result is claimed.

Run `bunx vitest run src/test/doc-ocr-approval-race.test.tsx`.
The initial five export races failed on #38 and the existing ten route tests passed.
The final suite adds checking that changing export mode immediately withdraws the
previous downloadable file and that a mismatched image hash still blocks export.

## Fix

Give PDF generation a per-snapshot revision. Invalidate it before rendering changes
to the route, pages, options or approved words, and on leaving the route.
Check the revision after every asynchronous image-hash check and after generation;
do not surface an obsolete result. Check before and after signing serialization
at the existing document-to-signing handoff. A new export request removes the
previous cached PDF until a current result is produced. A stale result does not
change the manual approval count; fresh export is available with the current settings.
This does not alter PDF text embedding, OCR engines, model thresholds, training,
or the sealed holdout. Physical-phone airplane-mode acceptance and the owner's
decision still gate any merge or release.
