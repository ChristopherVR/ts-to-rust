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

    /// The bytes of an ArrayBuffer. A detached buffer has no bytes.
    #[derive(Debug, Default)]
    pub struct BufferState {
        pub bytes: Vec<u8>,
        pub detached: bool,
    }

    /// An `ArrayBuffer`: a shared handle, compared by identity.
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
        length: usize,
        kind: Kind,
    }

    /// A typed array or DataView over an ArrayBuffer: a shared handle, compared by identity.
    #[derive(Clone, Debug)]
    pub struct View(Arc<ViewState>);

    impl PartialEq for View {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    fn error(name: &str, message: &str) -> Error {
        Error::new(name, message.encode_utf16().collect())
    }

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

    fn buffer_of(bytes: Vec<u8>) -> ArrayBuffer {
        ArrayBuffer(Arc::new(RwLock::new(BufferState {
            bytes,
            detached: false,
        })))
    }

    /// `new ArrayBuffer(length)`.
    pub fn buffer_new(length: f64) -> Result<ArrayBuffer, Error> {
        let Some(length) = to_index(length) else {
            return Err(error("RangeError", "Invalid array buffer length"));
        };
        if length > 0x1_0000_0000_0000 {
            return Err(error("RangeError", "Array buffer allocation failed"));
        }
        allocate(length).map(buffer_of)
    }

    /// An ArrayBuffer holding `bytes`.
    pub fn buffer_from(bytes: Vec<u8>) -> ArrayBuffer {
        buffer_of(bytes)
    }

    /// `buffer.byteLength` (0 once detached).
    pub fn buffer_length(buffer: &ArrayBuffer) -> f64 {
        buffer.read().bytes.len() as f64
    }

    /// `buffer.detached`.
    pub fn detached(buffer: &ArrayBuffer) -> bool {
        buffer.read().detached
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

    /// `buffer.slice(start?, end?)`: a copy of those bytes in a new buffer.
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
        Ok(buffer_of(state.bytes[first..last].to_vec()))
    }

    /// `buffer.transfer(length?)` (and `transferToFixedLength`): the bytes move into a new
    /// buffer, cut or zero-extended to `length`, and the old one is detached.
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
        Ok(buffer_of(bytes))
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

    fn view_of(buffer: ArrayBuffer, byte_offset: usize, length: usize, kind: Kind) -> View {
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
            .filter(|size| *size <= 0x1_0000_0000_0000)
        else {
            return Err(error("RangeError", "Array buffer allocation failed"));
        };
        Ok(view_of(buffer_of(allocate(size)?), 0, count, kind))
    }

    /// `new XArray(buffer, byteOffset?, length?)` and `new DataView(buffer, byteOffset?,
    /// byteLength?)`, with JavaScript's range errors.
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
        drop(state);
        let outside = || {
            error(
                "RangeError",
                &::std::format!("Start offset {byte_offset} is outside the bounds of the buffer"),
            )
        };
        let count = match new_length {
            None => {
                if kind != Kind::Data && !buffer_length.is_multiple_of(size) {
                    return Err(error(
                        "RangeError",
                        &::std::format!(
                            "byte length of {} should be a multiple of {size}",
                            kind.name()
                        ),
                    ));
                }
                if byte_offset > buffer_length {
                    return Err(outside());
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
        Ok(view_of(buffer.clone(), byte_offset, count, kind))
    }

    /// Whether the view's buffer is detached.
    fn gone(view: &View) -> bool {
        view.0.buffer.read().detached
    }

    /// `view.length`: 0 once the buffer is detached.
    pub fn length(view: &View) -> f64 {
        if gone(view) {
            0.0
        } else {
            view.0.length as f64
        }
    }

    /// `view.byteLength`: 0 once the buffer is detached (a DataView throws instead).
    pub fn byte_length(view: &View) -> Result<f64, Error> {
        if gone(view) {
            if view.0.kind == Kind::Data {
                return Err(detached_error("get DataView.prototype.byteLength"));
            }
            return Ok(0.0);
        }
        Ok((view.0.length * view.0.kind.size()) as f64)
    }

    /// `view.byteOffset`: 0 once the buffer is detached (a DataView throws instead).
    pub fn byte_offset(view: &View) -> Result<f64, Error> {
        if gone(view) {
            if view.0.kind == Kind::Data {
                return Err(detached_error("get DataView.prototype.byteOffset"));
            }
            return Ok(0.0);
        }
        Ok(view.0.byte_offset as f64)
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

    /// Writes a number into `out` as an element of the kind (native-endian).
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

    /// `view[index]`: the element, or `None` (`undefined`) outside the view.
    pub fn get(view: &View, index: f64) -> Option<f64> {
        let state = view.0.buffer.read();
        if state.detached {
            return None;
        }
        let at = element(index, view.0.length)?;
        let size = view.0.kind.size();
        let start = view.0.byte_offset + at * size;
        Some(decode(view.0.kind, &state.bytes[start..start + size]))
    }

    /// `view[index] = value`: converted to the element kind; ignored outside the view.
    pub fn set(view: &View, index: f64, value: f64) {
        let mut state = view.0.buffer.write();
        if state.detached {
            return;
        }
        let Some(at) = element(index, view.0.length) else {
            return;
        };
        let size = view.0.kind.size();
        let start = view.0.byte_offset + at * size;
        encode(view.0.kind, value, &mut state.bytes[start..start + size]);
    }

    /// The view's elements as numbers (a snapshot).
    pub fn numbers(view: &View) -> Vec<f64> {
        let state = view.0.buffer.read();
        if state.detached {
            return Vec::new();
        }
        let size = view.0.kind.size();
        let start = view.0.byte_offset;
        state.bytes[start..start + view.0.length * size]
            .chunks_exact(size)
            .map(|bytes| decode(view.0.kind, bytes))
            .collect()
    }

    /// A view of a new buffer holding `values` converted to the kind.
    pub fn from_numbers(kind: Kind, values: &[f64]) -> View {
        let size = kind.size();
        let mut bytes = ::std::vec![0; values.len() * size];
        for (value, out) in values.iter().zip(bytes.chunks_exact_mut(size)) {
            encode(kind, *value, out);
        }
        view_of(buffer_of(bytes), 0, values.len(), kind)
    }

    /// A copy of the view's bytes (a Uint8Array snapshot or a host argument).
    pub fn bytes(view: &View) -> Vec<u8> {
        let state = view.0.buffer.read();
        if state.detached {
            return Vec::new();
        }
        let start = view.0.byte_offset;
        state.bytes[start..start + view.0.length * view.0.kind.size()].to_vec()
    }

    /// `view.fill(value, start?, end?)`.
    pub fn fill(view: &View, value: f64, start: Option<f64>, end: Option<f64>) -> View {
        let mut state = view.0.buffer.write();
        if !state.detached {
            let length = view.0.length;
            let first = relative(start, length, 0);
            let last = relative(end, length, length).max(first);
            let size = view.0.kind.size();
            let mut element = [0u8; 8];
            encode(view.0.kind, value, &mut element[..size]);
            let base = view.0.byte_offset;
            for out in state.bytes[base + first * size..base + last * size].chunks_exact_mut(size) {
                out.copy_from_slice(&element[..size]);
            }
        }
        drop(state);
        view.clone()
    }

    /// `view.subarray(begin?, end?)`: a view of the same buffer.
    pub fn subarray(view: &View, begin: Option<f64>, end: Option<f64>) -> View {
        let length = length(view) as usize;
        let first = relative(begin, length, 0);
        let last = relative(end, length, length).max(first);
        let offset = view.0.byte_offset + first * view.0.kind.size();
        view_of(view.0.buffer.clone(), offset, last - first, view.0.kind)
    }

    /// `view.slice(begin?, end?)`: a view of a new buffer holding a copy of those elements.
    pub fn slice(view: &View, begin: Option<f64>, end: Option<f64>) -> View {
        let length = length(view) as usize;
        let first = relative(begin, length, 0);
        let last = relative(end, length, length).max(first);
        let size = view.0.kind.size();
        let state = view.0.buffer.read();
        let bytes = if state.detached {
            Vec::new()
        } else {
            let base = view.0.byte_offset;
            state.bytes[base + first * size..base + last * size].to_vec()
        };
        view_of(buffer_of(bytes), 0, last - first, view.0.kind)
    }

    /// `target.set(values, offset?)` of numbers read before any write (so a source viewing the
    /// same buffer is copied first, as JavaScript does).
    pub fn set_numbers(view: &View, values: &[f64], offset: Option<f64>) -> Result<(), Error> {
        let at = integer(offset.unwrap_or(0.0));
        let length = length(view);
        if at < 0.0 || at + values.len() as f64 > length {
            return Err(error("RangeError", "offset is out of bounds"));
        }
        let at = at as usize;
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

    fn data_range(view: &View, offset: f64, width: usize, operation: &str) -> Result<usize, Error> {
        let Some(at) = to_index(offset) else {
            return Err(error(
                "RangeError",
                "Offset is outside the bounds of the DataView",
            ));
        };
        if gone(view) {
            return Err(detached_error(&::std::format!(
                "DataView.prototype.{operation}"
            )));
        }
        if at.checked_add(width).is_none_or(|end| end > view.0.length) {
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
}
