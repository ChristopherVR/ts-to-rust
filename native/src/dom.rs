// Native XML DOM runtime for ts-to-rust: a port of @xmldom/xmldom 0.9.12 (the XML,
// non-HTML path of lib/sax.js, lib/dom-parser.js, lib/dom.js, lib/grammar.js,
// lib/conventions.js, lib/errors.js and the XML entities of lib/entities.js).
//
// Derived from @xmldom/xmldom (https://github.com/xmldom/xmldom), MIT License:
//
// Copyright 2019 - present Christopher J. Brody and other contributors, as listed in:
// https://github.com/xmldom/xmldom/graphs/contributors
// Copyright 2012 - 2017 @jindw <jindw@xidea.org> and other contributors, as listed in:
// https://github.com/jindw/xmldom/graphs/contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this
// software and associated documentation files (the "Software"), to deal in the Software
// without restriction, including without limitation the rights to use, copy, modify,
// merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
// permit persons to whom the Software is furnished to do so, subject to the following
// conditions:
//
// The above copyright notice and this permission notice shall be included in all copies
// or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
// PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
// HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
// CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE
// OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
#[allow(dead_code)]
pub mod __tsr_dom {
    //! Strings are UTF-16 code units (`Vec<u16>` / `&[u16]`), exactly like JS strings.
    //!
    //! Every document lives in an arena (`Arc<Arena>`); a [`Node`] is a cheap handle
    //! (arena + index) whose equality is node identity. When an operation combines nodes
    //! of two arenas (for example appending a node of one parsed document into another,
    //! which xmldom allows), the smaller arena is merged into the larger one and keeps a
    //! forwarding entry, so every existing handle stays valid.
    use ::std::boxed::Box;
    use ::std::collections::{HashMap, HashSet};
    use ::std::fmt;
    use ::std::rc::Rc;
    use ::std::string::{String, ToString};
    use ::std::sync::{Arc, Mutex, MutexGuard};
    use ::std::vec;
    use ::std::vec::Vec;

    // ------------------------------------------------------------------------------
    // string helpers

    trait Piece {
        fn put(&self, out: &mut Vec<u16>);
    }
    impl Piece for str {
        fn put(&self, out: &mut Vec<u16>) {
            out.extend(self.encode_utf16());
        }
    }
    impl Piece for [u16] {
        fn put(&self, out: &mut Vec<u16>) {
            out.extend_from_slice(self);
        }
    }
    impl Piece for Vec<u16> {
        fn put(&self, out: &mut Vec<u16>) {
            out.extend_from_slice(self);
        }
    }
    impl Piece for usize {
        fn put(&self, out: &mut Vec<u16>) {
            out.extend(self.to_string().encode_utf16());
        }
    }
    impl<T: Piece + ?Sized> Piece for &T {
        fn put(&self, out: &mut Vec<u16>) {
            (**self).put(out);
        }
    }
    macro_rules! ucat {
        ($($e:expr),* $(,)?) => {{
            let mut out: Vec<u16> = Vec::new();
            $( Piece::put(&$e, &mut out); )*
            out
        }};
    }

    fn w(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }

    /// `a === s` for an ASCII `s`.
    fn eq(a: &[u16], s: &str) -> bool {
        a.len() == s.len() && a.iter().zip(s.bytes()).all(|(x, y)| *x == u16::from(y))
    }

    fn starts_at(s: &[u16], at: usize, pat: &str) -> bool {
        at <= s.len() && eq(&s[at..(at + pat.len()).min(s.len())], pat)
    }

    fn index_of(s: &[u16], unit: u16, from: usize) -> Option<usize> {
        if from >= s.len() {
            return None;
        }
        s[from..].iter().position(|u| *u == unit).map(|i| i + from)
    }

    fn contains_seq(s: &[u16], pat: &str) -> bool {
        let p = w(pat);
        s.windows(p.len()).any(|win| win == p.as_slice())
    }

    const fn ascii16<const N: usize>(s: &str) -> [u16; N] {
        let b = s.as_bytes();
        assert!(b.len() == N);
        let mut out = [0u16; N];
        let mut i = 0;
        while i < N {
            out[i] = b[i] as u16;
            i += 1;
        }
        out
    }

    const NS_XML: [u16; 36] = ascii16("http://www.w3.org/XML/1998/namespace");
    const NS_XMLNS: [u16; 29] = ascii16("http://www.w3.org/2000/xmlns/");
    const NS_HTML: [u16; 28] = ascii16("http://www.w3.org/1999/xhtml");
    const NS_SVG: [u16; 26] = ascii16("http://www.w3.org/2000/svg");

    const NIL: u32 = u32::MAX;

    fn opt(id: u32) -> Option<u32> {
        if id == NIL { None } else { Some(id) }
    }

    // ------------------------------------------------------------------------------
    // grammar.js: hand-written matchers equivalent to the `u`-flag regular expressions

    fn code_point(s: &[u16], i: usize) -> (u32, usize) {
        let c = u32::from(s[i]);
        if (0xD800..0xDC00).contains(&c) && i + 1 < s.len() {
            let d = u32::from(s[i + 1]);
            if (0xDC00..0xE000).contains(&d) {
                return (0x10000 + ((c - 0xD800) << 10) + (d - 0xDC00), 2);
            }
        }
        (c, 1)
    }

    fn is_name_start(c: u32) -> bool {
        matches!(c,
            0x3A | 0x5F | 0x41..=0x5A | 0x61..=0x7A | 0xC0..=0xD6 | 0xD8..=0xF6
            | 0xF8..=0x2FF | 0x370..=0x1FFF | 0x200C..=0x200D | 0x2070..=0x218F
            | 0x2C00..=0x2FEF | 0x3001..=0xD7FF | 0xF900..=0xFDCF | 0xFDF0..=0xFFFD
            | 0x10000..=0x10FFFF)
    }

    fn is_name_char(c: u32) -> bool {
        is_name_start(c)
            || matches!(c, 0x2D | 0x2E | 0x30..=0x39 | 0xB7 | 0x300..=0x36F | 0x203F..=0x2040)
    }

    fn is_xml_char(c: u32) -> bool {
        matches!(c, 0x9 | 0xA | 0xD | 0x20..=0xD7FF | 0xE000..=0xFFFD | 0x10000..=0x10FFFF)
    }

    /// XML `S` (`[\x20\x09\x0D\x0A]`).
    fn is_s(u: u16) -> bool {
        matches!(u, 0x20 | 0x09 | 0x0D | 0x0A)
    }

    /// JS RegExp `\s`.
    fn is_js_space(u: u16) -> bool {
        matches!(u,
            0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F
            | 0x205F | 0x3000 | 0xFEFF)
    }

    fn is_line_terminator(u: u16) -> bool {
        matches!(u, 0x0A | 0x0D | 0x2028 | 0x2029)
    }

    /// End of `Name` (or `NCName` when `colon` is false) starting at `i`; `i` when none.
    fn scan_name(s: &[u16], i: usize, colon: bool) -> usize {
        if i >= s.len() {
            return i;
        }
        let (c, l) = code_point(s, i);
        if !is_name_start(c) || (!colon && c == 0x3A) {
            return i;
        }
        let mut p = i + l;
        while p < s.len() {
            let (c, l) = code_point(s, p);
            if !is_name_char(c) || (!colon && c == 0x3A) {
                break;
            }
            p += l;
        }
        p
    }

    /// End of the run of `NameChar` (colon included) starting at `i`.
    fn scan_name_chars(s: &[u16], i: usize) -> usize {
        let mut p = i;
        while p < s.len() {
            let (c, l) = code_point(s, p);
            if !is_name_char(c) {
                break;
            }
            p += l;
        }
        p
    }

    /// `g.QName_exact.test(s)`.
    pub fn is_qname(s: &[u16]) -> bool {
        let e = scan_name(s, 0, false);
        if e == 0 {
            return false;
        }
        if e == s.len() {
            return true;
        }
        if s[e] != u16::from(b':') {
            return false;
        }
        let e2 = scan_name(s, e + 1, false);
        e2 > e + 1 && e2 == s.len()
    }

    /// `g.Name_exact.test(s)`.
    pub fn is_name(s: &[u16]) -> bool {
        let e = scan_name(s, 0, true);
        e > 0 && e == s.len()
    }

    /// Greedy `^(QName)` length.
    fn leading_qname(s: &[u16]) -> Option<usize> {
        let e = scan_name(s, 0, false);
        if e == 0 {
            return None;
        }
        if e < s.len() && s[e] == u16::from(b':') {
            let e2 = scan_name(s, e + 1, false);
            if e2 > e + 1 {
                return Some(e2);
            }
        }
        Some(e)
    }

    /// `^(QName)S*$`: the QName length.
    fn end_tag_strict(s: &[u16]) -> Option<usize> {
        let j = scan_name_chars(s, 0);
        if j == 0 || !is_qname(&s[..j]) || !s[j..].iter().all(|u| is_s(*u)) {
            return None;
        }
        Some(j)
    }

    /// `/^(QName)S*$/m.test(s)`.
    fn end_tag_multiline(s: &[u16]) -> bool {
        let mut i = 0;
        loop {
            let j = scan_name_chars(s, i);
            if j > i && is_qname(&s[i..j]) {
                let mut k = j;
                loop {
                    if k == s.len() || is_line_terminator(s[k]) {
                        return true;
                    }
                    if s[k] == 0x20 || s[k] == 0x09 {
                        k += 1;
                    } else {
                        break;
                    }
                }
            }
            match s[i..].iter().position(|u| is_line_terminator(*u)) {
                Some(n) => i += n + 1,
                None => return false,
            }
        }
    }

    struct PiMatch {
        target_end: usize,
        data: Option<(usize, usize)>,
        end: usize,
    }

    /// `g.PI` anchored at `start`.
    fn match_pi(s: &[u16], start: usize) -> Option<PiMatch> {
        if !starts_at(s, start, "<?") {
            return None;
        }
        let ns = start + 2;
        let ne = scan_name(s, ns, true);
        if ne == ns {
            return None;
        }
        if ne < s.len() && is_s(s[ne]) {
            let mut q = ne;
            while q < s.len() && is_s(s[q]) {
                q += 1;
            }
            let mut k = q;
            loop {
                if starts_at(s, k, "?>") {
                    return Some(PiMatch {
                        target_end: ne,
                        data: Some((q, k)),
                        end: k + 2,
                    });
                }
                if k >= s.len() {
                    break;
                }
                let (c, l) = code_point(s, k);
                if !is_xml_char(c) {
                    break;
                }
                k += l;
            }
        }
        if starts_at(s, ne, "?>") {
            return Some(PiMatch {
                target_end: ne,
                data: None,
                end: ne + 2,
            });
        }
        None
    }

    /// `g.Comment` anchored at `start`: the end index.
    fn match_comment(s: &[u16], start: usize) -> Option<usize> {
        if !starts_at(s, start, "<!--") {
            return None;
        }
        let mut p = start + 4;
        loop {
            if p >= s.len() {
                return None;
            }
            let (c, l) = code_point(s, p);
            if c == 0x2D {
                let q = p + 1;
                if q >= s.len() {
                    return None;
                }
                let (c2, l2) = code_point(s, q);
                if c2 == 0x2D {
                    return if s.get(q + 1) == Some(&u16::from(b'>')) {
                        Some(q + 2)
                    } else {
                        None
                    };
                }
                if !is_xml_char(c2) {
                    return None;
                }
                p = q + l2;
            } else if is_xml_char(c) {
                p += l;
            } else {
                return None;
            }
        }
    }

    /// `g.CDSect` anchored at `start`: the end index.
    fn match_cdata(s: &[u16], start: usize) -> Option<usize> {
        if !starts_at(s, start, "<![CDATA[") {
            return None;
        }
        let mut k = start + 9;
        loop {
            if starts_at(s, k, "]]>") {
                return Some(k + 3);
            }
            if k >= s.len() {
                return None;
            }
            let (c, l) = code_point(s, k);
            if !is_xml_char(c) {
                return None;
            }
            k += l;
        }
    }

    fn skip_s(s: &[u16], mut p: usize) -> usize {
        while p < s.len() && is_s(s[p]) {
            p += 1;
        }
        p
    }

    /// `Eq` = `S? '=' S?`.
    fn match_eq(s: &[u16], p: usize) -> Option<usize> {
        let p = skip_s(s, p);
        if s.get(p) != Some(&u16::from(b'=')) {
            return None;
        }
        Some(skip_s(s, p + 1))
    }

    fn match_quote(s: &[u16], p: usize) -> Option<u16> {
        match s.get(p) {
            Some(&q) if q == u16::from(b'"') || q == u16::from(b'\'') => Some(q),
            _ => None,
        }
    }

    fn is_ascii_alpha(u: u16) -> bool {
        (0x41..=0x5A).contains(&u) || (0x61..=0x7A).contains(&u)
    }

    fn is_ascii_digit(u: u16) -> bool {
        (0x30..=0x39).contains(&u)
    }

    fn match_encoding_decl(s: &[u16], p: usize) -> Option<usize> {
        let q = skip_s(s, p);
        if q == p || !starts_at(s, q, "encoding") {
            return None;
        }
        let mut q = match_eq(s, q + 8)?;
        let quote = match_quote(s, q)?;
        q += 1;
        if !s.get(q).is_some_and(|u| is_ascii_alpha(*u)) {
            return None;
        }
        q += 1;
        while q < s.len()
            && (is_ascii_alpha(s[q])
                || is_ascii_digit(s[q])
                || eq(&s[q..q + 1], "-")
                || eq(&s[q..q + 1], ".")
                || eq(&s[q..q + 1], "_"))
        {
            q += 1;
        }
        if s.get(q) != Some(&quote) {
            return None;
        }
        Some(q + 1)
    }

    fn match_sd_decl(s: &[u16], p: usize) -> Option<usize> {
        let q = skip_s(s, p);
        if q == p || !starts_at(s, q, "standalone") {
            return None;
        }
        let mut q = match_eq(s, q + 10)?;
        let quote = match_quote(s, q)?;
        q += 1;
        if starts_at(s, q, "yes") {
            q += 3;
        } else if starts_at(s, q, "no") {
            q += 2;
        } else {
            return None;
        }
        if s.get(q) != Some(&quote) {
            return None;
        }
        Some(q + 1)
    }

    /// `g.XMLDecl.test(source.substring(start))`.
    fn match_xml_decl(s: &[u16], start: usize) -> bool {
        if !starts_at(s, start, "<?xml") {
            return false;
        }
        let p = start + 5;
        let q = skip_s(s, p);
        if q == p || !starts_at(s, q, "version") {
            return false;
        }
        let Some(mut q) = match_eq(s, q + 7) else {
            return false;
        };
        let Some(quote) = match_quote(s, q) else {
            return false;
        };
        q += 1;
        if !starts_at(s, q, "1.") {
            return false;
        }
        q += 2;
        let digits = q;
        while q < s.len() && is_ascii_digit(s[q]) {
            q += 1;
        }
        if q == digits || s.get(q) != Some(&quote) {
            return false;
        }
        q += 1;
        if let Some(e) = match_encoding_decl(s, q) {
            q = e;
        }
        if let Some(e) = match_sd_decl(s, q) {
            q = e;
        }
        starts_at(s, skip_s(s, q), "?>")
    }

    fn is_pubid_char(u: u16, single_quoted: bool) -> bool {
        if u == u16::from(b'\'') {
            return !single_quoted;
        }
        is_ascii_alpha(u)
            || is_ascii_digit(u)
            || matches!(u, 0x20 | 0x0D | 0x0A)
            || (u < 0x80 && b"-()+,./:=?;!*#@$_%".contains(&(u as u8)))
    }

    /// `SystemLiteral` at `p`: its end.
    fn match_system_literal(s: &[u16], p: usize) -> Option<usize> {
        let quote = match_quote(s, p)?;
        index_of(s, quote, p + 1).map(|e| e + 1)
    }

    /// `PubidLiteral` at `p`: its end.
    fn match_pubid_literal(s: &[u16], p: usize) -> Option<usize> {
        let quote = match_quote(s, p)?;
        let single = quote == u16::from(b'\'');
        let mut q = p + 1;
        while q < s.len() && is_pubid_char(s[q], single) {
            q += 1;
        }
        if s.get(q) != Some(&quote) {
            return None;
        }
        Some(q + 1)
    }

