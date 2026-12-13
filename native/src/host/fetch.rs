/// `fetch`, `Response` and `Headers`, embedded in generated code that uses them (see
/// docs/language/host-apis.md#fetch).
///
/// The request URL is parsed as Node.js parses it (the WHATWG parser of `__tsr_host_url`, with
/// no base). On native targets the request runs on a thread of its own with ureq (rustls, and
/// Mozilla's root certificates, the store Node.js bundles), following up to 20 redirects as
/// undici does; on `wasm32` it is the JavaScript host's own `fetch`. Either way the response
/// arrives whole and settles the promise in a host task. A response of any status resolves; a
/// request that fails (DNS, connection, TLS, an unsupported scheme) rejects with Node.js's
/// `TypeError: fetch failed`.
pub mod __tsr_host_fetch {
    #![allow(dead_code)]

    use super::__tsr_async::Promise;
    use super::__tsr_error::Error;
    use ::std::string::String;
    use ::std::sync::{Arc, Mutex};
    use ::std::vec::Vec;

    fn type_error(message: &str) -> Error {
        Error::new("TypeError", message.encode_utf16().collect())
    }

    fn text(units: &[u16]) -> String {
        String::from_utf16_lossy(units)
    }

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn lock<T>(mutex: &Mutex<T>) -> ::std::sync::MutexGuard<'_, T> {
        mutex
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    /// A header list (Fetch's): names are compared without case, kept lowercase, and read in
    /// name order with the values of one name joined by `, ` (`Set-Cookie` values apart).
    #[derive(Clone, Debug, Default)]
    pub struct Headers(Arc<Mutex<Vec<(String, String)>>>);

    impl PartialEq for Headers {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    /// A header name is an HTTP token; a value has no NUL, CR or LF once its surrounding
    /// HTTP whitespace is removed (Fetch's "normalize").
    fn header(name: &[u16], value: &[u16]) -> Result<(String, String), Error> {
        let name = text(name);
        let token = |c: char| c.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(c);
        if name.is_empty() || !name.chars().all(token) {
            return Err(type_error(&::std::format!(
                "Headers.append: \"{name}\" is an invalid header name."
            )));
        }
        let value = text(value);
        let value = value.trim_matches(|c| matches!(c, ' ' | '\t' | '\n' | '\r'));
        if value.contains(['\0', '\n', '\r']) || value.chars().any(|c| u32::from(c) > 0xFF) {
            return Err(type_error(&::std::format!(
                "Headers.append: \"{value}\" is an invalid header value."
            )));
        }
        Ok((name.to_ascii_lowercase(), value.to_owned()))
    }

    impl Headers {
        pub fn new() -> Headers {
            Headers::default()
        }

        /// `new Headers([[name, value], ...])`, or the headers of a request's init.
        pub fn of(names: Vec<Vec<u16>>, values: Vec<Vec<u16>>) -> Result<Headers, Error> {
            let headers = Headers::new();
            for (name, value) in names.iter().zip(&values) {
                headers.append(name, value)?;
            }
            Ok(headers)
        }

        pub fn append(&self, name: &[u16], value: &[u16]) -> Result<(), Error> {
            let pair = header(name, value)?;
            lock(&self.0).push(pair);
            Ok(())
        }

        pub fn set(&self, name: &[u16], value: &[u16]) -> Result<(), Error> {
            let (name, value) = header(name, value)?;
            let mut list = lock(&self.0);
            match list.iter().position(|(other, _)| *other == name) {
                Some(first) => {
                    list[first].1 = value;
                    let mut index = 0;
                    list.retain(|(other, _)| {
                        index += 1;
                        index - 1 == first || *other != name
                    });
                }
                None => list.push((name, value)),
            }
            Ok(())
        }

        pub fn delete(&self, name: &[u16]) {
            let name = text(name).to_ascii_lowercase();
            lock(&self.0).retain(|(other, _)| *other != name);
        }

        /// `headers.get(name)`: the values of the name joined by `, `, or `null`.
        pub fn get(&self, name: &[u16]) -> Option<Vec<u16>> {
            let name = text(name).to_ascii_lowercase();
            let list = lock(&self.0);
            let values: Vec<&str> = list
                .iter()
                .filter(|(other, _)| *other == name)
                .map(|(_, value)| value.as_str())
                .collect();
            (!values.is_empty()).then(|| units(&values.join(", ")))
        }

        pub fn has(&self, name: &[u16]) -> bool {
            let name = text(name).to_ascii_lowercase();
            lock(&self.0).iter().any(|(other, _)| *other == name)
        }

        /// `headers.getSetCookie()`.
        pub fn set_cookies(&self) -> Vec<Vec<u16>> {
            lock(&self.0)
                .iter()
                .filter(|(name, _)| name == "set-cookie")
                .map(|(_, value)| units(value))
                .collect()
        }

