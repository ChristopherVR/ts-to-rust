#[allow(dead_code)]
pub mod __tsr_regex_compile {
    //! `new RegExp(pattern, flags)` at run time: V8's regular expression parser (Annex B
    //! included: identity and octal escapes, literal braces, quantified lookaheads), with its
    //! SyntaxError messages, building the same programs `src/regex.mjs` builds for literals.
    //! Case-insensitive classes and `\p{..}` sets come from `__tsr_regex_unicode`, generated
    //! with Node. With the `v` flag (unicodeSets), classes nest and take set operations and
    //! strings (`\q{..}`, and the properties of strings such as `\p{RGI_Emoji}`).

    use super::__tsr_regex::{Node, RegExp, Regex, Thrown, UNBOUNDED};
    use super::__tsr_regex_unicode as data;
    use ::std::borrow::Cow;
    use ::std::string::String;
    use ::std::sync::{Arc, LazyLock};
    use ::std::vec::Vec;

    const END: u32 = u32::MAX;
    const MAX: u32 = 0x10FFFF;
    const MAX_CAPTURES: usize = 1 << 16;
    /// V8's quantifier bound for "unbounded" (`kInfinity`).
    const INFINITY: u32 = i32::MAX as u32;

    type Ranges = Vec<(u32, u32)>;

    fn decode(text: &str) -> Vec<u32> {
        let mut numbers = Vec::new();
        let (mut value, mut scale) = (0_u32, 1_u32);
        for byte in text.bytes() {
            let digit = data::DIGITS
                .bytes()
                .position(|candidate| candidate == byte)
                .expect("an encoded digit") as u32;
            value += (digit % 32) * scale;
            if digit >= 32 {
                scale *= 32;
            } else {
                numbers.push(value);
                value = 0;
                scale = 1;
            }
        }
        numbers
    }

    fn decode_set(text: &str) -> Ranges {
        let numbers = decode(text);
        let mut ranges = Vec::with_capacity(numbers.len() / 2);
        let mut previous: Option<u32> = None;
        for pair in numbers.chunks(2) {
            let low = match previous {
                None => pair[0],
                Some(high) => high + 2 + pair[0],
            };
            let high = low + pair[1];
            ranges.push((low, high));
            previous = Some(high);
        }
        ranges
    }

    struct CaseTable {
        classes: Vec<Vec<u32>>,
        /// Each cased character and the first member of its class, sorted.
        canonical: Vec<(u32, u32)>,
    }

    fn case_table(text: &str) -> CaseTable {
        let numbers = decode(text);
        let mut classes = Vec::new();
        let mut i = 0;
        while i < numbers.len() {
            let size = numbers[i] as usize;
            let mut members = vec![numbers[i + 1]];
            for gap in &numbers[i + 2..i + 1 + size] {
                let last = *members.last().expect("a class has members");
                members.push(last + gap + 1);
            }
            classes.push(members);
            i += 1 + size;
        }
        let mut canonical: Vec<(u32, u32)> = classes
            .iter()
            .flat_map(|members| members.iter().map(|&code| (code, members[0])))
            .collect();
        canonical.sort_unstable();
        CaseTable { classes, canonical }
    }

    static CASE: LazyLock<CaseTable> = LazyLock::new(|| case_table(data::CASE_CLASSES));
    static CASE_U: LazyLock<CaseTable> = LazyLock::new(|| case_table(data::CASE_CLASSES_U));

    fn canonical_in(table: &CaseTable, code: u32) -> u32 {
        match table.canonical.binary_search_by_key(&code, |&(member, _)| member) {
            Ok(index) => table.canonical[index].1,
            Err(_) => code,
        }
    }

    /// The character a case-insensitive comparison uses, without the `u` flag.
    pub fn canonicalize(code: u32) -> u32 {
        canonical_in(&CASE, code)
    }

    /// The same with the `u` flag.
    pub fn canonicalize_u(code: u32) -> u32 {
        canonical_in(&CASE_U, code)
    }

    /// Each cased character with the `u` flag and its simple case folding, sorted.
    static FOLDS: LazyLock<Vec<(u32, u32)>> = LazyLock::new(|| {
        let indexes = decode(data::CASE_FOLDS_U);
        let mut folds: Vec<(u32, u32)> = CASE_U
            .classes
            .iter()
            .zip(indexes)
            .flat_map(|(members, index)| {
                let fold = members[index as usize];
                members.iter().map(move |&code| (code, fold))
            })
            .collect();
        folds.sort_unstable();
        folds
    });

    /// A character's simple case folding.
    fn simple_fold(code: u32) -> u32 {
        match FOLDS.binary_search_by_key(&code, |&(member, _)| member) {
            Ok(index) => FOLDS[index].1,
            Err(_) => code,
        }
    }

    fn has(set: &[(u32, u32)], value: u32) -> bool {
        set.binary_search_by(|&(low, high)| {
            if high < value {
                ::core::cmp::Ordering::Less
            } else if low > value {
                ::core::cmp::Ordering::Greater
            } else {
                ::core::cmp::Ordering::Equal
            }
        })
        .is_ok()
    }

    fn normalize(mut ranges: Ranges) -> Ranges {
        ranges.retain(|&(low, high)| low <= high);
        ranges.sort_unstable();
        let mut out: Ranges = Vec::with_capacity(ranges.len());
        for (low, high) in ranges {
            match out.last_mut() {
                Some(last) if low <= last.1.saturating_add(1) => last.1 = last.1.max(high),
                _ => out.push((low, high)),
            }
        }
        out
    }

    fn complement(set: &[(u32, u32)], max: u32) -> Ranges {
        let mut out = Vec::new();
        let mut next = 0;
        for &(low, high) in set {
            if low > next {
                out.push((next, low - 1));
            }
            next = high + 1;
        }
        if next <= max {
            out.push((next, max));
        }
        out
    }

    /// The characters that match a set under the `i` flag.
    fn closure(set: Ranges, unicode: bool) -> Ranges {
        let table: &CaseTable = if unicode { &CASE_U } else { &CASE };
        let mut extra = Vec::new();
        for members in &table.classes {
            if members.iter().any(|&code| has(&set, code)) {
                extra.extend(members.iter().map(|&code| (code, code)));
            }
        }
        if extra.is_empty() {
            return set;
        }
        extra.extend(set);
        normalize(extra)
    }

    fn lookup(table: &[(&str, usize)], name: &str) -> Option<Ranges> {
        let index = table.binary_search_by(|(candidate, _)| (*candidate).cmp(name)).ok()?;
        Some(decode_set(data::SETS[table[index].1]))
    }

    /// The set of `\p{name}` or `\p{name=value}`.
    fn property(name: &str, value: Option<&str>) -> Option<Ranges> {
        match value {
            None => lookup(data::LONE, name),
            Some(value) => match name {
                "General_Category" | "gc" => lookup(data::GENERAL_CATEGORY, value),
                "Script" | "sc" => lookup(data::SCRIPT, value),
                "Script_Extensions" | "scx" => lookup(data::SCRIPT_EXTENSIONS, value),
                _ => None,
            },
        }
    }

    static ID_START: LazyLock<Ranges> =
        LazyLock::new(|| property("ID_Start", None).expect("ID_Start is a property"));
    static ID_CONTINUE: LazyLock<Ranges> =
        LazyLock::new(|| property("ID_Continue", None).expect("ID_Continue is a property"));

