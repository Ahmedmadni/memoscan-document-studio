import { useEffect, useRef, useState } from "react";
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
import type { OcrLanguage } from "@/lib/ocr";

const arCopy = {
  title: "مراجعة النص المستخرج",
  why: "يُقرأ النص على جهازك. لا يُحفظ في المستند أو الفاتورة تلقائيًا.",
  language: "لغة النص",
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
  copy: "Copy reviewed text",
  copied: "Text copied",
  copyFailed: "Could not copy. You can select and copy the text manually.",
  notPackaged:
    "Local recognition files are unavailable in this build. The image was not sent to any service.",
  failed: "Could not extract text. Use a clearer image or type the text manually.",
  noText: "No text found. Try a clearer image.",
};

type Message = "copied" | "copyFailed" | "notPackaged" | "failed" | "noText";

export function PageOcrReview({
  image,
  onClose,
  recognize = recognizeAppPage,
}: {
  image: Blob;
  onClose: () => void;
  recognize?: typeof recognizeAppPage;
}) {
  const { lang } = useI18n();
  const copy = lang === "ar" ? arCopy : enCopy;
  const request = useRef<AbortController | null>(null);
  const [language, setLanguage] = useState<OcrLanguage>(lang === "ar" ? "ara" : "eng");
  const [pending, setPending] = useState(false);
  const [text, setText] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  function reset() {
    const previous = request.current;
    request.current = null;
    previous?.abort();
    setPending(false);
    setText("");
    setReviewed(false);
    setMessage(null);
  }
  useEffect(() => {
    reset();
    return () => {
      const previous = request.current;
      request.current = null;
      previous?.abort();
    };
  }, [image]);
  async function run() {
    if (request.current) return;
    reset();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      const result = await recognize(image, language, controller.signal);
      if (request.current !== controller) return;
      if (result.text.trim()) setText(result.text);
      else setMessage("noText");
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
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] w-[calc(100%-1.5rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.why}</DialogDescription>
        </DialogHeader>
        <p className="rounded-md border bg-muted p-3 text-sm">{copy.verify}</p>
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
            <Button className="min-h-11" variant="outline" onClick={reset}>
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
        {text && (
          <>
            <label className="flex flex-col gap-2 text-sm">
              {copy.result}
              <textarea
                dir="auto"
                className="min-h-28 w-full rounded-md border bg-background p-2 text-sm"
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setReviewed(false);
                  setMessage(null);
                }}
              />
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={reviewed}
                onChange={(event) => setReviewed(event.target.checked)}
              />
              {copy.checked}
            </label>
            <Button
              className="min-h-11"
              disabled={!reviewed || !text.trim()}
              onClick={async () => {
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
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