        /// The entries `for...of`, `entries()`, `keys()` and `forEach` visit: sorted by name,
        /// one per name with its values joined (each `Set-Cookie` value on its own).
        pub fn entries(&self) -> Vec<(Vec<u16>, Vec<u16>)> {
            let mut list = lock(&self.0).clone();
            list.sort_by(|a, b| a.0.cmp(&b.0));
            let mut out: Vec<(String, String)> = Vec::new();
            for (name, value) in list {
                match out.last_mut() {
                    Some((last, joined)) if *last == name && name != "set-cookie" => {
                        joined.push_str(", ");
                        joined.push_str(&value);
                    }
                    _ => out.push((name, value)),
                }
            }
            out.into_iter()
                .map(|(name, value)| (units(&name), units(&value)))
                .collect()
        }

        pub fn names(&self) -> Vec<Vec<u16>> {
            self.entries().into_iter().map(|(name, _)| name).collect()
        }

        pub fn values(&self) -> Vec<Vec<u16>> {
            self.entries().into_iter().map(|(_, value)| value).collect()
        }

        fn pairs(&self) -> Vec<(String, String)> {
            lock(&self.0).clone()
        }
    }

    /// A response: its status line, final URL, headers and body, which can be read once.
    #[derive(Clone, Debug)]
    pub struct Response(Arc<Inner>);

    #[derive(Debug)]
    struct Inner {
        status: u16,
        status_text: String,
        url: String,
        redirected: bool,
        headers: Headers,
        /// `None` once read (`bodyUsed`).
        body: Mutex<Option<Vec<u8>>>,
        /// Whether the body is null (`response.body` is `null`): a response to `HEAD`, or of
        /// status 101, 103, 204, 205 or 304, or one constructed without a body.
        null_body: bool,
        /// Whether a reader of `response.body` holds the body.
        locked: ::std::sync::atomic::AtomicBool,
    }

    impl PartialEq for Response {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl Response {
        fn received(
            status: u16,
            status_text: String,
            url: String,
            redirected: bool,
            headers: Vec<(String, String)>,
            body: Vec<u8>,
        ) -> Response {
            Response(Arc::new(Inner {
                status,
                status_text,
                url,
                redirected,
                headers: Headers(Arc::new(Mutex::new(headers))),
                body: Mutex::new(Some(body)),
                null_body: [101, 103, 204, 205, 304].contains(&status),
                locked: ::std::sync::atomic::AtomicBool::new(false),
            }))
        }

        pub fn status(&self) -> f64 {
            f64::from(self.0.status)
        }

        pub fn ok(&self) -> bool {
            (200..300).contains(&self.0.status)
        }

        pub fn status_text(&self) -> Vec<u16> {
            units(&self.0.status_text)
        }

        pub fn url(&self) -> Vec<u16> {
            units(&self.0.url)
        }

        pub fn redirected(&self) -> bool {
            self.0.redirected
        }

        pub fn headers(&self) -> Headers {
            self.0.headers.clone()
        }

        pub fn body_used(&self) -> bool {
            lock(&self.0.body).is_none()
        }

        /// Takes the body, or fails as undici does once it has been read or a reader holds it.
        fn take(&self) -> Result<Vec<u8>, Error> {
            let unusable = || type_error("Body is unusable: Body has already been read");
            if self.0.locked.load(::std::sync::atomic::Ordering::SeqCst) {
                return Err(unusable());
            }
            lock(&self.0.body).take().ok_or_else(unusable)
        }

        /// `response.arrayBuffer()` and `response.bytes()`.
        pub fn bytes(&self) -> Promise<Vec<u8>> {
            Promise::attempt(self.take())
        }

        /// `response.text()`: UTF-8 with a leading byte order mark dropped and malformed
        /// sequences replaced.
        pub fn text(&self) -> Promise<Vec<u16>> {
            Promise::attempt(self.take().map(|bytes| {
                let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
                units(&String::from_utf8_lossy(bytes))
            }))
        }
    }

    /// `response.body`: a stream of the body's bytes, which a reader reads in chunks of up to
    /// 64 KiB (the body has arrived whole, so a chunk is never short of the rest).
    #[derive(Clone, Debug, PartialEq)]
    pub struct BodyStream(Response);

    /// A reader of `response.body`.
    #[derive(Clone, Debug)]
    pub struct BodyReader(Arc<ReaderState>);

    impl PartialEq for BodyReader {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    #[derive(Debug)]
    struct ReaderState {
        response: Response,
        /// The bytes not read yet, once the first read took the body; `None` before it.
        rest: Mutex<Option<(Vec<u8>, usize)>>,
        /// Whether the reader was cancelled or released.
        closed: ::std::sync::atomic::AtomicBool,
    }

    /// What `reader.read()` gives: `{ done, value }`.
    #[derive(Clone, Debug, PartialEq)]
    pub struct ReadResult {
        done: bool,
        value: Option<Vec<u8>>,
    }

    const CHUNK: usize = 64 * 1024;

    pub fn response_body(response: Response) -> Option<BodyStream> {
        (!response.0.null_body).then_some(BodyStream(response))
    }

