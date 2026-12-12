// Symbol IDs are never reclaimed or reused. Without liveness information for
// copyable symbols, keep them available indefinitely, including between jobs.
impl self::__tsr_weak::Target for self::__tsr_symbol::Symbol {
    type Weak = Self;

    fn address(&self) -> self::__tsr_weak::Identity {
        self::__tsr_weak::Identity::Symbol(self.id())
    }

    fn downgrade(&self) -> Self {
        *self
    }

    fn upgrade(weak: &Self) -> Option<Self> {
        Some(*weak)
    }

    fn alive(_: &Self) -> bool {
        true
    }

    fn registered(&self) -> Option<Vec<u16>> {
        self.key()
    }
}
