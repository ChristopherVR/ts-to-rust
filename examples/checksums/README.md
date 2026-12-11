# checksums

CRC-32 (zip, PNG), Adler-32 (zlib) and base64 over `Uint8Array`, plus a benchmark of the
generated Rust against Node on large buffers.

| File | What it is |
|---|---|
| [`ts/checksums.ts`](ts/checksums.ts) | The program (compiled) |
| [`ts/main.ts`](ts/main.ts) | Node driver (test vectors, benchmark) |
| [`generated/checksums.rs`](generated/checksums.rs) | What ts-to-rust generated (committed) |
| [`rust/src/main.rs`](rust/src/main.rs) | Rust host crate |

## TypeScript

```ts
const CRC_TABLE: Uint32Array = makeCrcTable();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
```

## Rust

`Uint8Array` parameters are borrowed slices, numbers are `f64`, and the table is a lazily built
static:

```rust
pub fn crc32(data: &[u8]) -> f64;
pub fn adler32(data: &[u8]) -> f64;
pub fn base64(data: &[u8]) -> Vec<u16>;
pub fn hex32(value: f64) -> Vec<u16>;

static CRC_TABLE: LazyLock<Vec<u32>> = LazyLock::new(make_crc_table);
```

```rust
let bytes = sample.as_bytes();
println!("crc32={}", String::from_utf16_lossy(&checksums::hex32(checksums::crc32(bytes))));
```

## Output

`node examples/run.mjs checksums`:

```text
""                                             crc32=00000000 adler32=00000001 base64=
"a"                                            crc32=e8b7be43 adler32=00620062 base64=YQ==
"abc"                                          crc32=352441c2 adler32=024d0127 base64=YWJj
"Wikipedia"                                    crc32=adaac02e adler32=11e60398 base64=V2lraXBlZGlh
"The quick brown fox jumps over the lazy dog"  crc32=414fa339 adler32=5bdc0fda base64=VGhlIHF1aWNrIGJyb3duIGZv... (60 chars)
"naïve café ☕"                                 crc32=69f00c9c adler32=41620802 base64=bmHDr3ZlIGNhZsOpIOKYlQ==
1 MiB pattern                                  crc32=158987c5 adler32=023e76c4 base64=AJ482ngXtVPxjy7MaginReOB... (1398104 chars)
```

## Benchmark

`node examples/run.mjs checksums --bench` checks the results on a 64 MiB buffer and times each
function, best of five runs (release build, Rust 1.99.0, Node 24.14.1, AMD Ryzen 7 9800X3D,
Windows 11; the machine was not otherwise idle, so treat these as rough):

| | Node | Rust (generated) |
|---|---|---|
| `crc32`, 64 MiB | 110-125 ms (~550 MiB/s) | 680-770 ms (~90 MiB/s) |
| `adler32`, 64 MiB | 40-45 ms (~1500 MiB/s) | 195-205 ms (~320 MiB/s) |
| `base64`, 16 MiB | 730-830 ms (~20 MiB/s) | 1690-1930 ms (~9 MiB/s) |

**The generated code is slower than V8 here**, by 2 to 6 times. The output is exact, but every
`number` is an `f64`: each integer operator converts to a 32-bit integer and back, and each element
read checks that the `f64` index is an integral in-bounds number, where V8's JIT keeps such loops
in 32-bit integer registers. `base64` also allocates for every string concatenation. Tight integer
loops are the weakest case for the compiler today; see the [parallel](../parallel) example for
floating-point code, where single-threaded Rust and Node are on par and threads add the rest.
