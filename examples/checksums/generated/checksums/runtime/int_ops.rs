// Part of the ts-to-rust runtime that checksums.rs uses; converting the program again replaces it.

pub(super) type BytePowers = ::std::sync::OnceLock<Option<::std::vec::Vec<[u32; 256]>>>;

/// Slicing by eight for h = T[(h ^ x) & 255] ^ (h >>> 8). For an
/// XOR-linear T each input bit contributes independently. Check all
/// 256 values against their constituent bits before using this property.
pub(super) fn xor_table(mut h: u32, mut data: &[u8], t: &[u32], cache: &BytePowers) -> i32 {
    if data.len() >= 4096
        && let Some(rows) = cache.get_or_init(|| {
            if t.len() < 256
                || t[0] != 0
                || (1..256usize).any(|i| t[i] != t[i & (i - 1)] ^ t[i.isolate_lowest_one()])
            {
                return None;
            }
            // Row j is T followed by j + 1 updates with a zero byte.
            let mut rows = ::std::vec![[0u32; 256]; 7];
            for i in 0..256 {
                let mut c = t[i];
                for row in &mut rows {
                    c = (c >> 8) ^ t[c as u8 as usize];
                    row[i] = c;
                }
            }
            Some(rows)
        })
    {
        let (groups, tail) = data.as_chunks::<8>();
        for &[a, b, c, d, e, f, g, k] in groups {
            let [x, y, z, w] = h.to_le_bytes();
            h = rows[6][(x ^ a) as usize]
                ^ rows[5][(y ^ b) as usize]
                ^ rows[4][(z ^ c) as usize]
                ^ rows[3][(w ^ d) as usize]
                ^ rows[2][e as usize]
                ^ rows[1][f as usize]
                ^ rows[0][g as usize]
                ^ t[k as usize];
        }
        data = tail;
    }
    // Small inputs, short or nonlinear tables, and the last partial group.
    for &byte in data {
        let key = (h as u8 ^ byte) as usize;
        h = t.get(key).copied().expect("value is not undefined") ^ (h >> 8);
    }
    h as i32
}

/// `a += x; b += a` for each byte. Small integral seeds and at most
/// 2^20 bytes bound |a| below 2^33 and |b| below 2^53 throughout.
pub(super) fn prefix_sums(
    input: &[u8],
    start: i64,
    end: i64,
    mut a: f64,
    mut b: f64,
) -> (f64, f64) {
    if start >= end {
        return (a, b);
    }
    let index = |i| usize::try_from(i).expect("value is not undefined");
    let input = input
        .get(index(start)..index(end))
        .expect("value is not undefined");
    let exact = |v: f64| v.abs() <= f64::from(u32::MAX) && v.trunc() == v;
    if input.len() > 1 << 20 || !exact(a) || !exact(b) {
        for &x in input {
            a += f64::from(x);
            b += a;
        }
    } else if cfg!(all(target_arch = "wasm32", not(target_feature = "simd128"))) {
        let (mut sum, mut total) = (a as i64, b as i64);
        for &x in input {
            sum += i64::from(x);
            total += sum;
        }
        return (sum as f64, total as f64);
    } else {
        // Sum independent columns. Each byte in column j contributes
        // W-j times in its row and W times in each following row.
        // At most 4096 rows keep even the prefix sums within u32.
        const W: usize = if cfg!(target_arch = "wasm32") { 32 } else { 8 };
        for block in input.chunks(W * 4096) {
            let (rows, tail) = block.as_chunks::<W>();
            let mut sums = [0u32; W];
            let mut prior = [0u32; W];
            for row in rows {
                for j in 0..W {
                    prior[j] += sums[j];
                    sums[j] += u32::from(row[j]);
                }
            }
            let mut delta = 0u64;
            for j in 0..W {
                delta += u64::from(prior[j]) * W as u64 + u64::from(sums[j]) * (W - j) as u64;
            }
            b += a * (W * rows.len()) as f64 + delta as f64;
            a += f64::from(sums.iter().sum::<u32>());
            for &x in tail {
                a += f64::from(x);
                b += a;
            }
        }
    }
    (a, b)
}

/// ECMAScript ToUint32: NaN and infinities become zero, other values truncate toward zero
/// and wrap modulo 2^32. `rem_euclid` on binary64 is exact, so no precision is lost.
fn to_uint32(value: f64) -> u32 {
    if !value.is_finite() {
        return 0;
    }
    // Below 2^63 in magnitude, `as i64` is the exact integer part, and its low 32 bits are
    // that integer modulo 2^32: the same result without a floating-point remainder.
    if value.abs() < 9_223_372_036_854_775_808.0 {
        return value as i64 as u32;
    }
    value.trunc().rem_euclid(4_294_967_296.0) as u32
}

/// ECMAScript ToInt32: ToUint32 reinterpreted as two's complement.
fn to_int32(value: f64) -> i32 {
    to_uint32(value) as i32
}

/// ToInt32 of a number used as an integer operand.
pub(super) fn int32_value(value: f64) -> i32 {
    to_int32(value)
}
