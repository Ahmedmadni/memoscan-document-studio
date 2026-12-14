import type { Corners } from "./imaging";
import type { ScanQuality } from "./scan-quality";

export interface ScanStability {
  anchor: Corners | null;
  samples: number;
}

export function advanceScanStability(
  previous: ScanStability,
  corners: Corners | null,
  quality: ScanQuality,
): ScanStability {
  if (!corners || quality !== "clear") return { anchor: null, samples: 0 };
  if (corners.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
    return { anchor: null, samples: 0 };
  }
  const anchor = previous.anchor;
  if (
    !anchor ||
    corners.some((p, i) => Math.hypot(p.x - anchor[i].x, p.y - anchor[i].y) > 0.025)
  ) {
    return { anchor: corners, samples: 1 };
  }
  return { anchor, samples: Math.min(3, previous.samples + 1) };
}
