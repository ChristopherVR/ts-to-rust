/// Node.js Buffer values. Each view has its own identity and shares its bytes
/// with the buffer it was sliced from. Wrapping an ArrayBuffer shares storage.
pub mod __tsr_host_node_buffer {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::string::String;
    use ::std::sync::{Arc, Mutex, MutexGuard};
    use ::std::vec::Vec;

    #[derive(Clone, Debug)]
    pub struct Buffer(Arc<View>);

    #[derive(Debug)]
    struct View {
        data: Arc<Mutex<Vec<u8>>>,
        start: usize,
        end: usize,
    }

    impl PartialEq for Buffer {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    fn valid_size(size: f64) -> bool {
        (0.0..=9_007_199_254_740_991.0).contains(&size)
    }

    // Node formats large, integral sizes with underscores and shows nonfinite
    // values and exponents using JavaScript's spellings.
    fn number_text(size: f64) -> String {
        if size.is_infinite() {
            return if size.is_sign_negative() {
                "-Infinity"
            } else {
                "Infinity"
            }
            .into();
        }
        if size.abs() >= 1e21 {
            ::std::format!("{size:e}").replace('e', "e+")
        } else if size != 0.0 && size.abs() < 1e-6 {
            ::std::format!("{size:e}")
        } else {
            size.to_string()
        }
    }

    fn received_size(size: f64) -> String {
        let mut text = number_text(size);
        if size.abs() > 4_294_967_296.0 && size.fract() == 0.0 {
            group_digits(&mut text);
        }
        text
    }

    fn group_digits(text: &mut String) {
        let start = usize::from(text.starts_with('-'));
        let mut i = text.len();
        while i > start + 3 {
            i -= 3;
            text.insert(i, '_');
        }
    }

    fn range_error(name: &str, value: f64, requirement: &str) -> Error {
        let message = ::std::format!(
            "The value of \"{name}\" is out of range. It must be {requirement}. Received {}",
            received_size(value)
        );
        Error::new("RangeError", message.encode_utf16().collect())
    }

    const SIZE_RANGE: &str = ">= 0 && <= 9007199254740991";

    fn allocate(len: usize, byte: u8, failure: &str) -> Result<Vec<u8>, Error> {
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(len)
            .map_err(|_| Error::new("RangeError", failure.encode_utf16().collect()))?;
        bytes.resize(len, byte);
        Ok(bytes)
    }

    pub fn alloc(size: f64) -> Result<Buffer, Error> {
        alloc_number(size, 0.0)
    }

    fn byte(value: f64) -> u8 {
        value.trunc().rem_euclid(256.0) as u8
    }

    pub fn alloc_number(size: f64, fill: f64) -> Result<Buffer, Error> {
        if !valid_size(size) {
            return Err(range_error("size", size, SIZE_RANGE));
        }
        allocate(size as usize, byte(fill), "Array buffer allocation failed").map(from_bytes)
    }

    fn fill_pattern(target: &mut [u8], pattern: &[u8]) {
        for part in target.chunks_mut(pattern.len()) {
            part.copy_from_slice(&pattern[..part.len()]);
        }
    }

    pub fn alloc_buffer(size: f64, fill: Buffer, typed: bool) -> Result<Buffer, Error> {
        let buffer = alloc(size)?;
        if buffer.0.end != 0 {
            let view = &fill.0;
            if view.start == view.end {
                return Err(empty_pattern(typed));
            }
            fill_pattern(&mut data(&buffer.0), &data(view)[view.start..view.end]);
        }
        Ok(buffer)
    }

    pub fn alloc_text(size: f64, fill: &[u16], name: &[u16]) -> Result<Buffer, Error> {
        let buffer = alloc(size)?;
        // Node skips encoding validation for an exact size of zero.
        if size == 0.0 {
            return Ok(buffer);
        }
        fill_text(buffer, fill, Some(0.0), None, name)
    }

    fn fill_range(
        view: &View,
        offset: Option<f64>,
        end: Option<f64>,
    ) -> Result<::core::ops::Range<usize>, Error> {
        // An omitted offset resets both bounds even when end is present.
        match offset {
            None => Ok(view.start..view.end),
            Some(start) => view_range(view, start, end, "offset", "end"),
        }
    }

    pub fn fill_number(
        buffer: Buffer,
        value: f64,
        offset: Option<f64>,
        end: Option<f64>,
    ) -> Result<Buffer, Error> {
        let range = fill_range(&buffer.0, offset, end)?;
        data(&buffer.0)[range].fill(byte(value));
        Ok(buffer)
    }