    const DIGITS: [(u32, u32); 1] = [(0x30, 0x39)];
    const WORD: [(u32, u32); 4] = [(0x30, 0x39), (0x41, 0x5A), (0x5F, 0x5F), (0x61, 0x7A)];
    const SPACE: [(u32, u32); 10] = [
        (0x09, 0x0D),
        (0x20, 0x20),
        (0xA0, 0xA0),
        (0x1680, 0x1680),
        (0x2000, 0x200A),
        (0x2028, 0x2029),
        (0x202F, 0x202F),
        (0x205F, 0x205F),
        (0x3000, 0x3000),
        (0xFEFF, 0xFEFF),
    ];
    const LINE_TERMINATORS: [(u32, u32); 3] = [(0x0A, 0x0A), (0x0D, 0x0D), (0x2028, 0x2029)];

    // V8's messages.
    const UNTERMINATED_GROUP: &str = "Unterminated group";
    const UNMATCHED_PAREN: &str = "Unmatched ')'";
    const ESCAPE_AT_END: &str = "\\ at end of pattern";
    const INVALID_PROPERTY_NAME: &str = "Invalid property name";
    const INVALID_ESCAPE: &str = "Invalid escape";
    const INVALID_DECIMAL_ESCAPE: &str = "Invalid decimal escape";
    const INVALID_UNICODE_ESCAPE: &str = "Invalid Unicode escape";
    const NOTHING_TO_REPEAT: &str = "Nothing to repeat";
    const LONE_QUANTIFIER_BRACKETS: &str = "Lone quantifier brackets";
    const RANGE_OUT_OF_ORDER: &str = "numbers out of order in {} quantifier";
    const INCOMPLETE_QUANTIFIER: &str = "Incomplete quantifier";
    const INVALID_QUANTIFIER: &str = "Invalid quantifier";
    const INVALID_GROUP: &str = "Invalid group";
    const MULTIPLE_FLAG_DASHES: &str = "Multiple dashes in flag group";
    const REPEATED_FLAG: &str = "Repeated flag in flag group";
    const INVALID_FLAG_GROUP: &str = "Invalid flag group";
    const TOO_MANY_CAPTURES: &str = "Too many captures";
    const INVALID_CAPTURE_GROUP_NAME: &str = "Invalid capture group name";
    const DUPLICATE_CAPTURE_GROUP_NAME: &str = "Duplicate capture group name";
    const INVALID_NAMED_REFERENCE: &str = "Invalid named reference";
    const INVALID_NAMED_CAPTURE_REFERENCED: &str = "Invalid named capture referenced";
    const INVALID_CLASS_PROPERTY_NAME: &str = "Invalid property name in character class";
    const INVALID_CHARACTER_CLASS: &str = "Invalid character class";
    const UNTERMINATED_CHARACTER_CLASS: &str = "Unterminated character class";
    const OUT_OF_ORDER_CHARACTER_CLASS: &str = "Range out of order in character class";
    const INVALID_CHARACTER_IN_CLASS: &str = "Invalid character in character class";
    const INVALID_SET_OPERATION: &str = "Invalid set operation in character class";
    const NEGATED_CLASS_WITH_STRINGS: &str = "Negated character class may contain strings";

    /// A property of strings of the `v` flag (`RGI_Emoji` is the union of the others): its
    /// single code points and its longer strings.
    fn string_property(name: &str) -> Option<(Ranges, Vec<Vec<u32>>)> {
        let parts: Vec<&(&str, usize, &str)> = if name == "RGI_Emoji" {
            data::STRING_PROPERTIES.iter().collect()
        } else {
            data::STRING_PROPERTIES
                .iter()
                .filter(|(candidate, ..)| *candidate == name)
                .collect()
        };
        if parts.is_empty() {
            return None;
        }
        let mut ranges = Vec::new();
        let mut strings = Vec::new();
        for &&(_, set, encoded) in &parts {
            ranges.extend(decode_set(data::SETS[set]));
            let numbers = decode(encoded);
            let mut numbers = numbers.iter().copied();
            let count = numbers.next().unwrap_or(0);
            let mut previous: Vec<u32> = Vec::new();
            for _ in 0..count {
                let shared = numbers.next().expect("a shared prefix") as usize;
                let rest = numbers.next().expect("a length");
                let mut string = previous[..shared].to_vec();
                let mut before = string.last().copied().unwrap_or(0x1F000);
                for _ in 0..rest {
                    let zigzag = numbers.next().expect("a code point");
                    let code = if zigzag % 2 == 0 {
                        before + zigzag / 2
                    } else {
                        before - zigzag.div_ceil(2)
                    };
                    string.push(code);
                    before = code;
                }
                strings.push(string.clone());
                previous = string;
            }
        }
        Some((normalize(ranges), strings))
    }

    /// A class of the `v` flag: characters (case-closed under `i`), strings that are not one
    /// character long, and whether its syntax may contain strings (a negated class may not).
    #[derive(Default)]
    struct ClassSet {
        ranges: Ranges,
        strings: Vec<Vec<u32>>,
        may_strings: bool,
    }

    /// An operand of a `v` class: a single character (which may start a range) or a set.
    enum Operand {
        Char(u32),
        Set(ClassSet),
    }

    type Parse<T> = Result<T, &'static str>;

    #[derive(Clone, Copy, PartialEq)]
    enum Kind {
        Other,
        Lookahead,
        Lookbehind,
    }

    enum ClassAtom {
        Char(u32),
        Set(Ranges),
    }

    /// A group being parsed (V8's parser state): its capture index (for a group that does not
    /// capture, the number of captures started before it; 0 for the pattern) and the interval
    /// of capture indexes that cannot take part with it, inherited from the enclosing group
    /// and widened at each `|`. A name may repeat when its earlier group's index lies in the
    /// interval of the repeating group (V8's rule, which differs from the specification's).
    struct Frame {
        capture: usize,
        interval: (usize, usize),
    }

    struct Parser {
        chars: Vec<u32>,
        pos: usize,
        unicode: bool,
        ignore_case: bool,
        multiline: bool,
        dot_all: bool,
        /// `\k` starts a named reference (with `u`, or when the pattern has named groups).
        named_mode: bool,
        /// The number of capturing groups in the whole pattern.
        total: usize,
        groups: usize,
        /// Closed named groups: name and index.
        names: Vec<(String, usize)>,
        /// The groups the parser is in, outermost (the pattern) first: V8's parser states,
        /// which decide where a group name may repeat.
        frames: Vec<Frame>,
        /// Names of `\k<name>` references, resolved after parsing.
        references: Vec<String>,
        /// The `v` flag.
        sets: bool,
        /// The strings of the property of strings `class_escape` just read.
        property_strings: Option<Vec<Vec<u32>>>,
    }

    fn is_digit(c: u32) -> bool {
        (0x30..=0x39).contains(&c)
    }

    fn hex_value(c: u32) -> Option<u32> {
        char::from_u32(c).and_then(|c| c.to_digit(16))
    }

    fn is_syntax(c: u32) -> bool {
        char::from_u32(c).is_some_and(|c| "^$\\.*+?()[]{}|/".contains(c))
    }

    fn is_lead(c: u32) -> bool {
        (0xD800..0xDC00).contains(&c)
    }

