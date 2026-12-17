#[allow(dead_code, clippy::all, clippy::pedantic)]
pub mod __tsr_bigint {
    //! JavaScript `bigint` values: exact integers of any size, a sign and a magnitude of
    //! little-endian base-2^32 limbs without trailing zero limbs (zero has no limbs and is never
    //! negative). Arithmetic is exact; bitwise operators and shifts act on the infinite two's
    //! complement form, as the language specifies. A RangeError or SyntaxError of the built-in
    //! operations is a `Failure` from the `try_` functions (which a module that catches errors
    //! turns into a thrown error), and a panic carrying the JavaScript message from the others.

    use ::core::cmp::Ordering;
    use ::std::string::String;
    use ::std::vec::Vec;

    /// A RangeError or SyntaxError of a built-in operation: its name and message.
    #[derive(Debug)]
    pub struct Failure {
        pub name: &'static str,
        pub message: String,
    }

    impl Failure {
        fn range(message: impl Into<String>) -> Self {
            Failure { name: "RangeError", message: message.into() }
        }

        /// The message as UTF-16 code units.
        pub fn units(&self) -> Vec<u16> {
            self.message.encode_utf16().collect()
        }
    }

    fn must<T>(result: Result<T, Failure>) -> T {
        match result {
            Ok(value) => value,
            Err(failure) => {
                super::__tsr_uncaught::fail(format_args!("{}: {}", failure.name, failure.message))
            }
        }
    }

    const TOO_BIG: &str = "Maximum BigInt size exceeded";

    #[derive(Clone, PartialEq, Eq, Hash, Default, Debug)]
    pub struct BigInt {
        negative: bool,
        limbs: Vec<u32>,
    }

