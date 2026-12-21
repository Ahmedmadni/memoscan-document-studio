import { describe, expect, it } from "vitest";
import { cropLoupeBackground } from "@/lib/scan-loupe";

describe("crop magnifier positioning", () => {
  it("maintains landscape and portrait aspect including after a right-angle rotation", () => {
    expect(cropLoupeBackground(800, 400, { x: 0.5, y: 0.5 }).backgroundSize).toBe("36rem 18rem");
    expect(cropLoupeBackground(400, 800, { x: 0.5, y: 0.5 }).backgroundSize).toBe("18rem 36rem");
  });

  it("places off-center source points at the crosshair, not a proportional viewport offset", () => {
    const near = cropLoupeBackground(800, 400, { x: 0.125, y: 0.125 });
    expect(near.backgroundPosition).toBe("calc(50% + 13.5rem) calc(50% + 6.75rem)");
    const rotated = cropLoupeBackground(400, 800, { x: 0.875, y: 0.125 });
    expect(rotated.backgroundPosition).toBe("calc(50% - 6.75rem) calc(50% + 13.5rem)");
  });
});
