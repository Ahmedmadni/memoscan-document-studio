import { describe, expect, it } from "vitest";
import { FULL_CORNERS, type Corners } from "../lib/imaging";
import { advanceScanStability } from "../lib/scan-stability";

describe("scan stability", () => {
  it("requires three consecutive clear samples and resets on movement", () => {
    const first = advanceScanStability({ anchor: null, samples: 0 }, FULL_CORNERS, "clear");
    const second = advanceScanStability(first, FULL_CORNERS, "clear");
    const third = advanceScanStability(second, FULL_CORNERS, "clear");
    expect(third.samples).toBe(3);
    const moved = FULL_CORNERS.map((p) => ({ ...p, x: p.x + 0.05 })) as Corners;
    expect(advanceScanStability(third, moved, "clear").samples).toBe(1);
    expect(advanceScanStability(third, FULL_CORNERS, "dark").samples).toBe(0);
    expect(advanceScanStability(third, FULL_CORNERS, "possible-glare").samples).toBe(0);
    expect(advanceScanStability(third, null, "clear").samples).toBe(0);
  });
});
