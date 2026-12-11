interface Def { readonly operand: Uint8Array; readonly items: readonly number[]; readonly nested: { readonly list: string[] } }

function make(n: number): Def {
  return { operand: new Uint8Array([n, n + 1, 255]), items: [n, n * 2], nested: { list: ['a', String(n)] } };
}

function total(def: Def): number {
  const o = def.operand;
  const items = def.items;
  const { list } = def.nested;
  const { items: again, operand } = def;
  let sum = 0;
  for (const byte of o) sum += byte;
  for (const item of items) sum += item;
  return sum + o.length * 1000 + list.length + (o[1] ?? -1) + again.length * 10000 + (operand[0] ?? 0) * 100000;
}

export function aliases(): string {
  const def = make(3);
  const held = { copy: [...def.items] };
  return [total(def), total(make(250)), held.copy.length].join(',');
}
