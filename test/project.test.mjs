import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { auditProjects } from '../src/project.mjs';

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'tsr-project-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}
const compilerOptions = { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true };
const fakeEmit = ir => { assert.equal(ir.version, 1); return '// accepted'; };

test('audits all members of a referenced multi-package project deterministically', t => {
  const root = fixture(t, {
    'tsconfig.json': { files: [], references: [{ path: './packages/a' }, { path: './packages/b' }] },
    'packages/a/tsconfig.json': { include: ['src/**/*'], compilerOptions: { ...compilerOptions, composite: true, paths: { '@local/*': ['./src/*'] } } },
    'packages/a/src/index.ts': 'import { limit } from "@local/threshold"; export function add(n: number): number { return n + limit; }',
    'packages/a/src/threshold.ts': 'export const limit: number = 2;',
    'packages/b/tsconfig.json': { include: ['src/**/*'], compilerOptions: { ...compilerOptions, composite: true } },
    'packages/b/src/index.ts': 'export const value: number = 3;',
  });
  const config = [join(root, 'tsconfig.json')];
  const report = auditProjects(config, fakeEmit);
  assert.equal(report.status, 'passed', JSON.stringify(report));
  assert.equal(report.projects.length, 3);
  assert.deepEqual(report.sources.map(s => s.path), ['packages/a/src/index.ts', 'packages/a/src/threshold.ts', 'packages/b/src/index.ts']);
  assert.equal(report.dependencies[0].to, 'packages/a/src/threshold.ts');
  assert.equal(report.dependencies[0].status, 'resolved');
  assert.deepEqual(report, auditProjects(config, fakeEmit));
});

test('reports distinct skipped, unsupported, unresolved, and emitter failures', t => {
  const root = fixture(t, {
    'tsconfig.json': { include: ['src/**/*'], exclude: ['src/excluded.ts'], compilerOptions },
    'src/ok.ts': 'export const two: number = 2;',
    'src/needed.ts': 'import { answer } from "./missing"; export const n: number = answer;',
    'src/classes.ts': 'export class Example<T> { value?: T }',
    'src/excluded.ts': 'export const one: number = 1;',
  });
  const report = auditProjects([join(root, 'tsconfig.json')], () => { throw new Error('sample emitter failure'); });
  assert.equal(report.status, 'blocked');
  assert.deepEqual(Object.fromEntries(report.sources.map(source => [source.path, source.status])), {
    'src/classes.ts': 'unsupported', 'src/excluded.ts': 'excluded', 'src/needed.ts': 'type-error', 'src/ok.ts': 'emit-error',
  });
  assert.deepEqual(report.dependencies[0], { project: 'tsconfig.json', from: 'src/needed.ts', specifier: './missing',
    kind: 'import', to: null, status: 'unresolved' });
  assert.equal(report.diagnostics[0].code, 'TS2307');
});

test('does not confuse a package declaration with a complete runtime dependency', t => {
  const root = fixture(t, {
    'tsconfig.json': { include: ['src/**/*'], compilerOptions: { ...compilerOptions, module: 'NodeNext', moduleResolution: 'NodeNext' } },
    'package.json': { type: 'module' },
    'src/index.ts': 'import { count } from "fixture-dep"; export function result(): number { return count; }',
    'node_modules/fixture-dep/package.json': { name: 'fixture-dep', type: 'module', exports: { '.': { types: './index.d.ts', import: './index.js' } } },
    'node_modules/fixture-dep/index.d.ts': 'export declare const count: number;',
    'node_modules/fixture-dep/index.js': 'export const count = 1;',
  });
  const report = auditProjects([join(root, 'tsconfig.json')], fakeEmit);
  assert.equal(report.status, 'blocked');
  assert.deepEqual(report.dependencies.map(edge => [edge.to, edge.status]),
    [['node_modules/fixture-dep/index.d.ts', 'runtime-declaration-only']]);
});

// The project's program is lowered as it stands; a file refused that way is converted alone, with
// the rewrites and packages of an ordinary conversion.
test('the source sweep converts what a conversion of the file converts', t => {
  const root = fixture(t, {
    'tsconfig.json': { include: ['src/**/*'], compilerOptions: { ...compilerOptions, noUncheckedIndexedAccess: true } },
    'src/writes.ts': `export function place(at: number): string {
      const seen: number[] = [1, 2];
      const held = { seen };
      held.seen[at] = 5;
      return held.seen.join();
    }`,
    'src/shapes.ts': 'import { area } from "shapes"; export function size(w: number): number { return area(w, 2); }',
    'node_modules/shapes/package.json': { name: 'shapes', version: '1.0.0', main: 'index.js', types: 'index.d.ts' },
    'node_modules/shapes/index.js': 'exports.area = function (w, h) { return w * h; };',
    'node_modules/shapes/index.d.ts': 'export declare function area(w: number, h: number): number;',
  });
  const config = [join(root, 'tsconfig.json')];
  const statuses = report => Object.fromEntries(report.sources.filter(source => source.root).map(source => [source.path, source.status]));
  const without = auditProjects(config, fakeEmit);
  assert.deepEqual(statuses(without), { 'src/shapes.ts': 'unsupported', 'src/writes.ts': 'converted' });
  const report = auditProjects(config, fakeEmit, { packages: { compilePackages: ['shapes'] } });
  assert.equal(report.status, 'passed', JSON.stringify(report));
  assert.deepEqual(statuses(report), { 'src/shapes.ts': 'converted', 'src/writes.ts': 'converted' });
});