    pub fn fill_text(
        buffer: Buffer,
        value: &[u16],
        offset: Option<f64>,
        end: Option<f64>,
        name: &[u16],
    ) -> Result<Buffer, Error> {
        // Node selects the encoding overload before checking offsets.
        let format = if offset.is_none() {
            Encoding::Utf8
        } else {
            input_encoding(name)?
        };
        let range = fill_range(&buffer.0, offset, end)?;
        if range.is_empty() {
            return Ok(buffer);
        }
        if value.is_empty() {
            data(&buffer.0)[range].fill(0);
        } else {
            let pattern = encode(value, format);
            if pattern.is_empty() {
                return Err(invalid_fill(inspect_fill(value)));
            }
            fill_pattern(&mut data(&buffer.0)[range], &pattern);
        }
        Ok(buffer)
    }

    pub fn fill_buffer(
        buffer: Buffer,
        value: Buffer,
        offset: Option<f64>,
        end: Option<f64>,
        typed: bool,
    ) -> Result<Buffer, Error> {
        let range = fill_range(&buffer.0, offset, end)?;
        if range.is_empty() {
            return Ok(buffer);
        }
        let source = &value.0;
        if source.start == source.end {
            return Err(empty_pattern(typed));
        }
        // The source may overlap the destination. Capture just the bytes
        // needed for one repetition before taking the destination lock.
        let count = range.len().min(source.end - source.start);
        let pattern = data(source)[source.start..source.start + count].to_vec();
        fill_pattern(&mut data(&buffer.0)[range], &pattern);
        Ok(buffer)
    }

    fn empty_pattern(typed: bool) -> Error {
        let text = if typed {
            "Uint8Array(0) []"
        } else {
            "<Buffer >"
        };
        invalid_fill(text.encode_utf16().collect())
    }

    fn invalid_fill(value: Vec<u16>) -> Error {
        let mut message: Vec<_> = "The argument 'value' is invalid. Received "
            .encode_utf16()
            .collect();
        message.extend(value);
        Error::new("TypeError", message)
    }

    // Node uses util.inspect for the offending string, capped at 128 code units.
    fn inspect_fill(fill: &[u16]) -> Vec<u16> {
        use ::std::fmt::Write;
        let text = String::from_utf16_lossy(fill);
        let quote = if !text.contains('\'') {
            '\''
        } else if !text.contains('"') {
            '"'
        } else if !text.contains('`') && !text.contains("${") {
            '`'
        } else {
            '\''
        };
        let mut result = String::from(quote);
        for unit in char::decode_utf16(fill.iter().copied()) {
            match unit {
                Err(err) => write!(result, "\\u{:04x}", err.unpaired_surrogate()).unwrap(),
                Ok('\x08') => result.push_str("\\b"),
                Ok('\t') => result.push_str("\\t"),
                Ok('\n') => result.push_str("\\n"),
                Ok('\x0c') => result.push_str("\\f"),
                Ok('\r') => result.push_str("\\r"),
                Ok(c) if c.is_control() => write!(result, "\\x{:02X}", c as u32).unwrap(),
                Ok(c) => {
                    if c == quote || c == '\\' {
                        result.push('\\');
                    }
                    result.push(c);
                }
            }
        }
        result.push(quote);
        let mut units: Vec<_> = result.encode_utf16().collect();
        if units.len() > 128 {
            units.truncate(128);
            units.extend("...".encode_utf16());
        }
        units
    }

    fn copy_parts(parts: &[Buffer], output: &mut [u8]) {
        let mut offset = 0;
        for Buffer(view) in parts {
            if offset == output.len() {
                break;
            }
            let count = (view.end - view.start).min(output.len() - offset);
            output[offset..offset + count]
                .copy_from_slice(&data(view)[view.start..view.start + count]);
            offset += count;
        }
    }

    pub fn concat(parts: Vec<Buffer>) -> Buffer {
        let len = parts.iter().map(|Buffer(view)| view.end - view.start).sum();
        let mut output = ::std::vec![0; len];
        copy_parts(&parts, &mut output);
        from_bytes(output)
    }

    pub fn concat_length(parts: Vec<Buffer>, length: f64) -> Result<Buffer, Error> {
        if parts.is_empty() {
            return Ok(from_bytes(Vec::new()));
        }
        if length.fract() != 0.0 {
            return Err(range_error("length", length, "an integer"));
        }
        if !valid_size(length) {
            return Err(range_error("length", length, SIZE_RANGE));
        }
        let mut output = allocate(length as usize, 0, "Failed to allocate memory")?;
        copy_parts(&parts, &mut output);
        Ok(from_bytes(output))
    }

    fn data(view: &View) -> MutexGuard<'_, Vec<u8>> {
        view.data
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    pub fn is_buffer(_: Buffer) -> bool {
        true
    }

    pub fn is_bytes(_: Vec<u8>) -> bool {
        false
    }