    pub fn stream_locked(stream: BodyStream) -> bool {
        stream.0.0.locked.load(::std::sync::atomic::Ordering::SeqCst)
    }

    /// `stream.getReader()`: throws once a reader holds the stream.
    pub fn stream_reader(stream: BodyStream) -> Result<BodyReader, Error> {
        if stream.0.0.locked.swap(true, ::std::sync::atomic::Ordering::SeqCst) {
            return Err(type_error("Invalid state: ReadableStream is locked"));
        }
        Ok(BodyReader(Arc::new(ReaderState {
            response: stream.0,
            rest: Mutex::new(None),
            closed: ::std::sync::atomic::AtomicBool::new(false),
        })))
    }

    /// `stream.cancel()`: drops the body (it then reads as used); rejects once a reader holds it.
    pub fn stream_cancel(stream: BodyStream) -> Promise<()> {
        if stream.0.0.locked.load(::std::sync::atomic::Ordering::SeqCst) {
            return Promise::rejected(type_error("Invalid state: ReadableStream is locked"));
        }
        lock(&stream.0.0.body).take();
        Promise::attempt(Ok(()))
    }

    /// `reader.read()`: the next chunk, or `{ done: true }` once the body has been read (or the
    /// reader cancelled).
    pub fn reader_read(reader: BodyReader) -> Promise<ReadResult> {
        let done = ReadResult {
            done: true,
            value: None,
        };
        if reader.0.closed.load(::std::sync::atomic::Ordering::SeqCst) {
            return Promise::attempt(Ok(done));
        }
        let mut rest = lock(&reader.0.rest);
        if rest.is_none() {
            let body = lock(&reader.0.response.0.body).take().unwrap_or_default();
            *rest = Some((body, 0));
        }
        let Some((bytes, offset)) = rest.as_mut() else {
            return Promise::attempt(Ok(done));
        };
        if *offset >= bytes.len() {
            return Promise::attempt(Ok(done));
        }
        let end = bytes.len().min(*offset + CHUNK);
        let value = bytes[*offset..end].to_vec();
        *offset = end;
        Promise::attempt(Ok(ReadResult {
            done: false,
            value: Some(value),
        }))
    }

    /// `reader.cancel()`: later reads are done.
    pub fn reader_cancel(reader: BodyReader) -> Promise<()> {
        reader.0.closed.store(true, ::std::sync::atomic::Ordering::SeqCst);
        lock(&reader.0.rest).take();
        lock(&reader.0.response.0.body).take();
        Promise::attempt(Ok(()))
    }

    /// `reader.releaseLock()`: the stream can take another reader (which continues after what
    /// this one read).
    pub fn reader_release(reader: BodyReader) {
        if reader.0.closed.swap(true, ::std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        if let Some((bytes, offset)) = lock(&reader.0.rest).take() {
            *lock(&reader.0.response.0.body) = Some(bytes[offset..].to_vec());
        }
        reader
            .0
            .response
            .0
            .locked
            .store(false, ::std::sync::atomic::Ordering::SeqCst);
    }

    pub fn result_done(result: ReadResult) -> bool {
        result.done
    }

    /// `result.value` where TypeScript has narrowed `done` to `false`.
    pub fn result_value(result: ReadResult) -> Vec<u8> {
        result.value.unwrap_or_default()
    }

    pub fn result_value_optional(result: ReadResult) -> Option<Vec<u8>> {
        result.value
    }

    /// `new Response(body?, init?)`: the body and its implied content type given apart.
    pub fn response_new(
        has_body: bool,
        body: Vec<u8>,
        body_type: Option<Vec<u16>>,
        status: Option<f64>,
        status_text: Option<Vec<u16>>,
        headers: Option<Headers>,
    ) -> Result<Response, Error> {
        let status = status.unwrap_or(200.0);
        if !(200.0..=599.0).contains(&status) || status.fract() != 0.0 {
            return Err(Error::new(
                "RangeError",
                units("init[\"status\"] must be in the range of 200 to 599, inclusive."),
            ));
        }
        let status = status as u16;
        if has_body && [204, 205, 304].contains(&status) {
            return Err(type_error(&::std::format!(
                "Response constructor: Invalid response status code {status}"
            )));
        }
        let mut pairs = headers.map(|headers| headers.pairs()).unwrap_or_default();
        if has_body
            && let Some(body_type) = body_type
            && !pairs.iter().any(|(name, _)| name == "content-type")
        {
            pairs.push((String::from("content-type"), text(&body_type)));
        }
        Ok(Response(Arc::new(Inner {
            status,
            status_text: status_text.map(|status_text| text(&status_text)).unwrap_or_default(),
            url: String::new(),
            redirected: false,
            headers: Headers(Arc::new(Mutex::new(pairs))),
            body: Mutex::new(Some(if has_body { body } else { Vec::new() })),
            null_body: !has_body,
            locked: ::std::sync::atomic::AtomicBool::new(false),
        })))
    }

    /// `response.blob()`: the body, typed with the response's MIME type as Fetch serializes it.
    pub fn response_blob(response: Response) -> Promise<super::__tsr_host_blob::Blob> {
        let media_type = response
            .headers()
            .get(&units("content-type"))
            .map(|value| mime_type(&text(&value)))
            .unwrap_or_default();
        Promise::attempt(response.take().map(|bytes| {
            super::__tsr_host_blob::build(
                ::std::vec![super::__tsr_host_blob::from_bytes(bytes)],
                &units(&media_type),
            )
        }))
    }

    /// A `Content-Type` value as Fetch's MIME type serializes it: the essence and parameter
    /// names lower-cased, without spaces; empty when it is not a MIME type.
    fn mime_type(value: &str) -> String {
        let mut parts = value.split(';');
        let essence = parts.next().unwrap_or_default().trim().to_ascii_lowercase();
        let token = |text: &str| {
            !text.is_empty()
                && text
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(c))
        };
        match essence.split_once('/') {
            Some((kind, subtype)) if token(kind) && token(subtype) => {}
            _ => return String::new(),
        }
        let mut out = essence;
        for parameter in parts {
            let Some((name, value)) = parameter.split_once('=') else {
                continue;
            };
            let name = name.trim().to_ascii_lowercase();
            if token(&name) && !value.is_empty() {
                out.push(';');
                out.push_str(&name);
                out.push('=');
                out.push_str(value.trim_end());
            }
        }
        out
    }

