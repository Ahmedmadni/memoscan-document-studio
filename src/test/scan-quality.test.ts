import { describe, expect, it } from "vitest";
import { assessScanQuality } from "../lib/scan-quality";

describe("scan quality", () => {
  it("flags dark and low-detail images without asserting motion blur", () => {
    expect(assessScanQuality(new Uint8Array(1024).fill(20), 32, 32)).toBe("dark");
    expect(assessScanQuality(new Uint8Array(1024).fill(220), 32, 32)).toBe("low-detail");
  });

  it("flags a localized clipped highlight without treating bright paper as glare", () => {
    const pixels = new Uint8Array(64 * 64).fill(170);
    for (let y = 24; y < 40; y++) pixels.fill(255, y * 64 + 24, y * 64 + 40);
    expect(assessScanQuality(pixels, 64, 64)).toBe("possible-glare");
    expect(assessScanQuality(pixels, 64, 64, false)).toBe("clear");
    expect(assessScanQuality(new Uint8Array(4096).fill(255), 64, 64)).toBe("low-detail");
    const striped = Uint8Array.from({ length: 4096 }, (_, i) => (i % 16 < 8 ? 0 : 255));
    expect(assessScanQuality(striped, 64, 64)).toBe("clear");
  });

  it("recognizes strong edges and rejects invalid dimensions", () => {
    const pixels = Uint8Array.from({ length: 1024 }, (_, i) => (i % 8 < 4 ? 30 : 240));
    expect(assessScanQuality(pixels, 32, 32)).toBe("clear");
    expect(assessScanQuality(pixels, 16, 16)).toBe("uncertain");
  });
});
