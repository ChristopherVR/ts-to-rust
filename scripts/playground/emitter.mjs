// The native emitter, built for wasm32-unknown-unknown (native/wasm/), called in place of the
// `ts-to-rust-emit` process the command line runs: IR text in, Rust source out. The protocol is
// native/wasm/src/lib.rs's.

/** The emitter rejected the IR (or stopped): `message` is what `ts-to-rust-emit` would print. */
export class EmitterError extends Error {}

const PANIC = 'the emitter panicked: ';

/** An `emit(irText) -> rust` function over a compiled `WebAssembly.Module` of the emitter. */
export function createEmitter(module) {
  let instance;
  return function emit(irText) {
    instance ??= new WebAssembly.Instance(module, {});
    const { memory, tsr_alloc: alloc, tsr_emit: run, tsr_output_ptr: outputPtr, tsr_output_len: outputLen } = instance.exports;
    const read = () => new TextDecoder().decode(new Uint8Array(memory.buffer, outputPtr(), outputLen()));
    const input = new TextEncoder().encode(irText);
    const at = alloc(input.length);
    new Uint8Array(memory.buffer, at, input.length).set(input);
    let status;
    try {
      status = run(at, input.length);
    } catch (error) {
      // A trap: a panic (its hook left the message) or a stack overflow. The instance's state is
      // lost; the next call starts a new one.
      const output = read();
      instance = undefined;
      throw new EmitterError(`ts-to-rust-emit: ${output.startsWith(PANIC) ? output : `the emitter stopped (${error.message})`}`);
    }
    const output = read();
    if (status !== 0) throw new EmitterError(`ts-to-rust-emit: ${output}`);
    return output;
  };
}
