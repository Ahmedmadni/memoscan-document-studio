const GRID = 32;
const CELLS = GRID * GRID;

export interface ScanFingerprint {
  aspect: number;
  cells: Int8Array;
}

/** A small brightness-normalized document fingerprint, not an identity proof. */
export function fingerprintScan(
  gray: Uint8Array,
  width: number,
  height: number,
): ScanFingerprint | null {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < GRID ||
    height < GRID ||
    gray.length !== width * height
  ) {
    return null;
  }
  const means = new Float32Array(CELLS);
  let sum = 0;
  for (let row = 0; row < GRID; row++) {
    const y0 = Math.floor((row * height) / GRID);
    const y1 = Math.floor(((row + 1) * height) / GRID);
    for (let col = 0; col < GRID; col++) {
      const x0 = Math.floor((col * width) / GRID);
      const x1 = Math.floor(((col + 1) * width) / GRID);
      let value = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) value += gray[y * width + x];
      }
      const mean = value / ((x1 - x0) * (y1 - y0));
      means[row * GRID + col] = mean;
      sum += mean;
    }
  }
  const mean = sum / CELLS;
  let variance = 0;
  for (const value of means) variance += (value - mean) ** 2;
  const deviation = Math.sqrt(variance / CELLS);
  // Blank or almost blank pages cannot support a reliable content comparison.
  if (deviation < 6) return null;
  const cells = Int8Array.from(means, (value) =>
    Math.max(-127, Math.min(127, Math.round(((value - mean) / deviation) * 24))),
  );
  return { aspect: width / height, cells };
}

export function possiblySameScan(a: ScanFingerprint, b: ScanFingerprint): boolean {
  if (
    a.cells.length !== CELLS ||
    b.cells.length !== CELLS ||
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
  for (let i = 0; i < CELLS; i++) {
    const delta = Math.abs(a.cells[i] - b.cells[i]);
    difference += delta;
    if (delta > 24) changed++;
  }
  // Conservative: small changes in text should not silently identify pages as equal.
  return difference / CELLS <= 2.5 && changed <= 4;
}
