export type ScanQuality = "clear" | "low-detail" | "dark" | "possible-glare" | "uncertain";

/**
 * Conservative hint, not proof of reflection: look for a compact clipped highlight
 * surrounded by substantially darker midtones. Uniform white paper is not glare.
 */
function hasClippedHighlight(gray: Uint8Array, width: number, height: number): boolean {
  if (width < 32 || height < 32) return false;
  const grid = 8;
  const sums = new Float64Array(grid * grid);
  const clipped = new Uint32Array(grid * grid);
  const counts = new Uint32Array(grid * grid);
  for (let y = 0; y < height; y++) {
    const row = Math.floor((y * grid) / height) * grid;
    for (let x = 0; x < width; x++) {
      const tile = row + Math.floor((x * grid) / width);
      const value = gray[y * width + x];
      sums[tile] += value;
      counts[tile]++;
      if (value >= 250) clipped[tile]++;
    }
  }
  for (let y = 1; y < grid - 2; y++) {
    for (let x = 1; x < grid - 2; x++) {
      const tile = y * grid + x;
      const core = [tile, tile + 1, tile + grid, tile + grid + 1];
      if (!core.every((index) => clipped[index] / counts[index] >= 0.95)) continue;
      let midtones = 0;
      for (let dy = -1; dy <= 2; dy++) {
        for (let dx = -1; dx <= 2; dx++) {
          if (dy >= 0 && dy <= 1 && dx >= 0 && dx <= 1) continue;
          const index = (y + dy) * grid + x + dx;
          const mean = sums[index] / counts[index];
          if (mean >= 70 && mean <= 210 && clipped[index] / counts[index] <= 0.1) {
            midtones++;
          }
        }
      }
      if (midtones >= 10) return true;
    }
  }
  return false;
}

export function assessScanQuality(
  gray: Uint8Array,
  width: number,
  height: number,
  checkGlare = true,
): ScanQuality {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 16 ||
    height < 16 ||
    gray.length !== width * height
  ) {
    return "uncertain";
  }
  let brightness = 0;
  let edgeEnergy = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      brightness += gray[i];
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - width] - gray[i + width];
      edgeEnergy += lap * lap;
      count++;
    }
  }
  if (brightness / count < 45) return "dark";
  if (checkGlare && hasClippedHighlight(gray, width, height)) return "possible-glare";
  if (edgeEnergy / count < 35) return "low-detail";
  return "clear";
}
