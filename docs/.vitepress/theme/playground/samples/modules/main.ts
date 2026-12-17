// The entry: it imports ./shapes.ts, and the generated module contains both. Add a file with
// the + tab and import it here.
import { area, type Shape } from './shapes';

export function totalArea(shapes: Shape[]): number {
  return shapes.reduce((sum, shape) => sum + area(shape), 0);
}

export function largest(shapes: Shape[]): Shape | undefined {
  let best: Shape | undefined;
  for (const shape of shapes) {
    if (best === undefined || area(shape) > area(best)) best = shape;
  }
  return best;
}