    pub fn from_bytes(bytes: Vec<u8>) -> Buffer {
        Buffer(Arc::new(View {
            start: 0,
            end: bytes.len(),
            data: Arc::new(Mutex::new(bytes)),
        }))
    }

    /// Runs `f` on the buffer's mutable byte slice.
    pub fn with_bytes_mut<R>(buffer: &Buffer, f: impl FnOnce(&mut [u8]) -> R) -> R {
        let view = &buffer.0;
        let mut bytes = data(view);
        f(&mut bytes[view.start..view.end])
    }

    /// Buffer.from(arrayBuffer, offset, length) checks the raw values before
    /// the typed array constructor truncates them. Omitted length uses the rest.
    pub fn wrap(buffer: Buffer, offset: f64, length: Option<f64>) -> Result<Buffer, Error> {
        let view = &buffer.0;
        let offset = if offset.is_nan() { 0.0 } else { offset };
        let remaining = (view.end - view.start) as f64 - offset;
        let bounds = |field: &str| {
            let message = ::std::format!("\"{field}\" is outside of buffer bounds");
            Error::new("RangeError", message.encode_utf16().collect())
        };
        if remaining < 0.0 {
            return Err(bounds("offset"));
        }
        if length.is_some_and(|len| len > remaining) {
            return Err(bounds("length"));
        }
        if offset.trunc() < 0.0 {
            let message = ::std::format!(
                "Start offset {} is outside the bounds of the buffer",
                number_text(offset)
            );
            return Err(Error::new("RangeError", message.encode_utf16().collect()));
        }
        let start = view.start + offset as usize;
        let count = length.map_or(view.end - start, |len| len as usize);
        // A negative offset just above -1 can round remaining up by one byte.
        // V8 checks the final integer window again when creating its view.
        if count > view.end - start {
            let message = ::std::format!("Invalid typed array length: {count}");
            return Err(Error::new("RangeError", message.encode_utf16().collect()));
        }
        Ok(Buffer(Arc::new(View {
            data: Arc::clone(&view.data),
            start,
            end: start + count,
        })))
    }

    pub fn bytes(buffer: Buffer) -> Vec<u8> {
        let view = &buffer.0;
        data(view)[view.start..view.end].to_vec()
    }

    pub fn length(buffer: Buffer) -> f64 {
        (buffer.0.end - buffer.0.start) as f64
    }

    fn compare_views(
        source: &View,
        a: ::core::ops::Range<usize>,
        target: &View,
        b: ::core::ops::Range<usize>,
    ) -> f64 {
        // Lock a shared backing store once. Acquire distinct locks in address
        // order so concurrent comparisons can read both views without copying.
        let order = if Arc::ptr_eq(&source.data, &target.data) {
            let bytes = data(source);
            bytes[a].cmp(&bytes[b])
        } else if Arc::as_ptr(&source.data) < Arc::as_ptr(&target.data) {
            let left = data(source);
            left[a].cmp(&data(target)[b])
        } else {
            let right = data(target);
            data(source)[a].cmp(&right[b])
        };
        match order {
            ::core::cmp::Ordering::Less => -1.0,
            ::core::cmp::Ordering::Equal => 0.0,
            ::core::cmp::Ordering::Greater => 1.0,
        }
    }

    pub fn compare(source: Buffer, target: Buffer) -> f64 {
        let (a, b) = (&source.0, &target.0);
        compare_views(a, a.start..a.end, b, b.start..b.end)
    }

    fn view_bound(name: &str, value: f64, len: usize) -> Result<usize, Error> {
        if value.fract() != 0.0 {
            return Err(range_error(name, value, "an integer"));
        }
        if !(0.0..=len as f64).contains(&value) {
            return Err(range_error(
                name,
                value,
                &::std::format!(">= 0 && <= {len}"),
            ));
        }
        Ok(value as usize)
    }

    fn safe_index(name: &str, value: f64) -> Result<usize, Error> {
        if value.fract() != 0.0 {
            return Err(range_error(name, value, "an integer"));
        }
        if !valid_size(value) {
            return Err(range_error(name, value, SIZE_RANGE));
        }
        Ok(value as usize)
    }

    // Offsets and lengths count elements. Keep the iterator grouped by
    // element until after clipping, including for binary16 values.
    pub fn copy_bytes_from<const WIDTH: usize>(
        elements: impl ::core::iter::ExactSizeIterator<Item = [u8; WIDTH]>,
        offset: f64,
        length: Option<f64>,
    ) -> Result<Buffer, Error> {
        let len = elements.len();
        if len == 0 {
            return Ok(from_bytes(Vec::new()));
        }
        let start = safe_index("offset", offset)?;
        if start >= len {
            return Ok(from_bytes(Vec::new()));
        }
        let count = safe_index("length", length.unwrap_or(len as f64))?.min(len - start);
        let mut bytes = Vec::with_capacity(count * WIDTH);
        for element in elements.skip(start).take(count) {
            bytes.extend_from_slice(&element);
        }
        Ok(from_bytes(bytes))
    }

