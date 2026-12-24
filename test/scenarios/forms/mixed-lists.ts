// Lists of values and lists of them, flattened and filtered.
interface Tag { name: string; children: Child[] }
type Child = Tag | string;
type Loose = Child | Child[] | false | null | undefined;

const tag = (name: string, ...children: Loose[]): Tag =>
  ({ name, children: children.flat().filter((child): child is Child => child !== null && child !== undefined && child !== false) });

export function trees(): string {
  const shared = tag('i', 'x');
  const tree = tag('ul', ['a', 'b'].map(text => tag('li', text)), false, shared, [shared, 'z'], undefined, null);
  shared.children.push('late');
  return JSON.stringify(tree) + (tree.children[2] === tree.children[3]) + (tree.children[2] === shared);
}

export function flattened(): string {
  const items: (string | number | null)[] = [1, null, 'b'];
  const all: (string | number | null | undefined | (string | number | null)[])[] = ['a', items, null, undefined, 2];
  const flat = all.flat();
  items.push(5);
  const words = flat.filter((one): one is string | number => one !== null && one !== undefined);
  return JSON.stringify(flat) + flat.map(one => String(one)).join() + words.join('|') + flat.length;
}

function kinds(list: string | (string | number)[]): string {
  if (typeof list === 'string') return list;
  list.push('end');
  return list.map(one => typeof one).join();
}
export function wider(): string { return kinds([1, 2].map(n => n + 1)) + kinds('s') + kinds(['a', 'b'].filter(s => s > 'a')); }
