export declare function add(a: number, b: number): number;
export declare function greet(name: string, excited?: boolean): string;
export declare function sum(values: readonly number[]): number;
export declare function range(n: number): number[];

export interface Point {
  x: number;
  y: number;
  label?: string;
}
export declare function midpoint(a: Point, b: Point): Point;
export declare function labels(points: Point[]): string[];

/** Throws a RangeError for text that is not a number. */
export declare function parse(text: string): number;
export declare function find(items: string[], wanted: string): string | null;
export declare function maybe(flag: boolean): number | undefined;
export declare const VERSION: string;

export declare class Counter {
  constructor(start: number);
  readonly count: number;
  step: number;
  increment(): number;
  same(other: Counter): boolean;
  static zero(): Counter;
  static readonly kind: string;
}
export declare function keep(counter: Counter): Counter;
export declare function fresh(): Counter;

export declare function twice(f: (x: number) => number, x: number): number;
export declare function mapNames(names: string[], f: (name: string) => string): string[];
export declare function each(points: Point[], visit: (point: Point, counter: Counter) => void): void;

// Fail-closed cases.
export declare function later(): Promise<number>;
export declare function loose(value: any): number;
export declare function readConfig(): string;
export declare function lie(): number;
export declare function hold(f: () => number): void;
export declare function callHeld(): number;

/** Throws an object with a custom prototype, an accessor and a symbol key. */
export declare function throwFault(): number;
/** Calls `f` and describes what it threw: whether it is the object `throwFault` threw. */
export declare function checkFault(f: () => number): string;
