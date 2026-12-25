import type { Pt } from "./imaging";

// 3× the 6rem loupe diameter along the photo's short side; keep the source aspect.
export function cropLoupeBackground(width: number, height: number, point: Pt) {
  const scale = 18 / Math.min(width, height);
  const backgroundWidth = width * scale;
  const backgroundHeight = height * scale;

  // CSS percent background positioning uses the difference between the loupe
  // and the image dimensions. Shift from center by the image-coordinate delta,
  // so the chosen point stays at the crosshair even near an image edge.
  const position = (coordinate: number, dimension: number) => {
    const shift = (0.5 - coordinate) * dimension;
    return `calc(50% ${shift < 0 ? "-" : "+"} ${Math.abs(shift)}rem)`;
  };
  return {
    backgroundSize: `${backgroundWidth}rem ${backgroundHeight}rem`,
    backgroundPosition: `${position(point.x, backgroundWidth)} ${position(point.y, backgroundHeight)}`,
  };
}
