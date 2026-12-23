#[allow(dead_code)]
pub mod __tsr_gaps {
    //! What JavaScript keeps of an array beside its elements, for arrays written at any index
    //! (src/gap-arrays.mjs): the plain properties a write at an index that is no array index sets
    //! (`a[-1]`, `a[1.5]`), in the order they were made, and which of its `undefined` elements the
    //! program stored (the others are gaps). An array finds them by its identity, and has an entry
    //! only once it has one of either.

    use super::__tsr_weak::{Target, WeakMap};
    use ::std::any::{Any, TypeId};
    use ::std::boxed::Box;
    use ::std::collections::{BTreeSet, HashMap};
    use ::std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
    use ::std::vec::Vec;

    /// The properties and stored positions of an array whose elements are `V` (an `Option`).
    pub struct Extras<V> {
        pub props: Vec<(f64, V)>,
        pub stored: BTreeSet<usize>,
    }

    type Entry<V> = Arc<Mutex<Extras<V>>>;
    type Table<K, V> = WeakMap<K, Entry<V>>;

    fn lock<T: ?Sized>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The arrays of the type `K` that have extras.
    fn table<K: Target, V: Send + 'static>() -> Table<K, V> {
        static TABLES: LazyLock<Mutex<HashMap<TypeId, Box<dyn Any + Send>>>> =
            LazyLock::new(|| Mutex::new(HashMap::new()));
        lock(&TABLES)
            .entry(TypeId::of::<Table<K, V>>())
            .or_insert_with(|| Box::new(Table::<K, V>::new()))
            .downcast_ref::<Table<K, V>>()
            .expect("a table is kept under its own type")
            .clone()
    }

    fn find<K: Target, V: Send + 'static>(array: &K) -> Option<Entry<V>> {
        table::<K, V>().get(array)
    }

    fn entry<K: Target, V: Send + 'static>(array: &K) -> Entry<V> {
        find(array).unwrap_or_else(|| {
            let made = Arc::new(Mutex::new(Extras {
                props: Vec::new(),
                stored: BTreeSet::new(),
            }));
            table::<K, V>().set(array, Arc::clone(&made));
            made
        })
    }

    /// The same property: `NaN` is one key.
    fn same(left: f64, right: f64) -> bool {
        left == right || left.is_nan() && right.is_nan()
    }

    /// `array[key] = value` of a key that is no array index.
    pub fn put<K: Target, V: Send + 'static>(array: &K, key: f64, value: V) {
        let entry = entry::<K, V>(array);
        let mut extras = lock(&entry);
        let replaced = match extras.props.iter_mut().find(|(known, _)| same(*known, key)) {
            Some((_, held)) => Some(::core::mem::replace(held, value)),
            None => {
                extras.props.push((key, value));
                None
            }
        };
        drop(extras);
        drop(replaced);
    }

    /// `array[key]` of a key that is no array index.
    pub fn read<K: Target, V: Clone + Send + 'static>(array: &K, key: f64) -> Option<V> {
        let entry = find::<K, V>(array)?;
        let extras = lock(&entry);
        extras.props.iter().find(|(known, _)| same(*known, key)).map(|(_, value)| value.clone())
    }

    /// `delete array[key]` of a key that is no array index.
    pub fn drop_key<K: Target, V: Send + 'static>(array: &K, key: f64) {
        if let Some(entry) = find::<K, V>(array) {
            let mut extras = lock(&entry);
            let removed = extras
                .props
                .iter()
                .position(|(known, _)| same(*known, key))
                .map(|at| extras.props.remove(at));
            drop(extras);
            drop(removed);
        }
    }

    /// The keys that are no array index, in the order they were made.
    pub fn keys<K: Target, V: Send + 'static>(array: &K) -> Vec<f64> {
        find::<K, V>(array).map_or_else(Vec::new, |entry| lock(&entry).props.iter().map(|(key, _)| *key).collect())
    }

    /// The program stored `undefined` at the position.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn mark<K: Target, V: Send + 'static>(array: &K, at: f64) {
        lock(&entry::<K, V>(array)).stored.insert(at as usize);
    }

    /// The position holds a value, or a gap.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn unmark<K: Target, V: Send + 'static>(array: &K, at: f64) {
        if let Some(entry) = find::<K, V>(array) {
            lock(&entry).stored.remove(&(at as usize));
        }
    }

    /// Whether an `undefined` element is one the program stored.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn marked<K: Target, V: Send + 'static>(array: &K, at: f64) -> bool {
        find::<K, V>(array).is_some_and(|entry| lock(&entry).stored.contains(&(at as usize)))
    }

    /// The positions of stored `undefined` elements, ascending.
    #[allow(clippy::cast_precision_loss)]
    pub fn marks<K: Target, V: Send + 'static>(array: &K) -> Vec<f64> {
        find::<K, V>(array).map_or_else(Vec::new, |entry| lock(&entry).stored.iter().map(|&at| at as f64).collect())
    }

    /// A copy of the extras, for output.
    pub fn extras<K: Target, V: Clone + Send + 'static>(array: &K) -> Extras<V> {
        find::<K, V>(array).map_or_else(
            || Extras {
                props: Vec::new(),
                stored: BTreeSet::new(),
            },
            |entry| {
                let extras = lock(&entry);
                Extras {
                    props: extras.props.clone(),
                    stored: extras.stored.clone(),
                }
            },
        )
    }
}
