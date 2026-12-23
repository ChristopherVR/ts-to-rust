// node:readline's Interface over a stream (no terminal): Node.js's line splitting of
// lib/internal/readline/interface.js, its prompts and questions, and its async iterator of
// events.on(rl, 'line').

class __TsrNodeLines {
  queue: string[] = [];
  finished: boolean = false;
  error: Error | null = null;
  waiting: ((result: IteratorResult<string, undefined>) => void)[] = [];
  failing: ((error: Error) => void)[] = [];
  // events.on pauses the emitter over 1024 queued lines and resumes it once they are read.
  paused: boolean = false;
  pauseInput: () => void;
  resumeInput: () => void;

  constructor(pauseInput: () => void, resumeInput: () => void) {
    this.pauseInput = pauseInput;
    this.resumeInput = resumeInput;
  }

  push(line: string): void {
    if (this.finished) return;
    const resolve = this.waiting.shift();
    this.failing.shift();
    if (resolve !== undefined) {
      resolve({ done: false, value: line });
      return;
    }
    this.queue.push(line);
    if (this.queue.length > 1024 && !this.paused) {
      this.paused = true;
      this.pauseInput();
    }
  }

  end(): void {
    this.finished = true;
    const waiting = this.waiting;
    this.waiting = [];
    this.failing = [];
    for (const resolve of waiting) resolve({ done: true, value: undefined });
  }

  fail(error: Error): void {
    const reject = this.failing.shift();
    this.waiting.shift();
    if (reject !== undefined) reject(error);
    else this.error = error;
  }

  next(): Promise<IteratorResult<string, undefined>> {
    const line = this.queue.shift();
    if (line !== undefined) {
      if (this.paused && this.queue.length < 1) {
        this.paused = false;
        this.resumeInput();
      }
      return Promise.resolve<IteratorResult<string, undefined>>({ done: false, value: line });
    }
    const error = this.error;
    if (error !== null) {
      this.error = null;
      this.finished = true;
      return Promise.reject<IteratorResult<string, undefined>>(error);
    }
    if (this.finished) return Promise.resolve<IteratorResult<string, undefined>>({ done: true, value: undefined });
    return new Promise<IteratorResult<string, undefined>>((resolve, reject) => {
      this.waiting.push(resolve);
      this.failing.push(reject);
    });
  }

