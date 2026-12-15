/// The WHATWG `URL` and `URLSearchParams`, and `node:url`'s `fileURLToPath` and
/// `pathToFileURL`, embedded in generated code that uses them (see docs/language/host-apis.md).
///
/// The parser is the URL Standard's basic URL parser (as Node.js's Ada implements it): the
/// state machine, the host parser (domains through UTS #46 with the `idna` crate, IPv4, IPv6
/// and opaque hosts), the serializers, the setters (the parser with a state override) and the
/// `application/x-www-form-urlencoded` parser and serializer of `URLSearchParams`, which shares
/// its list with the URL it came from. The file path conversions follow Node.js's
/// `lib/internal/url.js`. Input strings are converted to scalar values (lone surrogates become
/// U+FFFD) as Node.js converts them.
pub mod __tsr_host_url {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::string::String;
    use ::std::sync::{Arc, Mutex, MutexGuard, PoisonError};
    use ::std::vec::Vec;

    #[derive(Clone, Debug, PartialEq, Eq)]
    enum Host {
        Domain(String),
        Ipv4(u32),
        Ipv6([u16; 8]),
        Opaque(String),
        Empty,
    }

    /// A URL record.
    #[derive(Clone, Debug, Default)]
    struct Record {
        scheme: String,
        username: String,
        password: String,
        host: Option<Host>,
        port: Option<u16>,
        /// An opaque path is the single item of `path`.
        opaque: bool,
        path: Vec<String>,
        query: Option<String>,
        fragment: Option<String>,
    }

    /// A URL and its search parameters: one shared state, so changes through either show in
    /// the other.
    #[derive(Debug, Default)]
    struct State {
        url: Option<Record>,
        list: Vec<(String, String)>,
    }

    /// A `URL` object (compared by identity).
    #[derive(Clone, Debug)]
    pub struct Url(Arc<Mutex<State>>);

    /// A `URLSearchParams` object (compared by identity; a URL's `searchParams` is always the
    /// same object).
    #[derive(Clone, Debug)]
    pub struct SearchParams(Arc<Mutex<State>>);

    impl PartialEq for Url {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl Eq for Url {}

    impl PartialEq for SearchParams {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl Eq for SearchParams {}

    impl SearchParams {
        // Each step reads the current list. Release the lock before running
        // user code, which may change the parameters or replace the URL query.
        pub fn entries(self) -> impl Iterator<Item = (Vec<u16>, Vec<u16>, Self)> {
            let mut index = 0;
            ::std::iter::from_fn(move || {
                let state = lock(&self.0);
                let (name, value) = state.list.get(index)?;
                index += 1;
                Some((units(name), units(value), self.clone()))
            })
        }
    }

    fn lock(state: &Arc<Mutex<State>>) -> MutexGuard<'_, State> {
        state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn record(url: &Url) -> Record {
        lock(&url.0).url.clone().expect("a URL's state has a record")
    }

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn scalar(text: &[u16]) -> String {
        String::from_utf16_lossy(text)
    }

    fn type_error(message: &str) -> Error {
        Error::new("TypeError", units(message))
    }

    fn invalid_url() -> Error {
        type_error("Invalid URL")
    }

    // Percent-encode sets.
    fn c0_control_set(c: char) -> bool {
        !(' '..='~').contains(&c)
    }

    fn fragment_set(c: char) -> bool {
        c0_control_set(c) || matches!(c, ' ' | '"' | '<' | '>' | '`')
    }

    fn query_set(c: char) -> bool {
        c0_control_set(c) || matches!(c, ' ' | '"' | '#' | '<' | '>')
    }

    fn special_query_set(c: char) -> bool {
        query_set(c) || c == '\''
    }

    fn path_set(c: char) -> bool {
        query_set(c) || matches!(c, '?' | '^' | '`' | '{' | '}')
    }

    fn userinfo_set(c: char) -> bool {
        path_set(c) || matches!(c, '/' | ':' | ';' | '=' | '@' | '[' | '\\' | ']' | '|')
    }

    fn component_set(c: char) -> bool {
        userinfo_set(c) || matches!(c, '$' | '%' | '&' | '+' | ',')
    }

    fn form_set(c: char) -> bool {
        component_set(c) || matches!(c, '!' | '\'' | '(' | ')' | '~')
    }

    const HEX: &[u8; 16] = b"0123456789ABCDEF";

    fn encode_char(out: &mut String, c: char, set: fn(char) -> bool) {
        if !set(c) {
            out.push(c);
            return;
        }
        let mut bytes = [0; 4];
        for byte in c.encode_utf8(&mut bytes).bytes() {
            out.push('%');
            out.push(char::from(HEX[usize::from(byte >> 4)]));
            out.push(char::from(HEX[usize::from(byte & 15)]));
        }
    }

    fn encode(text: &str, set: fn(char) -> bool) -> String {
        let mut out = String::with_capacity(text.len());
        for c in text.chars() {
            encode_char(&mut out, c, set);
        }
        out
    }

    fn hex_value(byte: u8) -> Option<u8> {
        (byte as char).to_digit(16).map(|digit| digit as u8)
    }

    /// Percent-decoding of bytes.
    fn percent_decode(input: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(input.len());
        let mut at = 0;
        while at < input.len() {
            if input[at] == b'%'
                && at + 2 < input.len()
                && let (Some(high), Some(low)) =
                    (hex_value(input[at + 1]), hex_value(input[at + 2]))
            {
                out.push(high * 16 + low);
                at += 3;
                continue;
            }
            out.push(input[at]);
            at += 1;
        }
        out
    }

    fn special_port(scheme: &str) -> Option<Option<u16>> {
        match scheme {
            "ftp" => Some(Some(21)),
            "file" => Some(None),
            "http" | "ws" => Some(Some(80)),
            "https" | "wss" => Some(Some(443)),
            _ => None,
        }
    }

    fn is_special(scheme: &str) -> bool {
        special_port(scheme).is_some()
    }

    fn default_port(scheme: &str) -> Option<u16> {
        special_port(scheme).flatten()
    }

    fn is_windows_drive_letter(text: &[char], normalized: bool) -> bool {
        text.len() == 2
            && text[0].is_ascii_alphabetic()
            && (text[1] == ':' || !normalized && text[1] == '|')
    }

    fn starts_with_windows_drive_letter(text: &[char]) -> bool {
        text.len() >= 2
            && is_windows_drive_letter(&text[..2], false)
            && (text.len() == 2 || matches!(text[2], '/' | '\\' | '?' | '#'))
    }

    fn is_normalized_drive(segment: &str) -> bool {
        let chars: Vec<char> = segment.chars().collect();
        is_windows_drive_letter(&chars, true)
    }

    fn is_single_dot(segment: &str) -> bool {
        segment == "." || segment.eq_ignore_ascii_case("%2e")
    }

