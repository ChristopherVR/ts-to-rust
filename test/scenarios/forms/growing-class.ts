class Box<T> {
  constructor(readonly v: T) {}
  opt(): Box<T[]> { return new Box<T[]>([this.v]); }
}
export function main(): string {
  return String(new Box(3).opt().v.length) + new Box('a').opt().opt().v[0]![0];
}
