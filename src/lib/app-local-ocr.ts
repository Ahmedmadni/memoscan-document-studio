import { createBundledOcrEngine } from "./bundled-ocr";
import { recognizeDocument, type OcrLanguage } from "./ocr";

type WorkerCreator = Parameters<typeof createBundledOcrEngine>[1];
type LocalClient = {
  createWorker(
    languages: Parameters<WorkerCreator>[0],
    mode: Parameters<WorkerCreator>[1],
    assets: Omit<Parameters<WorkerCreator>[2], "gzip"> & { gzip: boolean },
  ): ReturnType<WorkerCreator>;
};

export const LOCAL_OCR_REVIEW = import.meta.env["VITE_WARAQAH_LOCAL_OCR"] === "1";
export const OCR_ASSETS_UNAVAILABLE = "OCR_ASSETS_UNAVAILABLE";
let localClient: Promise<LocalClient> | undefined;

function clientFromDirectory(directory: URL) {
  if (localClient) return localClient;
  localClient = (async () => {
    const stampUrl = new URL("review-manifest.json", directory);
    const response = await fetch(stampUrl, { redirect: "error", credentials: "same-origin" });
    if (!response.ok) throw new Error(OCR_ASSETS_UNAVAILABLE);
    const stamp: unknown = await response.json();
    if (
      !stamp ||
      typeof stamp !== "object" ||
      !("schema" in stamp) ||
      stamp.schema !== 1 ||
      !("modelFormat" in stamp) ||
      stamp.modelFormat !== "raw" ||
      !("clientIntegrity" in stamp) ||
      typeof stamp.clientIntegrity !== "string" ||
      !/^sha256-[A-Za-z0-9+/]{43}=$/.test(stamp.clientIntegrity)
    ) {
      throw new Error(OCR_ASSETS_UNAVAILABLE);
    }
    const client = document.createElement("script");
    client.src = new URL("tesseract.min.js", directory).href;
    client.integrity = stamp.clientIntegrity;
    await new Promise<void>((resolve, reject) => {
      client.onload = () => resolve();
      client.onerror = () => reject(new Error(OCR_ASSETS_UNAVAILABLE));
      document.head.append(client);
    }).finally(() => client.remove());
    const api = (window as typeof window & { Tesseract?: LocalClient }).Tesseract;
    if (!api?.createWorker) throw new Error(OCR_ASSETS_UNAVAILABLE);
    return api;
  })().catch(() => {
    localClient = undefined;
    throw new Error(OCR_ASSETS_UNAVAILABLE);
  });
  return localClient;
}

export async function recognizeAppPage(image: Blob, language: OcrLanguage, signal: AbortSignal) {
  if (!LOCAL_OCR_REVIEW) throw new Error(OCR_ASSETS_UNAVAILABLE);
  const application = new URL(import.meta.env.BASE_URL ?? "/", location.href);
  if (application.origin !== location.origin) throw new Error(OCR_ASSETS_UNAVAILABLE);
  return recognizeDocument(
    image,
    language,
    async () => {
      const client = await clientFromDirectory(new URL("ocr/", application));
      signal.throwIfAborted();
      return createBundledOcrEngine(
        language,
        (languages, mode, assets) =>
          client.createWorker(languages, mode, { ...assets, gzip: false }),
        location.href,
        application.href,
      );
    },
    signal,
  );
}
