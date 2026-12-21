import type { LocalOcrEngine, OcrLanguage, OcrResult } from "./ocr";

interface WorkerAssets {
  workerPath: string;
  corePath: string;
  langPath: string;
  workerBlobURL: false;
  gzip: true;
}

type Box = { x0: number; y0: number; x1: number; y1: number };
type OcrWord = { text: string; confidence: number };
type OcrLine = OcrWord & { bbox: Box; words: OcrWord[] };
type Recognized = OcrResult & {
  blocks?: { paragraphs: { lines: OcrLine[] }[] }[] | null;
};
type LineOptions = {
  tessedit_pageseg_mode: "7";
  rectangle: { left: number; top: number; width: number; height: number };
};

interface BundledWorker {
  recognize(
    image: HTMLCanvasElement,
    options?: LineOptions,
    output?: { text: true; blocks: true },
  ): Promise<{ data: Recognized }>;
  terminate(): Promise<unknown>;
}

type CreateWorker = (
  languages: ("ara" | "eng")[],
  engineMode: 1,
  assets: WorkerAssets,
) => Promise<BundledWorker>;

const languageModels = {
  ara: ["ara"],
  eng: ["eng"],
  "ara+eng": ["ara", "eng"],
} satisfies Record<OcrLanguage, ("ara" | "eng")[]>;

// Retry up to four weak lines on the same worker, asking it to recognize
// their original pixels as a single line instead of borrowing page context.
const LINE_RETRY_LIMIT = 4;
const LINE_RETRY_BELOW = 75;
const LINE_MIN_GAIN = 15;
const cleanWords = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
const digitGroups = (text: string) =>
  (text.match(/\p{Nd}+(?:[.,٫٬:/-]\p{Nd}+)*/gu) ?? []).sort().join(" ");

async function retryMixedLines(
  image: HTMLCanvasElement,
  worker: BundledWorker,
  original: Recognized,
) {
  let text = "";
  let cursor = 0;
  let retries = 0;
  const lines = original.blocks?.flatMap((block) =>
    block.paragraphs.flatMap((paragraph) => paragraph.lines),
  );
  for (const line of lines ?? []) {
    const raw = line.text.trimEnd();
    if (!raw) continue;
    const start = original.text.indexOf(raw, cursor);
    if (start < 0) return original.text; // Never rebuild ambiguous reading order.
    let replacement = raw;
    if (retries < LINE_RETRY_LIMIT && line.confidence < LINE_RETRY_BELOW) {
      const { x0, y0, x1, y1 } = line.bbox;
      // Small margins keep strokes near the detected line's boundary.
      const padding = Math.min(12, Math.max(2, Math.round((y1 - y0) / 10)));
      const left = Math.max(0, x0 - padding);
      const top = Math.max(0, y0 - padding);
      const width = Math.min(image.width, x1 + padding) - left;
      const height = Math.min(image.height, y1 + padding) - top;
      if (width > 0 && height > 0) {
        retries++;
        try {
          const { data: alternative } = await worker.recognize(image, {
            tessedit_pageseg_mode: "7",
            rectangle: { left, top, width, height },
          });
          const words = cleanWords(alternative.text);
          const reliable = line.words
            .filter((word) => word.confidence >= LINE_RETRY_BELOW)
            .flatMap((word) => cleanWords(word.text));
          if (
            words.length &&
            alternative.confidence >= line.confidence + LINE_MIN_GAIN &&
            digitGroups(alternative.text) === digitGroups(raw) &&
            reliable.every((word) => words.includes(word))
          ) {
            replacement = alternative.text.trimEnd();
          }
        } catch {
          // Keep a usable first pass if this optional second pass fails.
        }
      }
    }
    text += original.text.slice(cursor, start) + replacement;
    cursor = start + raw.length;
  }
  return text + original.text.slice(cursor);
}

/**
 * Use a Tesseract-compatible worker with package-controlled assets only.
 * This adapter does not install the worker, WASM or language models.
 */
export async function createBundledOcrEngine(
  language: OcrLanguage,
  createWorker: CreateWorker,
  pageUrl: string,
  appBase: string,
): Promise<LocalOcrEngine> {
  const page = new URL(pageUrl);
  const base = new URL(appBase, page);
  if (
    !["https:", "http:"].includes(page.protocol) ||
    base.origin !== page.origin ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !base.pathname.endsWith("/")
  ) {
    throw new Error("INVALID_OCR_ASSET_BASE");
  }

  if (!Object.hasOwn(languageModels, language)) throw new Error("INVALID_OCR_LANGUAGE");
  const assets = new URL("ocr/", base);
  const worker = await createWorker([...languageModels[language]], 1, {
    workerPath: new URL("worker.min.js", assets).href,
    corePath: new URL("core", assets).href,
    langPath: new URL("lang", assets).href,
    workerBlobURL: false,
    gzip: true,
  });
  return {
    async recognize(image, requestedLanguage) {
      if (requestedLanguage !== language) throw new Error("OCR_LANGUAGE_MISMATCH");
      const mixed = language === "ara+eng";
      const { data: original } = mixed
        ? await worker.recognize(image, undefined, { text: true, blocks: true })
        : await worker.recognize(image);
      const text = mixed ? await retryMixedLines(image, worker, original) : original.text;
      return { text, confidence: original.confidence };
    },
    async terminate() {
      await worker.terminate();
    },
  };
}
