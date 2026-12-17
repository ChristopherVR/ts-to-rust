// Edit this module: it is converted again as you type. The Breakdown tab shows each stage, the
// Rust tab what came out. Exported functions and classes become the Rust module's public API.

export interface Point {
  readonly x: number;
  readonly y: number;
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export class Path {
  private points: Point[] = [];

  add(point: Point): this {
    this.points.push(point);
    return this;
  }

  length(): number {
    let total = 0;
    for (let i = 1; i < this.points.length; i++) {
      total += distance(this.points[i - 1]!, this.points[i]!);
    }
    return total;
  }
}

export function describe(path: Path): string {
  return `The path is ${path.length().toFixed(2)} units long.`;
}