    // The operations of the host table (native/src/emitter/host.rs): owned receivers first.

    pub fn headers_new() -> Headers {
        Headers::new()
    }

    pub fn headers_of(names: Vec<Vec<u16>>, values: Vec<Vec<u16>>) -> Result<Headers, Error> {
        Headers::of(names, values)
    }

    pub fn headers_append(headers: Headers, name: &[u16], value: &[u16]) -> Result<(), Error> {
        headers.append(name, value)
    }

    pub fn headers_set(headers: Headers, name: &[u16], value: &[u16]) -> Result<(), Error> {
        headers.set(name, value)
    }

    pub fn headers_delete(headers: Headers, name: &[u16]) {
        headers.delete(name);
    }

    pub fn headers_get(headers: Headers, name: &[u16]) -> Option<Vec<u16>> {
        headers.get(name)
    }

    pub fn headers_has(headers: Headers, name: &[u16]) -> bool {
        headers.has(name)
    }

    pub fn headers_set_cookies(headers: Headers) -> Vec<Vec<u16>> {
        headers.set_cookies()
    }

    pub fn headers_names(headers: Headers) -> Vec<Vec<u16>> {
        headers.names()
    }

    pub fn headers_values(headers: Headers) -> Vec<Vec<u16>> {
        headers.values()
    }

    pub fn response_status(response: Response) -> f64 {
        response.status()
    }

    pub fn response_ok(response: Response) -> bool {
        response.ok()
    }

    pub fn response_status_text(response: Response) -> Vec<u16> {
        response.status_text()
    }

    pub fn response_url(response: Response) -> Vec<u16> {
        response.url()
    }

    pub fn response_redirected(response: Response) -> bool {
        response.redirected()
    }

    pub fn response_headers(response: Response) -> Headers {
        response.headers()
    }

    pub fn response_body_used(response: Response) -> bool {
        response.body_used()
    }

    pub fn response_text(response: Response) -> Promise<Vec<u16>> {
        response.text()
    }

    pub fn response_bytes(response: Response) -> Promise<Vec<u8>> {
        response.bytes()
    }

    // @helper host_fetch_json
    /// `response.json()`: the body's text parsed as `JSON.parse` parses it, a dynamic value.
    pub fn response_json(response: Response) -> Promise<super::__tsr_dyn::Value> {
        Promise::attempt(response.take().and_then(|bytes| {
            let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
            super::__tsr_dyn::json_parse(&units(&String::from_utf8_lossy(bytes)))
        }))
    }
    // @end-helper

    /// The body of a request without one (`has_body` false).
    pub fn empty_body() -> Vec<u8> {
        Vec::new()
    }

    /// A string body as UTF-8 (lone surrogates replaced, as `TextEncoder` does).
    pub fn utf8(text: &[u16]) -> Vec<u8> {
        String::from_utf16_lossy(text).into_bytes()
    }

    pub fn blob_bytes(blob: super::__tsr_host_blob::Blob) -> Vec<u8> {
        super::__tsr_host_blob::contents(&blob)
    }

    /// A Blob body's content type: its `type`, unless empty.
    pub fn blob_type(blob: super::__tsr_host_blob::Blob) -> Option<Vec<u16>> {
        let media_type = super::__tsr_host_blob::media_type(blob);
        (!media_type.is_empty()).then_some(media_type)
    }

    /// A fetch input (`RequestInfo | URL`): a string, a URL or a `Request`.
    #[derive(Clone, Debug)]
    pub enum Input {
        Text(Vec<u16>),
        Url(super::__tsr_host_url::Url),
        Request(Request),
    }

