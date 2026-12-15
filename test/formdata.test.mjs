import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';
import { httpFixture as fixture, matchesNode } from './support/host.mjs';

const SOURCE = `
export function formDataOps(): string {
  const fd = new FormData();
  const alias = fd;
  fd.append('a', '1');
  fd.append('b', '2');
  fd.append('a', '3');
  fd.append('c', '4');

  const before = [
    String(fd === alias),
    String(fd.has('a')),
    String(fd.has('missing')),
    String(fd.get('a')),
    String(fd.get('missing')),
    fd.getAll('a').join(','),
  ].join('/');

  fd.set('a', '99');
  fd.delete('b');
  fd.set('d', '5');

  const pairs: string[] = [];
  for (const [k, v] of fd) pairs.push(k + '=' + v);
  const keys: string[] = [];
  for (const k of fd.keys()) keys.push(k);
  const vals: string[] = [];
  for (const v of fd.values()) vals.push(String(v));
  const each: string[] = [];
  fd.forEach((v, k, owner) => {
    each.push(k + ':' + String(v) + ':' + String(owner === fd));
  });

  return [
    before,
    pairs.join(','),
    keys.join(','),
    vals.join(','),
    each.join(','),
    fd.getAll('a').join(','),
  ].join('|');
}
`;

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    target: 'ESNext',
    module: 'ESNext',
    moduleResolution: 'Bundler',
  },
  include: ['*.ts'],
});

test('FormData operations and iteration match JavaScript', async t => {
  await compareAwaited(t, SOURCE, ['formDataOps'], {
    'tsconfig.json': TSCONFIG,
  });
});

test('FormData works as Response and fetch body', async t => {
  const base = await fixture(t);
  await matchesNode(t, `
const BASE = ${JSON.stringify(base)};
export async function formDataFetch(): Promise<string> {
  const fd = new FormData();
  fd.append('user', 'ada');
  fd.append('role', 'admin');
  const res = new Response(fd);
  const ct = res.headers.get('content-type') ?? '';
  const body = await res.text();
  const hasBoundary = ct.startsWith('multipart/form-data; boundary=');
  const hasUser = body.includes('name="user"') && body.includes('ada');
  const hasRole = body.includes('name="role"') && body.includes('admin');

  const fetched = await fetch(BASE + '/echo', { method: 'POST', body: fd });
  const echoed = await fetched.text();
  const parts = echoed.split(' ');
  const sentCt = parts[1] ?? '';
  const sentBody = Buffer.from(parts[parts.length - 1] ?? '', 'hex').toString('utf8');
  return [
    String(hasBoundary),
    String(hasUser),
    String(hasRole),
    String(fetched.status),
    String(sentCt.startsWith('multipart/form-data;')),
    String(sentBody.includes('name="user"') && sentBody.includes('ada')),
    String(sentBody.includes('name="role"') && sentBody.includes('admin')),
  ].join('|');
}
`);
});
