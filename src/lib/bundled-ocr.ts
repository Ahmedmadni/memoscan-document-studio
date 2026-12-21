import type { LocalOcrEngine, OcrLanguage, OcrResult } from "./ocr";

interface WorkerAssets {
  workerPath: string;
  corePath: string;
  langPath: string;
  workerBlobURL: false;
  gzip: true;
}

interface BundledWorker {
  recognize(
    image: HTMLCanvasElement,
    options?: { tessedit_pageseg_mode: "3" },
  ): Promise<{ data: OcrResult }>;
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

// Automatic page segmentation (PSM 3) can separate distant lines instead of
// treating the whole image as one block. Retain the original transcription
// unless this local second pass is substantially more confident.
const MIXED_RETRY_BELOW = 85;
const MIXED_MIN_GAIN = 8;
const arabicLetter = /(?=\p{Script=Arabic})\p{Letter}/u;
const latinLetter = /(?=\p{Script=Latin})\p{Letter}/u;
const digitGroups = (text: string) => (text.match(/[0-9٠-٩۰-۹]+/g) ?? []).sort().join(" ");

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
      const { data: original } = await worker.recognize(image);
      if (language === "ara+eng" && original.confidence < MIXED_RETRY_BELOW) {
        // Never filter out one script, and don't silently replace a number or
        // reference ID on the strength of text confidence alone.
        try {
          const { data: alternative } = await worker.recognize(image, {
            tessedit_pageseg_mode: "3",
          });
          if (
            alternative.confidence >= original.confidence + MIXED_MIN_GAIN &&
            arabicLetter.test(alternative.text) &&
            latinLetter.test(alternative.text) &&
            digitGroups(alternative.text) === digitGroups(original.text)
          ) {
            return { text: alternative.text, confidence: alternative.confidence };
          }
        } catch {
          // A fallback failure cannot invalidate the recognized first pass.
          // The outer OCR lifecycle still owns cancellation and worker teardown.
        }
      }
      return { text: original.text, confidence: original.confidence };
    },
    async terminate() {
      await worker.terminate();
    },
  };
}
