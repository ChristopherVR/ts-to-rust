#[allow(dead_code)]
pub mod __tsr_weak {
    //! `WeakMap`, `WeakSet`, `WeakRef` and `FinalizationRegistry` over objects with identity
    //! (class instances and records whose fields change: `__tsr_object::Handle`s).
    //!
    //! A weak collection is itself an object (a shared `Arc<Mutex<..>>` handle). It finds an
    //! entry by its key's identity (the object's address) and holds the key through a weak
    //! handle, so the entry does not keep the key alive. A weak handle keeps the object's
    //! allocation, so no other object can take its address while the entry exists; entries
    //! whose key has died are dropped (with their values) as the collection grows. Nothing in
    //! JavaScript can observe when that happens: weak collections cannot be iterated or sized.
    //!
    //! `WeakRef` and `FinalizationRegistry` do observe collection, and JavaScript leaves its
    //! timing to the engine. Here an object dies when its last handle goes (or when the cycle
    //! collector reclaims it), with two rules from the specification:
    //!
    //! - `new WeakRef(target)` and `deref()` keep the target alive until the end of the current
    //!   job (`AddToKeptObjects`): the kept objects are released after each microtask
    //!   checkpoint of the event loop (`ClearKeptObjects`), never inside synchronous code.
    //! - A registry's cleanup callback runs as a host task of the event loop, at the first task
    //!   boundary after its target died, never synchronously.

    use ::std::any::Any;
    use ::std::boxed::Box;
    use ::std::cell::RefCell;
    use ::std::collections::HashMap;
    use ::core::marker::PhantomData;
    use ::std::sync::{Arc, Mutex, MutexGuard, PoisonError};
    use ::std::vec::Vec;

    fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keep the full symbol ID even on 32-bit targets and separate it from object addresses.
    #[derive(Clone, Copy, PartialEq, Eq, Hash)]
    pub enum Identity {
        Object(usize),
        Symbol(u64),
        /// A primitive held by a dynamic value: never a key.
        Primitive,
    }

