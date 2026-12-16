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
  let canvas: HTMLCanvasElement | undefined;
  let engine: LocalOcrEngine | undefined;
  let closing: Promise<void> | undefined;
  let failed = false;
  let rejectCancellation: ((reason: unknown) => void) | undefined;
  const cancellation = signal
    ? new Promise<never>((_, reject) => {
        rejectCancellation = reject;
      })
    : undefined;
  const abort = () => rejectCancellation?.(signal?.reason);
  const interruptible = <T>(task: Promise<T>) =>
    cancellation ? Promise.race([task, cancellation]) : task;
  const close = () => {
    const worker = engine;
    if (worker) closing ??= Promise.resolve().then(() => worker.terminate());
    return closing;
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const image = await interruptible(
      loadImageCanvas(file, 2400).then((loaded) => {
        if (signal?.aborted) {
          loaded.width = loaded.height = 0;
          signal.throwIfAborted();
        }
        canvas = loaded;
        return loaded;
      }),
    );
    signal?.throwIfAborted();
    const worker = await interruptible(
      createEngine().then((created) => {
        engine = created;
        if (signal?.aborted) {
          // The caller has already returned; release a worker that finishes starting later.
          void close()?.catch(() => {});
          signal.throwIfAborted();
        }
        return created;
      }),
    );
    signal?.throwIfAborted();
    const result = await interruptible(worker.recognize(image, language));
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (canvas) canvas.width = canvas.height = 0;
    try {
      const cleanup = close();
      if (cleanup) {
        // A worker may never settle its recognition promise after termination.
        // Cancellation must not keep the UI waiting for that promise or cleanup.
        if (signal?.aborted) void cleanup.catch(() => {});
        else await interruptible(cleanup);
      }
    } catch (error) {
      if (!failed) throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
}
