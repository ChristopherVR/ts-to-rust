// Dictionaries whose type names some of their keys, and patterns that take one apart.
type Props = Record<string, string | number | boolean | (() => void)>;
type Keyed = Props & { key?: string; size?: number };

function split(props: Keyed | null, log: string[]): Props {
  const { key, size: width, ...rest } = props ?? {};
  log.push(`${key}/${width === undefined ? 'none' : width + 1}`);
  rest['added'] = true;
  return rest;
}
export function members(): string {
  const log: string[] = [];
  const props: Keyed = { b: 1, key: 'k', size: 2, a: 'x', '7': false };
  const rest = split(props, log);
  const none = split(null, log), some = split({ q: 1 }, log);
  if (props.key) log.push(props.key.toUpperCase());
  props.key = 'other';
  delete props.size;
  log.push(`${'key' in props}${'size' in props}${props.size}`);
  return log.concat([rest, none, some, props].map(one => JSON.stringify(one))).join(' ');
}

export function rests(): string {
  const all: Record<string, number> = { a: 1, 'b c': 2, '3': 3, d: 4 };
  const { a, 'b c': b, missing, ...others } = all;
  others['a'] = 9;
  all['d'] = 5;
  return `${a}${b}${missing}${JSON.stringify(others)}${JSON.stringify(all)}`;
}

// A function is left out of an object, and is null in an array.
export function functions(): string {
  const run = () => {};
  const held: Props = { run, a: 1, last: run }, only: Props = { run };
  const list: (string | (() => void))[] = [run, 'a'];
  return JSON.stringify(held) + JSON.stringify(only, null, 2) + JSON.stringify(list) + (held['run'] === only['run']) + (held['a'] === only['a']);
}

// The keys are listed once, and those gone by their turn are passed over.
export function walked(): string {
  const box: { items: Record<string, number> } = { items: { a: 1, b: 2, c: 3, d: 4 } };
  const kept = [box.items], seen: string[] = [];
  for (const key in box.items) {
    seen.push(key);
    if (key === 'a') { delete kept[0]!['b']; kept[0]!['e'] = 5; }
    if (key === 'c') box.items = { z: 1 };
  }
  return seen.join() + JSON.stringify(kept) + JSON.stringify(box);
}
