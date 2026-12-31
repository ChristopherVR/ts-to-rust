/// ArrayBuffers that several views share: typed arrays of any kind and DataViews over one
/// buffer, as in JavaScript (semantics after Boa's `builtins/array_buffer` and `typed_array`).
/// A buffer is a handle to its bytes and a detached flag; a view is a handle to the buffer, a
/// byte offset, a length and an element kind. Elements are read and written as native-endian
/// bytes at `byte_offset + index * size`, so every kind sees what every other kind wrote.
pub mod __tsr_host_views {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::string::String;
    use ::std::sync::{Arc, PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard};
    use ::std::vec::Vec;

    /// The bytes of an ArrayBuffer. A detached buffer has no bytes. A resizable buffer (or a
    /// growable SharedArrayBuffer) records the most bytes it can hold.
    #[derive(Debug, Default)]
    pub struct BufferState {
        pub bytes: Vec<u8>,
        pub detached: bool,
        pub max: Option<usize>,
        /// A `SharedArrayBuffer`: never detached, grown rather than resized.
        pub shared: bool,
    }

    /// An `ArrayBuffer` or `SharedArrayBuffer`: a shared handle, compared by identity.
    #[derive(Clone, Debug, Default)]
    pub struct ArrayBuffer(Arc<RwLock<BufferState>>);

    impl PartialEq for ArrayBuffer {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl ArrayBuffer {
        fn read(&self) -> RwLockReadGuard<'_, BufferState> {
            self.0.read().unwrap_or_else(PoisonError::into_inner)
        }

