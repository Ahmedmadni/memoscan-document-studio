# Bind Android reviewed TXT sharing to the active review

Stacked exclusively on #42, `65b50baa5626f2d2483f5b71830de4166e03d882`.
No merge or publication until actual phone airplane-mode acceptance and Ahmed's decision.

## Before

The existing export gate verified text and amounts when the user tapped
Export reviewed text (.txt). Android then awaited a native cache write
before opening the share sheet. Revoking the review during that wait did
not revoke the already-started export.

The regression uses the real PageOcrReview UI and real exportReviewedText
function with only the native Capacitor filesystem and share boundaries
mocked. It verified the precise UTF-8 bytes of the approved synthetic amount
`٢٤٫٧٥`, paused the native write, and exercised five review-invalidating
actions: uncertain amount, text edit, source switch, original reference
replacement, and closing/unmounting. On unchanged #42, the expected
no-share assertion failed after each action: the native Share call still
received the old file URI once. The current-review positive control passed.

- Test-only head: `44c7b7e981b7cf04f96b9aac6f6707ee988d97d9`.
- [Before Actions evidence, 1 pass / 5 failures](https://github.com/Ahmedmadni/memoscan-document-studio/actions/runs/51953145582/job/160629324395).
- This is a controlled regression, not a live incident or physical phone result.

## Fix

The review owns an AbortController for the in-flight text export. Text edits,
review checkbox changes, amount decisions, OCR restart, language or source
changes, image/reference changes and closing/unmounting revoke it. The native
export checks the signal before writing and after the asynchronous cache write,
before starting Share. A cancelled write is deleted from the cache when possible;
cleanup failure never opens the share sheet. Once a native sheet has already
opened, the app cannot retract a transfer already handed to the OS.

An obsolete operation does not announce success/failure, and reapproval does
not resume it: the user must explicitly initiate another export. Exact UTF-8,
existing amount/date/reference/position gates, and the PDF review chain are
unchanged. Tests also cover unchecking, a fresh reapproved export and cache
cleanup failure. No OCR engine, accuracy threshold, training, sealed holdout,
PDF layer format, data migration, merge or deploy changes.
