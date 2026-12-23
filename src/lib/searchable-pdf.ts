import { PDFDocument, PDFName } from "pdf-lib";
import type { OcrGeometry, OcrGeometryWord } from "./ocr";

export type ReviewedPdfWord = { text: string; box: OcrGeometryWord["box"]; line: number };

const cleanDirectionMarks = (value: string) => value.replace(/[\u061C\u200E\u200F]/gu, "");
const tokens = (value: string) => cleanDirectionMarks(value).trim().split(/\s+/u).filter(Boolean);
const lines = (value: string) =>
  value
    .split(/\r?\n/u)
    .map(tokens)
    .filter((line) => line.length);
const arabic = (value: string) =>
  Array.from(value).some((ch) => /\p{Script=Arabic}/u.test(ch) && /\p{L}/u.test(ch));
const safeToken = (value: string) =>
  value.length > 0 &&
  value.length <= 100 &&
  !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value) &&
  !(arabic(value) && /[\p{Nd}\p{Script=Latin}]/u.test(value));

function validBox(box: ReviewedPdfWord["box"]) {
  return (
    Object.values(box).every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
    box.x1 > box.x0 &&
    box.y1 > box.y0
  );
}

/**
 * Keep geometry from the actual OCR source, not invented coordinates.
 * An edit may replace a word, but not add, remove, reorder or split words.
 * The caller must show the positional preview and obtain explicit confirmation.
 */
export function alignReviewedWords(
  geometry: OcrGeometry | undefined,
  reviewed: string,
): ReviewedPdfWord[] | null {
  if (!geometry || geometry.words.length === 0 || geometry.words.length > 5000) return null;
  const sourceLines = lines(geometry.sourceText);
  const editedLines = lines(reviewed);
  const groups = new Map<number, OcrGeometryWord[]>();
  for (const word of geometry.words) {
    if (!validBox(word.box) || !Number.isInteger(word.line) || word.line < 0) return null;
    const group = groups.get(word.line) ?? [];
    group.push(word);
    groups.set(word.line, group);
  }
  const rows = [...groups.entries()].sort(([a], [b]) => a - b);
  if (rows.length !== sourceLines.length || rows.length !== editedLines.length) return null;
  const out: ReviewedPdfWord[] = [];
  for (let row = 0; row < rows.length; row++) {
    const [line, raw] = rows[row]!;
    const original = sourceLines[row]!;
    const edited = editedLines[row]!;
    if (raw.length !== original.length || raw.length !== edited.length || !edited.every(safeToken))
      return null;
    // Tesseract may return words in physical rather than logical order for RTL.
    // Only map a source string when its token sequence establishes the positions.
    const ordered = raw.every((w, i) => cleanDirectionMarks(w.text).trim() === original[i])
      ? raw
      : [...raw].reverse().every((w, i) => cleanDirectionMarks(w.text).trim() === original[i])
        ? [...raw].reverse()
        : null;
    if (!ordered) return null;
    for (let i = 0; i < ordered.length; i++) {
      out.push({ text: edited[i]!, box: { ...ordered[i]!.box }, line });
    }
  }
  return out;
}

const hex = (s: string) =>
  Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16).padStart(4, "0"))
    .join("")
    .toUpperCase();
const glyphCode = (i: number) => (i + 1).toString(16).padStart(2, "0").toUpperCase();

// PDF.js and PDFium reorder Arabic Unicode in a glyph's visual sequence.
// ActualText gives readers that support it the exact reviewed logical string.
// Map a whole token to one invisible glyph: no splitting decimal separators
// or letting bidi reordering reverse the digits. No font download is required.
function visualToken(s: string) {
  return arabic(s)
    ? [...new Intl.Segmenter("ar", { granularity: "grapheme" }).segment(s)]
        .map((part) => part.segment)
        .reverse()
        .join("")
    : s;
}

export type TextPage = {
  words: readonly ReviewedPdfWord[];
  /** Exact rectangle in PDF points with origin at lower left. */
  image: { x: number; y: number; width: number; height: number };
};

