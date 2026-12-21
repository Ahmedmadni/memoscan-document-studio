import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSettings, processPage, type FilterMode } from "@/lib/imaging";

const WIDTH = 80;
const HEIGHT = 60;

function rgba(width: number, height: number) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) } as ImageData;
}

function receipt() {
  const c = document.createElement("canvas");
  c.width = WIDTH;
  c.height = HEIGHT;
  const pixels = rgba(WIDTH, HEIGHT);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const value = x < 35 ? 133 : 240;
      const edgeInk = x < 5 && y >= 26 && y <= 34;
      const printedStamp = x > 52 && x < 62 && y > 21 && y < 35;
      const color = edgeInk
        ? [12, 12, 12, 255]
        : printedStamp
          ? [175, 30, 52, 255]
          : [value, value, value, 255];
      pixels.data.set(color, (y * WIDTH + x) * 4);
    }
  }
  c.getContext("2d")!.putImageData(pixels, 0, 0);
  return c;
}

function pixel(c: HTMLCanvasElement, x: number, y: number) {
  return Array.from(
    c
      .getContext("2d")!
      .getImageData(0, 0, c.width, c.height)
      .data.slice(4 * (y * c.width + x), 4 * (y * c.width + x + 1)),
  );
}

describe("non-destructive page rendering", () => {
  // A memory-backed canvas adapter exercises real perspective and filter code
  // in jsdom, without changing or stubbing image processing itself.
  beforeEach(() => {
    const buffers = new WeakMap<HTMLCanvasElement, ImageData>();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      return {
        createImageData: rgba,
        putImageData: (data: ImageData) => {
          buffers.set(this, { ...data, data: new Uint8ClampedArray(data.data) });
        },
        getImageData: (_x: number, _y: number, w: number, h: number) => {
          const data = buffers.get(this);
          return data ? { ...data, data: new Uint8ClampedArray(data.data) } : rgba(w, h);
        },
      } as unknown as CanvasRenderingContext2D;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("keeps a border-touching receipt mark in Original and never mutates the source", () => {
    const source = receipt();
    const initial = source.getContext("2d")!.getImageData(0, 0, WIDTH, HEIGHT).data;
    const out = processPage(source, { ...defaultSettings(), filter: "original", sharpen: 0 });
    expect(pixel(out, 2, 30)).toEqual([12, 12, 12, 255]);
    expect(pixel(out, 57, 27)).toEqual([175, 30, 52, 255]);
    expect(source.getContext("2d")!.getImageData(0, 0, WIDTH, HEIGHT).data).toEqual(initial);
  });

  it("shows an honest before image even when the edit selects B/W, sharpening and curved paper", () => {
    const out = processPage(
      receipt(),
      { ...defaultSettings(), filter: "bw", sharpen: 80, curvedEdges: true },
      2400,
      { skipAdjust: true },
    );
    expect(pixel(out, 2, 30)).toEqual([12, 12, 12, 255]);
    expect(pixel(out, 57, 27)).toEqual([175, 30, 52, 255]);
    expect(pixel(out, 12, 10)).toEqual([133, 133, 133, 255]);
  });

  it.each<FilterMode>(["original", "magic", "enhance", "gray", "bw", "clean", "paper", "text"])(
    "keeps the near-edge strokes readable in %s",
    (filter) => {
      const out = processPage(receipt(), { ...defaultSettings(), filter, sharpen: 0 });
      expect(pixel(out, 2, 30)[0]).toBeLessThan(75);
      expect(pixel(out, 12, 10)[0] - pixel(out, 2, 30)[0]).toBeGreaterThan(80);
    },
  );

  it("still balances a paper shadow in the Clean profile", () => {
    const out = processPage(receipt(), { ...defaultSettings(), filter: "clean", sharpen: 0 });
    expect(pixel(out, 12, 10)[0]).toBeGreaterThan(155);
    expect(pixel(out, 57, 27)[0]).toBeGreaterThan(pixel(out, 57, 27)[1] + 80);
  });
});
