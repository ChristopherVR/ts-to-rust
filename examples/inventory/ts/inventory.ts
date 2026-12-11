// A small stock-keeping model: an item hierarchy, typed errors, UTC dates and a JSON report.

const DAY_MS = 24 * 60 * 60 * 1000;

export class InventoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InventoryError';
  }
}

export class OutOfStockError extends InventoryError {
  constructor(sku: string, requested: number, available: number) {
    super(`${sku}: requested ${requested}, only ${available} in stock`);
    this.name = 'OutOfStockError';
  }
}

export abstract class Item {
  constructor(
    readonly sku: string,
    readonly name: string,
    protected readonly unitCents: number,
    public quantity: number,
  ) {}

  abstract get category(): string;

  /** Unit price in cents on the given day. */
  priceOn(_day: Date): number {
    return this.unitCents;
  }
}

export class Book extends Item {
  constructor(sku: string, name: string, unitCents: number, quantity: number, readonly author: string) {
    super(sku, name, unitCents, quantity);
  }

  get category(): string {
    return 'book';
  }
}

export class Perishable extends Item {
  constructor(sku: string, name: string, unitCents: number, quantity: number, readonly bestBefore: Date) {
    super(sku, name, unitCents, quantity);
  }

  get category(): string {
    return 'perishable';
  }

  /** Half price within three days of the best-before date, free (to clear) after it. */
  priceOn(day: Date): number {
    const daysLeft = Math.floor((this.bestBefore.getTime() - day.getTime()) / DAY_MS);
    if (daysLeft < 0) return 0;
    if (daysLeft <= 3) return Math.round(this.unitCents / 2);
    return this.unitCents;
  }
}

export interface Movement {
  sku: string;
  change: number;
  at: Date;
}

export class Inventory {
  private readonly items = new Map<string, Item>();
  private readonly movements: Movement[] = [];

  add(item: Item, at: Date): void {
    if (this.items.has(item.sku)) throw new InventoryError(`duplicate SKU ${item.sku}`);
    this.items.set(item.sku, item);
    this.movements.push({ sku: item.sku, change: item.quantity, at });
  }

  take(sku: string, count: number, at: Date): void {
    const item = this.items.get(sku);
    if (item === undefined) throw new InventoryError(`unknown SKU ${sku}`);
    if (!Number.isInteger(count) || count <= 0) throw new RangeError(`invalid count ${count}`);
    if (count > item.quantity) throw new OutOfStockError(sku, count, item.quantity);
    item.quantity -= count;
    this.movements.push({ sku, change: -count, at });
  }

  valueOn(day: Date): number {
    let cents = 0;
    for (const item of this.items.values()) cents += item.priceOn(day) * item.quantity;
    return cents;
  }

  report(day: Date): string {
    const lines: string[] = [];
    for (const item of this.items.values()) {
      const extra = item instanceof Book ? `, "author": "${item.author}"`
        : item instanceof Perishable ? `, "bestBefore": "${item.bestBefore.toISOString().slice(0, 10)}"` : '';
      lines.push(`    { "sku": "${item.sku}", "category": "${item.category}", "quantity": ${item.quantity}, ` +
        `"price": ${formatCents(item.priceOn(day))}${extra} }`);
    }
    const history = this.movements.map(m => `    "${m.at.toISOString()} ${m.sku} ${m.change > 0 ? '+' : ''}${m.change}"`);
    return [
      '{',
      `  "asOf": "${day.toISOString()}",`,
      `  "totalValue": ${formatCents(this.valueOn(day))},`,
      '  "items": [',
      lines.join(',\n'),
      '  ],',
      '  "movements": [',
      history.join(',\n'),
      '  ]',
      '}',
    ].join('\n');
  }
}

export function formatCents(cents: number): string {
  const whole = Math.floor(cents / 100);
  return `${whole}.${String(cents % 100).padStart(2, '0')}`;
}

export function utc(year: number, month: number, day: number, hour = 0): Date {
  return new Date(Date.UTC(year, month - 1, day, hour));
}

/** Runs a day of trading; failed requests are logged and skipped, as a service would. */
export function simulate(): string {
  const inventory = new Inventory();
  const opened = utc(2026, 3, 2, 8);
  inventory.add(new Book('BK-001', 'The Rust Programming Language', 3999, 12, 'Klabnik & Nichols'), opened);
  inventory.add(new Book('BK-002', 'Programming TypeScript', 4450, 5, 'Cherny'), opened);
  inventory.add(new Perishable('PR-100', 'Espresso beans 1kg', 2400, 30, utc(2026, 3, 5)), opened);
  inventory.add(new Perishable('PR-200', 'Sourdough loaf', 650, 8, utc(2026, 3, 1)), opened);

  const log: string[] = [];
  const requests: [string, number][] = [['BK-001', 3], ['PR-100', 12], ['BK-002', 9], ['XX-999', 1], ['PR-100', 2.5], ['BK-002', 5]];
  let hour = 9;
  for (const [sku, count] of requests) {
    try {
      inventory.take(sku, count, utc(2026, 3, 2, hour++));
      log.push(`ok    take ${count} x ${sku}`);
    } catch (error) {
      log.push(`error ${error}`);
    }
  }
  try {
    inventory.add(new Book('BK-001', 'Duplicate', 100, 1, 'Nobody'), utc(2026, 3, 2, 17));
  } catch (error) {
    log.push(`error ${error}`);
  }
  return `${log.join('\n')}\n${inventory.report(utc(2026, 3, 2, 18))}`;
}
