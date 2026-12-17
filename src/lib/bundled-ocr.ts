import type { LocalOcrEngine, OcrLanguage, OcrResult } from "./ocr";

interface WorkerAssets {
  workerPath: string;
  corePath: string;
  langPath: string;
  workerBlobURL: false;
  gzip: true;
}

interface BundledWorker {
  recognize(image: HTMLCanvasElement): Promise<{ data: OcrResult }>;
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
      const { data } = await worker.recognize(image);
      return { text: data.text, confidence: data.confidence };
    },
    async terminate() {
      await worker.terminate();
    },
  };
}
