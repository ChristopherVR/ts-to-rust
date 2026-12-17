// Canvas 2D with `--target browser` (native/src/host/canvas.rs): natively on tiny-skia, checked
// against Node.js drawing the same program on @napi-rs/canvas (Skia) with `document`, `Path2D`
// and `ImageData` provided; on wasm32 against Chromium's own canvas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { build } from 'esbuild';
import { dependencies, runRust, success, workspace } from './support/host.mjs';
import { compareWasm } from './support/wasm.mjs';

const require = createRequire(import.meta.url);
const napi = require.resolve('@napi-rs/canvas');
const { createCanvas, Image } = require('@napi-rs/canvas');

// The browser globals a canvas program uses, on @napi-rs/canvas.
const BROWSER = `const napi = require(${JSON.stringify(napi)});
const withBlobs = canvas => {
  canvas.toBlob = (callback, type) => setTimeout(() => callback(new Blob([canvas.toBuffer('image/png')], { type: 'image/png' })), 0);
  canvas.convertToBlob = async () => new Blob([canvas.toBuffer('image/png')], { type: 'image/png' });
  return canvas;
};
globalThis.document = { createElement: tag => { if (tag !== 'canvas') throw new Error(tag); return withBlobs(napi.createCanvas(300, 150)); } };
globalThis.OffscreenCanvas = function (width, height) { return withBlobs(napi.createCanvas(width, height)); };
globalThis.Path2D = napi.Path2D;
globalThis.ImageData = napi.ImageData;
`;

// An ES module, as support/host.mjs's SHOW_JS is.
const SHOW = names => `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
${BROWSER}const app = require('./bundle.cjs');
for (const name of ${JSON.stringify(names)}) {
  let line;
  try { line = String(await app[name]()); } catch (error) { line = '<' + error.name + ': ' + error.message + '>'; }
  console.log(name + ': ' + line);
}
`;

const lines = text => new Map(text.replace(/\r\n/gu, '\n').trim().split('\n').map(line => {
  const at = line.indexOf(': ');
  return [line.slice(0, at), line.slice(at + 2)];
}));

// The RGBA pixels of a PNG data URL.
async function decode(url) {
  assert.match(url, /^data:image\/png;base64,/u);
  const image = new Image();
  const loaded = new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
  image.src = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  await loaded;
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, data: context.getImageData(0, 0, image.width, image.height).data };
}

// Two renderings agree where Skia and tiny-skia agree: pixel for pixel but for anti-aliased
// edges, where coverage may round differently.
async function sameImage(actual, expected, label) {
  const [a, b] = [await decode(actual), await decode(expected)];
  assert.deepEqual([a.width, a.height], [b.width, b.height], `${label}: size`);
  let edges = 0;
  let total = 0;
  for (let index = 0; index < a.data.length; index += 4) {
    const difference = Math.max(...[0, 1, 2, 3].map(channel => Math.abs(a.data[index + channel] - b.data[index + channel])));
    total += difference;
    if (difference > 4) edges += 1;
    assert.ok(difference <= 128, `${label}: pixel ${index / 4} differs by ${difference}`);
  }
  const pixels = a.data.length / 4;
  assert.ok(edges / pixels < 0.03, `${label}: ${edges} of ${pixels} pixels differ by more than 4`);
  assert.ok(total / pixels < 1.5, `${label}: mean difference ${total / pixels}`);
}

