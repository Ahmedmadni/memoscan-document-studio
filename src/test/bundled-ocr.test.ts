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
    expect(worker.recognize).toHaveBeenCalledWith(image, undefined, { text: true, blocks: true });
    await engine.terminate();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  const weakLine = {
    text: "dust yd فاتورة",
    confidence: 29,
    bbox: { x0: 20, y0: 70, x1: 170, y1: 110 },
    words: [
      { text: "فاتورة", confidence: 91 },
      { text: "dust", confidence: 0 },
    ],
  };
  const goodLine = {
    text: "Invoice 12345",
    confidence: 96,
    bbox: { x0: 20, y0: 20, x1: 180, y1: 45 },
    words: [
      { text: "Invoice", confidence: 96 },
      { text: "12345", confidence: 96 },
    ],
  };
  function mixedPage(lowLine = weakLine) {
    return {
      text: [goodLine.text, lowLine.text, ""].join("\n"),
      confidence: 56,
      blocks: [{ paragraphs: [{ lines: [goodLine, lowLine] }] }],
    };
  }

  it("re-recognizes only the weak line instead of filtering either language", async () => {
    const original = mixedPage();
    const better = { text: "فاتورة ضريبية\n", confidence: 90 };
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
    await expect(engine.recognize(image, "ara+eng")).resolves.toEqual({
      text: "Invoice 12345\nفاتورة ضريبية\n",
      confidence: 56,
    });
    expect(worker.recognize.mock.calls).toEqual([
      [image, undefined, { text: true, blocks: true }],
      [
        image,
        { tessedit_pageseg_mode: "7", rectangle: { left: 16, top: 66, width: 158, height: 48 } },
      ],
    ]);
  });

  it.each([
    ["changed decimal", "فاتورة AB-2049 15.80", 97],
    ["valid Latin code missing", "فاتورة 15.50", 97],
    ["matching Arabic word missing", "AB-2049 15.50 تقرير", 97],
    ["confidence gain too small", "فاتورة AB-2049 15.50", 39],
  ])("keeps the first pass when the line retry has %s", async (_scenario, text, confidence) => {
    const original = mixedPage({
      ...weakLine,
      text: "dust فاتورة AB-2049 15.50",
      words: [...weakLine.words, { text: "AB-2049", confidence: 87 }],
    });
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
    await expect(engine.recognize(document.createElement("canvas"), "ara+eng")).resolves.toEqual({
      text: original.text,
      confidence: original.confidence,
    });
  });

  it("preserves a usable first pass if the targeted retry fails", async () => {
    const original = mixedPage();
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
    await expect(engine.recognize(document.createElement("canvas"), "ara+eng")).resolves.toEqual({
      text: original.text,
      confidence: original.confidence,
    });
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
