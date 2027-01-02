#[allow(dead_code)]
pub mod __tsr_map {
    use ::std::collections::HashMap;
    use ::std::hash::{BuildHasher, Hash, Hasher};
    use ::std::vec::Vec;

    /// The key index: a hash map with a fast hasher seeded randomly once per process.
    pub type Index<S> = HashMap<S, usize, Seeded>;

    #[derive(Clone, Copy, Default)]
    pub struct Seeded;

    impl BuildHasher for Seeded {
        type Hasher = Folded;
        fn build_hasher(&self) -> Folded {
            static SEED: ::std::sync::OnceLock<u64> = ::std::sync::OnceLock::new();
            Folded(*SEED.get_or_init(|| ::std::collections::hash_map::RandomState::new().hash_one(0x5eed_u64)))
        }
    }

    /// A folded-multiply hasher (as in foldhash): each word is mixed into the state with a
    /// 64x64->128-bit multiplication whose halves are XORed together.
    pub struct Folded(u64);

    const MULTIPLIER: u64 = 0x5851_f42d_4c95_7f2d;

    fn fold(state: u64, value: u64) -> u64 {
        let product = u128::from(state ^ value) * u128::from(MULTIPLIER);
        (product as u64) ^ ((product >> 64) as u64)
    }

    impl Hasher for Folded {
        fn write(&mut self, bytes: &[u8]) {
            let (chunks, rest) = bytes.as_chunks::<8>();
            for chunk in chunks {
                self.0 = fold(self.0, u64::from_le_bytes(*chunk));
            }
            if !rest.is_empty() {
                let mut word = [0_u8; 8];
                word[..rest.len()].copy_from_slice(rest);
                self.0 = fold(self.0, u64::from_le_bytes(word) ^ ((rest.len() as u64) << 59));
            }
        }

        fn write_u8(&mut self, value: u8) {
            self.0 = fold(self.0, u64::from(value));
        }

        fn write_u64(&mut self, value: u64) {
            self.0 = fold(self.0, value);
        }

        fn write_usize(&mut self, value: usize) {
            self.0 = fold(self.0, value as u64);
        }

        fn finish(&self) -> u64 {
            fold(self.0, 0x9e37_79b9_7f4a_7c15).rotate_left(23)
        }
    }

    /// A key JavaScript compares with SameValueZero.
    pub trait Key: Clone {
        /// What lookups take: the key itself, or a string's UTF-16 code units.
        type Query: ?Sized;
        /// The hashed form, equal exactly when the keys are SameValueZero-equal.
        type Slot: Clone + Eq + Hash;
        fn slot(&self) -> Self::Slot;
        /// The key as a lookup takes it, without copying it.
        fn query(&self) -> &Self::Query;
        fn find(index: &Index<Self::Slot>, key: &Self::Query) -> Option<usize>;
        fn take(index: &mut Index<Self::Slot>, key: &Self::Query) -> Option<usize>;
        /// The key as a Map stores it: negative zero becomes positive zero.
        fn normalized(self) -> Self;
    }

    /// Every NaN is one key, and both zeros are one key.
    fn number_slot(key: f64) -> u64 {
        if key.is_nan() {
            f64::NAN.to_bits()
        } else if key == 0.0 {
            0
        } else {
            key.to_bits()
        }
    }

    impl Key for f64 {
        type Query = f64;
        type Slot = u64;
        fn slot(&self) -> u64 {
            number_slot(*self)
        }
        fn query(&self) -> &f64 {
            self
        }
        fn find(index: &Index<u64>, key: &f64) -> Option<usize> {
            index.get(&number_slot(*key)).copied()
        }
        fn take(index: &mut Index<u64>, key: &f64) -> Option<usize> {
            index.remove(&number_slot(*key))
        }
        fn normalized(self) -> f64 {
            if self == 0.0 { 0.0 } else { self }
        }
    }

    /// Booleans and symbols are already their own hashed form.
    pub trait IdentityKey: Copy + Eq + Hash {}
    impl IdentityKey for bool {}

    impl<T: IdentityKey> Key for T {
        type Query = T;
        type Slot = T;
        fn slot(&self) -> T {
            *self
        }
        fn query(&self) -> &T {
            self
        }
        fn find(index: &Index<T>, key: &T) -> Option<usize> {
            index.get(key).copied()
        }
        fn take(index: &mut Index<T>, key: &T) -> Option<usize> {
            index.remove(key)
        }
        fn normalized(self) -> T {
            self
        }
    }

