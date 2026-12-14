/// The JavaScript host a program compiled to `wasm32` runs in (a browser, a worker or Node.js
/// through wasm-bindgen): the clock, `Math.random`'s seed, the console and timers, which
/// `wasm32-unknown-unknown`'s `std` does not provide (its clocks panic and its stdout is
/// discarded). Every item is for `wasm32` only, so on other targets this module is empty and
/// needs no crate. Embedded with the runtimes that use it (see docs/language/host-apis.md).
pub mod __tsr_js {
    #![allow(dead_code)]

    #[cfg(target_arch = "wasm32")]
    pub use self::bridge::*;

    #[cfg(target_arch = "wasm32")]
    mod bridge {
        use ::wasm_bindgen::prelude::*;

        #[wasm_bindgen]
        unsafe extern "C" {
            #[wasm_bindgen(js_namespace = performance, js_name = now)]
            fn __tsr_performance_now() -> f64;
            #[wasm_bindgen(js_namespace = Date, js_name = now)]
            fn __tsr_date_now() -> f64;
            #[wasm_bindgen(js_namespace = Math, js_name = random)]
            fn __tsr_math_random() -> f64;
            #[wasm_bindgen(js_namespace = console, js_name = log)]
            fn __tsr_console_log(text: &str);
            #[wasm_bindgen(js_namespace = console, js_name = error)]
            fn __tsr_console_error(text: &str);
            #[wasm_bindgen(js_name = setTimeout)]
            fn __tsr_set_timeout(
                callback: &::wasm_bindgen::JsValue,
                delay: f64,
            ) -> ::wasm_bindgen::JsValue;
            #[wasm_bindgen(js_name = clearTimeout)]
            fn __tsr_clear_timeout(handle: &::wasm_bindgen::JsValue);
        }

        /// The host's monotonic clock in milliseconds (`performance.now()`).
        pub fn monotonic_ms() -> f64 {
            unsafe { __tsr_performance_now() }
        }

        /// The host's wall clock in milliseconds since the epoch (`Date.now()`).
        pub fn epoch_ms() -> f64 {
            unsafe { __tsr_date_now() }
        }

        /// 128 bits from the host's `Math.random`, to seed the program's own generator.
        pub fn seed() -> u128 {
            (0..4).fold(0u128, |seed, _| {
                (seed << 32) | (unsafe { __tsr_math_random() } * 4_294_967_296.0) as u128
            })
        }

        /// Writes a line to the host console: `console.log`, or `console.error` for stderr.
        /// The console adds the line break, so a trailing one is dropped.
        pub fn write_line(bytes: &[u8], error: bool) {
            let text = ::std::string::String::from_utf8_lossy(bytes);
            let text = text.strip_suffix('\n').unwrap_or(&text);
            let text = text.strip_suffix('\r').unwrap_or(text);
            if error {
                unsafe { __tsr_console_error(text) };
            } else {
                unsafe { __tsr_console_log(text) };
            }
        }

        /// A host timer that calls `callback` once after `delay` milliseconds; dropping the
        /// handle does not cancel it (`cancel` does).
        pub struct Timeout {
            handle: ::wasm_bindgen::JsValue,
            _callback: Closure<dyn FnMut()>,
        }

        impl Timeout {
            pub fn cancel(&self) {
                unsafe { __tsr_clear_timeout(&self.handle) };
            }
        }

        pub fn set_timeout(delay: f64, callback: impl FnOnce() + 'static) -> Timeout {
            let callback = Closure::once(callback);
            let handle = unsafe { __tsr_set_timeout(callback.as_ref(), delay.max(0.0)) };
            Timeout {
                handle,
                _callback: callback,
            }
        }
    }
}
