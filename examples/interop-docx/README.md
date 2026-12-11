# interop-docx

Reads [`chart.docx`](chart.docx) with [`jszip`](https://github.com/Stuk/jszip) and the chart part
with [`@xmldom/xmldom`](https://github.com/xmldom/xmldom), then writes the package again with
`generateAsync`. Both packages **stay JavaScript** (`--interop-package`): they are bundled into the
generated module and run inside QuickJS, embedded in the Rust program, and the program calls them
through the types of their `.d.ts` files. Their promises, `setImmediate` calls and Node.js built-ins
(`Buffer`, `stream`, `events`) run on the program's own event loop, in Node's order; the output is
identical to Node running the real packages. See [interop mode](../../docs/modules/interop.md).

| File | What it is |
|---|---|
| [`ts/docx-summary.ts`](ts/docx-summary.ts) | The program (compiled) |
| [`ts/main.ts`](ts/main.ts) | Node driver |
| [`package.json`](package.json) | Installs `jszip` 3.10.2 and `@xmldom/xmldom` 0.9.12 into this example |
| [`generated/docx_summary.rs`](generated/docx_summary.rs) | What ts-to-rust generated (committed; the packages' JavaScript is inside it) |
| [`rust/src/main.rs`](rust/src/main.rs) | Rust host crate (depends on `rquickjs`) |
| [`chart.docx`](chart.docx) | The input: `e2e/docx/support/chart.docx` of ooxml-core (Apache-2.0), unchanged |
| [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) | The licenses of the npm packages in the generated module |

Converted with:

```sh
node bin/ts-to-rust.mjs --project examples/interop-docx/tsconfig.json \
  --input examples/interop-docx/ts/docx-summary.ts --output examples/interop-docx/generated/docx_summary.rs \
  --interop-package jszip --interop-package @xmldom/xmldom
```

## Rust

```rust
pub fn summarize(path: Vec<u16>) -> Result<Vec<u16>, Error>;
```

`summarize` is `async` in TypeScript; the generated function runs the event loop until the promise
settles, as the async examples do.

## Output

`node examples/run.mjs interop-docx`:

```text
9 parts
  word/theme/theme1.xml (8661 characters)
  word/charts/chart1.xml (8219 characters)
  word/charts/style1.xml (9666 characters)
  word/charts/colors1.xml (878 characters)
  word/charts/_rels/chart1.xml.rels (399 characters)
  word/document.xml (1186 characters)
  word/_rels/document.xml.rels (420 characters)
  [Content_Types].xml (878 characters)
  _rels/.rels (297 characters)
chart title: Sales by region
bar direction: col
series Sales: North=100, South=125, East=150, West=175 (total 550)
series Cost: North=60, South=70, East=80, West=90 (total 300)
document.xml round trip: identical
rewritten: 7808 bytes, 15 entries
```
