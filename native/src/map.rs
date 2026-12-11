pub mod __tsr_map {
    use ::std::collections::HashMap;
    use ::std::hash::Hash;
    use ::std::vec::Vec;

    /// A key JavaScript compares with SameValueZero: a number, string or boolean.
    pub trait Key: Clone {
        /// What lookups take: the key itself, or a string's UTF-16 code units.
        type Query: ?Sized;
        /// The hashed form, equal exactly when the keys are SameValueZero-equal.
        type Slot: Clone + Eq + Hash;
        fn slot(&self) -> Self::Slot;
        /// The key as a lookup takes it, without copying it.
        fn query(&self) -> &Self::Query;
        fn find(index: &HashMap<Self::Slot, usize>, key: &Self::Query) -> Option<usize>;
        fn take(index: &mut HashMap<Self::Slot, usize>, key: &Self::Query) -> Option<usize>;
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
        fn find(index: &HashMap<u64, usize>, key: &f64) -> Option<usize> {
            index.get(&number_slot(*key)).copied()
        }
        fn take(index: &mut HashMap<u64, usize>, key: &f64) -> Option<usize> {
            index.remove(&number_slot(*key))
        }
        fn normalized(self) -> f64 {
            if self == 0.0 { 0.0 } else { self }
        }
    }

    impl Key for bool {
        type Query = bool;
        type Slot = bool;
        fn slot(&self) -> bool {
            *self
        }
        fn query(&self) -> &bool {
            self
        }
        fn find(index: &HashMap<bool, usize>, key: &bool) -> Option<usize> {
            index.get(key).copied()
        }
        fn take(index: &mut HashMap<bool, usize>, key: &bool) -> Option<usize> {
            index.remove(key)
        }
        fn normalized(self) -> bool {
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
        fn find(index: &HashMap<Vec<u16>, usize>, key: &[u16]) -> Option<usize> {
            index.get(key).copied()
        }
        fn take(index: &mut HashMap<Vec<u16>, usize>, key: &[u16]) -> Option<usize> {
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
    /// entries. The compiler never changes a map while it is being iterated.
    #[derive(Clone)]
    pub struct Map<K: Key, V> {
        entries: Vec<Option<(K, V)>>,
        index: HashMap<K::Slot, usize>,
    }

    impl<K: Key, V> Default for Map<K, V> {
        fn default() -> Self {
            Self {
                entries: Vec::new(),
                index: HashMap::new(),
            }
        }
    }

    impl<K: Key, V: Clone> Map<K, V> {
        pub fn new() -> Self {
            Self::default()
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

        pub fn delete(&mut self, key: &K::Query) -> bool {
            let Some(position) = K::take(&mut self.index, key) else {
                return false;
            };
            self.entries[position] = None;
            let holes = self.entries.len() - self.index.len();
            if holes > 8 && holes > self.index.len() {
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
            self.entries.clear();
            self.index.clear();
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

        pub fn delete(&mut self, value: &K::Query) -> bool {
            self.map.delete(value)
        }

        pub fn clear(&mut self) {
            self.map.clear();
        }

        pub fn iter(&self) -> impl Iterator<Item = &K> {
            self.map.keys()
        }

        /// `[...set]`.
        pub fn value_list(&self) -> Vec<K> {
            self.map.key_list()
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
