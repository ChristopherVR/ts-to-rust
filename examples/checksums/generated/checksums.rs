// Converted from TypeScript by ts-to-rust.

// CRC-32 (IEEE 802.3, as in zip and PNG), Adler-32 (as in zlib) and base64.

// Shapes the TypeScript had, which Rust's tools would remark on.
#![allow(
    clippy::almost_swapped,
    clippy::assign_op_pattern,
    clippy::duplicated_attributes,
    clippy::manual_swap,
    clippy::misrefactored_assign_op,
    clippy::only_used_in_recursion,
    clippy::precedence,
    clippy::ptr_arg,
    clippy::self_assignment,
    clippy::unnecessary_to_owned,
    clippy::useless_let_if_seq,
    clippy::useless_vec,
    clippy::while_immutable_condition,
    dead_code,
    unused_assignments,
    unused_imports,
    unused_mut,
    unused_variables
)]

/// The UTF-16 code units of a string literal, as JavaScript stores text.
macro_rules! js {
    ($text:literal) => {{
        const UNITS: &[u16] = &__tsr_utf16::<{ __tsr_utf16_len($text) }>($text);
        UNITS
    }};
}

const fn __tsr_utf16_len(text: &str) -> usize {
    let bytes = text.as_bytes();
    let (mut at, mut len) = (0, 0);
    while at < bytes.len() {
        // A character of four bytes takes two units; the later bytes of a character take none.
        len += if bytes[at] >= 0xF0 {
            2
        } else if bytes[at] & 0xC0 == 0x80 {
            0
        } else {
            1
        };
        at += 1;
    }
    len
}

const fn __tsr_utf16<const LEN: usize>(text: &str) -> [u16; LEN] {
    let bytes = text.as_bytes();
    let mut units = [0; LEN];
    let (mut at, mut len) = (0, 0);
    while at < bytes.len() {
        let first = bytes[at] as u32;
        let (size, mut code) = match first {
            0..=0x7F => (1, first),
            0x80..=0xDF => (2, first & 0x1F),
            0xE0..=0xEF => (3, first & 0x0F),
            _ => (4, first & 0x07),
        };
        let mut next = 1;
        while next < size {
            code = code << 6 | (bytes[at + next] & 0x3F) as u32;
            next += 1;
        }
        if code > 0xFFFF {
            units[len] = (0xD800 + ((code - 0x1_0000) >> 10)) as u16;
            units[len + 1] = (0xDC00 + ((code - 0x1_0000) & 0x3FF)) as u16;
            len += 2;
        } else {
            units[len] = code as u16;
            len += 1;
        }
        at += size;
    }
    units
}

#[allow(clippy::bad_bit_mask, clippy::ineffective_bit_mask)]
fn make_crc_table() -> Vec<u32> {
    let mut table: Vec<u32> = __tsr_typed_ops::zeroed_or_panic::<u32>(256.0, false);
    {
        let mut n: i32 = 0_i32;
        while i64::from(n) < 256_i64 {
            let mut c: i32 = n;
            {
                let mut k: i32 = 0_i32;
                while i64::from(k) < 8_i64 {
                    c = if (c & 1_i32) != 0_i32 {
                        (-306674912_i32) ^ (((c as u32) >> 1) as i32)
                    } else {
                        ((c as u32) >> 1) as i32
                    };
                    k += 1_i32;
                }
            }
            {
                let slot = n as usize;
                let __tsr_value = c as u32;
                if let Some(slot) = table[..].get_mut(slot) {
                    *slot = __tsr_value;
                }
            }
            n += 1_i32;
        }
    }
    table
}

pub fn crc32(data: &[u8]) -> f64 {
    let mut crc: i64 = 4294967295_i64;
    if !(data).is_empty() {
        static __TSR_POWERS: __tsr_int_ops::BytePowers = ::std::sync::OnceLock::new();
        crc = i64::from(__tsr_int_ops::xor_table(
            crc as u32,
            data,
            CRC_TABLE.as_slice(),
            &__TSR_POWERS,
        ));
    }
    f64::from(((crc as i32) ^ (-1_i32)) as u32)
}

pub fn adler32(data: &[u8]) -> f64 {
    let mod_: i32 = 65521_i32;
    // 5552 is the largest block for which the sums cannot exceed 2^53 before reduction (zlib's NMAX).
    let mut a: f64 = 1.0;
    let mut b: f64 = 0.0;
    {
        let mut start: i64 = 0_i64;
        while start < ((data).len() as i64) {
            let end: i64 = i64::min(start + 5552_i64, (data).len() as i64);
            (a, b) = __tsr_int_ops::prefix_sums(data, start, end, a, b);
            a %= f64::from(mod_);
            b %= f64::from(mod_);
            start += 5552_i64;
        }
    }
    f64::from(((__tsr_int_ops::int32_value(b) << 16) | __tsr_int_ops::int32_value(a)) as u32)
}

