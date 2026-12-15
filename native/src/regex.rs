#[allow(dead_code)]
pub mod __tsr_regex {
    //! ECMAScript regular expressions over UTF-16 code units.
    //!
    //! A program is a tree in which every single-character atom (literal, class, escape, `.`,
    //! `\p{..}`) is already an exact set of code points, case-insensitive closure included, so
    //! matching needs no Unicode tables. The compiler builds the programs of literals (static,
    //! see src/regex.mjs); `__tsr_regex_compile` builds them at run time for `new RegExp`.
    //! Matching follows the specification's backtracking semantics: leftmost alternative first,
    //! greedy or lazy repetition, captures reset on every iteration, empty iterations rejected
    //! once the minimum is reached, and lookbehind matched right to left.
    //!
    //! A `RegExp` is a shared handle (identity, a mutable `lastIndex`) over a program; its
    //! methods follow RegExpBuiltinExec, @@match, @@matchAll, @@replace, @@search and @@split.

    use ::std::borrow::Cow;
    use ::std::string::String;
    use ::std::sync::{Arc, Mutex, PoisonError};
    use ::std::vec::Vec;

    pub enum Node {
        /// One character (a code unit, or a code point in `u` mode) in a sorted range set.
        Set(Cow<'static, [(u32, u32)]>),
        Seq(Vec<Node>),
        Alt(Vec<Node>),
        /// A capturing group (index >= 1).
        Group(usize, Box<Node>),
        Repeat {
            min: u32,
            max: u32,
            greedy: bool,
            /// Captures inside the body, reset before every iteration: `first..first + count`.
            first: usize,
            count: usize,
            body: Box<Node>,
        },
        /// `^`, also after a line terminator when multiline.
        LineStart(bool),
        /// `$`, also before a line terminator when multiline.
        LineEnd(bool),
        /// `\b` (or `\B` when negated). `extra` (`u` and `i` together): U+017F and U+212A are
        /// also word characters, because they canonicalize to `s` and `k`.
        WordBoundary { negate: bool, extra: bool },
        Look {
            ahead: bool,
            negate: bool,
            body: Box<Node>,
        },
        /// A back reference to the groups of a number or name (several when a name is used
        /// in different alternatives: at most one of them takes part). Case-insensitive
        /// references compare characters canonicalized by `fold`.
        BackReference {
            groups: Vec<usize>,
            fold: Option<fn(u32) -> u32>,
        },
    }

    pub struct Regex {
        /// `source` as V8 escapes it, and the flags in canonical order.
        pub source: Cow<'static, [u16]>,
        pub flags: Cow<'static, str>,
        pub global: bool,
        pub sticky: bool,
        pub unicode: bool,
        pub groups: usize,
        /// Group names, in order of the groups; a name may repeat (in different alternatives).
        pub names: Arc<[(String, usize)]>,
        pub node: Node,
    }

    /// Capture `i` as a code-unit range; index 0 is the whole match.
    pub type Captures = Vec<Option<(usize, usize)>>;

    pub const UNBOUNDED: u32 = u32::MAX;

    struct Matcher<'a> {
        re: &'a Regex,
        input: &'a [u16],
    }

