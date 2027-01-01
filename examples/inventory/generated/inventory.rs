// Converted from TypeScript by ts-to-rust.
// Cargo dependency (wasm32): wasm-bindgen = "=0.2.130"

// A small stock-keeping model: an item hierarchy, typed errors, UTC dates and a JSON report.

// Shapes the TypeScript had, which Rust's tools would remark on.
#![allow(
    clippy::duplicated_attributes,
    clippy::enum_variant_names,
    clippy::large_enum_variant,
    clippy::len_without_is_empty,
    clippy::match_single_binding,
    clippy::neg_cmp_op_on_partial_ord,
    clippy::no_effect,
    clippy::only_used_in_recursion,
    clippy::ptr_arg,
    clippy::same_item_push,
    clippy::unnecessary_operation,
    clippy::unnecessary_to_owned,
    clippy::useless_vec,
    clippy::wrong_self_convention,
    dead_code,
    path_statements,
    unused_assignments,
    unused_imports,
    unused_mut,
    unused_variables
)]

use self::__tsr_date::Date;
use self::__tsr_error::Error;
use self::__tsr_map::Map;
use self::__tsr_object::Handle;

/// `value?` inside a `try` block: leaves the block (`label`) with the error.
macro_rules! __tsr_catch {
    ($value:expr, $label:lifetime) => {
        match $value {
            Ok(value) => value,
            Err(error) => {
                break $label Err(From::from(error))
            }
        }
    };
}

/// The UTF-16 code units of a string literal, as JavaScript stores text.
macro_rules! js {
    ($text:literal) => {{
        const UNITS: &[u16] = &__tsr_utf16::<{ __tsr_utf16_len($text) }>($text);
        UNITS
    }};
}

const fn __tsr_utf16_len(text: &str) -> usize {
    let bytes = text.as_bytes();
    let (mut at, mut len) = (0, 0);
    while at < bytes.len() {
        // A character of four bytes takes two units; the later bytes of a character take none.
        len += if bytes[at] >= 0xF0 {
            2
        } else if bytes[at] & 0xC0 == 0x80 {
            0
        } else {
            1
        };
        at += 1;
    }
    len
}

const fn __tsr_utf16<const LEN: usize>(text: &str) -> [u16; LEN] {
    let bytes = text.as_bytes();
    let mut units = [0; LEN];
    let (mut at, mut len) = (0, 0);
    while at < bytes.len() {
        let first = bytes[at] as u32;
        let (size, mut code) = match first {
            0..=0x7F => (1, first),
            0x80..=0xDF => (2, first & 0x1F),
            0xE0..=0xEF => (3, first & 0x0F),
            _ => (4, first & 0x07),
        };
        let mut next = 1;
        while next < size {
            code = code << 6 | (bytes[at + next] & 0x3F) as u32;
            next += 1;
        }
        if code > 0xFFFF {
            units[len] = (0xD800 + ((code - 0x1_0000) >> 10)) as u16;
            units[len + 1] = (0xDC00 + ((code - 0x1_0000) & 0x3FF)) as u16;
            len += 2;
        } else {
            units[len] = code as u16;
            len += 1;
        }
        at += size;
    }
    units
}

/// The parts of a template or a `+` of strings, joined from left to right.
macro_rules! join_text {
    ($first:expr $(, $part:expr)+ $(,)?) => {{
        // (Text of its own is added to where it is, borrowed text is copied first.)
        let mut text: Vec<u16> = Into::into($first);
        $(text.extend_from_slice(&$part);)+
        text
    }};
}

#[derive(Clone, Debug, PartialEq)]
pub struct Movement {
    pub sku: Vec<u16>,
    pub change: f64,
    pub at: Date,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Tuple2 {
    pub _0: Vec<u16>,
    pub _1: f64,
}

/// A shared handle to an instance of a class in the `JsError` hierarchy.
pub type JsError = Handle<JsErrorTsrObject>;
pub type InventoryError = JsError;
pub type OutOfStockError = JsError;

/// Instances of the `JsError` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum JsErrorTsrObject {
    InventoryError {
        name: Vec<u16>,
        message: Vec<u16>,
        tsr_own_message: bool,
        tsr_cause: Option<Error>,
    },
    OutOfStockError {
        name: Vec<u16>,
        message: Vec<u16>,
        tsr_own_message: bool,
        tsr_cause: Option<Error>,
    },
}

