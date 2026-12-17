// In JavaScript, `for...of` over an array that grows visits the new elements too. The Rust the
// compiler writes iterates a borrowed slice, which cannot change, so it rejects the loop at
// its position instead of writing code that would behave differently. Collect the new values
// in another array and the module converts.

export function grow(values: number[]): number[] {
  for (const value of values) {
    if (value < 10) values.push(value * 2);
  }
  return values;
}