/** Add an invisible, selectable word layer without rasterizing/replacing the image. */
export async function attachReviewedText(imagePdf: Uint8Array, layers: readonly TextPage[]) {
  const pdf = await PDFDocument.load(imagePdf);
  const pages = pdf.getPages();
  if (pages.length !== layers.length) throw new Error("OCR_LAYER_PAGE_MISMATCH");
  const ctx = pdf.context;
  // An empty Type3 glyph with positive advance & bounding box. ActualText
  // alone with a zero-width glyph broke real selection in earlier trials.
  const charProc = ctx.register(ctx.flateStream("1000 0 0 -200 1000 800 d1\n"));
  const n = (value: number) => Number(value.toFixed(5));
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]!;
    const { image, words } = layers[i]!;
    if (
      !words.length ||
      words.length > 5000 ||
      !words.every((w) => validBox(w.box) && safeToken(w.text))
    )
      throw new Error("OCR_LAYER_UNSAFE");
    if (
      ![image.x, image.y, image.width, image.height].every(Number.isFinite) ||
      image.width <= 0 ||
      image.height <= 0
    )
      throw new Error("OCR_LAYER_UNSAFE");
    // A PDF font encoding is one byte; chunk by 200 unique whole-token codes.
    const content: string[] = [];
    // Physical order within each line lets readers perform their bidi analysis
    // without reversing the numeric glyphs or inventing their positions.
    const sorted = [...words].sort((a, b) => a.line - b.line || a.box.x0 - b.box.x0);
    for (let start = 0; start < sorted.length; start += 200) {
      const batch = sorted.slice(start, start + 200);
      const chars = batch.map((_, j) => "g" + (j + 1));
      const cmaps = batch.map((word, j) => `<${glyphCode(j)}> <${hex(visualToken(word.text))}>`);
      // bfchar blocks may contain at most 100 entries per the PDF spec.
      const map = [
        "/CIDInit /ProcSet findresource begin",
        "12 dict begin",
        "begincmap",
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
        "/CMapName /WaraqahReviewed def",
        "/CMapType 2 def",
        "1 begincodespacerange",
        "<00> <FF>",
        "endcodespacerange",
      ];
      for (let k = 0; k < cmaps.length; k += 100) {
        const block = cmaps.slice(k, k + 100);
        map.push(`${block.length} beginbfchar`, ...block, "endbfchar");
      }
      map.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end end");
      const toUnicode = ctx.register(ctx.flateStream(map.join("\n")));
      const font = ctx.register(
        ctx.obj({
          Type: "Font",
          Subtype: "Type3",
          FontBBox: [0, -200, 1000, 800],
          FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
          CharProcs: Object.fromEntries(chars.map((ch) => [ch, charProc])),
          Encoding: { Type: "Encoding", Differences: [1, ...chars.map((ch) => PDFName.of(ch))] },
          FirstChar: 1,
          LastChar: batch.length,
          Widths: batch.map(() => 1000),
          Resources: {},
          ToUnicode: toUnicode,
        }),
      );
      const fontName = page.node.newFontDictionary("WaraqahReviewed", font).decodeText();
      batch.forEach((word, j) => {
        const x = image.x + word.box.x0 * image.width;
        const y = image.y + (1 - word.box.y1) * image.height;
        const h = (word.box.y1 - word.box.y0) * image.height;
        const w = (word.box.x1 - word.box.x0) * image.width;
        content.push(
          `/Span << /ActualText <FEFF${hex(word.text)}> >> BDC\nBT /${fontName} ${n(h)} Tf 3 Tr ${n((100 * w) / h)} Tz 1 0 0 1 ${n(x)} ${n(y + h * 0.2)} Tm <${glyphCode(j)}> Tj ET\nEMC`,
        );
      });
    }
    page.node.addContentStream(ctx.register(ctx.flateStream(content.join("\n"))));
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}