impl JsErrorTsrObject {
    pub fn ref_name(&self) -> &Vec<u16> {
        match self {
            Self::InventoryError { name, .. } | Self::OutOfStockError { name, .. } => name,
        }
    }
    pub fn mut_name(&mut self) -> &mut Vec<u16> {
        match self {
            Self::InventoryError { name, .. } | Self::OutOfStockError { name, .. } => name,
        }
    }
    pub fn ref_message(&self) -> &Vec<u16> {
        match self {
            Self::InventoryError { message, .. } | Self::OutOfStockError { message, .. } => message,
        }
    }
    pub fn mut_message(&mut self) -> &mut Vec<u16> {
        match self {
            Self::InventoryError { message, .. } | Self::OutOfStockError { message, .. } => message,
        }
    }
    pub fn ref_tsr_own_message(&self) -> &bool {
        match self {
            Self::InventoryError {
                tsr_own_message, ..
            }
            | Self::OutOfStockError {
                tsr_own_message, ..
            } => tsr_own_message,
        }
    }
    pub fn mut_tsr_own_message(&mut self) -> &mut bool {
        match self {
            Self::InventoryError {
                tsr_own_message, ..
            }
            | Self::OutOfStockError {
                tsr_own_message, ..
            } => tsr_own_message,
        }
    }
    pub fn ref_tsr_cause(&self) -> &Option<Error> {
        match self {
            Self::InventoryError { tsr_cause, .. } | Self::OutOfStockError { tsr_cause, .. } => {
                tsr_cause
            }
        }
    }
    pub fn mut_tsr_cause(&mut self) -> &mut Option<Error> {
        match self {
            Self::InventoryError { tsr_cause, .. } | Self::OutOfStockError { tsr_cause, .. } => {
                tsr_cause
            }
        }
    }
}

impl Handle<JsErrorTsrObject> {
    pub fn name(&self) -> Vec<u16> {
        self.with(|o| o.ref_name().clone())
    }

    pub fn message(&self) -> Vec<u16> {
        self.with(|o| o.ref_message().clone())
    }

    pub fn tsr_cause(&self) -> Option<Error> {
        self.with(|o| o.ref_tsr_cause().clone())
    }
}

impl __tsr_object::Object for JsErrorTsrObject {}

/// A shared handle to an instance of a class in the `Item` hierarchy.
pub type Item = Handle<ItemTsrObject>;
pub type Book = Item;
pub type Perishable = Item;

/// Instances of the `Item` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum ItemTsrObject {
    Book {
        sku: Vec<u16>,
        name: Vec<u16>,
        unit_cents: f64,
        quantity: f64,
        author: Vec<u16>,
    },
    Perishable {
        sku: Vec<u16>,
        name: Vec<u16>,
        unit_cents: f64,
        quantity: f64,
        best_before: Date,
    },
}