    fn is_double_dot(segment: &str) -> bool {
        matches!(
            segment.to_ascii_lowercase().as_str(),
            ".." | ".%2e" | "%2e." | "%2e%2e"
        )
    }

    impl Record {
        fn includes_credentials(&self) -> bool {
            !self.username.is_empty() || !self.password.is_empty()
        }

        fn cannot_have_credentials_or_port(&self) -> bool {
            matches!(self.host, None | Some(Host::Empty)) || self.scheme == "file"
        }

        fn shorten_path(&mut self) {
            if self.scheme == "file"
                && self.path.len() == 1
                && is_normalized_drive(&self.path[0])
            {
                return;
            }
            self.path.pop();
        }

        fn strip_trailing_spaces(&mut self) {
            if !self.opaque || self.fragment.is_some() || self.query.is_some() {
                return;
            }
            let path = &mut self.path[0];
            while path.ends_with(' ') {
                path.pop();
            }
        }

        fn path_text(&self) -> String {
            if self.opaque {
                return self.path[0].clone();
            }
            let mut out = String::new();
            for segment in &self.path {
                out.push('/');
                out.push_str(segment);
            }
            out
        }

        fn serialize(&self, exclude_fragment: bool) -> String {
            let mut out = self.scheme.clone();
            out.push(':');
            if let Some(host) = &self.host {
                out.push_str("//");
                if self.includes_credentials() {
                    out.push_str(&self.username);
                    if !self.password.is_empty() {
                        out.push(':');
                        out.push_str(&self.password);
                    }
                    out.push('@');
                }
                out.push_str(&serialize_host(host));
                if let Some(port) = self.port {
                    out.push(':');
                    out.push_str(&port.to_string());
                }
            } else if !self.opaque && self.path.len() > 1 && self.path[0].is_empty() {
                out.push_str("/.");
            }
            out.push_str(&self.path_text());
            if let Some(query) = &self.query {
                out.push('?');
                out.push_str(query);
            }
            if !exclude_fragment && let Some(fragment) = &self.fragment {
                out.push('#');
                out.push_str(fragment);
            }
            out
        }

        fn origin(&self) -> String {
            match self.scheme.as_str() {
                "blob" => {
                    match parse_record(&self.path_text(), None) {
                        Some(inner) if inner.scheme == "http" || inner.scheme == "https" => {
                            inner.origin()
                        }
                        _ => "null".into(),
                    }
                }
                "ftp" | "http" | "https" | "ws" | "wss" => {
                    let mut out = self.scheme.clone();
                    out.push_str("://");
                    out.push_str(&serialize_host(self.host.as_ref().expect("a special URL has a host")));
                    if let Some(port) = self.port {
                        out.push(':');
                        out.push_str(&port.to_string());
                    }
                    out
                }
                _ => "null".into(),
            }
        }
    }

    fn serialize_host(host: &Host) -> String {
        match host {
            Host::Domain(text) | Host::Opaque(text) => text.clone(),
            Host::Empty => String::new(),
            Host::Ipv4(address) => {
                let [a, b, c, d] = address.to_be_bytes();
                format!("{a}.{b}.{c}.{d}")
            }
            Host::Ipv6(pieces) => {
                // The first longest run of two or more zero pieces is compressed.
                let mut compress = None;
                let mut best = 1;
                let mut at = 0;
                while at < 8 {
                    if pieces[at] == 0 {
                        let start = at;
                        while at < 8 && pieces[at] == 0 {
                            at += 1;
                        }
                        if at - start > best {
                            best = at - start;
                            compress = Some(start);
                        }
                    } else {
                        at += 1;
                    }
                }
                let mut out = String::from("[");
                let mut ignore_zero = false;
                for (index, piece) in pieces.iter().enumerate() {
                    if ignore_zero && *piece == 0 {
                        continue;
                    }
                    ignore_zero = false;
                    if compress == Some(index) {
                        out.push_str(if index == 0 { "::" } else { ":" });
                        ignore_zero = true;
                        continue;
                    }
                    out.push_str(&format!("{piece:x}"));
                    if index != 7 {
                        out.push(':');
                    }
                }
                out.push(']');
                out
            }
        }
    }

    fn parse_ipv6(input: &[char]) -> Option<[u16; 8]> {
        let mut address = [0u16; 8];
        let mut piece_index = 0usize;
        let mut compress: Option<usize> = None;
        let mut pointer = 0usize;
        let at = |pointer: usize| input.get(pointer).copied();
        if at(pointer) == Some(':') {
            if at(pointer + 1) != Some(':') {
                return None;
            }
            pointer += 2;
            piece_index += 1;
            compress = Some(piece_index);
        }
        while let Some(c) = at(pointer) {
            if piece_index == 8 {
                return None;
            }
            if c == ':' {
                if compress.is_some() {
                    return None;
                }
                pointer += 1;
                piece_index += 1;
                compress = Some(piece_index);
                continue;
            }
            let mut value = 0u32;
            let mut length = 0;
            while length < 4
                && let Some(digit) = at(pointer).and_then(|c| c.to_digit(16))
            {
                value = value * 16 + digit;
                pointer += 1;
                length += 1;
            }
            match at(pointer) {
                Some('.') => {
                    if length == 0 {
                        return None;
                    }
                    pointer -= length;
                    if piece_index > 6 {
                        return None;
                    }
                    let mut numbers_seen = 0;
                    while at(pointer).is_some() {
                        let mut ipv4_piece: Option<u32> = None;
                        if numbers_seen > 0 {
                            if at(pointer) == Some('.') && numbers_seen < 4 {
                                pointer += 1;
                            } else {
                                return None;
                            }
                        }
                        if !at(pointer).is_some_and(|c| c.is_ascii_digit()) {
                            return None;
                        }
                        while let Some(digit) = at(pointer).and_then(|c| c.to_digit(10)) {
                            match ipv4_piece {
                                None => ipv4_piece = Some(digit),
                                Some(0) => return None,
                                Some(piece) => ipv4_piece = Some(piece * 10 + digit),
                            }
                            if ipv4_piece > Some(255) {
                                return None;
                            }
                            pointer += 1;
                        }
                        let piece = ipv4_piece.expect("a digit was read");
                        address[piece_index] = address[piece_index] * 0x100 + piece as u16;
                        numbers_seen += 1;
                        if numbers_seen == 2 || numbers_seen == 4 {
                            piece_index += 1;
                        }
                    }
                    if numbers_seen != 4 {
                        return None;
                    }
                    break;
                }
                Some(':') => {
                    pointer += 1;
                    at(pointer)?;
                }
                Some(_) => return None,
                None => {}
            }
            address[piece_index] = value as u16;
            piece_index += 1;
        }
        if let Some(compress) = compress {
            let mut swaps = piece_index - compress;
            piece_index = 7;
            while piece_index != 0 && swaps > 0 {
                address.swap(piece_index, compress + swaps - 1);
                piece_index -= 1;
                swaps -= 1;
            }
        } else if piece_index != 8 {
            return None;
        }
        Some(address)
    }

