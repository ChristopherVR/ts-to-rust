// Part of the ts-to-rust runtime that docx_summary.rs uses; converting the program again replaces it.

pub struct Cell<T>(::std::sync::Arc<::std::sync::Mutex<T>>);

impl<T> Clone for Cell<T> {
    fn clone(&self) -> Self {
        Self(::std::sync::Arc::clone(&self.0))
    }
}

impl<T> PartialEq for Cell<T> {
    fn eq(&self, other: &Self) -> bool {
        ::std::sync::Arc::ptr_eq(&self.0, &other.0)
    }
}

impl<T> ::core::fmt::Debug for Cell<T> {
    fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
        f.write_str("Cell")
    }
}

impl<T: Clone> Cell<T> {
    pub fn new(value: T) -> Self {
        Self(::std::sync::Arc::new(::std::sync::Mutex::new(value)))
    }

    pub fn get(&self) -> T {
        self.0
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn set(&self, value: T) {
        *self
            .0
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner) = value;
    }
}