impl ItemTsrObject {
    pub fn ref_sku(&self) -> &Vec<u16> {
        match self {
            Self::Book { sku, .. } | Self::Perishable { sku, .. } => sku,
        }
    }
    pub fn mut_sku(&mut self) -> &mut Vec<u16> {
        match self {
            Self::Book { sku, .. } | Self::Perishable { sku, .. } => sku,
        }
    }
    pub fn ref_name(&self) -> &Vec<u16> {
        match self {
            Self::Book { name, .. } | Self::Perishable { name, .. } => name,
        }
    }
    pub fn mut_name(&mut self) -> &mut Vec<u16> {
        match self {
            Self::Book { name, .. } | Self::Perishable { name, .. } => name,
        }
    }
    pub fn ref_unit_cents(&self) -> &f64 {
        match self {
            Self::Book { unit_cents, .. } | Self::Perishable { unit_cents, .. } => unit_cents,
        }
    }
    pub fn mut_unit_cents(&mut self) -> &mut f64 {
        match self {
            Self::Book { unit_cents, .. } | Self::Perishable { unit_cents, .. } => unit_cents,
        }
    }
    pub fn ref_quantity(&self) -> &f64 {
        match self {
            Self::Book { quantity, .. } | Self::Perishable { quantity, .. } => quantity,
        }
    }
    pub fn mut_quantity(&mut self) -> &mut f64 {
        match self {
            Self::Book { quantity, .. } | Self::Perishable { quantity, .. } => quantity,
        }
    }
    pub fn ref_author(&self) -> &Vec<u16> {
        match self {
            Self::Book { author, .. } => author,
            _ => unreachable!("field author of another class"),
        }
    }
    pub fn mut_author(&mut self) -> &mut Vec<u16> {
        match self {
            Self::Book { author, .. } => author,
            _ => unreachable!("field author of another class"),
        }
    }
    pub fn ref_best_before(&self) -> &Date {
        match self {
            Self::Perishable { best_before, .. } => best_before,
            _ => unreachable!("field bestBefore of another class"),
        }
    }
    pub fn mut_best_before(&mut self) -> &mut Date {
        match self {
            Self::Perishable { best_before, .. } => best_before,
            _ => unreachable!("field bestBefore of another class"),
        }
    }
}

impl Handle<ItemTsrObject> {
    pub fn sku(&self) -> Vec<u16> {
        self.with(|o| o.ref_sku().clone())
    }

    pub fn name(&self) -> Vec<u16> {
        self.with(|o| o.ref_name().clone())
    }

    pub fn unit_cents(&self) -> f64 {
        self.with(|o| *o.ref_unit_cents())
    }

    pub fn quantity(&self) -> f64 {
        self.with(|o| *o.ref_quantity())
    }

    pub fn author(&self) -> Vec<u16> {
        self.with(|o| o.ref_author().clone())
    }

    pub fn best_before(&self) -> Date {
        self.with(|o| o.ref_best_before().clone())
    }
}

impl __tsr_object::Object for ItemTsrObject {}

/// A shared handle to an instance of a class in the `Inventory` hierarchy.
pub type Inventory = Handle<InventoryTsrObject>;

/// Instances of the `Inventory` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum InventoryTsrObject {
    Inventory {
        items: Map<Vec<u16>, Item>,
        movements: Vec<Movement>,
    },
}

impl InventoryTsrObject {
    pub fn ref_items(&self) -> &Map<Vec<u16>, Item> {
        match self {
            Self::Inventory { items, .. } => items,
        }
    }
    pub fn mut_items(&mut self) -> &mut Map<Vec<u16>, Item> {
        match self {
            Self::Inventory { items, .. } => items,
        }
    }
    pub fn ref_movements(&self) -> &Vec<Movement> {
        match self {
            Self::Inventory { movements, .. } => movements,
        }
    }
    pub fn mut_movements(&mut self) -> &mut Vec<Movement> {
        match self {
            Self::Inventory { movements, .. } => movements,
        }
    }
}

impl Handle<InventoryTsrObject> {
    pub fn items(&self) -> Map<Vec<u16>, Item> {
        self.with(|o| o.ref_items().clone())
    }

    pub fn movements(&self) -> Vec<Movement> {
        self.with(|o| o.ref_movements().clone())
    }
}

impl __tsr_object::Object for InventoryTsrObject {}

const DAY_MS: f64 = 86400000.0;

pub fn inventory_error_new(message: Vec<u16>) -> JsError {
    Handle::new(JsErrorTsrObject::InventoryError {
        name: js!("InventoryError").to_vec(),
        message,
        tsr_own_message: true,
        tsr_cause: None,
    })
}

