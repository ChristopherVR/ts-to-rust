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
