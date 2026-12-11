/** Describes any value: its type and JSON. */
export declare function show(value: unknown): string;
export declare function anything(kind: string): any;
export declare function same(a: unknown, b: unknown): boolean;
export declare function big(n: bigint): bigint;
export declare enum Mode { Fast = 'fast', Slow = 'slow' }
export declare function mode(fast: boolean): Mode;
export declare function describeMode(mode: Mode): string;
export declare function pair(name: string): [string, number];
export declare function swap(pair: [string, number]): [number, string];
export declare function counts(words: string[]): Record<string, number>;
export declare function keys(table: { [key: string]: number }): string[];
export declare function either(kind: string): string | number | boolean;
export declare function textOrList(n: number): string | number[];
export declare function measure(value: string | number[]): number;
export declare function join(separator: string, ...parts: string[]): string;
export declare function optional(a: number, b?: number, c?: string): string;
export declare function overloaded(value: string): string;
export declare function overloaded(value: number): number;
export declare function call(f: (a: number, b?: number) => string): string;
export declare function words(): Uint8Array;
export declare function sumBytes(bytes: Uint8Array): number;
export declare function ints(n: number): Int32Array;
export declare function kind(value: unknown): string;
export declare enum Level { Low, Mid = 3, High }
export declare function level(n: number): Level;
export declare function describeLevel(level: Level): string;
export declare function makeSymbol(description: string): symbol;
export declare function sameSymbol(a: symbol, b: symbol): boolean;
export declare function symbolText(value: symbol): string;
export declare function thenable(value: number): PromiseLike<number>;
export declare function failingThenable(message: string): PromiseLike<number>;
export declare function restCall(f: (...values: number[]) => number): number;
export declare function head(row: [string, ...number[]]): string;
export declare function row(n: number): [string, ...number[]];
export declare function nextDay(date: Date): Date;
export declare function invert(map: Map<string, number>): Map<number, string>;
export declare function unique(words: string[]): Set<string>;
export declare function sizes(set: Set<string>): number;
export declare function digits(): RegExp;
export declare function matches(pattern: RegExp, text: string): boolean;
export declare function makeError(message: string): Error;
export declare function errorText(error: Error): string;
export interface Circle { kind: 'circle'; radius: number }
export interface Square { kind: 'square'; side: number }
export type Shape = Circle | Square;
export declare function area(shape: Shape): number;
export declare function shape(n: number): Shape;
export interface Named { name: string }
export interface Counted { count: number }
export declare function label(value: Named | Counted): string;
export declare function namedOrCounted(n: number): Named | Counted;
