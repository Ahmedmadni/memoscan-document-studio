import { describe, expect, it } from "vitest";
import { fingerprintScan } from "../lib/scan-duplicate";
import { advanceScanRearm, hasMeaningfulScanChange } from "../lib/scan-rearm";

function patterns() {
  const first = new Uint8Array(64 * 64).fill(230);
  const second = first.slice();
  for (let y = 8; y < 56; y += 5) {
    first.fill(35, y * 64 + 6, y * 64 + 57);
  }
  for (let x = 8; x < 56; x += 5) {
    for (let y = 5; y < 59; y++) second[y * 64 + x] = 35;
  }
  return {
    first: fingerprintScan(first, 64, 64)!,
    second: fingerprintScan(second, 64, 64)!,
    brighter: fingerprintScan(
      Uint8Array.from(first, (p) => p - 10),
      64,
      64,
    )!,
  };
}

describe("automatic capture rearm", () => {
  it("does not rearm when the same document's lighting changes", () => {
    const { first, brighter } = patterns();
    expect(hasMeaningfulScanChange(first, brighter)).toBe(false);
    expect(advanceScanRearm({ anchor: null, samples: 0 }, first, brighter, true).samples).toBe(0);
  });

  it("requires three consistent samples of a meaningfully different stable document", () => {
    const { first, second } = patterns();
    expect(hasMeaningfulScanChange(first, second)).toBe(true);
    const a = advanceScanRearm({ anchor: null, samples: 0 }, first, second, true);
    const b = advanceScanRearm(a, first, second, true);
    const c = advanceScanRearm(b, first, second, true);
    expect([a.samples, b.samples, c.samples]).toEqual([1, 2, 3]);
    expect(advanceScanRearm(c, first, second, false).samples).toBe(0);
    expect(advanceScanRearm(c, first, null, true).samples).toBe(0);
  });
});
