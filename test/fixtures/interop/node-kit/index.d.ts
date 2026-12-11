/** util.inspect of assorted values, one per line. */
export declare function inspected(): string;
/** util.format with every directive. */
export declare function formatted(): string;
/** console.log of objects (printed by the package). */
export declare function logObjects(): void;
/** TextDecoder with other encodings, fatal mode and streaming. */
export declare function decoded(): string;
/** process events: warning listeners, uncaughtException and unhandledRejection listeners. */
export declare function processEvents(): Promise<string>;
/** A timer set by a synchronous call; the trace is read later. */
export declare function later(): string;
export declare function trace(): string[];
/** stream.Readable/Transform/PassThrough/Writable through pipeline, and string_decoder. */
export declare function streamed(): Promise<string>;