    fn view_range(
        view: &View,
        start: f64,
        end: Option<f64>,
        start_name: &str,
        end_name: &str,
    ) -> Result<::core::ops::Range<usize>, Error> {
        let start = safe_index(start_name, start)?;
        let len = view.end - view.start;
        let end = view_bound(end_name, end.unwrap_or(len as f64), len)?;
        // A start past the end denotes an empty slice.
        Ok(view.start + start.min(end)..view.start + end)
    }

    pub fn compare_range(
        source: Buffer,
        target: Buffer,
        target_start: f64,
        target_end: Option<f64>,
        source_start: f64,
        source_end: Option<f64>,
    ) -> Result<f64, Error> {
        let b = view_range(
            &target.0,
            target_start,
            target_end,
            "targetStart",
            "targetEnd",
        )?;
        let a = view_range(
            &source.0,
            source_start,
            source_end,
            "sourceStart",
            "sourceEnd",
        )?;
        Ok(compare_views(&source.0, a, &target.0, b))
    }

    fn index(view: &View, i: f64) -> Option<usize> {
        (i.fract() == 0.0 && i >= 0.0 && i < (view.end - view.start) as f64)
            .then(|| view.start + i as usize)
    }

    pub fn optional_get(buffer: Buffer, i: f64) -> Option<f64> {
        index(&buffer.0, i).map(|at| f64::from(data(&buffer.0)[at]))
    }

    pub fn at(buffer: Buffer, i: f64) -> Option<f64> {
        let i = if i.is_nan() { 0.0 } else { i.trunc() };
        let view = &buffer.0;
        let offset = if i < 0.0 {
            (view.end - view.start) as f64 + i
        } else {
            i
        };
        optional_get(buffer, offset)
    }

    pub fn join(buffer: Buffer, separator: &[u16]) -> Vec<u16> {
        let view = &buffer.0;
        let mut out = Vec::with_capacity(view.end - view.start);
        for (i, &byte) in data(view)[view.start..view.end].iter().enumerate() {
            if i != 0 {
                out.extend_from_slice(separator);
            }
            // A byte has at most three decimal digits. Emit them directly
            // into the UTF-16 result without allocating a string per byte.
            if byte >= 100 {
                out.push(u16::from(b'0' + byte / 100));
            }
            if byte >= 10 {
                out.push(u16::from(b'0' + byte / 10 % 10));
            }
            out.push(u16::from(b'0' + byte % 10));
        }
        out
    }

    /// Indexed assignment returns its right-hand side, even for ignored writes.
    pub fn set(buffer: Buffer, i: f64, value: f64) -> f64 {
        if let Some(at) = index(&buffer.0, i) {
            data(&buffer.0)[at] = byte(value);
        }
        value
    }

    fn relative(view: &View, value: f64) -> usize {
        let offset = value.trunc();
        if offset < 0.0 {
            view.end.saturating_sub((-offset) as usize).max(view.start)
        } else {
            view.start.saturating_add(offset as usize).min(view.end)
        }
    }

    pub fn slice(buffer: Buffer, start: f64, end: f64) -> Buffer {
        let view = &buffer.0;
        let start = relative(view, start);
        Buffer(Arc::new(View {
            data: Arc::clone(&view.data),
            start,
            end: relative(view, end).max(start),
        }))
    }

    fn copy_index(value: f64) -> f64 {
        if value.is_finite() {
            value.floor()
        } else {
            0.0
        }
    }

    fn copy_range(
        source: &View,
        capacity: usize,
        target_start: f64,
        source_start: f64,
        source_end: Option<f64>,
    ) -> Result<(usize, ::core::ops::Range<usize>), Error> {
        // Buffer.copy floors fractions and maps non-finite arguments to zero.
        // Even an empty copy validates all three positions in order.
        let len = source.end - source.start;
        let to = copy_index(target_start);
        if to < 0.0 {
            return Err(range_error("targetStart", to, ">= 0"));
        }
        let from = view_bound("sourceStart", copy_index(source_start), len)?;
        let end = source_end.map_or(len as f64, copy_index);
        if end < 0.0 {
            return Err(range_error("sourceEnd", end, ">= 0"));
        }
        let to = (to as usize).min(capacity);
        let count = (end as usize)
            .min(len)
            .saturating_sub(from)
            .min(capacity - to);
        let start = source.start + from;
        Ok((to, start..start + count))
    }

