import { TWIPS_PER_INCH, PIXELS_PER_INCH, EPSILON } from './constants';

export function wordShapeExtentPx(px: number): number {
  const twipsPerPixel = TWIPS_PER_INCH / PIXELS_PER_INCH;
  return Math.floor(px * twipsPerPixel + EPSILON) / twipsPerPixel;
}

function atLeast(a: number, b: number): boolean {
  return a >= b;
}

export function smallerExtent(px: number, maximum: number, enabled: boolean): number {
  if (enabled && atLeast(px, maximum)) {
    return wordShapeExtentPx(maximum);
  }

  return enabled ? wordShapeExtentPx(px) : 0;
}

export function remainder(x: number, y: number): number {
  return x % y;
}
