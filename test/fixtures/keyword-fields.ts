interface Item {
  readonly type: number;
  readonly name: string;
  readonly match?: string;
  readonly self: boolean;
}

function make(type: number, name: string): Item {
  return { type, name, self: type > 1 };
}

function describe(item: Item): string {
  const { type } = item;
  const match = item.match ?? '-';
  return item.name + ':' + type + ':' + match + ':' + item.self;
}

export function keywords(): string {
  const b = make(2, 'b');
  const items: Item[] = [make(1, 'a'), { ...b, match: 'm' }, { type: 3, name: 'c', self: false }];
  return items.map(describe).join(',') + ' ' + items.filter(item => item.type > 1).length;
}

type Shape = { readonly type: 'square'; readonly side: number } | { readonly type: 'label'; readonly text: string };

function show(shape: Shape): string {
  switch (shape.type) {
    case 'square': return 'square ' + shape.side * shape.side;
    case 'label': return 'label ' + shape.text;
  }
}

export function unions(): string {
  const shapes: Shape[] = [{ type: 'square', side: 3 }, { type: 'label', text: 'x' }];
  return shapes.map(show).join(',');
}
