import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n";
import { OCR_ASSETS_UNAVAILABLE, recognizeAppPage } from "@/lib/app-local-ocr";
import { exportReviewedText } from "@/lib/reviewed-text-export";
import type { OcrLanguage, OcrGeometry } from "@/lib/ocr";
import { alignReviewedWords, type ReviewedPdfWord } from "@/lib/searchable-pdf";

const arCopy = {
  title: "مراجعة النص المستخرج",
  why: "يُقرأ النص على جهازك. لا يُحفظ في المستند أو الفاتورة تلقائيًا.",
  language: "لغة النص",
  source: "صورة القراءة",
  corrected: "النسخة المصححة",
  original: "الصورة الأصلية",
  sourcePreview: "معاينة صورة القراءة المختارة",
  other: "قراءة الصورة الأخرى (غير معتمدة)",
  disagreement: "القراءتان مختلفتان. تحقق من الصورة الأصلية ولا تعتمد أي نتيجة تلقائيًا.",
  ar: "العربية",
  en: "الإنجليزية",
  both: "العربية والإنجليزية",
  go: "استخراج النص على الجهاز",
  running: "جارٍ استخراج النص على الجهاز…",
  stop: "إيقاف الاستخراج",
  result: "نص قابل للمراجعة والتصحيح",
  verify:
    "الأرقام العربية الهندية مثل ٢٤٫٧٥ قد تُقرأ خطأ. قارن المبالغ والتواريخ والمراجع بالأصل واكتب أي قيمة غير مؤكدة يدويًا.",
  checked: "راجعت المبالغ والتواريخ والمراجع مقابل الأصل",
  amountLegend: "قرار المبالغ بعد الرجوع للصورة الأصلية",
  amountHint:
    "قد يظهر المبلغ الخاطئ بأرقام غربية أو برموز أخرى. لا نفترض صحة أي مبلغ من شكل الأرقام.",
  amountMatch: "قارنت كل مبلغ بالأصل وصححت النص يدويًا عند الحاجة",
  amountNone: "راجعت الأصل والنص ولا توجد مبالغ في أيٍّ منهما",
  amountUncertain: "يوجد مبلغ مفقود أو غير مؤكد؛ امنع النسخ",
  amountBlocked: "النسخ متوقف. راجع المبلغ من الصورة الأصلية وصحّح النص ثم أعد المراجعة.",
  originalSource: "افتح الصورة الأصلية للتحقق من المبالغ",
  originalAlt: "الصورة الأصلية المرجعية للمبالغ",
  copy: "نسخ النص الذي راجعته",
  copied: "تم نسخ النص",
  copyFailed: "تعذر النسخ. يمكنك تحديد النص ونسخه يدويًا.",
  notPackaged: "ملفات القراءة المحلية غير متاحة في هذه النسخة. لم تُرسل الصورة لأي خدمة.",
  failed: "تعذر استخراج النص. حاول بصورة أوضح، أو اكتب النص يدويًا.",
  noText: "لم يتم العثور على نص. حاول بصورة أوضح.",
};
const enCopy: typeof arCopy = {
  title: "Review extracted text",
  why: "Text is read on this device. It is not saved to the document or invoice automatically.",
  language: "Text language",
  source: "OCR source image",
  corrected: "Corrected scan",
  original: "Original image",
  sourcePreview: "Selected OCR source image preview",
  other: "Other image reading (unverified)",
  disagreement:
    "The readings differ. Verify the original image instead of assuming either reading is correct.",
  ar: "Arabic",
  en: "English",
  both: "Arabic and English",
  go: "Extract text on device",
  running: "Extracting text on device…",
  stop: "Stop extracting",
  result: "Text to review and correct",
  verify:
    "Arabic-Indic numerals such as ٢٤٫٧٥ may be read incorrectly. Compare amounts, dates, and references with the original and enter uncertain values manually.",
  checked: "I checked the amounts, dates, and references against the original",
  amountLegend: "Amount decision after checking the original image",
  amountHint:
    "A wrong amount can appear as Western digits or other symbols. Its appearance does not mean it is accurate.",
  amountMatch:
    "I compared each amount with the original and corrected the text manually where needed",
  amountNone: "I checked the original and text and neither contains amounts",
  amountUncertain: "An amount is missing or uncertain; block copying",
  amountBlocked:
    "Copying is blocked. Verify the amount in the original image, correct the text, and review it again.",
  originalSource: "Open the original image to check amounts",
  originalAlt: "Original image for amount verification",
  copy: "Copy reviewed text",
  copied: "Text copied",
  copyFailed: "Could not copy. You can select and copy the text manually.",
  notPackaged:
    "Local recognition files are unavailable in this build. The image was not sent to any service.",
  failed: "Could not extract text. Use a clearer image or type the text manually.",
  noText: "No text found. Try a clearer image.",
};

