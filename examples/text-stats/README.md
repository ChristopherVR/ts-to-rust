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

## Benchmark

`node examples/run.mjs text-stats --bench` also runs `analyze` on the sample repeated 3,000 times
(4.4 MB, 816,000 words), best of ten runs (release build, Rust 1.99.0, Node 24.14.1, AMD Ryzen 7
9800X3D, Windows 11, on a heavily loaded machine, so treat these as rough):

| | Node | Rust (generated) |
|---|---|---|
| `analyze`, 4.4 MB | 123-184 ms | 104-128 ms |

The generated code reads each line's matches in place, moves each line from `split` into
`addLine` instead of copying it, compares `line.trim() === ''` without building the trimmed
string, and runs `this.words++` and the `counts` update under one lock with one hash lookup.

## Notes

- The tie-breaking comparator uses `<` (UTF-16 code-unit order, matching `sort()` without a
  comparator) and the average is rounded with `Math.round(x * 100) / 100` to omit trailing zeros
  (both ASCII `localeCompare` and `toFixed` are also supported; see
  [Strings](../../docs/language/strings.md) and [Numbers](../../docs/language/numbers.md)).
- `this.counts.get(word)` and `this.counts.set(word, ...)` work on the field in place (the key is
  evaluated first, then the lookup runs under the object's lock), and `set` copies `word` only
  when it is a new key; see [Classes](../../docs/language/classes.md#collections-in-fields).
