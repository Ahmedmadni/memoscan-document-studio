import { describe, expect, it } from "vitest";
import { hasPossibleGlare } from "../lib/scan-glare";

describe("possible scan glare", () => {
  it("flags a localized clipped highlight against darker surroundings", () => {
    const pixels = new Uint8Array(64 * 64).fill(160);
    for (let y = 24; y < 32; y++) {
      pixels.fill(255, y * 64 + 24, y * 64 + 32);
    }
    expect(hasPossibleGlare(pixels, 64, 64)).toBe(true);
  });

  it("ignores a highlight outside the selected document", () => {
    const pixels = new Uint8Array(64 * 64).fill(160);
    for (let y = 24; y < 32; y++) {
      pixels.fill(255, y * 64 + 24, y * 64 + 32);
    }
    expect(
      hasPossibleGlare(pixels, 64, 64, [
        { x: 0.5, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0.5, y: 1 },
      ]),
    ).toBe(false);
    expect(
      hasPossibleGlare(pixels, 64, 64, [
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.1 },
        { x: 0.9, y: 0.9 },
        { x: 0.1, y: 0.9 },
      ]),
    ).toBe(true);
  });

  it("does not flag uniformly white paper or invalid input", () => {
    expect(hasPossibleGlare(new Uint8Array(4096).fill(255), 64, 64)).toBe(false);
    expect(hasPossibleGlare(new Uint8Array(4096).fill(160), 64, 64)).toBe(false);
    expect(hasPossibleGlare(new Uint8Array(10), 64, 64)).toBe(false);
  });
});
