export type ScanQuality = "clear" | "low-detail" | "dark" | "glare" | "uncertain";

export function assessScanQuality(gray: Uint8Array, width: number, height: number): ScanQuality {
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
  if (edgeEnergy / count < 35) return "low-detail";
  return "clear";
}