type ImageSource = "corrected" | "original";
type Reading = { raw: string; draft: string; geometry?: OcrGeometry };
type AmountDecision = "verified" | "none" | "uncertain" | null;
type Message = "copied" | "copyFailed" | "notPackaged" | "failed" | "noText";

export function PageOcrReview({
  image,
  originalImage,
  onClose,
  recognize = recognizeAppPage,
  exportText = exportReviewedText,
  onReviewedPdfPage,
}: {
  image: Blob;
  originalImage?: Blob;
  onClose: () => void;
  recognize?: typeof recognizeAppPage;
  exportText?: typeof exportReviewedText;
  onReviewedPdfPage?: (words: ReviewedPdfWord[]) => void;
}) {
  const { lang, t } = useI18n();
  const copy = lang === "ar" ? arCopy : enCopy;
  const request = useRef<AbortController | null>(null);
  const exportRequest = useRef<AbortController | null>(null);
  const unreviewedComparison = useRef<HTMLParagraphElement | null>(null);
  const [language, setLanguage] = useState<OcrLanguage>(lang === "ar" ? "ara" : "eng");
  const [pending, setPending] = useState(false);
  const [source, setSource] = useState<ImageSource>("corrected");
  const [readings, setReadings] = useState<Partial<Record<ImageSource, Reading>>>({});
  const [preview, setPreview] = useState<{ image: Blob; url: string } | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [positionsChecked, setPositionsChecked] = useState(false);
  const [amountDecision, setAmountDecision] = useState<AmountDecision>(null);
  const activeImage = source === "original" && originalImage ? originalImage : image;
  const selectedReading = readings[source];
  const text = selectedReading?.draft ?? "";
  // Never infer the presence or accuracy of an amount from OCR glyphs.
  const copyAllowed =
    reviewed &&
    (amountDecision === "verified" || amountDecision === "none") &&
    Boolean(text.trim());
  const aligned =
    source === "corrected" && originalImage && copyAllowed
      ? alignReviewedWords(selectedReading?.geometry, text)
      : null;
  const otherSource = source === "original" ? "corrected" : "original";
  const otherReading = readings[otherSource];
  // Ignore presentation-only marks, never punctuation, words or digit differences.
  const significant = (value: string) =>
    value
      .replace(/\p{Cf}/gu, "")
      .replace(/\s+/g, " ")
      .trim();
  const readingsDiffer = Boolean(
    selectedReading &&
    otherReading &&
    significant(selectedReading.raw) !== significant(otherReading.raw),
  );
  const [originalPreview, setOriginalPreview] = useState<{ image: Blob; url: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<
    "ocrTextExportDone" | "ocrTextExportFailed" | null
  >(null);
  const exportAllowed = copyAllowed && Boolean(originalImage) && !exporting;
  const [message, setMessage] = useState<Message | null>(null);
  const cancelTextExport = useCallback(() => {
    exportRequest.current?.abort();
    setExportMessage(null);
  }, []);
  const close = () => {
    cancelTextExport();
    onClose();
  };
  // Revoke the pending share before a changed reference can paint, and on unmount.
  useLayoutEffect(
    () => () => exportRequest.current?.abort(),
    [image, originalImage],
  );
  const stop = useCallback(() => {
    cancelTextExport();
    const previous = request.current;
    request.current = null;
    previous?.abort();
    setPending(false);
    setReviewed(false);
    setPositionsChecked(false);
    setAmountDecision(null);
    setMessage(null);
  }, [cancelTextExport]);
  const reset = useCallback(() => {
    stop();
    setReadings({});
  }, [stop]);
  useEffect(() => {
    reset();
    setSource("corrected");
    return () => {
      const previous = request.current;
      request.current = null;
      previous?.abort();
    };
  }, [image, originalImage, reset]);
  useEffect(() => {
    if (!originalImage) return;
    const url = URL.createObjectURL(activeImage);
    setPreview({ image: activeImage, url });
    return () => URL.revokeObjectURL(url);
  }, [activeImage, originalImage]);
  useEffect(() => {
    if (!originalImage) return;
    const url = URL.createObjectURL(originalImage);
    setOriginalPreview({ image: originalImage, url });
    return () => URL.revokeObjectURL(url);
  }, [originalImage]);
  // The comparison is display-only, even when the active reading was approved.
  // Copy can target the focused control instead of the selected paragraph, so
  // also reject a document selection that intersects the unapproved reading.
  useEffect(() => {
    const guardComparisonTransfer = (event: Event) => {
      const comparison = unreviewedComparison.current;
      if (!comparison) return;
      const target = event.target;
      if (target instanceof Node && comparison.contains(target)) {
        event.preventDefault();
        return;
      }
      // Text controls have their own selection, separate from the DOM range.
      if (target instanceof HTMLTextAreaElement && target.selectionStart !== target.selectionEnd)
        return;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) return;
      for (let i = 0; i < selection.rangeCount; i++) {
        if (selection.getRangeAt(i).intersectsNode(comparison)) {
          event.preventDefault();
          return;
        }
      }
    };
    const transfers = ["copy", "cut", "dragstart"];
    for (const type of transfers) document.addEventListener(type, guardComparisonTransfer, true);
    return () => {
      for (const type of transfers)
        document.removeEventListener(type, guardComparisonTransfer, true);
    };
  }, []);
  async function run() {
    if (request.current) return;
    stop();
    setReadings((old) => {
      const next = { ...old };
      delete next[source];
      return next;
    });
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      const result = await recognize(activeImage, language, controller.signal);
      if (request.current !== controller) return;
      if (result.text.trim()) {
        setReadings((old) => ({
          ...old,
          [source]: { raw: result.text, draft: result.text, geometry: result.geometry },
        }));
      } else setMessage("noText");
    } catch (error) {
      if (request.current === controller) {
        setMessage(
          error instanceof Error && error.message === OCR_ASSETS_UNAVAILABLE
            ? "notPackaged"
            : "failed",
        );
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[85dvh] w-[calc(100%-1.5rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.why}</DialogDescription>
        </DialogHeader>
        <p className="rounded-md border bg-muted p-3 text-sm">{copy.verify}</p>
        {originalImage && (
          <>
            <label className="flex flex-wrap items-center gap-2 text-sm">
              {copy.source}
              <select
                className="min-h-11 rounded-md border bg-background px-2"
                value={source}
                onChange={(event) => {
                  stop();
                  setSource(event.target.value === "original" ? "original" : "corrected");
                }}
              >
                <option value="corrected">{copy.corrected}</option>
                <option value="original">{copy.original}</option>
              </select>
            </label>
            {preview?.image === activeImage && (
              <img
                className="max-h-44 w-full rounded-md border bg-muted object-contain"
                src={preview.url}
                alt={copy.sourcePreview}
              />
            )}
          </>
        )}
        <label className="flex flex-wrap items-center gap-2 text-sm">
          {copy.language}
          <select
            className="min-h-11 rounded-md border bg-background px-2"
            disabled={pending}
            value={language}
            onChange={(event) => {
              reset();
              setLanguage(event.target.value as OcrLanguage);
            }}
          >
            <option value="ara">{copy.ar}</option>
            <option value="eng">{copy.en}</option>
            <option value="ara+eng">{copy.both}</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button className="min-h-11" disabled={pending} onClick={() => void run()}>
            {copy.go}
          </Button>
          {pending && (
            <Button className="min-h-11" variant="outline" onClick={stop}>
              {copy.stop}
            </Button>
          )}
        </div>
        {pending && (
          <p role="status" className="text-sm">
            {copy.running}
          </p>
        )}
        {message && (
          <p role={message === "copied" ? "status" : "alert"} className="text-sm">
            {copy[message]}
          </p>
        )}
        {readingsDiffer && (
          <p role="alert" className="rounded-md border border-warning/50 bg-muted p-3 text-sm">
            {copy.disagreement}
          </p>
        )}
        {otherReading && (
          <details className="rounded-md border p-3 text-sm" open={readingsDiffer || undefined}>
            <summary className="cursor-pointer">
              {copy.other} · {copy[otherSource]}
            </summary>
            <p
              ref={unreviewedComparison}
              dir="auto"
              className="mt-2 max-h-32 select-none overflow-y-auto whitespace-pre-wrap break-words"
            >
              {otherReading.raw}
            </p>
          </details>
        )}
        {selectedReading && (
          <>
            <label className="flex flex-col gap-2 text-sm">
              {copy.result}
              <textarea
                dir="auto"
                onCopy={(event) => {
                  if (!copyAllowed) event.preventDefault();
                }}
                onCut={(event) => {
                  if (!copyAllowed) event.preventDefault();
                }}
                onDragStart={(event) => {
                  if (!copyAllowed) event.preventDefault();
                }}
                className="min-h-28 w-full rounded-md border bg-background p-2 text-sm"
                value={text}
                onChange={(event) => {
                  cancelTextExport();
                  const draftText = event.target.value;
                  setReadings((old) => {
                    const reading = old[source];
                    return reading ? { ...old, [source]: { ...reading, draft: draftText } } : old;
                  });
                  setReviewed(false);
                  setPositionsChecked(false);
                  setAmountDecision(null);
                  setMessage(null);
                }}
              />
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={reviewed}
                onChange={(event) => {
                  cancelTextExport();
                  setReviewed(event.target.checked);
                  setPositionsChecked(false);
                }}
              />
              {copy.checked}
            </label>
            {source !== "original" &&
              originalPreview &&
              originalPreview.image === originalImage && (
                <details className="rounded-md border p-3 text-sm">
                  <summary className="cursor-pointer">{copy.originalSource}</summary>
                  <img
                    src={originalPreview.url}
                    alt={copy.originalAlt}
                    className="mt-2 max-h-64 w-full object-contain"
                  />
                </details>
              )}
            <fieldset className="space-y-2 rounded-md border p-3 text-sm">
              <legend className="px-1 font-semibold">{copy.amountLegend}</legend>
              <p>{copy.amountHint}</p>
              {(
                [
                  ["verified", copy.amountMatch],
                  ["none", copy.amountNone],
                  ["uncertain", copy.amountUncertain],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="flex min-h-11 items-start gap-2">
                  <input
                    type="radio"
                    name="ocr-amount-review"
                    value={value}
                    checked={amountDecision === value}
                    onChange={() => {
                      cancelTextExport();
                      setAmountDecision(value);
                      setPositionsChecked(false);
                    }}
                    className="mt-1"
                  />
                  {label}
                </label>
              ))}
              {amountDecision === "uncertain" && (
                <p role="status" className="rounded-md bg-muted p-2">
                  {copy.amountBlocked}
                </p>
              )}
            </fieldset>
            <Button
              className="min-h-11"
              disabled={!copyAllowed}
              onClick={async () => {
                if (!copyAllowed) return;
                try {
                  await navigator.clipboard.writeText(text);
                  setMessage("copied");
                } catch {
                  setMessage("copyFailed");
                }
              }}
            >
              {copy.copy}
            </Button>
            {onReviewedPdfPage && (
              <section className="space-y-2 rounded-md border p-3 text-sm">
                <h3 className="font-semibold">{t("ocrPdfPageTitle")}</h3>
                <p>{t("ocrPdfPageHint")}</p>
                <p className="rounded-md bg-muted p-2">{t("ocrPdfSelectionLimit")}</p>
                {copyAllowed && !aligned && <p role="status">{t("ocrPdfAlignmentUnavailable")}</p>}
                {aligned && preview?.image === activeImage && (
                  <>
                    <div className="relative overflow-hidden rounded border" dir="ltr">
                      <img src={preview.url} alt={copy.sourcePreview} className="block w-full" />
                      {aligned.map((word, i) => (
                        <span
                          key={i}
                          title={word.text}
                          style={{
                            left: `${word.box.x0 * 100}%`,
                            top: `${word.box.y0 * 100}%`,
                            width: `${(word.box.x1 - word.box.x0) * 100}%`,
                            height: `${(word.box.y1 - word.box.y0) * 100}%`,
                          }}
                          className="absolute flex items-center justify-center overflow-hidden border border-primary bg-background/70 text-[10px] font-bold"
                          dir="auto"
                        >
                          {word.text}
                        </span>
                      ))}
                    </div>
                    <label className="flex min-h-11 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={positionsChecked}
                        onChange={(e) => setPositionsChecked(e.target.checked)}
                      />
                      {t("ocrPdfCheckPositions")}
                    </label>
                    <Button
                      variant="outline"
                      className="min-h-11 w-full"
                      disabled={!positionsChecked || !copyAllowed}
                      onClick={() => {
                        if (positionsChecked && copyAllowed) {
                          onReviewedPdfPage(aligned);
                          close();
                        }
                      }}
                    >
                      {t("ocrPdfApprovePage")}
                    </Button>
                  </>
                )}
              </section>
            )}
            <div className="space-y-2 rounded-md border p-3 text-sm">
              <p>{t("ocrTextExportHint")}</p>
              {!originalImage && <p>{t("ocrTextOriginalRequired")}</p>}
              <Button
                className="min-h-11 w-full"
                variant="outline"
                disabled={!exportAllowed}
                onClick={async () => {
                  if (!exportAllowed || exportRequest.current) return;
                  const controller = new AbortController();
                  exportRequest.current = controller;
                  setExporting(true);
                  setExportMessage(null);
                  try {
                    await exportText(text, t("ocrTextExport"), controller.signal);
                    if (!controller.signal.aborted) setExportMessage("ocrTextExportDone");
                  } catch {
                    if (!controller.signal.aborted) setExportMessage("ocrTextExportFailed");
                  } finally {
                    if (exportRequest.current === controller) {
                      exportRequest.current = null;
                      setExporting(false);
                    }
                  }
                }}
              >
                {t("ocrTextExport")}
              </Button>
              {exportMessage && <p role="status">{t(exportMessage)}</p>}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