    type Continuation<'k, 'a> = dyn FnMut(&mut Matcher<'a>, usize, &mut Captures) -> bool + 'k;

    fn contains(set: &[(u32, u32)], value: u32) -> bool {
        if set.len() <= 4 {
            return set.iter().any(|&(low, high)| low <= value && value <= high);
        }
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

    fn is_word(extra: bool, unit: u16) -> bool {
        matches!(unit, 0x30..=0x39 | 0x41..=0x5A | 0x5F | 0x61..=0x7A)
            || (extra && matches!(unit, 0x017F | 0x212A))
    }

    fn is_lead(unit: u16) -> bool {
        (0xD800..0xDC00).contains(&unit)
    }

    fn is_trail(unit: u16) -> bool {
        (0xDC00..0xE000).contains(&unit)
    }

    /// The character at `pos` (forward) or before it (backward), with its width: a code
    /// point in `u` mode, else a code unit.
    fn read(unicode: bool, input: &[u16], pos: usize, forward: bool) -> Option<(u32, usize)> {
        if forward {
            let unit = *input.get(pos)?;
            if unicode
                && is_lead(unit)
                && let Some(&low) = input.get(pos + 1)
                && is_trail(low)
            {
                let point = 0x10000 + ((u32::from(unit) - 0xD800) << 10) + (u32::from(low) - 0xDC00);
                return Some((point, 2));
            }
            Some((u32::from(unit), 1))
        } else {
            if pos == 0 {
                return None;
            }
            let unit = input[pos - 1];
            if unicode && is_trail(unit) && pos >= 2 && is_lead(input[pos - 2]) {
                let high = input[pos - 2];
                let point = 0x10000 + ((u32::from(high) - 0xD800) << 10) + (u32::from(unit) - 0xDC00);
                return Some((point, 2));
            }
            Some((u32::from(unit), 1))
        }
    }

    impl<'a> Matcher<'a> {
        fn read(&self, pos: usize, forward: bool) -> Option<(u32, usize)> {
            read(self.re.unicode, self.input, pos, forward)
        }

        /// False when `node` certainly fails at `pos`: it must consume a first character
        /// that is not there.
        fn can_start(&self, node: &Node, pos: usize, forward: bool) -> bool {
            match node {
                Node::Set(set) => {
                    matches!(self.read(pos, forward), Some((value, _)) if contains(set, value))
                }
                Node::Seq(items) => match if forward { items.first() } else { items.last() } {
                    Some(item) => self.can_start(item, pos, forward),
                    None => true,
                },
                Node::Group(_, body) => self.can_start(body, pos, forward),
                Node::Repeat { min, body, .. } if *min > 0 => self.can_start(body, pos, forward),
                _ => true,
            }
        }

        /// Match `node` at `pos`, then the continuation; on failure the captures are restored.
        fn node(
            &mut self,
            node: &'a Node,
            pos: usize,
            forward: bool,
            caps: &mut Captures,
            k: &mut Continuation<'_, 'a>,
        ) -> bool {
            match node {
                Node::Set(set) => match self.read(pos, forward) {
                    Some((value, width)) if contains(set, value) => {
                        let next = if forward { pos + width } else { pos - width };
                        k(self, next, caps)
                    }
                    _ => false,
                },
                Node::Seq(items) => self.seq(items, pos, forward, caps, k),
                Node::Alt(items) => {
                    for item in items {
                        if self.node(item, pos, forward, caps, k) {
                            return true;
                        }
                    }
                    false
                }
                Node::Group(index, body) => {
                    let index = *index;
                    self.node(body, pos, forward, caps, &mut |m, end, caps| {
                        let saved = caps[index];
                        caps[index] = Some(if forward { (pos, end) } else { (end, pos) });
                        if k(m, end, caps) {
                            return true;
                        }
                        caps[index] = saved;
                        false
                    })
                }
                Node::Repeat {
                    min,
                    max,
                    greedy,
                    first,
                    count,
                    body,
                } => {
                    if *count == 0
                        && let Node::Set(set) = &**body
                    {
                        return self.repeat_set(set, *min, *max, *greedy, pos, forward, caps, k);
                    }
                    let repeat = Repeat {
                        greedy: *greedy,
                        first: *first,
                        count: *count,
                        body,
                    };
                    self.repeat(&repeat, *min, *max, pos, forward, caps, k)
                }
                Node::LineStart(multiline) => {
                    let ok = pos == 0 || (*multiline && is_line_terminator(self.input[pos - 1]));
                    ok && k(self, pos, caps)
                }
                Node::LineEnd(multiline) => {
                    let ok = pos == self.input.len()
                        || (*multiline && is_line_terminator(self.input[pos]));
                    ok && k(self, pos, caps)
                }
                Node::WordBoundary { negate, extra } => {
                    let before = pos > 0 && is_word(*extra, self.input[pos - 1]);
                    let after = pos < self.input.len() && is_word(*extra, self.input[pos]);
                    ((before != after) != *negate) && k(self, pos, caps)
                }
                Node::Look {
                    ahead,
                    negate,
                    body,
                } => {
                    let saved = caps.clone();
                    let mut inner = caps.clone();
                    let matched = self.node(body, pos, *ahead, &mut inner, &mut |_, _, _| true);
                    if *negate {
                        if matched {
                            return false;
                        }
                        k(self, pos, caps)
                    } else {
                        if !matched {
                            return false;
                        }
                        // Captures from a positive lookaround persist; it never backtracks into.
                        *caps = inner;
                        if k(self, pos, caps) {
                            return true;
                        }
                        *caps = saved;
                        false
                    }
                }
                Node::BackReference { groups, fold } => {
                    let Some((start, end)) = groups.iter().find_map(|&index| caps[index]) else {
                        return k(self, pos, caps);
                    };
                    match self.reference(start, end, pos, forward, *fold) {
                        Some(next) => k(self, next, caps),
                        None => false,
                    }
                }
            }
        }

        /// Where a back reference to `start..end` matched at `pos` ends, if it does.
        fn reference(
            &self,
            start: usize,
            end: usize,
            pos: usize,
            forward: bool,
            fold: Option<fn(u32) -> u32>,
        ) -> Option<usize> {
            let input = self.input;
            let length = end - start;
            let Some(fold) = fold else {
                return if forward {
                    (pos + length <= input.len() && input[start..end] == input[pos..pos + length])
                        .then_some(pos + length)
                } else {
                    (length <= pos && input[start..end] == input[pos - length..pos])
                        .then_some(pos - length)
                };
            };
            // Character by character, canonicalized; backward from the ends in lookbehind.
            let captured = &input[start..end];
            let (mut i, mut at) = if forward { (0, pos) } else { (captured.len(), pos) };
            loop {
                if (forward && i == captured.len()) || (!forward && i == 0) {
                    return Some(at);
                }
                let (expected, width) = read(self.re.unicode, captured, i, forward)?;
                let (actual, used) = self.read(at, forward)?;
                if fold(expected) != fold(actual) {
                    return None;
                }
                if forward {
                    i += width;
                    at += used;
                } else {
                    i -= width;
                    at -= used;
                }
            }
        }

        fn seq(
            &mut self,
            items: &'a [Node],
            pos: usize,
            forward: bool,
            caps: &mut Captures,
            k: &mut Continuation<'_, 'a>,
        ) -> bool {
            // Single characters at the front consume without a continuation of their own.
            let mut items = items;
            let mut pos = pos;
            loop {
                let next = if forward { items.first() } else { items.last() };
                let Some(Node::Set(set)) = next else {
                    break;
                };
                match self.read(pos, forward) {
                    Some((value, width)) if contains(set, value) => {
                        pos = if forward { pos + width } else { pos - width };
                    }
                    _ => return false,
                }
                items = if forward {
                    &items[1..]
                } else {
                    &items[..items.len() - 1]
                };
            }
            // Lookbehind evaluates a sequence right to left.
            let next = if forward { items.first() } else { items.last() };
            let Some(next) = next else {
                return k(self, pos, caps);
            };
            let rest = if forward {
                &items[1..]
            } else {
                &items[..items.len() - 1]
            };
            if rest.is_empty() {
                return self.node(next, pos, forward, caps, k);
            }
            self.node(next, pos, forward, caps, &mut |m, p, caps| m.seq(rest, p, forward, caps, k))
        }

        /// A repeated single character: scan the run once, then back off without recursion.
        #[allow(clippy::too_many_arguments)]
        fn repeat_set(
            &mut self,
            set: &[(u32, u32)],
            min: u32,
            max: u32,
            greedy: bool,
            pos: usize,
            forward: bool,
            caps: &mut Captures,
            k: &mut Continuation<'_, 'a>,
        ) -> bool {
            let (min, max) = (min as usize, if max == UNBOUNDED { usize::MAX } else { max as usize });
            let next = |m: &Self, at: usize| match m.read(at, forward) {
                Some((value, width)) if contains(set, value) => {
                    Some(if forward { at + width } else { at - width })
                }
                _ => None,
            };
            if greedy && !self.re.unicode {
                // Every character is one code unit wide: the run's ends are `pos ± count`.
                let input = self.input;
                let inside = |unit: &u16| contains(set, u32::from(*unit));
                let run = if forward {
                    let window = &input[pos..];
                    let limit = max.min(window.len());
                    window[..limit]
                        .iter()
                        .position(|unit| !inside(unit))
                        .unwrap_or(limit)
                } else {
                    let window = &input[..pos];
                    let limit = max.min(window.len());
                    window[window.len() - limit..]
                        .iter()
                        .rev()
                        .position(|unit| !inside(unit))
                        .unwrap_or(limit)
                };
                if run < min {
                    return false;
                }
                return (min..=run)
                    .rev()
                    .any(|count| k(self, if forward { pos + count } else { pos - count }, caps));
            }
            if greedy {
                let mut ends = vec![pos];
                while ends.len() - 1 < max {
                    match next(self, ends[ends.len() - 1]) {
                        Some(at) => ends.push(at),
                        None => break,
                    }
                }
                if ends.len() - 1 < min {
                    return false;
                }
                (min..ends.len()).rev().any(|count| k(self, ends[count], caps))
            } else {
                let mut at = pos;
                for _ in 0..min {
                    match next(self, at) {
                        Some(end) => at = end,
                        None => return false,
                    }
                }
                let mut count = min;
                loop {
                    if k(self, at, caps) {
                        return true;
                    }
                    if count == max {
                        return false;
                    }
                    match next(self, at) {
                        Some(end) => {
                            at = end;
                            count += 1;
                        }
                        None => return false,
                    }
                }
            }
        }

        #[allow(clippy::too_many_arguments)]
        fn repeat(
            &mut self,
            repeat: &Repeat<'a>,
            min: u32,
            max: u32,
            pos: usize,
            forward: bool,
            caps: &mut Captures,
            k: &mut Continuation<'_, 'a>,
        ) -> bool {
            if max == 0 {
                return k(self, pos, caps);
            }
            // An optional iteration that cannot start here is skipped without trying it.
            if min == 0 && !self.can_start(repeat.body, pos, forward) {
                return k(self, pos, caps);
            }
            if min > 0 {
                return self.iteration(repeat, min, max, pos, forward, caps, k);
            }
            // Order is the point: greedy tries another iteration first, lazy the rest first.
            #[allow(clippy::if_same_then_else)]
            if repeat.greedy {
                self.iteration(repeat, min, max, pos, forward, caps, k) || k(self, pos, caps)
            } else {
                k(self, pos, caps) || self.iteration(repeat, min, max, pos, forward, caps, k)
            }
        }

        /// One more iteration of a repeat: clear the body's captures, match the body, and
        /// continue the repeat with one fewer iteration required and allowed.
        #[allow(clippy::too_many_arguments)]
        fn iteration(
            &mut self,
            repeat: &Repeat<'a>,
            min: u32,
            max: u32,
            pos: usize,
            forward: bool,
            caps: &mut Captures,
            k: &mut Continuation<'_, 'a>,
        ) -> bool {
            let next_min = min.saturating_sub(1);
            let next_max = if max == UNBOUNDED { UNBOUNDED } else { max - 1 };
            let (first, count) = (repeat.first, repeat.count);
            let saved: Vec<_> = caps[first..first + count].to_vec();
            for cap in &mut caps[first..first + count] {
                *cap = None;
            }
            let matched = self.node(repeat.body, pos, forward, caps, &mut |m, end, caps| {
                // An iteration that consumed nothing ends the loop once `min` is met.
                if end == pos && min == 0 {
                    return false;
                }
                m.repeat(repeat, next_min, next_max, end, forward, caps, k)
            });
            if !matched {
                caps[first..first + count].copy_from_slice(&saved);
            }
            matched
        }
    }

    struct Repeat<'a> {
        greedy: bool,
        first: usize,
        count: usize,
        body: &'a Node,
    }

    fn is_line_terminator(unit: u16) -> bool {
        matches!(unit, 0x0A | 0x0D | 0x2028 | 0x2029)
    }

    /// Match exactly at `start`.
    pub fn match_at(re: &Regex, input: &[u16], start: usize) -> Option<Captures> {
        let mut caps: Captures = vec![None; re.groups + 1];
        match_into(re, input, start, &mut caps).then_some(caps)
    }

    /// Match exactly at `start` into `caps`, a buffer reused between attempts.
    fn match_into(re: &Regex, input: &[u16], start: usize, caps: &mut Captures) -> bool {
        caps.fill(None);
        let mut matcher = Matcher { re, input };
        let mut end = None;
        if matcher.node(&re.node, start, true, caps, &mut |_, pos, _| {
            end = Some(pos);
            true
        }) {
            caps[0] = Some((start, end.expect("a successful match records its end")));
            true
        } else {
            false
        }
    }

    /// The characters that can start a match, when no match can be empty: a position whose
    /// character cannot start one is skipped without running the matcher. ASCII characters
    /// are looked up in a bitmap; others in the regex's first character sets.
    pub struct First {
        ascii: u128,
        /// Some first set holds a character beyond ASCII.
        wide: bool,
    }

    impl First {
        /// None when a match can be empty or its first character cannot be known.
        pub fn of(re: &Regex) -> Option<First> {
            let mut first = First {
                ascii: 0,
                wide: false,
            };
            let empty = first_sets(&re.node, &mut |set| {
                for &(low, high) in set {
                    for unit in low..=high.min(127) {
                        first.ascii |= 1 << unit;
                    }
                    first.wide |= high > 127;
                }
            });
            match empty {
                Some(false) => Some(first),
                _ => None,
            }
        }

        /// Whether a match can start at `index`.
        fn admits(&self, re: &Regex, input: &[u16], index: usize) -> bool {
            let Some(&unit) = input.get(index) else {
                return false;
            };
            if unit < 128 {
                return self.ascii & (1 << unit) != 0;
            }
            if !self.wide {
                return false;
            }
            let Some((value, _)) = read(re.unicode, input, index, true) else {
                return false;
            };
            let mut found = false;
            first_sets(&re.node, &mut |set| found |= contains(set, value));
            found
        }

        /// The first position at or after `index` that a search stepping from `index`
        /// visits and where a match can start (`input.len() + 1` when there is none). A
        /// unicode search steps over surrogate pairs, so it never visits the second half of
        /// one it passed.
        fn skip(&self, re: &Regex, input: &[u16], mut index: usize) -> usize {
            loop {
                let next = self.next(re, input, index);
                if re.unicode
                    && next > index
                    && next < input.len()
                    && is_trail(input[next])
                    && is_lead(input[next - 1])
                {
                    index = next + 1;
                    continue;
                }
                return next;
            }
        }

        /// The first position at or after `index` where a match can start (`input.len() + 1`
        /// when there is none).
        fn next(&self, re: &Regex, input: &[u16], mut index: usize) -> usize {
            while index < input.len() {
                let unit = input[index];
                if unit < 128 {
                    if self.ascii & (1 << unit) != 0 {
                        return index;
                    }
                } else if self.wide && self.admits(re, input, index) {
                    return index;
                }
                index += 1;
            }
            input.len() + 1
        }
    }

    /// Calls `found` with the sets holding the first character `node` consumes. Returns
    /// whether `node` can also consume nothing (then what follows it supplies the first
    /// character), or None when the first character cannot be known (a back reference).
    fn first_sets<'n>(node: &'n Node, found: &mut dyn FnMut(&'n [(u32, u32)])) -> Option<bool> {
        match node {
            Node::Set(set) => {
                found(set);
                Some(false)
            }
            Node::Seq(items) => {
                for item in items {
                    if !first_sets(item, found)? {
                        return Some(false);
                    }
                }
                Some(true)
            }
            Node::Alt(items) => {
                let mut empty = false;
                for item in items {
                    empty |= first_sets(item, found)?;
                }
                Some(empty)
            }
            Node::Group(_, body) => first_sets(body, found),
            Node::Repeat { min, max, body, .. } => {
                if *max == 0 {
                    return Some(true);
                }
                Some(first_sets(body, found)? || *min == 0)
            }
            // Assertions consume nothing.
            Node::LineStart(_) | Node::LineEnd(_) | Node::WordBoundary { .. } | Node::Look { .. } => {
                Some(true)
            }
            Node::BackReference { .. } => None,
        }
    }

    /// AdvanceStringIndex: past the code point at `index` in `u` mode, else one code unit.
    fn advance(unicode: bool, input: &[u16], index: usize) -> usize {
        if unicode && index + 1 < input.len() && is_lead(input[index]) && is_trail(input[index + 1]) {
            index + 2
        } else {
            index + 1
        }
    }

    /// The first match at or after `last_index` (only at it when sticky).
    pub fn exec_from(re: &Regex, input: &[u16], last_index: usize) -> Option<Captures> {
        let mut caps: Captures = vec![None; re.groups + 1];
        exec_into(re, First::of(re).as_ref(), input, last_index, &mut caps).then_some(caps)
    }

    /// `exec_from` into `caps`, a buffer reused between searches, with the regex's `First`.
    fn exec_into(
        re: &Regex,
        first: Option<&First>,
        input: &[u16],
        last_index: usize,
        caps: &mut Captures,
    ) -> bool {
        // A single character range or a greedy, unbounded run of it has
        // no captures, alternatives or assertions to backtrack through.
        if !re.unicode && !re.sticky && re.groups == 0 {
            let (node, repeat) = match &re.node {
                Node::Repeat { min: 1, max: UNBOUNDED, greedy: true, body, .. } => (&**body, true),
                node => (node, false),
            };
            if let Node::Set(ranges) = node
                && let &[(low, high)] = ranges.as_ref()
            {
                let Some(rest) = input.get(last_index..) else {
                    return false;
                };
                let matches = |unit: &u16| (low..=high).contains(&u32::from(*unit));
                let Some(skip) = rest.iter().position(matches) else {
                    return false;
                };
                let start = last_index + skip;
                let mut end = start + 1;
                if repeat {
                    while end < input.len() && matches(&input[end]) {
                        end += 1;
                    }
                }
                caps[0] = Some((start, end));
                return true;
            }
        }
        let mut index = last_index;
        while index <= input.len() {
            if let Some(first) = first
                && !re.sticky
            {
                index = first.skip(re, input, index);
                if index > input.len() {
                    return false;
                }
            }
            if first.is_none_or(|first| first.admits(re, input, index))
                && match_into(re, input, index, caps)
            {
                return true;
            }
            if re.sticky {
                return false;
            }
            index = advance(re.unicode, input, index);
        }
        false
    }

    /// ECMAScript ToUint32, for `split`'s limit.
    pub fn limit(value: f64) -> u32 {
        if value.is_finite() {
            value.trunc().rem_euclid(4_294_967_296.0) as u32
        } else {
            0
        }
    }

    /// ECMAScript ToLength, as an index.
    fn to_length(value: f64) -> usize {
        if value.is_nan() || value <= 0.0 {
            0
        } else {
            value.trunc().min(9_007_199_254_740_991.0) as usize
        }
    }

    /// `re.test(input)` / `re.exec(input)` on a regex that starts from index 0.
    pub fn exec(re: &Regex, input: &[u16]) -> Option<Captures> {
        exec_from(re, input, 0)
    }

    pub fn test(re: &Regex, input: &[u16]) -> bool {
        exec(re, input).is_some()
    }

    pub fn capture(input: &[u16], caps: &Captures, index: usize) -> Option<Vec<u16>> {
        caps.get(index)
            .copied()
            .flatten()
            .map(|(start, end)| input[start..end].to_vec())
    }

    /// The capture of a group name: the group of that name that took part, if any.
    fn named(names: &[(String, usize)], caps: &Captures, name: &[u16]) -> Option<(usize, usize)> {
        names
            .iter()
            .filter(|(candidate, _)| candidate.encode_utf16().eq(name.iter().copied()))
            .find_map(|&(_, index)| caps.get(index).copied().flatten())
    }

    /// A match as JavaScript exposes it: captured strings (None when a group did not take
    /// part), the start index, and the group names. The strings are ranges of the searched
    /// string, shared by every match of one search and copied out when read. The array of
    /// every match that `String.prototype.match` returns for a global regex is a `list` of
    /// matched strings, without an index or groups.
    #[derive(Clone)]
    pub struct Match {
        pub index: f64,
        input: Arc<[u16]>,
        /// The whole match and each group's range (each matched string of a list).
        caps: Captures,
        pub names: Arc<[(String, usize)]>,
        pub list: bool,
        /// The regex has the `d` flag: `match.indices` exists.
        indices: bool,
    }

    impl PartialEq for Match {
        fn eq(&self, other: &Self) -> bool {
            (self.index == other.index || (self.index.is_nan() && other.index.is_nan()))
                && self.list == other.list
                && self.names == other.names
                && self.captures() == other.captures()
        }
    }

    impl ::core::fmt::Debug for Match {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.debug_struct("Match")
                .field("index", &self.index)
                .field("captures", &self.captures())
                .field("names", &self.names)
                .finish()
        }
    }