// Compiles `source` for the browser target and runs its exports natively and in Node.js on
// @napi-rs/canvas. Lines whose export name starts with `image` are PNG data URLs, compared
// pixel by pixel; the others must match exactly.
async function matchesCanvas(t, source, browserOnly = {}) {
  const space = workspace(t, ['--target', 'browser']);
  space.write('entry.ts', source);
  await build({ absWorkingDir: space.root, entryPoints: ['entry.ts'], outfile: 'bundle.cjs', bundle: true,
    platform: 'node', format: 'cjs', logLevel: 'silent' });
  const names = Object.keys(createRequire(join(space.root, 'entry.ts'))('./bundle.cjs'));
  space.write('show.mjs', SHOW(names));
  const node = lines(success(space.run(process.execPath, ['show.mjs'])));
  success(space.compile());
  const rust = lines(success(runRust(space.read('generated.rs'), dependencies(space), names, space.root)));
  for (const name of names) {
    // Where @napi-rs/canvas differs from browsers, the browsers' behavior is the expectation.
    const expected = Object.hasOwn(browserOnly, name) ? browserOnly[name] : node.get(name);
    if (name.startsWith('image')) await sameImage(rust.get(name), expected, name);
    else assert.equal(rust.get(name), expected, name);
  }
  return { space, rust };
}

const SURFACE = `
function surface(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no 2d context');
  return context;
}
const pixel = (context: CanvasRenderingContext2D, x: number, y: number): string =>
  Array.from(new Uint8Array(context.getImageData(x, y, 1, 1).data)).join(',');
`;

test('canvas shapes, transforms, clips and compositing match Skia', async t => {
  await matchesCanvas(t, `${SURFACE}
export function imageShapes(): string {
  const context = surface(160, 120);
  context.fillStyle = '#3366cc';
  context.fillRect(10, 10, 60, 40);
  context.globalAlpha = 0.5;
  context.fillStyle = 'rgb(255 128 0)';
  context.beginPath();
  context.arc(70, 50, 25, 0, Math.PI, false);
  context.fill();
  context.globalAlpha = 1;
  context.save();
  context.translate(110, 40);
  context.rotate(Math.PI / 6);
  context.scale(2, 1);
  context.strokeStyle = 'green';
  context.lineWidth = 3;
  context.lineJoin = 'round';
  context.beginPath();
  context.moveTo(-10, -10);
  context.lineTo(10, -10);
  context.quadraticCurveTo(15, 0, 10, 10);
  context.bezierCurveTo(5, 20, -5, 20, -10, 10);
  context.closePath();
  context.stroke();
  context.restore();
  context.beginPath();
  context.ellipse(40, 90, 30, 15, 0.4, 0, 2 * Math.PI);
  context.fillStyle = 'rgba(200, 0, 100, 0.75)';
  context.fill();
  context.clearRect(20, 20, 10, 10);
  context.save();
  context.beginPath();
  context.rect(100, 70, 40, 40);
  context.clip();
  context.fillStyle = 'purple';
  context.beginPath();
  context.arc(120, 90, 30, 0, 2 * Math.PI);
  context.fill();
  context.restore();
  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = '#eeeeee';
  context.fillRect(0, 0, 160, 120);
  return context.canvas.toDataURL('image/png');
}
export function samples(): string {
  const context = surface(40, 40);
  context.fillStyle = '#123456';
  context.fillRect(5, 5, 20, 20);
  context.globalAlpha = 0.5;
  context.fillStyle = 'red';
  context.fillRect(15, 15, 20, 20);
  return [pixel(context, 10, 10), pixel(context, 20, 20), pixel(context, 30, 30), pixel(context, 2, 2),
    pixel(context, -5, 3)].join(' ');
}
export function imageDashes(): string {
  const context = surface(100, 60);
  context.lineWidth = 4;
  context.lineCap = 'round';
  context.setLineDash([10, 6]);
  context.beginPath();
  context.moveTo(10, 30);
  context.lineTo(90, 30);
  context.stroke();
  return context.canvas.toDataURL();
}
`);
});