    impl Key for Vec<u16> {
        type Query = [u16];
        type Slot = Vec<u16>;
        fn slot(&self) -> Vec<u16> {
            self.clone()
        }
        fn query(&self) -> &[u16] {
            self
        }
        fn find(index: &Index<Vec<u16>>, key: &[u16]) -> Option<usize> {
            index.get(key).copied()
        }
        fn take(index: &mut Index<Vec<u16>>, key: &[u16]) -> Option<usize> {
            index.remove(key)
        }
        fn normalized(self) -> Vec<u16> {
            self
        }
    }

    /// A JavaScript `Map` with primitive keys: hashed lookups, insertion-ordered iteration.
    ///
    /// Re-setting a key keeps its position; deleting a key and adding it again moves it to
    /// the end. Deleted entries leave holes that are compacted once they outnumber the live
    /// entries, unless a live cursor is iterating the map.
    ///
    /// A shared map iterated by a loop that may change it is read through a `Cursor`, as
    /// JavaScript's map iterator reads it: entries added during the iteration are visited,
    /// deleted ones are skipped, and after `clear` the cursor continues with the entries added
    /// next. Cursor positions are logical: `offset` counts the entries `clear` discarded.
    pub struct Map<K: Key, V> {
        entries: Vec<Option<(K, V)>>,
        index: Index<K::Slot>,
        offset: usize,
        /// How many cursors are iterating the map (no compaction while there are any).
        live: Option<::std::sync::Arc<::std::sync::atomic::AtomicUsize>>,
    }

    /// A live position in a `Map` or `Set` (see `Map::cursor`).
    pub struct Cursor {
        position: usize,
        live: ::std::sync::Arc<::std::sync::atomic::AtomicUsize>,
    }

    impl Drop for Cursor {
        fn drop(&mut self) {
            self.live
                .fetch_sub(1, ::std::sync::atomic::Ordering::Relaxed);
        }
    }

    impl<K: Key, V: Clone> Clone for Map<K, V> {
        fn clone(&self) -> Self {
            Self {
                entries: self.entries.clone(),
                index: self.index.clone(),
                offset: self.offset,
                live: None,
            }
        }
    }

    impl<K: Key, V> Default for Map<K, V> {
        fn default() -> Self {
            Self {
                entries: Vec::new(),
                index: Index::default(),
                offset: 0,
                live: None,
            }
        }
    }

    impl<K: Key, V: Clone> Map<K, V> {
        pub fn new() -> Self {
            Self::default()
        }

        /// Consume spread snapshots in order, skipping deleted entries.
        pub fn from_snapshots(sources: impl IntoIterator<Item = Self>) -> Self {
            let mut map = Self::new();
            for source in sources {
                for (key, value) in source.entries.into_iter().flatten() {
                    map.set(key, value);
                }
            }
            map
        }

        /// `new Map([[key, value], ...])`: a later duplicate key replaces the value in place.
        pub fn from_entries(entries: Vec<(K, V)>) -> Self {
            let mut map = Self::new();
            for (key, value) in entries {
                map.set(key, value);
            }
            map
        }

        pub fn size(&self) -> f64 {
            self.index.len() as f64
        }

        pub fn get(&self, key: &K::Query) -> Option<V> {
            K::find(&self.index, key)
                .and_then(|position| self.entries[position].as_ref())
                .map(|(_, value)| value.clone())
        }

        pub fn has(&self, key: &K::Query) -> bool {
            K::find(&self.index, key).is_some()
        }

        pub fn set(&mut self, key: K, value: V) -> &mut Self {
            let key = key.normalized();
            match K::find(&self.index, key.query()) {
                Some(position) => {
                    if let Some(entry) = self.entries[position].as_mut() {
                        entry.1 = value;
                    }
                }
                None => {
                    self.index.insert(key.slot(), self.entries.len());
                    self.entries.push(Some((key, value)));
                }
            }
            self
        }

