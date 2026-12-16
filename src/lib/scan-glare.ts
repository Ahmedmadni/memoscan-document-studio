import type { Corners } from "./imaging";

/** Advisory highlight heuristic, not proof of glare. Input is unfiltered luminance. */
export function hasPossibleGlare(
  gray: Uint8Array,
  width: number,
  height: number,
  corners?: Corners,
): boolean {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 32 ||
    height < 32 ||
    gray.length !== width * height
  ) {
    return false;
  }

  // Only compare highlights whose entire neighborhood is inside the document.
  // Bright paper against a dark table should not be mistaken for glare.
  if (
    corners?.some(
      (p) =>
        !Number.isFinite(p.x) ||
        !Number.isFinite(p.y) ||
        p.x < 0 ||
        p.x > 1 ||
        p.y < 0 ||
        p.y > 1,
    )
  ) {
    return false;
  }
  const inside = (x: number, y: number) =>
    !corners ||
    corners.every((a, i) => {
      const b = corners[(i + 1) % 4];
      return (b.x - a.x) * (y / height - a.y) - (b.y - a.y) * (x / width - a.x) >= 0;
    });
  const size = Math.floor(Math.min(width, height) / 8);
  const step = Math.max(1, Math.floor(size / 2));
  for (let y = size; y + 2 * size <= height; y += step) {
    for (let x = size; x + 2 * size <= width; x += step) {
      if (
        !inside(x - size, y - size) ||
        !inside(x + 2 * size, y - size) ||
        !inside(x + 2 * size, y + 2 * size) ||
        !inside(x - size, y + 2 * size)
      ) {
        continue;
      }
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