    pub fn input_text(text: &[u16]) -> Input {
        Input::Text(text.to_vec())
    }

    pub fn input_url(url: super::__tsr_host_url::Url) -> Input {
        Input::Url(url)
    }

    pub fn input_request(request: Request) -> Input {
        Input::Request(request)
    }

    /// What a `RequestInit` sets (`None` for what it leaves out).
    #[derive(Clone, Debug, Default)]
    pub struct RequestInit {
        method: Option<Vec<u16>>,
        headers: Option<Headers>,
        /// The body and the content type it implies.
        body: Option<(Vec<u8>, Option<Vec<u16>>)>,
        signal: Option<super::__tsr_host_abort::AbortSignal>,
        /// The other string and boolean members (`redirect`, `credentials`, `keepalive`, ...),
        /// as strings: native requests use `redirect`, and a JavaScript host gets them all.
        options: Vec<(String, String)>,
    }

    impl PartialEq for RequestInit {
        fn eq(&self, _: &Self) -> bool {
            false
        }
    }

    /// A `RequestInit` object literal, its members given apart (`has_body` false and `body`
    /// empty when it has no body; `names` and `values` the other members).
    #[allow(clippy::too_many_arguments)]
    pub fn init(
        method: Option<Vec<u16>>,
        headers: Option<Headers>,
        has_body: bool,
        body: Vec<u8>,
        body_type: Option<Vec<u16>>,
        signal: Option<super::__tsr_host_abort::AbortSignal>,
        names: Vec<Vec<u16>>,
        values: Vec<Vec<u16>>,
    ) -> RequestInit {
        RequestInit {
            method,
            headers,
            body: has_body.then_some((body, body_type)),
            signal,
            options: names
                .iter()
                .zip(&values)
                .map(|(name, value)| (text(name), text(value)))
                .collect(),
        }
    }

    /// A `Request`: what `fetch` sends, checked when it was made.
    #[derive(Clone, Debug)]
    pub struct Request(Arc<Outgoing>);

    impl PartialEq for Request {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    #[derive(Debug)]
    struct Outgoing {
        method: String,
        url: String,
        headers: Headers,
        body: Option<Vec<u8>>,
        signal: Option<super::__tsr_host_abort::AbortSignal>,
        options: Vec<(String, String)>,
    }

    impl Outgoing {
        fn option(&self, name: &str) -> Option<&str> {
            self.options
                .iter()
                .rev()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.as_str())
        }
    }

    /// Methods Fetch normalizes to upper case (others are sent as written).
    const NORMALIZED: [&str; 6] = ["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"];

    /// Checks a request as undici's `Request` constructor does: the URL (with no base), the
    /// method, a body on GET or HEAD. A body that is text gets undici's default content type.
    /// The init's members replace a `Request` input's.
    fn outgoing(input: Input, init: Option<RequestInit>) -> Result<Outgoing, Error> {
        let init = init.unwrap_or_default();
        let (url, base) = match input {
            Input::Text(input) => {
                let Some(url) = super::__tsr_host_url::parse(&input, None) else {
                    return Err(type_error(&::std::format!(
                        "Failed to parse URL from {}",
                        text(&input)
                    )));
                };
                (text(&super::__tsr_host_url::get(0, url)), None)
            }
            Input::Url(url) => (text(&super::__tsr_host_url::get(0, url)), None),
            Input::Request(request) => (request.0.url.clone(), Some(request.0)),
        };
        let method = match (&init.method, &base) {
            (Some(method), _) => text(method),
            (None, Some(base)) => base.method.clone(),
            (None, None) => String::from("GET"),
        };
        let token = |c: char| c.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(c);
        if method.is_empty() || !method.chars().all(token) {
            return Err(type_error(&::std::format!(
                "'{method}' is not a valid HTTP method."
            )));
        }
        let upper = method.to_ascii_uppercase();
        if ["CONNECT", "TRACE", "TRACK"].contains(&upper.as_str()) {
            return Err(type_error(&::std::format!(
                "'{method}' HTTP method is unsupported."
            )));
        }
        let method = if NORMALIZED.contains(&upper.as_str()) {
            upper
        } else {
            method
        };
        let headers = match (init.headers, &base) {
            (Some(headers), _) => Headers(Arc::new(Mutex::new(headers.pairs()))),
            (None, Some(base)) => Headers(Arc::new(Mutex::new(base.headers.pairs()))),
            (None, None) => Headers::new(),
        };
        let body = match (init.body, &base) {
            (Some((body, body_type)), _) => {
                if let Some(body_type) = body_type
                    && !headers.pairs().iter().any(|(name, _)| name == "content-type")
                {
                    lock(&headers.0).push((String::from("content-type"), text(&body_type)));
                }
                Some(body)
            }
            (None, Some(base)) => base.body.clone(),
            (None, None) => None,
        };
        if body.is_some() && (method == "GET" || method == "HEAD") {
            return Err(type_error("Request with GET/HEAD method cannot have body."));
        }
        let mut options = base.as_ref().map(|base| base.options.clone()).unwrap_or_default();
        options.extend(init.options);
        Ok(Outgoing {
            method,
            url,
            headers,
            body,
            signal: init.signal.or_else(|| base.and_then(|base| base.signal.clone())),
            options,
        })
    }

