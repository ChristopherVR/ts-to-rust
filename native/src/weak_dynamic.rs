// Dynamic values as the keys of weak collections of `object`: arrays and plain objects by their
// own allocation, an object of the program by its address (the one its static handle has), a
// caught error by the identity its copies share. A primitive is no key: it is never found, and
// adding it throws.
impl self::__tsr_weak::Target for self::__tsr_dyn::Value {
    type Weak = self::__tsr_dyn::Watch;

    fn address(&self) -> self::__tsr_weak::Identity {
        self.object_identity().map_or(
            self::__tsr_weak::Identity::Primitive,
            self::__tsr_weak::Identity::Object,
        )
    }

    fn downgrade(&self) -> Self::Weak {
        self.watch()
    }

    fn upgrade(weak: &Self::Weak) -> Option<Self> {
        weak()
    }

    fn alive(weak: &Self::Weak) -> bool {
        weak().is_some()
    }

    fn registered(&self) -> Option<Vec<u16>> {
        self.object_identity().is_none().then(Vec::new)
    }
}