pub fn out_of_stock_error_new(sku: Vec<u16>, requested: f64, available: f64) -> JsError {
    let message_1: Vec<u16> = join_text!(
        sku.as_slice(),
        js!(": requested "),
        __tsr_int_ops::number_text(requested),
        js!(", only "),
        __tsr_int_ops::number_text(available),
        js!(" in stock")
    );
    Handle::new(JsErrorTsrObject::OutOfStockError {
        name: js!("OutOfStockError").to_vec(),
        message: message_1,
        tsr_own_message: true,
        tsr_cause: None,
    })
}

/// Unit price in cents on the given day.
pub fn item_price_on(this: &Item, __day: Date) -> f64 {
    this.unit_cents()
}

pub fn book_new(
    sku: Vec<u16>,
    name: Vec<u16>,
    unit_cents: f64,
    quantity: f64,
    author: Vec<u16>,
) -> Item {
    Handle::new(ItemTsrObject::Book {
        sku,
        name,
        unit_cents,
        quantity,
        author,
    })
}

pub fn book_get_category(_this: &Item) -> Vec<u16> {
    js!("book").to_vec()
}

pub fn perishable_new(
    sku: Vec<u16>,
    name: Vec<u16>,
    unit_cents: f64,
    quantity: f64,
    best_before: Date,
) -> Item {
    Handle::new(ItemTsrObject::Perishable {
        sku,
        name,
        unit_cents,
        quantity,
        best_before,
    })
}

pub fn perishable_get_category(_this: &Item) -> Vec<u16> {
    js!("perishable").to_vec()
}

/// Half price within three days of the best-before date, free (to clear) after it.
#[allow(clippy::manual_midpoint, clippy::manual_div_ceil)]
pub fn perishable_price_on(this: &Item, day: Date) -> f64 {
    let days_left: f64 = ((this.best_before().time() - day.time()) / DAY_MS).floor();
    if days_left < 0.0 {
        return 0.0;
    }
    if days_left <= 3.0 {
        return __tsr_int_ops::round(this.unit_cents() / 2.0);
    }
    this.unit_cents()
}

pub fn inventory_new() -> Inventory {
    Handle::new(InventoryTsrObject::Inventory {
        items: Map::<Vec<u16>, Item>::new(),
        movements: Vec::<Movement>::new(),
    })
}

#[allow(clippy::redundant_closure, clippy::redundant_closure_call)]
pub fn inventory_add(this: &Inventory, item: &Item, at: Date) -> Result<(), Error> {
    if __tsr_object::operand(item.sku().as_slice(), |__tsr_key| {
        this.with(|o| o.ref_items().has(__tsr_key))
    }) {
        return Err(__tsr_error_of(inventory_error_new(join_text!(
            js!("duplicate SKU "),
            item.sku()
        ))));
    }
    {
        let arg0 = item.sku();
        let arg1 = item.clone();
        this.with_mut(|o| {
            o.mut_items().set(arg0, arg1);
        })
    };
    {
        let arg0 = Movement {
            sku: item.sku(),
            change: item.quantity(),
            at: at.clone(),
        };
        this.with_mut(|o| o.mut_movements().push(arg0))
    };
    Ok(())
}

#[allow(clippy::unnecessary_unwrap)]
#[allow(
    clippy::let_unit_value,
    clippy::unit_arg,
    clippy::unit_cmp,
    clippy::nonminimal_bool,
    clippy::overly_complex_bool_expr
)]
pub fn inventory_take(this: &Inventory, sku: Vec<u16>, count: f64, at: Date) -> Result<(), Error> {
    let item: Option<Item> = this.with(|o| o.ref_items().get(sku.as_slice()));
    if item.is_none() {
        return Err(__tsr_error_of(inventory_error_new(join_text!(
            js!("unknown SKU "),
            sku
        ))));
    }
    if !(count.fract() == 0.0) || count <= 0.0 {
        return Err(Error::new(
            "RangeError",
            join_text!(js!("invalid count "), __tsr_int_ops::number_text(count)),
        ));
    }
    if count > item.as_ref().expect("value is not undefined").quantity() {
        return Err(__tsr_error_of(out_of_stock_error_new(
            sku.clone(),
            count,
            item.as_ref().expect("value is not undefined").quantity(),
        )));
    }
    item.as_ref()
        .expect("value is not undefined")
        .with_mut(|o| *o.mut_quantity() -= count);
    {
        let arg0 = Movement {
            sku: sku.clone(),
            change: -count,
            at: at.clone(),
        };
        this.with_mut(|o| o.mut_movements().push(arg0))
    };
    Ok(())
}

