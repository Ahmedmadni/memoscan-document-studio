# Withhold old PDF bytes while page editor changes are pending

Stacked only on #41, parent `4a92ada4fc0fc0b16dc525ee8a9c6de5259ea2f8`. Do not merge or publish before actual phone airplane-mode acceptance and Ahmed's decision.

## Before

The real PageEditor Cancel button was enabled while its asynchronous Save or
Apply to all operation ran. The route's editor callbacks were outside the
document action lock and kept a previously built searchable PDF visible until
the write returned and approval was invalidated.

A focused regression against unchanged #41 production code used the real
document route, the existing synthetic editor and controlled save boundary,
with a previously approved amount `٢٤٫٧٥`. The controlled store changed its page
record and delayed returning. Close the editor, then click the old Download.
The download spy received the old PDF blob and invoice filename once.

- Baseline test commit: `ea424b83eb9cf4ee154f042dfd90e26299e27936` (test-only, #41 code).
- [Failing baseline Actions job](https://github.com/Ahmedmadni/memoscan-document-studio/actions/runs/51948376209/job/160614434821):
  1 focused test failed on the exact expected transfer assertion, not dependency or setup failure.

## Fix

- Hold the document action lock across editor save and batch apply, including
  the storage reload. Immediately invalidate the output revision and withdraw
  previously built PDF bytes before any asynchronous operation.
- The existing review invalidation after successful commit remains; editor
  failures still propagate to the editor rather than being reported as success.
- Download/share are blocked by the action lock and disabled while busy.
  Existing image PDF, searchable PDF and sign actions share the lock.
- Disable the real editor Cancel control while saving/applying.
- Route regression covers the two mutation paths and checks old PDF download,
  share visibility, image/searchable build and signing; the real editor
  component is tested separately with a paused save callback.

The regression uses synthetic data and a controlled storage boundary; it does
not claim a production incident or physical device result. No OCR model,
threshold, training, holdout, PDF layer format, or deployment changes.