    fn is_trail(c: u32) -> bool {
        (0xDC00..0xE000).contains(&c)
    }

    fn singleton(c: u32) -> Ranges {
        vec![(c, c)]
    }

    impl Parser {
        fn current(&self) -> u32 {
            self.chars.get(self.pos).copied().unwrap_or(END)
        }

        fn next(&self) -> u32 {
            self.chars.get(self.pos + 1).copied().unwrap_or(END)
        }

        fn is(&self, c: char) -> bool {
            self.current() == c as u32
        }

        fn max(&self) -> u32 {
            if self.unicode { MAX } else { 0xFFFF }
        }

        /// A set of characters as an atom: case-closed under `i`.
        fn atom_set(&self, set: Ranges) -> Node {
            let set = if self.ignore_case {
                closure(set, self.unicode)
            } else {
                set
            };
            Node::Set(Cow::Owned(set))
        }

        /// Counts the capturing groups and finds out whether any is named (V8's
        /// ScanForCaptures).
        fn scan(&mut self) {
            let (mut count, mut named) = (0, false);
            let mut i = 0;
            let at = |i: usize| self.chars.get(i).copied().unwrap_or(END);
            while at(i) != END {
                let c = at(i);
                i += 1;
                if c == '\\' as u32 {
                    i += 1;
                } else if c == '[' as u32 {
                    let mut depth = 0;
                    while at(i) != END {
                        let c = at(i);
                        i += 1;
                        if c == '\\' as u32 {
                            i += 1;
                        } else if c == '[' as u32 && self.sets {
                            depth += 1;
                        } else if c == ']' as u32 {
                            if depth == 0 {
                                break;
                            }
                            depth -= 1;
                        }
                    }
                } else if c == '(' as u32 {
                    if at(i) == '?' as u32 {
                        i += 1;
                        if at(i) != '<' as u32 {
                            continue;
                        }
                        i += 1;
                        if at(i) == '=' as u32 || at(i) == '!' as u32 {
                            continue;
                        }
                        named = true;
                    }
                    count += 1;
                }
            }
            self.total = count;
            self.named_mode = self.unicode || named;
        }

        fn disjunction(&mut self) -> Parse<Node> {
            let mut items = Vec::new();
            loop {
                items.push(self.alternative()?);
                if !self.is('|') {
                    break;
                }
                self.pos += 1;
                let groups = self.groups;
                let frame = self.frames.last_mut().expect("a frame");
                if frame.interval.1 != 0 {
                    frame.interval.1 = groups;
                } else {
                    frame.interval = (frame.capture, groups);
                }
            }
            Ok(if items.len() == 1 {
                items.pop().expect("one alternative")
            } else {
                Node::Alt(items)
            })
        }

        fn alternative(&mut self) -> Parse<Node> {
            let mut items = Vec::new();
            loop {
                let c = self.current();
                if c == END || c == '|' as u32 || c == ')' as u32 {
                    break;
                }
                if c == '^' as u32 {
                    self.pos += 1;
                    items.push(Node::LineStart(self.multiline));
                    continue;
                }
                if c == '$' as u32 {
                    self.pos += 1;
                    items.push(Node::LineEnd(self.multiline));
                    continue;
                }
                if c == '\\' as u32 && (self.next() == 'b' as u32 || self.next() == 'B' as u32) {
                    let negate = self.next() == 'B' as u32;
                    self.pos += 2;
                    items.push(Node::WordBoundary {
                        negate,
                        extra: self.unicode && self.ignore_case,
                    });
                    continue;
                }
                if c == '*' as u32 || c == '+' as u32 || c == '?' as u32 {
                    return Err(NOTHING_TO_REPEAT);
                }
                let first = self.groups;
                let (atom, kind) = self.atom()?;
                if let Some(node) = self.quantified(atom, kind, first)? {
                    items.push(node);
                }
            }
            Ok(if items.len() == 1 {
                items.pop().expect("one item")
            } else {
                Node::Seq(items)
            })
        }

        /// The atom with its quantifier, if any (None when the quantified atom is a
        /// lookahead that may repeat zero times, which V8 drops).
        fn quantified(&mut self, atom: Node, kind: Kind, first: usize) -> Parse<Option<Node>> {
            let (min, max) = if self.is('*') {
                self.pos += 1;
                (0, INFINITY)
            } else if self.is('+') {
                self.pos += 1;
                (1, INFINITY)
            } else if self.is('?') {
                self.pos += 1;
                (0, 1)
            } else if self.is('{') {
                match self.interval()? {
                    Some((min, max)) => {
                        if max < min {
                            return Err(RANGE_OUT_OF_ORDER);
                        }
                        (min, max)
                    }
                    None if self.unicode => return Err(INCOMPLETE_QUANTIFIER),
                    None => return Ok(Some(atom)),
                }
            } else {
                return Ok(Some(atom));
            };
            let greedy = !self.is('?');
            if !greedy {
                self.pos += 1;
            }
            if kind == Kind::Lookbehind || (kind == Kind::Lookahead && self.unicode) {
                return Err(INVALID_QUANTIFIER);
            }
            if kind == Kind::Lookahead {
                // A lookahead matches nothing: repeating it is matching it once, or not at all.
                return Ok((min > 0).then_some(atom));
            }
            Ok(Some(Node::Repeat {
                min,
                max: if max == INFINITY { UNBOUNDED } else { max },
                greedy,
                first: first + 1,
                count: self.groups - first,
                body: Box::new(atom),
            }))
        }

        /// `{n}`, `{n,}` or `{n,m}`; None (and the position unchanged) when the brace does not
        /// start one.
        fn interval(&mut self) -> Parse<Option<(u32, u32)>> {
            let start = self.pos;
            self.pos += 1;
            let number = |parser: &mut Self| -> u32 {
                let mut value: u32 = 0;
                while is_digit(parser.current()) {
                    let digit = parser.current() - 0x30;
                    if value > (INFINITY - digit) / 10 {
                        while is_digit(parser.current()) {
                            parser.pos += 1;
                        }
                        return INFINITY;
                    }
                    value = value * 10 + digit;
                    parser.pos += 1;
                }
                value
            };
            if !is_digit(self.current()) {
                self.pos = start;
                return Ok(None);
            }
            let min = number(self);
            let max = if self.is('}') {
                min
            } else if self.is(',') {
                self.pos += 1;
                if self.is('}') {
                    INFINITY
                } else if is_digit(self.current()) {
                    number(self)
                } else {
                    self.pos = start;
                    return Ok(None);
                }
            } else {
                self.pos = start;
                return Ok(None);
            };
            if !self.is('}') {
                self.pos = start;
                return Ok(None);
            }
            self.pos += 1;
            Ok(Some((min, max)))
        }

