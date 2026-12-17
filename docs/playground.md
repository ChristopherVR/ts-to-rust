---
title: Playground
description: Convert TypeScript to Rust in the browser and see each stage of the conversion.
sidebar: false
aside: false
outline: false
editLink: false
pageClass: pg-page
---

# Playground

Write TypeScript, open a folder or pick an example, and the compiler converts it to Rust in your
browser. **Breakdown** shows each stage: the files TypeScript checked, the intermediate
representation (IR) the front end produced, the Rust the emitter wrote and the runtime parts it
embedded, with the time each took. When a stage rejects the program, it shows where and why,
and the position is marked in the editor.

<ClientOnly>
  <TsPlayground />
</ClientOnly>

## What runs here

<PipelineDiagram />

The playground runs the same compiler as the command line, built for the browser:

- **The front end** (`src/`, with TypeScript 5.9.3) is bundled for a Web Worker, over an
  in-memory file system holding your files, TypeScript's library files and the compiler's own
  declarations of the Node.js and host APIs.
- **The emitter** is the native Rust emitter (`native/src/`) compiled to WebAssembly. It gets the
  same IR the command line pipes to `ts-to-rust-emit` and returns the same Rust: the tests
  convert the [examples](./examples.md) here and require exactly the module the command line
  wrote.
- **Stop** terminates the Worker, which ends any conversion at once.
- **Share link** puts your files in the address, compressed, after the `#`. Browsers never
  send that part to a server.

Conversion uses `--target node` unless you pick `browser`, and a `tsconfig.json` at the top of
your files as `--project`. Files are relative to one folder: `import { area } from './shapes'`
in `main.ts` reads `shapes.ts` beside it.

## What it does not do

- **npm packages.** There is no `node_modules`: an import of a package fails with TypeScript's
  "cannot find module" and a note. Relative imports and the Node.js modules the host layer
  provides (`node:fs`, `node:path`, ...) work. Packages need the command line
  ([Modules and packages](./modules/index.md)).
- **Compile-time evaluation.** Module data the compiler evaluates while converting (a table
  computed with `Math.sin`, decorators; see [Module data and state](./language/module-data.md))
  needs a separate JavaScript realm, which a browser cannot give it synchronously. Such programs
  stop with that reason; the command line converts them. The same goes for
  `import.meta.resolve`, which needs Node.js's resolver.
- **Running the Rust.** The playground converts; it does not compile or run the output. Download
  the module and add it to a crate as described in
  [Generated code and embedding](./generated-code.md).

The first conversion loads the compiler: a few megabytes, cached by the browser afterwards.
