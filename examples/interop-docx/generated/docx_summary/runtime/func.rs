// Part of the ts-to-rust runtime that docx_summary.rs uses; converting the program again replaces it.

/// The closure, its traced environment and the original function identity
/// for signature adapters. An adapter keeps its source alive by capturing it.
pub struct Func<F: ?Sized>(
    pub ::std::sync::Arc<F>,
    pub super::__tsr_object::Env,
    pub usize,
);

impl<F: ?Sized> Func<F> {
    pub fn new(function: ::std::sync::Arc<F>) -> Self {
        Self(function, ::core::default::Default::default(), 0)
    }

    pub fn identity(&self) -> usize {
        if self.2 == 0 {
            ::std::sync::Arc::as_ptr(&self.0).cast::<()>() as usize
        } else {
            self.2
        }
    }

    /// The slot a closure that refers to itself reads its function value from, holding a
    /// weak reference so the function value does not keep itself alive.
    pub fn slot() -> ::std::sync::Arc<::std::sync::OnceLock<::std::sync::Weak<F>>> {
        ::std::sync::Arc::new(::std::sync::OnceLock::new())
    }

    /// Fills `slot` with this function value, once it is made.
    pub fn fill(self, slot: &::std::sync::OnceLock<::std::sync::Weak<F>>) -> Self {
        let _ = slot.set(::std::sync::Arc::downgrade(&self.0));
        self
    }

    /// The function value from its slot, read by its own closure (which runs only while it
    /// is alive).
    pub fn from_slot(slot: &::std::sync::OnceLock<::std::sync::Weak<F>>) -> Self {
        let function = slot
            .get()
            .and_then(::std::sync::Weak::upgrade)
            .expect("a function value runs while it is alive");
        Self(function, ::core::default::Default::default(), 0)
    }
}

/// (So that `function(x)` calls it.)
impl<F: ?Sized> ::core::ops::Deref for Func<F> {
    type Target = F;

    fn deref(&self) -> &F {
        &self.0
    }
}

impl<F: ?Sized> Clone for Func<F> {
    fn clone(&self) -> Self {
        Self(::std::sync::Arc::clone(&self.0), self.1.clone(), self.2)
    }
}

impl<F: ?Sized> PartialEq for Func<F> {
    fn eq(&self, other: &Self) -> bool {
        self.identity() == other.identity()
    }
}

impl<F: ?Sized> ::core::fmt::Debug for Func<F> {
    fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
        f.write_str("[Function]")
    }
}
