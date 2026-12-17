
impl<T: self::__tsr_object::Object> self::__tsr_map::Key for self::__tsr_object::Handle<T> {
    type Query = Self;
    type Slot = usize;
    fn slot(&self) -> usize {
        self.address()
    }
    fn query(&self) -> &Self {
        self
    }
    fn find(index: &self::__tsr_map::Index<usize>, key: &Self) -> Option<usize> {
        index.get(&key.address()).copied()
    }
    fn take(index: &mut self::__tsr_map::Index<usize>, key: &Self) -> Option<usize> {
        index.remove(&key.address())
    }
    fn normalized(self) -> Self {
        self
    }
}
