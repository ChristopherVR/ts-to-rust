// Converted from TypeScript by ts-to-rust.

// Word frequency and line statistics for a plain-text document.

// Shapes the TypeScript had, which Rust's tools would remark on.
#![allow(
    clippy::almost_swapped,
    clippy::assign_op_pattern,
    clippy::branches_sharing_code,
    clippy::duplicated_attributes,
    clippy::manual_clamp,
    clippy::manual_swap,
    clippy::match_single_binding,
    clippy::misrefactored_assign_op,
    clippy::neg_cmp_op_on_partial_ord,
    clippy::no_effect,
    clippy::nonminimal_bool,
    clippy::only_used_in_recursion,
    clippy::overly_complex_bool_expr,
    clippy::ptr_arg,
    clippy::redundant_closure,
    clippy::redundant_closure_call,
    clippy::self_assignment,
    clippy::unnecessary_operation,
    clippy::unnecessary_to_owned,
    clippy::useless_let_if_seq,
    clippy::useless_vec,
    dead_code,
    invalid_nan_comparisons,
    path_statements,
    unused_assignments,
    unused_imports,
    unused_mut,
    unused_variables
)]

use self::__tsr_map::Map;
use self::__tsr_object::Handle;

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

/// The parts of a template or a `+` of strings, joined from left to right.
macro_rules! join_text {
    ($first:expr $(, $part:expr)+ $(,)?) => {{
        // (Text of its own is added to where it is, borrowed text is copied first.)
        let mut text: Vec<u16> = Into::into($first);
        $(text.extend_from_slice(&$part);)+
        text
    }};
}

#[derive(Clone, Debug, PartialEq)]
pub struct WordCount {
    pub word: Vec<u16>,
    pub count: f64,
}

/// A shared handle to an instance of a class in the `TextStats` hierarchy.
pub type TextStats = Handle<TextStatsTsrObject>;

/// Instances of the `TextStats` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
#[allow(clippy::large_enum_variant, clippy::enum_variant_names)]
pub enum TextStatsTsrObject {
    TextStats {
        counts: Map<Vec<u16>, f64>,
        lines: f64,
        blank_lines: f64,
        words: f64,
        characters: f64,
        longest_line: Vec<u16>,
    },
}

impl TextStatsTsrObject {
    pub fn ref_counts(&self) -> &Map<Vec<u16>, f64> {
        match self {
            Self::TextStats { counts, .. } => counts,
        }
    }
    pub fn mut_counts(&mut self) -> &mut Map<Vec<u16>, f64> {
        match self {
            Self::TextStats { counts, .. } => counts,
        }
    }
    pub fn ref_lines(&self) -> &f64 {
        match self {
            Self::TextStats { lines, .. } => lines,
        }
    }
    pub fn mut_lines(&mut self) -> &mut f64 {
        match self {
            Self::TextStats { lines, .. } => lines,
        }
    }
    pub fn ref_blank_lines(&self) -> &f64 {
        match self {
            Self::TextStats { blank_lines, .. } => blank_lines,
        }
    }
    pub fn mut_blank_lines(&mut self) -> &mut f64 {
        match self {
            Self::TextStats { blank_lines, .. } => blank_lines,
        }
    }
    pub fn ref_words(&self) -> &f64 {
        match self {
            Self::TextStats { words, .. } => words,
        }
    }
    pub fn mut_words(&mut self) -> &mut f64 {
        match self {
            Self::TextStats { words, .. } => words,
        }
    }
    pub fn ref_characters(&self) -> &f64 {
        match self {
            Self::TextStats { characters, .. } => characters,
        }
    }
    pub fn mut_characters(&mut self) -> &mut f64 {
        match self {
            Self::TextStats { characters, .. } => characters,
        }
    }
    pub fn ref_longest_line(&self) -> &Vec<u16> {
        match self {
            Self::TextStats { longest_line, .. } => longest_line,
        }
    }
    pub fn mut_longest_line(&mut self) -> &mut Vec<u16> {
        match self {
            Self::TextStats { longest_line, .. } => longest_line,
        }
    }
}