        fn atom(&mut self) -> Parse<(Node, Kind)> {
            let c = self.current();
            if c == '(' as u32 {
                return self.group();
            }
            if c == '[' as u32 {
                if self.sets {
                    let set = self.class_set()?;
                    return Ok((self.set_node(set), Kind::Other));
                }
                return Ok((self.class()?, Kind::Other));
            }
            if c == '.' as u32 {
                self.pos += 1;
                let set = if self.dot_all {
                    vec![(0, self.max())]
                } else {
                    complement(&LINE_TERMINATORS, self.max())
                };
                return Ok((Node::Set(Cow::Owned(set)), Kind::Other));
            }
            if c == '\\' as u32 {
                return Ok((self.atom_escape()?, Kind::Other));
            }
            if c == '{' as u32 {
                if self.interval()?.is_some() {
                    return Err(NOTHING_TO_REPEAT);
                }
                if self.unicode {
                    return Err(LONE_QUANTIFIER_BRACKETS);
                }
            }
            if (c == '}' as u32 || c == ']' as u32) && self.unicode {
                return Err(LONE_QUANTIFIER_BRACKETS);
            }
            self.pos += 1;
            Ok((self.atom_set(singleton(c)), Kind::Other))
        }

        fn atom_escape(&mut self) -> Parse<Node> {
            let next = self.next();
            if next == END {
                return Err(ESCAPE_AT_END);
            }
            if let Some(set) = self.class_escape(false)? {
                if let Some(strings) = self.property_strings.take() {
                    let set = self.property_set(set, strings);
                    return Ok(self.set_node(set));
                }
                return Ok(self.atom_set(set));
            }
            let next = char::from_u32(next).unwrap_or('\u{0}');
            match next {
                '1'..='9' => {
                    if let Some(index) = self.back_reference_index() {
                        return Ok(Node::BackReference {
                            groups: vec![index],
                            fold: self.fold(),
                        });
                    }
                    if self.unicode {
                        return Err(INVALID_ESCAPE);
                    }
                    if next == '8' || next == '9' {
                        self.pos += 2;
                        return Ok(self.atom_set(singleton(next as u32)));
                    }
                    self.pos += 1;
                    let value = self.octal();
                    Ok(self.atom_set(singleton(value)))
                }
                '0' => {
                    self.pos += 1;
                    if self.unicode && is_digit(self.next()) {
                        return Err(INVALID_DECIMAL_ESCAPE);
                    }
                    let value = self.octal();
                    Ok(self.atom_set(singleton(value)))
                }
                'p' | 'P' if !self.unicode => {
                    self.pos += 2;
                    Ok(self.atom_set(singleton(next as u32)))
                }
                'k' if self.named_mode => {
                    self.pos += 2;
                    if !self.is('<') {
                        return Err(INVALID_NAMED_REFERENCE);
                    }
                    self.pos += 1;
                    let name = self.group_name()?;
                    self.references.push(name);
                    // Resolved after parsing: `usize::MAX` marks the reference's name.
                    Ok(Node::BackReference {
                        groups: vec![usize::MAX, self.references.len() - 1],
                        fold: self.fold(),
                    })
                }
                _ => {
                    self.pos += 1;
                    let value = self.character_escape(false)?;
                    Ok(self.atom_set(singleton(value)))
                }
            }
        }

        fn fold(&self) -> Option<fn(u32) -> u32> {
            if !self.ignore_case {
                None
            } else if self.unicode {
                Some(canonicalize_u)
            } else {
                Some(canonicalize)
            }
        }

        /// `\d \D \s \S \w \W \p{..} \P{..}` after the backslash (the position at it), as a
        /// set not yet case-closed.
        fn class_escape(&mut self, in_class: bool) -> Parse<Option<Ranges>> {
            let next = self.next();
            let Some(letter) = char::from_u32(next) else {
                return Ok(None);
            };
            let max = self.max();
            let set: Ranges = match letter {
                'd' | 'D' => DIGITS.to_vec(),
                's' | 'S' => SPACE.to_vec(),
                'w' | 'W' if self.unicode && self.ignore_case => closure(WORD.to_vec(), true),
                'w' | 'W' => WORD.to_vec(),
                'p' if self.sets && self.string_property_at(self.pos + 2).is_some() => {
                    let (ranges, strings) = self
                        .string_property_at(self.pos + 2)
                        .expect("a property of strings");
                    while !self.is('}') {
                        self.pos += 1;
                    }
                    self.pos += 1;
                    // The caller takes the strings (a class operand or an atom).
                    self.property_strings = Some(strings);
                    return Ok(Some(ranges));
                }
                'p' | 'P' if self.sets && self.ignore_case => {
                    // With `v` and `i`, a complement is of the case-closed set.
                    self.pos += 2;
                    let Some(set) = self.property() else {
                        return Err(if in_class {
                            INVALID_CLASS_PROPERTY_NAME
                        } else {
                            INVALID_PROPERTY_NAME
                        });
                    };
                    let set = closure(set, true);
                    return Ok(Some(if letter == 'P' { complement(&set, max) } else { set }));
                }
                'p' | 'P' if self.unicode => {
                    self.pos += 2;
                    let Some(set) = self.property() else {
                        return Err(if in_class {
                            INVALID_CLASS_PROPERTY_NAME
                        } else {
                            INVALID_PROPERTY_NAME
                        });
                    };
                    return Ok(Some(if letter == 'P' { complement(&set, max) } else { set }));
                }
                _ => return Ok(None),
            };
            self.pos += 2;
            let set = if self.sets && self.ignore_case {
                closure(set, true)
            } else {
                set
            };
            Ok(Some(if letter.is_ascii_uppercase() {
                complement(&set, max)
            } else {
                set
            }))
        }

        /// The property of strings `{name}` at `at` names, if it names one.
        fn string_property_at(&self, at: usize) -> Option<(Ranges, Vec<Vec<u32>>)> {
            if self.chars.get(at) != Some(&('{' as u32)) {
                return None;
            }
            let name: Option<String> = self.chars[at + 1..]
                .iter()
                .take_while(|&&c| c != '}' as u32)
                .map(|&c| char::from_u32(c))
                .collect();
            if !self.chars[at + 1..].contains(&('}' as u32)) {
                return None;
            }
            string_property(&name?)
        }

        /// A class set of a property of strings' code points and strings (a `v` class
        /// operand), case-closed under `i`.
        fn property_set(&self, ranges: Ranges, strings: Vec<Vec<u32>>) -> ClassSet {
            let mut set = self.leaf(ranges);
            let mut seen = ::std::collections::HashSet::new();
            set.strings = strings
                .into_iter()
                .filter(|string| seen.insert(self.key(string)))
                .collect();
            set.may_strings = true;
            set
        }

        /// A set of the `v` flag's class as a single character atom, or an alternation of its
        /// strings, longest first, then its characters, then the empty string.
        fn set_node(&self, set: ClassSet) -> Node {
            if set.strings.is_empty() {
                return Node::Set(Cow::Owned(set.ranges));
            }
            let mut strings = set.strings;
            let empty = strings.iter().any(Vec::is_empty);
            strings.retain(|string| !string.is_empty());
            // The strings as a tree of their common prefixes: at each point the longer strings
            // come first, so the strings that match are tried longest first.
            let mut items = self.string_tree(&strings, 0);
            if !set.ranges.is_empty() {
                items.push(Node::Set(Cow::Owned(set.ranges)));
            }
            if empty {
                items.push(Node::Seq(Vec::new()));
            }
            Node::Alt(items)
        }