  // Leaving a loop early: no more lines are queued; the queued ones stay.
  return(): Promise<IteratorResult<string, undefined>> {
    this.end();
    return Promise.resolve<IteratorResult<string, undefined>>({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): __TsrNodeLines {
    return this;
  }
}

class __TsrReadline {
  // The text after the last line ending.
  pending: string = '';
  // When the last chunk ended in `\r` (0: it did not).
  sawReturnAt: number = 0;
  crlfDelay: number;
  closed: boolean = false;
  // Bytes of a UTF-8 sequence the chunks so far end in the middle of.
  held: Buffer = Buffer.alloc(0);
  lineListeners: ((line: string) => void)[] = [];
  closeListeners: (() => void)[] = [];
  errorListeners: ((error: Error) => void)[] = [];
  iterator: __TsrNodeLines | null = null;
  pauseInput: () => void;
  resumeInput: () => void;
  // `pause()` was called, or the interface is closed.
  paused: boolean = false;
  // Writes to the `output` stream, if the interface has one.
  writeOutput: ((text: string) => void) | null = null;
  promptText: string = '> ';
  oldPrompt: string = '> ';
  questionCallback: ((answer: string) => void) | null = null;
  // Removes what a terminal's Ctrl+C is taken with.
  releaseTerminal: (() => void) | null = null;

  constructor(crlfDelay: number, pauseInput: () => void, resumeInput: () => void) {
    this.crlfDelay = Math.max(100, crlfDelay);
    this.pauseInput = pauseInput;
    this.resumeInput = resumeInput;
  }

  setPrompt(prompt: string): void {
    this.promptText = prompt;
  }

  _withPrompt(prompt: string): __TsrReadline {
    this.promptText = prompt;
    this.oldPrompt = prompt;
    return this;
  }

  getPrompt(): string {
    return this.promptText;
  }

  prompt(preserveCursor?: boolean): void {
    if (this.paused) this.resume();
    const write = this.writeOutput;
    if (write !== null) write(this.promptText);
  }

  question(query: string, callback: (answer: string) => void): void {
    if (this.closed) throw __tsrNodeReadlineClosed();
    if (this.questionCallback !== null) {
      this.prompt();
      return;
    }
    this.oldPrompt = this.promptText;
    this.promptText = query;
    this.questionCallback = callback;
    this.prompt();
  }

  // node:readline/promises's `question`.
  _ask(query: string): Promise<string> {
    return new Promise<string>((resolve) => {
      this.question(query, (answer: string): void => resolve(answer));
    });
  }

  pause(): __TsrReadline {
    if (this.closed) throw __tsrNodeReadlineClosed();
    if (!this.paused) {
      this.pauseInput();
      this.paused = true;
    }
    return this;
  }

  resume(): __TsrReadline {
    if (this.closed) throw __tsrNodeReadlineClosed();
    if (this.paused) {
      this.resumeInput();
      this.paused = false;
    }
    return this;
  }

  writeBytes(chunk: Buffer): void {
    const bytes = this.held.length === 0 ? chunk : Buffer.concat([this.held, chunk]);
    let incomplete = 0;
    for (let back = 1; back <= 3 && back <= bytes.length; back++) {
      const byte = bytes[bytes.length - back]!;
      if ((byte & 0xc0) === 0x80) continue;
      const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
      if (need > back) incomplete = back;
      break;
    }
    this.held = Buffer.from(bytes.subarray(bytes.length - incomplete));
    this.write(bytes.subarray(0, bytes.length - incomplete).toString('utf8'));
  }

  write(chunk: string): void {
    let text = chunk;
    if (this.sawReturnAt !== 0 && Date.now() - this.sawReturnAt <= this.crlfDelay) {
      if (text.startsWith('\n')) text = text.slice(1);
      this.sawReturnAt = 0;
    }
    const lines = text.split(/\r\n|\n|\r(?!\n)|\u2028|\u2029/u);
    if (lines.length === 1) {
      this.pending += text;
      return;
    }
    this.sawReturnAt = text.endsWith('\r') ? Date.now() : 0;
    lines[0] = this.pending + lines[0]!;
    this.pending = lines.pop()!;
    for (const line of lines) this._onLine(line);
  }

  // A line answers the question asked, if any; else it is a 'line' event.
  _onLine(line: string): void {
    const callback = this.questionCallback;
    if (callback !== null) {
      this.questionCallback = null;
      this.promptText = this.oldPrompt;
      callback(line);
    } else {
      this._emitLine(line);
    }
  }

  _emitLine(line: string): void {
    for (const listener of this.lineListeners.slice()) listener(line);
    if (this.iterator !== null) this.iterator.push(line);
  }

  inputEnd(): void {
    // The last line of an input without a line ending does not answer a question.
    if (this.pending.length > 0) this._emitLine(this.pending);
    this.pending = '';
    this.close();
  }

  inputError(error: Error): void {
    // emit('error') with no listener (the iterator's included) throws the error.
    if (this.errorListeners.length === 0 && this.iterator === null) throw error;
    for (const listener of this.errorListeners.slice()) listener(error);
    if (this.iterator !== null) this.iterator.fail(error);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (!this.paused) this.pauseInput();
    this.paused = true;
    const release = this.releaseTerminal;
    this.releaseTerminal = null;
    if (release !== null) release();
    for (const listener of this.closeListeners.slice()) listener();
    if (this.iterator !== null) this.iterator.end();
  }

  _on_line(listener: (line: string) => void, once: boolean): this {
    if (once) {
      let done = false;
      this.lineListeners.push((line: string): void => {
        if (done) return;
        done = true;
        listener(line);
      });
    } else {
      this.lineListeners.push(listener);
    }
    return this;
  }

  _on_close(listener: () => void, once: boolean): this {
    this.closeListeners.push(listener);
    return this;
  }

  _on_error(listener: (error: Error) => void, once: boolean): this {
    this.errorListeners.push(listener);
    return this;
  }

  // As events.on(this, 'line'): an iterator made after 'close' waits forever, as in Node.js.
  [Symbol.asyncIterator](): __TsrNodeLines {
    let iterator = this.iterator;
    if (iterator === null) {
      iterator = new __TsrNodeLines(this.pauseInput, this.resumeInput);
      this.iterator = iterator;
    }
    return iterator;
  }
}

// ERR_USE_AFTER_CLOSE.
function __tsrNodeReadlineClosed(): Error {
  return new Error('readline was closed');
}

// @part once
// events.once(rl, 'close'): its error listener goes with the close.
function __tsrNodeReadlineOnce(lines: __TsrReadline): Promise<void[]> {
  return new Promise<void[]>((resolve, reject) => {
    const at = lines.errorListeners.length;
    lines._on_error((error: Error): void => reject(error), true);
    lines._on_close((): void => {
      lines.errorListeners.splice(at, 1);
      resolve([]);
    }, true);
  });
}

// @part output
// The interface's `output`.
function __tsrNodeReadlineOutput(lines: __TsrReadline, write: (text: string) => void): __TsrReadline {
  lines.writeOutput = write;
  return lines;
}

// @part terminal
// With a terminal on both sides, Node.js reads the keys itself, and Ctrl+C closes the
// interface instead of ending the program.
function __tsrNodeReadlineTerminal(lines: __TsrReadline, terminal: boolean): __TsrReadline {
  if (terminal) {
    const interrupted = (): void => { lines.close(); };
    process.on('SIGINT', interrupted);
    lines.releaseTerminal = (): void => { process.off('SIGINT', interrupted); };
  }
  return lines;
}

// @part bytes
function __tsrNodeReadlineBytes(input: __TsrNodeStream<Buffer, Buffer>, crlfDelay: number): __TsrReadline {
  const lines = new __TsrReadline(crlfDelay, (): void => { input.pause(); }, (): void => { input.resume(); });
  input._on_data((chunk: Buffer): void => lines.writeBytes(chunk), false);
  input._on_end((): void => lines.inputEnd(), false);
  input._on_error((error: Error): void => lines.inputError(error), false);
  input.resume();
  return lines;
}

// @part text
function __tsrNodeReadlineText(input: __TsrNodeStream<string, string>, crlfDelay: number): __TsrReadline {
  const lines = new __TsrReadline(crlfDelay, (): void => { input.pause(); }, (): void => { input.resume(); });
  input._on_data((chunk: string): void => lines.write(chunk), false);
  input._on_end((): void => lines.inputEnd(), false);
  input._on_error((error: Error): void => lines.inputError(error), false);
  input.resume();
  return lines;
}
