#[allow(dead_code)]
pub mod __tsr_regex {
    //! ECMAScript regular expressions over UTF-16 code units.
    //!
    //! The compiler hands over a parsed program in which every single-character atom (literal,
    //! class, escape, `.`, `\p{..}`) is already an exact set of code points, case-insensitive
    //! closure included, so matching needs no Unicode tables. Matching follows the
    //! specification's backtracking semantics: leftmost alternative first, greedy or lazy
    //! repetition, captures reset on every iteration, empty iterations rejected once the
    //! minimum is reached, and lookbehind matched right to left.

    use ::std::vec::Vec;

    pub enum Node {
        /// One character (a code unit, or a code point in `u` mode) in a sorted range set.
        Set(&'static [(u32, u32)]),
        Seq(&'static [Node]),
        Alt(&'static [Node]),
        /// A capturing group (index >= 1).
        Group(usize, &'static Node),
        Repeat {
            min: u32,
            max: u32,
            greedy: bool,
            /// Captures inside the body, reset before every iteration: `first..first + count`.
            first: usize,
            count: usize,
            body: &'static Node,
        },
        LineStart,
        LineEnd,
        WordBoundary(bool),
        Look {
            ahead: bool,
            negate: bool,
            body: &'static Node,
        },
        BackReference(usize),
    }

    pub struct Regex {
        pub global: bool,
        pub sticky: bool,
        pub unicode: bool,
        pub multiline: bool,
        /// `u` and `i` together: `\b` also treats U+017F and U+212A as word characters,
        /// because they canonicalize to `s` and `k`.
        pub extra_word: bool,
        /// Case-insensitive back references compare canonicalized characters; the compiler
        /// rejects that combination, so here they compare exactly.
        pub groups: usize,
        pub names: &'static [(&'static str, usize)],
        pub node: Node,
    }

    /// Capture `i` as a code-unit range; index 0 is the whole match.
    pub type Captures = Vec<Option<(usize, usize)>>;

    const UNBOUNDED: u32 = u32::MAX;

    struct Matcher<'a> {
        re: &'static Regex,
        input: &'a [u16],
    }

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

    fn is_word(re: &Regex, unit: u16) -> bool {
        matches!(unit, 0x30..=0x39 | 0x41..=0x5A | 0x5F | 0x61..=0x7A)
            || (re.extra_word && matches!(unit, 0x017F | 0x212A))
    }

    impl<'a> Matcher<'a> {
        /// The character after `pos` (forward) or before it (backward), with its width.
        fn read(&self, pos: usize, forward: bool) -> Option<(u32, usize)> {
            let input = self.input;
            if forward {
                let unit = *input.get(pos)?;
                if self.re.unicode
                    && (0xD800..0xDC00).contains(&unit)
                    && let Some(&low) = input.get(pos + 1)
                    && (0xDC00..0xE000).contains(&low)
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
                if self.re.unicode
                    && (0xDC00..0xE000).contains(&unit)
                    && pos >= 2
                    && (0xD800..0xDC00).contains(&input[pos - 2])
                {
                    let high = input[pos - 2];
                    let point = 0x10000 + ((u32::from(high) - 0xD800) << 10) + (u32::from(unit) - 0xDC00);
                    return Some((point, 2));
                }
                Some((u32::from(unit), 1))
            }
        }