test('canvas gradients, Path2D and drawImage match Skia', async t => {
  await matchesCanvas(t, `${SURFACE}
export function imageGradients(): string {
  const context = surface(200, 100);
  const linear = context.createLinearGradient(0, 0, 100, 0);
  linear.addColorStop(0, 'red');
  linear.addColorStop(0.5, 'yellow');
  linear.addColorStop(1, 'rgba(0, 0, 255, 0.5)');
  context.fillStyle = linear;
  context.fillRect(0, 0, 100, 100);
  const radial = context.createRadialGradient(150, 50, 5, 150, 50, 45);
  radial.addColorStop(0, 'white');
  radial.addColorStop(1, 'darkgreen');
  context.fillStyle = radial;
  context.beginPath();
  context.arc(150, 50, 45, 0, 2 * Math.PI);
  context.fill();
  return context.canvas.toDataURL('image/png');
}
export function imagePaths(): string {
  const context = surface(120, 120);
  const path = new Path2D('M10 10 h80 v80 h-80 Z M30 30 h40 v40 h-40 Z');
  context.fillStyle = 'teal';
  context.fill(path, 'evenodd');
  const triangle = new Path2D();
  triangle.moveTo(60, 95);
  triangle.lineTo(110, 115);
  triangle.lineTo(10, 115);
  triangle.closePath();
  const both = new Path2D(triangle);
  both.addPath(new Path2D('M100 10 L115 25'));
  context.save();
  context.scale(1, 0.9);
  context.strokeStyle = 'black';
  context.lineWidth = 2;
  context.stroke(both);
  context.restore();
  return context.canvas.toDataURL();
}
export function imageDraw(): string {
  const source = surface(40, 40);
  source.fillStyle = 'orange';
  source.fillRect(0, 0, 20, 20);
  source.fillStyle = 'navy';
  source.fillRect(20, 20, 20, 20);
  const context = surface(120, 60);
  context.drawImage(source.canvas, 0, 0);
  context.drawImage(source.canvas, 40, 0, 20, 20);
  context.drawImage(source.canvas, 20, 20, 20, 20, 70, 10, 40, 40);
  return context.canvas.toDataURL();
}
`);
});

test('canvas state, ImageData and blobs match browsers', async t => {
  await matchesCanvas(t, `${SURFACE}
export function state(): string {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return 'none';
  const seen: string[] = [String(canvas.width), String(canvas.height), context.fillStyle as string, String(context.lineWidth),
    context.lineCap, context.lineJoin, context.globalCompositeOperation, context.font];
  context.fillStyle = 'red';
  seen.push(context.fillStyle as string);
  context.fillStyle = 'rgba(0, 0, 255, 0.5)';
  seen.push(context.fillStyle as string);
  context.fillStyle = 'not a color';
  seen.push(context.fillStyle as string);
  context.lineWidth = -1;
  context.globalAlpha = 2;
  context.lineCap = 'round';
  context.lineCap = 'bogus' as CanvasLineCap;
  seen.push(String(context.lineWidth), String(context.globalAlpha), context.lineCap);
  context.setLineDash([1, 2, 3]);
  seen.push(context.getLineDash().join('/'));
  canvas.width = 20;
  seen.push(String(canvas.width), String(canvas.height), context.lineCap, context.fillStyle as string);
  return seen.join(' ');
}
export function pixels(): string {
  const context = surface(4, 4);
  const image = context.createImageData(2, 2);
  // As upstream's tiff-to-png: a clamped copy of decoded RGBA bytes.
  const rgba = new Uint8ClampedArray(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 10, 20, 30, 255]));
  image.data.set(rgba);
  context.putImageData(image, 1, 1);
  const read = context.getImageData(0, 0, 4, 4);
  const fresh = new ImageData(3, 1);
  return [String(read.width), String(read.height), Array.from(new Uint8Array(read.data)).join(','), String(fresh.width),
    String(fresh.height), Array.from(new Uint8Array(fresh.data)).join(',')].join(' ');
}
export async function blobs(): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = 8;
  canvas.height = 8;
  const blob = await new Promise<Blob | undefined>(resolve => {
    canvas.toBlob(made => resolve(made ?? undefined), 'image/png');
  });
  const offscreen = new OffscreenCanvas(5, 5);
  const context = offscreen.getContext('2d');
  if (!context) return 'none';
  context.fillRect(0, 0, 5, 5);
  const converted = await offscreen.convertToBlob({ type: 'image/png' });
  const head = Array.from((await converted.bytes()).slice(0, 4)).join(',');
  return [blob === undefined ? 'none' : blob.type, String(blob !== undefined && blob.size > 0), converted.type, head].join(' ');
}
export function errors(): string {
  const context = surface(10, 10);
  const name = (run: () => void): string => {
    try { run(); return 'none'; } catch (error) { return (error as Error).name; }
  };
  const gradient = context.createLinearGradient(0, 0, 1, 0);
  return [name(() => gradient.addColorStop(2, 'red')), name(() => gradient.addColorStop(0, 'nope')),
    name(() => context.arc(0, 0, -1, 0, 1)), name(() => context.createImageData(0, 1)),
    name(() => context.createRadialGradient(0, 0, -1, 0, 0, 1))].join(' ');
}
`, {
    // Browsers throw DOMExceptions here (@napi-rs/canvas throws other errors for some).
    errors: 'IndexSizeError SyntaxError IndexSizeError IndexSizeError IndexSizeError',
  });
});

