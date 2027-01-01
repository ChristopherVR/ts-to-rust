// Part of the ts-to-rust runtime that package_parts.rs uses; converting the program again replaces it.

#[derive(Clone, Debug, PartialEq)]
pub enum NumberOrBoolean {
    Number(f64),
    Boolean(bool),
}

#[derive(Clone, Debug, PartialEq)]
pub enum NumberOrString {
    Number(f64),
    String(::std::vec::Vec<u16>),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BooleanOrString {
    Boolean(bool),
    String(::std::vec::Vec<u16>),
}

#[derive(Clone, Debug, PartialEq)]
pub enum NumberOrBooleanOrString {
    Number(f64),
    Boolean(bool),
    String(::std::vec::Vec<u16>),
}

#[derive(Clone, Debug)]
pub enum NumberOrArray<A> {
    Number(f64),
    Array(::std::vec::Vec<A>),
}

impl<A> PartialEq for NumberOrArray<A> {
    fn eq(&self, other: &Self) -> bool {
        #[allow(unreachable_patterns)]
        match (self, other) {
            (Self::Number(a), Self::Number(b)) => a == b,
            _ => false,
        }
    }
}

#[derive(Clone, Debug)]
pub enum BooleanOrArray<A> {
    Boolean(bool),
    Array(::std::vec::Vec<A>),
}

impl<A> PartialEq for BooleanOrArray<A> {
    fn eq(&self, other: &Self) -> bool {
        #[allow(unreachable_patterns)]
        match (self, other) {
            (Self::Boolean(a), Self::Boolean(b)) => a == b,
            _ => false,
        }
    }
}

#[derive(Clone, Debug)]
pub enum NumberOrBooleanOrArray<A> {
    Number(f64),
    Boolean(bool),
    Array(::std::vec::Vec<A>),
}

impl<A> PartialEq for NumberOrBooleanOrArray<A> {
    fn eq(&self, other: &Self) -> bool {
        #[allow(unreachable_patterns)]
        match (self, other) {
            (Self::Number(a), Self::Number(b)) => a == b,
            (Self::Boolean(a), Self::Boolean(b)) => a == b,
            _ => false,
        }
    }
}

#[derive(Clone, Debug)]
pub enum StringOrArray<A> {
    String(::std::vec::Vec<u16>),
    Array(::std::vec::Vec<A>),
}

impl<A> PartialEq for StringOrArray<A> {
    fn eq(&self, other: &Self) -> bool {
        #[allow(unreachable_patterns)]
        match (self, other) {
            (Self::String(a), Self::String(b)) => a == b,
            _ => false,
        }
    }
}

#[derive(Clone, Debug)]
pub enum NumberOrStringOrArray<A> {
    Number(f64),
    String(::std::vec::Vec<u16>),
    Array(::std::vec::Vec<A>),
}

impl<A> PartialEq for NumberOrStringOrArray<A> {
    fn eq(&self, other: &Self) -> bool {
        #[allow(unreachable_patterns)]
        match (self, other) {
            (Self::Number(a), Self::Number(b)) => a == b,
            (Self::String(a), Self::String(b)) => a == b,
            _ => false,
        }
    }
}

#[derive(Clone, Debug)]
pub enum BooleanOrStringOrArray<A> {
    Boolean(bool),
    String(::std::vec::Vec<u16>),
    Array(::std::vec::Vec<A>),
}

impl<A> PartialEq for BooleanOrStringOrArray<A> {
    fn eq(&self, other: &Self) -> bool {
        #[allow(unreachable_patterns)]
        match (self, other) {
            (Self::Boolean(a), Self::Boolean(b)) => a == b,
            (Self::String(a), Self::String(b)) => a == b,
            _ => false,
        }
    }
}

#[derive(Clone, Debug)]
pub enum NumberOrBooleanOrStringOrArray<A> {
    Number(f64),
    Boolean(bool),
    String(::std::vec::Vec<u16>),
    Array(::std::vec::Vec<A>),
}

impl<A> PartialEq for NumberOrBooleanOrStringOrArray<A> {
    fn eq(&self, other: &Self) -> bool {
        #[allow(unreachable_patterns)]
        match (self, other) {
            (Self::Number(a), Self::Number(b)) => a == b,
            (Self::Boolean(a), Self::Boolean(b)) => a == b,
            (Self::String(a), Self::String(b)) => a == b,
            _ => false,
        }
    }
}