    /// An object or symbol weak collections and references can refer to.
    pub trait Target: Clone + Send + Sync + 'static {
        type Weak: Send + Sync + 'static;
        /// The object's identity, stable while a handle or weak handle to it exists.
        fn address(&self) -> Identity;
        fn downgrade(&self) -> Self::Weak;
        fn upgrade(weak: &Self::Weak) -> Option<Self>;
        fn alive(weak: &Self::Weak) -> bool;
        fn registered(&self) -> Option<Vec<u16>> {
            None
        }
    }

    impl<T: super::__tsr_object::Object + Send + Sync> Target for super::__tsr_object::Handle<T> {
        type Weak = super::__tsr_object::WeakHandle<T>;

        fn address(&self) -> Identity {
            Identity::Object(Self::address(self))
        }

        fn downgrade(&self) -> Self::Weak {
            Self::downgrade(self)
        }

        fn upgrade(weak: &Self::Weak) -> Option<Self> {
            weak.upgrade()
        }

        fn alive(weak: &Self::Weak) -> bool {
            weak.alive()
        }
    }

    // A mixed key holds its original value while in use. A weak collection
    // stores only a way to upgrade the original weak handle, never this Arc.
    type WeakKey = Box<dyn Fn() -> Option<Key> + Send + Sync>;

    trait Erased: Send + Sync {
        fn identity(&self) -> Identity;
        fn weaken(&self) -> WeakKey;
        fn registry_key(&self) -> Option<Vec<u16>>;
    }

    impl<T: Target> Erased for T {
        fn identity(&self) -> Identity {
            self.address()
        }

        fn weaken(&self) -> WeakKey {
            let weak = self.downgrade();
            Box::new(move || T::upgrade(&weak).map(|value| Key(Arc::new(value))))
        }

        fn registry_key(&self) -> Option<Vec<u16>> {
            self.registered()
        }
    }

    #[derive(Clone)]
    pub struct Key(Arc<dyn Erased>);

    impl Key {
        pub fn new<T: Target>(value: &T) -> Self {
            // (Only a cast can give a primitive where TypeScript asks for an object.)
            assert!(
                value.address() != Identity::Primitive,
                "a primitive value was used where an object is needed as a key"
            );
            Self(Arc::new(value.clone()))
        }

        pub fn key(&self) -> Option<Vec<u16>> {
            self.0.registry_key()
        }

        pub fn type_of(&self) -> Vec<u16> {
            match self.address() {
                Identity::Object(_) | Identity::Primitive => "object",
                Identity::Symbol(_) => "symbol",
            }.encode_utf16().collect()
        }
    }

    impl Target for Key {
        type Weak = WeakKey;

        fn address(&self) -> Identity {
            self.0.identity()
        }

        fn downgrade(&self) -> Self::Weak {
            self.0.weaken()
        }

        fn upgrade(weak: &Self::Weak) -> Option<Self> {
            weak()
        }

        fn alive(weak: &Self::Weak) -> bool {
            weak().is_some()
        }

        fn registered(&self) -> Option<Vec<u16>> {
            self.key()
        }
    }

    impl PartialEq for Key {
        fn eq(&self, other: &Self) -> bool {
            self.address() == other.address()
        }
    }

    impl ::core::fmt::Debug for Key {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("WeakKey")
        }
    }

    /// Whether a weakly held object is still alive.
    type Alive = Box<dyn Fn() -> bool + Send + Sync>;

    /// A weak handle with its type erased, so one map can hold keys of different classes
    /// (`WeakMap<object, V>`).
    fn erase<K: Target>(key: &K) -> Alive {
        let weak = key.downgrade();
        Box::new(move || K::alive(&weak))
    }

    struct Table<V> {
        entries: HashMap<Identity, (Alive, V)>,
        /// The number of entries after the last sweep: the next one runs at twice as many.
        swept: usize,
    }

    impl<V> Table<V> {
        fn new() -> Self {
            Self {
                entries: HashMap::new(),
                swept: 0,
            }
        }

        /// Drops the entries whose key has died, once the table has doubled since the last
        /// sweep (so the work stays proportional to the insertions), returning them so they
        /// are dropped after the lock is released.
        fn sweep(&mut self) -> Vec<(Alive, V)> {
            if self.entries.len() < 2 * self.swept.max(8) {
                return Vec::new();
            }
            let dead: Vec<Identity> = self
                .entries
                .iter()
                .filter(|(_, (alive, _))| !alive())
                .map(|(address, _)| *address)
                .collect();
            let removed = dead
                .into_iter()
                .filter_map(|address| self.entries.remove(&address))
                .collect();
            self.swept = self.entries.len();
            removed
        }
    }

    /// The key type of `WeakMap<object, V>` and `WeakSet<object>`: any object with identity.
    pub enum Object {}

    /// A JavaScript `WeakMap`: values by key identity, without keeping keys alive. `K` is the
    /// key type the program declares (a class or record handle, or [`Object`] for any of
    /// them); the map itself finds keys by identity alone.
    pub struct WeakMap<K, V>(Arc<Mutex<Table<V>>>, PhantomData<fn() -> K>);

    impl<K, V> WeakMap<K, V> {
        pub fn new() -> Self {
            Self(Arc::new(Mutex::new(Table::new())), PhantomData)
        }

        /// `map.get(key)`.
        pub fn get<Q: Target>(&self, key: &Q) -> Option<V>
        where
            V: Clone,
        {
            lock(&self.0)
                .entries
                .get(&key.address())
                .map(|(_, value)| value.clone())
        }

        /// `map.has(key)`.
        pub fn has<Q: Target>(&self, key: &Q) -> bool {
            lock(&self.0).entries.contains_key(&key.address())
        }

        /// `map.set(key, value)`.
        pub fn set<Q: Target>(&self, key: &Q, value: V) {
            let mut table = lock(&self.0);
            let replaced = table.entries.insert(key.address(), (erase(key), value));
            let swept = table.sweep();
            drop(table);
            drop((replaced, swept));
        }

        /// `map.delete(key)`: whether the key was present.
        pub fn delete<Q: Target>(&self, key: &Q) -> bool {
            let removed = lock(&self.0).entries.remove(&key.address());
            removed.is_some()
        }
    }

    impl<K, V> Default for WeakMap<K, V> {
        fn default() -> Self {
            Self::new()
        }
    }

    impl<K, V> Clone for WeakMap<K, V> {
        fn clone(&self) -> Self {
            Self(Arc::clone(&self.0), PhantomData)
        }
    }

    impl<K, V> PartialEq for WeakMap<K, V> {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl<K, V> ::core::fmt::Debug for WeakMap<K, V> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("WeakMap { <items unknown> }")
        }
    }

    /// A JavaScript `WeakSet`: object identities, without keeping the objects alive.
    pub struct WeakSet<K>(WeakMap<K, ()>);

    impl<K> WeakSet<K> {
        pub fn new() -> Self {
            Self(WeakMap::new())
        }

        /// `set.add(value)`.
        pub fn add<Q: Target>(&self, value: &Q) {
            self.0.set(value, ());
        }

        /// `set.has(value)`.
        pub fn has<Q: Target>(&self, value: &Q) -> bool {
            self.0.has(value)
        }

        /// `set.delete(value)`: whether the value was present.
        pub fn delete<Q: Target>(&self, value: &Q) -> bool {
            self.0.delete(value)
        }
    }

    impl<K> Default for WeakSet<K> {
        fn default() -> Self {
            Self::new()
        }
    }

    impl<K> Clone for WeakSet<K> {
        fn clone(&self) -> Self {
            Self(self.0.clone())
        }
    }

    impl<K> PartialEq for WeakSet<K> {
        fn eq(&self, other: &Self) -> bool {
            self.0 == other.0
        }
    }

    impl<K> ::core::fmt::Debug for WeakSet<K> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("WeakSet { <items unknown> }")
        }
    }

    ::std::thread_local! {
        /// Targets kept alive until the end of the current job (`[[KeptAlive]]`).
        static KEPT: RefCell<Vec<Box<dyn Any>>> = const { RefCell::new(Vec::new()) };
        /// The registries of this thread with cells not cleaned up yet.
        static REGISTRIES: RefCell<Vec<::std::sync::Weak<dyn Pending>>> = const { RefCell::new(Vec::new()) };
    }

    /// `AddToKeptObjects(target)`.
    fn keep<K: Target>(target: &K) {
        if matches!(target.address(), Identity::Symbol(_)) {
            return;
        }
        KEPT.with(|kept| kept.borrow_mut().push(Box::new(target.clone())));
    }

    /// `ClearKeptObjects()`: the event loop calls it after each microtask checkpoint.
    pub fn clear_kept_objects() {
        let kept = KEPT.with(|kept| ::core::mem::take(&mut *kept.borrow_mut()));
        drop(kept);
    }

    /// A JavaScript `WeakRef`.
    pub struct WeakRef<K: Target>(Arc<K::Weak>);

    impl<K: Target> WeakRef<K> {
        /// `new WeakRef(target)`.
        pub fn new(target: &K) -> Self {
            keep(target);
            Self(Arc::new(target.downgrade()))
        }

        /// `ref.deref()`: the target, or `undefined` once it has died.
        pub fn deref(&self) -> Option<K> {
            let target = K::upgrade(&self.0)?;
            keep(&target);
            Some(target)
        }
    }

    impl<K: Target> Clone for WeakRef<K> {
        fn clone(&self) -> Self {
            Self(Arc::clone(&self.0))
        }
    }

    impl<K: Target> PartialEq for WeakRef<K> {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl<K: Target> ::core::fmt::Debug for WeakRef<K> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("WeakRef")
        }
    }

    struct Cell<H> {
        target: Alive,
        held: H,
        /// The unregister token's identity and liveness.
        token: Option<(Identity, Alive)>,
    }

    type Cleanup<H> = Arc<dyn Fn(H) + Send + Sync>;

    struct Cells<H> {
        cells: Vec<Cell<H>>,
        cleanup: Cleanup<H>,
    }

    /// A registry with cells: the event loop asks it for the cleanups of dead targets.
    trait Pending {
        fn collect(&self) -> Vec<Box<dyn FnOnce() + Send>>;
    }

    impl<H: Send + 'static> Pending for Mutex<Cells<H>> {
        fn collect(&self) -> Vec<Box<dyn FnOnce() + Send>> {
            let mut state = lock(self);
            let cleanup = Arc::clone(&state.cleanup);
            let (dead, live): (Vec<Cell<H>>, Vec<Cell<H>>) = ::core::mem::take(&mut state.cells)
                .into_iter()
                .partition(|cell| !(cell.target)());
            state.cells = live;
            drop(state);
            dead.into_iter()
                .map(|cell| {
                    let cleanup = Arc::clone(&cleanup);
                    let held = cell.held;
                    Box::new(move || cleanup(held)) as Box<dyn FnOnce() + Send>
                })
                .collect()
        }
    }

    /// The cleanup jobs of every registry of this thread whose targets have died, in the
    /// order the registries were made and their cells registered. The event loop runs each as
    /// a host task.
    pub fn finalization_jobs() -> Vec<Box<dyn FnOnce() + Send>> {
        REGISTRIES.with(|registries| {
            let mut registries = registries.borrow_mut();
            registries.retain(|registry| registry.strong_count() > 0);
            registries
                .iter()
                .filter_map(::std::sync::Weak::upgrade)
                .flat_map(|registry| registry.collect())
                .collect()
        })
    }

    /// A JavaScript `FinalizationRegistry` with held values of type `H`.
    pub struct Registry<H>(Arc<Mutex<Cells<H>>>);

    impl<H: Send + 'static> Registry<H> {
        /// `new FinalizationRegistry(cleanup)`.
        pub fn new(cleanup: impl Fn(H) + Send + Sync + 'static) -> Self {
            let registry = Arc::new(Mutex::new(Cells {
                cells: Vec::new(),
                cleanup: Arc::new(cleanup),
            }));
            let pending: Arc<dyn Pending> = registry.clone();
            REGISTRIES.with(|registries| registries.borrow_mut().push(Arc::downgrade(&pending)));
            Self(registry)
        }

        /// `registry.register(target, held)`.
        pub fn register<K: Target>(&self, target: &K, held: H) {
            lock(&self.0).cells.push(Cell {
                target: erase(target),
                held,
                token: None,
            });
        }

        /// `registry.register(target, held, token)`.
        pub fn register_token<K: Target, U: Target>(&self, target: &K, held: H, token: &U) {
            lock(&self.0).cells.push(Cell {
                target: erase(target),
                held,
                token: Some((token.address(), erase(token))),
            });
        }

        /// `registry.unregister(token)`: whether a cell was removed.
        pub fn unregister<U: Target>(&self, token: &U) -> bool {
            let address = token.address();
            let mut state = lock(&self.0);
            let before = state.cells.len();
            let removed: Vec<Cell<H>> = {
                let (removed, kept): (Vec<Cell<H>>, Vec<Cell<H>>) =
                    ::core::mem::take(&mut state.cells).into_iter().partition(|cell| {
                        cell.token
                            .as_ref()
                            .is_some_and(|(at, alive)| *at == address && alive())
                    });
                state.cells = kept;
                removed
            };
            let changed = state.cells.len() != before;
            drop(state);
            drop(removed);
            changed
        }
    }

    impl<H> Clone for Registry<H> {
        fn clone(&self) -> Self {
            Self(Arc::clone(&self.0))
        }
    }

    impl<H> PartialEq for Registry<H> {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl<H> ::core::fmt::Debug for Registry<H> {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("FinalizationRegistry")
        }
    }
}
