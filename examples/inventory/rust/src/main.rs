// Rust host: the same program as ts/main.ts, calling the module generated from ts/inventory.ts.
// Generated code: keep it as emitted, and allow the runtime helpers and TypeScript-named
// re-exports this host does not use.
#[rustfmt::skip]
#[allow(dead_code, unused_imports)]
#[path = "../../generated/inventory.rs"]
mod inventory;

use inventory::__tsr_error::Error;

fn utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn text(units: &[u16]) -> String {
    String::from_utf16_lossy(units)
}

fn main() -> Result<(), Error> {
    println!("{}", text(&inventory::simulate()?));

    // `throw` in TypeScript is an `Err` here; its Display is JavaScript's `String(error)`.
    let stock = inventory::inventory_new();
    let book = inventory::book_new(
        utf16("BK-900"),
        utf16("Rust in Action"),
        3999.0,
        2.0,
        utf16("McNamara"),
    );
    inventory::inventory_add(&stock, &book, inventory::utc(2026.0, 3.0, 3.0, Some(9.0)))?;
    if let Err(error) = inventory::inventory_take(
        &stock,
        utf16("BK-900"),
        5.0,
        inventory::utc(2026.0, 3.0, 3.0, Some(10.0)),
    ) {
        println!("caller caught: {error}");
    }
    let value = inventory::inventory_value_on(&stock, inventory::utc(2026.0, 3.0, 3.0, Some(11.0)));
    println!("stock value: {}", text(&inventory::format_cents(value)));
    Ok(())
}

// The embedding program chooses the allocator: mimalloc by default (the `mimalloc` feature),
// the system allocator with `--no-default-features`.
#[cfg(feature = "mimalloc")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;
