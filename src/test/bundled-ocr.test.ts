import { describe, expect, it, vi } from "vitest";
import { createBundledOcrEngine } from "../lib/bundled-ocr";

const page = "https://localhost/documents";
const result = { text: "فاتورة Invoice", confidence: 96 };
const makeWorker = () => ({
  recognize: vi.fn().mockResolvedValue({ data: result }),
  terminate: vi.fn().mockResolvedValue(undefined),
});

describe("bundled OCR worker", () => {
  it("initializes both models using only pinned paths on the local Android app origin", async () => {
    const worker = makeWorker();
    const create = vi.fn().mockResolvedValue(worker);
    const engine = await createBundledOcrEngine("ara+eng", create, page, "/");
    expect(create).toHaveBeenCalledWith(["ara", "eng"], 1, {
      workerPath: "https://localhost/ocr/worker.min.js",
      corePath: "https://localhost/ocr/core",
      langPath: "https://localhost/ocr/lang",
      workerBlobURL: false,
      gzip: true,
    });
    const image = document.createElement("canvas");
    await expect(engine.recognize(image, "ara+eng")).resolves.toEqual(result);
    expect(worker.recognize).toHaveBeenCalledWith(image);
    await engine.terminate();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it("retries low-confidence mixed lines locally without stripping either script", async () => {
    const original = { text: "Invoice 12345\ndust yd فاتورة", confidence: 70 };
    const better = { text: "Invoice 12345\nفاتورة ضريبية", confidence: 93 };
    const worker = makeWorker();
    worker.recognize
      .mockResolvedValueOnce({ data: original })
      .mockResolvedValueOnce({ data: better });
    const engine = await createBundledOcrEngine(
      "ara+eng",
      vi.fn().mockResolvedValue(worker),
      page,
      "/",
    );
    const image = document.createElement("canvas");
    await expect(engine.recognize(image, "ara+eng")).resolves.toEqual(better);
    expect(worker.recognize.mock.calls).toEqual([[image], [image, { tessedit_pageseg_mode: "3" }]]);
  });

  it.each([
    ["changed number", "Invoice 12354 فاتورة", 97],
    ["Arabic missing", "Invoice 12345", 97],
    ["Latin missing", "رقم 12345 فاتورة", 97],
    ["confidence gain too small", "Invoice 12345 فاتورة ضريبية", 77],
  ])("keeps the first pass when the fallback has %s", async (_scenario, text, confidence) => {
    const original = { text: "Invoice 12345 dust yd فاتورة", confidence: 70 };
    const worker = makeWorker();
    worker.recognize
      .mockResolvedValueOnce({ data: original })
      .mockResolvedValueOnce({ data: { text, confidence } });
    const engine = await createBundledOcrEngine(
      "ara+eng",
      vi.fn().mockResolvedValue(worker),
      page,
      "/",
    );
    await expect(engine.recognize(document.createElement("canvas"), "ara+eng")).resolves.toEqual(
      original,
    );
  });

  it("preserves a usable first pass if the segmentation retry fails", async () => {
    const original = { text: "Invoice 12345 فاتورة", confidence: 70 };
    const worker = makeWorker();
    worker.recognize
      .mockResolvedValueOnce({ data: original })
      .mockRejectedValueOnce(new Error("retry"));
    const engine = await createBundledOcrEngine(
      "ara+eng",
      vi.fn().mockResolvedValue(worker),
      page,
      "/",
    );
    await expect(engine.recognize(document.createElement("canvas"), "ara+eng")).resolves.toEqual(
      original,
    );
  });

  it("preserves a same-origin web deployment subdirectory", async () => {
    const create = vi.fn().mockResolvedValue(makeWorker());
    const engine = await createBundledOcrEngine("ara", create, page, "/waraqah/");
    expect(create).toHaveBeenCalledWith(
      ["ara"],
      1,
      expect.objectContaining({ langPath: "https://localhost/waraqah/ocr/lang" }),
    );
    await expect(engine.recognize(document.createElement("canvas"), "eng")).rejects.toThrow(
      "OCR_LANGUAGE_MISMATCH",
    );
  });

  it.each(["https://cdn.example/", "//cdn.example/", "data:text/plain,assets", "/app?q=1", "/app"])(
    "rejects unsafe or ambiguous asset base %s before constructing a worker",
    async (base) => {
      const create = vi.fn();
      await expect(createBundledOcrEngine("eng", create, page, base)).rejects.toThrow(
        "INVALID_OCR_ASSET_BASE",
      );
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("propagates missing bundled asset errors without attempting a fallback", async () => {
    const create = vi.fn().mockRejectedValue(new Error("BUNDLED_MODEL_MISSING"));
    await expect(createBundledOcrEngine("eng", create, page, "/")).rejects.toThrow(
      "BUNDLED_MODEL_MISSING",
    );
    expect(create).toHaveBeenCalledOnce();
  });
});
