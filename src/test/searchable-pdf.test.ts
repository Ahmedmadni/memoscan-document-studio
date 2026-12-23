import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { alignReviewedWords, attachReviewedText } from "../lib/searchable-pdf";
import type { OcrGeometry } from "../lib/ocr";
const box1 = { x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.2 };
const box2 = { x0: 0.5, y0: 0.1, x1: 0.8, y1: 0.2 };
const geometry: OcrGeometry = {
  sourceText: "Total 24.75",
  words: [
    { text: "Total", confidence: 90, line: 0, box: box1 },
    { text: "24.75", confidence: 20, line: 0, box: box2 },
  ],
};
describe("reviewed PDF layer", () => {
  it("preserves the exact user-corrected Arabic-Indic glyphs and real word positions", () => {
    expect(alignReviewedWords(geometry, "Total ٢٤٫٧٥")).toEqual([
      { text: "Total", box: box1, line: 0 },
      { text: "٢٤٫٧٥", box: box2, line: 0 },
    ]);
    expect(alignReviewedWords(geometry, "Total ١٬٢٣٤٫٥٠")?.[1]?.text).toBe("١٬٢٣٤٫٥٠");
  });
  it("refuses invented, missing, split or ambiguous positions", () => {
    expect(alignReviewedWords(undefined, "Total ٢٤٫٧٥")).toBeNull();
    expect(alignReviewedWords(geometry, "Total")).toBeNull();
    expect(alignReviewedWords(geometry, "Total ٢٤ ٫٧٥")).toBeNull();
    expect(
      alignReviewedWords({ ...geometry, sourceText: "Total other" }, "Total ٢٤٫٧٥"),
    ).toBeNull();
    expect(
      alignReviewedWords(
        {
          ...geometry,
          words: [...geometry.words, { ...geometry.words[0]!, box: { ...box1, x0: -1 } }],
        },
        "Total ٢٤٫٧٥",
      ),
    ).toBeNull();
  });
  it("maps reversed OCR word order only when source words match", () => {
    const reversed = {
      sourceText: "فاتورة 0",
      words: [
        { text: "0", confidence: 10, line: 0, box: box1 },
        { text: "فاتورة", confidence: 80, line: 0, box: box2 },
      ],
    };
    expect(alignReviewedWords(reversed, "فاتورة ٢٤٫٧٥")).toEqual([
      { text: "فاتورة", box: box2, line: 0 },
      { text: "٢٤٫٧٥", box: box1, line: 0 },
    ]);
  });
  it("does not silently normalize a combined ambiguous Arabic-digits token or bidi controls", () => {
    expect(alignReviewedWords(geometry, "Total مبلغ٢٤٫٧٥")).toBeNull();
    expect(alignReviewedWords(geometry, "Total \u202E٢٤٫٧٥")).toBeNull();
  });
  it("retains the two-page geometry and refuses partial text-layer export", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([400, 600]);
    pdf.addPage([600, 400]);
    const original = await pdf.save();
    const words = alignReviewedWords(geometry, "Total ٢٤٫٧٥")!;
    const layer = { words, image: { x: 0, y: 0, width: 400, height: 600 } };
    await expect(attachReviewedText(original, [layer])).rejects.toThrow("OCR_LAYER_PAGE_MISMATCH");
    const output = await attachReviewedText(original, [
      layer,
      { words, image: { x: 0, y: 0, width: 600, height: 400 } },
    ]);
    const parsed = await PDFDocument.load(output);
    expect(parsed.getPages().map((p) => p.getSize())).toEqual([
      { width: 400, height: 600 },
      { width: 600, height: 400 },
    ]);
  });
});