    impl PartialOrd for BigInt {
        fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
            Some(self.cmp(other))
        }
    }

    impl Ord for BigInt {
        fn cmp(&self, other: &Self) -> Ordering {
            match (self.negative, other.negative) {
                (false, true) => Ordering::Greater,
                (true, false) => Ordering::Less,
                (false, false) => mag_cmp(&self.limbs, &other.limbs),
                (true, true) => mag_cmp(&other.limbs, &self.limbs),
            }
        }
    }

    /// A Rust bigint literal or a value that fits a machine integer.
    impl BigInt {
        pub fn zero() -> Self {
            Self::default()
        }

        fn from_parts(negative: bool, mut limbs: Vec<u32>) -> Self {
            while limbs.last() == Some(&0) {
                limbs.pop();
            }
            let negative = negative && !limbs.is_empty();
            Self { negative, limbs }
        }

        pub fn from_u64(value: u64) -> Self {
            Self::from_parts(false, ::std::vec![value as u32, (value >> 32) as u32])
        }

        pub fn from_i64(value: i64) -> Self {
            let mut out = Self::from_u64(value.unsigned_abs());
            out.negative = value < 0;
            out
        }

        /// A decimal literal (`-123`), as the compiler writes large literals.
        pub fn literal(text: &str) -> Self {
            let (negative, digits) = match text.strip_prefix('-') {
                Some(rest) => (true, rest),
                None => (false, text),
            };
            let mut out = parse_digits(digits.as_bytes(), 10).expect("a valid bigint literal");
            out.negative = negative && !out.limbs.is_empty();
            out
        }

        pub fn is_zero(&self) -> bool {
            self.limbs.is_empty()
        }

        fn bit_length(&self) -> u64 {
            match self.limbs.last() {
                None => 0,
                Some(top) => (self.limbs.len() as u64 - 1) * 32 + u64::from(32 - top.leading_zeros()),
            }
        }

        fn low_u64(&self) -> u64 {
            let low = u64::from(self.limbs.first().copied().unwrap_or(0));
            let high = u64::from(self.limbs.get(1).copied().unwrap_or(0));
            low | high << 32
        }
    }

    fn mag_cmp(a: &[u32], b: &[u32]) -> Ordering {
        if a.len() != b.len() {
            return a.len().cmp(&b.len());
        }
        for (x, y) in a.iter().rev().zip(b.iter().rev()) {
            if x != y {
                return x.cmp(y);
            }
        }
        Ordering::Equal
    }

    fn mag_add(a: &[u32], b: &[u32]) -> Vec<u32> {
        let (long, short) = if a.len() >= b.len() { (a, b) } else { (b, a) };
        let mut out = Vec::with_capacity(long.len() + 1);
        let mut carry = 0_u64;
        for (index, limb) in long.iter().enumerate() {
            let sum = u64::from(*limb) + u64::from(short.get(index).copied().unwrap_or(0)) + carry;
            out.push(sum as u32);
            carry = sum >> 32;
        }
        if carry != 0 {
            out.push(carry as u32);
        }
        out
    }

    /// `a - b` for `a >= b`.
    fn mag_sub(a: &[u32], b: &[u32]) -> Vec<u32> {
        let mut out = Vec::with_capacity(a.len());
        let mut borrow = 0_i64;
        for (index, limb) in a.iter().enumerate() {
            let mut diff = i64::from(*limb) - i64::from(b.get(index).copied().unwrap_or(0)) - borrow;
            borrow = 0;
            if diff < 0 {
                diff += 1 << 32;
                borrow = 1;
            }
            out.push(diff as u32);
        }
        out
    }

    fn mag_mul(a: &[u32], b: &[u32]) -> Vec<u32> {
        if a.is_empty() || b.is_empty() {
            return Vec::new();
        }
        let mut out = ::std::vec![0_u32; a.len() + b.len()];
        for (i, x) in a.iter().enumerate() {
            let mut carry = 0_u64;
            for (j, y) in b.iter().enumerate() {
                let t = u64::from(*x) * u64::from(*y) + u64::from(out[i + j]) + carry;
                out[i + j] = t as u32;
                carry = t >> 32;
            }
            let mut k = i + b.len();
            while carry != 0 {
                let t = u64::from(out[k]) + carry;
                out[k] = t as u32;
                carry = t >> 32;
                k += 1;
            }
        }
        out
    }

    /// Quotient and remainder of magnitudes (Knuth, TAOCP 4.3.1, algorithm D); `b` is not zero.
    fn mag_divrem(a: &[u32], b: &[u32]) -> (Vec<u32>, Vec<u32>) {
        if mag_cmp(a, b) == Ordering::Less {
            return (Vec::new(), a.to_vec());
        }
        if b.len() == 1 {
            let divisor = u64::from(b[0]);
            let mut quotient = ::std::vec![0_u32; a.len()];
            let mut rest = 0_u64;
            for index in (0..a.len()).rev() {
                let current = rest << 32 | u64::from(a[index]);
                quotient[index] = (current / divisor) as u32;
                rest = current % divisor;
            }
            return (quotient, ::std::vec![rest as u32]);
        }
        let shift = b.last().expect("a divisor").leading_zeros();
        let v = shl_limbs(b, shift);
        let mut u = shl_limbs(a, shift);
        if u.len() == a.len() {
            u.push(0);
        }
        let n = v.len();
        let m = u.len() - n;
        let mut quotient = ::std::vec![0_u32; m];
        let top = u64::from(v[n - 1]);
        let next = u64::from(v[n - 2]);
        for j in (0..m).rev() {
            let numerator = u64::from(u[j + n]) << 32 | u64::from(u[j + n - 1]);
            let mut qhat = numerator / top;
            let mut rhat = numerator % top;
            while qhat >= 1 << 32 || qhat * next > (rhat << 32 | u64::from(u[j + n - 2])) {
                qhat -= 1;
                rhat += top;
                if rhat >= 1 << 32 {
                    break;
                }
            }
            // Multiply and subtract.
            let mut borrow = 0_i64;
            let mut carry = 0_u64;
            for i in 0..n {
                let product = qhat * u64::from(v[i]) + carry;
                carry = product >> 32;
                let diff = i64::from(u[i + j]) - borrow - (product & 0xffff_ffff) as i64;
                u[i + j] = diff as u32;
                borrow = if diff < 0 { 1 } else { 0 };
            }
            let diff = i64::from(u[j + n]) - borrow - carry as i64;
            u[j + n] = diff as u32;
            if diff < 0 {
                // Added back: qhat was one too large.
                qhat -= 1;
                let mut carry = 0_u64;
                for i in 0..n {
                    let sum = u64::from(u[i + j]) + u64::from(v[i]) + carry;
                    u[i + j] = sum as u32;
                    carry = sum >> 32;
                }
                u[j + n] = u[j + n].wrapping_add(carry as u32);
            }
            quotient[j] = qhat as u32;
        }
        u.truncate(n);
        let remainder = shr_limbs(&u, shift);
        (quotient, remainder)
    }

    fn shl_limbs(a: &[u32], shift: u32) -> Vec<u32> {
        if shift == 0 {
            return a.to_vec();
        }
        let mut out = Vec::with_capacity(a.len() + 1);
        let mut carry = 0_u32;
        for limb in a {
            out.push(limb << shift | carry);
            carry = limb >> (32 - shift);
        }
        if carry != 0 {
            out.push(carry);
        }
        out
    }

    fn shr_limbs(a: &[u32], shift: u32) -> Vec<u32> {
        if shift == 0 {
            return a.to_vec();
        }
        let mut out = ::std::vec![0_u32; a.len()];
        for index in 0..a.len() {
            let high = a.get(index + 1).copied().unwrap_or(0);
            out[index] = a[index] >> shift | high << (32 - shift);
        }
        out
    }

    fn parse_digits(digits: &[u8], radix: u32) -> Option<BigInt> {
        if digits.is_empty() {
            return None;
        }
        let mut limbs: Vec<u32> = Vec::new();
        for digit in digits {
            let value = (*digit as char).to_digit(radix)?;
            let mut carry = u64::from(value);
            for limb in limbs.iter_mut() {
                let t = u64::from(*limb) * u64::from(radix) + carry;
                *limb = t as u32;
                carry = t >> 32;
            }
            if carry != 0 {
                limbs.push(carry as u32);
            }
        }
        Some(BigInt::from_parts(false, limbs))
    }

    pub fn add(a: &BigInt, b: &BigInt) -> BigInt {
        if a.negative == b.negative {
            return BigInt::from_parts(a.negative, mag_add(&a.limbs, &b.limbs));
        }
        match mag_cmp(&a.limbs, &b.limbs) {
            Ordering::Equal => BigInt::zero(),
            Ordering::Greater => BigInt::from_parts(a.negative, mag_sub(&a.limbs, &b.limbs)),
            Ordering::Less => BigInt::from_parts(b.negative, mag_sub(&b.limbs, &a.limbs)),
        }
    }

    pub fn neg(a: &BigInt) -> BigInt {
        BigInt::from_parts(!a.negative, a.limbs.clone())
    }

    pub fn sub(a: &BigInt, b: &BigInt) -> BigInt {
        add(a, &neg(b))
    }

    pub fn mul(a: &BigInt, b: &BigInt) -> BigInt {
        BigInt::from_parts(a.negative != b.negative, mag_mul(&a.limbs, &b.limbs))
    }

    fn zero_divisor(b: &BigInt) -> Result<(), Failure> {
        if b.is_zero() {
            return Err(Failure::range("Division by zero"));
        }
        Ok(())
    }

    /// `a / b`, truncated toward zero: a RangeError when `b` is zero.
    pub fn try_div(a: &BigInt, b: &BigInt) -> Result<BigInt, Failure> {
        zero_divisor(b)?;
        let (quotient, _) = mag_divrem(&a.limbs, &b.limbs);
        Ok(BigInt::from_parts(a.negative != b.negative, quotient))
    }

    pub fn div(a: &BigInt, b: &BigInt) -> BigInt {
        must(try_div(a, b))
    }

    /// `a % b`, with the sign of `a`: a RangeError when `b` is zero.
    pub fn try_rem(a: &BigInt, b: &BigInt) -> Result<BigInt, Failure> {
        zero_divisor(b)?;
        let (_, remainder) = mag_divrem(&a.limbs, &b.limbs);
        Ok(BigInt::from_parts(a.negative, remainder))
    }

    pub fn rem(a: &BigInt, b: &BigInt) -> BigInt {
        must(try_rem(a, b))
    }

    pub fn pow(a: &BigInt, b: &BigInt) -> BigInt {
        must(try_pow(a, b))
    }

    /// `a ** b`: a RangeError for a negative exponent.
    pub fn try_pow(a: &BigInt, b: &BigInt) -> Result<BigInt, Failure> {
        if b.negative {
            // V8's message (as Node reports it).
            return Err(Failure::range("undefined must be positive"));
        }
        if b.is_zero() {
            return Ok(BigInt::from_u64(1));
        }
        if a.is_zero() || a.limbs == [1] {
            let odd = b.limbs[0] & 1 == 1;
            return Ok(BigInt::from_parts(a.negative && odd, a.limbs.clone()));
        }
        if b.limbs.len() > 1 || a.bit_length().saturating_mul(u64::from(b.limbs[0])) > 1 << 30 {
            return Err(Failure::range(TOO_BIG));
        }
        let mut exponent = b.limbs[0];
        let mut base = a.clone();
        let mut out = BigInt::from_u64(1);
        while exponent > 0 {
            if exponent & 1 == 1 {
                out = mul(&out, &base);
            }
            exponent >>= 1;
            if exponent > 0 {
                base = mul(&base, &base);
            }
        }
        Ok(out)
    }

    /// The infinite two's complement form, as `len` limbs (sign-extended past them).
    fn twos(a: &BigInt, len: usize) -> Vec<u32> {
        let mut limbs = a.limbs.clone();
        limbs.resize(len, 0);
        if a.negative {
            // -x = !(x - 1)
            let mut borrow = true;
            for limb in limbs.iter_mut() {
                if borrow {
                    let (value, under) = limb.overflowing_sub(1);
                    *limb = value;
                    borrow = under;
                }
                *limb = !*limb;
            }
        }
        limbs
    }

    fn from_twos(mut limbs: Vec<u32>, negative: bool) -> BigInt {
        if negative {
            for limb in limbs.iter_mut() {
                *limb = !*limb;
            }
            // x = !(-x) + 1 ... the magnitude is the complement plus one.
            let mut carry = true;
            for limb in limbs.iter_mut() {
                if !carry {
                    break;
                }
                let (value, over) = limb.overflowing_add(1);
                *limb = value;
                carry = over;
            }
            if carry {
                limbs.push(1);
            }
        }
        BigInt::from_parts(negative, limbs)
    }

    fn bitwise(a: &BigInt, b: &BigInt, op: fn(u32, u32) -> u32, sign: fn(bool, bool) -> bool) -> BigInt {
        let len = a.limbs.len().max(b.limbs.len()) + 1;
        let x = twos(a, len);
        let y = twos(b, len);
        let limbs = x.iter().zip(&y).map(|(p, q)| op(*p, *q)).collect();
        from_twos(limbs, sign(a.negative, b.negative))
    }

    pub fn bit_and(a: &BigInt, b: &BigInt) -> BigInt {
        bitwise(a, b, |p, q| p & q, |p, q| p && q)
    }

    pub fn bit_or(a: &BigInt, b: &BigInt) -> BigInt {
        bitwise(a, b, |p, q| p | q, |p, q| p || q)
    }

    pub fn bit_xor(a: &BigInt, b: &BigInt) -> BigInt {
        bitwise(a, b, |p, q| p ^ q, |p, q| p != q)
    }

    /// `~a`, which is `-a - 1`.
    pub fn bit_not(a: &BigInt) -> BigInt {
        sub(&neg(a), &BigInt::from_u64(1))
    }

    fn shift_count(b: &BigInt) -> Option<u64> {
        if b.limbs.len() > 2 {
            None
        } else {
            Some(b.low_u64())
        }
    }

    fn shift_left(a: &BigInt, count: u64) -> Result<BigInt, Failure> {
        if a.is_zero() {
            return Ok(BigInt::zero());
        }
        if count > 1 << 30 {
            return Err(Failure::range(TOO_BIG));
        }
        let mut limbs = ::std::vec![0_u32; (count / 32) as usize];
        limbs.extend(shl_limbs(&a.limbs, (count % 32) as u32));
        Ok(BigInt::from_parts(a.negative, limbs))
    }

    /// `a >> count`: floor division by 2^count.
    fn shift_right(a: &BigInt, count: u64) -> BigInt {
        let whole = (count / 32) as usize;
        if count >= a.bit_length() {
            return if a.negative { BigInt::from_i64(-1) } else { BigInt::zero() };
        }
        let magnitude = shr_limbs(&a.limbs[whole..], (count % 32) as u32);
        let truncated = BigInt::from_parts(a.negative, magnitude);
        if a.negative {
            // Rounded toward negative infinity: one less when any shifted-out bit was set.
            let lost = a.limbs[..whole].iter().any(|limb| *limb != 0)
                || count % 32 != 0 && a.limbs[whole] & ((1 << (count % 32)) - 1) != 0;
            if lost {
                return sub(&truncated, &BigInt::from_u64(1));
            }
        }
        truncated
    }

    /// `a << b`: a RangeError when the result would exceed the maximum size.
    pub fn try_shl(a: &BigInt, b: &BigInt) -> Result<BigInt, Failure> {
        match (b.negative, shift_count(b)) {
            (false, Some(count)) => shift_left(a, count),
            (true, Some(count)) => Ok(shift_right(a, count)),
            (true, None) => Ok(shift_right(a, u64::MAX)),
            (false, None) if a.is_zero() => Ok(BigInt::zero()),
            (false, None) => Err(Failure::range(TOO_BIG)),
        }
    }

    pub fn shl(a: &BigInt, b: &BigInt) -> BigInt {
        must(try_shl(a, b))
    }

    /// `a >> b`: `a << -b`.
    pub fn try_shr(a: &BigInt, b: &BigInt) -> Result<BigInt, Failure> {
        try_shl(a, &neg(b))
    }

    pub fn shr(a: &BigInt, b: &BigInt) -> BigInt {
        must(try_shr(a, b))
    }

    /// `a >>> b`: bigints have no unsigned right shift, a TypeError once both are evaluated.
    pub fn try_unsigned_shr(_: &BigInt, _: &BigInt) -> Result<f64, Failure> {
        Err(Failure {
            name: "TypeError",
            message: "BigInts have no unsigned right shift, use >> instead".to_owned(),
        })
    }

    /// `undefined` (a missing typed array element) as an operand of a bigint operator: a
    /// TypeError, as V8 reports it.
    pub fn mixed_operand() -> BigInt {
        super::__tsr_uncaught::fail(format_args!(
            "TypeError: Cannot mix BigInt and other types, use explicit conversions"
        ))
    }

    pub fn unsigned_shr(a: &BigInt, b: &BigInt) -> f64 {
        must(try_unsigned_shr(a, b))
    }

    /// Compares a bigint with a number (`None` when the number is NaN).
    pub fn cmp_number(a: &BigInt, b: f64) -> Option<Ordering> {
        if b.is_nan() {
            return None;
        }
        if b == f64::INFINITY {
            return Some(Ordering::Less);
        }
        if b == f64::NEG_INFINITY {
            return Some(Ordering::Greater);
        }
        let whole = b.trunc();
        let ordering = a.cmp(&from_integral(whole));
        if ordering != Ordering::Equal {
            return Some(ordering);
        }
        // Equal integer parts: the fraction decides.
        Some(if b > whole {
            Ordering::Less
        } else if b < whole {
            Ordering::Greater
        } else {
            Ordering::Equal
        })
    }

    /// An integral finite number as a bigint.
    fn from_integral(value: f64) -> BigInt {
        if value == 0.0 {
            return BigInt::zero();
        }
        let bits = value.to_bits();
        let negative = bits >> 63 == 1;
        let exponent = ((bits >> 52) & 0x7ff) as i64;
        let fraction = bits & ((1 << 52) - 1);
        let mantissa = if exponent == 0 { fraction << 1 } else { fraction | 1 << 52 };
        let shift = exponent - 1075;
        let magnitude = if shift >= 0 {
            must(shift_left(&BigInt::from_u64(mantissa), shift as u64))
        } else {
            BigInt::from_u64(mantissa >> (-shift) as u64)
        };
        BigInt::from_parts(negative, magnitude.limbs)
    }

    /// `BigInt(number)`: a RangeError unless the number is an integer.
    pub fn try_from_number(value: f64) -> Result<BigInt, Failure> {
        if !value.is_finite() || value.trunc() != value {
            return Err(Failure::range(::std::format!(
                "The number {} cannot be converted to a BigInt because it is not an integer",
                number_text(value)
            )));
        }
        Ok(from_integral(value))
    }

    pub fn from_number(value: f64) -> BigInt {
        must(try_from_number(value))
    }

    fn number_text(value: f64) -> ::std::string::String {
        if value.is_nan() {
            "NaN".into()
        } else if value.is_infinite() {
            if value > 0.0 { "Infinity".into() } else { "-Infinity".into() }
        } else {
            ::std::format!("{value}")
        }
    }

    /// `Number(bigint)`: the nearest number (ties to even), or an infinity.
    pub fn to_number(a: &BigInt) -> f64 {
        let length = a.bit_length();
        let magnitude = if length <= 64 {
            a.low_u64() as f64
        } else {
            let shift = length - 64;
            let top = shift_right(&BigInt::from_parts(false, a.limbs.clone()), shift).low_u64();
            let whole = (shift / 32) as usize;
            let sticky = a.limbs[..whole].iter().any(|limb| *limb != 0)
                || shift % 32 != 0 && a.limbs[whole] & ((1 << (shift % 32)) - 1) != 0;
            // The dropped bits only break ties: fold them into the lowest kept bit, which lies
            // below the 53 bits a number keeps.
            let mut value = (top | u64::from(sticky)) as f64;
            let mut remaining = shift;
            while remaining > 0 && value.is_finite() {
                let step = remaining.min(1000);
                value *= 2_f64.powi(step as i32);
                remaining -= step;
            }
            value
        };
        if a.negative { -magnitude } else { magnitude }
    }

    /// `bigint.toString(radix)`.
    pub fn to_text(a: &BigInt, radix: f64) -> Vec<u16> {
        must(try_to_text(a, radix))
    }

    /// `bigint.toString(radix)`: a RangeError for a radix outside 2..36.
    pub fn try_to_text(a: &BigInt, radix: f64) -> Result<Vec<u16>, Failure> {
        let radix = if radix.is_nan() { 0.0 } else { radix.trunc() };
        if !(2.0..=36.0).contains(&radix) {
            return Err(Failure::range("toString() radix argument must be between 2 and 36"));
        }
        let radix = radix as u32;
        if a.is_zero() {
            return Ok(::std::vec![u16::from(b'0')]);
        }
        // Divide by the largest power of the radix that fits a limb, emitting its digits.
        let mut chunk = u64::from(radix);
        let mut per_chunk = 1;
        while chunk * u64::from(radix) <= u64::from(u32::MAX) {
            chunk *= u64::from(radix);
            per_chunk += 1;
        }
        let mut digits: Vec<u16> = Vec::new();
        let mut rest = a.limbs.clone();
        while !rest.is_empty() {
            let (quotient, remainder) = mag_divrem(&rest, &[chunk as u32]);
            let mut value = remainder.first().copied().unwrap_or(0);
            rest = BigInt::from_parts(false, quotient).limbs;
            for _ in 0..per_chunk {
                if rest.is_empty() && value == 0 {
                    break;
                }
                let digit = ::core::char::from_digit(value % radix, radix).expect("a digit");
                digits.push(digit as u16);
                value /= radix;
            }
        }
        if a.negative {
            digits.push(u16::from(b'-'));
        }
        digits.reverse();
        Ok(digits)
    }

    /// `BigInt(text)`: StringToBigInt, a SyntaxError when the text is not an integer.
    pub fn from_text(text: &[u16]) -> BigInt {
        must(try_from_text(text))
    }

    /// `BigInt(text)`: a SyntaxError when the text is not an integer.
    pub fn try_from_text(text: &[u16]) -> Result<BigInt, Failure> {
        parse_text(text).ok_or_else(|| Failure {
            name: "SyntaxError",
            message: ::std::format!("Cannot convert {} to a BigInt", String::from_utf16_lossy(text)),
        })
    }

    fn is_space(unit: u16) -> bool {
        matches!(
            unit,
            0x9 | 0xa | 0xb | 0xc | 0xd | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff
        )
    }

    pub fn parse_text(text: &[u16]) -> Option<BigInt> {
        let start = text.iter().position(|unit| !is_space(*unit)).unwrap_or(text.len());
        let end = text.iter().rposition(|unit| !is_space(*unit)).map_or(start, |index| index + 1);
        let trimmed = &text[start..end];
        if trimmed.is_empty() {
            return Some(BigInt::zero());
        }
        if trimmed.iter().any(|unit| *unit > 0x7f) {
            return None;
        }
        let bytes: Vec<u8> = trimmed.iter().map(|unit| *unit as u8).collect();
        let prefixed = |prefix: u8| {
            bytes.len() > 2 && bytes[0] == b'0' && bytes[1].to_ascii_lowercase() == prefix
        };
        for (prefix, radix) in [(b'x', 16), (b'o', 8), (b'b', 2)] {
            if prefixed(prefix) {
                return parse_digits(&bytes[2..], radix);
            }
        }
        let (negative, digits) = match bytes[0] {
            b'-' => (true, &bytes[1..]),
            b'+' => (false, &bytes[1..]),
            _ => (false, &bytes[..]),
        };
        let mut value = parse_digits(digits, 10)?;
        value.negative = negative && !value.limbs.is_empty();
        Some(value)
    }

    /// The bit count of `BigInt.asUintN`/`asIntN`: ToIndex.
    fn index_bits(bits: f64) -> Result<u64, Failure> {
        let bits = if bits.is_nan() { 0.0 } else { bits.trunc() };
        if !(0.0..=9_007_199_254_740_991.0).contains(&bits) {
            return Err(Failure::range("Invalid value: not (convertible to) a safe integer"));
        }
        Ok(bits as u64)
    }

    pub fn as_uint_n(bits: f64, a: &BigInt) -> BigInt {
        must(try_as_uint_n(bits, a))
    }

    pub fn as_int_n(bits: f64, a: &BigInt) -> BigInt {
        must(try_as_int_n(bits, a))
    }

    /// `BigInt.asUintN(bits, a)`: `a` modulo 2^bits.
    pub fn try_as_uint_n(bits: f64, a: &BigInt) -> Result<BigInt, Failure> {
        let bits = index_bits(bits)?;
        if !a.negative && a.bit_length() <= bits {
            return Ok(a.clone());
        }
        if bits > 1 << 30 {
            return Err(Failure::range(TOO_BIG));
        }
        let len = (bits as usize).div_ceil(32);
        let mut limbs = twos(a, len.max(a.limbs.len()) + 1);
        limbs.truncate(len);
        if bits % 32 != 0 {
            if let Some(top) = limbs.last_mut() {
                *top &= (1 << (bits % 32)) - 1;
            }
        }
        Ok(BigInt::from_parts(false, limbs))
    }

    /// `BigInt.asIntN(bits, a)`: `a` modulo 2^bits, as a signed value of that width.
    pub fn try_as_int_n(bits: f64, a: &BigInt) -> Result<BigInt, Failure> {
        let unsigned = try_as_uint_n(bits, a)?;
        let bits = index_bits(bits)?;
        if bits == 0 {
            return Ok(BigInt::zero());
        }
        if unsigned.bit_length() == bits {
            Ok(sub(&unsigned, &shift_left(&BigInt::from_u64(1), bits)?))
        } else {
            Ok(unsigned)
        }
    }

    /// The low 64 bits (`asUintN(64, a)`), for 64-bit DataView and typed array writes.
    pub fn to_u64(a: &BigInt) -> u64 {
        as_uint_n(64.0, a).low_u64()
    }
}