impl __tsr_object::Object for TextStatsTsrObject {}

#[allow(clippy::needless_late_init)]
#[allow(clippy::let_and_return)]
pub fn text_stats_new() -> TextStats {
    let mut field_counts: Map<Vec<u16>, f64>;
    let mut field_lines: i32;
    let mut field_blank_lines: i32;
    let mut field_words: i32;
    let mut field_characters: i32;
    let mut field_longest_line: Vec<u16>;
    field_counts = Map::<Vec<u16>, f64>::new();
    field_lines = 0_i32;
    field_blank_lines = 0_i32;
    field_words = 0_i32;
    field_characters = 0_i32;
    field_longest_line = vec![];
    let this: TextStats = Handle::new(TextStatsTsrObject::TextStats {
        counts: field_counts,
        lines: f64::from(field_lines),
        blank_lines: f64::from(field_blank_lines),
        words: f64::from(field_words),
        characters: f64::from(field_characters),
        longest_line: field_longest_line,
    });
    this
}

#[allow(clippy::unnecessary_unwrap)]
#[allow(clippy::never_loop)]
pub fn text_stats_add_line(this: &TextStats, line: Vec<u16>) {
    this.with_mut(|o| {
        {
            let value = (*o.ref_lines()) + 1_f64;
            *o.mut_lines() = value;
        }
        {
            let value = (*o.ref_characters()) + (line.as_slice().len() as f64);
            *o.mut_characters() = value;
        }
    });
    if __tsr_text_ops::trimmed(line.as_slice(), true, true) == [].as_slice() {
        this.with_mut(|o| {
            let value = (*o.ref_blank_lines()) + 1_f64;
            *o.mut_blank_lines() = value;
        });
        return;
    }
    if (line.as_slice().len() as f64) > this.with(|o| o.ref_longest_line().len() as f64) {
        this.with_mut(|o| *o.mut_longest_line() = line.clone());
    }
    let mut capture_0: Vec<u16> = Vec::new();
    for match_ in __tsr_regex::matches(
        &__TSR_REGEX_0,
        (__tsr_text_ops::change_case(line.as_slice(), false)).as_slice(),
    ) {
        let word: &Vec<u16> = {
            capture_0.clear();
            capture_0.extend_from_slice(match_.slice(0).expect("value is not undefined"));
            &capture_0
        };
        this.with_mut(|o| {
            {
                let value = (*o.ref_words()) + 1_f64;
                *o.mut_words() = value;
            }
            o.mut_counts().update_ref(word.as_slice(), |__tsr_entry| {
                (__tsr_entry).unwrap_or(0.0) + 1.0
            });
        });
    }
}

#[allow(
    unreachable_patterns,
    clippy::single_match,
    clippy::single_match_else,
    clippy::match_same_arms,
    clippy::match_bool,
    clippy::match_like_matches_macro,
    clippy::collapsible_match,
    clippy::redundant_pattern_matching
)]
pub fn text_stats_top_words(this: &TextStats, limit: f64) -> Vec<WordCount> {
    let mut entries: Vec<WordCount> = Vec::<WordCount>::new();
    for (word, &count) in this.with(|o| o.ref_counts().clone()).iter() {
        entries.push(WordCount {
            word: word.clone(),
            count,
        });
    }
    entries = {
        let items_0: Vec<WordCount> = ::core::mem::take(&mut entries);
        let order_0 = __tsr_array_ops::timsort(items_0.len(), &mut |left_0: usize,
                                                                    right_0: usize|
         -> Result<
            f64,
            ::core::convert::Infallible,
        > {
            let a = &items_0[left_0];
            let b = &items_0[right_0];
            Ok({
                {
                    let choice = b.count - a.count;
                    if choice != 0.0 && !choice.is_nan() {
                        choice
                    } else {
                        if a.word.as_slice() < b.word.as_slice() {
                            -1_f64
                        } else {
                            1_f64
                        }
                    }
                }
            })
        });
        let order_0 = match order_0 {
            Ok(order) => order,
            Err(never) => match never {},
        };
        let mut items_0: Vec<Option<WordCount>> = items_0.into_iter().map(Some).collect();
        order_0
            .iter()
            .map(|&position| {
                items_0[position]
                    .take()
                    .expect("each position appears once")
            })
            .collect::<Vec<WordCount>>()
    };
    __tsr_array_ops::slice(entries.as_slice(), 0.0, limit)
}