test('canvas text needs fonts, which compiled code has only in a browser', async t => {
  const space = workspace(t, ['--target', 'browser']);
  space.write('entry.ts', `${SURFACE}
export function text(): string {
  const context = surface(10, 10);
  context.font = '12px serif';
  try { context.fillText('hi', 0, 10); return 'drawn'; } catch (error) { return (error as Error).name + ' ' + context.font; }
}`);
  success(space.compile());
  const rust = lines(success(runRust(space.read('generated.rs'), dependencies(space), ['text'], space.root)));
  assert.equal(rust.get('text'), 'NotSupportedError 12px serif');
});

test('canvas globals exist only for the browser target', async t => {
  const space = workspace(t);
  space.write('entry.ts', `export function kinds(): string { return [typeof document, typeof window, typeof globalThis.document].join(' '); }
export function draw(): string { const canvas = document.createElement('canvas'); return String(canvas.width); }`);
  const result = space.compile();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /document.*--target browser/u);
  const browser = workspace(t, ['--target', 'browser']);
  browser.write('entry.ts', `export function kinds(): string {
  return [typeof document, typeof window, typeof OffscreenCanvas, typeof Path2D, typeof document.createElement].join(' ');
}`);
  success(browser.compile());
  const rust = lines(success(runRust(browser.read('generated.rs'), dependencies(browser), ['kinds'], browser.root)));
  assert.equal(rust.get('kinds'), 'object object function function function');
});

test('wasm32: canvas draws on the browser\'s own canvas', async t => {
  await compareWasm(t, `export async function run(): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = 20;
  canvas.height = 20;
  const context = canvas.getContext('2d');
  if (!context) return 'no context';
  context.fillStyle = '#204080';
  context.fillRect(0, 0, 10, 20);
  const gradient = context.createLinearGradient(10, 0, 20, 0);
  gradient.addColorStop(0, 'white');
  gradient.addColorStop(1, 'black');
  context.fillStyle = gradient;
  context.fill(new Path2D('M10 0 h10 v20 h-10 Z'));
  context.font = '10px sans-serif';
  const measured = context.measureText('wide text').width > 0;
  const center = Array.from(new Uint8Array(context.getImageData(5, 5, 1, 1).data)).join(',');
  let error = 'none';
  try { gradient.addColorStop(2, 'red'); } catch (caught) { error = (caught as Error).name; }
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(made => resolve(made), 'image/png'));
  const kind = blob === null ? 'none' : blob.type;
  return [center, String(context.fillStyle), String(measured), error, kind, canvas.toDataURL().slice(0, 22)].join(' ');
}`, 'run', { target: 'browser',
    expected: 'result "32,64,128,255 [object CanvasGradient] true IndexSizeError image/png data:image/png;base64,"' });
});
