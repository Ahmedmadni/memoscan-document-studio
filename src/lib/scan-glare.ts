/** Advisory highlight heuristic, not proof of glare. Input is unfiltered luminance. */
export function hasPossibleGlare(gray: Uint8Array, width: number, height: number): boolean {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 32 ||
    height < 32 ||
    gray.length !== width * height
  ) {
    return false;
  }
  const size = Math.floor(Math.min(width, height) / 8);
  for (let y = size; y + 2 * size <= height; y += size) {
    for (let x = size; x + 2 * size <= width; x += size) {
      let clipped = 0;
      let surrounding = 0;
      let count = 0;
      for (let dy = -size; dy < 2 * size; dy++) {
        for (let dx = -size; dx < 2 * size; dx++) {
          const value = gray[(y + dy) * width + x + dx];
          if (dx >= 0 && dx < size && dy >= 0 && dy < size) {
            if (value >= 250) clipped++;
          } else {
            surrounding += value;
            count++;
          }
        }
      }
      if (clipped / (size * size) >= 0.9 && surrounding / count < 210) return true;
    }
  }
  return false;
}
