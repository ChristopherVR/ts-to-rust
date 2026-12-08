# Module-resolution parity

The compiler checks supported TypeScript module graphs and emits standalone Rust. It does not run project build scripts, bundler configuration, or imported code during conversion.

## Select the same environment as your bundler

Pass the project's `tsconfig.json` using `--project`. For a bundler-style ESM project, set `moduleResolution` to `Bundler` and use `customConditions` to match the environment conditions your actual bundler enables, such as `browser` or `node`. Export-map key order controls precedence if several keys match. The order in which you list the active conditions does not change that precedence.

For each trusted local installed package whose TypeScript source should be included, pass `--allow-package PACKAGE`. Use the package name, not the import subpath. The compiler can translate checked direct source targets; it does not infer a Rust implementation from a declaration-only API or run the package's JavaScript. Package and private specifier resolution must agree with the type checker. The analyzer checks all visited modules for unsupported effects, even if only one export gets used.

~~~sh
node bin/ts-to-rust.mjs --project tsconfig.browser.json --allow-package @example/metrics --input src/entry.ts --output generated.rs
~~~

## What the tests prove

The same TypeScript fixtures are bundled and executed with pinned esbuild, webpack, and Vite. They select separate browser and Node targets, and exercise named package subpath exports, private package imports, a TypeScript path alias, and multiple active conditions. The generated Rust is compiled and executed, and its result must match each JavaScript bundle. Bundler configurations for the fixtures are explicit: in particular the Vite SSR test bundles the dependency instead of delegating its resolution to Node.

This is a tested contract for those module shapes, not universal bundler compatibility. Bundler-specific plugins and aliases configured outside tsconfig, CommonJS, dynamic imports, arbitrary side effects or value cycles, and divergent type/runtime implementations are not silently emulated. Do not use the generated crate as a replacement for an unsupported project until the relevant behavior is covered by a parity fixture.

Configuration references: [TypeScript module resolution](https://www.typescriptlang.org/docs/handbook/modules/reference.html), [esbuild conditions](https://esbuild.github.io/api/#conditions), [webpack condition names](https://webpack.js.org/configuration/resolve/#resolveconditionnames), [Vite shared options](https://vite.dev/config/shared-options#resolve-conditions), and [Vite SSR options](https://vite.dev/config/ssr-options).