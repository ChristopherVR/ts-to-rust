// The TypeScript checker runs first, in strict mode: a program with type errors stops there,
// with TypeScript's own diagnostics, before anything is lowered.

export function greet(name: string): string {
  return 'Hello, ' + name.toUpperCase();
}

export const length: number = greet('Rust');
