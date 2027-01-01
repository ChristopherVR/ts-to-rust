
/// Dynamic values as Map keys and Set elements (`Set<unknown>`, `Map<Record<string, unknown>, V>`):
/// numbers, strings and booleans by value, objects by identity.
impl self::__tsr_map::Key for self::__tsr_dyn::Value {
    type Query = Self;
    type Slot = __TsrDynamicSlot;
    fn slot(&self) -> __TsrDynamicSlot {
        __TsrDynamicSlot(self.clone())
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
        match self {
            Self::Number(0.0) => Self::Number(0.0),
            value => value,
        }
    }
}

/// A dynamic value compared with SameValueZero: `===`, except that NaN is itself.
#[derive(Clone)]
pub struct __TsrDynamicSlot(self::__tsr_dyn::Value);

impl ::core::cmp::PartialEq for __TsrDynamicSlot {
    fn eq(&self, other: &Self) -> bool {
        use self::__tsr_dyn::Value;
        self.0.strict_equals(&other.0)
            || matches!((&self.0, &other.0), (Value::Number(a), Value::Number(b)) if a.is_nan() && b.is_nan())
    }
}

impl ::core::cmp::Eq for __TsrDynamicSlot {}

impl ::core::hash::Hash for __TsrDynamicSlot {
    fn hash<H: ::core::hash::Hasher>(&self, state: &mut H) {
        use self::__tsr_dyn::Value;
        match &self.0 {
            Value::Number(n) if n.is_nan() => state.write_u64(f64::NAN.to_bits()),
            Value::Number(0.0) => state.write_u64(0),
            Value::Number(n) => state.write_u64(n.to_bits()),
            Value::Text(text) => ::core::hash::Hash::hash(text, state),
            Value::Bool(value) => state.write_u8(u8::from(*value)),
            Value::Array(_) | Value::Object(_) | Value::Host(_) => state.write_usize(self.0.identity() as usize),
            // An object that was thrown is the same key as the object itself.
            Value::Reason(reason) => state.write_usize(match reason.reason() {
                Some(self::__tsr_error::Primitive::Object(address)) => *address,
                _ => 1,
            }),
            Value::Undefined | Value::Null | Value::Function(_) => state.write_u8(2),
        }
    }
}