    pub fn copy_to_bytes(
        source: Buffer,
        target: &mut [u8],
        target_start: f64,
        source_start: f64,
        source_end: Option<f64>,
    ) -> Result<f64, Error> {
        let (to, range) = copy_range(
            &source.0,
            target.len(),
            target_start,
            source_start,
            source_end,
        )?;
        let count = range.len();
        target[to..to + count].copy_from_slice(&data(&source.0)[range]);
        Ok(count as f64)
    }

    pub fn copy(
        source: Buffer,
        target: Buffer,
        target_start: f64,
        source_start: f64,
        source_end: Option<f64>,
    ) -> Result<f64, Error> {
        let (src, dst) = (&source.0, &target.0);
        let (to, range) = copy_range(
            src,
            dst.end - dst.start,
            target_start,
            source_start,
            source_end,
        )?;
        let count = range.len();
        let start = dst.start + to;
        // Overlapping views need a single memmove. Otherwise lock in the same
        // address order as compare_views so opposite copies cannot deadlock.
        if Arc::ptr_eq(&src.data, &dst.data) {
            data(src).copy_within(range, start);
        } else if Arc::as_ptr(&src.data) < Arc::as_ptr(&dst.data) {
            let bytes = data(src);
            data(dst)[start..start + count].copy_from_slice(&bytes[range]);
        } else {
            let mut bytes = data(dst);
            bytes[start..start + count].copy_from_slice(&data(src)[range]);
        }
        Ok(count as f64)
    }

    pub fn copy_within(buffer: Buffer, to: f64, start: f64, end: f64) -> Buffer {
        let view = &buffer.0;
        let to = relative(view, to);
        let start = relative(view, start);
        let count = relative(view, end).saturating_sub(start).min(view.end - to);
        data(view).copy_within(start..start + count, to);
        buffer
    }

    pub fn reverse(buffer: Buffer) -> Buffer {
        let view = &buffer.0;
        data(view)[view.start..view.end].reverse();
        buffer
    }

    pub fn sort(buffer: Buffer) -> Buffer {
        let view = &buffer.0;
        data(view)[view.start..view.end].sort_unstable();
        buffer
    }

    pub fn swap(buffer: Buffer, width: f64) -> Result<Buffer, Error> {
        let view = &buffer.0;
        let width = match width {
            2.0 => 2,
            4.0 => 4,
            8.0 => 8,
            _ => return Err(range_error("width", width, "2, 4 or 8")),
        };
        if !(view.end - view.start).is_multiple_of(width) {
            let message = ::std::format!("Buffer size must be a multiple of {}-bits", width * 8);
            return Err(Error::new("RangeError", message.encode_utf16().collect()));
        }
        for word in data(view)[view.start..view.end].chunks_exact_mut(width) {
            word.reverse();
        }
        Ok(buffer)
    }

    fn position(view: &View, offset: f64, width: usize) -> Result<usize, Error> {
        if offset.trunc() != offset {
            return Err(range_error("offset", offset, "an integer"));
        }
        let Some(last) = (view.end - view.start).checked_sub(width) else {
            return Err(Error::new(
                "RangeError",
                "Attempt to access memory outside buffer bounds"
                    .encode_utf16()
                    .collect(),
            ));
        };
        if offset < 0.0 || offset > last as f64 {
            return Err(range_error(
                "offset",
                offset,
                &::std::format!(">= 0 and <= {last}"),
            ));
        }
        Ok(view.start + offset as usize)
    }

    fn read_bits(buffer: Buffer, offset: f64, width: usize, little: bool) -> Result<u64, Error> {
        let view = &buffer.0;
        let start = position(view, offset, width)?;
        let mut bytes = [0; 8];
        bytes[..width].copy_from_slice(&data(view)[start..start + width]);
        if !little {
            bytes[..width].reverse();
        }
        Ok(u64::from_le_bytes(bytes))
    }

    fn write_bits(
        buffer: Buffer,
        bits: u64,
        offset: f64,
        width: usize,
        little: bool,
    ) -> Result<f64, Error> {
        let view = &buffer.0;
        let start = position(view, offset, width)?;
        let mut bytes = bits.to_le_bytes();
        if !little {
            bytes[..width].reverse();
        }
        data(view)[start..start + width].copy_from_slice(&bytes[..width]);
        Ok(offset + width as f64)
    }

    // @helper host_buffer_number
    fn byte_length_arg(length: f64, float: bool) -> Result<usize, Error> {
        if length.trunc() != length {
            return Err(range_error("byteLength", length, "an integer"));
        }
        if !(1.0..=6.0).contains(&length) && !(float && length == 8.0) {
            return Err(range_error("byteLength", length, ">= 1 and <= 6"));
        }
        Ok(length as usize)
    }

