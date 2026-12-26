# Prevent obsolete Android document PDF sharing

Stacked exclusively on #43 (`f4e4da3f36686e4456083b671e7ffc1a4feef395`).
No merge or publication before a real phone airplane-mode acceptance and Ahmed's decision.

## Before: material user-facing failure

The document route withdrew an old searchable PDF when its review or layout
changed, but Share had already passed its Blob to an asynchronous Android
cache write. Once the write returned the old file was still handed to the
native share sheet, even when the user had explicitly invalidated its review.

The regression exercises the real document route, real reviewed-text UI,
real shareFile and shareFileNative functions. The existing exporter test
boundary supplies a generated synthetic jsPDF file; the test verifies the
route's reviewed word `٢٤٫٧٥` and equality of the native write bytes with that
PDF. The existing synthetic route fixture stands in for storage, OCR, image
processing and PDF generation; the native cache-write and Share plugins are
mocked. Pause the write, mark the amount uncertain, change layout, replace a page or close
the document. In each case the old PDF is no longer visible, but #43 still
called native Share once with the obsolete URI. The unchanged positive
control shared the exact PDF.

- Test-only commit `838577e333598cd96d5e9a7342bd3bfc3f9c50a8`, unchanged #43 code.
- [Before Actions: 1 pass / 4 failures](https://github.com/Ahmedmadni/memoscan-document-studio/actions/runs/51959939192/job/160650669161).
- These are controlled synthetic tests, not a live incident or actual phone result.

## Fix

Capture the route's existing PDF revision at the user's Share action.
Serialize share requests for that route without preventing the user from
revoking the review. Test the revision before and after native cache writing,
and again after loading the Share plugin immediately before its invocation.
An obsolete result is cancelled without a success/failure toast for the old
revision. A freshly reviewed PDF requires a new explicit Share tap.

Use a distinct native cache subdirectory for each revision-bound transfer,
so an outstanding write from a closed route cannot overwrite a later file
with the same basename. Retain the displayed filename and unguarded caller
behavior. The app does not retract a native sheet already opened, and cache
files remain subject to normal app/OS cache handling.

Regression coverage includes revocation, layout, replacement, closure,
repeat taps, a reapproved new PDF, and final plugin-boundary cancellation.
No OCR engine, threshold, training, holdout, PDF layer format, DB migration,
publication or merge changes; prior review gates and #43 TXT fix are unchanged.
