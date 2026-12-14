import { loadImageCanvas } from "./imaging";

export type OcrLanguage = "ara" | "eng" | "ara+eng";
export interface OcrResult {
  text: string;
  confidence: number;
}
export interface LocalOcrEngine {
  recognize(image: HTMLCanvasElement, language: OcrLanguage): Promise<OcrResult>;
  terminate(): Promise<void>;
}

/** The engine must run locally; callers supply a browser-only worker adapter. */
export async function recognizeDocument(
  file: Blob,
  language: OcrLanguage,
  createEngine: () => Promise<LocalOcrEngine>,
  signal?: AbortSignal,
): Promise<OcrResult> {
  signal?.throwIfAborted();
  const canvas = await loadImageCanvas(file, 2400);
  let engine: LocalOcrEngine | undefined;
  let closing: Promise<void> | undefined;
  const close = () => {
    if (engine) closing ??= engine.terminate();
    return closing;
  };
  const abort = () => {
    void close()?.catch(() => {});
  };
  try {
    signal?.throwIfAborted();
    engine = await createEngine();
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    const result = await engine.recognize(canvas, language);
    signal?.throwIfAborted();
    return result;
  } finally {
    signal?.removeEventListener("abort", abort);
    canvas.width = canvas.height = 0;
    await close();
  }
}
