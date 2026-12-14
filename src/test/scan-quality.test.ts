import { describe, expect, it } from "vitest";
import { assessScanQuality } from "../lib/scan-quality";

describe("scan quality", () => {
  it("flags dark and low-detail images without asserting motion blur", () => {
    expect(assessScanQuality(new Uint8Array(1024).fill(20), 32, 32)).toBe("dark");
    expect(assessScanQuality(new Uint8Array(1024).fill(220), 32, 32)).toBe("low-detail");
  });

  it("recognizes strong edges and rejects invalid dimensions", () => {
    const pixels = Uint8Array.from({ length: 1024 }, (_, i) => (i % 8 < 4 ? 30 : 240));
    expect(assessScanQuality(pixels, 32, 32)).toBe("clear");
    expect(assessScanQuality(pixels, 16, 16)).toBe("uncertain");
  });
});