pub fn inventory_value_on(this: &Inventory, day: Date) -> f64 {
    let mut cents: f64 = 0.0;
    for item in this.items().values() {
        cents += item_price_on_dyn(item, day.clone()) * item.quantity();
    }
    cents
}

#[allow(
    clippy::manual_clamp,
    clippy::branches_sharing_code,
    clippy::needless_range_loop
)]
pub fn inventory_report(this: &Inventory, day: Date) -> Result<Vec<u16>, Error> {
    let mut lines: Vec<Vec<u16>> = Vec::<Vec<u16>>::new();
    for item in this.items().values() {
        let extra: Vec<u16> = if item.with(|o| matches!(o, ItemTsrObject::Book { .. })) {
            join_text!(js!(", \"author\": \""), item.author(), js!("\""))
        } else if item.with(|o| matches!(o, ItemTsrObject::Perishable { .. })) {
            join_text!(
                js!(", \"bestBefore\": \""),
                __tsr_text_ops::slice(
                    item.best_before()
                        .to_json()
                        .ok_or_else(|| Error::new(
                            "RangeError",
                            "Invalid time value".encode_utf16().collect()
                        ))?
                        .as_slice(),
                    0.0,
                    10.0
                ),
                js!("\"")
            )
        } else {
            vec![]
        };
        lines.push(join_text!(
            js!("    { \"sku\": \""),
            item.sku(),
            js!("\", \"category\": \""),
            item_get_category_dyn(item),
            js!("\", \"quantity\": "),
            __tsr_int_ops::number_text(item.quantity()),
            js!(", "),
            join_text!(
                js!("\"price\": "),
                format_cents(item_price_on_dyn(item, day.clone())),
                extra,
                js!(" }")
            )
        ));
    }
    let history: Vec<Vec<u16>> = {
        let mut out_0: Vec<Vec<u16>> = Vec::new();
        for m in this.movements().iter() {
            let value_0: Vec<u16> = join_text!(
                js!("    \""),
                m.at.to_json().ok_or_else(|| Error::new(
                    "RangeError",
                    "Invalid time value".encode_utf16().collect()
                ))?,
                js!(" "),
                m.sku,
                js!(" "),
                if m.change > 0.0 {
                    js!("+").to_vec()
                } else {
                    vec![]
                },
                __tsr_int_ops::number_text(m.change),
                js!("\"")
            );
            out_0.push(value_0);
        }
        out_0
    };
    Ok(vec![
        js!("{").to_vec(),
        join_text!(
            js!("  \"asOf\": \""),
            day.to_json().ok_or_else(|| Error::new(
                "RangeError",
                "Invalid time value".encode_utf16().collect()
            ))?,
            js!("\",")
        ),
        join_text!(
            js!("  \"totalValue\": "),
            format_cents(inventory_value_on(this, day.clone())),
            js!(",")
        ),
        js!("  \"items\": [").to_vec(),
        lines.as_slice().join(js!(",\n")),
        js!("  ],").to_vec(),
        js!("  \"movements\": [").to_vec(),
        history.as_slice().join(js!(",\n")),
        js!("  ]").to_vec(),
        js!("}").to_vec(),
    ]
    .as_slice()
    .join(js!("\n")))
}

pub fn format_cents(cents: f64) -> Vec<u16> {
    let whole: f64 = (cents / 100.0).floor();
    join_text!(
        __tsr_int_ops::number_text(whole).as_slice(),
        js!("."),
        __tsr_text_ops::pad(
            __tsr_int_ops::number_text(cents % 100.0).as_slice(),
            2.0,
            js!("0"),
            true
        )
    )
}

pub use self::format_cents as formatCents;