        /// Alternatives matching `strings` (that share their first `depth` characters) from
        /// their character at `depth`, longest first.
        fn string_tree(&self, strings: &[Vec<u32>], depth: usize) -> Vec<Node> {
            let mut groups: Vec<(u32, Vec<Vec<u32>>)> = Vec::new();
            for string in strings {
                let key = self.key(&string[depth..=depth])[0];
                match groups.iter_mut().find(|(candidate, _)| *candidate == key) {
                    Some((_, group)) => group.push(string.clone()),
                    None => groups.push((key, vec![string.clone()])),
                }
            }
            groups
                .into_iter()
                .map(|(_, group)| {
                    let atom = self.atom_set(singleton(group[0][depth]));
                    let ends = group.iter().any(|string| string.len() == depth + 1);
                    let longer: Vec<Vec<u32>> = group
                        .into_iter()
                        .filter(|string| string.len() > depth + 1)
                        .collect();
                    if longer.is_empty() {
                        return atom;
                    }
                    let mut rest = self.string_tree(&longer, depth + 1);
                    if ends {
                        rest.push(Node::Seq(Vec::new()));
                    }
                    let rest = if rest.len() == 1 {
                        rest.pop().expect("one alternative")
                    } else {
                        Node::Alt(rest)
                    };
                    Node::Seq(vec![atom, rest])
                })
                .collect()
        }

        /// A set of characters as a `v` class operand: case-closed under `i`.
        fn leaf(&self, ranges: Ranges) -> ClassSet {
            let ranges = normalize(ranges);
            ClassSet {
                ranges: if self.ignore_case {
                    closure(ranges, true)
                } else {
                    ranges
                },
                strings: Vec::new(),
                may_strings: false,
            }
        }

        /// A string's identity under `i`: its characters canonicalized.
        fn key(&self, string: &[u32]) -> Vec<u32> {
            if self.ignore_case {
                string.iter().map(|&c| canonicalize_u(c)).collect()
            } else {
                string.to_vec()
            }
        }

        fn operand_set(&self, operand: Operand) -> ClassSet {
            match operand {
                Operand::Char(c) => self.leaf(singleton(c)),
                Operand::Set(set) => set,
            }
        }

        fn add_set(&self, out: &mut ClassSet, set: ClassSet) {
            out.ranges = normalize(out.ranges.drain(..).chain(set.ranges).collect());
            for string in set.strings {
                let key = self.key(&string);
                if !out.strings.iter().any(|other| self.key(other) == key) {
                    out.strings.push(string);
                }
            }
            out.may_strings |= set.may_strings;
        }

        /// `[..]` with the `v` flag (the position at the bracket).
        fn class_set(&mut self) -> Parse<ClassSet> {
            self.pos += 1;
            let negate = self.is('^');
            if negate {
                self.pos += 1;
            }
            let set = if self.is(']') {
                self.pos += 1;
                ClassSet::default()
            } else {
                let first = self.set_operand()?;
                if self.is('-') && self.next() == '-' as u32 {
                    self.class_operation(first, '-')?
                } else if self.is('&') && self.next() == '&' as u32 {
                    self.class_operation(first, '&')?
                } else {
                    self.class_union(first)?
                }
            };
            if !negate {
                return Ok(set);
            }
            if set.may_strings {
                return Err(NEGATED_CLASS_WITH_STRINGS);
            }
            Ok(ClassSet {
                ranges: complement(&set.ranges, MAX),
                strings: Vec::new(),
                may_strings: false,
            })
        }

        /// A union of characters, ranges and operands, up to and past the closing bracket.
        fn class_union(&mut self, first: Operand) -> Parse<ClassSet> {
            let mut out = ClassSet::default();
            let mut pending = None;
            match first {
                Operand::Char(c) => pending = Some(c),
                Operand::Set(set) => self.add_set(&mut out, set),
            }
            while self.current() != END && !self.is(']') {
                if self.is('-') {
                    if self.next() == '-' as u32 {
                        return Err(INVALID_SET_OPERATION);
                    }
                    let Some(low) = pending.take() else {
                        return Err(INVALID_CHARACTER_CLASS);
                    };
                    self.pos += 1;
                    let Operand::Char(high) = self.set_operand()? else {
                        return Err(INVALID_CHARACTER_CLASS);
                    };
                    if low > high {
                        return Err(OUT_OF_ORDER_CHARACTER_CLASS);
                    }
                    let range = self.leaf(vec![(low, high)]);
                    self.add_set(&mut out, range);
                    continue;
                }
                if self.is('&') && self.next() == '&' as u32 {
                    return Err(INVALID_SET_OPERATION);
                }
                if let Some(c) = pending.take() {
                    let single = self.leaf(singleton(c));
                    self.add_set(&mut out, single);
                }
                match self.set_operand()? {
                    Operand::Char(c) => pending = Some(c),
                    Operand::Set(set) => self.add_set(&mut out, set),
                }
            }
            if self.current() == END {
                return Err(UNTERMINATED_CHARACTER_CLASS);
            }
            self.pos += 1;
            if let Some(c) = pending {
                let single = self.leaf(singleton(c));
                self.add_set(&mut out, single);
            }
            Ok(out)
        }

        /// `a--b--c` or `a&&b&&c`, up to and past the closing bracket.
        fn class_operation(&mut self, first: Operand, op: char) -> Parse<ClassSet> {
            let mut out = self.operand_set(first);
            while self.current() != END && !self.is(']') {
                if !(self.is(op) && self.next() == op as u32) {
                    return Err(INVALID_SET_OPERATION);
                }
                self.pos += 2;
                if self.is(op) {
                    return Err(INVALID_CHARACTER_IN_CLASS);
                }
                let operand = self.set_operand()?;
                let other = self.operand_set(operand);
                let keys: Vec<Vec<u32>> = other.strings.iter().map(|s| self.key(s)).collect();
                let intersect = op == '&';
                let strings = ::core::mem::take(&mut out.strings)
                    .into_iter()
                    .filter(|string| keys.contains(&self.key(string)) == intersect)
                    .collect();
                let ranges = if intersect {
                    complement(&other.ranges, MAX)
                } else {
                    other.ranges
                };
                // A minus B, or A minus the complement of B.
                let mut kept = Vec::new();
                let removed = complement(&ranges, MAX);
                for &(low, high) in &out.ranges {
                    for &(from, to) in &removed {
                        let (start, end) = (low.max(from), high.min(to));
                        if start <= end {
                            kept.push((start, end));
                        }
                    }
                }
                out.ranges = normalize(kept);
                out.strings = strings;
                if intersect {
                    out.may_strings &= other.may_strings;
                }
            }
            if self.current() == END {
                return Err(UNTERMINATED_CHARACTER_CLASS);
            }
            self.pos += 1;
            Ok(out)
        }

        /// A `v` class operand: a nested class, `\q{..}`, a class escape or one character.
        fn set_operand(&mut self) -> Parse<Operand> {
            if self.is('\\') {
                if self.next() == 'q' as u32 {
                    return self.string_disjunction().map(Operand::Set);
                }
                let escape = self.class_escape(true)?;
                if let Some(set) = escape {
                    return Ok(Operand::Set(match self.property_strings.take() {
                        Some(strings) => self.property_set(set, strings),
                        None => self.leaf(set),
                    }));
                }
            }
            if self.is('[') {
                return self.class_set().map(Operand::Set);
            }
            self.set_character().map(Operand::Char)
        }

