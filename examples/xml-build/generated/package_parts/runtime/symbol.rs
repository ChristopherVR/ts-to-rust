// Part of the ts-to-rust runtime that package_parts.rs uses; converting the program again replaces it.

use ::std::collections::HashMap;
use ::std::sync::{LazyLock, Mutex, PoisonError};
use ::std::vec::Vec;

static NEXT: ::std::sync::atomic::AtomicU64 = ::std::sync::atomic::AtomicU64::new(0);

#[derive(Default)]
struct Tables {
    /// Descriptions by symbol id.
    descriptions: HashMap<u64, Vec<u16>>,
    /// `Symbol.for` keys and their symbols, both ways.
    registered: HashMap<Vec<u16>, u64>,
    keys: HashMap<u64, Vec<u16>>,
    well_known: HashMap<Vec<u16>, u64>,
}

static TABLES: LazyLock<Mutex<Tables>> = LazyLock::new(Mutex::default);

fn tables() -> ::std::sync::MutexGuard<'static, Tables> {
    TABLES.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Symbol(u64);

impl Symbol {
    pub fn fresh() -> Self {
        Self(NEXT.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed))
    }

    /// The symbol's id (how a symbol crosses to JavaScript in interop mode).
    pub fn id(self) -> u64 {
        self.0
    }

    /// The symbol with an id allocated by this program.
    pub fn from_id(id: u64) -> Self {
        Self(id)
    }

    /// `Symbol(description)`.
    pub fn described(description: &[u16]) -> Self {
        let symbol = Self::fresh();
        tables().descriptions.insert(symbol.0, description.to_vec());
        symbol
    }

    /// `Symbol.for(key)`: one symbol per key, for the whole program.
    pub fn registered(key: &[u16]) -> Self {
        let mut tables = tables();
        if let Some(id) = tables.registered.get(key) {
            return Self(*id);
        }
        let symbol = Self::fresh();
        tables.registered.insert(key.to_vec(), symbol.0);
        tables.keys.insert(symbol.0, key.to_vec());
        tables.descriptions.insert(symbol.0, key.to_vec());
        symbol
    }

    /// Built-in symbols are singletons outside the Symbol.for registry.
    pub fn well_known(description: &[u16]) -> Self {
        let mut tables = tables();
        if let Some(id) = tables.well_known.get(description) {
            return Self(*id);
        }
        let symbol = Self::fresh();
        tables.well_known.insert(description.to_vec(), symbol.0);
        tables.descriptions.insert(symbol.0, description.to_vec());
        symbol
    }

    /// `symbol.description`.
    pub fn description(self) -> Option<Vec<u16>> {
        tables().descriptions.get(&self.0).cloned()
    }

    pub fn is_well_known(self) -> bool {
        let tables = tables();
        tables
            .descriptions
            .get(&self.0)
            .and_then(|d| tables.well_known.get(d))
            == Some(&self.0)
    }

    /// `Symbol.keyFor(symbol)`.
    pub fn key(self) -> Option<Vec<u16>> {
        tables().keys.get(&self.0).cloned()
    }

    /// `symbol.toString()`: `Symbol(description)`.
    pub fn text(self) -> Vec<u16> {
        let mut text: Vec<u16> = "Symbol(".encode_utf16().collect();
        text.extend(self.description().unwrap_or_default());
        text.push(u16::from(b')'));
        text
    }
}
