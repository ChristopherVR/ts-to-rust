
// A Date is an object: as a Map key or Set element it is compared by identity.
impl self::__tsr_map::Key for self::__tsr_date::Date {
    type Query = Self;
    type Slot = usize;
    fn slot(&self) -> usize {
        self.identity()
    }
    fn query(&self) -> &Self {
        self
    }
    fn find(index: &self::__tsr_map::Index<usize>, key: &Self) -> Option<usize> {
        index.get(&key.identity()).copied()
    }
    fn take(index: &mut self::__tsr_map::Index<usize>, key: &Self) -> Option<usize> {
        index.remove(&key.identity())
    }
    fn normalized(self) -> Self {
        self
    }
}
