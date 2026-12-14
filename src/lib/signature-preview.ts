import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

/** Browser-only import: Vite emits the matching PDF.js worker in production too. */
export async function renderSigningPage(
  bytes: Uint8Array,
  index: number,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
) {
  const pdfjs = await import("pdfjs-dist");
  if (signal.aborted) return;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const loading = pdfjs.getDocument({ data: bytes.slice() });
  // Destroying the loading task also terminates its document, pages and worker.
  const abort = () => {
    void loading.destroy().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const doc = await loading.promise;
    if (signal.aborted) return;
    const page = await doc.getPage(index + 1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({
      scale: Math.min(760 / base.width, 920 / base.height, 1.5),
    });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("PREVIEW_FAILED");
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    page.cleanup();
  } finally {
    signal.removeEventListener("abort", abort);
    await loading.destroy();
  }
}

/** Scan the first 20 pages sequentially, retaining only one canvas at a time. */
export async function readInvoicePdfQr(bytes: Uint8Array) {
  const [pdfjs, { default: readQr }, { decodeZatcaTlvBase64 }] = await Promise.all([
    import("pdfjs-dist"),
    import("jsqr"),
    import("./zatca"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const loading = pdfjs.getDocument({ data: bytes });
  const canvas = document.createElement("canvas");
  try {
    const doc = await loading.promise;
    for (let index = 1; index <= Math.min(doc.numPages, 20); index++) {
      const page = await doc.getPage(index);
      try {
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: Math.min(2400 / Math.max(base.width, base.height), 4),
        });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw new Error("QR_CANVAS_UNAVAILABLE");
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const result = readQr(frame.data, frame.width, frame.height);
        if (result && decodeZatcaTlvBase64(result.data)) return result.data;
      } finally {
        page.cleanup();
        canvas.width = canvas.height = 0;
      }
    }
    return null;
  } finally {
    await loading.destroy();
  }
}
