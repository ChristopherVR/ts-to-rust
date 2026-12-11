// Renders the Mandelbrot set one row at a time. Rows are independent, so a host can render them
// on as many threads as it likes.

export interface View {
  centerX: number;
  centerY: number;
  /** Width of the view in the complex plane. */
  span: number;
  width: number;
  height: number;
  maxIterations: number;
}

/** Iterations before z = z² + c escapes the radius-2 disc, or maxIterations if it never does. */
export function escapeTime(cx: number, cy: number, maxIterations: number): number {
  let x = 0;
  let y = 0;
  let iteration = 0;
  while (iteration < maxIterations && x * x + y * y <= 4) {
    const nextX = x * x - y * y + cx;
    y = 2 * x * y + cy;
    x = nextX;
    iteration++;
  }
  return iteration;
}

/** Escape times of one row, scaled to 0..255 (255 = inside the set). */
export function renderRow(view: View, row: number): Uint8Array {
  const pixels = new Uint8Array(view.width);
  const step = view.span / view.width;
  const left = view.centerX - (view.width / 2) * step;
  const cy = view.centerY + (view.height / 2 - row) * step;
  for (let column = 0; column < view.width; column++) {
    const n = escapeTime(left + column * step, cy, view.maxIterations);
    pixels[column] = n === view.maxIterations ? 255 : Math.floor((n * 254) / view.maxIterations);
  }
  return pixels;
}

const SHADES = ' .:-=+*#%@';

/** A small text rendering, for checking the picture by eye. */
export function asciiArt(view: View): string {
  // A character cell is about twice as tall as it is wide: sample every other row of a view
  // twice as tall.
  const cells: View = { ...view, height: view.height * 2 };
  const lines: string[] = [];
  for (let row = 0; row < view.height; row++) {
    let line = '';
    for (const value of renderRow(cells, row * 2 + 1)) line += SHADES[Math.floor((value * (SHADES.length - 1)) / 255)]!;
    lines.push(line.trimEnd());
  }
  return lines.join('\n');
}