        fn write(&self) -> RwLockWriteGuard<'_, BufferState> {
            self.0.write().unwrap_or_else(PoisonError::into_inner)
        }
    }

    /// The element kind of a view.
    #[derive(Clone, Copy, Debug, Eq, PartialEq)]
    pub enum Kind {
        U8,
        U8Clamped,
        I8,
        U16,
        I16,
        U32,
        I32,
        F16,
        F32,
        F64,
        I64,
        U64,
        /// A `DataView`: bytes, read and written by its methods.
        Data,
    }

    impl Kind {
        pub fn size(self) -> usize {
            match self {
                Self::U8 | Self::U8Clamped | Self::I8 | Self::Data => 1,
                Self::U16 | Self::I16 | Self::F16 => 2,
                Self::U32 | Self::I32 | Self::F32 => 4,
                Self::F64 | Self::I64 | Self::U64 => 8,
            }
        }

        fn name(self) -> &'static str {
            match self {
                Self::U8 => "Uint8Array",
                Self::U8Clamped => "Uint8ClampedArray",
                Self::I8 => "Int8Array",
                Self::U16 => "Uint16Array",
                Self::I16 => "Int16Array",
                Self::U32 => "Uint32Array",
                Self::I32 => "Int32Array",
                Self::F16 => "Float16Array",
                Self::F32 => "Float32Array",
                Self::F64 => "Float64Array",
                Self::I64 => "BigInt64Array",
                Self::U64 => "BigUint64Array",
                Self::Data => "DataView",
            }
        }
    }

    #[derive(Debug)]
    struct ViewState {
        buffer: ArrayBuffer,
        byte_offset: usize,
        /// The element count (bytes for a DataView), or `None` for a view that tracks the
        /// length of a resizable buffer (`new Uint8Array(rab)`).
        length: Option<usize>,
        kind: Kind,
    }

    impl ViewState {
        /// The element count the view has over the buffer now, or `None` when the view is out of
        /// bounds (ECMAScript IsTypedArrayOutOfBounds and IsViewOutOfBounds): its buffer is
        /// detached, or shrank below the view's start or, for a fixed-length view, its end.
        fn extent(&self, state: &BufferState) -> Option<usize> {
            if state.detached {
                return None;
            }
            let available = state.bytes.len().checked_sub(self.byte_offset)?;
            let size = self.kind.size();
            match self.length {
                None => Some(available / size),
                Some(count) => (count * size <= available).then_some(count),
            }
        }
    }

    /// A typed array or DataView over an ArrayBuffer: a shared handle, compared by identity.
    #[derive(Clone, Debug)]
    pub struct View(Arc<ViewState>);

    impl PartialEq for View {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl View {
        /// The element count now, or `None` when out of bounds.
        fn extent(&self) -> Option<usize> {
            self.0.extent(&self.0.buffer.read())
        }
    }

    /// What a value of no known type holding a typed array does with it.
    impl View {
        /// The identity of the typed array.
        pub fn identity(&self) -> usize {
            Arc::as_ptr(&self.0) as *const () as usize
        }

        pub fn constructor_name(&self) -> &'static str {
            self.0.kind.name()
        }

        /// The view, which the program says is one of `kind`.
        pub fn expected(self, kind: &str) -> Self {
            assert!(
                self.0.kind.name() == kind,
                "expected a {kind}, got a {}",
                self.0.kind.name()
            );
            self
        }

        /// The own enumerable properties: the elements.
        pub fn keys(&self) -> Vec<Vec<u16>> {
            (0..self.extent().unwrap_or(0))
                .map(|index| index.to_string().encode_utf16().collect())
                .collect()
        }

        /// An element, or one of the lengths. (`undefined` for an index outside the view.)
        pub fn property(&self, key: &[u16]) -> Option<f64> {
            if let Some(index) = property_index(key) {
                return get(self, index);
            }
            let is = |name: &str| name.encode_utf16().eq(key.iter().copied());
            let count = self.extent();
            let size = self.0.kind.size();
            if is("length") {
                Some(count.unwrap_or(0) as f64)
            } else if is("byteLength") {
                Some((count.unwrap_or(0) * size) as f64)
            } else if is("byteOffset") {
                Some(count.map_or(0, |_| self.0.byte_offset) as f64)
            } else if is("BYTES_PER_ELEMENT") {
                Some(size as f64)
            } else {
                None
            }
        }

        /// Whether `%TypedArray%.prototype` or its own prototype has the property.
        pub fn inherits(&self, key: &[u16]) -> bool {
            [
                "length",
                "byteLength",
                "byteOffset",
                "buffer",
                "BYTES_PER_ELEMENT",
                "at",
                "copyWithin",
                "entries",
                "every",
                "fill",
                "filter",
                "find",
                "findIndex",
                "findLast",
                "findLastIndex",
                "forEach",
                "includes",
                "indexOf",
                "join",
                "keys",
                "lastIndexOf",
                "map",
                "reduce",
                "reduceRight",
                "reverse",
                "set",
                "slice",
                "some",
                "sort",
                "subarray",
                "toLocaleString",
                "toReversed",
                "toSorted",
                "toString",
                "values",
                "with",
            ]
            .iter()
            .any(|name| name.encode_utf16().eq(key.iter().copied()))
        }

        /// `String(view)`: the elements joined with commas.
        pub fn text(&self) -> Vec<u16> {
            assert!(
                self.extent().is_some(),
                "converting a typed array of a detached ArrayBuffer to a string is unsupported"
            );
            let texts: Vec<String> = numbers(self).into_iter().map(number_text).collect();
            texts.join(",").encode_utf16().collect()
        }
    }

    /// The array index a property key is, if it is one written as JavaScript writes it.
    pub fn property_index(key: &[u16]) -> Option<f64> {
        if key.is_empty() || key.len() > 15 || key[0] == 48 && key.len() > 1 {
            return None;
        }
        key.iter().try_fold(0.0, |value, &unit| {
            (48..=57)
                .contains(&unit)
                .then(|| value * 10.0 + f64::from(unit - 48))
        })
    }

    fn error(name: &str, message: &str) -> Error {
        Error::new(name, message.encode_utf16().collect())
    }

    /// V8's TypeError for a view whose buffer is detached, or that is out of bounds.
    fn detached_error(operation: &str) -> Error {
        error(
            "TypeError",
            &::std::format!("Cannot perform {operation} on a detached ArrayBuffer"),
        )
    }

    /// ECMAScript Number::toString, for messages that show a value.
    fn number_text(value: f64) -> String {
        if value.is_nan() {
            return "NaN".into();
        }
        if value == 0.0 {
            return "0".into();
        }
        let sign = if value < 0.0 { "-" } else { "" };
        if value.is_infinite() {
            return ::std::format!("{sign}Infinity");
        }
        // Rust's shortest round-trip digits are the ones ECMAScript chooses.
        let scientific = ::std::format!("{:e}", value.abs());
        let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
        let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
        let k = digits.len() as i32;
        let n = exponent.parse::<i32>().unwrap_or(0) + 1;
        let body = if k <= n && n <= 21 {
            digits + &"0".repeat((n - k) as usize)
        } else if 0 < n && n <= 21 {
            ::std::format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
        } else if -6 < n && n <= 0 {
            ::std::format!("0.{}{digits}", "0".repeat((-n) as usize))
        } else {
            let e = n - 1;
            let e_sign = if e < 0 { '-' } else { '+' };
            let fraction = if k == 1 {
                String::new()
            } else {
                ::std::format!(".{}", &digits[1..])
            };
            ::std::format!("{}{fraction}e{e_sign}{}", &digits[..1], e.abs())
        };
        ::std::format!("{sign}{body}")
    }

    const MAX_INDEX: f64 = 9_007_199_254_740_991.0;
    /// The most bytes Node.js allocates for one buffer.
    const MAX_BYTES: u64 = 0x1_0000_0000_0000;
    /// The largest `maxByteLength` V8 accepts, and the reservation it cannot make (the
    /// 47-bit address space of x86-64 and AArch64 user programs).
    const MAX_RESERVATION: f64 = 9_007_199_254_675_456.0;
    const MAX_RESERVED: u64 = 0x8000_0000_0000;

    /// ECMAScript ToIntegerOrInfinity.
    fn integer(value: f64) -> f64 {
        if value.is_nan() {
            0.0
        } else {
            value.trunc() + 0.0
        }
    }

    /// ECMAScript ToIndex, or `None` when the value is out of range.
    fn to_index(value: f64) -> Option<usize> {
        let index = integer(value);
        (0.0..=MAX_INDEX).contains(&index).then_some(index as usize)
    }

    fn allocate(length: usize) -> Result<Vec<u8>, Error> {
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(length)
            .map_err(|_| error("RangeError", "Array buffer allocation failed"))?;
        bytes.resize(length, 0);
        Ok(bytes)
    }

    fn buffer_with(bytes: Vec<u8>, max: Option<usize>, shared: bool) -> ArrayBuffer {
        ArrayBuffer(Arc::new(RwLock::new(BufferState {
            bytes,
            detached: false,
            max,
            shared,
        })))
    }

    fn buffer_of(bytes: Vec<u8>) -> ArrayBuffer {
        buffer_with(bytes, None, false)
    }

    /// `new ArrayBuffer(length, { maxByteLength }?)`, or `new SharedArrayBuffer(...)` when
    /// `shared`.
    pub fn buffer_new(length: f64, max: Option<f64>, shared: bool) -> Result<ArrayBuffer, Error> {
        let Some(length) = to_index(length) else {
            return Err(error("RangeError", "Invalid array buffer length"));
        };
        let max = match max {
            None => None,
            Some(max) => match to_index(max) {
                Some(max) if (max as f64) <= MAX_RESERVATION && max >= length => Some(max),
                _ => return Err(error("RangeError", "Invalid array buffer max length")),
            },
        };
        // (`to_index` gives `usize::MAX` for what a 32-bit address space cannot hold.)
        let reserved = |max: usize| max as u64 >= MAX_RESERVED || max == usize::MAX;
        if length as u64 > MAX_BYTES || max.is_some_and(reserved) {
            return Err(error("RangeError", "Array buffer allocation failed"));
        }
        Ok(buffer_with(allocate(length)?, max, shared))
    }

    /// An ArrayBuffer holding `bytes`.
    pub fn buffer_from(bytes: Vec<u8>) -> ArrayBuffer {
        buffer_of(bytes)
    }

    /// `buffer.byteLength` (0 once detached).
    pub fn buffer_length(buffer: &ArrayBuffer) -> f64 {
        buffer.read().bytes.len() as f64
    }

    /// `buffer.maxByteLength`: the byte length of a fixed-length buffer (0 once detached).
    pub fn max_byte_length(buffer: &ArrayBuffer) -> f64 {
        let state = buffer.read();
        if state.detached {
            return 0.0;
        }
        state.max.unwrap_or(state.bytes.len()) as f64
    }

    /// `buffer.resizable` (`growable` for a SharedArrayBuffer).
    pub fn resizable(buffer: &ArrayBuffer) -> bool {
        buffer.read().max.is_some()
    }

    /// Whether the buffer is a SharedArrayBuffer.
    pub fn is_shared(buffer: &ArrayBuffer) -> bool {
        buffer.read().shared
    }

    /// `buffer.detached`.
    pub fn detached(buffer: &ArrayBuffer) -> bool {
        buffer.read().detached
    }

    /// `buffer.resize(length)` of an ArrayBuffer, or `grow(length)` of a SharedArrayBuffer
    /// (which cannot shrink). New bytes are zero.
    pub fn resize(buffer: &ArrayBuffer, length: f64) -> Result<(), Error> {
        let mut state = buffer.write();
        let (class, method) = if state.shared {
            ("SharedArrayBuffer", "grow")
        } else {
            ("ArrayBuffer", "resize")
        };
        let Some(max) = state.max else {
            return Err(error(
                "TypeError",
                &::std::format!(
                    "Method {class}.prototype.{method} called on incompatible receiver #<{class}>"
                ),
            ));
        };
        let invalid = || {
            error(
                "RangeError",
                &::std::format!("{class}.prototype.{method}: Invalid length parameter"),
            )
        };
        let Some(length) = to_index(length) else {
            return Err(invalid());
        };
        if state.detached {
            return Err(detached_error(&::std::format!(
                "{class}.prototype.{method}"
            )));
        }
        if length > max || state.shared && length < state.bytes.len() {
            return Err(invalid());
        }
        state.bytes.resize(length, 0);
        Ok(())
    }

    /// A relative position (`slice`, `subarray`): negative counts from the end, clamped.
    fn relative(value: Option<f64>, length: usize, default: usize) -> usize {
        let Some(value) = value else {
            return default;
        };
        let value = integer(value);
        let length = length as f64;
        (if value < 0.0 {
            (length + value).max(0.0)
        } else {
            value.min(length)
        }) as usize
    }

    /// `buffer.slice(start?, end?)`: a copy of those bytes in a new fixed-length buffer (a
    /// SharedArrayBuffer for one).
    pub fn buffer_slice(
        buffer: &ArrayBuffer,
        start: Option<f64>,
        end: Option<f64>,
    ) -> Result<ArrayBuffer, Error> {
        let state = buffer.read();
        if state.detached {
            return Err(detached_error("ArrayBuffer.prototype.slice"));
        }
        let length = state.bytes.len();
        let first = relative(start, length, 0);
        let last = relative(end, length, length).max(first);
        Ok(buffer_with(
            state.bytes[first..last].to_vec(),
            None,
            state.shared,
        ))
    }

    /// `buffer.transfer(length?)` (and `transferToFixedLength`): the bytes move into a new
    /// buffer, cut or zero-extended to `length`, and the old one is detached. `transfer` keeps a
    /// resizable buffer resizable, with the same maximum.
    pub fn transfer(
        buffer: &ArrayBuffer,
        length: Option<f64>,
        fixed: bool,
    ) -> Result<ArrayBuffer, Error> {
        let operation = if fixed {
            "ArrayBuffer.prototype.transferToFixedLength"
        } else {
            "ArrayBuffer.prototype.transfer"
        };
        let new_length = match length {
            Some(length) => match to_index(length) {
                Some(length) => Some(length),
                None => return Err(error("RangeError", "Invalid array buffer length")),
            },
            None => None,
        };
        let mut state = buffer.write();
        if state.detached {
            return Err(detached_error(operation));
        }
        let max = if fixed { None } else { state.max };
        if let (Some(max), Some(length)) = (max, new_length)
            && length > max
        {
            return Err(error("RangeError", "Invalid array buffer length"));
        }
        let mut bytes = ::core::mem::take(&mut state.bytes);
        if let Some(length) = new_length {
            if length > bytes.len() {
                bytes
                    .try_reserve_exact(length - bytes.len())
                    .map_err(|_| error("RangeError", "Array buffer allocation failed"))?;
            }
            bytes.resize(length, 0);
        }
        state.detached = true;
        Ok(buffer_with(bytes, max, false))
    }

    /// Detaches the buffer (`structuredClone(x, { transfer: [buffer] })`): its bytes.
    pub fn take(buffer: &ArrayBuffer) -> Vec<u8> {
        let mut state = buffer.write();
        state.detached = true;
        ::core::mem::take(&mut state.bytes)
    }

    /// A copy of the buffer's bytes.
    pub fn buffer_bytes(buffer: &ArrayBuffer) -> Vec<u8> {
        buffer.read().bytes.clone()
    }

    fn view_of(buffer: ArrayBuffer, byte_offset: usize, length: Option<usize>, kind: Kind) -> View {
        View(Arc::new(ViewState {
            buffer,
            byte_offset,
            length,
            kind,
        }))
    }

    /// `new XArray(length)` (and `new DataView(new ArrayBuffer(length))`): a view of a new
    /// zero-filled buffer.
    pub fn alloc(kind: Kind, length: f64) -> Result<View, Error> {
        let Some(count) = to_index(length) else {
            return Err(error(
                "RangeError",
                &::std::format!("Invalid typed array length: {}", number_text(length)),
            ));
        };
        let Some(size) = count
            .checked_mul(kind.size())
            .filter(|size| *size as u64 <= MAX_BYTES)
        else {
            return Err(error("RangeError", "Array buffer allocation failed"));
        };
        Ok(view_of(buffer_of(allocate(size)?), 0, Some(count), kind))
    }

    /// `new XArray(buffer, byteOffset?, length?)` and `new DataView(buffer, byteOffset?,
    /// byteLength?)`, with JavaScript's range errors. Without a length, a view of a resizable
    /// buffer tracks the buffer's length.
    pub fn over(
        kind: Kind,
        buffer: &ArrayBuffer,
        offset: Option<f64>,
        length: Option<f64>,
    ) -> Result<View, Error> {
        let start = offset.unwrap_or(0.0);
        let Some(byte_offset) = to_index(start) else {
            return Err(error(
                "RangeError",
                &::std::format!(
                    "Start offset {} is outside the bounds of the buffer",
                    number_text(start)
                ),
            ));
        };
        let size = kind.size();
        if kind != Kind::Data && !byte_offset.is_multiple_of(size) {
            return Err(error(
                "RangeError",
                &::std::format!(
                    "start offset of {} should be a multiple of {size}",
                    kind.name()
                ),
            ));
        }
        let new_length = match length {
            Some(length) => match to_index(length) {
                Some(count) => Some(count),
                None if kind == Kind::Data => {
                    return Err(error(
                        "RangeError",
                        &::std::format!("Invalid DataView length {}", number_text(length)),
                    ));
                }
                None => {
                    return Err(error(
                        "RangeError",
                        &::std::format!("Invalid typed array length: {}", number_text(length)),
                    ));
                }
            },
            None => None,
        };
        let state = buffer.read();
        if state.detached {
            return Err(detached_error(if kind == Kind::Data {
                "DataView constructor"
            } else {
                "Construct"
            }));
        }
        let buffer_length = state.bytes.len();
        let tracking = state.max.is_some();
        drop(state);
        let outside = || {
            error(
                "RangeError",
                &::std::format!("Start offset {byte_offset} is outside the bounds of the buffer"),
            )
        };
        let count = match new_length {
            None => {
                if byte_offset > buffer_length {
                    return Err(outside());
                }
                if tracking {
                    return Ok(view_of(buffer.clone(), byte_offset, None, kind));
                }
                if kind != Kind::Data && !buffer_length.is_multiple_of(size) {
                    return Err(error(
                        "RangeError",
                        &::std::format!(
                            "byte length of {} should be a multiple of {size}",
                            kind.name()
                        ),
                    ));
                }
                (buffer_length - byte_offset) / size
            }
            Some(count) => {
                if kind == Kind::Data && byte_offset > buffer_length {
                    return Err(outside());
                }
                let fits = count
                    .checked_mul(size)
                    .and_then(|bytes| bytes.checked_add(byte_offset))
                    .is_some_and(|end| end <= buffer_length);
                if !fits {
                    return Err(error(
                        "RangeError",
                        &if kind == Kind::Data {
                            ::std::format!("Invalid DataView length {count}")
                        } else {
                            ::std::format!("Invalid typed array length: {count}")
                        },
                    ));
                }
                count
            }
        };
        Ok(view_of(buffer.clone(), byte_offset, Some(count), kind))
    }

    /// The element count of a view that must be in bounds for `operation`.
    fn valid(view: &View, operation: &str) -> Result<usize, Error> {
        view.extent().ok_or_else(|| detached_error(operation))
    }

    fn method(name: &str) -> String {
        ::std::format!("%TypedArray%.prototype.{name}")
    }

    /// `view.length`: 0 when out of bounds.
    pub fn length(view: &View) -> f64 {
        view.extent().unwrap_or(0) as f64
    }

    /// `view.byteLength`: 0 when out of bounds (a DataView throws instead).
    pub fn byte_length(view: &View) -> Result<f64, Error> {
        match view.extent() {
            Some(count) => Ok((count * view.0.kind.size()) as f64),
            None if view.0.kind == Kind::Data => {
                Err(detached_error("get DataView.prototype.byteLength"))
            }
            None => Ok(0.0),
        }
    }

    /// `view.byteOffset`: 0 when out of bounds (a DataView throws instead).
    pub fn byte_offset(view: &View) -> Result<f64, Error> {
        match view.extent() {
            Some(_) => Ok(view.0.byte_offset as f64),
            None if view.0.kind == Kind::Data => {
                Err(detached_error("get DataView.prototype.byteOffset"))
            }
            None => Ok(0.0),
        }
    }

    /// `view.buffer`.
    pub fn buffer(view: &View) -> ArrayBuffer {
        view.0.buffer.clone()
    }

    /// The integer index a numeric key names within the view, if any.
    fn element(index: f64, length: usize) -> Option<usize> {
        (index.fract() == 0.0 && index >= 0.0 && index < length as f64).then_some(index as usize)
    }

    /// ECMAScript ToUint32 (the integer part modulo 2^32).
    fn modular(value: f64) -> u32 {
        if value.is_finite() {
            value.trunc().rem_euclid(4_294_967_296.0) as u32
        } else {
            0
        }
    }

    /// A number rounded to binary16 directly (ties to even), as `Math.f16round`.
    fn to_f16(value: f64) -> u16 {
        let sign = if value.is_sign_negative() { 0x8000 } else { 0 };
        if value.is_nan() {
            return sign | 0x7e00;
        }
        let magnitude = value.abs();
        if magnitude >= 65520.0 {
            return sign | 0x7c00;
        }
        if magnitude < 6.103_515_625e-5 {
            // Subnormal halves are multiples of 2^-24 (the largest rounds up to the smallest
            // normal, whose bits follow on).
            return sign | (magnitude * 16_777_216.0).round_ties_even() as u16;
        }
        let mut exponent = ((magnitude.to_bits() >> 52) & 0x7ff) as i32 - 1023;
        let mut units = (magnitude / 2f64.powi(exponent) * 1024.0).round_ties_even() as u16;
        if units == 2048 {
            exponent += 1;
            units = 1024;
        }
        sign | (((exponent + 15) as u16) << 10) | (units - 1024)
    }

    /// The number a binary16 value holds.
    fn from_f16(bits: u16) -> f64 {
        let sign = if bits & 0x8000 != 0 { -1.0 } else { 1.0 };
        let exponent = i32::from((bits >> 10) & 0x1f);
        let fraction = f64::from(bits & 0x3ff);
        sign * match exponent {
            0 => fraction * 2f64.powi(-24),
            31 if fraction == 0.0 => f64::INFINITY,
            31 => f64::NAN,
            _ => (1.0 + fraction / 1024.0) * 2f64.powi(exponent - 15),
        }
    }

    /// Writes a number into `out` as an element of the kind (native-endian). Bigint kinds
    /// are written from their bits instead (`set_bits`).
    fn encode(kind: Kind, value: f64, out: &mut [u8]) {
        match kind {
            Kind::U8 | Kind::I8 | Kind::Data => out[0] = modular(value) as u8,
            Kind::U8Clamped => {
                out[0] = if value.is_nan() || value <= 0.0 {
                    0
                } else if value >= 255.0 {
                    255
                } else {
                    value.round_ties_even() as u8
                }
            }
            Kind::U16 | Kind::I16 => out.copy_from_slice(&(modular(value) as u16).to_ne_bytes()),
            Kind::U32 | Kind::I32 => out.copy_from_slice(&modular(value).to_ne_bytes()),
            Kind::F16 => out.copy_from_slice(&to_f16(value).to_ne_bytes()),
            Kind::F32 => out.copy_from_slice(&(value as f32).to_ne_bytes()),
            Kind::F64 => out.copy_from_slice(&value.to_ne_bytes()),
            Kind::I64 | Kind::U64 => out.copy_from_slice(&(value as i64).to_ne_bytes()),
        }
    }

    fn array<const N: usize>(bytes: &[u8]) -> [u8; N] {
        let mut out = [0; N];
        out.copy_from_slice(&bytes[..N]);
        out
    }

    /// The number an element of the kind holds (native-endian).
    fn decode(kind: Kind, bytes: &[u8]) -> f64 {
        match kind {
            Kind::U8 | Kind::U8Clamped | Kind::Data => f64::from(bytes[0]),
            Kind::I8 => f64::from(bytes[0] as i8),
            Kind::U16 => f64::from(u16::from_ne_bytes(array(bytes))),
            Kind::I16 => f64::from(i16::from_ne_bytes(array(bytes))),
            Kind::U32 => f64::from(u32::from_ne_bytes(array(bytes))),
            Kind::I32 => f64::from(i32::from_ne_bytes(array(bytes))),
            Kind::F16 => from_f16(u16::from_ne_bytes(array(bytes))),
            Kind::F32 => f64::from(f32::from_ne_bytes(array(bytes))),
            Kind::F64 => f64::from_ne_bytes(array(bytes)),
            Kind::I64 => i64::from_ne_bytes(array(bytes)) as f64,
            Kind::U64 => u64::from_ne_bytes(array(bytes)) as f64,
        }
    }

    /// The bytes of element `at` of a view.
    fn place(view: &View, at: usize) -> ::core::ops::Range<usize> {
        let size = view.0.kind.size();
        let start = view.0.byte_offset + at * size;
        start..start + size
    }

    /// `view[index]`: the element, or `None` (`undefined`) outside the view.
    pub fn get(view: &View, index: f64) -> Option<f64> {
        let state = view.0.buffer.read();
        let at = element(index, view.0.extent(&state)?)?;
        Some(decode(view.0.kind, &state.bytes[place(view, at)]))
    }

    /// `view[index] = value`: converted to the element kind; ignored outside the view.
    pub fn set(view: &View, index: f64, value: f64) {
        let mut state = view.0.buffer.write();
        let Some(count) = view.0.extent(&state) else {
            return;
        };
        let Some(at) = element(index, count) else {
            return;
        };
        encode(view.0.kind, value, &mut state.bytes[place(view, at)]);
    }

    /// `view[index]` of a BigInt64Array or BigUint64Array: the element's 64 bits.
    pub fn get_bits(view: &View, index: f64) -> Option<u64> {
        let state = view.0.buffer.read();
        let at = element(index, view.0.extent(&state)?)?;
        Some(u64::from_ne_bytes(array(&state.bytes[place(view, at)])))
    }

    /// `view[index] = value` of a BigInt64Array or BigUint64Array: the value's low 64 bits.
    pub fn set_bits(view: &View, index: f64, bits: u64) {
        let mut state = view.0.buffer.write();
        let Some(count) = view.0.extent(&state) else {
            return;
        };
        let Some(at) = element(index, count) else {
            return;
        };
        state.bytes[place(view, at)].copy_from_slice(&bits.to_ne_bytes());
    }

    /// `crypto.getRandomValues(view)`: the random `bytes` over the view's own.
    pub fn write_bytes(view: &View, bytes: &[u8]) -> View {
        let mut state = view.0.buffer.write();
        let base = view.0.byte_offset;
        if view.0.extent(&state).is_some() {
            state.bytes[base..base + bytes.len()].copy_from_slice(bytes);
        }
        view.clone()
    }

    /// The write that ends `sort(compare)`: the sorted elements over those the view still has
    /// (the comparator may have shrunk or detached its buffer). The view itself is `sort`'s
    /// result.
    pub fn write_back(view: &View, values: &[f64]) -> View {
        for (at, value) in values.iter().enumerate() {
            set(view, at as f64, *value);
        }
        view.clone()
    }

    /// `write_back` of a BigInt64Array or BigUint64Array.
    pub fn write_back_bits(view: &View, values: &[u64]) -> View {
        for (at, bits) in values.iter().enumerate() {
            set_bits(view, at as f64, *bits);
        }
        view.clone()
    }

    /// The view's elements as numbers (a snapshot; none when out of bounds).
    pub fn numbers(view: &View) -> Vec<f64> {
        let state = view.0.buffer.read();
        let Some(count) = view.0.extent(&state) else {
            return Vec::new();
        };
        let size = view.0.kind.size();
        let start = view.0.byte_offset;
        state.bytes[start..start + count * size]
            .chunks_exact(size)
            .map(|bytes| decode(view.0.kind, bytes))
            .collect()
    }

    /// The view's elements as numbers, for `operation`, which throws when the view is out of
    /// bounds.
    pub fn values(view: &View, operation: &str) -> Result<Vec<f64>, Error> {
        valid(view, operation)?;
        Ok(numbers(view))
    }

    /// The 64-bit elements of a BigInt64Array or BigUint64Array (none when out of bounds).
    pub fn bits(view: &View) -> Vec<u64> {
        let state = view.0.buffer.read();
        let Some(count) = view.0.extent(&state) else {
            return Vec::new();
        };
        let start = view.0.byte_offset;
        let (elements, _) = state.bytes[start..start + count * 8].as_chunks::<8>();
        elements
            .iter()
            .map(|bytes| u64::from_ne_bytes(*bytes))
            .collect()
    }

    /// The 64-bit elements, for `operation`, which throws when the view is out of bounds.
    pub fn bit_values(view: &View, operation: &str) -> Result<Vec<u64>, Error> {
        valid(view, operation)?;
        Ok(bits(view))
    }

    /// A view of a new buffer holding `values` converted to the kind.
    pub fn from_numbers(kind: Kind, values: &[f64]) -> View {
        let size = kind.size();
        let mut bytes = ::std::vec![0; values.len() * size];
        for (value, out) in values.iter().zip(bytes.chunks_exact_mut(size)) {
            encode(kind, *value, out);
        }
        view_of(buffer_of(bytes), 0, Some(values.len()), kind)
    }

    /// A BigInt64Array or BigUint64Array view of a new buffer holding `values`.
    pub fn from_bits(kind: Kind, values: &[u64]) -> View {
        let bytes = values.iter().flat_map(|bits| bits.to_ne_bytes()).collect();
        view_of(buffer_of(bytes), 0, Some(values.len()), kind)
    }

    /// A copy of the view's bytes (a Uint8Array snapshot or a host argument); none when out
    /// of bounds.
    pub fn bytes(view: &View) -> Vec<u8> {
        let state = view.0.buffer.read();
        let Some(count) = view.0.extent(&state) else {
            return Vec::new();
        };
        let start = view.0.byte_offset;
        state.bytes[start..start + count * view.0.kind.size()].to_vec()
    }

    /// Writes `element` (one element's bytes) over elements `start..end` (relative).
    fn fill_with(
        view: &View,
        element: &[u8],
        start: Option<f64>,
        end: Option<f64>,
    ) -> Result<View, Error> {
        let mut state = view.0.buffer.write();
        let length = view
            .0
            .extent(&state)
            .ok_or_else(|| detached_error(&method("fill")))?;
        let first = relative(start, length, 0);
        let last = relative(end, length, length).max(first);
        let size = view.0.kind.size();
        let base = view.0.byte_offset;
        for out in state.bytes[base + first * size..base + last * size].chunks_exact_mut(size) {
            out.copy_from_slice(element);
        }
        drop(state);
        Ok(view.clone())
    }

    /// `view.fill(value, start?, end?)`.
    pub fn fill(
        view: &View,
        value: f64,
        start: Option<f64>,
        end: Option<f64>,
    ) -> Result<View, Error> {
        let size = view.0.kind.size();
        let mut element = [0u8; 8];
        encode(view.0.kind, value, &mut element[..size]);
        fill_with(view, &element[..size], start, end)
    }

    /// `view.fill(value, start?, end?)` of a BigInt64Array or BigUint64Array.
    pub fn fill_bits(
        view: &View,
        bits: u64,
        start: Option<f64>,
        end: Option<f64>,
    ) -> Result<View, Error> {
        fill_with(view, &bits.to_ne_bytes(), start, end)
    }

    /// `view.subarray(begin?, end?)`: a view of the same buffer. A view that tracks its
    /// buffer's length gives one that does too when `end` is absent.
    pub fn subarray(view: &View, begin: Option<f64>, end: Option<f64>) -> Result<View, Error> {
        let length = view.extent().unwrap_or(0);
        let first = relative(begin, length, 0);
        let last = relative(end, length, length).max(first);
        let size = view.0.kind.size();
        let offset = (view.0.byte_offset + first * size) as f64;
        let count = if view.0.length.is_none() && end.is_none() {
            None
        } else {
            Some((last - first) as f64)
        };
        over(view.0.kind, &view.0.buffer, Some(offset), count)
    }

    /// `view.slice(begin?, end?)`: a view of a new buffer holding a copy of those elements.
    pub fn slice(view: &View, begin: Option<f64>, end: Option<f64>) -> Result<View, Error> {
        let length = valid(view, &method("slice"))?;
        let first = relative(begin, length, 0);
        let last = relative(end, length, length).max(first);
        let size = view.0.kind.size();
        let state = view.0.buffer.read();
        let base = view.0.byte_offset;
        let bytes = state.bytes[base + first * size..base + last * size].to_vec();
        Ok(view_of(
            buffer_of(bytes),
            0,
            Some(last - first),
            view.0.kind,
        ))
    }

    /// The element position `target.set(source, offset)` starts writing at, after its checks
    /// in order: a negative offset, the target out of bounds, the source out of bounds, a source
    /// that does not fit.
    fn set_start(
        view: &View,
        count: usize,
        offset: Option<f64>,
        source_valid: bool,
    ) -> Result<usize, Error> {
        let at = integer(offset.unwrap_or(0.0));
        if at < 0.0 {
            return Err(error("RangeError", "offset is out of bounds"));
        }
        let length = valid(view, &method("set"))?;
        if !source_valid {
            return Err(detached_error(&method("set")));
        }
        if at + count as f64 > length as f64 {
            return Err(error("RangeError", "offset is out of bounds"));
        }
        Ok(at as usize)
    }

    /// `target.set(values, offset?)` of numbers read before any write.
    pub fn set_numbers(view: &View, values: &[f64], offset: Option<f64>) -> Result<(), Error> {
        let at = set_start(view, values.len(), offset, true)?;
        let size = view.0.kind.size();
        let mut state = view.0.buffer.write();
        let base = view.0.byte_offset + at * size;
        for (value, out) in values
            .iter()
            .zip(state.bytes[base..base + values.len() * size].chunks_exact_mut(size))
        {
            encode(view.0.kind, *value, out);
        }
        Ok(())
    }

    /// `target.set(values, offset?)` of a BigInt64Array or BigUint64Array, from 64-bit values.
    pub fn set_bit_values(view: &View, values: &[u64], offset: Option<f64>) -> Result<(), Error> {
        let at = set_start(view, values.len(), offset, true)?;
        let mut state = view.0.buffer.write();
        let base = view.0.byte_offset + at * 8;
        let (elements, _) = state.bytes[base..base + values.len() * 8].as_chunks_mut::<8>();
        for (bits, out) in values.iter().zip(elements) {
            *out = bits.to_ne_bytes();
        }
        Ok(())
    }

    /// `target.set(source, offset?)` of another view: its elements are read in full before any
    /// write (so a source over the same buffer is copied first, as JavaScript does).
    pub fn set_view(view: &View, source: &View, offset: Option<f64>) -> Result<(), Error> {
        let present = source.extent();
        let at = set_start(view, present.unwrap_or(0), offset, present.is_some())?;
        if matches!(view.0.kind, Kind::I64 | Kind::U64) {
            set_bit_values(view, &bits(source), Some(at as f64))
        } else {
            set_numbers(view, &numbers(source), Some(at as f64))
        }
    }

    /// `view.copyWithin(target, start, end?)`: moves elements within the view (overlapping
    /// ranges as if through a copy).
    pub fn copy_within(
        view: &View,
        target: f64,
        start: f64,
        end: Option<f64>,
    ) -> Result<View, Error> {
        let mut state = view.0.buffer.write();
        let length = view
            .0
            .extent(&state)
            .ok_or_else(|| detached_error(&method("copyWithin")))?;
        let to = relative(Some(target), length, 0);
        let from = relative(Some(start), length, 0);
        let last = relative(end, length, length);
        let count = last.saturating_sub(from).min(length - to);
        if count > 0 {
            let size = view.0.kind.size();
            let base = view.0.byte_offset;
            state.bytes.copy_within(
                base + from * size..base + (from + count) * size,
                base + to * size,
            );
        }
        drop(state);
        Ok(view.clone())
    }

    /// `view.reverse()`: the elements in place, last first.
    pub fn reverse(view: &View) -> Result<View, Error> {
        let mut state = view.0.buffer.write();
        let length = view
            .0
            .extent(&state)
            .ok_or_else(|| detached_error(&method("reverse")))?;
        let size = view.0.kind.size();
        let base = view.0.byte_offset;
        let bytes = &mut state.bytes[base..base + length * size];
        for low in 0..length / 2 {
            let high = length - 1 - low;
            for byte in 0..size {
                bytes.swap(low * size + byte, high * size + byte);
            }
        }
        drop(state);
        Ok(view.clone())
    }

    /// `view.sort()`: numeric order; floats put `-0` before `+0` and every NaN last.
    pub fn sort(view: &View) -> Result<View, Error> {
        let mut state = view.0.buffer.write();
        let length = view
            .0
            .extent(&state)
            .ok_or_else(|| detached_error(&method("sort")))?;
        let kind = view.0.kind;
        let size = kind.size();
        let base = view.0.byte_offset;
        let bytes = &mut state.bytes[base..base + length * size];
        let mut elements: Vec<Vec<u8>> = bytes.chunks_exact(size).map(<[u8]>::to_vec).collect();
        match kind {
            Kind::I64 => elements.sort_by_key(|bits| i64::from_ne_bytes(array(bits))),
            Kind::U64 => elements.sort_by_key(|bits| u64::from_ne_bytes(array(bits))),
            _ => elements.sort_by(|a, b| {
                let (a, b) = (decode(kind, a), decode(kind, b));
                // NaN after every number; -0 before +0 (a total order on the rest).
                match (a.is_nan(), b.is_nan()) {
                    (true, true) => ::core::cmp::Ordering::Equal,
                    (true, false) => ::core::cmp::Ordering::Greater,
                    (false, true) => ::core::cmp::Ordering::Less,
                    _ => a.total_cmp(&b),
                }
            }),
        }
        for (element, out) in elements.iter().zip(bytes.chunks_exact_mut(size)) {
            out.copy_from_slice(element);
        }
        drop(state);
        Ok(view.clone())
    }

    /// The view a `for...of` loop iterates: it must be in bounds when the loop starts.
    pub fn iterate(view: &View) -> Result<View, Error> {
        valid(view, &method("values"))?;
        Ok(view.clone())
    }

    /// The length a `for...of` loop compares its index with at each step: the view's length
    /// now. A view that went out of bounds meanwhile throws, as the array iterator does.
    pub fn iter_length(view: &View) -> Result<f64, Error> {
        valid(view, "Array Iterator.prototype.next").map(|count| count as f64)
    }

    /// The length a callback method reads once, before its first call: the view must be in
    /// bounds for `operation`.
    pub fn callback_length(view: &View, operation: &str) -> Result<usize, Error> {
        valid(view, &method(operation))
    }

    /// Element `at` of a view a callback method reads when its turn comes. Only a program
    /// whose views never shrink reads views this way, so the element is always there.
    pub fn at(view: &View, at: usize) -> f64 {
        get(view, at as f64).unwrap_or(f64::NAN)
    }

    /// Element `at` of a BigInt64Array or BigUint64Array a callback method reads (see `at`).
    pub fn at_bits(view: &View, at: usize) -> u64 {
        get_bits(view, at as f64).unwrap_or(0)
    }

    fn data_range(view: &View, offset: f64, width: usize, operation: &str) -> Result<usize, Error> {
        let Some(at) = to_index(offset) else {
            return Err(error(
                "RangeError",
                "Offset is outside the bounds of the DataView",
            ));
        };
        let length = valid(view, &::std::format!("DataView.prototype.{operation}"))?;
        if at.checked_add(width).is_none_or(|end| end > length) {
            return Err(error(
                "RangeError",
                "Offset is outside the bounds of the DataView",
            ));
        }
        Ok(view.0.byte_offset + at)
    }

    /// `dataView.getX(offset, littleEndian?)` of a number: `width` bytes, signed or float.
    pub fn data_get(
        view: &View,
        offset: f64,
        little: bool,
        width: usize,
        signed: bool,
        float: bool,
        operation: &str,
    ) -> Result<f64, Error> {
        let start = data_range(view, offset, width, operation)?;
        let state = view.0.buffer.read();
        let mut raw = [0u8; 8];
        raw[..width].copy_from_slice(&state.bytes[start..start + width]);
        drop(state);
        if little != cfg!(target_endian = "little") {
            raw[..width].reverse();
        }
        let kind = match (width, signed, float) {
            (1, false, _) => Kind::U8,
            (1, true, _) => Kind::I8,
            (2, _, true) => Kind::F16,
            (2, false, _) => Kind::U16,
            (2, true, _) => Kind::I16,
            (4, _, true) => Kind::F32,
            (4, false, _) => Kind::U32,
            (4, true, _) => Kind::I32,
            _ => Kind::F64,
        };
        Ok(decode(kind, &raw[..width]))
    }

    /// `dataView.setX(offset, value, littleEndian?)` of a number.
    #[allow(clippy::too_many_arguments)]
    pub fn data_set(
        view: &View,
        offset: f64,
        value: f64,
        little: bool,
        width: usize,
        float: bool,
        operation: &str,
    ) -> Result<(), Error> {
        let start = data_range(view, offset, width, operation)?;
        let kind = match (width, float) {
            (1, _) => Kind::U8,
            (2, true) => Kind::F16,
            (2, false) => Kind::U16,
            (4, true) => Kind::F32,
            (4, false) => Kind::U32,
            _ => Kind::F64,
        };
        let mut raw = [0u8; 8];
        encode(kind, value, &mut raw[..width]);
        if little != cfg!(target_endian = "little") {
            raw[..width].reverse();
        }
        let mut state = view.0.buffer.write();
        state.bytes[start..start + width].copy_from_slice(&raw[..width]);
        Ok(())
    }

    /// `dataView.getBigInt64(offset, littleEndian?)` and `getBigUint64`: the 64 bits.
    pub fn data_get_bits(
        view: &View,
        offset: f64,
        little: bool,
        operation: &str,
    ) -> Result<u64, Error> {
        let start = data_range(view, offset, 8, operation)?;
        let raw: [u8; 8] = array(&view.0.buffer.read().bytes[start..start + 8]);
        Ok(if little {
            u64::from_le_bytes(raw)
        } else {
            u64::from_be_bytes(raw)
        })
    }

    /// `dataView.setBigInt64(offset, value, littleEndian?)` and `setBigUint64` of the value's
    /// low 64 bits.
    pub fn data_set_bits(
        view: &View,
        offset: f64,
        bits: u64,
        little: bool,
        operation: &str,
    ) -> Result<(), Error> {
        let start = data_range(view, offset, 8, operation)?;
        let raw = if little {
            bits.to_le_bytes()
        } else {
            bits.to_be_bytes()
        };
        view.0.buffer.write().bytes[start..start + 8].copy_from_slice(&raw);
        Ok(())
    }

    /// The element an `Atomics` operation reads and writes, after its checks (the view in
    /// bounds, then the index), as a byte range.
    fn atomic_place(
        view: &View,
        index: f64,
        operation: &str,
    ) -> Result<::core::ops::Range<usize>, Error> {
        let length = valid(view, &::std::format!("Atomics.{operation}"))?;
        match to_index(index) {
            Some(at) if at < length => Ok(place(view, at)),
            _ => Err(error("RangeError", "Invalid atomic access index")),
        }
    }

    /// The new bits of an atomic read-modify-write.
    fn combine(operation: &str, old: u64, value: u64, replacement: u64) -> u64 {
        match operation {
            "add" => old.wrapping_add(value),
            "sub" => old.wrapping_sub(value),
            "and" => old & value,
            "or" => old | value,
            "xor" => old ^ value,
            "exchange" => value,
            // compareExchange compares the bits the expected value has as an element.
            _ if old == value => replacement,
            _ => old,
        }
    }

    /// The bits of an element of up to 8 bytes, as an unsigned integer.
    fn raw_bits(bytes: &[u8]) -> u64 {
        let mut raw = [0u8; 8];
        if cfg!(target_endian = "little") {
            raw[..bytes.len()].copy_from_slice(bytes);
        } else {
            raw[8 - bytes.len()..].copy_from_slice(bytes);
        }
        u64::from_ne_bytes(raw)
    }

    /// Writes the low bits of `bits` into an element of `out.len()` bytes.
    fn write_raw(bits: u64, out: &mut [u8]) {
        let raw = bits.to_ne_bytes();
        let width = out.len();
        if cfg!(target_endian = "little") {
            out.copy_from_slice(&raw[..width]);
        } else {
            out.copy_from_slice(&raw[8 - width..]);
        }
    }

    /// The bits a number has as an element of an integer kind.
    fn number_bits(kind: Kind, value: f64) -> u64 {
        let mut raw = [0u8; 8];
        let size = kind.size();
        encode(kind, value, &mut raw[..size]);
        raw_bits(&raw[..size])
    }

    /// `Atomics.load`, `store`, `add`, `sub`, `and`, `or`, `xor`, `exchange` and
    /// `compareExchange` of an integer typed array of numbers. With no other thread, each one
    /// is the plain read and write. `store` returns its value as an integer; the others return
    /// the element as it was.
    pub fn atomic(
        operation: &str,
        view: &View,
        index: f64,
        value: f64,
        replacement: f64,
    ) -> Result<f64, Error> {
        let range = atomic_place(view, index, operation)?;
        let kind = view.0.kind;
        let mut state = view.0.buffer.write();
        let old = decode(kind, &state.bytes[range.clone()]);
        match operation {
            "load" => Ok(old),
            "store" => {
                let value = integer(value);
                encode(kind, value, &mut state.bytes[range]);
                Ok(value)
            }
            _ => {
                let old_bits = raw_bits(&state.bytes[range.clone()]);
                let new_bits = combine(
                    operation,
                    old_bits,
                    number_bits(kind, value),
                    number_bits(kind, replacement),
                );
                write_raw(new_bits, &mut state.bytes[range]);
                Ok(old)
            }
        }
    }

    /// The `Atomics` operations of a BigInt64Array or BigUint64Array, on 64-bit values.
    pub fn atomic_bits(
        operation: &str,
        view: &View,
        index: f64,
        value: u64,
        replacement: u64,
    ) -> Result<u64, Error> {
        let range = atomic_place(view, index, operation)?;
        let mut state = view.0.buffer.write();
        let old = u64::from_ne_bytes(array(&state.bytes[range.clone()]));
        match operation {
            "load" => Ok(old),
            "store" => {
                state.bytes[range].copy_from_slice(&value.to_ne_bytes());
                Ok(value)
            }
            _ => {
                let new = combine(operation, old, value, replacement);
                state.bytes[range].copy_from_slice(&new.to_ne_bytes());
                Ok(old)
            }
        }
    }

    /// `Atomics.notify(view, index, count?)`: with no thread waiting, it wakes none.
    pub fn notify(view: &View, index: f64, _count: f64) -> Result<f64, Error> {
        atomic_place(view, index, "notify")?;
        Ok(0.0)
    }

    /// `Atomics.wait(view, index, value, timeout)` of an Int32Array: on a SharedArrayBuffer
    /// (else V8's TypeError), "not-equal" when the element differs, else "timed-out" once the
    /// timeout (in milliseconds, NaN for ever) has passed, since no other thread can notify.
    pub fn wait(view: &View, index: f64, value: f64, timeout: f64) -> Result<Vec<u16>, Error> {
        let kind = view.0.kind;
        wait_bits(view, index, number_bits(kind, value), timeout)
    }

    /// `Atomics.wait` of a BigInt64Array (or an Int32Array, with the value's bits).
    pub fn wait_bits(view: &View, index: f64, value: u64, timeout: f64) -> Result<Vec<u16>, Error> {
        if !view.0.buffer.read().shared {
            let name = if view.0.kind.size() == 8 {
                "BigInt64Array"
            } else {
                "Int32Array"
            };
            return Err(error(
                "TypeError",
                &::std::format!("[object {name}] is not a shared typed array."),
            ));
        }
        let range = atomic_place(view, index, "wait")?;
        let current = raw_bits(&view.0.buffer.read().bytes[range.clone()]);
        let mask = if range.len() == 8 {
            u64::MAX
        } else {
            (1u64 << (range.len() * 8)) - 1
        };
        if current != value & mask {
            return Ok("not-equal".encode_utf16().collect());
        }
        if timeout.is_nan() || timeout == f64::INFINITY {
            // No thread can notify: Node.js blocks for ever.
            loop {
                ::std::thread::park();
            }
        }
        let millis = timeout.max(0.0);
        let start = ::std::time::Instant::now();
        let total = ::std::time::Duration::from_secs_f64(millis / 1000.0);
        while start.elapsed() < total {
            ::std::thread::sleep(total - start.elapsed());
        }
        Ok("timed-out".encode_utf16().collect())
    }

    /// `Atomics.isLockFree(size)`.
    pub fn is_lock_free(size: f64) -> bool {
        size == 1.0 || size == 2.0 || size == 4.0 || size == 8.0
    }
}
