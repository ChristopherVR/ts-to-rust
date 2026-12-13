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

        /// Takes the body, or fails as undici does once it has been read.
        fn take(&self) -> Result<Vec<u8>, Error> {
            lock(&self.0.body)
                .take()
                .ok_or_else(|| type_error("Body is unusable: Body has already been read"))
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

    /// `fetch(input)` and `fetch(input, init)`, with the init's parts given apart (`headers`
    /// empty and `has_body` false when the init has none).
    pub fn fetch_with(
        input: &[u16],
        method: Option<Vec<u16>>,
        headers: Headers,
        has_body: bool,
        body: Vec<u8>,
        body_type: Option<Vec<u16>>,
    ) -> Promise<Response> {
        fetch(request(
            input,
            method,
            Some(headers),
            has_body.then_some(body),
            body_type,
        ))
    }

    /// `fetch(input, { signal, ... })`: a signal aborted already rejects with its reason, as
    /// undici does; one aborted later rejects the pending request (its response is dropped).
    pub fn fetch_signal(
        input: &[u16],
        method: Option<Vec<u16>>,
        headers: Headers,
        has_body: bool,
        body: Vec<u8>,
        body_type: Option<Vec<u16>>,
        signal: super::__tsr_host_abort::AbortSignal,
    ) -> Promise<Response> {
        let request = request(
            input,
            method,
            Some(headers),
            has_body.then_some(body),
            body_type,
        );
        if super::__tsr_host_abort::aborted(signal.clone()) {
            return Promise::rejected(super::__tsr_host_abort::reason(signal));
        }
        let (aborted, resolver) = Promise::with_resolvers();
        super::__tsr_host_abort::on_abort(&signal, move |reason| resolver.reject(reason));
        super::__tsr_async::race(::std::vec![fetch(request), aborted])
    }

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

    /// What `fetch(input, init)` sends.
    pub struct Request {
        method: String,
        url: String,
        headers: Vec<(String, String)>,
        body: Option<Vec<u8>>,
    }

    /// Methods Fetch normalizes to upper case (others are sent as written).
    const NORMALIZED: [&str; 6] = ["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"];

    /// Checks `fetch`'s arguments as undici does before it starts: the URL (with no base), the
    /// method, a body on GET or HEAD. A body that is text gets undici's default content type.
    pub fn request(
        input: &[u16],
        method: Option<Vec<u16>>,
        headers: Option<Headers>,
        body: Option<Vec<u8>>,
        body_type: Option<Vec<u16>>,
    ) -> Result<Request, Error> {
        let Some(url) = super::__tsr_host_url::parse(input, None) else {
            return Err(type_error(&::std::format!(
                "Failed to parse URL from {}",
                text(input)
            )));
        };
        let url = text(&super::__tsr_host_url::get(0, url));
        let method = method.map_or_else(|| String::from("GET"), |method| text(&method));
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
        if body.is_some() && (method == "GET" || method == "HEAD") {
            return Err(type_error("Request with GET/HEAD method cannot have body."));
        }
        let mut headers = headers.map(|headers| headers.pairs()).unwrap_or_default();
        if let Some(body_type) = body_type
            && !headers.iter().any(|(name, _)| name == "content-type")
        {
            headers.push((String::from("content-type"), text(&body_type)));
        }
        Ok(Request {
            method,
            url,
            headers,
            body,
        })
    }

    /// `fetch(...)` of a request `request` checked: a promise of the response.
    pub fn fetch(request: Result<Request, Error>) -> Promise<Response> {
        match request {
            Ok(request) => send(request),
            // undici rejects the promise; it does not throw.
            Err(error) => Promise::rejected(error),
        }
    }

    fn failed() -> Error {
        type_error("fetch failed")
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn send(request: Request) -> Promise<Response> {
        super::__tsr_async::host_thread(move || exchange(request))
    }

    /// The request over HTTP(S) with ureq, as undici sends it: its default headers unless the
    /// program set them, redirects followed (20 at most), any status a response.
    #[cfg(not(target_arch = "wasm32"))]
    fn exchange(request: Request) -> Result<Response, Error> {
        use ::ureq::ResponseExt;
        let scheme = request.url.split(':').next().unwrap_or_default();
        if scheme != "http" && scheme != "https" {
            return Err(failed());
        }
        let agent: ::ureq::Agent = ::ureq::Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(20)
            .save_redirect_history(true)
            .user_agent("node")
            .build()
            .into();
        let mut builder = ::ureq::http::Request::builder()
            .method(request.method.as_str())
            .uri(request.url.as_str());
        let defaults = [
            ("accept", "*/*"),
            ("accept-language", "*"),
            ("sec-fetch-mode", "cors"),
            ("accept-encoding", "gzip"),
        ];
        for (name, value) in defaults {
            if !request.headers.iter().any(|(other, _)| other == name) {
                builder = builder.header(name, value);
            }
        }
        for (name, value) in &request.headers {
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
        let url = response.get_uri().to_string();
        let redirected = response
            .get_redirect_history()
            .is_some_and(|history| history.len() > 1);
        let headers = response
            .headers()
            .iter()
            .map(|(name, value)| {
                (
                    name.as_str().to_owned(),
                    value
                        .as_bytes()
                        .iter()
                        .map(|&byte| char::from(byte))
                        .collect(),
                )
            })
            .collect();
        let status_text = status.canonical_reason().unwrap_or_default().to_owned();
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

    #[cfg(target_arch = "wasm32")]
    fn send(request: Request) -> Promise<Response> {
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
        let headers = ::js_sys::Array::new();
        for (name, value) in &request.headers {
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