const ALPHABET: &[u16] = js!("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/");

#[allow(clippy::unnecessary_unwrap)]
#[allow(
    clippy::collapsible_if,
    clippy::collapsible_else_if,
    clippy::nonminimal_bool,
    clippy::overly_complex_bool_expr,
    clippy::absurd_extreme_comparisons,
    clippy::same_item_push,
    clippy::neg_cmp_op_on_partial_ord
)]
pub fn base64(data: &[u8]) -> Vec<u16> {
    let mut out: Vec<u16> = vec![];
    let mut i: i64 = 0_i64;
    {
        while (i + 2_i64) < ((data).len() as i64) {
            let n: i32 = ((i32::from(
                (data)
                    .get(usize::try_from(i).unwrap_or(usize::MAX))
                    .copied()
                    .expect("value is not undefined"),
            ) << 16)
                | (i32::from(
                    (data)
                        .get(usize::try_from(i + 1_i64).unwrap_or(usize::MAX))
                        .copied()
                        .expect("value is not undefined"),
                ) << 8))
                | i32::from(
                    (data)
                        .get(usize::try_from(i + 2_i64).unwrap_or(usize::MAX))
                        .copied()
                        .expect("value is not undefined"),
                );
            out.push(
                ALPHABET
                    .get((n >> 18) as usize)
                    .copied()
                    .expect("value is not undefined"),
            );
            out.push(
                ALPHABET
                    .get(((n >> 12) & 63_i32) as usize)
                    .copied()
                    .expect("value is not undefined"),
            );
            out.push(
                ALPHABET
                    .get(((n >> 6) & 63_i32) as usize)
                    .copied()
                    .expect("value is not undefined"),
            );
            out.push(
                ALPHABET
                    .get((n & 63_i32) as usize)
                    .copied()
                    .expect("value is not undefined"),
            );
            i += 3_i64;
        }
    }
    if (i + 1_i64) == ((data).len() as i64) {
        let n: i32 = i32::from(
            (data)
                .get(usize::try_from(i).unwrap_or(usize::MAX))
                .copied()
                .expect("value is not undefined"),
        ) << 16;
        out.push(
            ALPHABET
                .get((n >> 18) as usize)
                .copied()
                .expect("value is not undefined"),
        );
        out.push(
            ALPHABET
                .get(((n >> 12) & 63_i32) as usize)
                .copied()
                .expect("value is not undefined"),
        );
        out.extend_from_slice(js!("=="));
    } else {
        if (i + 2_i64) == ((data).len() as i64) {
            let n: i32 = (i32::from(
                (data)
                    .get(usize::try_from(i).unwrap_or(usize::MAX))
                    .copied()
                    .expect("value is not undefined"),
            ) << 16)
                | (i32::from(
                    (data)
                        .get(usize::try_from(i + 1_i64).unwrap_or(usize::MAX))
                        .copied()
                        .expect("value is not undefined"),
                ) << 8);
            out.push(
                ALPHABET
                    .get((n >> 18) as usize)
                    .copied()
                    .expect("value is not undefined"),
            );
            out.push(
                ALPHABET
                    .get(((n >> 12) & 63_i32) as usize)
                    .copied()
                    .expect("value is not undefined"),
            );
            out.push(
                ALPHABET
                    .get(((n >> 6) & 63_i32) as usize)
                    .copied()
                    .expect("value is not undefined"),
            );
            out.push(61);
        }
    }
    out
}

pub fn hex32(value: f64) -> Vec<u16> {
    __tsr_text_ops::pad(
        (__tsr_text_ops::radix_text(value, 16_f64)).as_slice(),
        8.0,
        js!("0"),
        true,
    )
}

static CRC_TABLE: ::std::sync::LazyLock<Vec<u32>> = ::std::sync::LazyLock::new(make_crc_table);
#[path = "checksums/runtime/int_ops.rs"]
mod __tsr_int_ops;
#[path = "checksums/runtime/text_ops.rs"]
mod __tsr_text_ops;
#[path = "checksums/runtime/typed_ops.rs"]
mod __tsr_typed_ops;

#[path = "checksums/runtime/uncaught.rs"]
pub mod __tsr_uncaught;
