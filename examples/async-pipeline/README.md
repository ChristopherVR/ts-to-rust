# async-pipeline

An async fetch-and-process pipeline over simulated network calls: `async`/`await`,
`Promise.all`, `Promise.race`, `setTimeout`, `queueMicrotask`, `.then` and `try`/`catch`/`finally`
across `await`. Every step is logged, so the order in which microtasks, continuations and timers
run is visible, and it is the same as Node's.

| File | What it is |
|---|---|
| [`ts/pipeline.ts`](ts/pipeline.ts) | The program (compiled) |
| [`ts/main.ts`](ts/main.ts) | Node driver |
| [`generated/pipeline.rs`](generated/pipeline.rs) | What ts-to-rust generated (committed) |
| [`rust/src/main.rs`](rust/src/main.rs) | Rust host crate |

## TypeScript

```ts
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(() => resolve(), ms));
}

async function download(log: EventLog, source: Source): Promise<string> {
  log.add(`request ${source.name}`);
  await sleep(source.latencyMs);
  log.add(`response ${source.name} (${source.latencyMs} ms)`);
  if (source.body === '') throw new Error(`empty response from ${source.name}`);
  return source.body;
}

export async function runPipeline(): Promise<string> {
  const log = new EventLog();
  log.add('start');
  setTimeout(() => log.add('timer(0) fires'), 0);
  queueMicrotask(() => log.add('microtask runs before any timer'));
  void Promise.resolve().then(() => log.add('then() callback'));

  const counts = await Promise.all(SOURCES.map(source => process(log, source)));
  // ... Promise.race, then a failing download inside try/catch/finally
  return log.format();
}
```

## Rust

Async functions become Rust `async` blocks on an embedded, std-only event loop. The exported
`runPipeline` is a synchronous wrapper that runs the loop until no job or timer is left:

```rust
pub fn run_pipeline() -> Result<Vec<u16>, Error> {
    self::__tsr_async::run(__tsr_async_run_pipeline)
}
```

```rust
match pipeline::run_pipeline() {
    Ok(report) => println!("{}", String::from_utf16_lossy(&report)),
    Err(error) => eprintln!("pipeline failed: {error}"),
}
```

## Output

`node examples/run.mjs async-pipeline`:

```text
 1. start
 2. request alpha
 3. request beta
 4. request gamma
 5. microtask runs before any timer
 6. then() callback
 7. timer(0) fires
 8. response beta (10 ms)
 9. parsed beta: 2 words
10. response gamma (25 ms)
11. parsed gamma: 6 words
12. response alpha (40 ms)
13. parsed alpha: 4 words
14. all sources done: 4 + 2 + 6 = 12 words
15. race won by fast mirror
16. request broken
17. response broken (1 ms)
18. recovered from Error: empty response from broken
19. cleanup
```

## Notes

- Timers run on a virtual clock: when only timers are left, the clock jumps to the next one. The
  order is Node's, but the Rust program finishes at once instead of waiting about 80 ms.
- Each thread has its own event loop, so a host can run independent pipelines on separate threads.
- A module-level `events: string[]` that functions push to is not supported (module state cannot
  hold collections yet), so the log is a small class passed along. `setTimeout(resolve, ms)` must
  be written `setTimeout(() => resolve(), ms)`: `resolve` can only be called, not passed as a value.