pub fn utc(year: f64, month: f64, day: f64, hour: Option<f64>) -> Date {
    let hour: f64 = hour.unwrap_or_default();
    Date::new(__tsr_date::utc(&[year, month - 1.0, day, hour]))
}

/// Runs a day of trading; failed requests are logged and skipped, as a service would.
#[allow(
    clippy::needless_return,
    clippy::collapsible_if,
    clippy::diverging_sub_expression
)]
#[allow(unused_labels)]
pub fn simulate() -> Result<Vec<u16>, Error> {
    let inventory: Inventory = inventory_new();
    let opened: Date = utc(2026.0, 3.0, 2.0, Some(8.0));
    inventory_add(
        &inventory,
        &book_new(
            js!("BK-001").to_vec(),
            js!("The Rust Programming Language").to_vec(),
            3999.0,
            12.0,
            js!("Klabnik & Nichols").to_vec(),
        ),
        opened.clone(),
    )?;
    inventory_add(
        &inventory,
        &book_new(
            js!("BK-002").to_vec(),
            js!("Programming TypeScript").to_vec(),
            4450.0,
            5.0,
            js!("Cherny").to_vec(),
        ),
        opened.clone(),
    )?;
    inventory_add(
        &inventory,
        &perishable_new(
            js!("PR-100").to_vec(),
            js!("Espresso beans 1kg").to_vec(),
            2400.0,
            30.0,
            utc(2026.0, 3.0, 5.0, None),
        ),
        opened.clone(),
    )?;
    inventory_add(
        &inventory,
        &perishable_new(
            js!("PR-200").to_vec(),
            js!("Sourdough loaf").to_vec(),
            650.0,
            8.0,
            utc(2026.0, 3.0, 1.0, None),
        ),
        opened.clone(),
    )?;
    let mut log: Vec<Vec<u16>> = Vec::<Vec<u16>>::new();
    let requests: Vec<Tuple2> = vec![
        Tuple2 {
            _0: js!("BK-001").to_vec(),
            _1: 3.0,
        },
        Tuple2 {
            _0: js!("PR-100").to_vec(),
            _1: 12.0,
        },
        Tuple2 {
            _0: js!("BK-002").to_vec(),
            _1: 9.0,
        },
        Tuple2 {
            _0: js!("XX-999").to_vec(),
            _1: 1.0,
        },
        Tuple2 {
            _0: js!("PR-100").to_vec(),
            _1: 2.5,
        },
        Tuple2 {
            _0: js!("BK-002").to_vec(),
            _1: 5.0,
        },
    ];
    let mut hour: f64 = 9.0;
    for entry0 in requests.as_slice().iter() {
        let sku: Vec<u16> = entry0._0.clone();
        let count: f64 = entry0._1;
        let outcome_3: Result<(), Error> = 'try_3: {
            __tsr_catch!(inventory_take(&inventory, sku.clone(), count, utc(2026.0, 3.0, 2.0, Some(__tsr_int_ops::increment(&mut hour, 1.0, false)))), 'try_3);
            log.push(join_text!(
                js!("ok    take "),
                __tsr_int_ops::number_text(count),
                js!(" x "),
                sku
            ));
            Ok(())
        };
        if let Err(error) = outcome_3 {
            log.push(join_text!(js!("error "), {
                let reason = error.clone();
                __tsr_error::text(
                    &reason
                        .value
                        .as_deref()
                        .and_then(|value| value.downcast_ref::<JsError>())
                        .map_or_else(|| reason.name(), |object| object.name()),
                    &reason
                        .value
                        .as_deref()
                        .and_then(|value| value.downcast_ref::<JsError>())
                        .map_or_else(|| reason.message(), |object| object.message()),
                )
            }));
        }
    }
    let outcome_4: Result<(), Error> = 'try_4: {
        __tsr_catch!(inventory_add(&inventory, &book_new(js!("BK-001").to_vec(), js!("Duplicate").to_vec(), 100.0, 1.0, js!("Nobody").to_vec()), utc(2026.0, 3.0, 2.0, Some(17.0))), 'try_4);
        Ok(())
    };
    if let Err(error) = outcome_4 {
        log.push(join_text!(js!("error "), {
            let reason = error.clone();
            __tsr_error::text(
                &reason
                    .value
                    .as_deref()
                    .and_then(|value| value.downcast_ref::<JsError>())
                    .map_or_else(|| reason.name(), |object| object.name()),
                &reason
                    .value
                    .as_deref()
                    .and_then(|value| value.downcast_ref::<JsError>())
                    .map_or_else(|| reason.message(), |object| object.message()),
            )
        }));
    }
    Ok(join_text!(
        log.as_slice().join(js!("\n")).as_slice(),
        js!("\n"),
        inventory_report(&inventory, utc(2026.0, 3.0, 2.0, Some(18.0)))?
    ))
}

