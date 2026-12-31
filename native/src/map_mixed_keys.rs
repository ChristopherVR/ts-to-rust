
/// Objects of any kind as Map keys and Set elements (`Map<object, V>`), by identity: the entry
/// holds the object, so its address is unique while the entry exists.
impl self::__tsr_map::Key for self::__tsr_weak::Key {
    type Query = Self;
    type Slot = self::__tsr_weak::Identity;
    fn slot(&self) -> self::__tsr_weak::Identity {
        self::__tsr_weak::Target::address(self)
    }
    fn query(&self) -> &Self {
        self
    }
    fn find(index: &self::__tsr_map::Index<Self::Slot>, key: &Self) -> Option<usize> {
        index.get(&key.slot()).copied()
    }
    fn take(index: &mut self::__tsr_map::Index<Self::Slot>, key: &Self) -> Option<usize> {
        index.remove(&key.slot())
    }
    fn normalized(self) -> Self {
        self
    }
}
