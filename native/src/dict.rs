pub mod __tsr_dict {
    use ::std::collections::HashMap;
    use ::std::vec::Vec;

    /// A string-keyed JavaScript object used as a dictionary (`Record<string, T>`).
    ///
    /// Lookups are hashed; iteration follows ECMAScript property order: canonical array-index
    /// keys ascending, then other keys in insertion order. Re-setting a key keeps its position.
    #[derive(Clone, Debug, PartialEq)]
    pub struct Dict<T> {
        entries: Vec<(Vec<u16>, T)>,
        index: HashMap<Vec<u16>, usize>,
    }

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

    // @helper dict_order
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

    // @end-helper

    impl<T: Clone> Dict<T> {
        pub fn from_entries(entries: Vec<(Vec<u16>, T)>) -> Self {
            let mut dict = Self {
                entries: Vec::with_capacity(entries.len()),
                index: HashMap::with_capacity(entries.len()),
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
            if let Some(&position) = self.index.get(&key) {
                self.entries[position].1 = value;
            } else {
                self.index.insert(key.clone(), self.entries.len());
                self.entries.push((key, value));
            }
        }

        pub fn get(&self, key: &[u16]) -> Option<T> {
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
            if let Some(position) = self.index.remove(key) {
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
            self.index.contains_key(key) || (inherited_names && inherited(key))
        }

        // @end-helper
        // @helper dict_order
        fn ordered(&self) -> Vec<usize> {
            let mut indices: Vec<(u32, usize)> = self
                .entries
                .iter()
                .enumerate()
                .filter_map(|(position, (key, _))| array_index(key).map(|index| (index, position)))
                .collect();
            indices.sort_unstable();
            let mut order: Vec<usize> = indices.into_iter().map(|(_, position)| position).collect();
            order.extend(
                (0..self.entries.len()).filter(|&position| array_index(&self.entries[position].0).is_none()),
            );
            order
        }

        // @end-helper
        // @helper dict_keys
        pub fn keys(&self) -> Vec<Vec<u16>> {
            self.ordered()
                .into_iter()
                .map(|position| self.entries[position].0.clone())
                .collect()
        }

        // @end-helper
        // @helper dict_each
        /// The values by reference, in storage order (a cycle collection's trace).
        pub fn each(&self) -> impl Iterator<Item = &T> {
            self.entries.iter().map(|(_, value)| value)
        }

        // @end-helper
        // @helper dict_values
        pub fn values(&self) -> Vec<T> {
            self.ordered()
                .into_iter()
                .map(|position| self.entries[position].1.clone())
                .collect()
        }
        // @end-helper
    }
}
