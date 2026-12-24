import { loadImageCanvas } from "./imaging";

export type OcrLanguage = "ara" | "eng" | "ara+eng";
export interface OcrGeometryWord {
  text: string;
  confidence: number;
  /** Zero-based line index in the engine's traversal order. */
  line: number;
  /** Coordinates in the recognized image, normalized to [0, 1]. */
  box: { x0: number; y0: number; x1: number; y1: number };
}

export interface OcrGeometry {
  /** Exact raw first pass; may differ from final text after a line retry. */
  sourceText: string;
  words: OcrGeometryWord[];
}

export interface OcrResult {
  text: string;
  confidence: number;
  geometry?: OcrGeometry;
}
export interface LocalOcrEngine {
  recognize(image: HTMLCanvasElement, language: OcrLanguage): Promise<OcrResult>;
  terminate(): Promise<void>;
}

/** Cancel waiting even if a worker does not settle its pending recognition promise. */
function abortable<T>(
  pending: Promise<T>,
  signal?: AbortSignal,
  releaseLate?: (value: T) => void | Promise<void>,
): Promise<T> {
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    let cancelled = false;
    const onAbort = () => {
      cancelled = true;
      signal.removeEventListener("abort", onAbort);
      reject(signal.reason);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    void pending.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (cancelled) {
          // A cancelled decoder or worker factory may still complete later.
          if (releaseLate) {
            void Promise.resolve()
              .then(() => releaseLate(value))
              .catch(() => {});
          }
        } else resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        if (!cancelled) reject(error);
      },
    );
  });
}

function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.width = canvas.height = 0;
}

/** The engine must run locally; callers supply a browser-only worker adapter. */
export async function recognizeDocument(
  file: Blob,
  language: OcrLanguage,
  createEngine: () => Promise<LocalOcrEngine>,
  signal?: AbortSignal,
): Promise<OcrResult> {
  signal?.throwIfAborted();
  let canvas: HTMLCanvasElement | undefined;
  let engine: LocalOcrEngine | undefined;
  let outcome: { ok: true; result: OcrResult } | { ok: false; error: unknown };
  try {
    canvas = await abortable(loadImageCanvas(file, 2400), signal, releaseCanvas);
    signal?.throwIfAborted();
    engine = await abortable(createEngine(), signal, (lateEngine) => lateEngine.terminate());
    signal?.throwIfAborted();
    const result = await abortable(engine.recognize(canvas, language), signal);
    signal?.throwIfAborted();
    outcome = { ok: true, result };
  } catch (error) {
    outcome = { ok: false, error };
  }
  if (canvas) releaseCanvas(canvas);
  if (engine) {
    const current = engine;
    const closing = Promise.resolve().then(() => current.terminate());
    try {
      await abortable(closing, signal);
    } catch (error) {
      // Preserve the original recognition/cancellation error if teardown also fails.
      if (outcome.ok) throw error;
    }
  }
  if (!outcome.ok) throw outcome.error;
  return outcome.result;
}