fn item_price_on_dyn(this: &Item, a0: Date) -> f64 {
    if this.with(|o| matches!(o, ItemTsrObject::Perishable { .. })) {
        return perishable_price_on(this, a0);
    }
    item_price_on(this, a0)
}

fn item_get_category_dyn(this: &Item) -> Vec<u16> {
    if this.with(|o| matches!(o, ItemTsrObject::Book { .. })) {
        return book_get_category(this);
    }
    if this.with(|o| matches!(o, ItemTsrObject::Perishable { .. })) {
        return perishable_get_category(this);
    }
    unreachable!("abstract method without an implementation")
}

#[path = "inventory/runtime/error.rs"]
pub mod __tsr_error;

/// What a `throw` of an instance of an error class throws: the error, holding the object.
#[allow(
    unreachable_patterns,
    clippy::single_match,
    clippy::single_match_else,
    clippy::match_same_arms,
    clippy::match_bool,
    clippy::match_like_matches_macro,
    clippy::collapsible_match,
    clippy::redundant_pattern_matching
)]
fn __tsr_error_of(thrown: JsError) -> Error {
    let __tsr_cause = thrown.tsr_cause();
    let error = Error::object(thrown.name(), thrown.message(), thrown);
    match __tsr_cause {
        Some(cause) => error.with_cause(cause),
        None => error,
    }
}

#[path = "inventory/runtime/object.rs"]
pub mod __tsr_object;

#[allow(clippy::all, clippy::pedantic)]
#[path = "inventory/runtime/date.rs"]
pub mod __tsr_date;

#[path = "inventory/runtime/map.rs"]
pub mod __tsr_map;

// A Date is an object: as a Map key or Set element it is compared by identity.
impl __tsr_map::Key for Date {
    type Query = Self;
    type Slot = usize;
    fn slot(&self) -> usize {
        self.identity()
    }
    fn query(&self) -> &Self {
        self
    }
    fn find(index: &__tsr_map::Index<usize>, key: &Self) -> Option<usize> {
        index.get(&key.identity()).copied()
    }
    fn take(index: &mut __tsr_map::Index<usize>, key: &Self) -> Option<usize> {
        index.remove(&key.identity())
    }
    fn normalized(self) -> Self {
        self
    }
}

impl<T: __tsr_object::Object> __tsr_map::Key for Handle<T> {
    type Query = Self;
    type Slot = usize;
    fn slot(&self) -> usize {
        self.address()
    }
    fn query(&self) -> &Self {
        self
    }
    fn find(index: &__tsr_map::Index<usize>, key: &Self) -> Option<usize> {
        index.get(&key.address()).copied()
    }
    fn take(index: &mut __tsr_map::Index<usize>, key: &Self) -> Option<usize> {
        index.remove(&key.address())
    }
    fn normalized(self) -> Self {
        self
    }
}
#[path = "inventory/runtime/int_ops.rs"]
mod __tsr_int_ops;
#[path = "inventory/runtime/text_ops.rs"]
mod __tsr_text_ops;

#[path = "inventory/runtime/uncaught.rs"]
pub mod __tsr_uncaught;

#[path = "inventory/runtime/js.rs"]
pub mod __tsr_js;