    impl Match {
        /// Capture `index` in place.
        pub fn slice(&self, index: usize) -> Option<&[u16]> {
            let (start, end) = (*self.caps.get(index)?)?;
            Some(&self.input[start..end])
        }

        pub fn get(&self, index: usize) -> Option<Vec<u16>> {
            self.slice(index).map(<[u16]>::to_vec)
        }

        /// Every capture, copied out.
        pub fn captures(&self) -> Vec<Option<Vec<u16>>> {
            (0..self.caps.len()).map(|index| self.get(index)).collect()
        }

        /// The list of matched strings a global `match` returns, as a match.
        pub fn list(items: Vec<Vec<u16>>) -> Self {
            let mut input = Vec::new();
            let mut caps = Vec::with_capacity(items.len());
            for item in items {
                caps.push(Some((input.len(), input.len() + item.len())));
                input.extend(item);
            }
            Self::list_of(Arc::from(input), caps)
        }

        fn list_of(input: Arc<[u16]>, caps: Captures) -> Self {
            Match {
                index: f64::NAN,
                input,
                caps,
                names: Arc::from(Vec::new()),
                list: true,
                indices: false,
            }
        }

        /// `match[index]` for a computed index: an element, or `undefined` for any other
        /// property name (a fraction, a negative index, past the end).
        pub fn at(&self, index: f64) -> Option<Vec<u16>> {
            if index >= 0.0 && index.fract() == 0.0 && index < self.caps.len() as f64 {
                self.get(index as usize)
            } else {
                None
            }
        }