test('CLI writes only a report on a blocked mixed project', t => {
  const root = fixture(t, {
    'tsconfig.json': { include: ['*.ts'], compilerOptions },
    'index.ts': 'export class Example<T> { value?: T }',
    'previous.rs': 'do not overwrite\n',
  });
  const result = spawnSync(process.execPath, [resolve('bin/ts-to-rust.mjs'), 'project', '--project', 'tsconfig.json',
    '--report', 'audit.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(readFileSync(join(root, 'audit.json'), 'utf8')).status, 'blocked');
  assert.deepEqual(readdirSync(root).sort(), ['audit.json', 'index.ts', 'previous.rs', 'tsconfig.json']);
  assert.equal(readFileSync(join(root, 'previous.rs'), 'utf8'), 'do not overwrite\n');
});
test('explicit inventory attempts orphan files but still blocks missing normal configuration', t => {
  const root = fixture(t, {
    'packages/a/tsconfig.json': { files: ['src/index.ts'], compilerOptions },
    'packages/a/src/index.ts': 'export const configured: number = 1;',
    'other.ts': 'export const orphan: number = 9;',
  });
  const report = auditProjects([join(root, 'packages/a/tsconfig.json')], fakeEmit,
    { root, inventory: ['packages/a/src/index.ts', 'other.ts', 'absent.ts'] });
  assert.equal(report.mode, 'audit');
  assert.equal(report.status, 'blocked');
  assert.deepEqual(report.sources.map(s => [s.path, s.status]), [
    ['absent.ts', 'excluded'], ['other.ts', 'converted'], ['other.ts', 'excluded'], ['packages/a/src/index.ts', 'converted'],
  ]);
});

test('CLI verifies a fully supported project through the actual native emitter without staging Rust', t => {
  const root = fixture(t, {
    'tsconfig.json': { include: ['*.ts'], compilerOptions },
    'first.ts': 'export const first: number = 1;',
    'second.ts': 'import { first } from "./first"; export function second(): number { return first * 2; }',
    'inventory.json': ['first.ts', 'second.ts'],
  });
  const run = () => spawnSync(process.execPath, [resolve('bin/ts-to-rust.mjs'), 'project', '--project', 'tsconfig.json',
    '--root', '.', '--inventory', 'inventory.json', '--report', 'audit.json'], { cwd: root, encoding: 'utf8' });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const firstReport = readFileSync(join(root, 'audit.json'), 'utf8');
  const report = JSON.parse(firstReport);
  assert.equal(report.mode, 'audit');
  assert.equal(report.status, 'passed');
  assert.deepEqual(report.sources.map(source => source.status), ['converted', 'converted']);
  assert.equal(run().status, 0);
  assert.equal(readFileSync(join(root, 'audit.json'), 'utf8'), firstReport);
  assert.deepEqual(readdirSync(root).sort(), ['audit.json', 'first.ts', 'inventory.json', 'second.ts', 'tsconfig.json']);
});

test('package entry points convert with their compiled packages, as separately deployed modules', t => {
  const root = fixture(t, {
    'tsconfig.json': { include: ['src/**/*'], compilerOptions },
    'src/units.ts': 'export function twips(points: number): number { return points * 20; }',
    'src/shapes.ts': 'import { area } from "shapes"; export function size(w: number): number { return area(w, 2); }',
    'src/broken.ts': 'export class Example<T> { value?: T }',
    'node_modules/shapes/package.json': { name: 'shapes', version: '1.0.0', main: 'index.js', types: 'index.d.ts' },
    'node_modules/shapes/index.js': 'exports.area = function (w, h) { return w * h; };',
    'node_modules/shapes/index.d.ts': 'export declare function area(w: number, h: number): number;',
  });
  const config = [join(root, 'tsconfig.json')];
  const entries = ['src/units.ts', 'src/shapes.ts', 'src/broken.ts'].map(path => join(root, path));
  // Without the package, the entry importing it fails; with it, only the unsupported entry blocks.
  const without = auditProjects(config, fakeEmit, { entries, entriesOnly: true });
  assert.deepEqual(Object.fromEntries(without.entries.map(entry => [entry.path, entry.status])),
    { 'src/broken.ts': 'unsupported', 'src/shapes.ts': 'unsupported', 'src/units.ts': 'converted' });
  assert.match(without.entries.find(entry => entry.path === 'src/shapes.ts').diagnostic, /--compile-package/u);
  const report = auditProjects(config, fakeEmit, { entries, entriesOnly: true, packages: { compilePackages: ['shapes'] } });
  assert.equal(report.status, 'blocked');
  assert.deepEqual(report.sources, []);
  assert.deepEqual(Object.fromEntries(report.entries.map(entry => [entry.path, entry.status])),
    { 'src/broken.ts': 'unsupported', 'src/shapes.ts': 'converted', 'src/units.ts': 'converted' });
  const passed = auditProjects(config, fakeEmit, { entries: entries.slice(0, 2), entriesOnly: true, packages: { compilePackages: ['shapes'] } });
  assert.equal(passed.status, 'passed', JSON.stringify(passed));
  assert.throws(() => auditProjects(config, fakeEmit, { entriesOnly: true }), /--entries-only requires/u);
});