    /// `new Request(input, init?)`: throws what `fetch` would reject with.
    pub fn request_new(input: Input, init: Option<RequestInit>) -> Result<Request, Error> {
        outgoing(input, init).map(|outgoing| Request(Arc::new(outgoing)))
    }

    pub fn request_url(request: Request) -> Vec<u16> {
        units(&request.0.url)
    }

    pub fn request_method(request: Request) -> Vec<u16> {
        units(&request.0.method)
    }

    pub fn request_headers(request: Request) -> Headers {
        request.0.headers.clone()
    }

    /// `fetch(input, init?)`: a promise of the response. Undici rejects (it does not throw) when
    /// the request is invalid, and with the signal's reason when it has aborted or aborts before
    /// the response arrives (the response is then dropped).
    pub fn fetch(input: Input, init: Option<RequestInit>) -> Promise<Response> {
        let request = match outgoing(input, init) {
            Ok(request) => request,
            Err(error) => return Promise::rejected(error),
        };
        let Some(signal) = request.signal.clone() else {
            return send(request);
        };
        if super::__tsr_host_abort::aborted(signal.clone()) {
            return Promise::rejected(super::__tsr_host_abort::reason(signal));
        }
        let (aborted, resolver) = Promise::with_resolvers();
        super::__tsr_host_abort::on_abort(&signal, move |reason| resolver.reject(reason));
        super::__tsr_async::race(::std::vec![send(request), aborted])
    }

