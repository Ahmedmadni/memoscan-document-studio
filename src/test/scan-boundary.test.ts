import { describe, expect, it } from "vitest";
import { detectFromGray, FULL_CORNERS, type Pt } from "@/lib/imaging";

const WIDTH = 320;
const HEIGHT = 240;
const page: Pt[] = [
  { x: 58, y: 31 },
  { x: 255, y: 42 },
  { x: 264, y: 207 },
  { x: 49, y: 201 },
];
type Tone = (x: number, y: number) => number;
const constant =
  (tone: number): Tone =>
  () =>
    tone;

function fixture(quad: Pt[], paper: Tone, background: Tone) {
  const gray = new Uint8Array(WIDTH * HEIGHT);
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const inside =
        quad.length === 4 &&
        quad.every((a, i) => {
          const b = quad[(i + 1) % 4];
          return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= 0;
        });
      gray[y * WIDTH + x] = inside ? paper(x, y) : background(x, y);
    }
  return detectFromGray(gray, WIDTH, HEIGHT);
}

function expectCorners(r: ReturnType<typeof fixture>, quad: Pt[], tolerance: number) {
  expect(r.detected).toBe(true);
  for (const [i, p] of r.corners.entries())
    expect(
      Math.hypot(p.x * (WIDTH - 1) - quad[i].x, p.y * (HEIGHT - 1) - quad[i].y),
    ).toBeLessThanOrEqual(tolerance);
}

describe("document-boundary safety", () => {
  it("reconciles a brightness-only partial crop with a closed outer contour under hard shadow", () => {
    const r = fixture(page, (x) => (x < 141 ? 95 : 237), constant(55));
    expect(r.method).toBe("edges");
    expectCorners(r, page, 6);
  });

  it("keeps the shadowed side even when printed lines create stronger gradients than the outer page", () => {
    const r = fixture(
      page,
      (x, y) => (x > 60 && x < 246 && y % 10 <= 2 ? (x < 141 ? 78 : 118) : x < 141 ? 95 : 237),
      constant(55),
    );
    expect(r.method).toBe("edges");
    expectCorners(r, page, 6);
  });

  it("keeps clean, low-contrast, and nearly full but fully visible corners", () => {
    expectCorners(fixture(page, constant(237), constant(49)), page, 4);
    expectCorners(fixture(page, constant(220), constant(211)), page, 4);
    const wide = [
      { x: 7, y: 8 },
      { x: 311, y: 9 },
      { x: 314, y: 229 },
      { x: 6, y: 227 },
    ];
    expectCorners(fixture(wide, constant(252), constant(220)), wide, 4);
  });

  it("retains corners outside a partial occlusion", () => {
    expectCorners(
      fixture(page, (x, y) => (x > 112 && x < 154 && y < 120 ? 55 : 237), constant(55)),
      page,
      4,
    );
  });

  it("does not autocrop a clipped page or an empty lighting gradient", () => {
    const clipped = [
      { x: -35, y: 31 },
      { x: 255, y: 42 },
      { x: 264, y: 207 },
      { x: -15, y: 201 },
    ];
    for (const r of [
      fixture(clipped, constant(237), constant(49)),
      fixture([], constant(0), (x) => 50 + x * 0.4),
    ]) {
      expect(r).toEqual({ corners: FULL_CORNERS, detected: false, method: "none" });
    }
  });

  it("leaves two similarly sized sheets for the user to choose manually", () => {
    const first = [
      { x: 20, y: 30 },
      { x: 140, y: 30 },
      { x: 140, y: 200 },
      { x: 20, y: 200 },
    ];
    const r = fixture(first, constant(237), (x, y) =>
      x >= 172 && x <= 291 && y >= 40 && y <= 190 ? 237 : 55,
    );
    expect(r).toEqual({ corners: FULL_CORNERS, detected: false, method: "none" });
  });
});