    pub fn read_number(
        buffer: Buffer,
        offset: f64,
        length: f64,
        little: bool,
        signed: bool,
        float: bool,
    ) -> Result<f64, Error> {
        let width = byte_length_arg(length, float)?;
        let bits = read_bits(buffer, offset, width, little)?;
        Ok(if float && width == 4 {
            f64::from(f32::from_bits(bits as u32))
        } else if float {
            f64::from_bits(bits)
        } else if signed {
            let shift = 64 - width * 8;
            ((bits << shift) as i64 >> shift) as f64
        } else {
            bits as f64
        })
    }

    fn integer_bits(value: f64, width: usize, signed: bool) -> Result<u64, Error> {
        let exponent = width * 8 - usize::from(signed);
        let upper = 1_i64 << exponent;
        let min = if signed { -upper } else { 0 };
        let max = upper - 1;
        if value < min as f64 || value > max as f64 {
            let range = if width <= 4 {
                ::std::format!(">= {min} and <= {max}")
            } else if signed {
                ::std::format!(">= -(2 ** {exponent}) and < 2 ** {exponent}")
            } else {
                ::std::format!(">= 0 and < 2 ** {exponent}")
            };
            return Err(range_error("value", value, &range));
        }
        // Node computes the upper bytes separately for 40- and 48-bit writes.
        // The high word rounds down while the low word truncates toward zero.
        let bits = value as i64;
        Ok(if width > 4 {
            (((value / 4_294_967_296.0).floor() as i64 as u64) << 32) | u64::from(bits as u32)
        } else {
            bits as u64
        })
    }

    pub fn write_number(
        buffer: Buffer,
        value: f64,
        offset: f64,
        length: f64,
        little: bool,
        signed: bool,
        float: bool,
    ) -> Result<f64, Error> {
        let width = byte_length_arg(length, float)?;
        let bits = if float && width == 4 {
            u64::from((value as f32).to_bits())
        } else if float {
            value.to_bits()
        } else {
            integer_bits(value, width, signed)?
        };
        write_bits(buffer, bits, offset, width, little)
    }
    // @end-helper

    // @helper host_buffer_bigint
    use super::__tsr_bigint::{BigInt, to_text, to_u64};

    pub fn read_bigint(
        buffer: Buffer,
        offset: f64,
        little: bool,
        signed: bool,
    ) -> Result<BigInt, Error> {
        let bits = read_bits(buffer, offset, 8, little)?;
        Ok(if signed {
            BigInt::from_i64(bits as i64)
        } else {
            BigInt::from_u64(bits)
        })
    }

    pub fn write_bigint(
        buffer: Buffer,
        value: BigInt,
        offset: f64,
        little: bool,
        signed: bool,
    ) -> Result<f64, Error> {
        let bits = to_u64(&value);
        let stored = if signed {
            BigInt::from_i64(bits as i64)
        } else {
            BigInt::from_u64(bits)
        };
        if stored != value {
            let range = if signed {
                ">= -(2n ** 63n) and < 2n ** 63n"
            } else {
                ">= 0n and < 2n ** 64n"
            };
            let mut text = String::from_utf16_lossy(&to_text(&value, 10.0));
            if value < BigInt::from_i64(-4_294_967_296) || value > BigInt::from_u64(4_294_967_296) {
                group_digits(&mut text);
            }
            let message = ::std::format!(
                "The value of \"value\" is out of range. It must be {range}. Received {text}n"
            );
            return Err(Error::new("RangeError", message.encode_utf16().collect()));
        }
        write_bits(buffer, bits, offset, 8, little)
    }
    // @end-helper

    // Node checks byte bounds before rounding a UTF-16 search to whole units.
    fn search(input: &[u8], needle: &[u8], offset: f64, reverse: bool, wide: bool) -> f64 {
        let len = input.len();
        let offset = if offset.is_nan() {
            if reverse { len as f64 } else { 0.0 }
        } else {
            offset.trunc()
        };
        let offset = if offset < 0.0 {
            len as f64 + offset
        } else {
            offset
        };
        let start = (offset as usize).min(len);
        if needle.is_empty() {
            return start as f64;
        }
        if needle.len() > len
            || (reverse && offset < 0.0)
            || (!reverse && start > len - needle.len())
            || (wide && needle.len() < 2)
        {
            return -1.0;
        }
        let step = if wide { 2 } else { 1 };
        let start = start / step * step;
        let needle = &needle[..needle.len() / step * step];
        let found = if reverse {
            let end = (start + needle.len()).min(len);
            input[..end]
                .windows(needle.len())
                .step_by(step)
                .rposition(|w| w == needle)
        } else {
            input[start..]
                .windows(needle.len())
                .step_by(step)
                .position(|w| w == needle)
                .map(|i| i + start / step)
        };
        match found {
            Some(i) => (i * step) as f64,
            // For a binary needle Node compares its UTF-16 miss position
            // (the number of complete units, in bytes) to the original length.
            None if wide && len % 2 == 1 => (len - 1) as f64,
            None => -1.0,
        }
    }