    fn failed() -> Error {
        type_error("fetch failed")
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn send(request: Outgoing) -> Promise<Response> {
        super::__tsr_async::host_thread(move || exchange(request))
    }

    /// The request over HTTP(S) with ureq, as undici sends it: its default headers unless the
    /// program set them, redirects followed (20 at most), any status a response.
    #[cfg(not(target_arch = "wasm32"))]
    fn exchange(request: Outgoing) -> Result<Response, Error> {
        use ::ureq::ResponseExt;
        let scheme = request.url.split(':').next().unwrap_or_default();
        if scheme != "http" && scheme != "https" {
            return Err(failed());
        }
        // `redirect: 'error'` and `'manual'` stop at the first redirect: undici rejects the
        // first and resolves to the redirect response itself for the second.
        let redirect = request.option("redirect").unwrap_or("follow").to_owned();
        let follow = redirect == "follow";
        let config = ::ureq::Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(if follow { 20 } else { 0 })
            .max_redirects_will_error(follow)
            .save_redirect_history(true)
            .user_agent("node")
            .build();
        // The head of the response as received: its reason phrase and header values, which
        // ureq's parser does not keep as undici does.
        let head = ::std::sync::Arc::new(::std::sync::Mutex::new(::std::vec::Vec::new()));
        let agent = ::ureq::Agent::with_parts(
            config,
            heads::Observing {
                inner: ::ureq::unversioned::transport::DefaultConnector::new(),
                head: head.clone(),
            },
            ::ureq::unversioned::resolver::DefaultResolver::default(),
        );
        let mut builder = ::ureq::http::Request::builder()
            .method(request.method.as_str())
            .uri(request.url.as_str());
        let defaults = [
            ("accept", "*/*"),
            ("accept-language", "*"),
            ("sec-fetch-mode", "cors"),
            ("accept-encoding", "gzip"),
        ];
        let headers = request.headers.pairs();
        for (name, value) in defaults {
            if !headers.iter().any(|(other, _)| other == name) {
                builder = builder.header(name, value);
            }
        }
        for (name, value) in &headers {
            builder = builder.header(name.as_str(), value.as_str());
        }
        let response = match request.body {
            Some(body) => builder
                .body(body)
                .map_err(|_| failed())
                .and_then(|req| agent.run(req).map_err(|_| failed())),
            None => builder
                .body(())
                .map_err(|_| failed())
                .and_then(|req| agent.run(req).map_err(|_| failed())),
        }?;
        let status = response.status();
        if redirect == "error"
            && status.is_redirection()
            && response.headers().contains_key("location")
        {
            return Err(failed());
        }
        let url = response.get_uri().to_string();
        let redirected = response
            .get_redirect_history()
            .is_some_and(|history| history.len() > 1);
        let received = ::core::mem::take(
            &mut *head
                .lock()
                .unwrap_or_else(::std::sync::PoisonError::into_inner),
        );
        let (status_text, headers) = heads::parse(&received).unwrap_or_else(|| {
            let headers = response
                .headers()
                .iter()
                .map(|(name, value)| (name.as_str().to_owned(), latin1(value.as_bytes())))
                .collect();
            (
                status.canonical_reason().unwrap_or_default().to_owned(),
                headers,
            )
        });
        let mut response = response;
        let body = response
            .body_mut()
            .with_config()
            .limit(u64::MAX)
            .read_to_vec()
            .map_err(|_| failed())?;
        // The final URL as WHATWG serializes it (ureq's URI keeps the request's form).
        let url = super::__tsr_host_url::parse(&units(&url), None)
            .map_or(url, |parsed| text(&super::__tsr_host_url::get(0, parsed)));
        Ok(Response::received(
            status.as_u16(),
            status_text,
            url,
            redirected,
            headers,
            body,
        ))
    }

    /// Bytes as Latin-1 text, as undici reads a received head.
    #[cfg(not(target_arch = "wasm32"))]
    fn latin1(bytes: &[u8]) -> String {
        bytes.iter().map(|&byte| char::from(byte)).collect()
    }

    /// The response head as received. A transport between ureq and the connection (TLS
    /// decrypted) keeps the last head ureq reads, which is the final response's when `run`
    /// returns: ureq consumes a whole head at once, then the body.
    #[cfg(not(target_arch = "wasm32"))]
    mod heads {
        use ::std::sync::{Arc, Mutex};
        use ::ureq::unversioned::transport::{
            Buffers, ConnectionDetails, Connector, DefaultConnector, LazyBuffers, NextTimeout,
            Transport,
        };

        #[derive(Debug)]
        pub(super) struct Observing {
            pub(super) inner: DefaultConnector,
            pub(super) head: Arc<Mutex<Vec<u8>>>,
        }

        impl Connector<()> for Observing {
            type Out = Observed;

            fn connect(
                &self,
                details: &ConnectionDetails,
                chained: Option<()>,
            ) -> Result<Option<Observed>, ::ureq::Error> {
                let config = details.config;
                Ok(self.inner.connect(details, chained)?.map(|inner| Observed {
                    inner,
                    buffers: Watched {
                        buffers: LazyBuffers::new(
                            config.input_buffer_size(),
                            config.output_buffer_size(),
                        ),
                        head: self.head.clone(),
                    },
                }))
            }
        }

        /// ureq reads and writes these buffers; the connection's own are filled from and
        /// drained to them.
        #[derive(Debug)]
        pub(super) struct Observed {
            inner: Box<dyn Transport>,
            buffers: Watched,
        }

        #[derive(Debug)]
        struct Watched {
            buffers: LazyBuffers,
            head: Arc<Mutex<Vec<u8>>>,
        }

        impl Buffers for Watched {
            fn output(&mut self) -> &mut [u8] {
                self.buffers.output()
            }

            fn input(&self) -> &[u8] {
                self.buffers.input()
            }

            fn input_append_buf(&mut self) -> &mut [u8] {
                self.buffers.input_append_buf()
            }

            fn input_appended(&mut self, amount: usize) {
                self.buffers.input_appended(amount);
            }

            fn input_consume(&mut self, amount: usize) {
                let consumed = &self.buffers.input()[..amount.min(self.buffers.input().len())];
                if consumed.starts_with(b"HTTP/") && consumed.ends_with(b"\r\n\r\n") {
                    *self.head.lock().unwrap_or_else(::std::sync::PoisonError::into_inner) =
                        consumed.to_vec();
                }
                self.buffers.input_consume(amount);
            }

            fn tmp_and_output(&mut self) -> (&mut [u8], &mut [u8]) {
                self.buffers.tmp_and_output()
            }

            fn can_use_input(&self) -> bool {
                self.buffers.can_use_input()
            }
        }

        impl Observed {
            /// Moves what the connection has received into ureq's buffer: whether any moved.
            fn take_input(&mut self) -> bool {
                let available = self.inner.buffers().input();
                let free = self.buffers.buffers.input_append_buf();
                let amount = available.len().min(free.len());
                free[..amount].copy_from_slice(&available[..amount]);
                self.buffers.buffers.input_appended(amount);
                self.inner.buffers().input_consume(amount);
                amount > 0
            }
        }

        impl Transport for Observed {
            fn buffers(&mut self) -> &mut dyn Buffers {
                &mut self.buffers
            }

            fn transmit_output(
                &mut self,
                amount: usize,
                timeout: NextTimeout,
            ) -> Result<(), ::ureq::Error> {
                let mut sent = 0;
                while sent < amount {
                    let target = self.inner.buffers().output();
                    let part = (amount - sent).min(target.len());
                    target[..part].copy_from_slice(&self.buffers.buffers.output()[sent..sent + part]);
                    self.inner.transmit_output(part, timeout)?;
                    sent += part;
                }
                Ok(())
            }

            fn await_input(&mut self, timeout: NextTimeout) -> Result<bool, ::ureq::Error> {
                if self.take_input() {
                    return Ok(true);
                }
                let more = self.inner.await_input(timeout)?;
                Ok(self.take_input() || more)
            }

            fn is_open(&mut self) -> bool {
                self.inner.is_open()
            }

            fn is_tls(&self) -> bool {
                self.inner.is_tls()
            }
        }

        /// The reason phrase and the header fields of a response head, as undici reports
        /// them: a value without its leading whitespace, but with any trailing whitespace.
        pub(super) fn parse(head: &[u8]) -> Option<(String, Vec<(String, String)>)> {
            let mut lines = head.split(|&byte| byte == b'\n').map(|line| line.strip_suffix(b"\r").unwrap_or(line));
            let status = lines.next()?;
            let mut parts = status.splitn(3, |&byte| byte == b' ');
            parts.next()?;
            parts.next()?;
            let reason = super::latin1(parts.next().unwrap_or_default());
            let mut headers = Vec::new();
            for line in lines.filter(|line| !line.is_empty()) {
                let colon = line.iter().position(|&byte| byte == b':')?;
                let name = super::latin1(&line[..colon]).to_ascii_lowercase();
                let value = &line[colon + 1..];
                let start = value.iter().position(|&byte| byte != b' ' && byte != b'\t').unwrap_or(value.len());
                headers.push((name, super::latin1(&value[start..])));
            }
            Some((reason, headers))
        }
    }

    #[cfg(target_arch = "wasm32")]
    fn send(request: Outgoing) -> Promise<Response> {
        use ::wasm_bindgen::JsCast;
        use ::wasm_bindgen::prelude::*;

        #[wasm_bindgen]
        extern "C" {
            #[wasm_bindgen(js_name = fetch)]
            fn __tsr_fetch(input: &str, init: &::js_sys::Object) -> ::js_sys::Promise;
        }

        let (promise, done) = super::__tsr_async::host_pending::<Response>();
        let init = ::js_sys::Object::new();
        let set = |key: &str, value: &JsValue| {
            let _ = ::js_sys::Reflect::set(&init, &JsValue::from_str(key), value);
        };
        set("method", &JsValue::from_str(&request.method));
        // The other init members as the program gave them (`keepalive` is a boolean).
        for (name, value) in &request.options {
            let value = match (name.as_str(), value.as_str()) {
                ("keepalive", value) => JsValue::from_bool(value == "true"),
                (_, value) => JsValue::from_str(value),
            };
            set(name, &value);
        }
        let headers = ::js_sys::Array::new();
        for (name, value) in &request.headers.pairs() {
            headers.push(&::js_sys::Array::of2(
                &JsValue::from_str(name),
                &JsValue::from_str(value),
            ));
        }
        set("headers", &headers);
        if let Some(body) = &request.body {
            set("body", &::js_sys::Uint8Array::from(body.as_slice()));
        }
        let get = |object: &JsValue, key: &str| {
            ::js_sys::Reflect::get(object, &JsValue::from_str(key)).unwrap_or(JsValue::UNDEFINED)
        };
        let done = ::std::rc::Rc::new(::core::cell::RefCell::new(Some(done)));
        let fail = {
            let done = done.clone();
            move || {
                if let Some(done) = done.borrow_mut().take() {
                    done.done(Err(failed()));
                }
            }
        };
        let on_response = {
            let done = done.clone();
            let fail = fail.clone();
            Closure::once(move |response: JsValue| {
                let status = get(&response, "status").as_f64().unwrap_or(0.0) as u16;
                let status_text = get(&response, "statusText").as_string().unwrap_or_default();
                let url = get(&response, "url").as_string().unwrap_or_default();
                let redirected = get(&response, "redirected").as_bool().unwrap_or(false);
                let mut headers = Vec::new();
                let entries = get(&response, "headers");
                if let Ok(Some(iterator)) = ::js_sys::try_iter(&entries) {
                    for entry in iterator.flatten() {
                        let pair: ::js_sys::Array = entry.unchecked_into();
                        headers.push((
                            pair.get(0).as_string().unwrap_or_default(),
                            pair.get(1).as_string().unwrap_or_default(),
                        ));
                    }
                }
                let read = get(&response, "arrayBuffer")
                    .dyn_into::<::js_sys::Function>()
                    .ok()
                    .and_then(|read| read.call0(&response).ok());
                let Some(read) = read.and_then(|read| read.dyn_into::<::js_sys::Promise>().ok())
                else {
                    fail();
                    return;
                };
                let on_body = Closure::once(move |buffer: JsValue| {
                    let body = ::js_sys::Uint8Array::new(&buffer).to_vec();
                    if let Some(done) = done.borrow_mut().take() {
                        done.done(Ok(Response::received(
                            status,
                            status_text,
                            url,
                            redirected,
                            headers,
                            body,
                        )));
                    }
                });
                let on_error = Closure::once(move |_: JsValue| fail());
                let _ = read.then2(&on_body, &on_error);
                on_body.forget();
                on_error.forget();
            })
        };
        let on_error = Closure::once(move |_: JsValue| fail());
        let _ = __tsr_fetch(&request.url, &init).then2(&on_response, &on_error);
        on_response.forget();
        on_error.forget();
        promise
    }
}
