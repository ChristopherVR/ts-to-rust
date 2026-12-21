import assert from 'node:assert/strict';
import { test } from 'node:test';
import { success, workspace } from './support/compare.mjs';

test('named library exports keep transitive declarations and drop unrelated DOM dependencies', t => {
  const { write, run, read, compile } = workspace(t);
  write('entry.ts', "export { publicRead as read, validate } from './barrel';");
  write('barrel.ts', "export * from './lib'; export * from './dom';");
  write('dom.ts', "export const parser = new DOMParser();");
  write('data.ts', "export interface Options { scale: number } export const amount = 3; export const dom = document;");
  write('lib.ts', `
    import { amount as factor, type Options, dom } from './data';
    import { parser } from './dom';
    class Model {
      constructor(readonly n: number) {}
      scaled(opts: Options): number { return this.n * opts.scale; }
      render(): Document { return parser.parseFromString('', 'text/xml'); }
    }
    export function validate(n: number): void { if (n < 0) throw new Error("negative"); }
    const scale = factor;
    function value(n: number): number { return new Model(n).scaled({scale}); }
    export { value as publicRead };
    export function body(): HTMLElement { return dom.body; }
  `);
  assert.notEqual(compile().status, 0);
  success(compile(['--isolated-exports']));
  assert.doesNotMatch(read('generated.rs'), /DOMParser|HTMLElement/u);
  write('main.rs', `#[allow(dead_code)] mod generated;
    fn main() {
      assert_eq!(generated::read(7.0), 21.0);
      generated::validate(7.0).unwrap();
      assert!(generated::validate(-1.0).is_err());
    }`);
  success(run('rustc', ['--edition=2024', 'main.rs', '-o', 'check.exe']));
  success(run('./check.exe', []));
});

test('isolation still checks the original module and fails closed on live unsupported dependencies', t => {
  const { write, compile } = workspace(t);
  const isolate = () => compile(['--isolated-exports']);
  write('entry.ts', "export { value } from './lib';");
  write('lib.ts', 'const unused: string = 9; export const value = 5;');
  assert.match(isolate().stderr, /TS2322/u);
  write('lib.ts', 'export function value(): Document { return document; }');
  assert.notEqual(isolate().status, 0);
  write('entry.ts', "export * from './lib';");
  assert.match(isolate().stderr, /named re-exports/u);
});
