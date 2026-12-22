// node:fs's createReadStream and createWriteStream as node:stream streams: each file operation
// runs in a later turn of the event loop, as Node.js's run on its thread pool.
// A handle of -1, no bytes and `false` are failures, whose error __tsrFsStreamError() takes.
declare function __tsrFsOpenStream(path: string, flags: string): number;
declare function __tsrFsReadStream(handle: number, size: number, position: number): Uint8Array;
declare function __tsrFsWriteStream(handle: number, data: Uint8Array): boolean;
declare function __tsrFsStreamFailed(): boolean;
declare function __tsrFsStreamError(): Error;
declare function __tsrFsCloseStream(handle: number): void;

class __TsrNodeFile {
  path: string;
  flags: string;
  handle: number = -1;
  position: number;
  // The last byte to read (-1: to the end of the file).
  end: number;
  // Bytes of a UTF-8 sequence the chunks read so far end in the middle of.
  held: Buffer = Buffer.alloc(0);

  constructor(path: string, flags: string, start: number, end: number) {
    this.path = path;
    this.flags = flags;
    this.position = start;
    this.end = end;
  }

  open(): boolean {
    this.handle = __tsrFsOpenStream(this.path, this.flags);
    return this.handle >= 0;
  }

  // The next chunk, empty at the end of the range.
  read(size: number): Buffer {
    let length = size;
    if (this.end >= 0) length = Math.min(length, this.end - this.position + 1);
    if (length <= 0) return Buffer.alloc(0);
    const data = Buffer.from(__tsrFsReadStream(this.handle, length, this.position));
    this.position += data.length;
    return data;
  }

  // `data` as text, after the bytes held and holding back an incomplete sequence at its end.
  decode(data: Buffer): string {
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

  close(): void {
    if (this.handle >= 0) __tsrFsCloseStream(this.handle);
    this.handle = -1;
  }
}

function __tsrNodeFileOptions<R, W>(file: __TsrNodeFile, kind: number, rOps: __TsrNodeOps<R>, wOps: __TsrNodeOps<W>,
  highWaterMark: number): __TsrNodeOptions<R, W> {
  return new __TsrNodeOptions<R, W>(kind, rOps, wOps)._hwm(highWaterMark)._hasConstruct()
    .constructFn((_self: __TsrNodeStream<R, W>, callback: __TsrNodeCb<R, W>): void => {
      setImmediate((): void => {
        if (file.open()) callback.ok();
        else callback.fail(__tsrFsStreamError());
      });
    })
    .destroyFn((_self: __TsrNodeStream<R, W>, error: Error | null, callback: __TsrNodeCb<R, W>): void => {
      setImmediate((): void => {
        file.close();
        callback.failMaybe(error);
      });
    });
}

// @part read
function __tsrNodeReadStream(path: string, flags: string, start: number, end: number, highWaterMark: number): __TsrNodeStream<Buffer, Buffer> {
  const file = new __TsrNodeFile(path, flags, start, end);
  const options = __tsrNodeFileOptions<Buffer, Buffer>(file, 1, __tsrNodeByteOps(), __tsrNodeByteOps(), highWaterMark)
    .readFn((self: __TsrNodeStream<Buffer, Buffer>, size: number): void => {
      setImmediate((): void => {
        if (self.destroyed) return;
        const data = file.read(size);
        if (data.length > 0) self.push(data);
        else if (__tsrFsStreamFailed()) self.destroy(__tsrFsStreamError());
        else self.push(null);
      });
    });
  return __tsrNodeStarted(new __TsrNodeStream<Buffer, Buffer>(options));
}

// @part text
// A string-chunk readable side, counted and split in UTF-16 code units as Node.js's decoded
// streams are.
function __tsrNodeTakeText(state: __TsrNodeBuffer<string>, count: number, total: number): string {
  let taken = '';
  let wanted = count > 0 ? count : total;
  let index = state.index;
  while (index < state.list.length && wanted > 0) {
    const chunk = state.list[index]!;
    if (chunk.length > wanted) {
      taken += chunk.slice(0, wanted);
      state.list = __tsrNodeReplaced(state.list, index, chunk.slice(wanted));
      break;
    }
    taken += chunk;
    wanted -= chunk.length;
    index++;
  }
  __tsrNodeBufferConsumed(state, index);
  return taken;
}

function __tsrNodeTextOps(): __TsrNodeOps<string> {
  return new __TsrNodeOps<string>(false, (chunk: string): number => chunk.length,
    (buffer: __TsrNodeBuffer<string>, n: number, total: number): string => __tsrNodeTakeText(buffer, n, total));
}

function __tsrNodeTextReadStream(path: string, flags: string, start: number, end: number, highWaterMark: number): __TsrNodeStream<string, string> {
  const file = new __TsrNodeFile(path, flags, start, end);
  const options = __tsrNodeFileOptions<string, string>(file, 1, __tsrNodeTextOps(), __tsrNodeTextOps(), highWaterMark)
    .readFn((self: __TsrNodeStream<string, string>, size: number): void => {
      setImmediate((): void => {
        if (self.destroyed) return;
        const data = file.read(size);
        if (data.length > 0) {
          self.push(file.decode(data));
        } else if (__tsrFsStreamFailed()) {
          self.destroy(__tsrFsStreamError());
        } else {
          if (file.held.length > 0) self.push('\ufffd');
          self.push(null);
        }
      });
    });
  return __tsrNodeStarted(new __TsrNodeStream<string, string>(options));
}

// @part write
function __tsrNodeWriteStream(path: string, flags: string, start: number, highWaterMark: number): __TsrNodeStream<Buffer, Buffer> {
  const file = new __TsrNodeFile(path, flags, start, -1);
  const options = __tsrNodeFileOptions<Buffer, Buffer>(file, 2, __tsrNodeByteOps(), __tsrNodeByteOps(), highWaterMark)
    .writeFn((self: __TsrNodeStream<Buffer, Buffer>, chunk: Buffer, _encoding: string, callback: __TsrNodeCb<Buffer, Buffer>): void => {
      setImmediate((): void => {
        if (!__tsrFsWriteStream(file.handle, chunk)) {
          callback.fail(__tsrFsStreamError());
          return;
        }
        self.bytesWritten += chunk.length;
        callback.ok();
      });
    });
  return __tsrNodeStarted(new __TsrNodeStream<Buffer, Buffer>(options));
}
