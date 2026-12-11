export declare function delay(ms: number, value: string): Promise<string>;
export declare function resolved(value: number): Promise<number>;
export declare function failing(message: string): Promise<number>;
export declare function nothing(): Promise<void>;
/** Records the order of next ticks, promise jobs, immediates and timers it schedules. */
export declare function schedule(log: (entry: string) => void): Promise<void>;
export declare function sumAsync(values: number[], f: (value: number) => Promise<number>): Promise<number>;
export declare function settleWith(promise: Promise<string>): Promise<string>;
export declare function trace(): string[];
export declare function record(entry: string): void;
export declare function chain(): Promise<string>;

export declare class Emitter {
  constructor();
  on(event: string, listener: (value: string) => void): this;
  emitNow(event: string, value: string): boolean;
  emitLater(event: string, value: string): Promise<void>;
  count(event: string): number;
}
export declare function encode(text: string, encoding: string): string;
export declare function bytes(text: string): Uint8Array;
export declare function total(data: Uint8Array): number;
export declare function inherits(): string;
export declare function formatted(): string;
