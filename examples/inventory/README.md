# inventory

A small stock-keeping model: an abstract class with two subclasses and an overridden method,
`Error` subclasses, `throw`/`try`/`catch`, `Date` in UTC, records, a `Map` of class instances and
a hand-written JSON report.

| File | What it is |
|---|---|
| [`ts/inventory.ts`](ts/inventory.ts) | The program (compiled) |
| [`ts/main.ts`](ts/main.ts) | Node driver |
| [`generated/inventory.rs`](generated/inventory.rs) | What ts-to-rust generated (committed) |
| [`rust/src/main.rs`](rust/src/main.rs) | Rust host crate |

## TypeScript

```ts
export class OutOfStockError extends InventoryError {
  constructor(sku: string, requested: number, available: number) {
    super(`${sku}: requested ${requested}, only ${available} in stock`);
    this.name = 'OutOfStockError';
  }
}

export class Perishable extends Item {
  // ...
  /** Half price within three days of the best-before date, free (to clear) after it. */
  priceOn(day: Date): number {
    const daysLeft = Math.floor((this.bestBefore.getTime() - day.getTime()) / DAY_MS);
    if (daysLeft < 0) return 0;
    if (daysLeft <= 3) return Math.round(this.unitCents / 2);
    return this.unitCents;
  }
}

export class Inventory {
  private readonly items = new Map<string, Item>();
  private readonly movements: Movement[] = [];

  take(sku: string, count: number, at: Date): void {
    const item = this.items.get(sku);
    if (item === undefined) throw new InventoryError(`unknown SKU ${sku}`);
    if (!Number.isInteger(count) || count <= 0) throw new RangeError(`invalid count ${count}`);
    if (count > item.quantity) throw new OutOfStockError(sku, count, item.quantity);
    item.quantity -= count;
    this.movements.push({ sku, change: -count, at });
  }
  // ...
}
```

## Rust

Each class hierarchy is one shared handle type (`Arc<RwLock<..>>`); a function that can throw
returns `Result`, whose error's `Display` is JavaScript's `String(error)`:

```rust
pub type Item = self::__tsr_object::Handle<ItemTsrObject>;
pub type Book = Item;
pub fn book_new(sku: Vec<u16>, name: Vec<u16>, unit_cents: f64, quantity: f64, author: Vec<u16>) -> Item;
pub fn inventory_take(this: &Inventory, sku: Vec<u16>, count: f64, at: Date) -> Result<(), Error>;
pub fn utc(year: f64, month: f64, day: f64, hour: Option<f64>) -> Date;
pub fn simulate() -> Result<Vec<u16>, Error>;
```

```rust
let stock = inventory::inventory_new();
let book = inventory::book_new(utf16("BK-900"), utf16("Rust in Action"), 3999.0, 2.0, utf16("McNamara"));
inventory::inventory_add(&stock, &book, inventory::utc(2026.0, 3.0, 3.0, Some(9.0)))?;
if let Err(error) = inventory::inventory_take(&stock, utf16("BK-900"), 5.0, inventory::utc(2026.0, 3.0, 3.0, Some(10.0))) {
    println!("caller caught: {error}");
}
```

## Output

`node examples/run.mjs inventory`:

```text
ok    take 3 x BK-001
ok    take 12 x PR-100
error OutOfStockError: BK-002: requested 9, only 5 in stock
error InventoryError: unknown SKU XX-999
error RangeError: invalid count 2.5
ok    take 5 x BK-002
error InventoryError: duplicate SKU BK-001
{
  "asOf": "2026-03-02T18:00:00.000Z",
  "totalValue": 575.91,
  "items": [
    { "sku": "BK-001", "category": "book", "quantity": 9, "price": 39.99, "author": "Klabnik & Nichols" },
    { "sku": "BK-002", "category": "book", "quantity": 0, "price": 44.50, "author": "Cherny" },
    { "sku": "PR-100", "category": "perishable", "quantity": 18, "price": 12.00, "bestBefore": "2026-03-05" },
    { "sku": "PR-200", "category": "perishable", "quantity": 8, "price": 0.00, "bestBefore": "2026-03-01" }
  ],
  "movements": [
    "2026-03-02T08:00:00.000Z BK-001 +12",
    ...
    "2026-03-02T14:00:00.000Z BK-002 -5"
  ]
}
caller caught: OutOfStockError: BK-900: requested 5, only 2 in stock
stock value: 79.98
```

## Notes

- Dates are built with `Date.UTC` so the timestamps and output are deterministic across host time
  zones (local-time `Date` operations are also supported; see [Dates](../../docs/language/dates.md#local-time)).
- The report is formatted by hand for a compact custom layout (`JSON.stringify` is supported for
  records, arrays, primitives and `Date`s, though not for class instances; see
  [Strings and regular expressions](../../docs/language/strings.md#jsonstringify)).
