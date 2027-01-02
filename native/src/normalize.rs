#[allow(dead_code)]
pub mod __tsr_normalize {
    //! `String.prototype.normalize`: the Unicode normalization forms over UTF-16 (a lone
    //! surrogate is a character of its own, as in JavaScript), with the decompositions,
    //! compositions and combining class order of `__tsr_normalize_unicode`, which is generated
    //! from Node's own normalization.

    use super::__tsr_normalize_unicode as data;
    use ::std::collections::HashMap;
    use ::std::sync::LazyLock;
    use ::std::vec::Vec;

    const S_BASE: u32 = 0xAC00;
    const L_BASE: u32 = 0x1100;
    const V_BASE: u32 = 0x1161;
    const T_BASE: u32 = 0x11A7;
    const L_COUNT: u32 = 19;
    const V_COUNT: u32 = 21;
    const T_COUNT: u32 = 28;
    const N_COUNT: u32 = V_COUNT * T_COUNT;
    const S_COUNT: u32 = L_COUNT * N_COUNT;

    struct Tables {
        classes: HashMap<u32, u8>,
        canonical: HashMap<u32, Vec<u32>>,
        compatibility: HashMap<u32, Vec<u32>>,
        compositions: HashMap<(u32, u32), u32>,
    }

    fn number(text: &str) -> u32 {
        u32::from_str_radix(text, 16).expect("normalization data")
    }

    fn entries(table: &'static str) -> impl Iterator<Item = (&'static str, &'static str)> {
        table
            .split(';')
            .filter(|entry| !entry.is_empty())
            .map(|entry| entry.split_once(':').expect("normalization data"))
    }

    fn decompositions(table: &'static str) -> HashMap<u32, Vec<u32>> {
        entries(table)
            .map(|(point, parts)| (number(point), parts.split(',').map(number).collect()))
            .collect()
    }

    static TABLES: LazyLock<Tables> = LazyLock::new(|| Tables {
        classes: entries(data::CLASSES)
            .map(|(point, rank)| {
                let rank = u8::try_from(number(rank)).expect("normalization data");
                (number(point), rank)
            })
            .collect(),
        canonical: decompositions(data::CANONICAL),
        compatibility: decompositions(data::COMPATIBILITY),
        compositions: entries(data::COMPOSITIONS)
            .map(|(pair, composite)| {
                let (first, last) = pair.split_once(',').expect("normalization data");
                ((number(first), number(last)), number(composite))
            })
            .collect(),
    });

    fn class(tables: &Tables, point: u32) -> u8 {
        tables.classes.get(&point).copied().unwrap_or(0)
    }

    fn decompose(tables: &Tables, point: u32, compatibility: bool, out: &mut Vec<u32>) {
        if (S_BASE..S_BASE + S_COUNT).contains(&point) {
            let index = point - S_BASE;
            out.push(L_BASE + index / N_COUNT);
            out.push(V_BASE + (index % N_COUNT) / T_COUNT);
            if !index.is_multiple_of(T_COUNT) {
                out.push(T_BASE + index % T_COUNT);
            }
            return;
        }
        let parts = if compatibility {
            tables
                .compatibility
                .get(&point)
                .or_else(|| tables.canonical.get(&point))
        } else {
            tables.canonical.get(&point)
        };
        match parts {
            Some(parts) => out.extend_from_slice(parts),
            None => out.push(point),
        }
    }

    fn compose(tables: &Tables, first: u32, last: u32) -> Option<u32> {
        if (L_BASE..L_BASE + L_COUNT).contains(&first) && (V_BASE..V_BASE + V_COUNT).contains(&last)
        {
            return Some(S_BASE + ((first - L_BASE) * V_COUNT + (last - V_BASE)) * T_COUNT);
        }
        if (S_BASE..S_BASE + S_COUNT).contains(&first)
            && (first - S_BASE).is_multiple_of(T_COUNT)
            && (T_BASE + 1..T_BASE + T_COUNT).contains(&last)
        {
            return Some(first + (last - T_BASE));
        }
        tables.compositions.get(&(first, last)).copied()
    }

    /// V8's maximum string length.
    const LIMIT: usize = 536_870_888;

    /// `text.normalize(form)`: NFC (`compose`), NFD, NFKC (`compose` and `compatibility`) or
    /// NFKD. A result longer than JavaScript strings can be is an uncaught RangeError.
    pub fn normalize(text: &[u16], compose_parts: bool, compatibility: bool) -> Vec<u16> {
        match checked(text, compose_parts, compatibility) {
            Ok(out) => out,
            Err(()) => super::__tsr_uncaught::fail(format_args!("RangeError: Invalid string length")),
        }
    }

    /// `text.normalize(form)` with a runtime form name. Returns `Err(true)` when the form is
    /// not one of NFC/NFD/NFKC/NFKD, and `Err(false)` when the result exceeds V8's string limit.
    pub fn checked_form(text: &[u16], form: &[u16]) -> Result<Vec<u16>, bool> {
        let (compose_parts, compatibility) = match form {
            [78, 70, 67] => (true, false),
            [78, 70, 68] => (false, false),
            [78, 70, 75, 67] => (true, true),
            [78, 70, 75, 68] => (false, true),
            _ => return Err(true),
        };
        checked(text, compose_parts, compatibility).map_err(|()| false)
    }

    /// `normalize` with its RangeError as an error.
    pub(super) fn checked(text: &[u16], compose_parts: bool, compatibility: bool) -> Result<Vec<u16>, ()> {
        let tables = &*TABLES;
        let mut points = Vec::with_capacity(text.len());
        for point in ::core::char::decode_utf16(text.iter().copied()) {
            let point = match point {
                Ok(c) => u32::from(c),
                Err(error) => u32::from(error.unpaired_surrogate()),
            };
            decompose(tables, point, compatibility, &mut points);
        }
        // Canonical ordering: each run of non-starters stably sorted by combining class.
        let mut start = 0;
        while start < points.len() {
            if class(tables, points[start]) == 0 {
                start += 1;
                continue;
            }
            let mut end = start;
            while end < points.len() && class(tables, points[end]) != 0 {
                end += 1;
            }
            points[start..end].sort_by_key(|point| class(tables, *point));
            start = end;
        }
        if compose_parts {
            let mut composed: Vec<u32> = Vec::with_capacity(points.len());
            let mut starter: Option<usize> = None;
            for point in points {
                let point_class = class(tables, point);
                if let Some(at) = starter {
                    let blocked = composed.len() - 1 > at && {
                        let last = class(tables, composed[composed.len() - 1]);
                        last == 0 || last >= point_class
                    };
                    if !blocked && let Some(composite) = compose(tables, composed[at], point) {
                        composed[at] = composite;
                        continue;
                    }
                }
                if point_class == 0 {
                    starter = Some(composed.len());
                }
                composed.push(point);
            }
            points = composed;
        }
        let mut out = Vec::with_capacity(points.len());
        for point in points {
            match char::from_u32(point) {
                Some(c) => out.extend_from_slice(c.encode_utf16(&mut [0; 2])),
                None => out.push(u16::try_from(point).expect("a lone surrogate")),
            }
        }
        if out.len() > LIMIT {
            return Err(());
        }
        Ok(out)
    }
}
