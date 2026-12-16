import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadImageCanvas } from "../lib/imaging";
import { recognizeDocument, type LocalOcrEngine, type OcrResult } from "../lib/ocr";

vi.mock("../lib/imaging", () => ({ loadImageCanvas: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function image() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 100;
  return canvas;
}

function engine() {
  return {
    recognize: vi.fn(async () => ({ text: "نص document", confidence: 90 })),
    terminate: vi.fn(async () => {}),
  };
}

const load = vi.mocked(loadImageCanvas);
const file = new Blob(["image"]);

beforeEach(() => {
  load.mockReset();
});

describe("local OCR lifecycle", () => {
  it("returns text and confidence and releases the canvas and engine once", async () => {
    const canvas = image();
    load.mockResolvedValue(canvas);
    const worker = engine();
    await expect(recognizeDocument(file, "ara+eng", async () => worker)).resolves.toEqual({
      text: "نص document",
      confidence: 90,
    });
    expect(load).toHaveBeenCalledWith(file, 2400);
    expect(worker.recognize).toHaveBeenCalledWith(canvas, "ara+eng");
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
  });

  it("rejects a pre-aborted request without decoding or starting a worker", async () => {
    const controller = new AbortController();
    controller.abort();
    const create = vi.fn(async () => engine());
    await expect(recognizeDocument(file, "eng", create, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(load).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("releases a canvas that finishes decoding after cancellation", async () => {
    const pending = deferred<HTMLCanvasElement>();
    load.mockReturnValue(pending.promise);
    const controller = new AbortController();
    const create = vi.fn(async () => engine());
    const result = recognizeDocument(file, "eng", create, controller.signal);
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    const canvas = image();
    pending.resolve(canvas);
    await vi.waitFor(() => expect(canvas.width).toBe(0));
    expect(create).not.toHaveBeenCalled();
  });

  it("terminates a worker that finishes initialization after cancellation", async () => {
    const canvas = image();
    load.mockResolvedValue(canvas);
    const pending = deferred<LocalOcrEngine>();
    const create = vi.fn(() => pending.promise);
    const controller = new AbortController();
    const result = recognizeDocument(file, "ara", create, controller.signal);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    const worker = engine();
    pending.resolve(worker);
    await vi.waitFor(() => expect(worker.terminate).toHaveBeenCalledOnce());
    expect(worker.recognize).not.toHaveBeenCalled();
    expect(canvas.width).toBe(0);
  });

  it("cancels even when recognition and termination never settle", async () => {
    const canvas = image();
    load.mockResolvedValue(canvas);
    const worker = engine();
    worker.recognize.mockReturnValue(new Promise<OcrResult>(() => {}));
    worker.terminate.mockReturnValue(new Promise<void>(() => {}));
    const controller = new AbortController();
    const result = recognizeDocument(file, "ara", async () => worker, controller.signal);
    await vi.waitFor(() => expect(worker.recognize).toHaveBeenCalledOnce());
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(canvas.width).toBe(0);
  });

  it("preserves the recognition failure and still attempts cleanup if termination fails", async () => {
    const canvas = image();
    load.mockResolvedValue(canvas);
    const worker = engine();
    const error = new Error("recognition failed");
    worker.recognize.mockRejectedValue(error);
    worker.terminate.mockRejectedValue(new Error("cleanup failed"));
    await expect(recognizeDocument(file, "eng", async () => worker)).rejects.toBe(error);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(canvas.width).toBe(0);
  });
});
