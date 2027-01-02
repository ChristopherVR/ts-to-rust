pub mod __tsr_dict {
    use ::std::collections::{BTreeMap, HashMap};
    use ::std::vec::Vec;

    /// A string-keyed JavaScript object used as a dictionary (`Record<string, T>`).
    ///
    /// Lookups are hashed; iteration follows ECMAScript property order: canonical array-index
    /// keys ascending, then other keys in insertion order. Re-setting a key keeps its position.
    #[derive(Clone, Debug, PartialEq)]
    pub struct Dict<T> {
        /// Keys that are not array indexes, in insertion order.
        entries: Vec<(Vec<u16>, T)>,
        index: HashMap<Vec<u16>, usize>,
        /// Array-index keys (`this[i] = child`), held as integers: they come first in property
        /// order, ascending, and a numeric key is stored without formatting it as text.
        ints: BTreeMap<u32, T>,
        // @helper dict_bare
        bare: Bare,
        // @end-helper
    }

    // @helper dict_bare
    /// Whether the object has no prototype, as those of `Object.groupBy`, `Object.create(null)` and
    /// `match.groups` have none: the console says so. Two dictionaries are equal without it.
    #[derive(Clone, Debug, Default)]
    struct Bare(bool);

    impl PartialEq for Bare {
        fn eq(&self, _: &Self) -> bool {
            true
        }
    }

    impl<T> Dict<T> {
        pub fn without_prototype(mut self) -> Self {
            self.bare = Bare(true);
            self
        }

        pub fn is_bare(&self) -> bool {
            self.bare.0
        }
    }

    // @end-helper

    /// Names every plain object inherits from `Object.prototype`. Reading one that the
    /// dictionary does not own yields a function in JavaScript, which has no native value.
    const INHERITED: [&str; 12] = [
        "constructor",
        "hasOwnProperty",
        "isPrototypeOf",
        "propertyIsEnumerable",
        "toLocaleString",
        "toString",
        "valueOf",
        "__proto__",
        "__defineGetter__",
        "__defineSetter__",
        "__lookupGetter__",
        "__lookupSetter__",
    ];

    fn inherited(key: &[u16]) -> bool {
        INHERITED
            .iter()
            .any(|name| name.encode_utf16().eq(key.iter().copied()))
    }

    /// ECMAScript array index: a canonical decimal integer below 2^32 - 1.
    fn array_index(key: &[u16]) -> Option<u32> {
        if key.is_empty() || key.len() > 10 || (key.len() > 1 && key[0] == u16::from(b'0')) {
            return None;
        }
        let mut value: u64 = 0;
        for &unit in key {
            let digit = unit.checked_sub(u16::from(b'0')).filter(|digit| *digit < 10)?;
            value = value * 10 + u64::from(digit);
        }
        u32::try_from(value).ok().filter(|index| *index != u32::MAX)
    }

    // @helper dict_number
    /// The array index a number names as a property key (`-0` is `"0"`), if any.
    fn number_index(key: f64) -> Option<u32> {
        if (0.0..4_294_967_295.0).contains(&key) && key.fract() == 0.0 {
            Some(key as u32)
        } else {
            None
        }
    }

    // @end-helper
    // @helper dict_keys
    fn index_text(index: u32) -> Vec<u16> {
        index.to_string().encode_utf16().collect()
    }

    // @end-helper

    impl<T: Clone> Dict<T> {
        pub fn from_entries(entries: Vec<(Vec<u16>, T)>) -> Self {
            let mut dict = Self {
                entries: Vec::with_capacity(entries.len()),
                index: HashMap::with_capacity(entries.len()),
                ints: BTreeMap::new(),
                // @helper dict_bare
                bare: Bare::default(),
                // @end-helper
            };
            for (key, value) in entries {
                dict.set(key, value);
            }
            dict
        }

        pub fn set(&mut self, key: Vec<u16>, value: T) {
            assert!(
                !"__proto__".encode_utf16().eq(key.iter().copied()),
                "setting __proto__ changes the prototype in JavaScript"
            );
            if let Some(index) = array_index(&key) {
                self.ints.insert(index, value);
            } else if let Some(&position) = self.index.get(&key) {
                self.entries[position].1 = value;
            } else {
                self.index.insert(key.clone(), self.entries.len());
                self.entries.push((key, value));
            }
        }
    }

    // @helper dict_map_values
    impl<T> Dict<T> {
        /// The same keys with what `make` makes of their values.
        pub fn map_values<U: Clone>(self, make: impl Fn(T) -> U) -> Dict<U> {
            let named = self.entries.into_iter();
            Dict::from_entries(
                self.ints
                    .into_iter()
                    .map(|(index, value)| (index_text(index), value))
                    .chain(named)
                    .map(|(key, value)| (key, make(value)))
                    .collect(),
            )
        }
    }

    // @end-helper
    // @helper dict_group
    impl<E: Clone> Dict<Vec<E>> {
        pub fn push_group(&mut self, key: Vec<u16>, item: E) {
            assert!(
                !"__proto__".encode_utf16().eq(key.iter().copied()),
                "setting __proto__ changes the prototype in JavaScript"
            );
            if let Some(index) = array_index(&key) {
                self.ints.entry(index).or_default().push(item);
            } else if let Some(&position) = self.index.get(&key) {
                self.entries[position].1.push(item);
            } else {
                self.index.insert(key.clone(), self.entries.len());
                self.entries.push((key, ::std::vec![item]));
            }
        }
    }

    // @end-helper
    // @helper dict_group_opt
    impl<E: Clone> Dict<Option<Vec<E>>> {
        pub fn push_group_opt(&mut self, key: Vec<u16>, item: E) {
            assert!(
                !"__proto__".encode_utf16().eq(key.iter().copied()),
                "setting __proto__ changes the prototype in JavaScript"
            );
            if let Some(index) = array_index(&key) {
                match self.ints.get_mut(&index) {
                    Some(Some(list)) => list.push(item),
                    _ => {
                        self.ints.insert(index, Some(::std::vec![item]));
                    }
                }
            } else if let Some(&position) = self.index.get(&key) {
                if let Some(list) = self.entries[position].1.as_mut() {
                    list.push(item);
                } else {
                    self.entries[position].1 = Some(::std::vec![item]);
                }
            } else {
                self.index.insert(key.clone(), self.entries.len());
                self.entries.push((key, Some(::std::vec![item])));
            }
        }
    }
    // @end-helper

    impl<T: Clone> Dict<T> {

        pub fn get(&self, key: &[u16]) -> Option<T> {
            if let Some(index) = array_index(key) {
                return self.ints.get(&index).cloned();
            }
            match self.index.get(key) {
                Some(&position) => Some(self.entries[position].1.clone()),
                None => {
                    assert!(
                        !inherited(key),
                        "read of an inherited Object.prototype property"
                    );
                    None
                }
            }
        }

        // @helper dict_remove
        /// `delete dict[key]`: the key leaves the property order, so setting it again adds it
        /// at the end.
        pub fn remove(&mut self, key: &[u16]) {
            if let Some(index) = array_index(key) {
                self.ints.remove(&index);
            } else if let Some(position) = self.index.remove(key) {
                self.entries.remove(position);
                for slot in self.index.values_mut() {
                    if *slot > position {
                        *slot -= 1;
                    }
                }
            }
        }

        // @end-helper
        // @helper dict_has
        /// `Object.hasOwn(dict, key)`, or `key in dict` when `inherited` names also count.
        pub fn has(&self, key: &[u16], inherited_names: bool) -> bool {
            match array_index(key) {
                Some(index) => self.ints.contains_key(&index),
                None => self.index.contains_key(key) || (inherited_names && inherited(key)),
            }
        }

        // @end-helper
        // @helper dict_number_get
        /// `dict[n]` of a number key: an array index is looked up as an integer; any other
        /// number reads the key `text(n)` (its `String(n)`).
        pub fn get_number(&self, key: f64, text: impl FnOnce(f64) -> Vec<u16>) -> Option<T> {
            match number_index(key) {
                Some(index) => self.ints.get(&index).cloned(),
                None => self.get(&text(key)),
            }
        }
        // @end-helper
        // @helper dict_number_set
        /// `dict[n] = value` of a number key.
        pub fn set_number(&mut self, key: f64, value: T, text: impl FnOnce(f64) -> Vec<u16>) {
            match number_index(key) {
                Some(index) => {
                    self.ints.insert(index, value);
                }
                None => self.set(text(key), value),
            }
        }

        // @end-helper
        // @helper dict_keys
        /// Property order: array indexes ascending, then other keys in insertion order.
        pub fn keys(&self) -> Vec<Vec<u16>> {
            self.ints
                .keys()
                .map(|&index| index_text(index))
                .chain(self.entries.iter().map(|(key, _)| key.clone()))
                .collect()
        }

        // @end-helper
        // @helper dict_each
        /// Trace each stored reference once, including numeric property names.
        pub fn each(&self) -> impl Iterator<Item = &T> {
            self.ints.values().chain(self.entries.iter().map(|(_, value)| value))
        }

        // @end-helper
        // @helper dict_merge
        /// Consume spread dictionary parts in order; later duplicates replace in place.
        pub fn from_dicts(sources: impl IntoIterator<Item = Self>) -> Self {
            let mut dict = Self::from_entries(Vec::new());
            for source in sources {
                for (index, value) in source.ints {
                    dict.ints.insert(index, value);
                }
                for (key, value) in source.entries {
                    dict.set(key, value);
                }
            }
            dict
        }

        // @end-helper
        // @helper dict_entries
        /// The keys with their values, in the order of `keys`.
        pub fn entries(&self) -> Vec<(Vec<u16>, T)> {
            self.keys().into_iter().zip(self.values()).collect()
        }

        // @end-helper
        // @helper dict_values
        pub fn values(&self) -> Vec<T> {
            self.ints
                .values()
                .cloned()
                .chain(self.entries.iter().map(|(_, value)| value.clone()))
                .collect()
        }
        // @end-helper
    }
}