    /// The IPv4 number parser: the value (saturating) or failure.
    fn parse_ipv4_number(input: &str) -> Option<u64> {
        if input.is_empty() {
            return None;
        }
        let (digits, radix) = if input.starts_with("0x") || input.starts_with("0X") {
            (&input[2..], 16)
        } else if input.len() >= 2 && input.starts_with('0') {
            (&input[1..], 8)
        } else {
            (input, 10)
        };
        if digits.is_empty() {
            return Some(0);
        }
        let mut value: u64 = 0;
        for c in digits.chars() {
            let digit = c.to_digit(radix)?;
            value = value.saturating_mul(u64::from(radix)).saturating_add(u64::from(digit));
        }
        Some(value)
    }

    fn ends_in_a_number(input: &str) -> bool {
        let mut parts: Vec<&str> = input.split('.').collect();
        if parts.last() == Some(&"") {
            if parts.len() == 1 {
                return false;
            }
            parts.pop();
        }
        let last = parts.last().copied().unwrap_or("");
        if !last.is_empty() && last.bytes().all(|byte| byte.is_ascii_digit()) {
            return true;
        }
        parse_ipv4_number(last).is_some()
    }

    fn parse_ipv4(input: &str) -> Option<u32> {
        let mut parts: Vec<&str> = input.split('.').collect();
        if parts.last() == Some(&"") && parts.len() > 1 {
            parts.pop();
        }
        if parts.len() > 4 {
            return None;
        }
        let mut numbers = Vec::new();
        for part in &parts {
            numbers.push(parse_ipv4_number(part)?);
        }
        let last = numbers.pop()?;
        if numbers.iter().any(|number| *number > 255) {
            return None;
        }
        if last >= 256u64.pow(4 - numbers.len() as u32) {
            return None;
        }
        let mut ipv4 = last;
        for (counter, number) in numbers.iter().enumerate() {
            ipv4 += number * 256u64.pow(3 - counter as u32);
        }
        Some(ipv4 as u32)
    }

    fn forbidden_host(c: char) -> bool {
        matches!(
            c,
            '\0' | '\t'
                | '\n'
                | '\r'
                | ' '
                | '#'
                | '/'
                | ':'
                | '<'
                | '>'
                | '?'
                | '@'
                | '['
                | '\\'
                | ']'
                | '^'
                | '|'
        )
    }

    fn forbidden_domain(c: char) -> bool {
        forbidden_host(c) || c <= '\u{1f}' || c == '%' || c == '\u{7f}'
    }

    /// Domain to ASCII with beStrict false.
    fn domain_to_ascii(domain: &str) -> Option<String> {
        let ascii = if domain.is_ascii()
            && !domain
                .split('.')
                .any(|label| label.len() >= 4 && label[..4].eq_ignore_ascii_case("xn--"))
        {
            domain.to_ascii_lowercase()
        } else {
            ::idna::domain_to_ascii_cow(domain.as_bytes(), ::idna::AsciiDenyList::EMPTY)
                .ok()?
                .into_owned()
        };
        if ascii.is_empty() {
            return None;
        }
        Some(ascii)
    }