    pub fn search_byte(buffer: Buffer, value: f64, offset: f64, _: &[u16], reverse: bool) -> f64 {
        let view = &buffer.0;
        search(
            &data(view)[view.start..view.end],
            &[byte(value)],
            offset,
            reverse,
            false,
        )
    }

    pub fn search_buffer(
        buffer: Buffer,
        value: Buffer,
        offset: f64,
        name: &[u16],
        reverse: bool,
    ) -> f64 {
        let wide = matches!(encoding(name), Some(Encoding::Utf16Le));
        // Release the needle lock first. The views can share the same storage.
        let needle = bytes(value);
        let view = &buffer.0;
        search(
            &data(view)[view.start..view.end],
            &needle,
            offset,
            reverse,
            wide,
        )
    }

    pub fn search_text(
        buffer: Buffer,
        value: &[u16],
        offset: f64,
        name: &[u16],
        reverse: bool,
    ) -> Result<f64, Error> {
        let format = checked_encoding(name)?;
        let wide = matches!(format, Encoding::Utf16Le);
        let needle = encode(value, format);
        let view = &buffer.0;
        let end = if wide {
            view.end - (view.end - view.start) % 2
        } else {
            view.end
        };
        Ok(search(
            &data(view)[view.start..end],
            &needle,
            offset,
            reverse,
            wide,
        ))
    }

    enum Encoding {
        Utf8,
        Utf16Le,
        Latin1,
        Ascii,
        Hex,
        Base64(bool),
    }

    fn encoding(name: &[u16]) -> Option<Encoding> {
        Some(
            match String::from_utf16_lossy(name).to_ascii_lowercase().as_str() {
                "utf8" | "utf-8" => Encoding::Utf8,
                "utf16le" | "utf-16le" | "ucs2" | "ucs-2" => Encoding::Utf16Le,
                "latin1" | "binary" => Encoding::Latin1,
                "ascii" => Encoding::Ascii,
                "hex" => Encoding::Hex,
                "base64" => Encoding::Base64(false),
                "base64url" => Encoding::Base64(true),
                _ => return None,
            },
        )
    }

    pub fn valid_encoding(name: &[u16]) -> bool {
        encoding(name).is_some()
    }

    fn checked_encoding(name: &[u16]) -> Result<Encoding, Error> {
        encoding(name).ok_or_else(|| {
            let mut message: Vec<_> = "Unknown encoding: ".encode_utf16().collect();
            message.extend_from_slice(name);
            Error::new("TypeError", message)
        })
    }

    fn input_encoding(name: &[u16]) -> Result<Encoding, Error> {
        if name.is_empty() {
            Ok(Encoding::Utf8)
        } else {
            checked_encoding(name)
        }
    }

    /// Hex and base64 lengths assume valid input, even where decoding would
    /// skip characters or stop early. Unknown encodings fall back to UTF-8.
    pub fn byte_length(text: &[u16], name: &[u16]) -> f64 {
        let length = match encoding(name).unwrap_or(Encoding::Utf8) {
            Encoding::Utf8 => char::decode_utf16(text.iter().copied())
                .map(|unit| unit.unwrap_or(char::REPLACEMENT_CHARACTER).len_utf8())
                .sum(),
            Encoding::Utf16Le => text.len() * 2,
            Encoding::Latin1 | Encoding::Ascii => text.len(),
            Encoding::Hex => text.len() / 2,
            Encoding::Base64(_) => {
                let padding = text.iter().rev().take(2).take_while(|&&u| u == 61).count();
                (text.len() - padding) * 3 / 4
            }
        };
        length as f64
    }

    pub fn from_text(text: &[u16], name: &[u16]) -> Result<Buffer, Error> {
        Ok(from_bytes(encode(text, input_encoding(name)?)))
    }

