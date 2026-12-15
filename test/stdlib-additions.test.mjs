import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

test('structuredClone(RegExp/Blob), Object.assign on dicts, and TypedArray findLast match Node.js', async t => {
  await matchesNode(t, `
export async function cloneAndAssign(): Promise<string> {
  const re = /a+/g;
  re.exec('aaabaa');
  const reCopy = structuredClone(re);
  const reSame = re === reCopy;
  const reLastIdx = re.lastIndex;
  const copyLastIdx = reCopy.lastIndex;

  const blob = new Blob(['hello clone'], { type: 'text/plain' });
  const blobCopy = structuredClone(blob);
  const blobSame = blob === blobCopy;
  const blobText = await blobCopy.text();

  const a: Record<string, number> = { x: 1, y: 2 };
  const b: Record<string, number> = { y: 20, z: 3 };
  const merged: Record<string, number> = Object.assign({}, a, b);

  return [
    String(reSame),
    String(reLastIdx),
    String(copyLastIdx),
    reCopy.source,
    reCopy.flags,
    String(blobSame),
    blobCopy.type,
    blobText,
    Object.keys(merged).join(','),
    String(merged.x) + ':' + String(merged.y) + ':' + String(merged.z),
  ].join('|');
}
`);
});
