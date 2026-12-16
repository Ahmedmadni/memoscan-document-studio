import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadImageCanvas } from "../lib/imaging";
import { recognizeDocument, type LocalOcrEngine, type OcrResult } from "../lib/ocr";

vi.mock("../lib/imaging", () => ({ loadImageCanvas: vi.fn() }));

const image = new Blob(["fake image"]);
const result: OcrResult = { text: "فاتورة invoice", confidence: 90 };
const canvas = () => ({ width: 120, height: 160 }) as HTMLCanvasElement;
const worker = () => ({
  recognize: vi.fn<LocalOcrEngine["recognize"]>().mockResolvedValue(result),
  terminate: vi.fn<LocalOcrEngine["terminate"]>().mockResolvedValue(undefined),
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => vi.mocked(loadImageCanvas).mockReset());

describe("local OCR worker lifecycle", () => {
  it("returns local recognition and releases the working canvas and worker", async () => {
    const source = canvas();
    const engine = worker();
    vi.mocked(loadImageCanvas).mockResolvedValue(source);
    expect(await recognizeDocument(image, "ara+eng", async () => engine)).toEqual(result);
    expect(loadImageCanvas).toHaveBeenCalledWith(image, 2400);
    expect(engine.recognize).toHaveBeenCalledWith(source, "ara+eng");
    expect(engine.terminate).toHaveBeenCalledTimes(1);
    expect(source.width).toBe(0);
    expect(source.height).toBe(0);
  });

  it("does not start a cancelled operation", async () => {
    const controller = new AbortController();
    controller.abort();
    const createEngine = vi.fn(async () => worker());
    await expect(
      recognizeDocument(image, "ara", createEngine, controller.signal),
    ).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(loadImageCanvas).not.toHaveBeenCalled();
    expect(createEngine).not.toHaveBeenCalled();
  });

  it("releases a canvas that finishes decoding after cancellation", async () => {
    const decoded = deferred<HTMLCanvasElement>();
    vi.mocked(loadImageCanvas).mockReturnValue(decoded.promise);
    const controller = new AbortController();
    const createEngine = vi.fn(async () => worker());
    const task = recognizeDocument(image, "ara", createEngine, controller.signal);
    controller.abort();
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    const source = canvas();
    decoded.resolve(source);
    await vi.waitFor(() => expect(source.width).toBe(0));
    expect(createEngine).not.toHaveBeenCalled();
  });

  it("terminates the worker if creation finishes after cancelling", async () => {
    const source = canvas();
    const created = deferred<LocalOcrEngine>();
    const createEngine = vi.fn(() => created.promise);
    vi.mocked(loadImageCanvas).mockResolvedValue(source);
    const controller = new AbortController();
    const task = recognizeDocument(image, "eng", createEngine, controller.signal);
    await vi.waitFor(() => expect(createEngine).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    const engine = worker();
    created.resolve(engine);
    await vi.waitFor(() => expect(engine.terminate).toHaveBeenCalledTimes(1));
    expect(engine.recognize).not.toHaveBeenCalled();
    expect(source.width).toBe(0);
  });

  it("cancels even when both recognition and termination fail to settle", async () => {
    const source = canvas();
    const engine = worker();
    engine.recognize.mockReturnValue(new Promise(() => {}));
    engine.terminate.mockReturnValue(new Promise(() => {}));
    vi.mocked(loadImageCanvas).mockResolvedValue(source);
    const controller = new AbortController();
    const task = recognizeDocument(image, "ara+eng", async () => engine, controller.signal);
    await vi.waitFor(() => expect(engine.recognize).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.terminate).toHaveBeenCalledTimes(1);
    expect(source.width).toBe(0);
  });

  it("preserves the recognition error if cleanup also fails", async () => {
    const source = canvas();
    const engine = worker();
    engine.recognize.mockRejectedValue(new Error("recognition failed"));
    engine.terminate.mockRejectedValue(new Error("teardown failed"));
    vi.mocked(loadImageCanvas).mockResolvedValue(source);
    await expect(recognizeDocument(image, "eng", async () => engine)).rejects.toThrow(
      "recognition failed",
    );
    expect(engine.terminate).toHaveBeenCalledTimes(1);
    expect(source.width).toBe(0);
  });
});
