# text-stats

Word frequencies and line statistics of a text file: a class holding a `Map`, a global regular
expression with `matchAll`, `split` on a regex, `sort` with a comparator, `padStart`/`padEnd` and
template literals. The Rust host reads the file and passes it in.

| File | What it is |
|---|---|
| [`ts/text-stats.ts`](ts/text-stats.ts) | The program (compiled) |
| [`ts/main.ts`](ts/main.ts) | Node driver |
| [`generated/text_stats.rs`](generated/text_stats.rs) | What ts-to-rust generated (committed) |
| [`rust/src/main.rs`](rust/src/main.rs) | Rust host crate |

## TypeScript

```ts
export class TextStats {
  private readonly counts = new Map<string, number>();
  // ...
  addLine(line: string): void {
    // ...
    for (const match of line.toLowerCase().matchAll(/[a-z]+(?:'[a-z]+)*/g)) {
      const word = match[0];
      this.words++;
      this.counts.set(word, (this.counts.get(word) ?? 0) + 1);
    }
  }

  topWords(limit: number): WordCount[] {
    const entries: WordCount[] = [];
    for (const [word, count] of this.counts) entries.push({ word, count });
    entries.sort((a, b) => b.count - a.count || (a.word < b.word ? -1 : 1));
    return entries.slice(0, limit);
  }
}

export function analyze(text: string, limit: number): string { /* ... */ }
```

## Rust

The generated module's public surface (strings are UTF-16 code units):

```rust
pub type TextStats = self::__tsr_object::Handle<TextStatsTsrObject>;   // Arc<RwLock<..>>
pub fn text_stats_new() -> TextStats;
pub fn text_stats_add_line(this: &TextStats, line: Vec<u16>);
pub fn text_stats_top_words(this: &TextStats, limit: f64) -> Vec<WordCount>;
pub fn analyze(text: Vec<u16>, limit: f64) -> Vec<u16>;
```

The host:

```rust
#[path = "../../generated/text_stats.rs"]
mod text_stats;

fn main() {
    let path = std::env::args().nth(1).expect("usage: text-stats <file>");
    let text = std::fs::read_to_string(path).expect("readable UTF-8 file");
    let report = text_stats::analyze(text.encode_utf16().collect(), 10.0);
    println!("{}", String::from_utf16_lossy(&report));
}
```

## Output

`node examples/run.mjs text-stats` converts, builds, runs both on [`sample.txt`](sample.txt) (the
Gettysburg Address) and checks the outputs are identical:

```text
lines:          20 (3 blank)
words:          272 (138 distinct)
characters:     1457
words per line: 16
longest line:   "We have come to dedicate a portion of that field, as a final resting place for those who here"

top 10 words:
 1. that  13
 2. the   11
 3. we    10
 4. here  8
 5. to    8
 6. a     7
 7. and   6
 8. can   5
 9. for   5
10. have  5
```

## Notes

- `localeCompare` and `toFixed` are not supported yet, so the comparator uses `<` (code-unit
  order, which is what `sort()` without a comparator uses too) and the average is rounded with
  `Math.round(x * 100) / 100`.
- Reading a `Map` held in a class field copies it in the generated code, so `this.counts.get(word)`
  costs a copy of the whole map per word. Output is exact, but on large inputs this program is far
  slower in Rust than in Node (about 14 s against 0.3 s on 4.4 MB of text). Keep hot collections
  in locals until the compiler borrows field reads.
