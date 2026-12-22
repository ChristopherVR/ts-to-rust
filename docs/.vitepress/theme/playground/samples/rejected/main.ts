// `eval` runs a text as a program while the program runs, which compiled Rust cannot do, so
// the compiler rejects the call at its position instead of writing code that would behave
// differently. Write the arithmetic as code and the module converts.

export function total(expression: string): number {
  return eval(expression) as number;
}