    fn parse_host(input: &[char], not_special: bool) -> Option<Host> {
        if input.first() == Some(&'[') {
            if input.last() != Some(&']') || input.len() < 2 {
                return None;
            }
            return parse_ipv6(&input[1..input.len() - 1]).map(Host::Ipv6);
        }
        let text: String = input.iter().collect();
        if not_special {
            if input.iter().copied().any(forbidden_host) {
                return None;
            }
            return Some(if text.is_empty() { Host::Empty } else { Host::Opaque(encode(&text, c0_control_set)) });
        }
        let domain = String::from_utf8_lossy(&percent_decode(text.as_bytes())).into_owned();
        let ascii = domain_to_ascii(&domain)?;
        if ascii.chars().any(forbidden_domain) {
            return None;
        }
        if ends_in_a_number(&ascii) {
            return parse_ipv4(&ascii).map(Host::Ipv4);
        }
        Some(Host::Domain(ascii))
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum St {
        SchemeStart,
        Scheme,
        NoScheme,
        SpecialRelativeOrAuthority,
        PathOrAuthority,
        Relative,
        RelativeSlash,
        SpecialAuthoritySlashes,
        SpecialAuthorityIgnoreSlashes,
        Authority,
        Host,
        Hostname,
        Port,
        File,
        FileSlash,
        FileHost,
        PathStart,
        Path,
        OpaquePath,
        Query,
        Fragment,
    }

    /// The basic URL parser: a new record, or failure.
    fn parse_record(input: &str, base: Option<&Record>) -> Option<Record> {
        let trimmed = input.trim_matches(|c: char| c <= ' ');
        let mut url = Record::default();
        if run(trimmed, base, &mut url, None) {
            Some(url)
        } else {
            None
        }
    }

    /// The basic URL parser on `url`, from `state_override` if given: false for failure.
    fn run(input: &str, base: Option<&Record>, url: &mut Record, state_override: Option<St>) -> bool {
        let input: Vec<char> = input
            .chars()
            .filter(|c| !matches!(c, '\t' | '\n' | '\r'))
            .collect();
        let mut state = state_override.unwrap_or(St::SchemeStart);
        let mut buffer = String::new();
        let mut at_sign_seen = false;
        let mut inside_brackets = false;
        let mut password_token_seen = false;
        let mut pointer: isize = 0;
        let len = input.len() as isize;
        loop {
            let c = if pointer >= 0 && pointer < len {
                Some(input[pointer as usize])
            } else {
                None
            };
            let remaining = |offset: isize| -> &[char] {
                let start = (pointer + offset).clamp(0, len) as usize;
                &input[start..]
            };
            match state {
                St::SchemeStart => {
                    if let Some(c) = c.filter(char::is_ascii_alphabetic) {
                        buffer.push(c.to_ascii_lowercase());
                        state = St::Scheme;
                    } else if state_override.is_none() {
                        state = St::NoScheme;
                        pointer -= 1;
                    } else {
                        return false;
                    }
                }
                St::Scheme => {
                    if let Some(c) = c.filter(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
                        buffer.push(c.to_ascii_lowercase());
                    } else if c == Some(':') {
                        if state_override.is_some() {
                            if is_special(&url.scheme) != is_special(&buffer) {
                                return true;
                            }
                            if (url.includes_credentials() || url.port.is_some()) && buffer == "file" {
                                return true;
                            }
                            if url.scheme == "file" && url.host == Some(Host::Empty) {
                                return true;
                            }
                        }
                        url.scheme = ::core::mem::take(&mut buffer);
                        if state_override.is_some() {
                            if url.port.is_some() && url.port == default_port(&url.scheme) {
                                url.port = None;
                            }
                            return true;
                        }
                        if url.scheme == "file" {
                            state = St::File;
                        } else if is_special(&url.scheme)
                            && base.is_some_and(|base| base.scheme == url.scheme)
                        {
                            state = St::SpecialRelativeOrAuthority;
                        } else if is_special(&url.scheme) {
                            state = St::SpecialAuthoritySlashes;
                        } else if remaining(1).first() == Some(&'/') {
                            state = St::PathOrAuthority;
                            pointer += 1;
                        } else {
                            url.opaque = true;
                            url.path = vec![String::new()];
                            state = St::OpaquePath;
                        }
                    } else if state_override.is_none() {
                        buffer.clear();
                        state = St::NoScheme;
                        pointer = -1;
                    } else {
                        return false;
                    }
                }
                St::NoScheme => {
                    let Some(base) = base else { return false };
                    if base.opaque && c != Some('#') {
                        return false;
                    }
                    if base.opaque {
                        url.scheme = base.scheme.clone();
                        url.opaque = true;
                        url.path = base.path.clone();
                        url.query = base.query.clone();
                        url.fragment = Some(String::new());
                        state = St::Fragment;
                    } else if base.scheme != "file" {
                        state = St::Relative;
                        pointer -= 1;
                    } else {
                        state = St::File;
                        pointer -= 1;
                    }
                }
                St::SpecialRelativeOrAuthority => {
                    if c == Some('/') && remaining(1).first() == Some(&'/') {
                        state = St::SpecialAuthorityIgnoreSlashes;
                        pointer += 1;
                    } else {
                        state = St::Relative;
                        pointer -= 1;
                    }
                }
                St::PathOrAuthority => {
                    if c == Some('/') {
                        state = St::Authority;
                    } else {
                        state = St::Path;
                        pointer -= 1;
                    }
                }
                St::Relative => {
                    let base = base.expect("a relative URL has a base");
                    url.scheme = base.scheme.clone();
                    if c == Some('/') || is_special(&url.scheme) && c == Some('\\') {
                        state = St::RelativeSlash;
                    } else {
                        url.username = base.username.clone();
                        url.password = base.password.clone();
                        url.host = base.host.clone();
                        url.port = base.port;
                        url.path = base.path.clone();
                        url.query = base.query.clone();
                        if c == Some('?') {
                            url.query = Some(String::new());
                            state = St::Query;
                        } else if c == Some('#') {
                            url.fragment = Some(String::new());
                            state = St::Fragment;
                        } else if c.is_some() {
                            url.query = None;
                            url.shorten_path();
                            state = St::Path;
                            pointer -= 1;
                        }
                    }
                }
                St::RelativeSlash => {
                    if is_special(&url.scheme) && (c == Some('/') || c == Some('\\')) {
                        state = St::SpecialAuthorityIgnoreSlashes;
                    } else if c == Some('/') {
                        state = St::Authority;
                    } else {
                        let base = base.expect("a relative URL has a base");
                        url.username = base.username.clone();
                        url.password = base.password.clone();
                        url.host = base.host.clone();
                        url.port = base.port;
                        state = St::Path;
                        pointer -= 1;
                    }
                }
                St::SpecialAuthoritySlashes => {
                    if c == Some('/') && remaining(1).first() == Some(&'/') {
                        state = St::SpecialAuthorityIgnoreSlashes;
                        pointer += 1;
                    } else {
                        state = St::SpecialAuthorityIgnoreSlashes;
                        pointer -= 1;
                    }
                }
                St::SpecialAuthorityIgnoreSlashes => {
                    if c != Some('/') && c != Some('\\') {
                        state = St::Authority;
                        pointer -= 1;
                    }
                }
                St::Authority => {
                    if c == Some('@') {
                        if at_sign_seen {
                            buffer.insert_str(0, "%40");
                        }
                        at_sign_seen = true;
                        for code_point in buffer.chars() {
                            if code_point == ':' && !password_token_seen {
                                password_token_seen = true;
                                continue;
                            }
                            let target = if password_token_seen {
                                &mut url.password
                            } else {
                                &mut url.username
                            };
                            encode_char(target, code_point, userinfo_set);
                        }
                        buffer.clear();
                    } else if matches!(c, None | Some('/' | '?' | '#'))
                        || is_special(&url.scheme) && c == Some('\\')
                    {
                        if at_sign_seen && buffer.is_empty() {
                            return false;
                        }
                        pointer -= buffer.chars().count() as isize + 1;
                        buffer.clear();
                        state = St::Host;
                    } else if let Some(c) = c {
                        buffer.push(c);
                    }
                }
                St::Host | St::Hostname => {
                    if state_override.is_some() && url.scheme == "file" {
                        pointer -= 1;
                        state = St::FileHost;
                    } else if c == Some(':') && !inside_brackets {
                        if buffer.is_empty() {
                            return false;
                        }
                        if state_override == Some(St::Hostname) {
                            return false;
                        }
                        let chars: Vec<char> = buffer.chars().collect();
                        let Some(host) = parse_host(&chars, !is_special(&url.scheme)) else {
                            return false;
                        };
                        url.host = Some(host);
                        buffer.clear();
                        state = St::Port;
                    } else if matches!(c, None | Some('/' | '?' | '#'))
                        || is_special(&url.scheme) && c == Some('\\')
                    {
                        pointer -= 1;
                        // A special URL needs a host; a setter cannot empty the host of a URL with
                        // credentials or a port.
                        if buffer.is_empty()
                            && (is_special(&url.scheme)
                                || state_override.is_some()
                                    && (url.includes_credentials() || url.port.is_some()))
                        {
                            return false;
                        }
                        let chars: Vec<char> = buffer.chars().collect();
                        let Some(host) = parse_host(&chars, !is_special(&url.scheme)) else {
                            return false;
                        };
                        url.host = Some(host);
                        buffer.clear();
                        state = St::PathStart;
                        if state_override.is_some() {
                            return true;
                        }
                    } else if let Some(c) = c {
                        if c == '[' {
                            inside_brackets = true;
                        }
                        if c == ']' {
                            inside_brackets = false;
                        }
                        buffer.push(c);
                    }
                }
                St::Port => {
                    if let Some(c) = c.filter(char::is_ascii_digit) {
                        buffer.push(c);
                    } else if matches!(c, None | Some('/' | '?' | '#'))
                        || is_special(&url.scheme) && c == Some('\\')
                        || state_override.is_some()
                    {
                        if !buffer.is_empty() {
                            let mut port: u32 = 0;
                            for digit in buffer.bytes() {
                                port = port * 10 + u32::from(digit - b'0');
                                if port > 65535 {
                                    return false;
                                }
                            }
                            let port = port as u16;
                            url.port = if default_port(&url.scheme) == Some(port) {
                                None
                            } else {
                                Some(port)
                            };
                            buffer.clear();
                            if state_override.is_some() {
                                return true;
                            }
                        }
                        if state_override.is_some() {
                            return false;
                        }
                        state = St::PathStart;
                        pointer -= 1;
                    } else {
                        return false;
                    }
                }
                St::File => {
                    url.scheme = "file".into();
                    url.host = Some(Host::Empty);
                    if c == Some('/') || c == Some('\\') {
                        state = St::FileSlash;
                    } else if let Some(base) = base.filter(|base| base.scheme == "file") {
                        url.host = base.host.clone();
                        url.path = base.path.clone();
                        url.query = base.query.clone();
                        if c == Some('?') {
                            url.query = Some(String::new());
                            state = St::Query;
                        } else if c == Some('#') {
                            url.fragment = Some(String::new());
                            state = St::Fragment;
                        } else if c.is_some() {
                            url.query = None;
                            if !starts_with_windows_drive_letter(remaining(0)) {
                                url.shorten_path();
                            } else {
                                url.path.clear();
                            }
                            state = St::Path;
                            pointer -= 1;
                        }
                    } else {
                        state = St::Path;
                        pointer -= 1;
                    }
                }
                St::FileSlash => {
                    if c == Some('/') || c == Some('\\') {
                        state = St::FileHost;
                    } else {
                        if let Some(base) = base.filter(|base| base.scheme == "file") {
                            url.host = base.host.clone();
                            if !starts_with_windows_drive_letter(remaining(0))
                                && base.path.first().is_some_and(|first| is_normalized_drive(first))
                            {
                                url.path.push(base.path[0].clone());
                            }
                        }
                        state = St::Path;
                        pointer -= 1;
                    }
                }
                St::FileHost => {
                    if matches!(c, None | Some('/' | '\\' | '?' | '#')) {
                        pointer -= 1;
                        let chars: Vec<char> = buffer.chars().collect();
                        if state_override.is_none() && is_windows_drive_letter(&chars, false) {
                            state = St::Path;
                        } else if buffer.is_empty() {
                            url.host = Some(Host::Empty);
                            if state_override.is_some() {
                                return true;
                            }
                            state = St::PathStart;
                        } else {
                            let Some(mut host) = parse_host(&chars, !is_special(&url.scheme)) else {
                                return false;
                            };
                            if host == Host::Domain("localhost".into()) {
                                host = Host::Empty;
                            }
                            url.host = Some(host);
                            if state_override.is_some() {
                                return true;
                            }
                            buffer.clear();
                            state = St::PathStart;
                        }
                    } else if let Some(c) = c {
                        buffer.push(c);
                    }
                }
                St::PathStart => {
                    if is_special(&url.scheme) {
                        state = St::Path;
                        if c != Some('/') && c != Some('\\') {
                            pointer -= 1;
                        }
                    } else if state_override.is_none() && c == Some('?') {
                        url.query = Some(String::new());
                        state = St::Query;
                    } else if state_override.is_none() && c == Some('#') {
                        url.fragment = Some(String::new());
                        state = St::Fragment;
                    } else if c.is_some() {
                        state = St::Path;
                        if c != Some('/') {
                            pointer -= 1;
                        }
                    } else if state_override.is_some() && url.host.is_none() {
                        url.path.push(String::new());
                    }
                }
                St::Path => {
                    let slash = c == Some('/') || is_special(&url.scheme) && c == Some('\\');
                    if c.is_none() || slash || state_override.is_none() && matches!(c, Some('?' | '#')) {
                        if is_double_dot(&buffer) {
                            url.shorten_path();
                            if !slash {
                                url.path.push(String::new());
                            }
                        } else if is_single_dot(&buffer) && !slash {
                            url.path.push(String::new());
                        } else if !is_single_dot(&buffer) {
                            if url.scheme == "file" && url.path.is_empty() {
                                let chars: Vec<char> = buffer.chars().collect();
                                if is_windows_drive_letter(&chars, false) {
                                    buffer = format!("{}:", chars[0]);
                                }
                            }
                            url.path.push(::core::mem::take(&mut buffer));
                        }
                        buffer.clear();
                        if c == Some('?') {
                            url.query = Some(String::new());
                            state = St::Query;
                        }
                        if c == Some('#') {
                            url.fragment = Some(String::new());
                            state = St::Fragment;
                        }
                    } else if let Some(c) = c {
                        encode_char(&mut buffer, c, path_set);
                    }
                }
                St::OpaquePath => {
                    if c == Some('?') {
                        url.query = Some(String::new());
                        state = St::Query;
                    } else if c == Some('#') {
                        url.fragment = Some(String::new());
                        state = St::Fragment;
                    } else if c == Some(' ') {
                        let next = remaining(1).first();
                        if next == Some(&'?') || next == Some(&'#') {
                            url.path[0].push_str("%20");
                        } else {
                            url.path[0].push(' ');
                        }
                    } else if let Some(c) = c {
                        encode_char(&mut url.path[0], c, c0_control_set);
                    }
                }
                St::Query => {
                    if state_override.is_none() && c == Some('#') || c.is_none() {
                        let set = if is_special(&url.scheme) {
                            special_query_set
                        } else {
                            query_set
                        };
                        let query = url.query.get_or_insert_with(String::new);
                        for code_point in buffer.chars() {
                            encode_char(query, code_point, set);
                        }
                        buffer.clear();
                        if c == Some('#') {
                            url.fragment = Some(String::new());
                            state = St::Fragment;
                        }
                    } else if let Some(c) = c {
                        buffer.push(c);
                    }
                }
                St::Fragment => {
                    if let Some(c) = c {
                        let fragment = url.fragment.get_or_insert_with(String::new);
                        encode_char(fragment, c, fragment_set);
                    }
                }
            }
            if pointer >= len {
                return true;
            }
            pointer += 1;
        }
    }

    // `application/x-www-form-urlencoded`.
    //
    // Node.js decodes a name or value as `querystring.unescape` does: with `decodeURIComponent`,
    // and where that throws, byte by byte (a `%XX` as its byte and any other UTF-16 unit as its
    // low byte) and then as UTF-8. The two differ from the standard's decoding only for text that
    // mixes non-ASCII characters with escapes that are not UTF-8.
    fn form_decode(text: &str) -> String {
        let text = text.replace('+', " ");
        let units: Vec<u16> = text.encode_utf16().collect();
        let escape = |at: usize| -> Option<u8> {
            match (units.get(at), units.get(at + 1), units.get(at + 2)) {
                (Some(&0x25), Some(&high), Some(&low)) => {
                    let digit = |unit: u16| u8::try_from(unit).ok().and_then(hex_value);
                    Some(digit(high)? * 16 + digit(low)?)
                }
                _ => None,
            }
        };
        if !(0..units.len()).any(|at| escape(at).is_some()) {
            return text;
        }
        if let Some(decoded) = form_uri_component(&units, escape) {
            return decoded;
        }
        let mut bytes = Vec::with_capacity(units.len());
        let mut at = 0;
        while at < units.len() {
            if let Some(byte) = escape(at) {
                bytes.push(byte);
                at += 3;
            } else {
                bytes.push(units[at].to_le_bytes()[0]);
                at += 1;
            }
        }
        String::from_utf8_lossy(&bytes).into_owned()
    }

    // ECMAScript's `decodeURIComponent` (none where it throws a URIError).
    fn form_uri_component(units: &[u16], escape: impl Fn(usize) -> Option<u8>) -> Option<String> {
        let mut out = Vec::with_capacity(units.len());
        let mut at = 0;
        while at < units.len() {
            if units[at] != 0x25 {
                out.push(units[at]);
                at += 1;
                continue;
            }
            let lead = escape(at)?;
            at += 3;
            let count = match lead {
                0x00..=0x7F => {
                    out.push(u16::from(lead));
                    continue;
                }
                0xC0..=0xDF => 2,
                0xE0..=0xEF => 3,
                0xF0..=0xF7 => 4,
                _ => return None,
            };
            let mut bytes = vec![lead];
            for _ in 1..count {
                let byte = escape(at)?;
                if byte & 0xC0 != 0x80 {
                    return None;
                }
                bytes.push(byte);
                at += 3;
            }
            let decoded = std::str::from_utf8(&bytes).ok()?;
            out.extend(decoded.encode_utf16());
        }
        String::from_utf16(&out).ok()
    }

    fn parse_form(input: &str) -> Vec<(String, String)> {
        let mut out = Vec::new();
        for sequence in input.split('&') {
            if sequence.is_empty() {
                continue;
            }
            let (name, value) = sequence.split_once('=').unwrap_or((sequence, ""));
            out.push((form_decode(name), form_decode(value)));
        }
        out
    }

    fn form_encode(out: &mut String, text: &str) {
        for c in text.chars() {
            if c == ' ' {
                out.push('+');
            } else {
                encode_char(out, c, form_set);
            }
        }
    }

    fn serialize_form(list: &[(String, String)]) -> String {
        let mut out = String::new();
        for (index, (name, value)) in list.iter().enumerate() {
            if index > 0 {
                out.push('&');
            }
            form_encode(&mut out, name);
            out.push('=');
            form_encode(&mut out, value);
        }
        out
    }

    impl State {
        /// The URL's query changed: its search parameters follow.
        fn query_changed(&mut self) {
            let query = self.url.as_ref().and_then(|url| url.query.clone());
            self.list = query.map(|query| parse_form(&query)).unwrap_or_default();
        }

        /// The search parameters changed: the URL's query follows.
        fn list_changed(&mut self) {
            let serialized = serialize_form(&self.list);
            if let Some(url) = &mut self.url {
                if serialized.is_empty() {
                    url.query = None;
                    url.strip_trailing_spaces();
                } else {
                    url.query = Some(serialized);
                }
            }
        }
    }

    fn make(record: Record) -> Url {
        let mut state = State {
            url: Some(record),
            list: Vec::new(),
        };
        state.query_changed();
        Url(Arc::new(Mutex::new(state)))
    }

    fn parse_with(input: &[u16], base: Option<&[u16]>) -> Option<Record> {
        let base = match base {
            Some(base) => Some(parse_record(&scalar(base), None)?),
            None => None,
        };
        parse_record(&scalar(input), base.as_ref())
    }

    /// `new URL(input, base?)`.
    pub fn new(input: &[u16], base: Option<Vec<u16>>) -> Result<Url, Error> {
        parse_with(input, base.as_deref())
            .map(make)
            .ok_or_else(invalid_url)
    }

    /// `URL.parse(input, base?)`.
    pub fn parse(input: &[u16], base: Option<Vec<u16>>) -> Option<Url> {
        parse_with(input, base.as_deref()).map(make)
    }

    /// `URL.canParse(input, base?)`.
    pub fn can_parse(input: &[u16], base: Option<Vec<u16>>) -> bool {
        parse_with(input, base.as_deref()).is_some()
    }

    /// A URL's component: 0 href, 1 origin, 2 protocol, 3 username, 4 password, 5 host,
    /// 6 hostname, 7 port, 8 pathname, 9 search, 10 hash.
    pub fn get(component: u32, url: Url) -> Vec<u16> {
        let url = record(&url);
        let text = match component {
            0 => url.serialize(false),
            1 => url.origin(),
            2 => format!("{}:", url.scheme),
            3 => url.username,
            4 => url.password,
            5 => match &url.host {
                None => String::new(),
                Some(host) => match url.port {
                    None => serialize_host(host),
                    Some(port) => format!("{}:{port}", serialize_host(host)),
                },
            },
            6 => url.host.as_ref().map(serialize_host).unwrap_or_default(),
            7 => url.port.map(|port| port.to_string()).unwrap_or_default(),
            8 => url.path_text(),
            9 => match url.query {
                Some(query) if !query.is_empty() => format!("?{query}"),
                _ => String::new(),
            },
            _ => match url.fragment {
                Some(fragment) if !fragment.is_empty() => format!("#{fragment}"),
                _ => String::new(),
            },
        };
        units(&text)
    }

    /// Setting a URL's component (the numbers of `get`); setting `href` to an invalid URL
    /// throws.
    pub fn set(component: u32, url: Url, value: &[u16]) -> Result<(), Error> {
        let value = scalar(value);
        let mut state = lock(&url.0);
        let record = state.url.as_mut().expect("a URL's state has a record");
        match component {
            0 => {
                let Some(parsed) = parse_record(&value, None) else {
                    return Err(invalid_url());
                };
                *record = parsed;
                state.query_changed();
            }
            2 => {
                let mut input = value;
                input.push(':');
                run(&input, None, record, Some(St::SchemeStart));
            }
            3 | 4 => {
                if !record.cannot_have_credentials_or_port() {
                    let encoded = encode(&value, userinfo_set);
                    if component == 3 {
                        record.username = encoded;
                    } else {
                        record.password = encoded;
                    }
                }
            }
            5 | 6 => {
                if !record.opaque {
                    let state_override = if component == 5 { St::Host } else { St::Hostname };
                    run(&value, None, record, Some(state_override));
                }
            }
            7 => {
                if !record.cannot_have_credentials_or_port() {
                    if value.is_empty() {
                        record.port = None;
                    } else {
                        run(&value, None, record, Some(St::Port));
                    }
                }
            }
            8 => {
                if !record.opaque {
                    record.path.clear();
                    run(&value, None, record, Some(St::PathStart));
                }
            }
            9 => {
                if value.is_empty() {
                    record.query = None;
                    record.strip_trailing_spaces();
                } else {
                    let input = value.strip_prefix('?').unwrap_or(&value);
                    record.query = Some(String::new());
                    run(input, None, record, Some(St::Query));
                }
                state.query_changed();
            }
            10 => {
                if value.is_empty() {
                    record.fragment = None;
                    record.strip_trailing_spaces();
                } else {
                    let input = value.strip_prefix('#').unwrap_or(&value);
                    record.fragment = Some(String::new());
                    run(input, None, record, Some(St::Fragment));
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// Setting a component other than `href` (which never throws).
    pub fn set_part(component: u32, url: Url, value: &[u16]) {
        let _ = set(component, url, value);
    }

    /// `url.searchParams`.
    pub fn search_params(url: Url) -> SearchParams {
        SearchParams(url.0)
    }

    fn standalone(list: Vec<(String, String)>) -> SearchParams {
        SearchParams(Arc::new(Mutex::new(State {
            url: None,
            list,
        })))
    }

    /// `new URLSearchParams(init?)` of a string (a leading `?` is skipped).
    pub fn params(init: Option<Vec<u16>>) -> SearchParams {
        let init = init.map(|init| scalar(&init)).unwrap_or_default();
        standalone(parse_form(init.strip_prefix('?').unwrap_or(&init)))
    }

    /// Copy the list without keeping a link to the original URL.
    pub fn params_copy(source: SearchParams) -> SearchParams {
        standalone(lock(&source.0).list.clone())
    }

    /// A stored sequence may have rows of any length.
    pub fn params_rows(rows: Vec<Vec<Vec<u16>>>) -> Result<SearchParams, Error> {
        let mut list = Vec::with_capacity(rows.len());
        for row in rows {
            let [name, value] = row.as_slice() else {
                return Err(type_error("Each query pair must be an iterable [name, value] tuple"));
            };
            list.push((scalar(name), scalar(value)));
        }
        Ok(standalone(list))
    }

    /// `new URLSearchParams(pairs)` of names and values (in order).
    pub fn params_of(names: Vec<Vec<u16>>, values: Vec<Vec<u16>>) -> SearchParams {
        standalone(names
                .iter()
                .zip(&values)
                .map(|(name, value)| (scalar(name), scalar(value)))
                .collect())
    }

    /// `params.size`.
    pub fn size(params: SearchParams) -> f64 {
        lock(&params.0).list.len() as f64
    }

    /// `params.get(name)`.
    pub fn param(params: SearchParams, name: &[u16]) -> Option<Vec<u16>> {
        let name = scalar(name);
        lock(&params.0)
            .list
            .iter()
            .find(|(known, _)| *known == name)
            .map(|(_, value)| units(value))
    }

    /// `params.getAll(name)`.
    pub fn param_all(params: SearchParams, name: &[u16]) -> Vec<Vec<u16>> {
        let name = scalar(name);
        lock(&params.0)
            .list
            .iter()
            .filter(|(known, _)| *known == name)
            .map(|(_, value)| units(value))
            .collect()
    }

    /// `params.has(name, value?)`.
    pub fn has(params: SearchParams, name: &[u16], value: Option<Vec<u16>>) -> bool {
        let name = scalar(name);
        let value = value.map(|value| scalar(&value));
        lock(&params.0).list.iter().any(|(known, known_value)| {
            *known == name && value.as_ref().is_none_or(|value| value == known_value)
        })
    }

    /// `params.append(name, value)`.
    pub fn append(params: SearchParams, name: &[u16], value: &[u16]) {
        let mut state = lock(&params.0);
        state.list.push((scalar(name), scalar(value)));
        state.list_changed();
    }

    /// `params.set(name, value)`.
    pub fn set_param(params: SearchParams, name: &[u16], value: &[u16]) {
        let name = scalar(name);
        let value = scalar(value);
        let mut state = lock(&params.0);
        if let Some(first) = state.list.iter().position(|(known, _)| *known == name) {
            state.list[first].1 = value;
            let mut index = 0;
            state.list.retain(|(known, _)| {
                let keep = index <= first || *known != name;
                index += 1;
                keep
            });
        } else {
            state.list.push((name, value));
        }
        state.list_changed();
    }

    /// `params.delete(name, value?)`.
    pub fn delete(params: SearchParams, name: &[u16], value: Option<Vec<u16>>) {
        let name = scalar(name);
        let value = value.map(|value| scalar(&value));
        let mut state = lock(&params.0);
        state.list.retain(|(known, known_value)| {
            !(*known == name && value.as_ref().is_none_or(|value| value == known_value))
        });
        state.list_changed();
    }

    /// `params.sort()`: stable, by the names' UTF-16 code units.
    pub fn sort(params: SearchParams) {
        let mut state = lock(&params.0);
        state
            .list
            .sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
        state.list_changed();
    }

    /// `params.toString()`.
    pub fn params_text(params: SearchParams) -> Vec<u16> {
        units(&serialize_form(&lock(&params.0).list))
    }

    // `node:url`'s file path conversions.

    fn windows(variant: u32) -> bool {
        match variant {
            0 => false,
            1 => true,
            _ => cfg!(windows),
        }
    }

    fn platform() -> &'static str {
        if cfg!(windows) {
            "win32"
        } else if cfg!(target_os = "macos") {
            "darwin"
        } else {
            "linux"
        }
    }

    /// `decodeURIComponent`, as `fileURLToPath` uses it (its `URIError` included).
    fn decode_uri_component(text: &str) -> Result<String, Error> {
        let bytes = text.as_bytes();
        let mut out = Vec::with_capacity(bytes.len());
        let mut at = 0;
        let malformed = || Error::new("URIError", units("URI malformed"));
        let escaped = |at: usize| -> Option<u8> {
            if bytes.get(at) != Some(&b'%') {
                return None;
            }
            Some(hex_value(*bytes.get(at + 1)?)? * 16 + hex_value(*bytes.get(at + 2)?)?)
        };
        while at < bytes.len() {
            if bytes[at] != b'%' {
                out.push(bytes[at]);
                at += 1;
                continue;
            }
            let first = escaped(at).ok_or_else(malformed)?;
            at += 3;
            if first < 0x80 {
                out.push(first);
                continue;
            }
            let count = match first {
                0xC0..=0xDF => 1,
                0xE0..=0xEF => 2,
                0xF0..=0xF7 => 3,
                _ => return Err(malformed()),
            };
            let mut sequence = vec![first];
            for _ in 0..count {
                let next = escaped(at).ok_or_else(malformed)?;
                if next & 0xC0 != 0x80 {
                    return Err(malformed());
                }
                sequence.push(next);
                at += 3;
            }
            let decoded = ::core::str::from_utf8(&sequence).map_err(|_| malformed())?;
            out.extend_from_slice(decoded.as_bytes());
        }
        // The undecoded parts were the text's own (valid) UTF-8.
        String::from_utf8(out).map_err(|_| malformed())
    }

    fn file_url_path(url: &Record, windows: bool) -> Result<String, Error> {
        let path_error = |message: &str| type_error(&format!("File URL path {message}"));
        let hostname = url.host.as_ref().map(serialize_host).unwrap_or_default();
        let pathname = url.path_text();
        let lower = pathname.to_ascii_lowercase();
        if windows {
            if lower.contains("%2f") || lower.contains("%5c") {
                return Err(path_error("must not include encoded \\ or / characters"));
            }
            let mut pathname = pathname.replace('/', "\\");
            if pathname.contains('%') {
                pathname = decode_uri_component(&pathname)?;
            }
            if !hostname.is_empty() {
                let (unicode, _) = ::idna::domain_to_unicode(&hostname);
                return Ok(format!("\\\\{unicode}{pathname}"));
            }
            let units: Vec<u16> = pathname.encode_utf16().collect();
            let letter = units.get(1).copied().unwrap_or(0) | 0x20;
            if !(u16::from(b'a')..=u16::from(b'z')).contains(&letter) || units.get(2) != Some(&u16::from(b':')) {
                return Err(path_error("must be absolute"));
            }
            return Ok(String::from_utf16_lossy(&units[1..]));
        }
        if !hostname.is_empty() {
            return Err(type_error(&format!(
                "File URL host must be \"localhost\" or empty on {}",
                platform()
            )));
        }
        if lower.contains("%2f") {
            return Err(path_error("must not include encoded / characters"));
        }
        if pathname.contains('%') {
            decode_uri_component(&pathname)
        } else {
            Ok(pathname)
        }
    }

    fn file_url_to_path(url: &Record, variant: u32) -> Result<Vec<u16>, Error> {
        if url.scheme != "file" {
            return Err(type_error("The URL must be of scheme file"));
        }
        file_url_path(url, windows(variant)).map(|path| units(&path))
    }

    /// `fileURLToPath(text)` (variant 0 POSIX, 1 Windows, 2 the platform's).
    pub fn file_url_to_path_text(variant: u32, url: &[u16]) -> Result<Vec<u16>, Error> {
        let record = parse_record(&scalar(url), None).ok_or_else(invalid_url)?;
        file_url_to_path(&record, variant)
    }

    /// `fileURLToPath(url)`.
    pub fn file_url_to_path_url(variant: u32, url: Url) -> Result<Vec<u16>, Error> {
        file_url_to_path(&record(&url), variant)
    }

    /// `util.inspect` of a string, as Node.js's error messages quote one.
    fn inspect(text: &[u16]) -> String {
        let has = |unit: u8| text.contains(&u16::from(unit));
        let quote = if !has(b'\'') {
            '\''
        } else if !has(b'"') {
            '"'
        } else if !has(b'`') && !has(b'$') {
            '`'
        } else {
            '\''
        };
        let mut out = String::new();
        out.push(quote);
        for decoded in ::core::char::decode_utf16(text.iter().copied()) {
            match decoded {
                Ok(c) => match c {
                    '\n' => out.push_str("\\n"),
                    '\t' => out.push_str("\\t"),
                    '\r' => out.push_str("\\r"),
                    '\u{8}' => out.push_str("\\b"),
                    '\u{c}' => out.push_str("\\f"),
                    '\u{b}' => out.push_str("\\x0B"),
                    '\\' => out.push_str("\\\\"),
                    c if c == quote => {
                        out.push('\\');
                        out.push(c);
                    }
                    c if c < ' ' || c == '\u{7f}' => out.push_str(&format!("\\x{:02X}", c as u32)),
                    c => out.push(c),
                },
                Err(error) => out.push_str(&format!("\\u{:04X}", error.unpaired_surrogate())),
            }
        }
        out.push(quote);
        out
    }

    /// `pathToFileURL(path)` (variants as `fileURLToPath`'s).
    pub fn path_to_file_url(variant: u32, path: &[u16]) -> Result<Url, Error> {
        let windows = windows(variant);
        let backslash = u16::from(b'\\');
        let is_unc = windows && path.starts_with(&[backslash, backslash]);
        let resolved: Vec<u16> = if is_unc {
            path.to_vec()
        } else {
            super::__tsr_host_path::resolve(if windows { 1 } else { 0 }, ::std::vec![path.to_vec()])
        };
        let mut record = Record {
            scheme: "file".into(),
            host: Some(Host::Empty),
            ..Record::default()
        };
        let escape = |path: &[u16]| -> String {
            let mut out = String::new();
            for c in scalar(path).chars() {
                match c {
                    '%' => out.push_str("%25"),
                    '\\' if windows => out.push('/'),
                    '\\' => out.push_str("%5C"),
                    '\n' => out.push_str("%0A"),
                    '\r' => out.push_str("%0D"),
                    '\t' => out.push_str("%09"),
                    '[' => out.push_str("%5B"),
                    ']' => out.push_str("%5D"),
                    '|' => out.push_str("%7C"),
                    '~' => out.push_str("%7E"),
                    c => out.push(c),
                }
            }
            out
        };
        if is_unc || windows && resolved.starts_with(&[backslash, backslash]) {
            let extended: Vec<u16> = "\\\\?\\UNC\\".encode_utf16().collect();
            let prefix = if resolved.starts_with(&extended) { 8 } else { 2 };
            let end = resolved[prefix.min(resolved.len())..]
                .iter()
                .position(|unit| *unit == backslash)
                .map(|at| at + prefix);
            let reason = match end {
                None => Some("Missing UNC resource path"),
                Some(2) => Some("Empty UNC servername"),
                Some(_) => None,
            };
            if let Some(reason) = reason {
                return Err(type_error(&format!(
                    "The argument 'path' {reason}. Received {}",
                    inspect(&resolved)
                )));
            }
            let end = end.expect("a UNC path has a server");
            let hostname = scalar(&resolved[prefix..end]);
            record.path.clear();
            run(&escape(&resolved[end..]), None, &mut record, Some(St::PathStart));
            // Node.js aborts the process when the server name is not a valid host.
            assert!(
                run(&hostname, None, &mut record, Some(St::Hostname)),
                "pathToFileURL: {hostname:?} is not a valid UNC server name (Node.js aborts)"
            );
            return Ok(make(record));
        }
        let mut resolved = resolved;
        let last = path.last().copied();
        // Node.js compares with the platform's separator, whichever variant resolved the path.
        let separator = if cfg!(windows) { backslash } else { u16::from(b'/') };
        if (last == Some(u16::from(b'/')) || windows && last == Some(backslash))
            && resolved.last() != Some(&separator)
        {
            resolved.push(u16::from(b'/'));
        }
        record.path.clear();
        run(&escape(&resolved), None, &mut record, Some(St::PathStart));
        Ok(make(record))
    }
}