        /// `set` with a borrowed key, copied only when it is new.
        pub fn set_ref(&mut self, key: &K::Query, value: V) -> &mut Self
        where
            K::Query: ::std::borrow::ToOwned<Owned = K>,
        {
            match K::find(&self.index, key) {
                Some(position) => {
                    if let Some(entry) = self.entries[position].as_mut() {
                        entry.1 = value;
                    }
                    self
                }
                None => self.set(key.to_owned(), value),
            }
        }

        /// `map.set(key, f(map.get(key)))` with one lookup: `value` gets the current value
        /// (None for a new key, which is copied and added last).
        pub fn update_ref(&mut self, key: &K::Query, value: impl FnOnce(Option<V>) -> V)
        where
            K::Query: ::std::borrow::ToOwned<Owned = K>,
        {
            match K::find(&self.index, key) {
                Some(position) => {
                    if let Some(entry) = self.entries[position].as_mut() {
                        entry.1 = value(Some(entry.1.clone()));
                    }
                }
                None => {
                    let value = value(None);
                    self.set(key.to_owned(), value);
                }
            }
        }

        pub fn delete(&mut self, key: &K::Query) -> bool {
            let Some(position) = K::take(&mut self.index, key) else {
                return false;
            };
            self.entries[position] = None;
            let holes = self.entries.len() - self.index.len();
            let iterated = self
                .live
                .as_ref()
                .is_some_and(|live| live.load(::std::sync::atomic::Ordering::Relaxed) > 0);
            if holes > 8 && holes > self.index.len() && !iterated {
                self.entries.retain(Option::is_some);
                for (position, entry) in self.entries.iter().enumerate() {
                    if let Some((key, _)) = entry {
                        self.index.insert(key.slot(), position);
                    }
                }
            }
            true
        }

        pub fn clear(&mut self) {
            self.offset += self.entries.len();
            self.entries.clear();
            self.index.clear();
        }

        /// A cursor at the first entry, for a loop that reads the map live.
        pub fn cursor(&mut self) -> Cursor {
            let live = self.live.get_or_insert_with(Default::default).clone();
            live.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed);
            Cursor {
                position: self.offset,
                live,
            }
        }

        /// The entry at the cursor (skipping deleted ones), copied, and the cursor moved past
        /// it; `None` once the cursor has passed the last entry.
        pub fn next_live(&self, cursor: &mut Cursor) -> Option<(K, V)> {
            cursor.position = cursor.position.max(self.offset);
            while let Some(entry) = self.entries.get(cursor.position - self.offset) {
                cursor.position += 1;
                if let Some((key, value)) = entry {
                    return Some((key.clone(), value.clone()));
                }
            }
            None
        }

        pub fn iter(&self) -> impl Iterator<Item = (&K, &V)> {
            self.entries
                .iter()
                .filter_map(|entry| entry.as_ref().map(|(key, value)| (key, value)))
        }

        pub fn keys(&self) -> impl Iterator<Item = &K> {
            self.iter().map(|(key, _)| key)
        }

        pub fn values(&self) -> impl Iterator<Item = &V> {
            self.iter().map(|(_, value)| value)
        }

        /// `[...map.keys()]`.
        pub fn key_list(&self) -> Vec<K> {
            self.keys().cloned().collect()
        }

