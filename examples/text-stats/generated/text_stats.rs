// Converted from TypeScript by ts-to-rust.

// Word frequency and line statistics for a plain-text document.

// Shapes the TypeScript had, which Rust's tools would remark on.
#![allow(
    clippy::duplicated_attributes,
    clippy::match_single_binding,
    clippy::no_effect,
    clippy::only_used_in_recursion,
    clippy::ptr_arg,
    clippy::redundant_closure,
    clippy::redundant_closure_call,
    clippy::unnecessary_operation,
    clippy::unnecessary_to_owned,
    clippy::useless_vec,
    dead_code,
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

#[allow(clippy::len_without_is_empty, clippy::wrong_self_convention)]
impl Handle<TextStatsTsrObject> {
    pub fn counts(&self) -> Map<Vec<u16>, f64> {
        self.with(|o| o.ref_counts().clone())
    }

    pub fn lines(&self) -> f64 {
        self.with(|o| *o.ref_lines())
    }

    pub fn blank_lines(&self) -> f64 {
        self.with(|o| *o.ref_blank_lines())
    }

    pub fn words(&self) -> f64 {
        self.with(|o| *o.ref_words())
    }

    pub fn characters(&self) -> f64 {
        self.with(|o| *o.ref_characters())
    }

    pub fn longest_line(&self) -> Vec<u16> {
        self.with(|o| o.ref_longest_line().clone())
    }

    pub fn set_longest_line(&self, value: Vec<u16>) {
        self.with_mut(|o| *o.mut_longest_line() = value);
    }
}

impl __tsr_object::Object for TextStatsTsrObject {}

pub fn text_stats_new() -> TextStats {
    Handle::new(TextStatsTsrObject::TextStats {
        counts: Map::<Vec<u16>, f64>::new(),
        lines: 0.0,
        blank_lines: 0.0,
        words: 0.0,
        characters: 0.0,
        longest_line: vec![],
    })
}

#[allow(clippy::unnecessary_unwrap)]
#[allow(clippy::never_loop)]
pub fn text_stats_add_line(this: &TextStats, line: Vec<u16>) {
    this.with_mut(|o| {
        *o.mut_lines() += 1.0;
        {
            let __tsr_value = (*o.ref_characters()) + line.len() as f64;
            *o.mut_characters() = __tsr_value;
        }
    });
    if __tsr_text_ops::trimmed(line.as_slice(), true, true) == [].as_slice() {
        this.with_mut(|o| {
            *o.mut_blank_lines() += 1.0;
        });
        return;
    }
    if line.len() > this.with(|o| o.ref_longest_line().len()) {
        this.set_longest_line(line.clone());
    }
    let mut capture_0: Vec<u16> = Vec::new();
    for match_ in __tsr_regex::matches(
        &__TSR_REGEX_0,
        __tsr_text_ops::change_case(line.as_slice(), false).as_slice(),
    ) {
        let word: &Vec<u16> = {
            capture_0.clear();
            capture_0.extend_from_slice(match_.slice(0).expect("value is not undefined"));
            &capture_0
        };
        this.with_mut(|o| {
            *o.mut_words() += 1.0;
            o.mut_counts().update_ref(word.as_slice(), |__tsr_entry| {
                __tsr_entry.unwrap_or(0.0) + 1.0
            });
        });
    }
}

#[allow(
    clippy::self_assignment,
    clippy::assign_op_pattern,
    clippy::misrefactored_assign_op,
    clippy::manual_swap,
    clippy::almost_swapped,
    clippy::manual_clamp,
    clippy::branches_sharing_code,
    clippy::useless_let_if_seq,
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
    for (word, &count) in this.counts().iter() {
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
                    } else if a.word.as_slice() < b.word.as_slice() {
                        -1_f64
                    } else {
                        1_f64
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
    let average: f64 = this.words() / __tsr_int_ops::max([1.0, this.lines() - this.blank_lines()]);
    vec![
        join_text!(
            js!("lines:          "),
            __tsr_int_ops::number_text(this.lines()),
            js!(" ("),
            __tsr_int_ops::number_text(this.blank_lines()),
            js!(" blank)")
        ),
        join_text!(
            js!("words:          "),
            __tsr_int_ops::number_text(this.words()),
            js!(" ("),
            __tsr_int_ops::number_text(this.with(|o| o.ref_counts().size())),
            js!(" distinct)")
        ),
        join_text!(
            js!("characters:     "),
            __tsr_int_ops::number_text(this.characters())
        ),
        join_text!(
            js!("words per line: "),
            __tsr_int_ops::number_text(__tsr_int_ops::round(average * 100.0) / 100.0)
        ),
        join_text!(
            js!("longest line:   \""),
            __tsr_text_ops::trimmed(this.longest_line().as_slice(), true, true),
            js!("\"")
        ),
    ]
    .as_slice()
    .join(js!("\n"))
}

pub fn analyze(text: Vec<u16>, limit: f64) -> Vec<u16> {
    let stats: TextStats = text_stats_new();
    for line in __tsr_text_ops::split_prefixed(text.as_slice(), 13, 10).map(<[u16]>::to_vec) {
        text_stats_add_line(&stats, line);
    }
    let width: f64 = {
        let values_1: Vec<f64> = text_stats_top_words(&stats, limit)
            .iter()
            .map(|entry| entry.word.len() as f64)
            .collect::<Vec<_>>();
        let source_1 = values_1.as_slice();
        source_1
            .iter()
            .fold(f64::NEG_INFINITY, |extremum: f64, &item| {
                __tsr_int_ops::max([extremum, item])
            })
    };
    let rows: Vec<Vec<u16>> = text_stats_top_words(&stats, limit)
        .iter()
        .enumerate()
        .map(|(index, entry)| {
            let index = index as f64;
            join_text!(
                __tsr_text_ops::pad(
                    __tsr_int_ops::number_text(index + 1.0).as_slice(),
                    2.0,
                    &[32],
                    true
                )
                .as_slice(),
                js!(". "),
                __tsr_text_ops::pad(entry.word.as_slice(), width, &[32], false),
                js!("  "),
                __tsr_int_ops::number_text(entry.count)
            )
        })
        .collect::<Vec<_>>();
    join_text!(
        text_stats_summary(&stats).as_slice(),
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