        /// `match.groups` as entries, in the order of the names (`undefined` without named
        /// groups, and for the list of a global match). A group that did not take part has
        /// the value `undefined`.
        pub fn groups(&self) -> Option<Vec<GroupEntry>> {
            if self.list || self.names.is_empty() {
                return None;
            }
            Some(group_entries(&self.names, |index| self.get(index)))
        }

        /// `match.indices`: the match itself, read through `range`, `range_count` and
        /// `group_range`; `undefined` without the d flag.
        pub fn indices(&self) -> Option<&Self> {
            self.indices.then_some(self)
        }

        fn ranges(&self) -> &[Option<(usize, usize)>] {
            &self.caps
        }

        /// `match.indices[index]`: the capture's `[start, end]`, `undefined` when it did not
        /// take part.
        pub fn range(&self, index: f64) -> Option<Vec<f64>> {
            let ranges = self.ranges();
            if index >= 0.0 && index.fract() == 0.0 && index < ranges.len() as f64 {
                ranges[index as usize].map(|(start, end)| ::std::vec![start as f64, end as f64])
            } else {
                None
            }
        }

        /// `match.indices.length`.
        pub fn range_count(&self) -> f64 {
            self.ranges().len() as f64
        }

        /// `match.indices.groups[name]`.
        pub fn group_range(&self, name: &str) -> Option<Vec<f64>> {
            let ranges = self.ranges();
            self.names
                .iter()
                .filter(|(candidate, _)| candidate == name)
                .find_map(|&(_, index)| ranges.get(index).copied().flatten())
                .map(|(start, end)| ::std::vec![start as f64, end as f64])
        }