        /// `[...map.values()]`.
        pub fn value_list(&self) -> Vec<V> {
            self.values().cloned().collect()
        }
    }

    // @helper map_values
    impl<K: Key, V> Map<K, V> {
        /// The same keys with what `make` makes of their values.
        pub fn map_values<U>(self, make: impl Fn(V) -> U) -> Map<K, U> {
            Map {
                entries: self
                    .entries
                    .into_iter()
                    .map(|entry| entry.map(|(key, value)| (key, make(value))))
                    .collect(),
                index: self.index,
                offset: self.offset,
                live: self.live,
            }
        }
    }
    // @end-helper

    impl<K: Key, V: Clone> Map<K, Vec<V>> {
        pub fn push_group(&mut self, key: K, item: V) {
            let key = key.normalized();
            match K::find(&self.index, key.query()) {
                Some(position) => {
                    if let Some((_, list)) = self.entries[position].as_mut() {
                        list.push(item);
                    }
                }
                None => {
                    self.index.insert(key.slot(), self.entries.len());
                    self.entries.push(Some((key, ::std::vec![item])));
                }
            }
        }
    }

    impl<K: Key + ::core::fmt::Debug, V: ::core::fmt::Debug> ::core::fmt::Debug for Map<K, V> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.debug_map()
                .entries(self.entries.iter().flatten().map(|(key, value)| (key, value)))
                .finish()
        }
    }

    impl<K: Key + PartialEq, V: PartialEq> PartialEq for Map<K, V> {
        fn eq(&self, other: &Self) -> bool {
            self.entries
                .iter()
                .flatten()
                .eq(other.entries.iter().flatten())
        }
    }

    /// A JavaScript `Set` with primitive values, in insertion order.
    #[derive(Clone, PartialEq)]
    pub struct Set<K: Key> {
        map: Map<K, ()>,
    }

    impl<K: Key> Default for Set<K> {
        fn default() -> Self {
            Self {
                map: Map::default(),
            }
        }
    }

    impl<K: Key> Set<K> {
        pub fn new() -> Self {
            Self::default()
        }

        /// `new Set(values)`: the first occurrence of each value fixes its position.
        pub fn from_values(values: Vec<K>) -> Self {
            let mut set = Self::new();
            for value in values {
                set.add(value);
            }
            set
        }

        pub fn size(&self) -> f64 {
            self.map.size()
        }

        pub fn has(&self, value: &K::Query) -> bool {
            self.map.has(value)
        }

        pub fn add(&mut self, value: K) -> &mut Self {
            self.map.set(value, ());
            self
        }

        /// `add` with a borrowed value, copied only when it is new.
        pub fn add_ref(&mut self, value: &K::Query) -> &mut Self
        where
            K::Query: ::std::borrow::ToOwned<Owned = K>,
        {
            self.map.set_ref(value, ());
            self
        }

        pub fn delete(&mut self, value: &K::Query) -> bool {
            self.map.delete(value)
        }

        pub fn clear(&mut self) {
            self.map.clear();
        }

        /// A cursor at the first value, for a loop that reads the set live.
        pub fn cursor(&mut self) -> Cursor {
            self.map.cursor()
        }

        /// The value at the cursor (skipping deleted ones), copied (see `Map::next_live`).
        pub fn next_live(&self, cursor: &mut Cursor) -> Option<K> {
            self.map.next_live(cursor).map(|(value, ())| value)
        }

        pub fn iter(&self) -> impl Iterator<Item = &K> {
            self.map.keys()
        }

        /// `[...set]`.
        pub fn value_list(&self) -> Vec<K> {
            self.map.key_list()
        }

        pub fn union(&self, other: &Self) -> Self {
            let mut out = self.clone();
            for value in other.iter() {
                out.add(value.clone());
            }
            out
        }

        pub fn intersection(&self, other: &Self) -> Self {
            let mut out = Self::new();
            if self.map.index.len() <= other.map.index.len() {
                for value in self.iter() {
                    if other.has(value.query()) {
                        out.add(value.clone());
                    }
                }
            } else {
                for value in other.iter() {
                    if self.has(value.query()) {
                        out.add(value.clone());
                    }
                }
            }
            out
        }

        pub fn difference(&self, other: &Self) -> Self {
            let mut out = self.clone();
            for value in other.iter() {
                out.delete(value.query());
            }
            out
        }

        pub fn symmetric_difference(&self, other: &Self) -> Self {
            let mut out = self.clone();
            for value in other.iter() {
                if self.has(value.query()) {
                    out.delete(value.query());
                } else {
                    out.add(value.clone());
                }
            }
            out
        }

        pub fn is_subset_of(&self, other: &Self) -> bool {
            self.map.index.len() <= other.map.index.len()
                && self.iter().all(|value| other.has(value.query()))
        }

        pub fn is_superset_of(&self, other: &Self) -> bool {
            other.is_subset_of(self)
        }

        pub fn is_disjoint_from(&self, other: &Self) -> bool {
            if self.map.index.len() <= other.map.index.len() {
                !self.iter().any(|value| other.has(value.query()))
            } else {
                !other.iter().any(|value| self.has(value.query()))
            }
        }
    }

    impl<K: Key + ::core::fmt::Debug> ::core::fmt::Debug for Set<K> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.debug_set()
                .entries(self.map.entries.iter().flatten().map(|(key, _)| key))
                .finish()
        }
    }
}
