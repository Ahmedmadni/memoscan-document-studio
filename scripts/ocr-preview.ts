import { createBundledOcrEngine } from "../src/lib/bundled-ocr";
import { recognizeDocument, type OcrLanguage } from "../src/lib/ocr";

declare const __OCR_RAW_MODELS__: boolean;

type AdapterCreator = Parameters<typeof createBundledOcrEngine>[1];
type Creator = (
  languages: Parameters<AdapterCreator>[0],
  mode: Parameters<AdapterCreator>[1],
  assets: Omit<Parameters<AdapterCreator>[2], "gzip"> & { gzip: boolean },
) => ReturnType<AdapterCreator>;
const select = document.querySelector<HTMLSelectElement>("#language")!;
const input = document.querySelector<HTMLInputElement>("#image")!;
const start = document.querySelector<HTMLButtonElement>("#recognize")!;
const cancel = document.querySelector<HTMLButtonElement>("#cancel")!;
const status = document.querySelector("#status")!;
const output = document.querySelector("#output")!;
let active: AbortController | undefined;

cancel.onclick = () => active?.abort();
start.onclick = async () => {
  const file = input.files?.[0];
  if (active || !file) return;
  const language = select.value as OcrLanguage;
  const controller = new AbortController();
  active = controller;
  start.disabled = true;
  cancel.disabled = false;
  output.textContent = "";
  status.textContent = "Recognizing locally…";
  const timeout = window.setTimeout(() => controller.abort(), 45_000);
  try {
    const tesseract = (globalThis as typeof globalThis & { Tesseract?: { createWorker: Creator } })
      .Tesseract;
    if (!tesseract) throw new Error("Missing bundled Tesseract browser client");
    const appBase = new URL("./", location.href).href;
    const result = await recognizeDocument(
      file,
      language,
      () =>
        createBundledOcrEngine(
          language,
          (languages, mode, assets) =>
            tesseract.createWorker(languages, mode, {
              ...assets,
              gzip: !__OCR_RAW_MODELS__,
            }),
          location.href,
          appBase,
        ),
      controller.signal,
    );
    output.textContent = result.text;
    status.textContent = "Done";
  } catch {
    status.textContent = controller.signal.aborted
      ? "Cancelled or timed out"
      : "Recognition failed";
  } finally {
    clearTimeout(timeout);
    active = undefined;
    start.disabled = false;
    cancel.disabled = true;
  }
};