        pub fn group(&self, name: &str) -> Option<Vec<u16>> {
            self.names
                .iter()
                .filter(|(candidate, _)| candidate == name)
                .find_map(|&(_, index)| self.get(index))
        }

        /// `match.length`: the groups and the whole match.
        pub fn length(&self) -> f64 {
            self.caps.len() as f64
        }

        /// `match.index` of a match that is not the list of a global match.
        pub fn index(&self) -> f64 {
            assert!(!self.list, "the list of a global match has no index");
            self.index
        }

        /// `match.index`: `undefined` for the list of a global match.
        pub fn index_of(&self) -> Option<f64> {
            (!self.list).then_some(self.index)
        }
    }

    /// A named group and its capture (`undefined` when it did not take part).
    pub type GroupEntry = (Vec<u16>, Option<Vec<u16>>);

    /// The entries of a groups object: each name once, in order, with the capture of the
    /// group of that name that took part.
    fn group_entries(
        names: &[(String, usize)],
        capture: impl Fn(usize) -> Option<Vec<u16>>,
    ) -> Vec<GroupEntry> {
        let mut entries: Vec<GroupEntry> = Vec::new();
        for (name, _) in names {
            let key: Vec<u16> = name.encode_utf16().collect();
            if entries.iter().any(|(seen, _)| *seen == key) {
                continue;
            }
            let value = names
                .iter()
                .filter(|(candidate, _)| candidate == name)
                .find_map(|&(_, index)| capture(index));
            entries.push((key, value));
        }
        entries
    }

    fn to_match(re: &Regex, input: &Arc<[u16]>, caps: &Captures) -> Match {
        Match {
            index: caps[0].expect("a match has a range").0 as f64,
            input: input.clone(),
            caps: caps.clone(),
            names: re.names.clone(),
            list: false,
            indices: re.flags.contains('d'),
        }
    }

    /// `re.exec(input)`, or `input.match(re)` without the global flag.
    pub fn exec_match(re: &Regex, input: &[u16]) -> Option<Match> {
        exec(re, input).map(|caps| to_match(re, &Arc::from(input), &caps))
    }

    /// `input.matchAll(re)`, collected.
    pub fn match_all(re: &Regex, input: &[u16]) -> Vec<Match> {
        let mut found = Vec::new();
        let mut shared = None;
        each_from(re, input, 0, |caps| {
            let shared = shared.get_or_insert_with(|| Arc::<[u16]>::from(input));
            found.push(to_match(re, shared, caps));
        });
        found
    }

    pub fn search(re: &Regex, input: &[u16]) -> f64 {
        // `search` always starts at 0 and ignores `global`; a sticky regex matches only at 0.
        match exec(re, input) {
            Some(caps) => caps[0].expect("a match has a range").0 as f64,
            None => -1.0,
        }
    }

    /// Every match of a global regex, as String.prototype.match / matchAll walk them.
    pub fn all(re: &Regex, input: &[u16]) -> Vec<Captures> {
        all_from(re, input, 0)
    }

    fn all_from(re: &Regex, input: &[u16], last_index: usize) -> Vec<Captures> {
        let mut found = Vec::new();
        each_from(re, input, last_index, |caps| found.push(caps.clone()));
        found
    }

    /// Calls `found` with every match of a global regex from `last_index`, in order, from
    /// one reused buffer.
    fn each_from(re: &Regex, input: &[u16], mut last_index: usize, mut found: impl FnMut(&Captures)) {
        let first = First::of(re);
        let mut caps: Captures = vec![None; re.groups + 1];
        while last_index <= input.len() {
            if !exec_into(re, first.as_ref(), input, last_index, &mut caps) {
                break;
            }
            let (start, end) = caps[0].expect("a match has a range");
            last_index = if end == start {
                advance(re.unicode, input, end)
            } else {
                end
            };
            found(&caps);
        }
    }

    /// `input.matchAll(re)` iterated where each match is only read (its captures, `index`
    /// and `length`): the matches are found one at a time and borrow the searched string.
    pub fn matches<'a>(re: &'a Regex, input: &'a [u16]) -> Matches<'a> {
        Matches {
            re,
            input,
            first: First::of(re),
            caps: vec![None; re.groups + 1],
            last_index: Some(0),
        }
    }

