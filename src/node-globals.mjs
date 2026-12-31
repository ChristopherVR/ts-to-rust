// The properties of Node.js 24's global object in an ES module, by what `typeof` says of each, for
// those the ECMAScript specification does not define (checked against Node.js by
// test/global-casts.test.mjs). Any other name reads `undefined` there.
const FUNCTIONS = 'Buffer clearImmediate setImmediate URL URLSearchParams DOMException AbortController AbortSignal Event EventTarget '
  + 'CustomEvent TextEncoder TextDecoder TransformStream TransformStreamDefaultController WritableStream WritableStreamDefaultController '
  + 'WritableStreamDefaultWriter ReadableStream ReadableStreamDefaultReader ReadableStreamBYOBReader ReadableStreamBYOBRequest '
  + 'ReadableByteStreamController ReadableStreamDefaultController ByteLengthQueuingStrategy CountQueuingStrategy TextEncoderStream '
  + 'TextDecoderStream CompressionStream DecompressionStream clearInterval clearTimeout setInterval setTimeout queueMicrotask '
  + 'structuredClone atob btoa BroadcastChannel MessageChannel MessagePort Blob File Performance PerformanceEntry PerformanceMark '
  + 'PerformanceMeasure PerformanceObserver PerformanceObserverEntryList PerformanceResourceTiming URLPattern fetch FormData Headers '
  + 'Request Response MessageEvent CloseEvent WebSocket Crypto CryptoKey SubtleCrypto Navigator';
const OBJECTS = 'console process global performance crypto WebAssembly navigator';

export const NODE_GLOBALS = new Map([...FUNCTIONS.split(' ').map(name => [name, 'function']),
  ...OBJECTS.split(' ').map(name => [name, 'object'])]);

/** What the global object inherits from `Object.prototype`: `toString`, `hasOwnProperty`, ... */
export const INHERITED = new Set(Object.getOwnPropertyNames(Object.prototype));