        /// `\q{a|bc|}` (the position at the backslash).
        fn string_disjunction(&mut self) -> Parse<ClassSet> {
            self.pos += 2;
            if !self.is('{') {
                return Err(INVALID_ESCAPE);
            }
            self.pos += 1;
            let mut ranges = Vec::new();
            let mut strings: Vec<Vec<u32>> = Vec::new();
            let mut string = Vec::new();
            loop {
                if self.current() == END || self.is('}') || self.is('|') {
                    let done = !self.is('|');
                    let string = ::core::mem::take(&mut string);
                    if string.len() == 1 {
                        ranges.push((string[0], string[0]));
                    } else {
                        let key = self.key(&string);
                        if !strings.iter().any(|other| self.key(other) == key) {
                            strings.push(string);
                        }
                    }
                    if self.current() != END {
                        self.pos += 1;
                    }
                    if done {
                        break;
                    }
                    continue;
                }
                string.push(self.set_character()?);
            }
            // V8 keeps a single character of `\q{..}` case-folded but not case-closed: under
            // `i`, `[\q{K}]` matches `k` and not `K`.
            let ignore_case = self.ignore_case;
            let ranges = ranges
                .into_iter()
                .map(|(c, _)| {
                    let c = if ignore_case { simple_fold(c) } else { c };
                    (c, c)
                })
                .collect();
            Ok(ClassSet {
                ranges: normalize(ranges),
                may_strings: !strings.is_empty(),
                strings,
            })
        }

        /// One character of a `v` class.
        fn set_character(&mut self) -> Parse<u32> {
            let c = self.current();
            if c == '\\' as u32 {
                let next = self.next();
                if next == 'b' as u32 {
                    self.pos += 2;
                    return Ok(0x08);
                }
                if next == END {
                    return Err(ESCAPE_AT_END);
                }
                self.pos += 1;
                if "&-!#%,:;<=>@`~".chars().any(|p| p as u32 == next) {
                    self.pos += 1;
                    return Ok(next);
                }
                return self.character_escape(true);
            }
            if c == END {
                return Err(UNTERMINATED_CHARACTER_CLASS);
            }
            if "()[]{}/-\\|".chars().any(|p| p as u32 == c) {
                return Err(INVALID_CHARACTER_IN_CLASS);
            }
            if "&!#$%*+,.:;<=>?@^`~".chars().any(|p| p as u32 == c) && self.next() == c {
                return Err(INVALID_SET_OPERATION);
            }
            self.pos += 1;
            Ok(c)
        }

        /// `{name}` or `{name=value}` after `\p`.
        fn property(&mut self) -> Option<Ranges> {
            if !self.is('{') {
                return None;
            }
            let valid = |c: u32| char::from_u32(c).is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
            let mut name = String::new();
            let mut value = None;
            self.pos += 1;
            while !self.is('}') && !self.is('=') {
                if !valid(self.current()) || self.next() == END {
                    return None;
                }
                name.push(char::from_u32(self.current())?);
                self.pos += 1;
            }
            if self.is('=') {
                let mut text = String::new();
                self.pos += 1;
                while !self.is('}') {
                    if !valid(self.current()) || self.next() == END {
                        return None;
                    }
                    text.push(char::from_u32(self.current())?);
                    self.pos += 1;
                }
                value = Some(text);
            }
            self.pos += 1;
            property(&name, value.as_deref())
        }

        /// A decimal escape that is a back reference to an existing group (the position at
        /// the backslash); else None and the position unchanged.
        fn back_reference_index(&mut self) -> Option<usize> {
            let start = self.pos;
            let mut value = (self.next() - 0x30) as usize;
            self.pos += 2;
            while is_digit(self.current()) {
                value = value * 10 + (self.current() - 0x30) as usize;
                if value > MAX_CAPTURES {
                    self.pos = start;
                    return None;
                }
                self.pos += 1;
            }
            if value > self.total {
                self.pos = start;
                return None;
            }
            Some(value)
        }

        /// An Annex B octal escape: up to three octal digits below 256.
        fn octal(&mut self) -> u32 {
            let octal = |c: u32| (0x30..=0x37).contains(&c);
            let mut value = self.current() - 0x30;
            self.pos += 1;
            if octal(self.current()) {
                value = value * 8 + self.current() - 0x30;
                self.pos += 1;
                if value < 32 && octal(self.current()) {
                    value = value * 8 + self.current() - 0x30;
                    self.pos += 1;
                }
            }
            value
        }

        /// Exactly `count` hex digits, or None and the position unchanged.
        fn hex(&mut self, count: usize) -> Option<u32> {
            let start = self.pos;
            let mut value = 0;
            for _ in 0..count {
                let Some(digit) = hex_value(self.current()) else {
                    self.pos = start;
                    return None;
                };
                value = value * 16 + digit;
                self.pos += 1;
            }
            Some(value)
        }

        /// `XXXX` or (with `u`) `{X..}` after `\u`; with `u`, an escaped surrogate pair is
        /// one code point.
        fn unicode_escape(&mut self, unicode: bool) -> Option<u32> {
            if self.is('{') && unicode {
                let start = self.pos;
                self.pos += 1;
                if hex_value(self.current()).is_some() {
                    let mut value: u32 = 0;
                    let mut valid = true;
                    while let Some(digit) = hex_value(self.current()) {
                        value = value * 16 + digit;
                        if value > MAX {
                            valid = false;
                            break;
                        }
                        self.pos += 1;
                    }
                    if valid && self.is('}') {
                        self.pos += 1;
                        return Some(value);
                    }
                }
                self.pos = start;
                return None;
            }
            let value = self.hex(4)?;
            if unicode && is_lead(value) && self.is('\\') {
                let start = self.pos;
                if self.next() == 'u' as u32 {
                    self.pos += 2;
                    if let Some(trail) = self.hex(4)
                        && is_trail(trail)
                    {
                        return Some(0x10000 + ((value - 0xD800) << 10) + (trail - 0xDC00));
                    }
                }
                self.pos = start;
            }
            Some(value)
        }

        /// A character escape (the position after the backslash), V8's ParseCharacterEscape.
        fn character_escape(&mut self, in_class: bool) -> Parse<u32> {
            let c = self.current();
            let Some(letter) = char::from_u32(c) else {
                // Not reachable: the end of the pattern is checked by the callers.
                return Err(ESCAPE_AT_END);
            };
            let simple = match letter {
                'f' => Some(0x0C),
                'n' => Some(0x0A),
                'r' => Some(0x0D),
                't' => Some(0x09),
                'v' => Some(0x0B),
                _ => None,
            };
            if let Some(value) = simple {
                self.pos += 1;
                return Ok(value);
            }
            match letter {
                'c' => {
                    let control = self.next();
                    if control != END && ((control & !0x20) as u8 as u32) == (control & !0x20) {
                        let upper = control & !0x20;
                        if (0x41..=0x5A).contains(&upper) {
                            self.pos += 2;
                            return Ok(control & 0x1F);
                        }
                    }
                    if self.unicode {
                        return Err(INVALID_UNICODE_ESCAPE);
                    }
                    if in_class && (is_digit(control) || control == '_' as u32) {
                        self.pos += 2;
                        return Ok(control & 0x1F);
                    }
                    // The backslash is a literal; `c` is read next.
                    return Ok('\\' as u32);
                }
                '0' if self.unicode && !is_digit(self.next()) => {
                    self.pos += 1;
                    return Ok(0);
                }
                '0'..='7' => {
                    if self.unicode {
                        return Err(INVALID_DECIMAL_ESCAPE);
                    }
                    return Ok(self.octal());
                }
                'x' => {
                    self.pos += 1;
                    if let Some(value) = self.hex(2) {
                        return Ok(value);
                    }
                    if self.unicode {
                        return Err(INVALID_ESCAPE);
                    }
                    return Ok('x' as u32);
                }
                'u' => {
                    self.pos += 1;
                    if let Some(value) = self.unicode_escape(self.unicode) {
                        return Ok(value);
                    }
                    if self.unicode {
                        return Err(INVALID_UNICODE_ESCAPE);
                    }
                    return Ok('u' as u32);
                }
                _ => {}
            }
            if self.unicode && !is_syntax(c) && !(in_class && c == '-' as u32) {
                return Err(INVALID_ESCAPE);
            }
            self.pos += 1;
            Ok(c)
        }