    pub struct Matches<'a> {
        re: &'a Regex,
        input: &'a [u16],
        first: Option<First>,
        caps: Captures,
        /// Where the next search starts; None once a search found nothing.
        last_index: Option<usize>,
    }

    impl<'a> Iterator for Matches<'a> {
        type Item = MatchRef<'a>;

        fn next(&mut self) -> Option<MatchRef<'a>> {
            let (re, input) = (self.re, self.input);
            let last_index = self.last_index.filter(|&index| index <= input.len())?;
            if !exec_into(re, self.first.as_ref(), input, last_index, &mut self.caps) {
                self.last_index = None;
                return None;
            }
            let whole = self.caps[0].expect("a match has a range");
            self.last_index = Some(if whole.1 == whole.0 {
                advance(re.unicode, input, whole.1)
            } else {
                whole.1
            });
            Some(MatchRef {
                index: whole.0 as f64,
                input,
                whole,
                groups: self.caps[1..].to_vec(),
                names: &re.names,
            })
        }
    }

    /// A match of `matches`: the same reads as `Match`, over the borrowed searched string.
    pub struct MatchRef<'a> {
        pub index: f64,
        input: &'a [u16],
        // No allocation per match for patterns without capturing groups.
        whole: (usize, usize),
        groups: Captures,
        names: &'a [(String, usize)],
    }

    impl<'a> MatchRef<'a> {
        /// Capture `index` in place.
        pub fn slice(&self, index: usize) -> Option<&'a [u16]> {
            let (start, end) = if index == 0 { self.whole } else { (*self.groups.get(index - 1)?)? };
            Some(&self.input[start..end])
        }

        pub fn get(&self, index: usize) -> Option<Vec<u16>> {
            self.slice(index).map(<[u16]>::to_vec)
        }

        pub fn group(&self, name: &str) -> Option<Vec<u16>> {
            self.names
                .iter()
                .filter(|(candidate, _)| candidate == name)
                .find_map(|&(_, index)| self.get(index))
        }

        /// `match.length`: the groups and the whole match.
        pub fn length(&self) -> f64 {
            (self.groups.len() + 1) as f64
        }

        /// `match.index` (a lazily found match is never the list of a global match).
        pub fn index(&self) -> f64 {
            self.index
        }

        /// `match.index` read through an optional chain.
        pub fn index_of(&self) -> Option<f64> {
            Some(self.index)
        }
    }

    /// The matches `replace` substitutes: every match of a global regex, else the first.
    pub fn found(re: &Regex, input: &[u16]) -> Vec<Captures> {
        if re.global {
            all(re, input)
        } else {
            exec(re, input).into_iter().collect()
        }
    }

    /// `input.match(re)` for a global regex: every matched string, or None when none match.
    pub fn match_global(re: &Regex, input: &[u16]) -> Option<Vec<Vec<u16>>> {
        let mut found = Vec::new();
        each_from(re, input, 0, |caps| {
            found.push(capture(input, caps, 0).expect("a match has a range"));
        });
        if found.is_empty() { None } else { Some(found) }
    }

    /// GetSubstitution: expand `$$`, `$&`, `` $` ``, `$'`, `$n`, `$nn` and `$<name>`.
    fn substitute(
        names: &[(String, usize)],
        input: &[u16],
        caps: &Captures,
        replacement: &[u16],
        output: &mut Vec<u16>,
    ) {
        let (start, end) = caps[0].expect("a match has a range");
        let groups = caps.len() - 1;
        let mut i = 0;
        while i < replacement.len() {
            let unit = replacement[i];
            if unit != u16::from(b'$') || i + 1 >= replacement.len() {
                output.push(unit);
                i += 1;
                continue;
            }
            let next = replacement[i + 1];
            let digit = |unit: u16| {
                (u16::from(b'0')..=u16::from(b'9'))
                    .contains(&unit)
                    .then(|| usize::from(unit - u16::from(b'0')))
            };
            match next {
                0x24 => {
                    output.push(0x24);
                    i += 2;
                }
                0x26 => {
                    output.extend_from_slice(&input[start..end]);
                    i += 2;
                }
                0x60 => {
                    output.extend_from_slice(&input[..start]);
                    i += 2;
                }
                0x27 => {
                    output.extend_from_slice(&input[end.min(input.len())..]);
                    i += 2;
                }
                0x3C if !names.is_empty() => {
                    let close = replacement[i + 2..].iter().position(|&unit| unit == u16::from(b'>'));
                    match close {
                        None => {
                            output.extend_from_slice(&replacement[i..i + 2]);
                            i += 2;
                        }
                        Some(close) => {
                            let name = &replacement[i + 2..i + 2 + close];
                            if let Some((s, e)) = named(names, caps, name) {
                                output.extend_from_slice(&input[s..e]);
                            }
                            i += close + 3;
                        }
                    }
                }
                _ => match digit(next) {
                    Some(first) => {
                        let two = replacement
                            .get(i + 2)
                            .copied()
                            .and_then(digit)
                            .map(|second| first * 10 + second);
                        let (index, width) = match two {
                            Some(index) if (1..=groups).contains(&index) => (index, 3),
                            _ if (1..=groups).contains(&first) => (first, 2),
                            _ => (0, 0),
                        };
                        if width == 0 {
                            output.extend_from_slice(&replacement[i..i + 2]);
                            i += 2;
                        } else {
                            if let Some((s, e)) = caps[index] {
                                output.extend_from_slice(&input[s..e]);
                            }
                            i += width;
                        }
                    }
                    None => {
                        output.push(unit);
                        i += 1;
                    }
                },
            }
        }
    }

    /// The text with each match replaced by `piece(match)`, matches that start before the end
    /// of the previous one skipped.
    fn splice(
        input: &[u16],
        found: &[Captures],
        mut piece: impl FnMut(&Captures, &mut Vec<u16>),
    ) -> Vec<u16> {
        let mut output = Vec::with_capacity(input.len());
        let mut copied = 0;
        for caps in found {
            let (start, end) = caps[0].expect("a match has a range");
            if start >= copied {
                output.extend_from_slice(&input[copied..start]);
                piece(caps, &mut output);
                copied = end;
            }
        }
        output.extend_from_slice(&input[copied.min(input.len())..]);
        output
    }

    /// `input.replace(re, replacement)` (and `replaceAll`, which requires a global regex).
    pub fn replace(re: &Regex, input: &[u16], replacement: &[u16]) -> Vec<u16> {
        // A string substitution never calls user code. It can consume global
        // matches as they are found, reusing one set of capture offsets.
        if re.global {
            let mut output = Vec::with_capacity(input.len());
            let mut copied = 0;
            let literal = !replacement.contains(&u16::from(b'$'));
            each_from(re, input, 0, |caps| {
                let (start, end) = caps[0].expect("a match has a range");
                output.extend_from_slice(&input[copied..start]);
                if literal {
                    output.extend_from_slice(replacement);
                } else {
                    substitute(&re.names, input, caps, replacement, &mut output);
                }
                copied = end;
            });
            output.extend_from_slice(&input[copied..]);
            return output;
        }
        let found = found(re, input);
        splice(input, &found, |caps, output| {
            substitute(&re.names, input, caps, replacement, output);
        })
    }

    /// `input.split(re)` per the specification's SplitMatcher loop: a sticky match at each
    /// position, empty matches at the current split point skipped, captures spliced in.
    pub fn split(re: &Regex, input: &[u16], limit: Option<u32>) -> Vec<Vec<u16>> {
        let limit = limit.unwrap_or(u32::MAX) as usize;
        let mut output: Vec<Vec<u16>> = Vec::new();
        if limit == 0 {
            return output;
        }
        let size = input.len();
        if size == 0 {
            if match_at(re, input, 0).is_none() {
                output.push(Vec::new());
            }
            return output;
        }
        // The specification's splitter is sticky: the prefilter applies at every position.
        let first = First::of(re);
        let mut caps: Captures = vec![None; re.groups + 1];
        let mut p = 0;
        let mut q = p;
        while q < size {
            if let Some(first) = &first {
                q = first.skip(re, input, q);
                if q >= size {
                    break;
                }
            }
            if !first.as_ref().is_none_or(|first| first.admits(re, input, q))
                || !match_into(re, input, q, &mut caps)
            {
                q = advance(re.unicode, input, q);
                continue;
            }
            let e = caps[0].expect("a match has a range").1.min(size);
            if e == p {
                q = advance(re.unicode, input, q);
                continue;
            }
            output.push(input[p..q].to_vec());
            if output.len() == limit {
                return output;
            }
            p = e;
            for index in 1..caps.len() {
                output.push(capture(input, &caps, index).unwrap_or_else(|| {
                    panic!("unsupported: split would put undefined (a group that did not take part) into the array")
                }));
                if output.len() == limit {
                    return output;
                }
            }
            q = p;
        }
        output.push(input[p..size].to_vec());
        output
    }

    /// A JavaScript error a regular expression operation throws: its name and message.
    #[derive(Clone, Debug)]
    pub struct Thrown {
        pub name: &'static str,
        pub message: Vec<u16>,
    }

    impl Thrown {
        pub fn new(name: &'static str, message: &str) -> Self {
            Self {
                name,
                message: message.encode_utf16().collect(),
            }
        }
    }

    /// The value, or a panic with the uncaught error (in a module without `try`).
    pub fn or_panic<T>(result: Result<T, Thrown>) -> T {
        match result {
            Ok(value) => value,
            Err(error) => panic!(
                "Uncaught {}: {}",
                error.name,
                String::from_utf16_lossy(&error.message)
            ),
        }
    }

    enum Program {
        Static(&'static Regex),
        Shared(Arc<Regex>),
    }

    struct Object {
        program: Program,
        last_index: Mutex<f64>,
        /// The program's start-position prefilter, computed on first use.
        first: ::std::sync::OnceLock<Option<First>>,
    }

    /// A JavaScript `RegExp` object: a shared handle compared by identity, with a program
    /// and a mutable `lastIndex`.
    #[derive(Clone)]
    pub struct RegExp(Arc<Object>);

    impl PartialEq for RegExp {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl Eq for RegExp {}

    impl ::core::fmt::Debug for RegExp {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str(&String::from_utf16_lossy(&self.to_text()))
        }
    }

    /// A match the replacement function of `replace` receives: JavaScript passes the match,
    /// each capture, the offset and the whole string, and the function declares the leading
    /// ones it uses. Positions past the match are checked against the regex's group count.
    pub struct Found<'a> {
        pub input: &'a [u16],
        pub caps: &'a Captures,
        pub names: &'a [(String, usize)],
    }

    impl Found<'_> {
        /// The string argument at `position`: the match, a capture that took part, or the
        /// whole string.
        pub fn text(&self, position: usize) -> Vec<u16> {
            let groups = self.caps.len() - 1;
            if position == groups + 2 {
                return self.input.to_vec();
            }
            match self.optional(position) {
                Some(text) => text,
                None => panic!(
                    "unsupported: argument {position} of the replacement function is undefined or not a string"
                ),
            }
        }

        /// A capture argument that may be undefined.
        pub fn optional(&self, position: usize) -> Option<Vec<u16>> {
            assert!(
                position < self.caps.len(),
                "unsupported: argument {position} of the replacement function is not a capture"
            );
            capture(self.input, self.caps, position)
        }

        /// The named groups argument, after the whole string (only with named groups): a
        /// group that did not take part has the value `undefined`.
        pub fn groups(&self, position: usize) -> Vec<GroupEntry> {
            assert!(
                position == self.caps.len() + 2 && !self.names.is_empty(),
                "unsupported: argument {position} of the replacement function is not the named groups"
            );
            group_entries(self.names, |index| capture(self.input, self.caps, index))
        }

        /// The named groups argument where every named group takes part in every match.
        pub fn defined_groups(&self, position: usize) -> Vec<(Vec<u16>, Vec<u16>)> {
            self.groups(position)
                .into_iter()
                .map(|(key, value)| (key, value.expect("every named group takes part")))
                .collect()
        }

        /// The offset argument.
        pub fn number(&self, position: usize) -> f64 {
            assert!(
                position == self.caps.len(),
                "unsupported: argument {position} of the replacement function is not the offset"
            );
            self.caps[0].expect("a match has a range").0 as f64
        }
    }

    impl RegExp {
        /// A new object for a literal's program.
        pub fn literal(program: &'static Regex) -> Self {
            Self::with(Program::Static(program))
        }

        /// A new object for a program compiled at run time.
        pub fn compiled(program: Regex) -> Self {
            Self::with(Program::Shared(Arc::new(program)))
        }

        fn with(program: Program) -> Self {
            Self(Arc::new(Object {
                program,
                last_index: Mutex::new(0.0),
                first: ::std::sync::OnceLock::new(),
            }))
        }

        /// `new RegExp(re)`: a new object with the same program, `lastIndex` 0.
        pub fn copy(&self) -> Self {
            Self::with(match &self.0.program {
                Program::Static(program) => Program::Static(program),
                Program::Shared(program) => Program::Shared(program.clone()),
            })
        }

        pub fn regex(&self) -> &Regex {
            match &self.0.program {
                Program::Static(program) => program,
                Program::Shared(program) => program,
            }
        }

        pub fn last_index(&self) -> f64 {
            *self.0.last_index.lock().unwrap_or_else(PoisonError::into_inner)
        }

        /// `re.lastIndex = value`; the value assigned.
        pub fn set_last_index(&self, value: f64) -> f64 {
            *self.0.last_index.lock().unwrap_or_else(PoisonError::into_inner) = value;
            value
        }

        pub fn source(&self) -> Vec<u16> {
            self.regex().source.to_vec()
        }

        pub fn flags(&self) -> Vec<u16> {
            self.regex().flags.encode_utf16().collect()
        }

        /// Whether the flags include `flag` (`re.global`, `re.ignoreCase`, ...).
        pub fn has(&self, flag: char) -> bool {
            self.regex().flags.contains(flag)
        }

        /// `re.toString()`: `/source/flags`.
        pub fn to_text(&self) -> Vec<u16> {
            let regex = self.regex();
            let mut text = vec![u16::from(b'/')];
            text.extend_from_slice(&regex.source);
            text.push(u16::from(b'/'));
            text.extend(regex.flags.encode_utf16());
            text
        }

        fn first(&self) -> Option<&First> {
            self.0.first.get_or_init(|| First::of(self.regex())).as_ref()
        }

        /// The first match at or after `last_index` (only at it when sticky).
        fn exec_from(&self, input: &[u16], last_index: usize) -> Option<Captures> {
            let re = self.regex();
            let mut caps: Captures = vec![None; re.groups + 1];
            exec_into(re, self.first(), input, last_index, &mut caps).then_some(caps)
        }

        /// RegExpBuiltinExec: the match at or after `lastIndex` (only at it when sticky) for
        /// a global or sticky regex, which then moves `lastIndex` past it (or to 0).
        fn builtin_exec(&self, input: &[u16]) -> Option<Captures> {
            let re = self.regex();
            if !re.global && !re.sticky {
                return self.exec_from(input, 0);
            }
            let mut last = to_length(self.last_index());
            if last > input.len() {
                self.set_last_index(0.0);
                return None;
            }
            // V8 starts a `u` regex inside a surrogate pair at the pair.
            if re.unicode && last > 0 && last < input.len() && is_lead(input[last - 1]) && is_trail(input[last]) {
                last -= 1;
            }
            match self.exec_from(input, last) {
                Some(caps) => {
                    self.set_last_index(caps[0].expect("a match has a range").1 as f64);
                    Some(caps)
                }
                None => {
                    self.set_last_index(0.0);
                    None
                }
            }
        }

        /// `re.exec(input)`.
        pub fn exec(&self, input: &[u16]) -> Option<Match> {
            let caps = self.builtin_exec(input)?;
            Some(to_match(self.regex(), &Arc::from(input), &caps))
        }

        /// `re.test(input)`.
        pub fn test(&self, input: &[u16]) -> bool {
            self.builtin_exec(input).is_some()
        }

        /// The matches of a global regex from `lastIndex` 0 (@@match and @@replace), which
        /// leave `lastIndex` at 0.
        fn every(&self, input: &[u16]) -> Vec<Captures> {
            let unicode = self.regex().unicode;
            self.set_last_index(0.0);
            let mut found = Vec::new();
            while let Some(caps) = self.builtin_exec(input) {
                let (start, end) = caps[0].expect("a match has a range");
                if start == end {
                    let this = to_length(self.last_index());
                    self.set_last_index(advance(unicode, input, this) as f64);
                }
                found.push(caps);
            }
            found
        }

        /// `input.match(re)`: the first match, or for a global regex the list of every
        /// matched string; None when nothing matches.
        pub fn match_(&self, input: &[u16]) -> Option<Match> {
            if !self.has('g') {
                return self.exec(input);
            }
            let found = self.every(input);
            if found.is_empty() {
                return None;
            }
            Some(Match::list_of(Arc::from(input), found.iter().map(|caps| caps[0]).collect()))
        }

        /// `input.matchAll(re)`, collected: the matches of a copy of the regex that starts
        /// at this one's `lastIndex`.
        pub fn match_all(&self, input: &[u16]) -> Result<Vec<Match>, Thrown> {
            if !self.has('g') {
                return Err(Thrown::new(
                    "TypeError",
                    "String.prototype.matchAll called with a non-global RegExp argument",
                ));
            }
            let matcher = self.copy();
            matcher.set_last_index(to_length(self.last_index()) as f64);
            let unicode = self.regex().unicode;
            let shared: Arc<[u16]> = Arc::from(input);
            let mut found = Vec::new();
            while let Some(caps) = matcher.builtin_exec(input) {
                let (start, end) = caps[0].expect("a match has a range");
                if start == end {
                    let this = to_length(matcher.last_index());
                    matcher.set_last_index(advance(unicode, input, this) as f64);
                }
                found.push(to_match(self.regex(), &shared, &caps));
            }
            Ok(found)
        }

        /// `input.search(re)`: from 0, `lastIndex` left as it was.
        pub fn search(&self, input: &[u16]) -> f64 {
            let same = |a: f64, b: f64| a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan());
            let previous = self.last_index();
            if !same(previous, 0.0) {
                self.set_last_index(0.0);
            }
            let found = self.builtin_exec(input);
            if !same(self.last_index(), previous) {
                self.set_last_index(previous);
            }
            match found {
                Some(caps) => caps[0].expect("a match has a range").0 as f64,
                None => -1.0,
            }
        }

        /// The matches @@replace substitutes.
        fn replaced(&self, input: &[u16], all: bool) -> Result<Vec<Captures>, Thrown> {
            let global = self.has('g');
            if all && !global {
                return Err(Thrown::new(
                    "TypeError",
                    "String.prototype.replaceAll called with a non-global RegExp argument",
                ));
            }
            Ok(if global {
                self.every(input)
            } else {
                self.builtin_exec(input).into_iter().collect()
            })
        }

        /// `input.replace(re, replacement)`, or `replaceAll` when `all`.
        pub fn replace(&self, input: &[u16], replacement: &[u16], all: bool) -> Result<Vec<u16>, Thrown> {
            let found = self.replaced(input, all)?;
            let names = &self.regex().names;
            Ok(splice(input, &found, |caps, output| {
                substitute(names, input, caps, replacement, output);
            }))
        }

        /// `input.replace(re, fn)`: every match is found first, then the function is called
        /// for each one in order.
        pub fn replace_with(
            &self,
            input: &[u16],
            all: bool,
            replace: &mut dyn FnMut(&Found<'_>) -> Vec<u16>,
        ) -> Result<Vec<u16>, Thrown> {
            let Ok(output) = self.replace_with_try(input, all, &mut |found| {
                Ok::<_, ::core::convert::Infallible>(replace(found))
            })?;
            Ok(output)
        }

        /// `replace_with` with a replacement function that can throw: its error, from the
        /// first call that fails, is the inner `Err` (the matches are all found first).
        pub fn replace_with_try<E>(
            &self,
            input: &[u16],
            all: bool,
            replace: &mut dyn FnMut(&Found<'_>) -> Result<Vec<u16>, E>,
        ) -> Result<Result<Vec<u16>, E>, Thrown> {
            let found = self.replaced(input, all)?;
            let names = &self.regex().names;
            let mut pieces: Vec<Vec<u16>> = Vec::with_capacity(found.len());
            for caps in &found {
                match replace(&Found { input, caps, names }) {
                    Ok(piece) => pieces.push(piece),
                    Err(error) => return Ok(Err(error)),
                }
            }
            let mut pieces = pieces.into_iter();
            Ok(Ok(splice(input, &found, |_, output| {
                output.extend(pieces.next().expect("one piece per match"));
            })))
        }

        /// `input.split(re, limit)`, with a sticky copy of the regex.
        pub fn split(&self, input: &[u16], limit: Option<u32>) -> Vec<Vec<u16>> {
            split(self.regex(), input, limit)
        }
    }

    // String methods with a `RegExp` argument, taking their operands in JavaScript's order of
    // evaluation (the string first).

    /// `input.match(re)`.
    pub fn string_match(input: &[u16], re: &RegExp) -> Option<Match> {
        re.match_(input)
    }

    /// `input.matchAll(re)`, collected.
    pub fn string_match_all(input: &[u16], re: &RegExp) -> Result<Vec<Match>, Thrown> {
        re.match_all(input)
    }

    /// `input.search(re)`.
    pub fn string_search(input: &[u16], re: &RegExp) -> f64 {
        re.search(input)
    }

    /// `input.replace(re, replacement)`.
    pub fn string_replace(input: &[u16], re: &RegExp, replacement: &[u16]) -> Vec<u16> {
        or_panic(re.replace(input, replacement, false))
    }

    /// `input.replaceAll(re, replacement)`: a TypeError unless `re` is global.
    pub fn string_replace_all(input: &[u16], re: &RegExp, replacement: &[u16]) -> Result<Vec<u16>, Thrown> {
        re.replace(input, replacement, true)
    }

    /// `input.replace(re, fn)`, or `replaceAll` when `all` (a TypeError unless `re` is
    /// global).
    pub fn string_replace_with(
        input: &[u16],
        re: &RegExp,
        all: bool,
        replace: &mut dyn FnMut(&Found<'_>) -> Vec<u16>,
    ) -> Result<Vec<u16>, Thrown> {
        re.replace_with(input, all, replace)
    }

    /// `input.replace(re, fn)` or `replaceAll` with a function that can throw.
    pub fn string_replace_with_try<E>(
        input: &[u16],
        re: &RegExp,
        all: bool,
        replace: &mut dyn FnMut(&Found<'_>) -> Result<Vec<u16>, E>,
    ) -> Result<Result<Vec<u16>, E>, Thrown> {
        re.replace_with_try(input, all, replace)
    }

    /// `input.split(re, limit)`.
    pub fn string_split(input: &[u16], re: &RegExp, limit: Option<u32>) -> Vec<Vec<u16>> {
        re.split(input, limit)
    }
}