        /// False when `node` certainly fails at `pos`: it must consume a first character
        /// that is not there.
        fn can_start(&self, node: &'static Node, pos: usize, forward: bool) -> bool {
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
            node: &'static Node,
            pos: usize,
            forward: bool,
            caps: &mut Captures,
            k: &mut dyn FnMut(&mut Self, usize, &mut Captures) -> bool,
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
                    for item in items.iter() {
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
                        && let Node::Set(set) = body
                    {
                        return self.repeat_set(set, *min, *max, *greedy, pos, forward, caps, k);
                    }
                    self.repeat(node, *min, *max, *greedy, *first, *count, body, pos, forward, caps, k)
                }
                Node::LineStart => {
                    let ok = pos == 0
                        || (self.re.multiline && is_line_terminator(self.input[pos - 1]));
                    ok && k(self, pos, caps)
                }
                Node::LineEnd => {
                    let ok = pos == self.input.len()
                        || (self.re.multiline && is_line_terminator(self.input[pos]));
                    ok && k(self, pos, caps)
                }
                Node::WordBoundary(negate) => {
                    let before = pos > 0 && is_word(self.re, self.input[pos - 1]);
                    let after = pos < self.input.len() && is_word(self.re, self.input[pos]);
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
                Node::BackReference(index) => {
                    let Some((start, end)) = caps[*index] else {
                        return k(self, pos, caps);
                    };
                    let length = end - start;
                    let input = self.input;
                    if forward {
                        if pos + length > input.len() || input[start..end] != input[pos..pos + length] {
                            return false;
                        }
                        k(self, pos + length, caps)
                    } else {
                        if length > pos || input[start..end] != input[pos - length..pos] {
                            return false;
                        }
                        k(self, pos - length, caps)
                    }
                }
            }
        }

        fn seq(
            &mut self,
            items: &'static [Node],
            pos: usize,
            forward: bool,
            caps: &mut Captures,
            k: &mut dyn FnMut(&mut Self, usize, &mut Captures) -> bool,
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
            self.node(next, pos, forward, caps, &mut |m, p, caps| m.seq(rest, p, forward, caps, k))
        }

        /// A repeated single character: scan the run once, then back off without recursion.
        #[allow(clippy::too_many_arguments)]
        fn repeat_set(
            &mut self,
            set: &'static [(u32, u32)],
            min: u32,
            max: u32,
            greedy: bool,
            pos: usize,
            forward: bool,
            caps: &mut Captures,
            k: &mut dyn FnMut(&mut Self, usize, &mut Captures) -> bool,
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
                let mut run = 0;
                while run < max && next(self, if forward { pos + run } else { pos - run }).is_some() {
                    run += 1;
                }
                if run < min {
                    return false;
                }
                return (min..=run).rev().any(|count| k(self, if forward { pos + count } else { pos - count }, caps));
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
            node: &'static Node,
            min: u32,
            max: u32,
            greedy: bool,
            first: usize,
            count: usize,
            body: &'static Node,
            pos: usize,
            forward: bool,
            caps: &mut Captures,
            k: &mut dyn FnMut(&mut Self, usize, &mut Captures) -> bool,
        ) -> bool {
            if max == 0 {
                return k(self, pos, caps);
            }
            // An optional iteration that cannot start here is skipped without trying it.
            if min == 0 && !self.can_start(body, pos, forward) {
                return k(self, pos, caps);
            }
            if min > 0 {
                return self.iteration(node, min, max, greedy, first, count, body, pos, forward, caps, k);
            }
            // Order is the point: greedy tries another iteration first, lazy the rest first.
            #[allow(clippy::if_same_then_else)]
            if greedy {
                self.iteration(node, min, max, greedy, first, count, body, pos, forward, caps, k)
                    || k(self, pos, caps)
            } else {
                k(self, pos, caps)
                    || self.iteration(node, min, max, greedy, first, count, body, pos, forward, caps, k)
            }
        }

        /// One more iteration of a repeat: clear the body's captures, match the body, and
        /// continue the repeat with one fewer iteration required and allowed.
        #[allow(clippy::too_many_arguments)]
        fn iteration(
            &mut self,
            node: &'static Node,
            min: u32,
            max: u32,
            greedy: bool,
            first: usize,
            count: usize,
            body: &'static Node,
            pos: usize,
            forward: bool,
            caps: &mut Captures,
            k: &mut dyn FnMut(&mut Self, usize, &mut Captures) -> bool,
        ) -> bool {
            let next_min = min.saturating_sub(1);
            let next_max = if max == UNBOUNDED { UNBOUNDED } else { max - 1 };
            let saved: Vec<_> = caps[first..first + count].to_vec();
            for cap in &mut caps[first..first + count] {
                *cap = None;
            }
            let matched = self.node(body, pos, forward, caps, &mut |m, end, caps| {
                // An iteration that consumed nothing ends the loop once `min` is met.
                if end == pos && min == 0 {
                    return false;
                }
                m.repeat(node, next_min, next_max, greedy, first, count, body, end, forward, caps, k)
            });
            if !matched {
                caps[first..first + count].copy_from_slice(&saved);
            }
            matched
        }
    }

