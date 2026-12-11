# xml-build

Builds the two XML parts every Office Open XML package (`.docx`, `.xlsx`, `.pptx`) starts with,
`[Content_Types].xml` and `_rels/.rels`, using [`@xmldom/xmldom`](https://github.com/xmldom/xmldom)'s
`DOMImplementation`, `createElementNS`, `setAttribute`, comments and `XMLSerializer`. The package is
**compiled from its own, unmodified JavaScript source** (`--compile-package @xmldom/xmldom`) into
the same Rust module; the output is byte-identical to Node running the real package.

| File | What it is |
|---|---|
| [`ts/package-parts.ts`](ts/package-parts.ts) | The program (compiled) |
| [`ts/main.ts`](ts/main.ts) | Node driver |
| [`package.json`](package.json) | Installs `@xmldom/xmldom` 0.9.12 into this example |
| [`generated/package_parts.rs`](generated/package_parts.rs) | What ts-to-rust generated (committed; about 4,300 lines, most of it xmldom) |
| [`rust/src/main.rs`](rust/src/main.rs) | Rust host crate |
| [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) | The licenses of the npm packages in the generated module |

## TypeScript

```ts
import { DOMImplementation, XMLSerializer } from '@xmldom/xmldom';

export function contentTypes(parts: readonly Part[]): string {
  const doc = new DOMImplementation().createDocument(CONTENT_TYPES_NS, 'Types', null);
  const types = doc.documentElement!;
  // ... <Default> entries
  for (const part of parts) {
    const entry = doc.createElementNS(CONTENT_TYPES_NS, 'Override');
    entry.setAttribute('PartName', part.name);
    entry.setAttribute('ContentType', part.contentType);
    types.appendChild(entry);
  }
  return DECLARATION + new XMLSerializer().serializeToString(doc);
}
```

Converted with:

```sh
node bin/ts-to-rust.mjs --project examples/xml-build/tsconfig.json \
  --input examples/xml-build/ts/package-parts.ts --output examples/xml-build/generated/package_parts.rs \
  --compile-package @xmldom/xmldom
```

## Rust

```rust
pub struct Part { pub name: Vec<u16>, pub content_type: Vec<u16> }
pub fn content_types(parts: &[Part]) -> Result<Vec<u16>, Error>;
pub fn package_relationships(main_part: Vec<u16>, title: Vec<u16>) -> Result<Vec<u16>, Error>;
pub fn word_package(title: Vec<u16>) -> Result<Vec<u16>, Error>;
```

```rust
let parts = [
    part("/xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"),
    part("/xl/worksheets/sheet1.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"),
];
println!("{}", String::from_utf16_lossy(&package_parts::content_types(&parts)?));
```

The functions return `Result` because xmldom's DOM methods can throw a `DOMException`.

## Output

`node examples/run.mjs xml-build` (long lines shortened here):

```text
[Content_Types].xml
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="..."/>...</Types>

_rels/.rels
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><!-- Quarterly report: Q3 & Q4 --><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>...</Relationships>
```

## Notes

- The compiler looks for compiled packages only inside the project (the tsconfig's folder), so this
  example has its own `package.json`; `run.mjs` runs `npm ci` here when `node_modules` is missing.
- xmldom's `DOMParser` does not compile yet, so the example builds XML rather than parsing it.
- A callback parameter cannot be destructured yet (`forEach(([type, target], index) => ...)`), so
  the tuple is destructured in the body.
