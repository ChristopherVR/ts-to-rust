import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
interface Stop { color: string; position: number }

function pair(stops: readonly Stop[]): Stop[] | undefined {
  if (stops.length !== 2) return undefined;
  return stops.map(stop => ({ color: stop.color + '!', position: stop.position / 2 }));
}
function every(stops: readonly Stop[]): Stop[] {
  return stops.map(stop => ({ color: stop.color, position: stop.position }));
}
function choose(stops: readonly Stop[]): Stop[] {
  return pair(stops) ?? every(stops);
}

export function fresh(): string {
  const one = [{ color: 'a', position: 10 }];
  const two = [...one, { color: 'b', position: 20 }];
  return [choose(one), choose(two)].map(list => list.map(stop => stop.color + stop.position).join(' ')).join(';');
}
`;

test('a ?? b of two fresh array results is a fresh result', async t => {
  await compareStrings(t, SOURCE, ['fresh']);
});