    fn is_line_terminator(unit: u16) -> bool {
        matches!(unit, 0x0A | 0x0D | 0x2028 | 0x2029)
    }

    /// Match exactly at `start`.
    fn match_at(re: &'static Regex, input: &[u16], start: usize) -> Option<Captures> {
        let mut caps: Captures = vec![None; re.groups + 1];
        match_into(re, input, start, &mut caps).then_some(caps)
    }

    /// Match exactly at `start` into `caps`, a buffer reused between attempts.
    fn match_into(re: &'static Regex, input: &[u16], start: usize, caps: &mut Captures) -> bool {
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

    /// The character sets the first character of every match belongs to, when no match can
    /// be empty: a position whose character is in none of them cannot start a match, so a
    /// search skips it without running the matcher.
    struct First {
        sets: Vec<&'static [(u32, u32)]>,
    }

    impl First {
        /// None when a match can be empty or its first character cannot be known.
        fn of(re: &'static Regex) -> Option<First> {
            let mut sets = Vec::new();
            match first_sets(&re.node, &mut sets) {
                Some(false) => Some(First { sets }),
                _ => None,
            }
        }

        /// Whether a match can start at `index`.
        fn admits(&self, re: &'static Regex, input: &[u16], index: usize) -> bool {
            let matcher = Matcher { re, input };
            match matcher.read(index, true) {
                Some((value, _)) => self.sets.iter().any(|set| contains(set, value)),
                None => false,
            }
        }
    }

    /// Adds to `sets` the sets holding the first character `node` consumes. Returns whether
    /// `node` can also consume nothing (then what follows it supplies the first character), or
    /// None when the first character cannot be known (a back reference).
    fn first_sets(node: &'static Node, sets: &mut Vec<&'static [(u32, u32)]>) -> Option<bool> {
        match node {
            Node::Set(set) => {
                sets.push(set);
                Some(false)
            }
            Node::Seq(items) => {
                for item in items.iter() {
                    if !first_sets(item, sets)? {
                        return Some(false);
                    }
                }
                Some(true)
            }
            Node::Alt(items) => {
                let mut empty = false;
                for item in items.iter() {
                    empty |= first_sets(item, sets)?;
                }
                Some(empty)
            }
            Node::Group(_, body) => first_sets(body, sets),
            Node::Repeat { min, max, body, .. } => {
                if *max == 0 {
                    return Some(true);
                }
                Some(first_sets(body, sets)? || *min == 0)
            }
            // Assertions consume nothing.
            Node::LineStart | Node::LineEnd | Node::WordBoundary(_) | Node::Look { .. } => Some(true),
            Node::BackReference(_) => None,
        }
    }

    fn advance(re: &'static Regex, input: &[u16], index: usize) -> usize {
        if re.unicode
            && index + 1 < input.len()
            && (0xD800..0xDC00).contains(&input[index])
            && (0xDC00..0xE000).contains(&input[index + 1])
        {
            index + 2
        } else {
            index + 1
        }
    }

    /// RegExpBuiltinExec from `last_index`: the first match at or after it (only at it when
    /// sticky).
    pub fn exec_from(re: &'static Regex, input: &[u16], last_index: usize) -> Option<Captures> {
        exec_with(re, First::of(re).as_ref(), input, last_index)
    }

    fn exec_with(re: &'static Regex, first: Option<&First>, input: &[u16], last_index: usize) -> Option<Captures> {
        let mut caps: Captures = vec![None; re.groups + 1];
        exec_into(re, first, input, last_index, &mut caps).then_some(caps)
    }

    /// `exec_with` into `caps`, a buffer reused between searches.
    fn exec_into(re: &'static Regex, first: Option<&First>, input: &[u16], last_index: usize, caps: &mut Captures) -> bool {
        let mut index = last_index;
        while index <= input.len() {
            if first.is_none_or(|first| first.admits(re, input, index)) && match_into(re, input, index, caps) {
                return true;
            }
            if re.sticky {
                return false;
            }
            index = advance(re, input, index);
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

    /// `re.test(input)` / `re.exec(input)` on a regex that starts from index 0.
    pub fn exec(re: &'static Regex, input: &[u16]) -> Option<Captures> {
        exec_from(re, input, 0)
    }

    pub fn test(re: &'static Regex, input: &[u16]) -> bool {
        exec(re, input).is_some()
    }

    pub fn capture(input: &[u16], caps: &Captures, index: usize) -> Option<Vec<u16>> {
        caps.get(index)
            .copied()
            .flatten()
            .map(|(start, end)| input[start..end].to_vec())
    }

    /// A match as JavaScript exposes it: the captured strings (None when a group did not take
    /// part), the start index, and the group names. The strings are ranges of the searched
    /// string, shared by every match of one search and copied out when read.
    #[derive(Clone)]
    pub struct Match {
        pub index: f64,
        input: ::std::sync::Arc<[u16]>,
        whole: (usize, usize),
        groups: Vec<Option<(usize, usize)>>,
        pub names: &'static [(&'static str, usize)],
    }

    impl Match {
        pub fn get(&self, index: usize) -> Option<Vec<u16>> {
            let (start, end) = match index {
                0 => self.whole,
                _ => (*self.groups.get(index - 1)?)?,
            };
            Some(self.input[start..end].to_vec())
        }

        pub fn group(&self, name: &str) -> Option<Vec<u16>> {
            let &(_, index) = self.names.iter().find(|(candidate, _)| *candidate == name)?;
            self.get(index)
        }

        /// `match.length`: the groups and the whole match.
        pub fn length(&self) -> f64 {
            (self.groups.len() + 1) as f64
        }

        fn captures(&self) -> Vec<Option<Vec<u16>>> {
            (0..=self.groups.len()).map(|index| self.get(index)).collect()
        }
    }

    impl PartialEq for Match {
        fn eq(&self, other: &Self) -> bool {
            self.index == other.index && self.names == other.names && self.captures() == other.captures()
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

    fn to_match(re: &'static Regex, input: &::std::sync::Arc<[u16]>, caps: &Captures) -> Match {
        let whole = caps[0].expect("a match has a range");
        Match {
            index: whole.0 as f64,
            input: input.clone(),
            whole,
            groups: caps[1..].to_vec(),
            names: re.names,
        }
    }

    /// `re.exec(input)`, or `input.match(re)` without the global flag.
    pub fn exec_match(re: &'static Regex, input: &[u16]) -> Option<Match> {
        exec(re, input).map(|caps| to_match(re, &::std::sync::Arc::from(input), &caps))
    }

    /// `input.matchAll(re)`, collected.
    pub fn match_all(re: &'static Regex, input: &[u16]) -> Vec<Match> {
        let mut found = Vec::new();
        let mut shared = None;
        each(re, input, |caps| {
            let shared = shared.get_or_insert_with(|| ::std::sync::Arc::<[u16]>::from(input));
            found.push(to_match(re, shared, caps));
        });
        found
    }

    pub fn search(re: &'static Regex, input: &[u16]) -> f64 {
        // `search` always starts at 0 and ignores `global`; a sticky regex matches only at 0.
        match exec(re, input) {
            Some(caps) => caps[0].expect("a match has a range").0 as f64,
            None => -1.0,
        }
    }

    /// Every match of a global regex, as String.prototype.match / matchAll walk them.
    pub fn all(re: &'static Regex, input: &[u16]) -> Vec<Captures> {
        let mut found = Vec::new();
        each(re, input, |caps| found.push(caps.clone()));
        found
    }

    /// Calls `found` with every match of a global regex, in order, from one reused buffer.
    fn each(re: &'static Regex, input: &[u16], mut found: impl FnMut(&Captures)) {
        let first = First::of(re);
        let mut caps: Captures = vec![None; re.groups + 1];
        let mut last_index = 0;
        while last_index <= input.len() {
            if !exec_into(re, first.as_ref(), input, last_index, &mut caps) {
                break;
            }
            let (start, end) = caps[0].expect("a match has a range");
            last_index = if end == start {
                advance(re, input, end)
            } else {
                end
            };
            found(&caps);
        }
    }

    /// The matches `replace` substitutes: every match of a global regex, else the first.
    pub fn found(re: &'static Regex, input: &[u16]) -> Vec<Captures> {
        if re.global {
            all(re, input)
        } else {
            exec(re, input).into_iter().collect()
        }
    }

    /// `input.match(re)` for a global regex: every matched string, or None when none match.
    pub fn match_global(re: &'static Regex, input: &[u16]) -> Option<Vec<Vec<u16>>> {
        let found: Vec<Vec<u16>> = all(re, input)
            .iter()
            .map(|caps| capture(input, caps, 0).expect("a match has a range"))
            .collect();
        if found.is_empty() { None } else { Some(found) }
    }

    /// GetSubstitution: expand `$$`, `$&`, `` $` ``, `$'`, `$n`, `$nn` and `$<name>`.
    fn substitute(re: &'static Regex, input: &[u16], caps: &Captures, replacement: &[u16], output: &mut Vec<u16>) {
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
            let digit = |unit: u16| (u16::from(b'0')..=u16::from(b'9')).contains(&unit).then(|| usize::from(unit - u16::from(b'0')));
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
                    output.extend_from_slice(&input[end..]);
                    i += 2;
                }
                0x3C if !re.names.is_empty() => {
                    let close = replacement[i + 2..].iter().position(|&unit| unit == u16::from(b'>'));
                    match close {
                        None => {
                            output.extend_from_slice(&replacement[i..i + 2]);
                            i += 2;
                        }
                        Some(close) => {
                            let name = &replacement[i + 2..i + 2 + close];
                            let named = re.names.iter().find(|(candidate, _)| {
                                candidate.encode_utf16().eq(name.iter().copied())
                            });
                            if let Some(&(_, index)) = named
                                && let Some((s, e)) = caps[index]
                            {
                                output.extend_from_slice(&input[s..e]);
                            }
                            i += close + 3;
                        }
                    }
                }
                _ => match digit(next) {
                    Some(first) => {
                        let two = replacement.get(i + 2).copied().and_then(digit).map(|second| first * 10 + second);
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

    /// `input.replace(re, replacement)` (and `replaceAll`, which requires a global regex).
    pub fn replace(re: &'static Regex, input: &[u16], replacement: &[u16]) -> Vec<u16> {
        let found = if re.global {
            all(re, input)
        } else {
            exec(re, input).into_iter().collect()
        };
        let mut output = Vec::with_capacity(input.len());
        let mut copied = 0;
        for caps in &found {
            let (start, end) = caps[0].expect("a match has a range");
            if start >= copied {
                output.extend_from_slice(&input[copied..start]);
                substitute(re, input, caps, replacement, &mut output);
                copied = end;
            }
        }
        output.extend_from_slice(&input[copied.min(input.len())..]);
        output
    }

    /// `input.split(re)` per the specification's SplitMatcher loop: a sticky match at each
    /// position, empty matches at the current split point skipped, captures spliced in.
    pub fn split(re: &'static Regex, input: &[u16], limit: Option<u32>) -> Vec<Vec<u16>> {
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
        let first = First::of(re);
        let mut caps: Captures = vec![None; re.groups + 1];
        let mut p = 0;
        let mut q = p;
        while q < size {
            if !first.as_ref().is_none_or(|first| first.admits(re, input, q)) || !match_into(re, input, q, &mut caps) {
                q = advance(re, input, q);
                continue;
            }
            let e = caps[0].expect("a match has a range").1.min(size);
            if e == p {
                q = advance(re, input, q);
                continue;
            }
            output.push(input[p..q].to_vec());
            if output.len() == limit {
                return output;
            }
            p = e;
            for index in 1..caps.len() {
                // The compiler admits only groups that always take part in a match.
                output.push(capture(input, &caps, index).expect("split capture took part"));
                if output.len() == limit {
                    return output;
                }
            }
            q = p;
        }
        output.push(input[p..size].to_vec());
        output
    }
}