pub fn text_stats_summary(this: &TextStats) -> Vec<u16> {
    let average: f64 = this.with(|o| *o.ref_words())
        / IntoIterator::into_iter([
            1_f64,
            this.with(|o| *o.ref_lines()) - this.with(|o| *o.ref_blank_lines()),
        ])
        .fold(f64::NEG_INFINITY, |extremum_accumulator, extremum_next| {
            if extremum_accumulator.is_nan() || extremum_next.is_nan() {
                f64::NAN
            } else if extremum_next > extremum_accumulator
                || (extremum_next == 0.0
                    && extremum_accumulator == 0.0
                    && extremum_next.is_sign_positive())
            {
                extremum_next
            } else {
                extremum_accumulator
            }
        });
    vec![
        join_text!(
            js!("lines:          "),
            __tsr_int_ops::number_text(this.with(|o| *o.ref_lines())),
            js!(" ("),
            __tsr_int_ops::number_text(this.with(|o| *o.ref_blank_lines())),
            js!(" blank)")
        ),
        join_text!(
            js!("words:          "),
            __tsr_int_ops::number_text(this.with(|o| *o.ref_words())),
            js!(" ("),
            __tsr_int_ops::number_text(this.with(|o| o.ref_counts().size())),
            js!(" distinct)")
        ),
        join_text!(
            js!("characters:     "),
            __tsr_int_ops::number_text(this.with(|o| *o.ref_characters()))
        ),
        join_text!(
            js!("words per line: "),
            __tsr_int_ops::number_text(
                ({
                    let round_number = average * 100_f64;
                    if !round_number.is_finite() || round_number == 0.0 {
                        round_number
                    } else if (-0.5..0.0).contains(&round_number) {
                        -0.0_f64
                    } else {
                        let round_floor = round_number.floor();
                        if round_number - round_floor < 0.5 {
                            round_floor
                        } else {
                            round_floor + 1.0
                        }
                    }
                }) / 100.0
            )
        ),
        join_text!(
            js!("longest line:   \""),
            __tsr_text_ops::trimmed(
                (this.with(|o| o.ref_longest_line().clone())).as_slice(),
                true,
                true
            ),
            js!("\"")
        ),
    ]
    .as_slice()
    .join(js!("\n"))
}

