// A record a Map, an array or a local still holds becomes a dynamic value: the same object.
type User = { id: string; name: string; note?: string; at: { x: number } };
interface Ctx { body: unknown }

export function changedThroughEither(): string {
  const users = new Map<string, User>([['1', { id: '1', name: 'Ann', at: { x: 1 } }]]);
  const ctx: Ctx = { body: users.get('1') };
  const view = ctx.body as Record<string, unknown>;
  view['name'] = 'Zed';
  view['note'] = 'late';
  (view['at'] as Record<string, unknown>)['x'] = 7;
  return JSON.stringify([...users.values()]) + Object.keys(users.get('1')!).join() + String(view['id']);
}

export function sameObject(): string {
  const users: User[] = [{ id: '1', name: 'Ann', at: { x: 1 } }, { id: '2', name: 'Bob', at: { x: 2 } }];
  const first: Ctx = { body: users[0] };
  const again: Ctx = { body: users[0] };
  const other: Ctx = { body: users[1] };
  return [first.body === again.body, first.body === other.body, first.body === users[0]].join();
}

export function listed(): string {
  const users = new Map<string, User>([['1', { id: '1', name: 'Ann', at: { x: 1 } }]]);
  const ctx: Ctx = { body: null };
  ctx.body = [...users.values()].filter(user => user.name !== '');
  const list = ctx.body as Record<string, unknown>[];
  list[0]!['name'] = 'Zed';
  return JSON.stringify([...users.values()]);
}
