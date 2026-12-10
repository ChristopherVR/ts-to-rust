export declare class Shape {
  readonly name: string;
  kind: string;
  readonly tags: string[];
  area(): number;
  describe(): string;
  tag(t: string): this;
}
export declare class Circle extends Shape {
  constructor(radius: number);
  radius: number;
}
export declare class Rect extends Shape {
  constructor(width: number, height: number);
}
export declare class Registry {
  constructor();
  add(shape: Shape): number;
  total(): number;
  largest(): Shape | null;
  count(kind: string): number;
}
export declare function label(text: string, width: number): string;
