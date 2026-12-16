import { possiblySameScan, type ScanFingerprint } from "./scan-duplicate";

export interface ScanRearm {
  anchor: ScanFingerprint | null;
  samples: number;
}

export function hasMeaningfulScanChange(a: ScanFingerprint, b: ScanFingerprint): boolean {
  if (
    a.cells.length !== 1024 ||
    b.cells.length !== 1024 ||
    !Number.isFinite(a.aspect) ||
    !Number.isFinite(b.aspect) ||
    a.aspect <= 0 ||
    b.aspect <= 0 ||
    Math.abs(Math.log(a.aspect / b.aspect)) > 0.07
  ) {
    return false;
  }
  let difference = 0;
  let changed = 0;
  for (let i = 0; i < a.cells.length; i++) {
    const delta = Math.abs(a.cells[i] - b.cells[i]);
    difference += delta;
    if (delta > 24) changed++;
  }
  // A meaningful change must affect many cells, not a small shadow or jitter.
  return difference / a.cells.length >= 7 && changed >= 40;
}

/** Rearm only after three consistent, clearly different document samples. */
export function advanceScanRearm(
  previous: ScanRearm,
  captured: ScanFingerprint | null,
  current: ScanFingerprint | null,
  stable: boolean,
): ScanRearm {
  if (!captured || !current || !stable || !hasMeaningfulScanChange(captured, current)) {
    return { anchor: null, samples: 0 };
  }
  if (!previous.anchor || !possiblySameScan(previous.anchor, current)) {
    return { anchor: current, samples: 1 };
  }
  return { anchor: previous.anchor, samples: Math.min(3, previous.samples + 1) };
}