    type Range = (usize, usize);

    /// `g.ExternalID_match` at `p`: (public id, system id, end).
    fn match_external_id(s: &[u16], p: usize) -> Option<(Option<Range>, Range, usize)> {
        if starts_at(s, p, "SYSTEM") {
            let q = skip_s(s, p + 6);
            if q == p + 6 {
                return None;
            }
            let e = match_system_literal(s, q)?;
            return Some((None, (q, e), e));
        }
        if starts_at(s, p, "PUBLIC") {
            let q = skip_s(s, p + 6);
            if q == p + 6 {
                return None;
            }
            let pe = match_pubid_literal(s, q)?;
            let r = skip_s(s, pe);
            if r == pe {
                return None;
            }
            let e = match_system_literal(s, r)?;
            return Some((Some((q, pe)), (r, e), e));
        }
        None
    }

    /// `conventions.isHTMLVoidElement` (`toLowerCase` folds only ASCII and U+212A to ASCII).
    fn is_html_void_element(name: &[u16]) -> bool {
        let lower: Vec<u16> = name
            .iter()
            .map(|&u| match u {
                0x41..=0x5A => u + 0x20,
                0x212A => u16::from(b'k'),
                _ => u,
            })
            .collect();
        [
            "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param",
            "source", "track", "wbr",
        ]
        .iter()
        .any(|v| eq(&lower, v))
    }

    // ------------------------------------------------------------------------------
    // errors.js

    /// A `DOMException` thrown by xmldom.
    #[derive(Clone, Debug, PartialEq, Eq)]
    pub struct DomException {
        pub name: &'static str,
        pub message: Vec<u16>,
    }

    const DOM_EXCEPTION_NAMES: [&str; 26] = [
        "Error",
        "IndexSizeError",
        "DomstringSizeError",
        "HierarchyRequestError",
        "WrongDocumentError",
        "InvalidCharacterError",
        "NoDataAllowedError",
        "NoModificationAllowedError",
        "NotFoundError",
        "NotSupportedError",
        "InUseAttributeError",
        "InvalidStateError",
        "SyntaxError",
        "InvalidModificationError",
        "NamespaceError",
        "InvalidAccessError",
        "ValidationError",
        "TypeMismatchError",
        "SecurityError",
        "NetworkError",
        "AbortError",
        "URLMismatchError",
        "QuotaExceededError",
        "TimeoutError",
        "InvalidNodeTypeError",
        "DataCloneError",
    ];

    impl DomException {
        fn new(name: &'static str, message: Vec<u16>) -> Self {
            DomException { name, message }
        }
        /// The legacy numeric `code` (0 when the name has none).
        pub fn code(&self) -> u16 {
            DOM_EXCEPTION_NAMES
                .iter()
                .position(|n| *n == self.name)
                .filter(|i| (1..=25).contains(i))
                .map_or(0, |i| i as u16)
        }
    }