#[allow(clippy::same_item_push)]
pub fn analyze(text: Vec<u16>, limit: f64) -> Vec<u16> {
    let stats: TextStats = text_stats_new();
    for line in __tsr_text_ops::split_prefixed(text.as_slice(), 13, 10).map(<[u16]>::to_vec) {
        text_stats_add_line(&stats, line);
    }
    let width: f64 = {
        let values_1: Vec<f64> = {
            let mut out_4: Vec<f64> = Vec::new();
            for item_4 in text_stats_top_words(&stats, limit).as_slice().iter() {
                let entry = item_4;
                let value_4: f64 = { entry.word.as_slice().len() as f64 };
                out_4.push(value_4);
            }
            out_4
        };
        let source_1 = values_1.as_slice();
        let mut acc_1: f64 = f64::NEG_INFINITY;
        for &item_1 in source_1.iter() {
            let item = item_1;
            let extremum: f64 = acc_1;
            let value_1: f64 = {
                IntoIterator::into_iter([extremum, item]).fold(
                    f64::NEG_INFINITY,
                    |extremum_accumulator, extremum_next| {
                        if extremum_accumulator.is_nan() || extremum_next.is_nan() {
                            f64::NAN
                        } else if extremum_next > extremum_accumulator
                            || (extremum_next == 0.0
                                && extremum_accumulator == 0.0
                                && extremum_next.is_sign_positive())
                        {
                            extremum_next
                        } else {
                            extremum_accumulator
                        }
                    },
                )
            };
            acc_1 = value_1;
        }
        acc_1
    };
    let rows: Vec<Vec<u16>> = {
        let mut out_5: Vec<Vec<u16>> = Vec::new();
        for (index_5, item_5) in text_stats_top_words(&stats, limit)
            .as_slice()
            .iter()
            .enumerate()
        {
            let entry = item_5;
            let index: f64 = index_5 as f64;
            let value_5: Vec<u16> = {
                join_text!(
                    (__tsr_text_ops::pad(
                        (__tsr_int_ops::number_text(index + 1_f64)).as_slice(),
                        2.0,
                        &[32],
                        true
                    ))
                    .as_slice(),
                    js!(". "),
                    __tsr_text_ops::pad(entry.word.as_slice(), width, &[32], false),
                    js!("  "),
                    __tsr_int_ops::number_text(entry.count)
                )
            };
            out_5.push(value_5);
        }
        out_5
    };
    join_text!(
        (text_stats_summary(&stats)).as_slice(),
        js!("\n\ntop "),
        __tsr_int_ops::number_text(limit),
        js!(" words:\n"),
        rows.as_slice().join(js!("\n"))
    )
}

static __TSR_REGEX_0: ::std::sync::LazyLock<__tsr_regex::Regex> =
    ::std::sync::LazyLock::new(|| __tsr_regex::Regex {
        source: ::std::borrow::Cow::Borrowed(&[
            91, 97, 45, 122, 93, 43, 40, 63, 58, 39, 91, 97, 45, 122, 93, 43, 41, 42,
        ]),
        flags: ::std::borrow::Cow::Borrowed("g"),
        global: true,
        sticky: false,
        unicode: false,
        groups: 0,
        names: ::std::sync::Arc::from(vec![]),
        node: __tsr_regex::Node::Seq(vec![
            __tsr_regex::Node::Repeat {
                min: 1,
                max: 4294967295,
                greedy: true,
                first: 1,
                count: 0,
                body: Box::new(__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(
                    97, 122,
                )]))),
            },
            __tsr_regex::Node::Repeat {
                min: 0,
                max: 4294967295,
                greedy: true,
                first: 1,
                count: 0,
                body: Box::new(__tsr_regex::Node::Seq(vec![
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(39, 39)])),
                    __tsr_regex::Node::Repeat {
                        min: 1,
                        max: 4294967295,
                        greedy: true,
                        first: 1,
                        count: 0,
                        body: Box::new(__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(
                            97, 122,
                        )]))),
                    },
                ])),
            },
        ]),
    });

#[path = "text_stats/runtime/regex.rs"]
pub mod __tsr_regex;

#[path = "text_stats/runtime/object.rs"]
pub mod __tsr_object;

#[path = "text_stats/runtime/map.rs"]
pub mod __tsr_map;

impl<T: __tsr_object::Object> __tsr_map::Key for Handle<T> {
    type Query = Self;
    type Slot = usize;
    fn slot(&self) -> usize {
        self.address()
    }
    fn query(&self) -> &Self {
        self
    }
    fn find(index: &__tsr_map::Index<usize>, key: &Self) -> Option<usize> {
        index.get(&key.address()).copied()
    }
    fn take(index: &mut __tsr_map::Index<usize>, key: &Self) -> Option<usize> {
        index.remove(&key.address())
    }
    fn normalized(self) -> Self {
        self
    }
}
#[path = "text_stats/runtime/array_ops.rs"]
mod __tsr_array_ops;
#[path = "text_stats/runtime/int_ops.rs"]
mod __tsr_int_ops;
#[path = "text_stats/runtime/text_ops.rs"]
mod __tsr_text_ops;

#[path = "text_stats/runtime/uncaught.rs"]
pub mod __tsr_uncaught;
