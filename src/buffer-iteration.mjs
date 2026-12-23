// `for (const byte of buffer)` over a Node.js Buffer: a counting loop that reads each byte as it
// reaches it, so writes the body makes through the Buffer or a view of it are seen, as
// JavaScript's array iterator sees them. (A Buffer's length never changes.)

const number = value => ({ kind: 'literal', type: 'f64', value: String(value) });

// The statements of the loop: `handle` and `counter` are names of the compiler's own, `name`
// is the loop's binding and `body` its lowered statements.
export function forOfBytes({ buffer, handle, counter, name, mutable, body }) {
  const held = { kind: 'variable', name: handle };
  const index = { kind: 'variable', name: counter };
  const byte = { kind: 'unwrap', value: { kind: 'host', op: 'buffer.optionalGet', args: [held, index] } };
  return [
    { kind: 'let', name: handle, type: 'host<buffer>', mutable: false, value: buffer },
    { kind: 'for', init: [{ kind: 'let', name: counter, type: 'f64', mutable: true, value: number(0) }],
      test: { kind: 'binary', op: '<', left: index, right: { kind: 'host', op: 'buffer.length', args: [held] } },
      update: [{ kind: 'assign', name: counter, op: '+=', value: number(1) }],
      body: [{ kind: 'let', name, type: 'f64', mutable, value: byte }, ...body] },
  ];
}
