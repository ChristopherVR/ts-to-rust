// process.stdin, added by src/node-streams.mjs to a program that uses it, next to
// src/node-streams-runtime.ts: a Readable over descriptor 0, as Node.js's net.Socket (a pipe),
// fs.ReadStream (a file) or tty.ReadStream (a terminal) is. The host layer
// (native/src/host/stdin.rs) reads one chunk each time the stream asks, on a thread, as libuv
// reads while a handle is started.
declare function __tsrStdinKind(): number;
declare function __tsrStdinRead(callback: () => void): void;
declare function __tsrStdinStop(): void;
declare function __tsrStdinTake(): Uint8Array;
declare function __tsrStdinFailed(): boolean;
declare function __tsrStdinError(): Error;

// Node.js's highWaterMark of each kind of input: 0 for a terminal (it reads only while it
// flows), 65536 for a file, 16384 for a pipe.
function __tsrNodeStdinMark(): number {
  const kind = __tsrStdinKind();
  if (kind === 0) return 0;
  return kind === 1 ? 65536 : 16384;
}

// `onpause` of Node.js's process.stdin: a paused input stops being read in the next tick, so
// it no longer keeps the program running.
function __tsrNodeStdinPaused<T>(stream: __TsrNodeStream<T, T>): void {
  process.nextTick((): void => {
    if (stream.readableFlowing !== true) {
      stream._r &= ~__TSR_R_READING;
      __tsrStdinStop();
    }
  });
}

// @part bytes
const __tsrNodeStdinStreams: __TsrNodeStream<Buffer, Buffer>[] = [];

function __tsrNodeStdin(): __TsrNodeStream<Buffer, Buffer> {
  const found = __tsrNodeStdinStreams[0];
  if (found !== undefined) return found;
  const options = new __TsrNodeOptions<Buffer, Buffer>(1, __tsrNodeByteOps(), __tsrNodeByteOps())
    ._hwm(__tsrNodeStdinMark())
    .readFn((self: __TsrNodeStream<Buffer, Buffer>, _size: number): void => {
      __tsrStdinRead((): void => {
        if (__tsrStdinFailed()) {
          self.destroy(__tsrStdinError());
          return;
        }
        const data = Buffer.from(__tsrStdinTake());
        if (data.length > 0) self.push(data);
        else self.push(null);
      });
    })
    .destroyFn((_self: __TsrNodeStream<Buffer, Buffer>, error: Error | null, callback: __TsrNodeCb<Buffer, Buffer>): void => {
      __tsrStdinStop();
      callback.failMaybe(error);
    });
  const stream = new __TsrNodeStream<Buffer, Buffer>(options);
  stream._on_pause((): void => __tsrNodeStdinPaused<Buffer>(__tsrNodeStdinStreams[0]!), false);
  __tsrNodeStdinStreams.push(stream);
  return stream;
}

// @part text
// process.stdin after `setEncoding('utf8')`: chunks are strings, decoded as Node.js's
// StringDecoder does, holding back a sequence a chunk ends in the middle of.
class __TsrNodeStdinDecoder {
  held: Buffer = Buffer.alloc(0);

  write(data: Buffer): string {
    const bytes = this.held.length === 0 ? data : Buffer.concat([this.held, data]);
    let incomplete = 0;
    for (let back = 1; back <= 3 && back <= bytes.length; back++) {
      const byte = bytes[bytes.length - back]!;
      if ((byte & 0xc0) === 0x80) continue;
      const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
      if (need > back) incomplete = back;
      break;
    }
    this.held = Buffer.from(bytes.subarray(bytes.length - incomplete));
    return bytes.subarray(0, bytes.length - incomplete).toString('utf8');
  }

  end(): string {
    const rest = this.held.toString('utf8');
    this.held = Buffer.alloc(0);
    return rest;
  }
}

function __tsrNodeStdinTake(state: __TsrNodeBuffer<string>, count: number, total: number): string {
  let taken = '';
  let wanted = count > 0 ? count : total;
  while (wanted > 0) {
    const chunk = state.list[state.index]!;
    if (chunk.length <= wanted) {
      taken += chunk;
      wanted -= chunk.length;
      __tsrNodeBufferConsumed(state, state.index + 1);
    } else {
      taken += chunk.slice(0, wanted);
      state.list = __tsrNodeReplaced(state.list, state.index, chunk.slice(wanted));
      wanted = 0;
    }
  }
  return taken;
}

function __tsrNodeStdinOps(): __TsrNodeOps<string> {
  return new __TsrNodeOps<string>(false, (chunk: string): number => chunk.length,
    (buffer: __TsrNodeBuffer<string>, n: number, total: number): string => __tsrNodeStdinTake(buffer, n, total));
}

const __tsrNodeStdinStreams: __TsrNodeStream<string, string>[] = [];

function __tsrNodeStdin(): __TsrNodeStream<string, string> {
  const found = __tsrNodeStdinStreams[0];
  if (found !== undefined) return found;
  const decoder = new __TsrNodeStdinDecoder();
  const options = new __TsrNodeOptions<string, string>(1, __tsrNodeStdinOps(), __tsrNodeStdinOps())
    ._hwm(__tsrNodeStdinMark())
    .readFn((self: __TsrNodeStream<string, string>, _size: number): void => {
      __tsrStdinRead((): void => {
        if (__tsrStdinFailed()) {
          self.destroy(__tsrStdinError());
          return;
        }
        const data = Buffer.from(__tsrStdinTake());
        if (data.length > 0) {
          self.push(decoder.write(data));
          return;
        }
        const rest = decoder.end();
        if (rest.length > 0) self.push(rest);
        self.push(null);
      });
    })
    .destroyFn((_self: __TsrNodeStream<string, string>, error: Error | null, callback: __TsrNodeCb<string, string>): void => {
      __tsrStdinStop();
      callback.failMaybe(error);
    });
  const stream = new __TsrNodeStream<string, string>(options);
  stream._on_pause((): void => __tsrNodeStdinPaused<string>(__tsrNodeStdinStreams[0]!), false);
  __tsrNodeStdinStreams.push(stream);
  return stream;
}