    impl fmt::Display for DomException {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            write!(
                f,
                "{}: {}",
                self.name,
                String::from_utf16_lossy(&self.message)
            )
        }
    }

    impl ::std::error::Error for DomException {}

    const HIERARCHY: &str = "HierarchyRequestError";
    const NOT_FOUND: &str = "NotFoundError";
    const INVALID_CHARACTER: &str = "InvalidCharacterError";
    const NAMESPACE_ERROR: &str = "NamespaceError";
    const IN_USE_ATTRIBUTE: &str = "InUseAttributeError";

    /// xmldom's `ParseError` (thrown by `parseFromString`).
    #[derive(Clone, Debug, PartialEq, Eq)]
    pub struct ParseError {
        pub message: Vec<u16>,
        /// The `DOMException` wrapped by "Error constructing the DOM" errors.
        pub cause: Option<DomException>,
    }

    impl fmt::Display for ParseError {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str(&String::from_utf16_lossy(&self.message))
        }
    }

    impl ::std::error::Error for ParseError {}

    /// The `level` argument of the `onError` callback.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Level {
        Warning,
        Error,
        FatalError,
    }

    impl Level {
        /// `"warning"`, `"error"` or `"fatalError"`.
        pub fn as_str(self) -> &'static str {
            match self {
                Level::Warning => "warning",
                Level::Error => "error",
                Level::FatalError => "fatalError",
            }
        }
    }

    // ------------------------------------------------------------------------------
    // the arena

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Kind {
        Element,
        Attribute,
        Text,
        CData,
        Pi,
        Comment,
        Document,
        DocumentType,
        Fragment,
    }

    impl Kind {
        fn node_type(self) -> u16 {
            match self {
                Kind::Element => 1,
                Kind::Attribute => 2,
                Kind::Text => 3,
                Kind::CData => 4,
                Kind::Pi => 7,
                Kind::Comment => 8,
                Kind::Document => 9,
                Kind::DocumentType => 10,
                Kind::Fragment => 11,
            }
        }
        fn is_character_data(self) -> bool {
            matches!(self, Kind::Text | Kind::CData | Kind::Comment | Kind::Pi)
        }
    }

    type AttrKey = (Option<Arc<[u16]>>, Vec<u16>);

    /// Elements and attributes: qualified name, namespace and their own state.
    #[derive(Clone)]
    struct Named {
        name: Vec<u16>,
        /// `localName` is `name[local_off..]`; `prefix` is `name[..local_off - 1]` when > 0.
        local_off: u32,
        ns: Option<Arc<[u16]>>,
        // element
        attrs: Vec<u32>,
        ns_map: Vec<(Vec<u16>, Option<Vec<u16>>)>,
        attr_index: Option<HashMap<AttrKey, u32>>,
        // attribute
        value: Option<Vec<u16>>,
        /// `nodeValue` equals `value` (otherwise it is in `Tree::extra`).
        node_value_is_value: bool,
        owner_element: u32,
    }

    impl Named {
        fn new(name: Vec<u16>, local_off: u32, ns: Option<Arc<[u16]>>) -> Self {
            Named {
                name,
                local_off,
                ns,
                attrs: Vec::new(),
                ns_map: Vec::new(),
                attr_index: None,
                value: None,
                node_value_is_value: false,
                owner_element: NIL,
            }
        }
        fn local(&self) -> &[u16] {
            &self.name[self.local_off as usize..]
        }
        fn prefix(&self) -> Option<&[u16]> {
            if self.local_off == 0 {
                None
            } else {
                Some(&self.name[..self.local_off as usize - 1])
            }
        }
    }

    #[derive(Clone)]
    struct DocData {
        document_element: u32,
        doctype: u32,
        content_type: u8,
    }

    const CT_XML: u8 = 0;
    const CT_XHTML: u8 = 1;
    const CT_SVG: u8 = 2;

    #[derive(Clone)]
    struct DoctypeData {
        name: Vec<u16>,
        public_id: Vec<u16>,
        system_id: Vec<u16>,
        internal_subset: Vec<u16>,
    }

    #[derive(Clone)]
    enum Ext {
        Named(Box<Named>),
        Data(Vec<u16>),
        Pi(Box<(Vec<u16>, Vec<u16>)>),
        Doc(Box<DocData>),
        Doctype(Box<DoctypeData>),
        None,
    }

    #[derive(Clone)]
    struct NodeData {
        kind: Kind,
        parent: u32,
        first: u32,
        last: u32,
        prev: u32,
        next: u32,
        owner: u32,
        /// The `childNodes` NodeList as xmldom maintains it (`NIL` is a deleted index).
        slots: Vec<u32>,
        slots_len: u32,
        ext: Ext,
    }

    /// Own properties xmldom creates by assignment on nodes that do not normally carry them
    /// (`nodeValue`/`data` set through `textContent`/`nodeValue` on non-text nodes).
    #[derive(Clone, Default)]
    struct Extra {
        node_value: Option<Vec<u16>>,
        data: Option<Vec<u16>>,
    }

    #[derive(Default)]
    pub struct Tree {
        nodes: Vec<NodeData>,
        extra: HashMap<u32, Extra>,
    }

    fn shift(id: &mut u32, off: u32) {
        if *id != NIL {
            *id += off;
        }
    }

    fn norm_ns(ns: Option<&[u16]>) -> Option<&[u16]> {
        ns.filter(|n| !n.is_empty())
    }

    fn split_qname(qname: &[u16]) -> (Option<&[u16]>, &[u16]) {
        match qname.iter().position(|u| *u == u16::from(b':')) {
            Some(n) => (Some(&qname[..n]), &qname[n + 1..]),
            None => (None, qname),
        }
    }

    /// `validateAndExtract`: the normalized namespace and the `localName` offset.
    fn validate_and_extract(ns: Option<&[u16]>, qname: &[u16]) -> Result<u32, DomException> {
        if !is_qname(qname) {
            return Err(DomException::new(
                INVALID_CHARACTER,
                ucat!("invalid character in qualified name \"", qname, "\""),
            ));
        }
        let ns = norm_ns(ns);
        let (prefix, local) = split_qname(qname);
        if prefix.is_some() && ns.is_none() {
            return Err(DomException::new(
                NAMESPACE_ERROR,
                w("prefix is non-null and namespace is null"),
            ));
        }
        if prefix.is_some_and(|p| eq(p, "xml")) && ns != Some(&NS_XML[..]) {
            return Err(DomException::new(
                NAMESPACE_ERROR,
                w("prefix is \"xml\" and namespace is not the XML namespace"),
            ));
        }
        let is_xmlns = prefix.is_some_and(|p| eq(p, "xmlns")) || eq(qname, "xmlns");
        if is_xmlns && ns != Some(&NS_XMLNS[..]) {
            return Err(DomException::new(
                NAMESPACE_ERROR,
                w(
                    "either qualifiedName or prefix is \"xmlns\" and namespace is not the XMLNS namespace",
                ),
            ));
        }
        if ns == Some(&NS_XMLNS[..]) && !is_xmlns {
            return Err(DomException::new(
                NAMESPACE_ERROR,
                w(
                    "namespace is the XMLNS namespace and neither qualifiedName nor prefix is \"xmlns\"",
                ),
            ));
        }
        Ok((qname.len() - local.len()) as u32)
    }

    fn hierarchy(message: Vec<u16>) -> DomException {
        DomException::new(HIERARCHY, message)
    }

    fn arc_ns(ns: Option<&[u16]>) -> Option<Arc<[u16]>> {
        norm_ns(ns).map(Arc::from)
    }

    impl Tree {
        fn nd(&self, id: u32) -> &NodeData {
            &self.nodes[id as usize]
        }
        fn ndm(&mut self, id: u32) -> &mut NodeData {
            &mut self.nodes[id as usize]
        }
        fn kind(&self, id: u32) -> Kind {
            self.nd(id).kind
        }
        fn named(&self, id: u32) -> Option<&Named> {
            match &self.nd(id).ext {
                Ext::Named(n) => Some(n),
                _ => None,
            }
        }
        fn named_mut(&mut self, id: u32) -> Option<&mut Named> {
            match &mut self.ndm(id).ext {
                Ext::Named(n) => Some(n),
                _ => None,
            }
        }
        fn doc_data(&self, id: u32) -> Option<&DocData> {
            match &self.nd(id).ext {
                Ext::Doc(d) => Some(d),
                _ => None,
            }
        }
        fn doc_data_mut(&mut self, id: u32) -> Option<&mut DocData> {
            match &mut self.ndm(id).ext {
                Ext::Doc(d) => Some(d),
                _ => None,
            }
        }
        fn document_element(&self, doc: u32) -> u32 {
            self.doc_data(doc).map_or(NIL, |d| d.document_element)
        }

        fn alloc(&mut self, kind: Kind, ext: Ext, owner: u32) -> u32 {
            let id = self.nodes.len() as u32;
            assert!(id != NIL, "too many DOM nodes in one arena");
            self.nodes.push(NodeData {
                kind,
                parent: NIL,
                first: NIL,
                last: NIL,
                prev: NIL,
                next: NIL,
                owner,
                slots: Vec::new(),
                slots_len: 0,
                ext,
            });
            id
        }

        /// Moves every node of `other` into this arena; returns the id offset.
        fn absorb(&mut self, other: Tree) -> u32 {
            let off = self.nodes.len() as u32;
            for mut n in other.nodes {
                for id in [
                    &mut n.parent,
                    &mut n.first,
                    &mut n.last,
                    &mut n.prev,
                    &mut n.next,
                    &mut n.owner,
                ] {
                    shift(id, off);
                }
                for s in &mut n.slots {
                    shift(s, off);
                }
                match &mut n.ext {
                    Ext::Named(named) => {
                        for a in &mut named.attrs {
                            shift(a, off);
                        }
                        shift(&mut named.owner_element, off);
                        if let Some(index) = &mut named.attr_index {
                            for v in index.values_mut() {
                                shift(v, off);
                            }
                        }
                    }
                    Ext::Doc(d) => {
                        shift(&mut d.document_element, off);
                        shift(&mut d.doctype, off);
                    }
                    _ => {}
                }
                self.nodes.push(n);
            }
            for (k, v) in other.extra {
                self.extra.insert(k + off, v);
            }
            off
        }

        // ---------------------------------------------------------------- factories

        fn new_document(&mut self, content_type: u8) -> u32 {
            let doc = DocData {
                document_element: NIL,
                doctype: NIL,
                content_type,
            };
            let id = self.alloc(Kind::Document, Ext::Doc(Box::new(doc)), NIL);
            self.ndm(id).owner = id;
            id
        }

        fn create_element(&mut self, doc: u32, tag: &[u16]) -> u32 {
            let html = self
                .doc_data(doc)
                .is_some_and(|d| d.content_type == CT_XHTML);
            let ns = if html {
                Some(Arc::from(&NS_HTML[..]))
            } else {
                None
            };
            self.alloc(
                Kind::Element,
                Ext::Named(Box::new(Named::new(tag.to_vec(), 0, ns))),
                doc,
            )
        }

        fn create_element_ns(
            &mut self,
            doc: u32,
            ns: Option<Arc<[u16]>>,
            qname: &[u16],
        ) -> Result<u32, DomException> {
            let off = validate_and_extract(ns.as_deref(), qname)?;
            let ns = ns.filter(|n| !n.is_empty());
            Ok(self.alloc(
                Kind::Element,
                Ext::Named(Box::new(Named::new(qname.to_vec(), off, ns))),
                doc,
            ))
        }

        fn create_attribute_raw(&mut self, doc: u32, name: &[u16]) -> u32 {
            self.alloc(
                Kind::Attribute,
                Ext::Named(Box::new(Named::new(name.to_vec(), 0, None))),
                doc,
            )
        }

        fn create_attribute_ns(
            &mut self,
            doc: u32,
            ns: Option<Arc<[u16]>>,
            qname: &[u16],
        ) -> Result<u32, DomException> {
            let off = validate_and_extract(ns.as_deref(), qname)?;
            let ns = ns.filter(|n| !n.is_empty());
            Ok(self.alloc(
                Kind::Attribute,
                Ext::Named(Box::new(Named::new(qname.to_vec(), off, ns))),
                doc,
            ))
        }

        fn create_char_data(&mut self, doc: u32, kind: Kind, data: &[u16]) -> u32 {
            self.alloc(kind, Ext::Data(data.to_vec()), doc)
        }

        fn create_cdata(&mut self, doc: u32, data: &[u16]) -> Result<u32, DomException> {
            if contains_seq(data, "]]>") {
                return Err(DomException::new(
                    INVALID_CHARACTER,
                    w("data contains \"]]>\""),
                ));
            }
            Ok(self.create_char_data(doc, Kind::CData, data))
        }

        fn create_pi(&mut self, doc: u32, target: &[u16], data: &[u16]) -> u32 {
            self.alloc(
                Kind::Pi,
                Ext::Pi(Box::new((target.to_vec(), data.to_vec()))),
                doc,
            )
        }

        fn create_fragment(&mut self, doc: u32) -> u32 {
            self.alloc(Kind::Fragment, Ext::None, doc)
        }

        fn create_doctype(
            &mut self,
            name: &[u16],
            public_id: &[u16],
            system_id: &[u16],
            internal_subset: &[u16],
        ) -> Result<u32, DomException> {
            if !is_qname(name) {
                return Err(DomException::new(
                    INVALID_CHARACTER,
                    ucat!("invalid character in qualified name \"", name, "\""),
                ));
            }
            let data = DoctypeData {
                name: name.to_vec(),
                public_id: public_id.to_vec(),
                system_id: system_id.to_vec(),
                internal_subset: internal_subset.to_vec(),
            };
            Ok(self.alloc(Kind::DocumentType, Ext::Doctype(Box::new(data)), NIL))
        }

        // ---------------------------------------------------------------- properties

        fn node_name(&self, id: u32) -> Vec<u16> {
            match &self.nd(id).ext {
                Ext::Named(n) => n.name.clone(),
                Ext::Pi(p) => p.0.clone(),
                Ext::Doctype(d) => d.name.clone(),
                _ => w(match self.kind(id) {
                    Kind::Text => "#text",
                    Kind::CData => "#cdata-section",
                    Kind::Comment => "#comment",
                    Kind::Document => "#document",
                    _ => "#document-fragment",
                }),
            }
        }

        fn char_data(&self, id: u32) -> Option<&[u16]> {
            match &self.nd(id).ext {
                Ext::Data(d) => Some(d),
                Ext::Pi(p) => Some(&p.1),
                _ => None,
            }
        }

        fn set_char_data(&mut self, id: u32, value: Vec<u16>) -> bool {
            match &mut self.ndm(id).ext {
                Ext::Data(d) => *d = value,
                Ext::Pi(p) => p.1 = value,
                _ => return false,
            }
            true
        }

        fn attr_value(&self, id: u32) -> Option<&[u16]> {
            self.named(id).and_then(|n| n.value.as_deref())
        }

        /// `attr.value = attr.nodeValue = value`.
        fn set_attr_value_and_node_value(&mut self, id: u32, value: Vec<u16>) {
            if let Some(n) = self.named_mut(id) {
                n.value = Some(value);
                n.node_value_is_value = true;
                if let Some(e) = self.extra.get_mut(&id) {
                    e.node_value = None;
                }
            }
        }

        /// `attr.value = value` (nodeValue keeps its old value).
        fn set_attr_value_only(&mut self, id: u32, value: Vec<u16>) {
            let Some(n) = self.named_mut(id) else { return };
            let old = n.value.replace(value);
            if n.node_value_is_value {
                n.node_value_is_value = false;
                self.extra.entry(id).or_default().node_value = old;
            }
        }

        fn node_value(&self, id: u32) -> Option<Vec<u16>> {
            if let Some(d) = self.char_data(id) {
                return Some(d.to_vec());
            }
            if let Some(n) = self.named(id)
                && n.node_value_is_value
            {
                return n.value.clone();
            }
            self.extra.get(&id).and_then(|e| e.node_value.clone())
        }

        fn set_node_value(&mut self, id: u32, value: Vec<u16>) {
            if self.kind(id).is_character_data() {
                self.set_char_data(id, value);
                return;
            }
            if let Some(n) = self.named_mut(id) {
                n.node_value_is_value = false;
            }
            self.extra.entry(id).or_default().node_value = Some(value);
        }

        fn data(&self, id: u32) -> Option<Vec<u16>> {
            match self.char_data(id) {
                Some(d) => Some(d.to_vec()),
                None => self.extra.get(&id).and_then(|e| e.data.clone()),
            }
        }

        fn text_content(&self, id: u32) -> Option<Vec<u16>> {
            if !matches!(self.kind(id), Kind::Element | Kind::Fragment) {
                return self.node_value(id);
            }
            let mut out = Vec::new();
            let mut stack = vec![id];
            while let Some(n) = stack.pop() {
                match self.kind(n) {
                    Kind::Element | Kind::Fragment => self.push_children_reversed(n, &mut stack),
                    Kind::Pi | Kind::Comment => {}
                    _ => {
                        if let Some(v) = self.node_value(n) {
                            out.extend_from_slice(&v);
                        }
                    }
                }
            }
            Some(out)
        }

        fn set_text_content(&mut self, id: u32, data: &[u16]) {
            match self.kind(id) {
                Kind::Element | Kind::Fragment => {
                    while self.nd(id).first != NIL {
                        let first = self.nd(id).first;
                        // Cannot fail: `first` is a child of `id`.
                        let _ = self.raw_remove_child(id, first);
                    }
                    if !data.is_empty() {
                        let doc = self.nd(id).owner;
                        let text = self.create_char_data(doc, Kind::Text, data);
                        // Cannot fail: elements and fragments accept text children.
                        let _ = self.node_insert_before(id, text, None, false);
                    }
                }
                Kind::Text | Kind::CData | Kind::Comment | Kind::Pi => {
                    self.set_char_data(id, data.to_vec());
                }
                Kind::Attribute => {
                    self.set_attr_value_and_node_value(id, data.to_vec());
                    self.extra.entry(id).or_default().data = Some(data.to_vec());
                }
                Kind::Document | Kind::DocumentType => {
                    let e = self.extra.entry(id).or_default();
                    e.data = Some(data.to_vec());
                    e.node_value = Some(data.to_vec());
                }
            }
        }

        fn push_children_reversed(&self, id: u32, stack: &mut Vec<u32>) {
            let mut c = self.nd(id).last;
            while c != NIL {
                stack.push(c);
                c = self.nd(c).prev;
            }
        }

        fn child_list(&self, id: u32) -> Vec<u32> {
            let n = self.nd(id);
            n.slots[..n.slots_len as usize].to_vec()
        }

        // ---------------------------------------------------------------- tree mutation

        /// `_onUpdateChild`.
        fn update_child_nodes(&mut self, parent: u32, new_child: Option<u32>) {
            if let Some(c) = new_child
                && self.nd(c).next == NIL
            {
                let p = self.ndm(parent);
                let len = p.slots_len as usize;
                if len < p.slots.len() {
                    p.slots[len] = c;
                } else {
                    p.slots.push(c);
                }
                p.slots_len += 1;
                return;
            }
            let mut list = Vec::new();
            let mut c = self.nd(parent).first;
            while c != NIL {
                list.push(c);
                assert!(
                    list.len() <= self.nodes.len(),
                    "xmldom would loop forever here: the sibling list contains a cycle"
                );
                c = self.nd(c).next;
            }
            let p = self.ndm(parent);
            let len = list.len();
            for (i, c) in list.into_iter().enumerate() {
                if i < p.slots.len() {
                    p.slots[i] = c;
                } else {
                    p.slots.push(c);
                }
            }
            p.slots_len = len as u32;
            if len < p.slots.len() {
                p.slots[len] = NIL;
            }
        }

        /// `_removeChild`.
        fn raw_remove_child(&mut self, parent: u32, child: u32) -> Result<u32, DomException> {
            if self.nd(child).parent != parent {
                return Err(DomException::new(
                    NOT_FOUND,
                    w("child's parent is not parent"),
                ));
            }
            let prev = self.nd(child).prev;
            let next = self.nd(child).next;
            if prev != NIL {
                self.ndm(prev).next = next;
            } else {
                self.ndm(parent).first = next;
            }
            if next != NIL {
                self.ndm(next).prev = prev;
            } else {
                self.ndm(parent).last = prev;
            }
            if self.nd(parent).owner != NIL {
                self.update_child_nodes(parent, None);
            }
            let c = self.ndm(child);
            c.parent = NIL;
            c.prev = NIL;
            c.next = NIL;
            Ok(child)
        }

        /// `parent.removeChild(child)` (Document.prototype.removeChild for documents).
        fn remove_child(&mut self, parent: u32, child: u32) -> Result<u32, DomException> {
            let removed = self.raw_remove_child(parent, child)?;
            if let Some(d) = self.doc_data_mut(parent)
                && d.document_element == removed
            {
                d.document_element = NIL;
            }
            Ok(removed)
        }

        fn index_in(list: &[u32], id: Option<u32>) -> isize {
            match id {
                Some(id) => list
                    .iter()
                    .position(|x| *x == id)
                    .map_or(-1, |i| i as isize),
                None => -1,
            }
        }

        fn find_kind(&self, list: &[u32], kind: Kind) -> Option<u32> {
            list.iter()
                .copied()
                .find(|&x| x != NIL && self.kind(x) == kind)
        }

        fn element_insertion_possible(&self, doc: u32, child: Option<u32>) -> bool {
            let list = self.child_list(doc);
            if self.find_kind(&list, Kind::Element).is_some()
                || child.is_some_and(|c| self.kind(c) == Kind::DocumentType)
            {
                return false;
            }
            let dt = self.find_kind(&list, Kind::DocumentType);
            !(child.is_some()
                && dt.is_some()
                && Self::index_in(&list, dt) > Self::index_in(&list, child))
        }

        fn element_replacement_possible(&self, doc: u32, child: Option<u32>) -> bool {
            let list = self.child_list(doc);
            if list
                .iter()
                .any(|&x| x != NIL && self.kind(x) == Kind::Element && Some(x) != child)
            {
                return false;
            }
            let dt = self.find_kind(&list, Kind::DocumentType);
            !(child.is_some()
                && dt.is_some()
                && Self::index_in(&list, dt) > Self::index_in(&list, child))
        }

        fn assert_pre_insertion_1_to_5(
            &self,
            parent: u32,
            node: u32,
            child: Option<u32>,
        ) -> Result<(), DomException> {
            let pk = self.kind(parent);
            if !matches!(pk, Kind::Document | Kind::Fragment | Kind::Element) {
                return Err(hierarchy(ucat!(
                    "Unexpected parent node type ",
                    pk.node_type() as usize
                )));
            }
            if let Some(c) = child
                && self.nd(c).parent != parent
            {
                return Err(DomException::new(NOT_FOUND, w("child not in parent")));
            }
            let nk = self.kind(node);
            let insertable = !matches!(nk, Kind::Attribute | Kind::Document);
            if !insertable || (nk == Kind::DocumentType && pk != Kind::Document) {
                return Err(hierarchy(ucat!(
                    "Unexpected node type ",
                    nk.node_type() as usize,
                    " for parent node type ",
                    pk.node_type() as usize
                )));
            }
            Ok(())
        }

        fn assert_fragment_in_document(
            &self,
            parent: u32,
            node: u32,
            child: Option<u32>,
            replace: bool,
        ) -> Result<(), DomException> {
            let nodes = self.child_list(node);
            let elements = nodes
                .iter()
                .filter(|&&x| x != NIL && self.kind(x) == Kind::Element)
                .count();
            if elements > 1 || self.find_kind(&nodes, Kind::Text).is_some() {
                return Err(hierarchy(w("More than one element or text in fragment")));
            }
            let possible = if replace {
                self.element_replacement_possible(parent, child)
            } else {
                self.element_insertion_possible(parent, child)
            };
            if elements == 1 && !possible {
                return Err(hierarchy(w(
                    "Element in fragment can not be inserted before doctype",
                )));
            }
            Ok(())
        }

        fn assert_pre_insertion_in_document(
            &self,
            parent: u32,
            node: u32,
            child: Option<u32>,
        ) -> Result<(), DomException> {
            let list = self.child_list(parent);
            match self.kind(node) {
                Kind::Fragment => self.assert_fragment_in_document(parent, node, child, false)?,
                Kind::Element => {
                    if !self.element_insertion_possible(parent, child) {
                        return Err(hierarchy(w(
                            "Only one element can be added and only after doctype",
                        )));
                    }
                }
                Kind::DocumentType => {
                    if self.find_kind(&list, Kind::DocumentType).is_some() {
                        return Err(hierarchy(w("Only one doctype is allowed")));
                    }
                    let element = self.find_kind(&list, Kind::Element);
                    if child.is_some()
                        && Self::index_in(&list, element) < Self::index_in(&list, child)
                    {
                        return Err(hierarchy(w(
                            "Doctype can only be inserted before an element",
                        )));
                    }
                    if child.is_none() && element.is_some() {
                        return Err(hierarchy(w(
                            "Doctype can not be appended since element is present",
                        )));
                    }
                }
                _ => {}
            }
            Ok(())
        }

        fn assert_pre_replacement_in_document(
            &self,
            parent: u32,
            node: u32,
            child: Option<u32>,
        ) -> Result<(), DomException> {
            let list = self.child_list(parent);
            match self.kind(node) {
                Kind::Fragment => self.assert_fragment_in_document(parent, node, child, true)?,
                Kind::Element => {
                    if !self.element_replacement_possible(parent, child) {
                        return Err(hierarchy(w(
                            "Only one element can be added and only after doctype",
                        )));
                    }
                }
                Kind::DocumentType => {
                    if list.iter().any(|&x| {
                        x != NIL && self.kind(x) == Kind::DocumentType && Some(x) != child
                    }) {
                        return Err(hierarchy(w("Only one doctype is allowed")));
                    }
                    let element = self.find_kind(&list, Kind::Element);
                    if child.is_some()
                        && Self::index_in(&list, element) < Self::index_in(&list, child)
                    {
                        return Err(hierarchy(w(
                            "Doctype can only be inserted before an element",
                        )));
                    }
                }
                _ => {}
            }
            Ok(())
        }

        /// `_insertBefore`.
        fn node_insert_before(
            &mut self,
            parent: u32,
            node: u32,
            child: Option<u32>,
            replace: bool,
        ) -> Result<u32, DomException> {
            self.assert_pre_insertion_1_to_5(parent, node, child)?;
            if self.kind(parent) == Kind::Document {
                if replace {
                    self.assert_pre_replacement_in_document(parent, node, child)?;
                } else {
                    self.assert_pre_insertion_in_document(parent, node, child)?;
                }
            }
            let cp = self.nd(node).parent;
            if cp != NIL {
                self.remove_child(cp, node)?;
            }
            let (new_first, new_last) = if self.kind(node) == Kind::Fragment {
                let first = self.nd(node).first;
                if first == NIL {
                    return Ok(node);
                }
                (first, self.nd(node).last)
            } else {
                (node, node)
            };
            let pre = match child {
                Some(c) => self.nd(c).prev,
                None => self.nd(parent).last,
            };
            self.ndm(new_first).prev = pre;
            self.ndm(new_last).next = child.unwrap_or(NIL);
            if pre != NIL {
                self.ndm(pre).next = new_first;
            } else {
                self.ndm(parent).first = new_first;
            }
            match child {
                None => self.ndm(parent).last = new_last,
                Some(c) => self.ndm(c).prev = new_last,
            }
            let mut cur = new_first;
            loop {
                self.ndm(cur).parent = parent;
                if cur == new_last {
                    break;
                }
                cur = self.nd(cur).next;
                if cur == NIL {
                    break;
                }
            }
            self.update_child_nodes(parent, Some(node));
            if self.kind(node) == Kind::Fragment {
                let f = self.ndm(node);
                f.first = NIL;
                f.last = NIL;
            }
            Ok(node)
        }

        /// `parent.insertBefore(node, child)` (Document.prototype.insertBefore for documents).
        fn insert_before(
            &mut self,
            parent: u32,
            node: u32,
            child: Option<u32>,
        ) -> Result<u32, DomException> {
            if self.kind(parent) != Kind::Document {
                return self.node_insert_before(parent, node, child, false);
            }
            if self.kind(node) == Kind::Fragment {
                let mut c = self.nd(node).first;
                while c != NIL {
                    let next = self.nd(c).next;
                    self.insert_before(parent, c, child)?;
                    c = next;
                }
                return Ok(node);
            }
            self.node_insert_before(parent, node, child, false)?;
            self.ndm(node).owner = parent;
            if self.kind(node) == Kind::Element
                && let Some(d) = self.doc_data_mut(parent)
                && d.document_element == NIL
            {
                d.document_element = node;
            }
            Ok(node)
        }

        /// `parent.replaceChild(node, old)`.
        fn replace_child(&mut self, parent: u32, node: u32, old: u32) -> Result<(), DomException> {
            self.node_insert_before(parent, node, Some(old), true)?;
            if self.kind(parent) == Kind::Document {
                self.ndm(node).owner = parent;
                self.remove_child(parent, old)?;
                if self.kind(node) == Kind::Element
                    && let Some(d) = self.doc_data_mut(parent)
                {
                    d.document_element = node;
                }
            } else {
                self.remove_child(parent, old)?;
            }
            Ok(())
        }

        // ---------------------------------------------------------------- attributes

        fn attrs(&self, el: u32) -> &[u32] {
            self.named(el).map_or(&[], |n| n.attrs.as_slice())
        }

        fn attr_key(&self, attr: u32) -> AttrKey {
            let n = self.named(attr).expect("attribute");
            (n.ns.clone().filter(|ns| !ns.is_empty()), n.local().to_vec())
        }

        /// `_nnmIndexFind`.
        fn attr_index_find(&self, el: u32, ns: Option<&[u16]>, local: &[u16]) -> Option<u32> {
            let named = self.named(el)?;
            let ns = norm_ns(ns);
            if let Some(index) = &named.attr_index {
                return index.get(&(ns.map(Arc::from), local.to_vec())).copied();
            }
            named.attrs.iter().copied().find(|&a| {
                let an = self.named(a).expect("attribute");
                norm_ns(an.ns.as_deref()) == ns && an.local() == local
            })
        }

        fn rebuild_attr_index(&mut self, el: u32) {
            let attrs = self.attrs(el).to_vec();
            let index = if attrs.len() > 16 {
                let mut map = HashMap::with_capacity(attrs.len());
                for a in attrs {
                    map.insert(self.attr_key(a), a);
                }
                Some(map)
            } else {
                None
            };
            if let Some(n) = self.named_mut(el) {
                n.attr_index = index;
            }
        }

        fn on_add_attribute(&mut self, el: u32, attr: u32) {
            let n = self.named(attr).expect("attribute");
            if n.ns.as_deref() != Some(&NS_XMLNS[..]) {
                return;
            }
            let key = if n.prefix().is_some() {
                n.local().to_vec()
            } else {
                Vec::new()
            };
            let value = n.value.clone();
            let Some(e) = self.named_mut(el) else { return };
            match e.ns_map.iter_mut().find(|(k, _)| *k == key) {
                Some(entry) => entry.1 = value,
                None => e.ns_map.push((key, value)),
            }
        }

        fn on_remove_attribute(&mut self, el: u32, attr: u32) {
            let n = self.named(attr).expect("attribute");
            if n.ns.as_deref() != Some(&NS_XMLNS[..]) {
                return;
            }
            let key = if n.prefix().is_some() {
                n.local().to_vec()
            } else {
                Vec::new()
            };
            if let Some(e) = self.named_mut(el) {
                e.ns_map.retain(|(k, _)| *k != key);
            }
        }

        /// `_addNamedNode`.
        fn add_named_node(&mut self, el: u32, attr: u32, old: Option<u32>) {
            let key = self.attr_key(attr);
            let e = self.named_mut(el).expect("element");
            match old.and_then(|o| e.attrs.iter().position(|a| *a == o)) {
                Some(i) => e.attrs[i] = attr,
                None => e.attrs.push(attr),
            }
            if let Some(index) = &mut e.attr_index {
                index.insert(key, attr);
            } else if e.attrs.len() > 16 {
                self.rebuild_attr_index(el);
            }
            if let Some(a) = self.named_mut(attr) {
                a.owner_element = el;
            }
            if self.nd(el).owner != NIL {
                if let Some(o) = old {
                    self.on_remove_attribute(el, o);
                }
                self.on_add_attribute(el, attr);
            }
        }

        /// `_removeNamedNode`.
        fn remove_named_node(&mut self, el: u32, attr: u32) {
            let key = self.attr_key(attr);
            let e = self.named_mut(el).expect("element");
            let Some(i) = e.attrs.iter().position(|a| *a == attr) else {
                return;
            };
            e.attrs.remove(i);
            if let Some(index) = &mut e.attr_index {
                index.remove(&key);
            }
            if self.nd(el).owner != NIL {
                self.on_remove_attribute(el, attr);
            }
            if let Some(a) = self.named_mut(attr) {
                a.owner_element = NIL;
            }
        }

        /// `NamedNodeMap.prototype.setNamedItem`.
        fn set_named_item(&mut self, el: u32, attr: u32) -> Result<Option<u32>, DomException> {
            let Some(an) = self.named(attr) else {
                return Err(DomException::new(HIERARCHY, Vec::new()));
            };
            if an.owner_element != NIL && an.owner_element != el {
                return Err(DomException::new(IN_USE_ATTRIBUTE, Vec::new()));
            }
            let ns = an.ns.clone();
            let local = an.local().to_vec();
            let old = self.attr_index_find(el, ns.as_deref(), &local);
            if old == Some(attr) {
                return Ok(Some(attr));
            }
            self.add_named_node(el, attr, old);
            Ok(old)
        }

        /// `NamedNodeMap.prototype.getNamedItem`.
        fn get_named_item(&self, el: u32, name: &[u16]) -> Option<u32> {
            self.attrs(el)
                .iter()
                .copied()
                .find(|&a| self.named(a).is_some_and(|n| n.name == name))
        }

        /// `NamedNodeMap.prototype.getNamedItemNS`.
        fn get_named_item_ns(&self, el: u32, ns: Option<&[u16]>, local: &[u16]) -> Option<u32> {
            let ns = norm_ns(ns);
            self.attrs(el).iter().copied().find(|&a| {
                self.named(a)
                    .is_some_and(|n| n.local() == local && n.ns.as_deref() == ns)
            })
        }

        /// `NamedNodeMap.prototype.removeNamedItem`.
        fn remove_named_item(&mut self, el: u32, name: &[u16]) -> Result<u32, DomException> {
            let Some(attr) = self.get_named_item(el, name) else {
                return Err(DomException::new(NOT_FOUND, name.to_vec()));
            };
            self.remove_named_node(el, attr);
            Ok(attr)
        }

        fn set_attribute(&mut self, el: u32, name: &[u16], value: &[u16]) {
            if self.kind(el) != Kind::Element {
                return;
            }
            if let Some(a) = self.get_named_item(el, name) {
                self.set_attr_value_and_node_value(a, value.to_vec());
            } else {
                let doc = self.nd(el).owner;
                let a = self.create_attribute_raw(doc, name);
                self.set_attr_value_and_node_value(a, value.to_vec());
                // Cannot fail: a new attribute has no owner element.
                let _ = self.set_named_item(el, a);
            }
        }

        fn set_attribute_ns(
            &mut self,
            el: u32,
            ns: Option<&[u16]>,
            qname: &[u16],
            value: &[u16],
        ) -> Result<(), DomException> {
            let off = validate_and_extract(ns, qname)?;
            if self.kind(el) != Kind::Element {
                return Ok(());
            }
            let local = &qname[off as usize..];
            if let Some(a) = self.get_named_item_ns(el, ns, local) {
                self.set_attr_value_and_node_value(a, value.to_vec());
            } else {
                let doc = self.nd(el).owner;
                let a = self.create_attribute_ns(doc, arc_ns(ns), qname)?;
                self.set_attr_value_and_node_value(a, value.to_vec());
                self.set_named_item(el, a)?;
            }
            Ok(())
        }

        fn remove_attribute_node(&mut self, el: u32, attr: u32) -> Result<u32, DomException> {
            let name = self.named(attr).map(|n| n.name.clone()).unwrap_or_default();
            self.remove_named_item(el, &name)
        }

        // ---------------------------------------------------------------- traversal

        /// Pre-order descendants of `root` (excluding it), as `_visitNode` visits them.
        fn descendants(&self, root: u32, mut keep: impl FnMut(u32) -> bool) -> Vec<u32> {
            let mut out = Vec::new();
            let mut stack = Vec::new();
            self.push_children_reversed(root, &mut stack);
            while let Some(n) = stack.pop() {
                if keep(n) {
                    out.push(n);
                }
                self.push_children_reversed(n, &mut stack);
            }
            out
        }

        fn elements_by_tag_name(&self, root: u32, name: &[u16]) -> Vec<u32> {
            let all = eq(name, "*");
            self.descendants(root, |n| {
                self.kind(n) == Kind::Element
                    && (all || self.named(n).is_some_and(|e| e.name == name))
            })
        }

        fn elements_by_tag_name_ns(
            &self,
            root: u32,
            ns: Option<&[u16]>,
            local: &[u16],
        ) -> Vec<u32> {
            let any_ns = ns.is_some_and(|n| eq(n, "*"));
            let any_local = eq(local, "*");
            self.descendants(root, |n| {
                self.kind(n) == Kind::Element
                    && self.named(n).is_some_and(|e| {
                        (any_ns || e.ns.as_deref() == ns) && (any_local || e.local() == local)
                    })
            })
        }

        fn element_children(&self, id: u32) -> Vec<u32> {
            let mut out = Vec::new();
            let mut c = self.nd(id).first;
            while c != NIL {
                if self.kind(c) == Kind::Element {
                    out.push(c);
                }
                c = self.nd(c).next;
            }
            out
        }

        fn lookup_step(&self, id: u32) -> u32 {
            if self.kind(id) == Kind::Attribute {
                self.nd(id).owner
            } else {
                self.nd(id).parent
            }
        }

        fn lookup_prefix(&self, id: u32, ns: Option<&[u16]>) -> Option<Vec<u16>> {
            let mut el = id;
            while el != NIL {
                if self.kind(el) == Kind::Element
                    && let Some(n) = self.named(el)
                    && let Some(ns) = ns
                {
                    for (k, v) in &n.ns_map {
                        if v.as_deref() == Some(ns) {
                            return Some(k.clone());
                        }
                    }
                }
                el = self.lookup_step(el);
            }
            None
        }

        fn lookup_namespace_uri(&self, id: u32, prefix: Option<&[u16]>) -> Option<Vec<u16>> {
            let null = w("null");
            let key = prefix.unwrap_or(&null);
            let mut el = id;
            while el != NIL {
                if self.kind(el) == Kind::Element
                    && let Some(n) = self.named(el)
                    && let Some((_, v)) = n.ns_map.iter().find(|(k, _)| k.as_slice() == key)
                {
                    return v.clone();
                }
                el = self.lookup_step(el);
            }
            None
        }

        /// `Node.prototype.normalize`.
        fn normalize(&mut self, id: u32) {
            let mut stack = vec![id];
            while let Some(node) = stack.pop() {
                let mut child = self.nd(node).first;
                while child != NIL {
                    let next = self.nd(child).next;
                    if next != NIL
                        && self.kind(next) == Kind::Text
                        && self.kind(child) == Kind::Text
                    {
                        let mut tail = Vec::new();
                        let mut sibling = next;
                        while sibling != NIL && self.kind(sibling) == Kind::Text {
                            tail.extend_from_slice(self.char_data(sibling).unwrap_or(&[]));
                            sibling = self.nd(sibling).next;
                        }
                        let mut removed = next;
                        while removed != sibling {
                            let following = self.nd(removed).next;
                            let r = self.ndm(removed);
                            r.parent = NIL;
                            r.prev = NIL;
                            r.next = NIL;
                            removed = following;
                        }
                        self.ndm(child).next = sibling;
                        if sibling != NIL {
                            self.ndm(sibling).prev = child;
                        } else {
                            self.ndm(node).last = child;
                        }
                        if let Ext::Data(d) = &mut self.ndm(child).ext {
                            d.extend_from_slice(&tail);
                        }
                        if self.nd(node).owner != NIL {
                            self.update_child_nodes(node, None);
                        }
                        child = sibling;
                    } else {
                        child = next;
                    }
                }
                self.push_children_reversed(node, &mut stack);
            }
        }

        // ---------------------------------------------------------------- cloning

        /// One node of `cloneNode(doc, node, deep)` (attributes of elements included).
        fn clone_one(&mut self, doc: u32, src: u32) -> u32 {
            let kind = self.kind(src);
            let ext = match &self.nd(src).ext {
                Ext::Named(n) => {
                    let mut c = Named::new(n.name.clone(), n.local_off, n.ns.clone());
                    if kind == Kind::Attribute {
                        c.value = n.value.clone();
                        c.node_value_is_value = n.node_value_is_value;
                    }
                    Ext::Named(Box::new(c))
                }
                Ext::Doc(d) => Ext::Doc(Box::new(DocData {
                    document_element: NIL,
                    doctype: NIL,
                    content_type: d.content_type,
                })),
                other => other.clone(),
            };
            let id = self.alloc(kind, ext, doc);
            if let Some(e) = self.extra.get(&src).cloned() {
                self.extra.insert(id, e);
            }
            if kind == Kind::Element {
                for a in self.attrs(src).to_vec() {
                    let ca = self.clone_one(doc, a);
                    // Cannot fail: the clone has no owner element.
                    let _ = self.set_named_item(id, ca);
                }
            }
            id
        }

        /// `cloneNode(doc, node, deep)`.
        fn clone_node(&mut self, doc: u32, node: u32, deep: bool) -> u32 {
            let mut root = NIL;
            let mut stack: Vec<(u32, u32)> = vec![(node, NIL)];
            while let Some((src, dest_parent)) = stack.pop() {
                let dest = self.clone_one(doc, src);
                if dest_parent == NIL {
                    root = dest;
                } else {
                    self.insert_before(dest_parent, dest, None)
                        .expect("xmldom cloneNode cannot fail on a well-formed tree");
                }
                if deep || self.kind(dest) == Kind::Attribute {
                    let mut c = self.nd(src).last;
                    while c != NIL {
                        stack.push((c, dest));
                        c = self.nd(c).prev;
                    }
                }
            }
            root
        }

        /// `importNode(doc, node, deep)`.
        fn import_node(&mut self, doc: u32, node: u32, deep: bool) -> Result<u32, DomException> {
            let mut root = NIL;
            let mut stack: Vec<(u32, u32)> = vec![(node, NIL)];
            while let Some((src, dest_parent)) = stack.pop() {
                let owner = self.nd(src).owner;
                let dest = self.clone_node(if owner == NIL { src } else { owner }, src, false);
                let d = self.ndm(dest);
                d.owner = doc;
                d.parent = NIL;
                if dest_parent == NIL {
                    root = dest;
                } else {
                    self.insert_before(dest_parent, dest, None)?;
                }
                if deep || self.kind(src) == Kind::Attribute {
                    let mut c = self.nd(src).last;
                    while c != NIL {
                        stack.push((c, dest));
                        c = self.nd(c).prev;
                    }
                }
            }
            Ok(root)
        }

        // ---------------------------------------------------------------- serialization

        fn serialize(&self, node: u32) -> Result<Vec<u16>, Vec<u16>> {
            let mut ref_node = node;
            if self.kind(node) == Kind::Document {
                let de = self.document_element(node);
                if de != NIL {
                    ref_node = de;
                }
            }
            let mut visible = NsList::default();
            if let Some(n) = self.named(ref_node)
                && let Some(uri) = n.ns.as_deref().filter(|u| !u.is_empty())
                && n.prefix().is_none()
                && self.lookup_prefix(ref_node, Some(uri)).is_none()
            {
                visible = visible.push(NsEntry {
                    prefix: None,
                    namespace: Some(uri.to_vec()),
                });
            }
            let mut out = Vec::new();
            let mut stack = vec![Frame::Enter(node, visible)];
            while let Some(frame) = stack.pop() {
                match frame {
                    Frame::Exit(tag) => {
                        put(&mut out, "</");
                        out.extend_from_slice(&tag);
                        out.push(u16::from(b'>'));
                    }
                    Frame::Enter(n, ns) => {
                        if let Some((child_ns, tag)) = self.serialize_enter(n, &ns, &mut out)? {
                            if let Some(tag) = tag {
                                stack.push(Frame::Exit(tag));
                            }
                            let mut c = self.nd(n).last;
                            while c != NIL {
                                stack.push(Frame::Enter(c, child_ns.clone()));
                                c = self.nd(c).prev;
                            }
                        }
                    }
                }
            }
            Ok(out)
        }

        #[allow(clippy::type_complexity)]
        fn serialize_enter(
            &self,
            n: u32,
            namespaces: &NsList,
            out: &mut Vec<u16>,
        ) -> Result<Option<(NsList, Option<Vec<u16>>)>, Vec<u16>> {
            match &self.nd(n).ext {
                Ext::Named(e) if self.kind(n) == Kind::Element => {
                    let node_name = &e.name;
                    let mut prefixed = node_name.clone();
                    if let Some(ns) = e.ns.as_deref().filter(|u| !u.is_empty())
                        && e.prefix().is_none()
                    {
                        let mut default_ns: Option<Vec<u16>> = None;
                        for &a in &e.attrs {
                            let an = self.named(a).expect("attribute");
                            if eq(&an.name, "xmlns") {
                                default_ns = an.value.clone();
                                break;
                            }
                        }
                        if default_ns.as_ref().is_none_or(|d| d.is_empty()) {
                            for entry in namespaces.iter() {
                                if entry.prefix.as_deref().is_some_and(|p| p.is_empty())
                                    && entry.namespace.as_deref() == Some(ns)
                                {
                                    default_ns = Some(ns.to_vec());
                                    break;
                                }
                            }
                        }
                        if default_ns.as_deref() != Some(ns) {
                            for entry in namespaces.iter() {
                                if entry.namespace.as_deref() == Some(ns) {
                                    if let Some(p) =
                                        entry.prefix.as_deref().filter(|p| !p.is_empty())
                                    {
                                        prefixed = ucat!(p, ":", node_name);
                                    }
                                    break;
                                }
                            }
                        }
                    }
                    out.push(u16::from(b'<'));
                    out.extend_from_slice(&prefixed);
                    let mut child_ns = namespaces.clone();
                    for &a in &e.attrs {
                        let an = self.named(a).expect("attribute");
                        if an.prefix().is_some_and(|p| eq(p, "xmlns")) {
                            child_ns = child_ns.push(NsEntry {
                                prefix: Some(an.local().to_vec()),
                                namespace: an.value.clone(),
                            });
                        } else if eq(&an.name, "xmlns") {
                            child_ns = child_ns.push(NsEntry {
                                prefix: Some(Vec::new()),
                                namespace: an.value.clone(),
                            });
                        }
                    }
                    for &a in &e.attrs {
                        let an = self.named(a).expect("attribute");
                        if let Some(uri) =
                            need_namespace_define(an.prefix(), an.ns.as_deref(), &child_ns)
                        {
                            let p = an.prefix().unwrap_or(&[]).to_vec();
                            let decl = if p.is_empty() {
                                w("xmlns")
                            } else {
                                ucat!("xmlns:", p)
                            };
                            add_serialized_attribute(out, &decl, Some(uri))?;
                            child_ns = child_ns.push(NsEntry {
                                prefix: Some(p),
                                namespace: Some(uri.to_vec()),
                            });
                        }
                        add_serialized_attribute(out, &an.name, an.value.as_deref())?;
                    }
                    if *node_name == prefixed
                        && let Some(uri) =
                            need_namespace_define(e.prefix(), e.ns.as_deref(), &child_ns)
                    {
                        let p = e.prefix().unwrap_or(&[]).to_vec();
                        let decl = if p.is_empty() {
                            w("xmlns")
                        } else {
                            ucat!("xmlns:", p)
                        };
                        add_serialized_attribute(out, &decl, Some(uri))?;
                        child_ns = child_ns.push(NsEntry {
                            prefix: Some(p),
                            namespace: Some(uri.to_vec()),
                        });
                    }
                    let mut can_close = self.nd(n).first == NIL;
                    if can_close && e.ns.as_deref() == Some(&NS_HTML[..]) {
                        can_close = is_html_void_element(node_name);
                    }
                    if can_close {
                        put(out, "/>");
                        return Ok(None);
                    }
                    out.push(u16::from(b'>'));
                    Ok(Some((child_ns, Some(prefixed))))
                }
                Ext::Named(a) => {
                    add_serialized_attribute(out, &a.name, a.value.as_deref())?;
                    Ok(None)
                }
                Ext::Doc(_) | Ext::None => Ok(Some((namespaces.clone(), None))),
                Ext::Data(d) => {
                    match self.kind(n) {
                        Kind::Text => {
                            for &u in d {
                                match u {
                                    0x3C => put(out, "&lt;"),
                                    0x26 => put(out, "&amp;"),
                                    0x3E => put(out, "&gt;"),
                                    _ => out.push(u),
                                }
                            }
                        }
                        Kind::CData => {
                            put(out, "<![CDATA[");
                            let mut i = 0;
                            while i < d.len() {
                                if starts_at(d, i, "]]>") {
                                    put(out, "]]]]><![CDATA[>");
                                    i += 3;
                                } else {
                                    out.push(d[i]);
                                    i += 1;
                                }
                            }
                            put(out, "]]>");
                        }
                        _ => out.extend_from_slice(&ucat!("<!--", d, "-->")),
                    }
                    Ok(None)
                }
                Ext::Pi(p) => {
                    out.extend_from_slice(&ucat!("<?", p.0, " ", p.1, "?>"));
                    Ok(None)
                }
                Ext::Doctype(d) => {
                    out.extend_from_slice(&ucat!("<!DOCTYPE ", d.name));
                    let sys_ok = !d.system_id.is_empty() && !eq(&d.system_id, ".");
                    if !d.public_id.is_empty() {
                        out.extend_from_slice(&ucat!(" PUBLIC ", d.public_id));
                        if sys_ok {
                            out.extend_from_slice(&ucat!(" ", d.system_id));
                        }
                    } else if sys_ok {
                        out.extend_from_slice(&ucat!(" SYSTEM ", d.system_id));
                    }
                    if !d.internal_subset.is_empty() {
                        out.extend_from_slice(&ucat!(" [", d.internal_subset, "]"));
                    }
                    out.push(u16::from(b'>'));
                    Ok(None)
                }
            }
        }
    }

    #[derive(Clone)]
    struct NsEntry {
        prefix: Option<Vec<u16>>,
        namespace: Option<Vec<u16>>,
    }

    struct NsCell {
        entry: NsEntry,
        up: NsList,
    }

    /// The visible namespaces of the serializer, newest first (xmldom copies an array per
    /// element and searches it backwards; a shared list gives the same answers in O(1)).
    #[derive(Clone, Default)]
    struct NsList(Option<Rc<NsCell>>);

    impl NsList {
        fn push(&self, entry: NsEntry) -> NsList {
            NsList(Some(Rc::new(NsCell {
                entry,
                up: self.clone(),
            })))
        }
        fn iter(&self) -> NsIter<'_> {
            NsIter(self.0.as_deref())
        }
    }

    impl Drop for NsList {
        fn drop(&mut self) {
            let mut cur = self.0.take();
            while let Some(rc) = cur {
                match Rc::try_unwrap(rc) {
                    Ok(mut cell) => cur = cell.up.0.take(),
                    Err(_) => break,
                }
            }
        }
    }

    struct NsIter<'a>(Option<&'a NsCell>);

    impl<'a> Iterator for NsIter<'a> {
        type Item = &'a NsEntry;
        fn next(&mut self) -> Option<&'a NsEntry> {
            let cell = self.0?;
            self.0 = cell.up.0.as_deref();
            Some(&cell.entry)
        }
    }

    fn put(out: &mut Vec<u16>, s: &str) {
        out.extend(s.encode_utf16());
    }

    enum Frame {
        Enter(u32, NsList),
        Exit(Vec<u16>),
    }

    /// `needNamespaceDefine`: the namespace to declare, if any.
    fn need_namespace_define<'a>(
        prefix: Option<&[u16]>,
        uri: Option<&'a [u16]>,
        visible: &NsList,
    ) -> Option<&'a [u16]> {
        let prefix = prefix.unwrap_or(&[]);
        let uri = uri.filter(|u| !u.is_empty())?;
        if (eq(prefix, "xml") && uri == NS_XML) || uri == NS_XMLNS {
            return None;
        }
        for entry in visible.iter() {
            if entry.prefix.as_deref() == Some(prefix) {
                return if entry.namespace.as_deref() != Some(uri) {
                    Some(uri)
                } else {
                    None
                };
            }
        }
        Some(uri)
    }

    fn add_serialized_attribute(
        out: &mut Vec<u16>,
        name: &[u16],
        value: Option<&[u16]>,
    ) -> Result<(), Vec<u16>> {
        let Some(value) = value else {
            return Err(w(
                "TypeError: Cannot read properties of undefined (reading 'replace')",
            ));
        };
        out.push(0x20);
        out.extend_from_slice(name);
        put(out, "=\"");
        for &u in value {
            match u {
                0x3C => put(out, "&lt;"),
                0x3E => put(out, "&gt;"),
                0x26 => put(out, "&amp;"),
                0x22 => put(out, "&quot;"),
                0x09 => put(out, "&#9;"),
                0x0A => put(out, "&#10;"),
                0x0D => put(out, "&#13;"),
                _ => out.push(u),
            }
        }
        out.push(0x22);
        Ok(())
    }

    // ------------------------------------------------------------------------------
    // handles

    pub struct Arena {
        state: Mutex<ArenaState>,
    }

    enum ArenaState {
        Live(Tree),
        Forward(Arc<Arena>, u32),
    }

    static MERGE_LOCK: Mutex<()> = Mutex::new(());

    fn lock(arena: &Arena) -> MutexGuard<'_, ArenaState> {
        arena.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn merge(a: &Arc<Arena>, b: &Arc<Arena>) {
        let _serial = MERGE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if Arc::ptr_eq(a, b) {
            return;
        }
        let mut ga = lock(a);
        let mut gb = lock(b);
        let (ArenaState::Live(ta), ArenaState::Live(tb)) = (&mut *ga, &mut *gb) else {
            return;
        };
        if ta.nodes.len() >= tb.nodes.len() {
            let off = ta.absorb(::std::mem::take(tb));
            *gb = ArenaState::Forward(a.clone(), off);
        } else {
            let off = tb.absorb(::std::mem::take(ta));
            *ga = ArenaState::Forward(b.clone(), off);
        }
    }

    /// A DOM node handle. Equality is node identity.
    #[derive(Clone)]
    pub struct Node {
        arena: Arc<Arena>,
        id: u32,
    }

    impl PartialEq for Node {
        fn eq(&self, other: &Self) -> bool {
            let (a, i) = self.resolve();
            let (b, j) = other.resolve();
            Arc::ptr_eq(&a, &b) && i == j
        }
    }

    impl Eq for Node {}

    impl fmt::Debug for Node {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            let (_, id) = self.resolve();
            write!(
                f,
                "Node({}, #{id})",
                String::from_utf16_lossy(&self.node_name())
            )
        }
    }

    fn handle(arena: &Arc<Arena>, id: u32) -> Node {
        Node {
            arena: arena.clone(),
            id,
        }
    }

    fn handle_opt(arena: &Arc<Arena>, id: u32) -> Option<Node> {
        opt(id).map(|id| handle(arena, id))
    }

    fn handles(arena: &Arc<Arena>, ids: &[u32]) -> Vec<Node> {
        ids.iter().map(|&id| handle(arena, id)).collect()
    }

    fn new_arena(tree: Tree) -> Arc<Arena> {
        Arc::new(Arena {
            state: Mutex::new(ArenaState::Live(tree)),
        })
    }

    impl Node {
        fn resolve(&self) -> (Arc<Arena>, u32) {
            let mut arena = self.arena.clone();
            let mut id = self.id;
            loop {
                let next = match &*lock(&arena) {
                    ArenaState::Live(_) => None,
                    ArenaState::Forward(a, off) => Some((a.clone(), *off)),
                };
                match next {
                    None => return (arena, id),
                    Some((a, off)) => {
                        arena = a;
                        id += off;
                    }
                }
            }
        }

        fn with<R>(&self, f: impl FnOnce(&Arc<Arena>, &mut Tree, u32) -> R) -> R {
            let mut f = Some(f);
            loop {
                let (arena, id) = self.resolve();
                let mut guard = lock(&arena);
                if let ArenaState::Live(tree) = &mut *guard
                    && let Some(f) = f.take()
                {
                    return f(&arena, tree, id);
                }
            }
        }

        fn with_many<R>(nodes: &[&Node], f: impl FnOnce(&Arc<Arena>, &mut Tree, &[u32]) -> R) -> R {
            let mut f = Some(f);
            loop {
                let resolved: Vec<(Arc<Arena>, u32)> = nodes.iter().map(|n| n.resolve()).collect();
                let first = resolved[0].0.clone();
                if let Some((other, _)) = resolved.iter().find(|(a, _)| !Arc::ptr_eq(a, &first)) {
                    merge(&first, other);
                    continue;
                }
                let mut guard = lock(&first);
                if let ArenaState::Live(tree) = &mut *guard
                    && let Some(f) = f.take()
                {
                    let ids: Vec<u32> = resolved.iter().map(|r| r.1).collect();
                    return f(&first, tree, &ids);
                }
            }
        }

        fn kind(&self) -> Kind {
            self.with(|_, t, id| t.kind(id))
        }

        fn link(&self, pick: impl FnOnce(&NodeData) -> u32) -> Option<Node> {
            self.with(|a, t, id| handle_opt(a, pick(t.nd(id))))
        }

        /// The document new nodes created through `self` belong to.
        fn factory_doc(t: &Tree, id: u32) -> u32 {
            if t.kind(id) == Kind::Document || t.nd(id).owner == NIL {
                id
            } else {
                t.nd(id).owner
            }
        }

        // ------------------------------------------------------------ properties

        pub fn node_type(&self) -> u16 {
            self.kind().node_type()
        }
        pub fn node_name(&self) -> Vec<u16> {
            self.with(|_, t, id| t.node_name(id))
        }
        /// `tagName` (elements only).
        pub fn tag_name(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| (t.kind(id) == Kind::Element).then(|| t.node_name(id)))
        }
        /// `name` of attributes and document types.
        pub fn name(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| {
                matches!(t.kind(id), Kind::Attribute | Kind::DocumentType).then(|| t.node_name(id))
            })
        }
        pub fn local_name(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| t.named(id).map(|n| n.local().to_vec()))
        }
        pub fn namespace_uri(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| {
                t.named(id)
                    .and_then(|n| n.ns.as_deref().map(<[u16]>::to_vec))
            })
        }
        pub fn prefix(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| t.named(id).and_then(|n| n.prefix().map(<[u16]>::to_vec)))
        }
        /// `value` of attributes (`undefined` until set).
        pub fn value(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| t.attr_value(id).map(<[u16]>::to_vec))
        }
        /// `attr.value = v` (attributes only; `nodeValue` is left unchanged, as in xmldom).
        pub fn set_value(&self, value: &[u16]) {
            self.with(|_, t, id| t.set_attr_value_only(id, value.to_vec()))
        }
        pub fn node_value(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| t.node_value(id))
        }
        pub fn set_node_value(&self, value: &[u16]) {
            self.with(|_, t, id| t.set_node_value(id, value.to_vec()))
        }
        pub fn text_content(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| t.text_content(id))
        }
        pub fn set_text_content(&self, value: &[u16]) {
            self.with(|_, t, id| t.set_text_content(id, value))
        }
        /// `data` of character data and processing instructions.
        pub fn data(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| t.data(id))
        }
        pub fn set_data(&self, value: &[u16]) {
            self.with(|_, t, id| {
                if !t.set_char_data(id, value.to_vec()) {
                    t.extra.entry(id).or_default().data = Some(value.to_vec());
                }
            })
        }
        /// `length` of character data.
        pub fn length(&self) -> Option<usize> {
            self.with(|_, t, id| t.char_data(id).map(<[u16]>::len))
        }
        pub fn append_data(&self, value: &[u16]) {
            self.with(|_, t, id| {
                if let Some(d) = t.char_data(id) {
                    let joined = ucat!(d, value);
                    t.set_char_data(id, joined);
                }
            })
        }
        /// `target` of processing instructions.
        pub fn target(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| (t.kind(id) == Kind::Pi).then(|| t.node_name(id)))
        }
        pub fn public_id(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| match &t.nd(id).ext {
                Ext::Doctype(d) => Some(d.public_id.clone()),
                _ => None,
            })
        }
        pub fn system_id(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| match &t.nd(id).ext {
                Ext::Doctype(d) => Some(d.system_id.clone()),
                _ => None,
            })
        }
        pub fn internal_subset(&self) -> Option<Vec<u16>> {
            self.with(|_, t, id| match &t.nd(id).ext {
                Ext::Doctype(d) => Some(d.internal_subset.clone()),
                _ => None,
            })
        }

        // ------------------------------------------------------------ navigation

        pub fn parent_node(&self) -> Option<Node> {
            self.link(|n| n.parent)
        }
        pub fn parent_element(&self) -> Option<Node> {
            self.with(|a, t, id| {
                let p = t.nd(id).parent;
                if p != NIL && t.kind(p) == Kind::Element {
                    Some(handle(a, p))
                } else {
                    None
                }
            })
        }
        pub fn first_child(&self) -> Option<Node> {
            self.link(|n| n.first)
        }
        pub fn last_child(&self) -> Option<Node> {
            self.link(|n| n.last)
        }
        pub fn next_sibling(&self) -> Option<Node> {
            self.link(|n| n.next)
        }
        pub fn previous_sibling(&self) -> Option<Node> {
            self.link(|n| n.prev)
        }
        /// Always `None`: xmldom 0.9.12 does not implement `firstElementChild`, so it
        /// reads as `undefined` on every node.
        pub fn first_element_child(&self) -> Option<Node> {
            None
        }
        /// `ownerDocument` (a document is its own owner in xmldom).
        pub fn owner_document(&self) -> Option<Node> {
            self.link(|n| n.owner)
        }
        pub fn owner_element(&self) -> Option<Node> {
            self.with(|a, t, id| t.named(id).and_then(|n| handle_opt(a, n.owner_element)))
        }
        pub fn document_element(&self) -> Option<Node> {
            self.with(|a, t, id| {
                t.doc_data(id)
                    .and_then(|d| handle_opt(a, d.document_element))
            })
        }
        pub fn doctype(&self) -> Option<Node> {
            self.with(|a, t, id| t.doc_data(id).and_then(|d| handle_opt(a, d.doctype)))
        }
        /// Snapshot of `childNodes` (the NodeList exactly as xmldom maintains it).
        pub fn child_nodes(&self) -> Vec<Node> {
            self.with(|a, t, id| handles(a, &t.child_list(id)))
        }
        pub fn child_nodes_length(&self) -> usize {
            self.with(|_, t, id| t.nd(id).slots_len as usize)
        }
        /// `childNodes.item(i)`.
        pub fn child_nodes_item(&self, index: usize) -> Option<Node> {
            self.with(|a, t, id| {
                let n = t.nd(id);
                if index < n.slots_len as usize {
                    handle_opt(a, n.slots[index])
                } else {
                    None
                }
            })
        }
        /// `childNodes[i]` (may see entries past `length` that xmldom leaves behind).
        pub fn child_nodes_index(&self, index: usize) -> Option<Node> {
            self.with(|a, t, id| t.nd(id).slots.get(index).and_then(|&c| handle_opt(a, c)))
        }
        /// Snapshot of `children` (element children).
        pub fn children(&self) -> Vec<Node> {
            self.with(|a, t, id| handles(a, &t.element_children(id)))
        }
        pub fn children_length(&self) -> usize {
            self.with(|_, t, id| t.element_children(id).len())
        }
        pub fn children_item(&self, index: usize) -> Option<Node> {
            self.with(|a, t, id| t.element_children(id).get(index).map(|&c| handle(a, c)))
        }
        /// The live `children` list.
        pub fn children_live(&self) -> LiveNodeList {
            LiveNodeList {
                root: self.clone(),
                filter: ListFilter::Children,
            }
        }
        pub fn has_child_nodes(&self) -> bool {
            self.with(|_, t, id| t.nd(id).first != NIL)
        }
        pub fn contains(&self, other: Option<&Node>) -> bool {
            let Some(other) = other else { return false };
            Node::with_many(&[self, other], |_, t, ids| {
                let mut p = ids[1];
                while p != NIL {
                    if p == ids[0] {
                        return true;
                    }
                    p = t.nd(p).parent;
                }
                false
            })
        }
        pub fn is_same_node(&self, other: Option<&Node>) -> bool {
            other.is_some_and(|o| o == self)
        }
        pub fn get_root_node(&self) -> Node {
            self.with(|a, t, id| {
                let mut p = id;
                while t.nd(p).parent != NIL {
                    p = t.nd(p).parent;
                }
                handle(a, p)
            })
        }
        pub fn is_connected(&self) -> bool {
            self.get_root_node().node_type() == 9
        }

        // ------------------------------------------------------------ attributes

        /// Snapshot of `attributes` (`None` for non-elements, where it is null/undefined).
        pub fn attributes(&self) -> Option<Vec<Node>> {
            self.with(|a, t, id| (t.kind(id) == Kind::Element).then(|| handles(a, t.attrs(id))))
        }
        pub fn attributes_length(&self) -> Option<usize> {
            self.with(|_, t, id| (t.kind(id) == Kind::Element).then(|| t.attrs(id).len()))
        }
        pub fn attributes_item(&self, index: usize) -> Option<Node> {
            self.with(|a, t, id| t.attrs(id).get(index).map(|&x| handle(a, x)))
        }
        pub fn has_attributes(&self) -> bool {
            self.with(|_, t, id| !t.attrs(id).is_empty())
        }
        pub fn get_attribute_node(&self, name: &[u16]) -> Option<Node> {
            self.with(|a, t, id| t.get_named_item(id, name).map(|x| handle(a, x)))
        }
        pub fn get_attribute_node_ns(&self, ns: Option<&[u16]>, local: &[u16]) -> Option<Node> {
            self.with(|a, t, id| t.get_named_item_ns(id, ns, local).map(|x| handle(a, x)))
        }
        pub fn get_attribute(&self, name: &[u16]) -> Option<Vec<u16>> {
            self.with(|_, t, id| {
                t.get_named_item(id, name)
                    .and_then(|x| t.attr_value(x).map(<[u16]>::to_vec))
            })
        }
        pub fn get_attribute_ns(&self, ns: Option<&[u16]>, local: &[u16]) -> Option<Vec<u16>> {
            self.with(|_, t, id| {
                t.get_named_item_ns(id, ns, local)
                    .and_then(|x| t.attr_value(x).map(<[u16]>::to_vec))
            })
        }
        pub fn has_attribute(&self, name: &[u16]) -> bool {
            self.with(|_, t, id| t.get_named_item(id, name).is_some())
        }
        pub fn has_attribute_ns(&self, ns: Option<&[u16]>, local: &[u16]) -> bool {
            self.with(|_, t, id| t.get_named_item_ns(id, ns, local).is_some())
        }
        pub fn set_attribute(&self, name: &[u16], value: &[u16]) {
            self.with(|_, t, id| t.set_attribute(id, name, value))
        }
        pub fn set_attribute_ns(
            &self,
            ns: Option<&[u16]>,
            qname: &[u16],
            value: &[u16],
        ) -> Result<(), DomException> {
            self.with(|_, t, id| t.set_attribute_ns(id, ns, qname, value))
        }
        pub fn remove_attribute(&self, name: &[u16]) {
            self.with(|_, t, id| {
                if let Some(a) = t.get_named_item(id, name) {
                    // Cannot fail: the attribute was just found by its name.
                    let _ = t.remove_attribute_node(id, a);
                }
            })
        }
        pub fn remove_attribute_ns(&self, ns: Option<&[u16]>, local: &[u16]) {
            self.with(|_, t, id| {
                if let Some(a) = t.get_named_item_ns(id, ns, local) {
                    let _ = t.remove_attribute_node(id, a);
                }
            })
        }
        pub fn set_attribute_node(&self, attr: &Node) -> Result<Option<Node>, DomException> {
            Node::with_many(&[self, attr], |a, t, ids| {
                Ok(t.set_named_item(ids[0], ids[1])?.map(|x| handle(a, x)))
            })
        }
        pub fn remove_attribute_node(&self, attr: &Node) -> Result<Node, DomException> {
            Node::with_many(&[self, attr], |a, t, ids| {
                Ok(handle(a, t.remove_attribute_node(ids[0], ids[1])?))
            })
        }
        pub fn get_elements_by_tag_name(&self, name: &[u16]) -> LiveNodeList {
            LiveNodeList {
                root: self.clone(),
                filter: ListFilter::TagName(name.to_vec()),
            }
        }
        pub fn get_elements_by_tag_name_ns(
            &self,
            ns: Option<&[u16]>,
            local: &[u16],
        ) -> LiveNodeList {
            LiveNodeList {
                root: self.clone(),
                filter: ListFilter::TagNameNs(ns.map(<[u16]>::to_vec), local.to_vec()),
            }
        }

        // ------------------------------------------------------------ mutation

        pub fn append_child(&self, child: &Node) -> Result<Node, DomException> {
            self.insert_before(child, None)
        }
        pub fn insert_before(
            &self,
            child: &Node,
            reference: Option<&Node>,
        ) -> Result<Node, DomException> {
            let mut nodes = vec![self, child];
            nodes.extend(reference);
            Node::with_many(&nodes, |a, t, ids| {
                Ok(handle(
                    a,
                    t.insert_before(ids[0], ids[1], ids.get(2).copied())?,
                ))
            })
        }
        pub fn remove_child(&self, child: &Node) -> Result<Node, DomException> {
            Node::with_many(&[self, child], |a, t, ids| {
                Ok(handle(a, t.remove_child(ids[0], ids[1])?))
            })
        }
        /// `replaceChild` (returns `undefined` in xmldom).
        pub fn replace_child(
            &self,
            new_child: &Node,
            old_child: &Node,
        ) -> Result<(), DomException> {
            Node::with_many(&[self, new_child, old_child], |_, t, ids| {
                t.replace_child(ids[0], ids[1], ids[2])
            })
        }
        pub fn clone_node(&self, deep: bool) -> Node {
            self.with(|a, t, id| {
                let owner = t.nd(id).owner;
                handle(
                    a,
                    t.clone_node(if owner == NIL { id } else { owner }, id, deep),
                )
            })
        }
        pub fn normalize(&self) {
            self.with(|_, t, id| t.normalize(id))
        }
        pub fn lookup_namespace_uri(&self, prefix: Option<&[u16]>) -> Option<Vec<u16>> {
            self.with(|_, t, id| t.lookup_namespace_uri(id, prefix))
        }
        pub fn lookup_prefix(&self, ns: Option<&[u16]>) -> Option<Vec<u16>> {
            self.with(|_, t, id| t.lookup_prefix(id, ns))
        }
        pub fn is_default_namespace(&self, ns: Option<&[u16]>) -> bool {
            self.lookup_prefix(ns).is_none()
        }

        // ------------------------------------------------------------ document factories
        // (called on the document; on another node they use its owner document)

        pub fn create_element(&self, tag_name: &[u16]) -> Node {
            self.with(|a, t, id| {
                let doc = Self::factory_doc(t, id);
                handle(a, t.create_element(doc, tag_name))
            })
        }
        pub fn create_element_ns(
            &self,
            ns: Option<&[u16]>,
            qname: &[u16],
        ) -> Result<Node, DomException> {
            self.with(|a, t, id| {
                let doc = Self::factory_doc(t, id);
                Ok(handle(a, t.create_element_ns(doc, arc_ns(ns), qname)?))
            })
        }
        pub fn create_attribute(&self, name: &[u16]) -> Result<Node, DomException> {
            if !is_qname(name) {
                return Err(DomException::new(
                    INVALID_CHARACTER,
                    ucat!("invalid character in name \"", name, "\""),
                ));
            }
            Ok(self.with(|a, t, id| {
                let doc = Self::factory_doc(t, id);
                handle(a, t.create_attribute_raw(doc, name))
            }))
        }
        pub fn create_attribute_ns(
            &self,
            ns: Option<&[u16]>,
            qname: &[u16],
        ) -> Result<Node, DomException> {
            self.with(|a, t, id| {
                let doc = Self::factory_doc(t, id);
                Ok(handle(a, t.create_attribute_ns(doc, arc_ns(ns), qname)?))
            })
        }
        pub fn create_text_node(&self, data: &[u16]) -> Node {
            self.with(|a, t, id| {
                let doc = Self::factory_doc(t, id);
                handle(a, t.create_char_data(doc, Kind::Text, data))
            })
        }
        pub fn create_comment(&self, data: &[u16]) -> Node {
            self.with(|a, t, id| {
                let doc = Self::factory_doc(t, id);
                handle(a, t.create_char_data(doc, Kind::Comment, data))
            })
        }
        pub fn create_cdata_section(&self, data: &[u16]) -> Result<Node, DomException> {
            self.with(|a, t, id| {
                let doc = Self::factory_doc(t, id);
                Ok(handle(a, t.create_cdata(doc, data)?))
            })
        }
        pub fn create_processing_instruction(&self, target: &[u16], data: &[u16]) -> Node {
            self.with(|a, t, id| {
                let doc = Self::factory_doc(t, id);
                handle(a, t.create_pi(doc, target, data))
            })
        }
        pub fn create_document_fragment(&self) -> Node {
            self.with(|a, t, id| {
                let doc = Self::factory_doc(t, id);
                handle(a, t.create_fragment(doc))
            })
        }
        /// `document.importNode(node, deep)`.
        pub fn import_node(&self, node: &Node, deep: bool) -> Result<Node, DomException> {
            Node::with_many(&[self, node], |a, t, ids| {
                let doc = Self::factory_doc(t, ids[0]);
                Ok(handle(a, t.import_node(doc, ids[1], deep)?))
            })
        }
    }

    /// A live NodeList (`getElementsByTagName(NS)`, `children`): every read recomputes it.
    #[derive(Clone, Debug)]
    pub struct LiveNodeList {
        root: Node,
        filter: ListFilter,
    }

    #[derive(Clone, Debug)]
    enum ListFilter {
        TagName(Vec<u16>),
        TagNameNs(Option<Vec<u16>>, Vec<u16>),
        Children,
    }

    impl LiveNodeList {
        fn ids(&self, t: &Tree, id: u32) -> Vec<u32> {
            match &self.filter {
                ListFilter::TagName(name) => t.elements_by_tag_name(id, name),
                ListFilter::TagNameNs(ns, local) => {
                    t.elements_by_tag_name_ns(id, ns.as_deref(), local)
                }
                ListFilter::Children => t.element_children(id),
            }
        }
        pub fn to_vec(&self) -> Vec<Node> {
            self.root.with(|a, t, id| handles(a, &self.ids(t, id)))
        }
        pub fn length(&self) -> usize {
            self.root.with(|_, t, id| self.ids(t, id).len())
        }
        pub fn item(&self, index: usize) -> Option<Node> {
            self.root
                .with(|a, t, id| self.ids(t, id).get(index).map(|&x| handle(a, x)))
        }
    }

    /// `new DOMImplementation().createDocument(namespace, qualifiedName)` (no doctype).
    pub fn create_document(
        ns: Option<&[u16]>,
        qualified_name: &[u16],
    ) -> Result<Node, DomException> {
        let content_type = match ns {
            Some(n) if n == NS_HTML => CT_XHTML,
            Some(n) if n == NS_SVG => CT_SVG,
            _ => CT_XML,
        };
        let mut tree = Tree::default();
        let doc = tree.new_document(content_type);
        if !qualified_name.is_empty() {
            let root = tree.create_element_ns(doc, arc_ns(ns), qualified_name)?;
            tree.insert_before(doc, root, None)?;
        }
        Ok(handle(&new_arena(tree), doc))
    }

    /// `new XMLSerializer().serializeToString(node)`.
    ///
    /// # Panics
    ///
    /// Where xmldom throws a `TypeError`: an attribute whose `value` was never set.
    pub fn serialize(node: &Node) -> Vec<u16> {
        match try_serialize(node) {
            Ok(s) => s,
            Err(e) => panic!("{}", String::from_utf16_lossy(&e)),
        }
    }

    /// `serializeToString`, returning the text of the `TypeError` xmldom would throw.
    pub fn try_serialize(node: &Node) -> Result<Vec<u16>, Vec<u16>> {
        node.with(|_, t, id| t.serialize(id))
    }

    // ------------------------------------------------------------------------------
    // dom-parser.js + sax.js

    /// xmldom's default `normalizeLineEndings`.
    pub fn normalize_line_endings(input: &[u16]) -> Vec<u16> {
        let mut out = Vec::with_capacity(input.len());
        let mut i = 0;
        while i < input.len() {
            let u = input[i];
            if u == 0x0D && matches!(input.get(i + 1), Some(0x0A | 0x85)) {
                out.push(0x0A);
                i += 2;
                continue;
            }
            out.push(if matches!(u, 0x0D | 0x85 | 0x2028 | 0x2029) {
                0x0A
            } else {
                u
            });
            i += 1;
        }
        out
    }

    /// `new DOMParser({ locator: false, normalizeLineEndings, onError })
    ///     .parseFromString(source, 'application/xml')`.
    ///
    /// `normalize` `None` uses xmldom's default line-ending normalization. Returns the
    /// Document, or the `ParseError` xmldom throws.
    pub fn parse(
        source: &[u16],
        normalize: Option<&LineEndings>,
        on_error: &mut dyn FnMut(Level, &[u16]),
    ) -> Result<Node, ParseError> {
        parse_with_throwing_handler(source, normalize, &mut |level, message| {
            on_error(level, message);
            Ok(())
        })
    }

    /// Like [`parse`], for an `onError` that may throw: `Err(text)` stands for a thrown
    /// value whose `String(value)` is `text`; xmldom then throws
    /// `ParseError('Reporting <level> "<message>" caused <text>')`.
    pub fn parse_with_throwing_handler(
        source: &[u16],
        normalize: Option<&LineEndings>,
        on_error: &mut ThrowingHandler<'_>,
    ) -> Result<Node, ParseError> {
        let src = match normalize {
            Some(f) => f(source),
            None => normalize_line_endings(source),
        };
        let mut parser = Parser::new(Reporter { on_error });
        parser.run(&src)?;
        if parser.tree.document_element(parser.doc) == NIL {
            return Err(parser.rep.fatal(w("missing root element"), None));
        }
        Ok(handle(&new_arena(parser.tree), parser.doc))
    }

    /// A custom `normalizeLineEndings` option.
    pub type LineEndings = dyn Fn(&[u16]) -> Vec<u16>;

    /// An `onError` callback that may throw (see [`parse_with_throwing_handler`]).
    pub type ThrowingHandler<'a> = dyn FnMut(Level, &[u16]) -> Result<(), Vec<u16>> + 'a;

    type NsDecl = (Vec<u16>, Option<Arc<[u16]>>);

    struct Reporter<'a> {
        on_error: &'a mut ThrowingHandler<'a>,
    }

    impl Reporter<'_> {
        fn report(&mut self, level: Level, message: &[u16]) -> Result<(), ParseError> {
            (self.on_error)(level, message).map_err(|thrown| ParseError {
                message: ucat!(
                    "Reporting ",
                    level.as_str(),
                    " \"",
                    message,
                    "\" caused ",
                    thrown
                ),
                cause: None,
            })
        }
        fn fatal(&mut self, message: Vec<u16>, cause: Option<DomException>) -> ParseError {
            match self.report(Level::FatalError, &message) {
                Err(e) => e,
                Ok(()) => ParseError { message, cause },
            }
        }
    }

    /// What escapes the `try` block of the sax loop.
    enum Exc {
        Parse(ParseError),
        Dom(DomException),
        /// Any other thrown value, as `String(e)`.
        Other(Vec<u16>),
    }

    impl From<ParseError> for Exc {
        fn from(e: ParseError) -> Self {
            Exc::Parse(e)
        }
    }

    impl From<DomException> for Exc {
        fn from(e: DomException) -> Self {
            Exc::Dom(e)
        }
    }

    fn type_error(message: &str) -> Exc {
        Exc::Other(ucat!("TypeError: ", message))
    }

    fn error(message: Vec<u16>) -> Exc {
        Exc::Other(ucat!("Error: ", message))
    }

    struct SaxAttr {
        qname: Vec<u16>,
        value: Vec<u16>,
        prefix: Option<Vec<u16>>,
        uri: Option<Arc<[u16]>>,
    }

    #[derive(Default)]
    struct ElementAttributes {
        tag_name: Vec<u16>,
        closed: bool,
        attrs: Vec<SaxAttr>,
        names: Option<HashSet<Vec<u16>>>,
    }

    impl ElementAttributes {
        fn has(&self, qname: &[u16]) -> bool {
            match &self.names {
                Some(set) => set.contains(qname),
                None => self.attrs.iter().any(|a| a.qname == qname),
            }
        }
        fn set_tag_name(&mut self, name: &[u16]) -> Result<(), Exc> {
            if !is_qname(name) {
                return Err(error(ucat!("invalid tagName:", name)));
            }
            self.tag_name = name.to_vec();
            Ok(())
        }
        fn add_value(&mut self, qname: Vec<u16>, value: Vec<u16>) -> Result<(), Exc> {
            if !is_qname(&qname) {
                return Err(error(ucat!("invalid attribute:", qname)));
            }
            if let Some(set) = &mut self.names {
                set.insert(qname.clone());
            } else if self.attrs.len() >= 16 {
                let mut set: HashSet<Vec<u16>> =
                    self.attrs.iter().map(|a| a.qname.clone()).collect();
                set.insert(qname.clone());
                self.names = Some(set);
            }
            self.attrs.push(SaxAttr {
                qname,
                value,
                prefix: None,
                uri: None,
            });
            Ok(())
        }
    }

    const S_TAG: u8 = 0;
    const S_ATTR: u8 = 1;
    const S_ATTR_SPACE: u8 = 2;
    const S_EQ: u8 = 3;
    const S_ATTR_NOQUOT_VALUE: u8 = 4;
    const S_ATTR_END: u8 = 5;
    const S_TAG_SPACE: u8 = 6;
    const S_TAG_CLOSE: u8 = 7;

    fn to_int32(x: f64) -> i64 {
        if !x.is_finite() {
            return 0;
        }
        let m = x.trunc().rem_euclid(4_294_967_296.0);
        let m = if m >= 2_147_483_648.0 {
            m - 4_294_967_296.0
        } else {
            m
        };
        m as i64
    }

    /// `parseInt(digits)` / `parseInt('0x' + hex)` for a character reference.
    fn parse_char_ref_value(digits: &[u16], hex: bool) -> f64 {
        if !hex {
            return String::from_utf16_lossy(digits)
                .parse::<f64>()
                .unwrap_or(f64::NAN);
        }
        let start = digits
            .iter()
            .position(|&u| u != u16::from(b'0'))
            .unwrap_or(digits.len());
        let digits = &digits[start..];
        let value = |u: u16| u128::from((u as u8 as char).to_digit(16).unwrap_or(0));
        if digits.len() <= 32 {
            return digits.iter().fold(0u128, |acc, &u| (acc << 4) | value(u)) as f64;
        }
        let mut head = digits[..30]
            .iter()
            .fold(0u128, |acc, &u| (acc << 4) | value(u));
        if digits[30..].iter().any(|&u| u != u16::from(b'0')) {
            head |= 1;
        }
        (head as f64) * 2f64.powi(4 * (digits.len() as i32 - 30))
    }

    /// `fixedFromCharCode`.
    fn from_char_code(code: f64) -> Vec<u16> {
        if code > 65535.0 {
            let code = to_int32(code - 65536.0);
            let hi = (0xD800 + (code >> 10)).rem_euclid(65536) as u16;
            let lo = (0xDC00 + (code & 0x3FF)) as u16;
            vec![hi, lo]
        } else {
            vec![to_int32(code).rem_euclid(65536) as u16]
        }
    }

    fn is_word(u: u16) -> bool {
        is_ascii_alpha(u) || is_ascii_digit(u) || u == u16::from(b'_')
    }

    struct Parser<'a> {
        rep: Reporter<'a>,
        tree: Tree,
        doc: u32,
        current: Option<u32>,
        cdata: bool,
        start: usize,
        unclosed: Vec<Vec<u16>>,
        /// The parse stack: each entry is the length of `decls` visible in its scope.
        stack: Vec<usize>,
        decls: Vec<NsDecl>,
        interned: HashMap<Vec<u16>, Arc<[u16]>>,
        xmlns: Arc<[u16]>,
    }

    impl<'a> Parser<'a> {
        fn new(rep: Reporter<'a>) -> Self {
            let mut tree = Tree::default();
            let doc = tree.new_document(CT_XML);
            let xml: Arc<[u16]> = Arc::from(&NS_XML[..]);
            Parser {
                rep,
                tree,
                doc,
                current: None,
                cdata: false,
                start: 0,
                unclosed: Vec::new(),
                stack: Vec::new(),
                decls: vec![(Vec::new(), None), (w("xml"), Some(xml))],
                interned: HashMap::new(),
                xmlns: Arc::from(&NS_XMLNS[..]),
            }
        }

        fn intern(&mut self, value: &[u16]) -> Arc<[u16]> {
            if let Some(a) = self.interned.get(value) {
                return a.clone();
            }
            let a: Arc<[u16]> = Arc::from(value);
            self.interned.insert(value.to_vec(), a.clone());
            a
        }

        fn lookup(&self, prefix: &[u16]) -> Option<Arc<[u16]>> {
            self.decls
                .iter()
                .rev()
                .find(|(k, _)| k.as_slice() == prefix)
                .and_then(|(_, v)| v.clone())
        }

        fn run(&mut self, src: &[u16]) -> Result<(), ParseError> {
            if src.contains(&0xFFFD) {
                self.rep.report(
                    Level::Warning,
                    &w("Unicode replacement character detected, source encoding issues?"),
                )?;
            }
            self.sax_loop(src)?;
            self.tree.normalize(self.doc);
            Ok(())
        }

        fn dom_fatal(&mut self, d: DomException) -> ParseError {
            let message = ucat!("Error constructing the DOM: ", d.name, ": ", d.message);
            self.rep.fatal(message, Some(d))
        }

        fn sax_loop(&mut self, src: &[u16]) -> Result<(), ParseError> {
            self.stack.push(self.decls.len());
            loop {
                let tag_start = index_of(src, u16::from(b'<'), self.start);
                let end: isize = match self.step(src, tag_start) {
                    Ok(Some(e)) => e,
                    Ok(None) => return Ok(()),
                    Err(Exc::Parse(e)) => return Err(e),
                    Err(Exc::Dom(d)) => return Err(self.dom_fatal(d)),
                    Err(Exc::Other(m)) => {
                        self.rep
                            .report(Level::Error, &ucat!("element parse error: ", m))?;
                        -1
                    }
                };
                if end > self.start as isize {
                    self.start = end as usize;
                } else {
                    let to = tag_start.map_or(0, |t| t.max(self.start)) + 1;
                    match self.append_text(src, to) {
                        Ok(()) => {}
                        Err(Exc::Parse(e)) => return Err(e),
                        Err(Exc::Dom(d)) => return Err(self.dom_fatal(d)),
                        Err(Exc::Other(m)) => {
                            return Err(ParseError {
                                message: m,
                                cause: None,
                            });
                        }
                    }
                }
            }
        }

        fn fatal(&mut self, message: Vec<u16>) -> Exc {
            Exc::Parse(self.rep.fatal(message, None))
        }

        fn step(&mut self, src: &[u16], tag_start: Option<usize>) -> Result<Option<isize>, Exc> {
            let Some(ts) = tag_start else {
                if !self.unclosed.is_empty() {
                    let mut names = Vec::new();
                    for (i, n) in self.unclosed.iter().enumerate() {
                        if i > 0 {
                            names.extend_from_slice(&w(", "));
                        }
                        names.extend_from_slice(n);
                    }
                    return Err(self.fatal(ucat!("unclosed xml tag(s): ", names)));
                }
                let rest = &src[self.start.min(src.len())..];
                if !rest.iter().all(|u| is_js_space(*u)) {
                    if self.tree.document_element(self.doc) != NIL {
                        self.rep
                            .report(Level::Error, &w("Extra content at the end of the document"))?;
                        return Ok(None);
                    }
                    let text = self.tree.create_char_data(self.doc, Kind::Text, rest);
                    self.tree.insert_before(self.doc, text, None)?;
                    self.current = Some(text);
                }
                return Ok(None);
            };
            if ts > self.start {
                if self.unclosed.is_empty() {
                    let stripped: Vec<u16> = src[self.start..ts]
                        .iter()
                        .copied()
                        .filter(|u| !is_s(*u))
                        .collect();
                    if !stripped.is_empty() {
                        self.rep.report(
                            Level::Error,
                            &ucat!("Unexpected content outside root element: '", stripped, "'"),
                        )?;
                    }
                }
                self.append_text(src, ts)?;
            }
            match src.get(ts + 1).copied() {
                Some(0x2F) => self.end_tag(src, ts),
                Some(0x3F) => self.processing_instruction(src, ts).map(Some),
                Some(0x21) => self.doctype_comment_or_cdata(src, ts).map(Some),
                _ => {
                    let Some(&ns_len) = self.stack.last() else {
                        return Err(type_error(
                            "Cannot read properties of undefined (reading 'currentNSMap')",
                        ));
                    };
                    let mut el = ElementAttributes::default();
                    let end = self.parse_element_start_part(src, ts, &mut el)?;
                    if !el.closed {
                        self.unclosed.push(el.tag_name.clone());
                    }
                    if self.append_element(&mut el, ns_len)? {
                        self.stack.push(self.decls.len());
                    }
                    Ok(Some(end as isize + 1))
                }
            }
        }

        fn end_tag(&mut self, src: &[u16], ts: usize) -> Result<Option<isize>, Exc> {
            let end = index_of(src, u16::from(b'>'), ts + 2);
            let raw = &src[ts + 2..end.unwrap_or(src.len())];
            if raw.is_empty() {
                return Err(self.fatal(w("end tag name missing")));
            }
            let name_len = match end.and_then(|_| end_tag_strict(raw)) {
                Some(n) => n,
                None => {
                    match end.and_then(|_| leading_qname(raw)) {
                        Some(n) if end_tag_multiline(raw) => {
                            self.rep.report(
                            Level::Error,
                            &ucat!("end tag name is followed by a line break and trailing content: \"", raw, "\""),
                        )?;
                            n
                        }
                        _ => {
                            return Err(self.fatal(ucat!(
                                "end tag name contains invalid characters: \"",
                                raw,
                                "\""
                            )));
                        }
                    }
                }
            };
            let name = &raw[..name_len];
            let doc_element = self.tree.document_element(self.doc);
            if self.current.is_none() && doc_element == NIL {
                return Ok(None);
            }
            let current_tag = match self.unclosed.last() {
                Some(t) => t.clone(),
                None => match self.current {
                    None => {
                        return Err(type_error(
                            "Cannot read properties of null (reading 'tagName')",
                        ));
                    }
                    Some(c) if self.tree.kind(c) == Kind::Element => self.tree.node_name(c),
                    Some(_) if doc_element != NIL => self.tree.node_name(doc_element),
                    Some(_) => {
                        return Err(type_error(
                            "Cannot read properties of null (reading 'tagName')",
                        ));
                    }
                },
            };
            if current_tag != name {
                return Err(self.fatal(ucat!(
                    "Opening and ending tag mismatch: \"",
                    current_tag,
                    "\" != \"",
                    raw,
                    "\""
                )));
            }
            let popped = self.stack.pop();
            self.unclosed.pop();
            if popped.is_none() {
                return Err(type_error(
                    "Cannot read properties of undefined (reading 'localNSMap')",
                ));
            }
            self.end_element()?;
            Ok(Some(end.map_or(0, |e| e as isize + 1)))
        }

        fn end_element(&mut self) -> Result<(), Exc> {
            match self.current {
                Some(c) => {
                    self.current = opt(self.tree.nd(c).parent);
                    Ok(())
                }
                None => Err(type_error(
                    "Cannot read properties of null (reading 'parentNode')",
                )),
            }
        }

        fn append_node(&mut self, node: u32) -> Result<(), Exc> {
            let parent = self.current.unwrap_or(self.doc);
            self.tree.insert_before(parent, node, None)?;
            Ok(())
        }

        fn characters(&mut self, chars: &[u16]) -> Result<(), Exc> {
            if chars.is_empty() {
                return Ok(());
            }
            let node = if self.cdata {
                self.tree.create_cdata(self.doc, chars)?
            } else {
                self.tree.create_char_data(self.doc, Kind::Text, chars)
            };
            if let Some(c) = self.current {
                self.tree.insert_before(c, node, None)?;
            } else if chars.iter().all(|u| is_js_space(*u)) {
                self.tree.insert_before(self.doc, node, None)?;
            }
            Ok(())
        }

        fn append_text(&mut self, src: &[u16], end: usize) -> Result<(), Exc> {
            if end > self.start {
                let text = self.replace_entities(&src[self.start..end.min(src.len())])?;
                self.characters(&text)?;
                self.start = end;
            }
            Ok(())
        }

        fn replace_entities(&mut self, text: &[u16]) -> Result<Vec<u16>, ParseError> {
            if !text.contains(&u16::from(b'&')) {
                return Ok(text.to_vec());
            }
            let mut out = Vec::with_capacity(text.len());
            let mut i = 0;
            while i < text.len() {
                if text[i] != u16::from(b'&') {
                    out.push(text[i]);
                    i += 1;
                    continue;
                }
                let mut j = i + 1;
                if j < text.len() && text[j] == u16::from(b'#') {
                    j += 1;
                }
                let word_start = j;
                while j < text.len() && is_word(text[j]) {
                    j += 1;
                }
                if j == word_start {
                    out.push(text[i]);
                    i += 1;
                    continue;
                }
                if j < text.len() && text[j] == u16::from(b';') {
                    j += 1;
                }
                let replaced = self.entity_replacer(&text[i..j])?;
                out.extend_from_slice(&replaced);
                i = j;
            }
            Ok(out)
        }

        fn entity_replacer(&mut self, a: &[u16]) -> Result<Vec<u16>, ParseError> {
            if a.last() != Some(&u16::from(b';')) {
                self.rep
                    .report(Level::Error, &w("EntityRef: expecting ;"))?;
                return Ok(a.to_vec());
            }
            let k = &a[1..a.len() - 1];
            let reference = if k.first() == Some(&u16::from(b'#')) {
                let digits = &k[1..];
                if digits.first() == Some(&u16::from(b'x')) {
                    digits.len() > 1
                        && digits[1..]
                            .iter()
                            .all(|&u| (u as u8 as char).is_ascii_hexdigit() && u < 0x80)
                } else {
                    !digits.is_empty() && digits.iter().all(|&u| is_ascii_digit(u))
                }
            } else {
                is_name(k)
            };
            if !reference {
                self.rep.report(
                    Level::Error,
                    &ucat!("entity not matching Reference production: ", a),
                )?;
                return Ok(a.to_vec());
            }
            for (name, value) in [
                ("amp", "&"),
                ("apos", "'"),
                ("gt", ">"),
                ("lt", "<"),
                ("quot", "\""),
            ] {
                if eq(k, name) {
                    return Ok(w(value));
                }
            }
            if k.first() == Some(&u16::from(b'#')) {
                let hex = k.get(1) == Some(&u16::from(b'x'));
                let digits = if hex { &k[2..] } else { &k[1..] };
                return Ok(from_char_code(parse_char_ref_value(digits, hex)));
            }
            self.rep
                .report(Level::Error, &ucat!("entity not found:", a))?;
            Ok(a.to_vec())
        }

        fn add_attribute(
            &mut self,
            el: &mut ElementAttributes,
            qname: Vec<u16>,
            value: &[u16],
        ) -> Result<(), Exc> {
            if el.has(&qname) {
                return Err(self.fatal(ucat!("Attribute ", qname, " redefined")));
            }
            if value.contains(&u16::from(b'<')) {
                return Err(self.fatal(w("Unescaped '<' not allowed in attributes values")));
            }
            let spaced: Vec<u16> = value
                .iter()
                .map(|&u| {
                    if matches!(u, 0x09 | 0x0A | 0x0D) {
                        0x20
                    } else {
                        u
                    }
                })
                .collect();
            let value = self.replace_entities(&spaced)?;
            el.add_value(qname, value)
        }

        fn warning(&mut self, message: Vec<u16>) -> Result<(), Exc> {
            self.rep.report(Level::Warning, &message)?;
            Ok(())
        }

        #[allow(clippy::too_many_lines)]
        fn parse_element_start_part(
            &mut self,
            src: &[u16],
            tag_start: usize,
            el: &mut ElementAttributes,
        ) -> Result<usize, Exc> {
            let mut start = tag_start + 1;
            let mut p = start;
            let mut s = S_TAG;
            let mut attr_name: Vec<u16> = Vec::new();
            loop {
                let c = src.get(p).copied();
                if s == S_TAG && c == Some(0x3C) {
                    return Err(error(ucat!("unexpected < in tag name: ", src[start..p])));
                }
                match c {
                    Some(0x3D) => {
                        if s == S_ATTR {
                            attr_name = src[start..p].to_vec();
                            s = S_EQ;
                        } else if s == S_ATTR_SPACE {
                            s = S_EQ;
                        } else {
                            return Err(error(w("attribute equal must after attrName")));
                        }
                    }
                    Some(q @ (0x27 | 0x22)) => {
                        if s == S_EQ || s == S_ATTR {
                            if s == S_ATTR {
                                self.warning(w("attribute value must after \"=\""))?;
                                attr_name = src[start..p].to_vec();
                            }
                            start = p + 1;
                            match index_of(src, q, start) {
                                Some(e) => {
                                    p = e;
                                    let value = src[start..p].to_vec();
                                    self.add_attribute(el, attr_name.clone(), &value)?;
                                    s = S_ATTR_END;
                                }
                                None => {
                                    return Err(error(ucat!(
                                        "attribute value no end '",
                                        [q][..],
                                        "' match"
                                    )));
                                }
                            }
                        } else if s == S_ATTR_NOQUOT_VALUE {
                            let value = src[start..p].to_vec();
                            self.add_attribute(el, attr_name.clone(), &value)?;
                            self.warning(ucat!(
                                "attribute \"",
                                attr_name,
                                "\" missed start quot(",
                                [q][..],
                                ")!!"
                            ))?;
                            start = p + 1;
                            s = S_ATTR_END;
                        } else {
                            return Err(error(w("attribute value must after \"=\"")));
                        }
                    }
                    Some(0x2F) => match s {
                        S_TAG | S_ATTR_END | S_TAG_SPACE | S_TAG_CLOSE => {
                            if s == S_TAG {
                                el.set_tag_name(&src[start..p])?;
                            }
                            s = S_TAG_CLOSE;
                            el.closed = true;
                        }
                        S_ATTR_NOQUOT_VALUE | S_ATTR => {}
                        S_ATTR_SPACE => el.closed = true,
                        _ => return Err(error(w("attribute invalid close char('/')"))),
                    },
                    None => {
                        self.rep
                            .report(Level::Error, &w("unexpected end of input"))?;
                        if s == S_TAG {
                            el.set_tag_name(&src[start..p])?;
                        }
                        return Ok(p);
                    }
                    Some(0x3E) => {
                        match s {
                            S_TAG => el.set_tag_name(&src[start..p])?,
                            S_ATTR_END | S_TAG_SPACE | S_TAG_CLOSE => {}
                            S_ATTR_NOQUOT_VALUE | S_ATTR | S_ATTR_SPACE => {
                                let value = if s == S_ATTR_SPACE {
                                    attr_name.clone()
                                } else {
                                    let mut v = src[start..p].to_vec();
                                    if v.last() == Some(&0x2F) {
                                        el.closed = true;
                                        v.pop();
                                    }
                                    v
                                };
                                if s == S_ATTR_NOQUOT_VALUE {
                                    self.warning(ucat!(
                                        "attribute \"",
                                        value,
                                        "\" missed quot(\")!"
                                    ))?;
                                    self.add_attribute(el, attr_name.clone(), &value)?;
                                } else {
                                    self.warning(ucat!(
                                        "attribute \"",
                                        value,
                                        "\" missed value!! \"",
                                        value,
                                        "\" instead!!"
                                    ))?;
                                    self.add_attribute(el, value.clone(), &value)?;
                                }
                            }
                            _ => return Err(self.fatal(w("AttValue: ' or \" expected"))),
                        }
                        return Ok(p);
                    }
                    Some(c) => {
                        let c = if c == 0x80 { 0x20 } else { c };
                        if c <= 0x20 {
                            match s {
                                S_TAG => {
                                    el.set_tag_name(&src[start..p])?;
                                    s = S_TAG_SPACE;
                                }
                                S_ATTR => {
                                    attr_name = src[start..p].to_vec();
                                    s = S_ATTR_SPACE;
                                }
                                S_ATTR_NOQUOT_VALUE => {
                                    let value = src[start..p].to_vec();
                                    self.warning(ucat!(
                                        "attribute \"",
                                        value,
                                        "\" missed quot(\")!!"
                                    ))?;
                                    self.add_attribute(el, attr_name.clone(), &value)?;
                                    s = S_TAG_SPACE;
                                }
                                S_ATTR_END => s = S_TAG_SPACE,
                                _ => {}
                            }
                        } else {
                            match s {
                                S_ATTR_SPACE => {
                                    self.warning(ucat!(
                                        "attribute \"",
                                        attr_name,
                                        "\" missed value!! \"",
                                        attr_name,
                                        "\" instead2!!"
                                    ))?;
                                    let name = attr_name.clone();
                                    self.add_attribute(el, name.clone(), &name)?;
                                    start = p;
                                    s = S_ATTR;
                                }
                                S_ATTR_END | S_TAG_SPACE => {
                                    if s == S_ATTR_END {
                                        self.warning(ucat!(
                                            "attribute space is required\"",
                                            attr_name,
                                            "\"!!"
                                        ))?;
                                    }
                                    s = S_ATTR;
                                    start = p;
                                }
                                S_EQ => {
                                    s = S_ATTR_NOQUOT_VALUE;
                                    start = p;
                                }
                                S_TAG_CLOSE => {
                                    return Err(error(w(
                                        "elements closed character '/' and '>' must be connected to",
                                    )));
                                }
                                _ => {}
                            }
                        }
                    }
                }
                p += 1;
            }
        }

        /// `appendElement`: true when the element stays open.
        fn append_element(
            &mut self,
            el: &mut ElementAttributes,
            parent_len: usize,
        ) -> Result<bool, Exc> {
            self.decls.truncate(parent_len);
            for i in (0..el.attrs.len()).rev() {
                let a = &mut el.attrs[i];
                let colon = a
                    .qname
                    .iter()
                    .position(|&u| u == u16::from(b':'))
                    .filter(|&n| n > 0);
                let ns_prefix = match colon {
                    Some(n) => {
                        let prefix = a.qname[..n].to_vec();
                        let local = a.qname[n + 1..].to_vec();
                        let ns_prefix = eq(&prefix, "xmlns").then_some(local);
                        a.prefix = Some(prefix);
                        ns_prefix
                    }
                    None => eq(&a.qname, "xmlns").then(Vec::new),
                };
                if let Some(np) = ns_prefix {
                    let value = el.attrs[i].value.clone();
                    let v = self.intern(&value);
                    self.decls.push((np, Some(v)));
                    el.attrs[i].uri = Some(self.xmlns.clone());
                }
            }
            for i in (0..el.attrs.len()).rev() {
                let Some(prefix) = el.attrs[i].prefix.clone() else {
                    continue;
                };
                if eq(&prefix, "xml") {
                    el.attrs[i].uri = Some(Arc::from(&NS_XML[..]));
                }
                if !eq(&prefix, "xmlns") {
                    el.attrs[i].uri = self.lookup(&prefix);
                }
            }
            let prefix = el
                .tag_name
                .iter()
                .position(|&u| u == u16::from(b':'))
                .filter(|&n| n > 0)
                .map(|n| el.tag_name[..n].to_vec())
                .unwrap_or_default();
            let ns = self.lookup(&prefix);
            self.start_element(ns, el)?;
            if el.closed {
                self.end_element()?;
                Ok(false)
            } else {
                Ok(true)
            }
        }

        fn start_element(
            &mut self,
            ns: Option<Arc<[u16]>>,
            el: &ElementAttributes,
        ) -> Result<(), Exc> {
            let element = self.tree.create_element_ns(self.doc, ns, &el.tag_name)?;
            self.append_node(element)?;
            self.current = Some(element);
            for a in &el.attrs {
                let attr = self
                    .tree
                    .create_attribute_ns(self.doc, a.uri.clone(), &a.qname)?;
                self.tree
                    .set_attr_value_and_node_value(attr, a.value.clone());
                self.tree.set_named_item(element, attr)?;
            }
            Ok(())
        }

        fn processing_instruction(&mut self, src: &[u16], start: usize) -> Result<isize, Exc> {
            let Some(m) = match_pi(src, start) else {
                return Err(self.fatal(ucat!(
                    "Invalid processing instruction starting at position ",
                    start
                )));
            };
            let target = &src[start + 2..m.target_end];
            if target.len() == 3
                && target
                    .iter()
                    .zip(b"xml")
                    .all(|(&u, &b)| u == u16::from(b) || u == u16::from(b) - 0x20)
            {
                if start > 0 {
                    return Err(self.fatal(ucat!(
                        "processing instruction at position ",
                        start,
                        " is an xml declaration which is only at the start of the document"
                    )));
                }
                if !match_xml_decl(src, start) {
                    return Err(self.fatal(w("xml declaration is not well-formed")));
                }
            }
            let data = m.data.map_or(&[][..], |(a, b)| &src[a..b]);
            let pi = self.tree.create_pi(self.doc, target, data);
            self.append_node(pi)?;
            Ok(m.end as isize)
        }

        fn doctype_comment_or_cdata(&mut self, src: &[u16], start: usize) -> Result<isize, Exc> {
            match src.get(start + 2).copied() {
                Some(0x2D) => match match_comment(src, start) {
                    Some(end) => {
                        let comment = self.tree.create_char_data(
                            self.doc,
                            Kind::Comment,
                            &src[start + 4..end - 3],
                        );
                        self.append_node(comment)?;
                        Ok(end as isize)
                    }
                    None => {
                        Err(self.fatal(ucat!("comment is not well-formed at position ", start)))
                    }
                },
                Some(0x5B) => match match_cdata(src, start) {
                    Some(end) => {
                        if self.current.is_none() {
                            return Err(self.fatal(w("CDATA outside of element")));
                        }
                        self.cdata = true;
                        self.characters(&src[start + 9..end - 3])?;
                        self.cdata = false;
                        Ok(end as isize)
                    }
                    None => Err(self.fatal(ucat!("Invalid CDATA starting at position ", start))),
                },
                Some(0x44) => self.doctype(src, start),
                _ => Err(self.fatal(ucat!(
                    "Not well-formed XML starting with \"<!\" at position ",
                    start
                ))),
            }
        }

        /// `skipBlanks`: the number of blanks skipped, or -1 at the end of the source.
        fn skip_blanks(src: &[u16], p: &mut usize) -> isize {
            let mut blanks = 0;
            while *p < src.len() {
                if !matches!(src[*p], 0x20 | 0x0A | 0x09 | 0x0D) {
                    return blanks;
                }
                blanks += 1;
                *p += 1;
            }
            -1
        }

        fn doctype(&mut self, src: &[u16], start: usize) -> Result<isize, Exc> {
            let mut p = start;
            if self.tree.document_element(self.doc) != NIL {
                return Err(self.fatal(ucat!(
                    "Doctype not allowed inside or after documentElement at position ",
                    p
                )));
            }
            if !starts_at(src, p, "<!DOCTYPE") {
                return Err(self.fatal(ucat!("Expected <!DOCTYPE at position ", p)));
            }
            p += 9;
            if Self::skip_blanks(src, &mut p) < 1 {
                return Err(
                    self.fatal(ucat!("Expected whitespace after <!DOCTYPE at position ", p))
                );
            }
            let name_end = scan_name(src, p, true);
            if name_end == p {
                return Err(self.fatal(ucat!(
                    "doctype name missing or contains unexpected characters at position ",
                    p
                )));
            }
            let name = src[p..name_end].to_vec();
            p = name_end;
            Self::skip_blanks(src, &mut p);
            let mut public_id = Vec::new();
            let mut system_id = Vec::new();
            if starts_at(src, p, "PUBLIC") || starts_at(src, p, "SYSTEM") {
                let Some((pubid, sysid, end)) = match_external_id(src, p) else {
                    return Err(self.fatal(ucat!(
                        "doctype external id is not well-formed at position ",
                        p
                    )));
                };
                if let Some((a, b)) = pubid {
                    public_id = src[a..b].to_vec();
                }
                system_id = src[sysid.0..sysid.1].to_vec();
                p = end;
            }
            Self::skip_blanks(src, &mut p);
            if src.get(p) == Some(&0x5B) {
                // Deviation: xmldom parses the internal subset; this runtime rejects it.
                return Err(self.fatal(ucat!(
                    "doctype internal subset is not supported by this runtime at position ",
                    p
                )));
            }
            Self::skip_blanks(src, &mut p);
            if src.get(p) != Some(&0x3E) {
                return Err(self.fatal(ucat!("doctype not terminated with > at position ", p)));
            }
            p += 1;
            let dt = self
                .tree
                .create_doctype(&name, &public_id, &system_id, &[])?;
            self.append_node(dt)?;
            if let Some(d) = self.tree.doc_data_mut(self.doc) {
                d.doctype = dt;
            }
            Ok(p as isize)
        }
    }
}
