# Require the complete, owned document snapshot before review or export

Base: Draft #39, `3db20ab3f912a5dec6789eb8d507fe56e36831dc`.
The manual amounts/dates/references and word-position gates, image digest
validation, PDF embedding and #36–39 guards remain unchanged.

## Reproduction

`getPages(doc)` reads referenced page records and filters out missing records.
The document route previously counted only the returned records. An inconsistent
two-read snapshot could therefore permit a partial searchable PDF while reporting
all available pages approved; a malformed foreign-document reference could also
reach image-only PDF export. A committed reorder with a failed follow-up read
could leave the old order exportable.

Run `bunx vitest run src/test/doc-ocr-approval-race.test.tsx`.
The regression creates disposable fake IndexedDB records and uses the actual
`putDoc`, `appendPage`, `getDoc`, `getPages` and `PendingDeletes` implementations.
It captures a two-page document snapshot, then commits a normal detach and
finalize between its document and page reads. Actual `getPages(snapshot)`
returns one page while the snapshot still references two. The precise
inconsistent result is supplied to the actual document route and review UI,
with synthetic OCR geometry and an exporter spy. On the base, after manual
review the exporter received only one page. A separate malformed reference
test supplied an actual foreign page record to the route and reached image
export. The reorder test uses real committed document order and injects a
post-commit read failure to verify the old order must not reach export.
These are deterministic local tests, not production incidents or physical phone
OCR measurements.

## Fix

Require the loaded page list to match the document's complete ordered unique IDs
and owner document ID. Do not display OCR, editing, signing or PDF export actions
for an inconsistent snapshot. Show a bilingual reload/back recovery screen,
invalidate pending/stored review approvals and any PDF tied to the old snapshot.
Publish document and page reads together; after a committed mutation, a failed
page read discards the stale page list. Normal reordering retains the existing
valid per-page approvals and builds the new order. A reloaded coherent document
requires fresh manual review after an inconsistency.

No storage schema/migration, OCR engine, training, threshold, sealed holdout,
production data, merge or release. Physical-phone airplane-mode acceptance and
the owner's decision remain mandatory.
