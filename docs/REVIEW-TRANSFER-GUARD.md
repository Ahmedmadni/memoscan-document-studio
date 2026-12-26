# Review clipboard transfer guard — synthetic browser acceptance

Stacked on review/searchable PDF PR #33, exact base
`d4a5dca3a6a7bb75451f3385a3fe3ff5de123f32`, NOT the research-only #34/#35
branches. No OCR asset/engine, amount confidence threshold, PDF encoding, storage
or publication changes. No training data, rejected model, or sealed holdout.

## Reproduced on the unmodified base

The manual amount gate disabled Copy and prevented the active editor's copy event.
It did not handle native Cut: selecting an uncertain reading and pressing Ctrl+X
copied `UNVERIFIED TOTAL 999.99` and emptied the draft. Copying a separate,
explicitly unreviewed comparison reading via a pointer selection and Ctrl+C also
copied the wrong amount, even when the current reading was explicitly reviewed.
After editing a reviewed amount, Ctrl+X similarly copied the new unreviewed
text. The browser fixture produced 2/8 assertions passing before the patch;
two corresponding React DOM tests failed before the patch.

## Scope and acceptance

Block cut and drag-start from the editor while its existing copy gate is closed.
Keep the other source visible and compareable but non-selectable, and guard
copy/cut/drag events targeting or selecting that explicitly unreviewed text,
including cross-selection. This is a normal browser/WebView UI control, not an
anti-exfiltration security boundary against scripts or screenshots. Approving
one source does not approve the comparison. The existing manual review and
amount decisions, editing reset, separate positional PDF approval and exact
reviewed UTF-8 export remain unchanged.

The real Chromium fixture uses the actual PageOcrReview component with two
synthetic recognizer results, an isolated local server, real keyboard input,
and real clipboard sentinel checks. Network outside localhost is blocked.
It checks uncertain copy/cut, preservation of the draft, copying the unreviewed
comparison before and after current approval, exact Unicode from a reviewed
source, and invalidation after edits. The cross-selection case sets a DOM range
only to exercise the range guard independently of pointer selection.
No claim of OCR accuracy, physical phone acceptance or universal PDF readers.

Local reproduction:
```sh
bun install --frozen-lockfile
npm install --prefix /tmp/waraqah-review-transfer --no-audit --no-fund playwright@1.58.2
/tmp/waraqah-review-transfer/node_modules/.bin/playwright install chromium --only-shell
WARAQAH_READER_MODULES=/tmp/waraqah-review-transfer node scripts/test-ocr-review-transfer.mjs
```

Dedicated branch CI deliberately does not run research or the sealed holdout.
