# ts-to-rust Output Exception

Copyright (C) 2026 ChristopherVR

ts-to-rust is licensed under the GNU General Public License, version 3 only
(see [LICENSE](LICENSE)). As the copyright holder, I grant the following additional
permission under section 7 of that license.

## Additional permission

The output of ts-to-rust is not covered by the GNU General Public License, and you may
use, modify, distribute and license it under terms of your choice, including
proprietary terms, without any obligation under this license.

"Output" means everything ts-to-rust produces when you run it, including:

- the Rust source code, crates, manifests (such as `Cargo.toml` and `.deps.toml` files)
  and other files it generates from your input;
- the runtime support code that ts-to-rust copies or embeds into that generated output
  (for example its date, map, async, error and interop runtime modules), even though
  that code is also part of ts-to-rust's own source; and
- any program, library or binary built from that output.

Your input stays yours: compiling your TypeScript or JavaScript with ts-to-rust does not
place your code, or the code generated from it, under the GNU General Public License.

## Third-party code

This permission concerns ts-to-rust's own code. Third-party code that ts-to-rust embeds
into its output (in interop mode, parts of Node.js and some npm packages under the MIT
license), and packages you compile or bundle into it, keep their own licenses; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## What remains under the GPL

This permission does not cover ts-to-rust itself. The compiler, its frontends,
emitter, tooling, tests and documentation in this repository remain licensed under
GPL-3.0-only. If you distribute ts-to-rust, a modified version of it, or a work based
on it (for example a fork of the compiler, or a tool that incorporates its source), you
must do so under GPL-3.0-only, which requires making the corresponding source code
available.

If you modify ts-to-rust, you may extend this exception to your version of it, but you
are not obliged to do so; if you do not wish to, delete this exception from your version.