    pub fn write(
        buffer: Buffer,
        text: &[u16],
        offset: Option<f64>,
        length: Option<f64>,
        name: &[u16],
    ) -> Result<f64, Error> {
        let view = &buffer.0;
        let len = view.end - view.start;
        // With no offset Node takes the one-argument UTF-8 path, even if
        // later arguments were supplied. Validate before touching the view.
        let (start, limit, format) = if let Some(offset) = offset {
            let at = view_bound("offset", offset, len)?;
            let count = view_bound("length", length.unwrap_or(len as f64), len)?;
            (view.start + at, count.min(len - at), input_encoding(name)?)
        } else {
            (view.start, len, Encoding::Utf8)
        };
        if limit == 0 || text.is_empty() {
            return Ok(0.0);
        }
        // UTF-8 never writes a partial scalar. UTF-16LE can split a pair
        // of surrogates, but always writes complete code units.
        let bytes = match format {
            Encoding::Utf8 => {
                let mut bytes = Vec::new();
                for unit in char::decode_utf16(text.iter().copied()) {
                    let c = unit.unwrap_or(char::REPLACEMENT_CHARACTER);
                    if bytes.len() + c.len_utf8() > limit {
                        break;
                    }
                    bytes.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                }
                bytes
            }
            Encoding::Utf16Le => encode(&text[..text.len().min(limit / 2)], format),
            Encoding::Ascii | Encoding::Latin1 => encode(&text[..text.len().min(limit)], format),
            Encoding::Hex => encode(&text[..text.len().min(limit.saturating_mul(2))], format),
            Encoding::Base64(_) => decode_base64(text, limit),
        };
        let count = bytes.len();
        data(view)[start..start + count].copy_from_slice(&bytes);
        Ok(count as f64)
    }

    fn encode(text: &[u16], format: Encoding) -> Vec<u8> {
        match format {
            Encoding::Utf8 => String::from_utf16_lossy(text).into_bytes(),
            Encoding::Utf16Le => text.iter().copied().flat_map(u16::to_le_bytes).collect(),
            Encoding::Ascii | Encoding::Latin1 => text.iter().map(|&u| u as u8).collect(),
            // Only complete pairs up to the first invalid digit are decoded.
            Encoding::Hex => text
                .as_chunks::<2>()
                .0
                .iter()
                .map_while(|pair| {
                    let high = char::from(pair[0] as u8).to_digit(16)?;
                    let low = char::from(pair[1] as u8).to_digit(16)?;
                    Some((high * 16 + low) as u8)
                })
                .collect(),
            Encoding::Base64(_) => decode_base64(text, usize::MAX),
        }
    }

    /// Unlike atob, both Buffer decoders accept both alphabets, skip invalid
    /// characters and stop at the first padding byte.
    fn decode_base64(text: &[u16], limit: usize) -> Vec<u8> {
        let mut bytes = Vec::with_capacity((text.len() / 4 * 3).min(limit));
        let mut bits = 0_u16;
        let mut count = 0;
        for &unit in text {
            let byte = unit as u8;
            let digit = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' | b'-' => 62,
                b'/' | b'_' => 63,
                b'=' => break,
                _ => continue,
            };
            bits = (bits << 6) | u16::from(digit);
            count += 6;
            if count >= 8 {
                count -= 8;
                bytes.push((bits >> count) as u8);
                if bytes.len() == limit {
                    break;
                }
            }
        }
        bytes
    }

    fn encode_base64(bytes: &[u8], url: bool) -> Vec<u16> {
        let alphabet = if url {
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        } else {
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        };
        let mut out = Vec::with_capacity(bytes.len().div_ceil(3) * 4);
        for chunk in bytes.chunks(3) {
            let mut word = 0_u32;
            for &byte in chunk {
                word = (word << 8) | u32::from(byte);
            }
            word <<= 8 * (3 - chunk.len());
            for i in 0..=chunk.len() {
                out.push(u16::from(alphabet[((word >> (18 - i * 6)) & 63) as usize]));
            }
            if !url {
                out.resize(out.len() + 3 - chunk.len(), u16::from(b'='));
            }
        }
        out
    }

    pub fn string(buffer: Buffer, name: &[u16], start: f64, end: f64) -> Result<Vec<u16>, Error> {
        // toString clamps negative offsets to zero. Only slice counts from the end.
        let view = &buffer.0;
        let len = view.end - view.start;
        let start = (start as usize).min(len);
        let end = (end as usize).min(len);
        if start >= end {
            return Ok(Vec::new());
        }
        let data = data(view);
        let bytes = &data[view.start + start..view.start + end];
        Ok(match checked_encoding(name)? {
            Encoding::Utf8 => String::from_utf8_lossy(bytes).encode_utf16().collect(),
            Encoding::Utf16Le => bytes
                .as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(u16::from_le_bytes)
                .collect(),
            Encoding::Latin1 => bytes.iter().copied().map(u16::from).collect(),
            Encoding::Ascii => bytes.iter().map(|b| u16::from(b & 127)).collect(),
            Encoding::Hex => {
                let hex = b"0123456789abcdef";
                bytes
                    .iter()
                    .flat_map(|&b| {
                        [
                            u16::from(hex[(b >> 4) as usize]),
                            u16::from(hex[(b & 15) as usize]),
                        ]
                    })
                    .collect()
            }
            Encoding::Base64(url) => encode_base64(bytes, url),
        })
    }
}
