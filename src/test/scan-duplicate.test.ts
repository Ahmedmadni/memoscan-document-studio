import { describe, expect, it } from "vitest";
import { fingerprintScan, possiblySameScan } from "../lib/scan-duplicate";

function page() {
  const pixels = new Uint8Array(64 * 64).fill(230);
  for (let y = 12; y < 50; y += 5) {
    pixels.fill(40, y * 64 + 10, y * 64 + 52);
  }
  return pixels;
}

describe("advisory duplicate scan detection", () => {
  it("matches the same document with a uniform lighting change", () => {
    const source = page();
    const a = fingerprintScan(source, 64, 64)!;
    const b = fingerprintScan(
      Uint8Array.from(source, (value) => value - 20),
      64,
      64,
    )!;
    expect(possiblySameScan(a, b)).toBe(true);
  });

  it("does not match visibly different content or a different aspect ratio", () => {
    const source = page();
    const changed = source.slice();
    for (let y = 12; y < 26; y++) {
      changed.fill(100, y * 64 + 10, y * 64 + 31);
    }
    const a = fingerprintScan(source, 64, 64)!;
    expect(possiblySameScan(a, fingerprintScan(changed, 64, 64)!)).toBe(false);
    expect(possiblySameScan(a, { ...a, aspect: 1.3 })).toBe(false);
  });

  it("rejects blank and invalid inputs rather than warning about identical blank pages", () => {
    expect(fingerprintScan(new Uint8Array(4096).fill(230), 64, 64)).toBeNull();
    expect(fingerprintScan(new Uint8Array(16), 64, 64)).toBeNull();
  });
});
