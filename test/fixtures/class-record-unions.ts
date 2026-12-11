class Shape {
  readonly kind = 'shape' as const;
  constructor(public sides: number) {}
  area(): number { return this.sides * 2; }
}
interface Circle { kind: 'circle'; radius: number }
type Figure = Shape | Circle;
function radiusOf(c: Circle): number { return c.radius; }
function describe(f: Figure): string {
  if (f.kind === 'circle') return 'circle ' + radiusOf(f);
  return 'shape ' + f.sides + ' ' + f.area();
}
function hasRadius(f: Figure): string {
  return 'radius' in f ? 'r' + f.radius : 's' + f.sides;
}
export function main(): string {
  const c: Circle = { kind: 'circle', radius: 2 };
  const all: Figure[] = [new Shape(3), c];
  c.radius = 5;
  return all.map(describe).join('; ') + ' | ' + all.map(hasRadius).join(',');
}
export function plain(): string {
  const f: Figure = { kind: 'circle', radius: 1 };
  return f instanceof Shape ? 'shape' : 'circle ' + f.radius;
}