        /// The next character of a group name, which reads surrogate pairs and `\u` escapes
        /// as with the `u` flag.
        fn name_char(&mut self) -> Parse<u32> {
            let c = self.current();
            if c == END {
                return Ok(END);
            }
            self.pos += 1;
            if is_lead(c) && is_trail(self.current()) {
                let trail = self.current();
                self.pos += 1;
                return Ok(0x10000 + ((c - 0xD800) << 10) + (trail - 0xDC00));
            }
            if c == '\\' as u32 && self.is('u') {
                self.pos += 1;
                return self.unicode_escape(true).ok_or(INVALID_UNICODE_ESCAPE);
            }
            Ok(c)
        }

        /// A group name up to `>` (the position after `<`).
        fn group_name(&mut self) -> Parse<String> {
            let mut name = String::new();
            let mut at_start = true;
            loop {
                let c = self.name_char()?;
                if c == '\\' as u32 || c == END {
                    return Err(INVALID_CAPTURE_GROUP_NAME);
                }
                if !at_start && c == '>' as u32 {
                    break;
                }
                let valid = if at_start {
                    c == '$' as u32 || c == '_' as u32 || has(&ID_START, c)
                } else {
                    c == '$' as u32 || c == 0x200C || c == 0x200D || has(&ID_CONTINUE, c)
                };
                if !valid {
                    return Err(INVALID_CAPTURE_GROUP_NAME);
                }
                name.push(char::from_u32(c).ok_or(INVALID_CAPTURE_GROUP_NAME)?);
                at_start = false;
            }
            Ok(name)
        }

        fn group(&mut self) -> Parse<(Node, Kind)> {
            self.pos += 1;
            let mut capture = true;
            let mut named = false;
            let mut look: Option<(bool, bool)> = None;
            let saved = (self.ignore_case, self.multiline, self.dot_all);
            if self.is('?') {
                let next = char::from_u32(self.next()).unwrap_or('\u{0}');
                capture = false;
                match next {
                    ':' => self.pos += 2,
                    '=' | '!' => {
                        look = Some((true, next == '!'));
                        self.pos += 2;
                    }
                    '-' | 'i' | 'm' | 's' => {
                        self.pos += 1;
                        self.modifiers()?;
                    }
                    '<' => {
                        self.pos += 1;
                        if self.next() == '=' as u32 || self.next() == '!' as u32 {
                            look = Some((false, self.next() == '!' as u32));
                            self.pos += 2;
                        } else {
                            capture = true;
                            named = true;
                            self.pos += 1;
                        }
                    }
                    _ => return Err(INVALID_GROUP),
                }
            }
            let mut index = 0;
            let mut name = None;
            if capture {
                if self.groups >= MAX_CAPTURES {
                    return Err(TOO_MANY_CAPTURES);
                }
                self.groups += 1;
                index = self.groups;
                if named {
                    name = Some(self.group_name()?);
                }
            }
            let interval = self.frames.last().expect("a frame").interval;
            self.frames.push(Frame {
                capture: if capture { index } else { self.groups },
                interval,
            });
            let body = self.disjunction();
            (self.ignore_case, self.multiline, self.dot_all) = saved;
            let body = body?;
            if !self.is(')') {
                return Err(UNTERMINATED_GROUP);
            }
            self.pos += 1;
            if let Some(name) = name {
                let (first, last) = self.frames.last().expect("a frame").interval;
                let conflict = self
                    .names
                    .iter()
                    .any(|(other, earlier)| *other == name && !(first..=last).contains(earlier));
                if conflict {
                    return Err(DUPLICATE_CAPTURE_GROUP_NAME);
                }
                self.names.push((name, index));
            }
            self.frames.pop();
            Ok(match look {
                Some((ahead, negate)) => (
                    Node::Look {
                        ahead,
                        negate,
                        body: Box::new(body),
                    },
                    if ahead { Kind::Lookahead } else { Kind::Lookbehind },
                ),
                None if capture => (Node::Group(index, Box::new(body)), Kind::Other),
                None => (body, Kind::Other),
            })
        }

        /// `ims-ims:` of a modifier group (the position at the first flag or dash): sets the
        /// flags for the group's body.
        fn modifiers(&mut self) -> Parse<()> {
            let (mut added, mut removed) = (String::new(), String::new());
            let mut dash = false;
            loop {
                let c = char::from_u32(self.current()).unwrap_or('\u{0}');
                match c {
                    'i' | 'm' | 's' => {
                        if added.contains(c) || removed.contains(c) {
                            return Err(REPEATED_FLAG);
                        }
                        if dash { &mut removed } else { &mut added }.push(c);
                    }
                    '-' => {
                        if dash {
                            return Err(MULTIPLE_FLAG_DASHES);
                        }
                        dash = true;
                    }
                    ':' => break,
                    _ => return Err(INVALID_GROUP),
                }
                self.pos += 1;
            }
            if added.is_empty() && removed.is_empty() {
                return Err(INVALID_FLAG_GROUP);
            }
            self.pos += 1;
            for (flags, on) in [(added, true), (removed, false)] {
                for flag in flags.chars() {
                    match flag {
                        'i' => self.ignore_case = on,
                        'm' => self.multiline = on,
                        _ => self.dot_all = on,
                    }
                }
            }
            Ok(())
        }

        fn class_atom(&mut self) -> Parse<ClassAtom> {
            if !self.is('\\') {
                let c = self.current();
                self.pos += 1;
                return Ok(ClassAtom::Char(c));
            }
            let next = self.next();
            if next == 'b' as u32 {
                self.pos += 2;
                return Ok(ClassAtom::Char(0x08));
            }
            if next == '-' as u32 && self.unicode {
                self.pos += 2;
                return Ok(ClassAtom::Char(next));
            }
            if next == END {
                return Err(ESCAPE_AT_END);
            }
            if let Some(set) = self.class_escape(true)? {
                return Ok(ClassAtom::Set(set));
            }
            self.pos += 1;
            Ok(ClassAtom::Char(self.character_escape(true)?))
        }

        fn class(&mut self) -> Parse<Node> {
            self.pos += 1;
            let negate = self.is('^');
            if negate {
                self.pos += 1;
            }
            let mut set: Ranges = Vec::new();
            let add = |set: &mut Ranges, atom: ClassAtom| match atom {
                ClassAtom::Char(c) => set.push((c, c)),
                ClassAtom::Set(ranges) => set.extend(ranges),
            };
            while self.current() != END && !self.is(']') {
                let first = self.class_atom()?;
                if !self.is('-') {
                    add(&mut set, first);
                    continue;
                }
                self.pos += 1;
                if self.current() == END {
                    break;
                }
                if self.is(']') {
                    add(&mut set, first);
                    set.push((0x2D, 0x2D));
                    break;
                }
                let second = self.class_atom()?;
                match (first, second) {
                    (ClassAtom::Char(low), ClassAtom::Char(high)) => {
                        if low > high {
                            return Err(OUT_OF_ORDER_CHARACTER_CLASS);
                        }
                        set.push((low, high));
                    }
                    (first, second) => {
                        if self.unicode {
                            return Err(INVALID_CHARACTER_CLASS);
                        }
                        add(&mut set, first);
                        set.push((0x2D, 0x2D));
                        add(&mut set, second);
                    }
                }
            }
            if self.current() == END {
                return Err(UNTERMINATED_CHARACTER_CLASS);
            }
            self.pos += 1;
            let mut set = normalize(set);
            // A negated class rejects every character that canonicalizes like a member.
            if self.ignore_case {
                set = closure(set, self.unicode);
            }
            if negate {
                set = complement(&set, self.max());
            }
            Ok(Node::Set(Cow::Owned(set)))
        }
    }

    /// `\k<name>` references, resolved to the groups of their names.
    fn resolve(node: &mut Node, references: &[String], names: &[(String, usize)]) {
        match node {
            Node::Seq(items) | Node::Alt(items) => {
                for item in items {
                    resolve(item, references, names);
                }
            }
            Node::Group(_, body) | Node::Repeat { body, .. } | Node::Look { body, .. } => {
                resolve(body, references, names);
            }
            Node::BackReference { groups, .. } if groups.first() == Some(&usize::MAX) => {
                let name = &references[groups[1]];
                *groups = names
                    .iter()
                    .filter(|(candidate, _)| candidate == name)
                    .map(|&(_, index)| index)
                    .collect();
            }
            _ => {}
        }
    }

    /// EscapeRegExpPattern as V8 does it: `/` outside classes and line terminators escaped,
    /// `(?:)` for the empty pattern.
    pub fn escape_source(pattern: &[u16]) -> Vec<u16> {
        if pattern.is_empty() {
            return "(?:)".encode_utf16().collect();
        }
        let terminator = |unit: u16| matches!(unit, 0x0A | 0x0D | 0x2028 | 0x2029);
        let mut out = Vec::with_capacity(pattern.len());
        let mut in_class = false;
        let mut i = 0;
        while i < pattern.len() {
            let unit = pattern[i];
            if unit == u16::from(b'\\') {
                if i + 1 < pattern.len() && terminator(pattern[i + 1]) {
                    // The terminator is escaped on its own.
                    i += 1;
                    continue;
                }
                out.push(unit);
                i += 1;
                if i == pattern.len() {
                    break;
                }
            } else if unit == u16::from(b'/') && !in_class {
                out.push(u16::from(b'\\'));
            } else if unit == u16::from(b'[') {
                in_class = true;
            } else if unit == u16::from(b']') {
                in_class = false;
            } else if terminator(unit) {
                let text = match unit {
                    0x0A => "\\n",
                    0x0D => "\\r",
                    0x2028 => "\\u2028",
                    _ => "\\u2029",
                };
                out.extend(text.encode_utf16());
                i += 1;
                continue;
            }
            out.push(pattern[i]);
            i += 1;
        }
        out
    }

    fn syntax_error(message: Vec<u16>) -> Thrown {
        Thrown {
            name: "SyntaxError",
            message,
        }
    }

    /// `new RegExp(pattern, flags)`: the program, or V8's SyntaxError.
    pub fn compile(pattern: &[u16], flags: &[u16]) -> Result<Regex, Thrown> {
        const ORDER: &str = "dgimsuvy";
        let mut seen = String::new();
        for &unit in flags {
            let flag = char::from_u32(u32::from(unit)).filter(|flag| ORDER.contains(*flag));
            match flag {
                Some(flag) if !seen.contains(flag) => seen.push(flag),
                _ => {
                    seen.clear();
                    seen.push('!');
                    break;
                }
            }
        }
        if seen.contains('!') || (seen.contains('u') && seen.contains('v')) {
            let mut message: Vec<u16> = "Invalid flags supplied to RegExp constructor '".encode_utf16().collect();
            message.extend_from_slice(flags);
            message.push(u16::from(b'\''));
            return Err(syntax_error(message));
        }
        let canonical: String = ORDER.chars().filter(|flag| seen.contains(*flag)).collect();
        let sets = seen.contains('v');
        let unicode = seen.contains('u') || sets;
        let chars: Vec<u32> = if unicode {
            ::core::char::decode_utf16(pattern.iter().copied())
                .map(|c| c.map_or_else(|lone| u32::from(lone.unpaired_surrogate()), u32::from))
                .collect()
        } else {
            pattern.iter().map(|&unit| u32::from(unit)).collect()
        };
        let mut parser = Parser {
            chars,
            pos: 0,
            unicode,
            ignore_case: seen.contains('i'),
            multiline: seen.contains('m'),
            dot_all: seen.contains('s'),
            named_mode: unicode,
            total: 0,
            groups: 0,
            names: Vec::new(),
            frames: vec![Frame {
                capture: 0,
                interval: (0, 0),
            }],
            references: Vec::new(),
            sets,
            property_strings: None,
        };
        parser.scan();
        let parsed = parser.disjunction().and_then(|node| {
            if parser.current() != END {
                return Err(UNMATCHED_PAREN);
            }
            let mut names = parser.names.clone();
            names.sort_by_key(|&(_, index)| index);
            if parser
                .references
                .iter()
                .any(|reference| !names.iter().any(|(name, _)| name == reference))
            {
                return Err(INVALID_NAMED_CAPTURE_REFERENCED);
            }
            Ok((node, names))
        });
        let (mut node, names) = parsed.map_err(|message| {
            let mut text: Vec<u16> = "Invalid regular expression: /".encode_utf16().collect();
            text.extend_from_slice(pattern);
            text.push(u16::from(b'/'));
            text.extend(canonical.encode_utf16());
            text.extend(": ".encode_utf16());
            text.extend(message.encode_utf16());
            syntax_error(text)
        })?;
        resolve(&mut node, &parser.references, &names);
        Ok(Regex {
            source: Cow::Owned(escape_source(pattern)),
            global: seen.contains('g'),
            sticky: seen.contains('y'),
            unicode,
            groups: parser.groups,
            names: Arc::from(names),
            node,
            flags: Cow::Owned(canonical),
        })
    }

    /// `new RegExp(pattern, flags)` of strings (no flags when `flags` is None).
    pub fn new(pattern: &[u16], flags: Option<&[u16]>) -> Result<RegExp, Thrown> {
        compile(pattern, flags.unwrap_or(&[])).map(RegExp::compiled)
    }

    /// `new RegExp(re, flags)`: the same pattern with other flags (`new RegExp(re)` is
    /// `re.copy()`).
    pub fn with_flags(re: &RegExp, flags: &[u16]) -> Result<RegExp, Thrown> {
        compile(&re.source(), flags).map(RegExp::compiled)
    }
}
