/// `fetch`, `Response` and `Headers`, embedded in generated code that uses them (see
/// docs/language/host-apis.md#fetch).
///
/// The request URL is parsed as Node.js parses it (the WHATWG parser of `__tsr_host_url`, with
/// no base). On native targets the request runs on a thread of its own with ureq (rustls, and
/// Mozilla's root certificates, the store Node.js bundles), following up to 20 redirects as
/// undici does; on `wasm32` it is the JavaScript host's own `fetch`. Either way the response
/// arrives whole and settles the promise in a host task. A `data:` URL is answered here as
/// Fetch's data URL processor reads it, in microtasks as undici's is. A response of any status resolves; a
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
    pub struct Headers {
        list: Arc<Mutex<Vec<(String, String)>>>,
        immutable: bool,
    }

    impl PartialEq for Headers {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.list, &other.list)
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
        fn from_pairs(pairs: Vec<(String, String)>, immutable: bool) -> Headers {
            Headers {
                list: Arc::new(Mutex::new(pairs)),
                immutable,
            }
        }

        fn check_mutable(&self) -> Result<(), Error> {
            if self.immutable {
                return Err(type_error("immutable"));
            }
            Ok(())
        }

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
            self.check_mutable()?;
            lock(&self.list).push(pair);
            Ok(())
        }

        pub fn set(&self, name: &[u16], value: &[u16]) -> Result<(), Error> {
            let (name, value) = header(name, value)?;
            self.check_mutable()?;
            let mut list = lock(&self.list);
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

        pub fn delete(&self, name: &[u16]) -> Result<(), Error> {
            self.check_mutable()?;
            let name = text(name).to_ascii_lowercase();
            lock(&self.list).retain(|(other, _)| *other != name);
            Ok(())
        }

        /// `headers.get(name)`: the values of the name joined by `, `, or `null`.
        pub fn get(&self, name: &[u16]) -> Option<Vec<u16>> {
            let name = text(name).to_ascii_lowercase();
            let list = lock(&self.list);
            let values: Vec<&str> = list
                .iter()
                .filter(|(other, _)| *other == name)
                .map(|(_, value)| value.as_str())
                .collect();
            (!values.is_empty()).then(|| units(&values.join(", ")))
        }

        pub fn has(&self, name: &[u16]) -> bool {
            let name = text(name).to_ascii_lowercase();
            lock(&self.list).iter().any(|(other, _)| *other == name)
        }

        /// `headers.getSetCookie()`.
        pub fn set_cookies(&self) -> Vec<Vec<u16>> {
            lock(&self.list)
                .iter()
                .filter(|(name, _)| name == "set-cookie")
                .map(|(_, value)| units(value))
                .collect()
        }

        /// The entries `for...of`, `entries()`, `keys()` and `forEach` visit: sorted by name,
        /// one per name with its values joined (each `Set-Cookie` value on its own).
        pub fn entries(&self) -> Vec<(Vec<u16>, Vec<u16>)> {
            let mut list = lock(&self.list).clone();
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

        pub fn entries_with_owner(&self) -> Vec<(Vec<u16>, Vec<u16>, Headers)> {
            self.entries()
                .into_iter()
                .map(|(name, value)| (name, value, self.clone()))
                .collect()
        }

        pub fn names(&self) -> Vec<Vec<u16>> {
            self.entries().into_iter().map(|(name, _)| name).collect()
        }

        pub fn values(&self) -> Vec<Vec<u16>> {
            self.entries().into_iter().map(|(_, value)| value).collect()
        }

        fn pairs(&self) -> Vec<(String, String)> {
            lock(&self.list).clone()
        }
    }

    /// A response: its status line, final URL, headers and body, which can be read once.
    #[derive(Clone, Debug)]
    pub struct Response(Arc<Inner>);

    #[derive(Debug)]
    struct Inner {
        kind: String,
        status: u16,
        status_text: String,
        url: String,
        redirected: bool,
        headers: Headers,
        /// Cloning replaces the stream. A null body never becomes used.
        body: Mutex<Option<BodyStream>>,
    }

    impl PartialEq for Response {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl Response {
        fn received(
            kind: String,
            status: u16,
            status_text: String,
            url: String,
            redirected: bool,
            headers: Vec<(String, String)>,
            body: Option<Vec<u8>>,
        ) -> Response {
            Response(Arc::new(Inner {
                kind,
                status,
                status_text,
                url,
                redirected,
                headers: Headers::from_pairs(headers, true),
                body: Mutex::new(body.map(|bytes| BodyStream::new(Arc::new(bytes)))),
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
            lock(&self.0.body)
                .as_ref()
                .is_some_and(|stream| lock(&stream.0).disturbed)
        }

        /// Takes the body, or fails as undici does once it has been read or a reader holds it.
        /// The bytes, and when undici's read of its body stream settles.
        fn take(&self) -> (Result<Vec<u8>, Error>, Arrival) {
            let body = lock(&self.0.body);
            let Some(stream) = body.as_ref() else {
                return (Ok(Vec::new()), Arrival::now());
            };
            let mut state = lock(&stream.0);
            if state.locked || state.disturbed {
                return (
                    Err(type_error("Body is unusable: Body has already been read")),
                    Arrival::now(),
                );
            }
            state.locked = true;
            state.disturbed = true;
            let arrival = Arrival::blob(state.source.as_ref(), state.tee.as_ref())
                .unwrap_or_else(|| {
                    Arrival::of(
                        state.tee.clone(),
                        state.bytes.is_empty(),
                        self.0.kind == "basic",
                    )
                });
            state.finish(false);
            let bytes = Arc::unwrap_or_clone(::core::mem::take(&mut state.bytes));
            (Ok(bytes), arrival)
        }

        /// `response.arrayBuffer()` and `response.bytes()`.
        pub fn bytes(&self) -> Promise<Vec<u8>> {
            let (bytes, arrival) = self.take();
            later(arrival, bytes)
        }

        /// `response.text()`: UTF-8 with a leading byte order mark dropped and malformed
        /// sequences replaced.
        pub fn text(&self) -> Promise<Vec<u16>> {
            let (bytes, arrival) = self.take();
            later(
                arrival,
                bytes.map(|bytes| {
                    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
                    units(&String::from_utf8_lossy(bytes))
                }),
            )
        }
    }

    pub fn response_type(response: Response) -> Vec<u16> {
        units(&response.0.kind)
    }

    pub fn response_error() -> Response {
        Response::received(
            String::from("error"),
            0,
            String::new(),
            String::new(),
            false,
            Vec::new(),
            None,
        )
    }

    /// The entire payload has arrived. Tee the stream by sharing its immutable
    /// bytes, with a separate lock, disturbance flag and offset for each branch.
    pub fn response_clone(response: Response) -> Result<Response, Error> {
        let inner = &response.0;
        let mut body = lock(&inner.body);
        let branch = if let Some(stream) = body.as_ref() {
            let mut old = lock(&stream.0);
            if old.locked || old.disturbed {
                return Err(type_error(
                    "Response.clone: Body has already been consumed.",
                ));
            }
            // An earlier response.body reference stays locked to the tee.
            old.locked = true;
            let bytes = ::core::mem::take(&mut old.bytes);
            let tee = tee_over(old.tee.take());
            let source = old.source.clone();
            drop(old);
            let first = BodyStream::branch(bytes.clone(), (tee.clone(), false));
            lock(&first.0).source.clone_from(&source);
            *body = Some(first);
            let second = BodyStream::branch(bytes, (tee, true));
            lock(&second.0).source = source;
            Some(second)
        } else {
            None
        };
        Ok(Response(Arc::new(Inner {
            kind: inner.kind.clone(),
            status: inner.status,
            status_text: inner.status_text.clone(),
            url: inner.url.clone(),
            redirected: inner.redirected,
            headers: Headers::from_pairs(inner.headers.pairs(), inner.headers.immutable),
            body: Mutex::new(branch),
        })))
    }

    #[derive(Clone, Debug)]
    pub struct BodyStream(Arc<Mutex<StreamState>>);

    #[derive(Debug, Default)]
    struct StreamState {
        bytes: Arc<Vec<u8>>,
        offset: usize,
        locked: bool,
        disturbed: bool,
        tee: Option<Branch>,
        source: Option<BlobSource>,
    }

    /// The stream a Blob body is read from, which a body and its clones share.
    #[derive(Debug, Default)]
    struct Source {
        /// The event loop turns still to take before its bytes have come.
        turns: u32,
        reading: bool,
        waiting: Waiting,
    }

    type BlobSource = Arc<Mutex<Source>>;

    fn blob_source(turns: f64) -> Option<BlobSource> {
        (turns > 0.0).then(|| {
            Arc::new(Mutex::new(Source {
                turns: turns as u32,
                ..Source::default()
            }))
        })
    }

    /// Takes `turns` turns of the event loop, then releases the reads of the Blob.
    fn turn(source: BlobSource, turns: u32) {
        super::__tsr_async::set_immediate(Box::new(move || {
            if turns > 1 {
                turn(source, turns - 1);
            } else {
                let waiting = {
                    let mut state = lock(&source);
                    state.turns = 0;
                    ::core::mem::take(&mut state.waiting)
                };
                waiting.release();
            }
        }));
    }

    /// A branch of a tee: whether it is the second one, which the clone reads.
    type Branch = (Arc<Mutex<Tee>>, bool);

    type Job = Box<dyn FnOnce() + Send>;

    /// Reads waiting for a tee, with the branch each reads.
    #[derive(Default)]
    struct Waiting(Vec<(bool, Job)>);

    impl ::core::fmt::Debug for Waiting {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.debug_tuple("Waiting").field(&self.0.len()).finish()
        }
    }

    impl Waiting {
        /// Runs the jobs in the order the tee serves its branches.
        fn release(mut self) {
            self.0.sort_by_key(|(second, _)| *second);
            for (_, job) in self.0 {
                job();
            }
        }
    }

    /// A cancelled branch waits for the source to close. The source closes
    /// when a branch reaches EOF or all branches have cancelled.
    #[derive(Debug, Default)]
    struct Tee {
        parent: Option<Branch>,
        closed: bool,
        /// Whether a read has pulled the source through this tee, and whether the chunk came.
        pulled: bool,
        delivered: bool,
        /// Whether the microtask that starts the branches has run.
        started: bool,
        /// Reads waiting for the chunk, and for the tee of an empty body to start.
        waiting: Waiting,
        closing: Waiting,
        pending: Vec<Promise<()>>,
    }

    /// A new tee over `parent`, whose branches start a microtask later.
    fn tee_over(parent: Option<Branch>) -> Arc<Mutex<Tee>> {
        let tee = Arc::new(Mutex::new(Tee {
            parent,
            ..Tee::default()
        }));
        let starting = tee.clone();
        super::__tsr_async::queue_microtask(move || {
            lock(&starting).started = true;
            Ok(())
        });
        tee
    }

    /// When undici's `consumeBody` has read a body to its end: two microtasks after its one
    /// chunk came (one for an empty body a response received). The chunk of a cloned body
    /// comes through its tees, a microtask for each no read has pulled yet and one more before
    /// the first tee has started, to the reads of both branches at once.
    struct Arrival(Option<Arc<Mutex<Option<Job>>>>);

    impl Arrival {
        fn now() -> Self {
            Self(None)
        }

        /// The arrival of a Blob body whose stream has not been read to its end.
        fn blob(source: Option<&BlobSource>, branch: Option<&Branch>) -> Option<Self> {
            let source = source?;
            let mut state = lock(source);
            if state.turns == 0 {
                return None;
            }
            let slot: Arc<Mutex<Option<Job>>> = Arc::default();
            let filled = slot.clone();
            let second = branch.is_some_and(|(_, second)| *second);
            state.waiting.0.push((
                second,
                Box::new(move || {
                    let job = lock(&filled).take();
                    if let Some(job) = job {
                        job();
                    }
                }),
            ));
            if !::core::mem::replace(&mut state.reading, true) {
                let (source, turns) = (source.clone(), state.turns);
                super::__tsr_async::queue_microtask(move || {
                    turn(source, turns);
                    Ok(())
                });
            }
            Some(Self(Some(slot)))
        }

        fn of(branch: Option<Branch>, empty: bool, received: bool) -> Self {
            let slot: Arc<Mutex<Option<Job>>> = Arc::default();
            let filled = slot.clone();
            let settle: Job = Box::new(move || {
                let job = lock(&filled).take();
                if let Some(job) = job {
                    job();
                }
            });
            match branch {
                None => hop(2 - u32::from(empty && received), settle),
                Some(branch) if empty => close(branch, Box::new(move || hop(1, settle))),
                Some(branch) => pull(branch, Box::new(move || hop(2, settle))),
            }
            Self(Some(slot))
        }
    }

    /// Runs `then` once the chunk has come to a branch, pulling the source if no read has.
    fn pull((tee, second): Branch, then: Job) {
        let mut state = lock(&tee);
        if state.delivered {
            drop(state);
            return then();
        }
        state.waiting.0.push((second, then));
        if ::core::mem::replace(&mut state.pulled, true) {
            return;
        }
        let parent = state.parent.clone();
        let hops = 1 + u32::from(parent.is_none() && !state.started);
        drop(state);
        let arrive: Job = Box::new(move || {
            hop(
                hops,
                Box::new(move || {
                    let mut state = lock(&tee);
                    state.delivered = true;
                    let waiting = ::core::mem::take(&mut state.waiting);
                    drop(state);
                    waiting.release();
                }),
            );
        });
        match parent {
            Some(parent) => pull(parent, arrive),
            None => arrive(),
        }
    }

    /// Runs `then` once the tee of an empty body has started, which closes its branches.
    fn close((mut tee, mut second): Branch, then: Job) {
        loop {
            let parent = lock(&tee).parent.clone();
            match parent {
                Some(parent) => (tee, second) = parent,
                None => break,
            }
        }
        let mut state = lock(&tee);
        if state.started {
            drop(state);
            return then();
        }
        state.closing.0.push((second, then));
        if state.closing.0.len() == 1 {
            let starting = tee.clone();
            hop(
                1,
                Box::new(move || {
                    let closing = ::core::mem::take(&mut lock(&starting).closing);
                    closing.release();
                }),
            );
        }
    }

    /// A promise that settles when the body has arrived.
    fn later<T: Clone + Send + 'static>(
        arrival: Arrival,
        outcome: Result<T, Error>,
    ) -> Promise<T> {
        let Some(slot) = arrival.0 else {
            return Promise::attempt(outcome);
        };
        let (promise, resolver) = Promise::with_resolvers();
        *lock(&slot) = Some(Box::new(move || match outcome {
            Ok(value) => resolver.resolve(value),
            Err(error) => resolver.reject(error),
        }));
        promise
    }

    fn hop(jobs: u32, settle: Job) {
        super::__tsr_async::queue_microtask(move || {
            if jobs > 1 {
                hop(jobs - 1, settle);
            } else {
                settle();
            }
            Ok(())
        });
    }

    impl StreamState {
        fn finish(&mut self, cancelled: bool) -> Promise<()> {
            let mut source = self.tee.take();
            let mut pending = Vec::new();
            while let Some((tee, _)) = source {
                let mut tee = lock(&tee);
                if tee.closed {
                    break;
                }
                if cancelled && tee.pending.is_empty() {
                    let done = Promise::pending();
                    pending.push(done.clone());
                    tee.pending = pending;
                    return done;
                }
                // Both branches cancelled, or one hit EOF. Follow the input
                // through earlier clones before settling waiting cancellations.
                tee.closed = true;
                pending.append(&mut tee.pending);
                source = tee.parent.take();
            }
            for done in pending {
                done.resolve_value(());
            }
            Promise::resolved(())
        }
    }

    impl BodyStream {
        fn new(bytes: Arc<Vec<u8>>) -> Self {
            Self(Arc::new(Mutex::new(StreamState {
                bytes,
                ..StreamState::default()
            })))
        }

        fn branch(bytes: Arc<Vec<u8>>, tee: Branch) -> Self {
            Self(Arc::new(Mutex::new(StreamState {
                bytes,
                tee: Some(tee),
                ..StreamState::default()
            })))
        }
    }

    impl PartialEq for BodyStream {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    /// Releasing a reader detaches it from the stream. Cancelling leaves it attached.
    #[derive(Clone, Debug)]
    pub struct BodyReader(Arc<Mutex<Option<BodyStream>>>);

    impl PartialEq for BodyReader {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    #[derive(Clone, Debug, PartialEq)]
    pub struct ReadResult {
        done: bool,
        value: Option<Vec<u8>>,
    }

    const CHUNK: usize = 64 * 1024;

    pub fn response_body(response: Response) -> Option<BodyStream> {
        lock(&response.0.body).clone()
    }

    pub fn stream_locked(stream: BodyStream) -> bool {
        lock(&stream.0).locked
    }

    pub fn stream_reader(stream: BodyStream) -> Result<BodyReader, Error> {
        let mut state = lock(&stream.0);
        if state.locked {
            return Err(type_error("Invalid state: ReadableStream is locked"));
        }
        state.locked = true;
        drop(state);
        Ok(BodyReader(Arc::new(Mutex::new(Some(stream)))))
    }

    fn cancel(state: &mut StreamState) -> Promise<()> {
        state.disturbed = true;
        state.bytes = Arc::default();
        state.offset = 0;
        state.finish(true)
    }

    pub fn stream_cancel(stream: BodyStream) -> Promise<()> {
        let mut state = lock(&stream.0);
        if state.locked {
            return Promise::rejected(type_error("Invalid state: ReadableStream is locked"));
        }
        cancel(&mut state)
    }

    pub fn reader_read(reader: BodyReader) -> Promise<ReadResult> {
        let attached = lock(&reader.0);
        let Some(stream) = attached.as_ref() else {
            return Promise::rejected(type_error(
                "Invalid state: The reader is not attached to a stream",
            ));
        };
        let mut state = lock(&stream.0);
        state.disturbed = true;
        let end = state.bytes.len().min(state.offset + CHUNK);
        let value = (end > state.offset).then(|| state.bytes[state.offset..end].to_vec());
        state.offset = end;
        if value.is_none() {
            // The body is read: its bytes are no longer needed.
            state.bytes = Arc::default();
            state.offset = 0;
            state.finish(false);
        }
        Promise::attempt(Ok(ReadResult {
            done: value.is_none(),
            value,
        }))
    }

    pub fn reader_cancel(reader: BodyReader) -> Promise<()> {
        let attached = lock(&reader.0);
        let Some(stream) = attached.as_ref() else {
            return Promise::rejected(type_error(
                "Invalid state: The reader is not attached to a stream",
            ));
        };
        cancel(&mut lock(&stream.0))
    }

    pub fn reader_release(reader: BodyReader) {
        if let Some(stream) = lock(&reader.0).take() {
            lock(&stream.0).locked = false;
        }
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

    // Undici converts the status to an integer and takes its remainder
    // modulo 2^16 before testing the allowed status codes.
    fn status_code(value: f64) -> i32 {
        (value.trunc() % 65536.0) as i32
    }

    pub fn response_redirect(input: &[u16], status: Option<f64>) -> Result<Response, Error> {
        let Some(url) = super::__tsr_host_url::parse(input, None) else {
            return Err(type_error(&::std::format!(
                "Failed to parse URL from {}",
                text(input)
            )));
        };
        let status = status_code(status.unwrap_or(302.0));
        if !matches!(status, 301 | 302 | 303 | 307 | 308) {
            return Err(Error::new(
                "RangeError",
                units(&::std::format!("Invalid status code {status}")),
            ));
        }
        let location = text(&super::__tsr_host_url::get(0, url));
        Ok(Response::received(
            String::from("default"),
            status as u16,
            String::new(),
            String::new(),
            false,
            ::std::vec![(String::from("location"), location)],
            None,
        ))
    }

    /// `Response.json` requires a JSON result, including for a top-level primitive.
    pub fn response_json_body(json: Option<Vec<u16>>, bigint: bool) -> Result<Vec<u8>, Error> {
        let Some(json) = json else {
            return Err(type_error(if bigint {
                "Do not know how to serialize a BigInt"
            } else {
                "Value is not JSON serializable"
            }));
        };
        Ok(utf8(&json))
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
        let status = status_code(status.unwrap_or(200.0));
        let status_text = status_text.unwrap_or_default();
        if let Some((index, value)) = status_text
            .iter()
            .enumerate()
            .find(|(_, unit)| **unit > 255)
        {
            return Err(type_error(&::std::format!(
                "Cannot convert argument to a ByteString because the character at index {index} has a value of {value} which is greater than 255."
            )));
        }
        if !(200..=599).contains(&status) {
            return Err(Error::new(
                "RangeError",
                units("init[\"status\"] must be in the range of 200 to 599, inclusive."),
            ));
        }
        if status_text
            .iter()
            .any(|unit| !matches!(unit, 9 | 32..=126 | 128..=255))
        {
            return Err(type_error("Invalid statusText"));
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
            status_text: text(&status_text),
            url: String::new(),
            redirected: false,
            kind: String::from("default"),
            headers: Headers::from_pairs(pairs, false),
            body: Mutex::new(has_body.then(|| BodyStream::new(Arc::new(body)))),
        })))
    }

    /// A response whose body is read from a Blob's stream, taking `turns` turns of the loop.
    pub fn response_turns(response: Response, turns: f64) -> Response {
        if let Some(stream) = lock(&response.0.body).as_ref() {
            lock(&stream.0).source = blob_source(turns);
        }
        response
    }

    /// A `RequestInit` whose body is read from a Blob's stream.
    pub fn init_turns(mut init: RequestInit, turns: f64) -> RequestInit {
        init.turns = turns;
        init
    }

    /// `response.blob()`: the body, typed with the response's MIME type as Fetch serializes it.
    pub fn response_blob(response: Response) -> Promise<super::__tsr_host_blob::Blob> {
        let media_type = response
            .headers()
            .get(&units("content-type"))
            .map(|value| mime_type(&text(&value)))
            .unwrap_or_default();
        let (bytes, arrival) = response.take();
        later(
            arrival,
            bytes.map(|bytes| {
                super::__tsr_host_blob::build(
                    ::std::vec![super::__tsr_host_blob::from_bytes(bytes)],
                    &units(&media_type),
                )
            }),
        )
    }

    /// A header's `Content-Type` as Fetch extracts it: of the comma-separated values (commas
    /// inside quotes aside), the last that parses and is not `*/*`, keeping an earlier value's
    /// charset where it has the same essence. Empty when there is none.
    fn mime_type(value: &str) -> String {
        let mut chosen: Option<MimeType> = None;
        let mut charset: Option<String> = None;
        let (mut start, mut quoted, mut escaped) = (0, false, false);
        for (at, c) in value.char_indices().chain([(value.len(), ',')]) {
            if escaped {
                escaped = false;
                if at < value.len() {
                    continue;
                }
            }
            match c {
                '"' => quoted = !quoted,
                '\\' if quoted => escaped = true,
                ',' if !quoted || at == value.len() => {
                    let part = &value[start..at];
                    start = at + 1;
                    let Some(mut mime) = parse_mime(part) else {
                        continue;
                    };
                    if mime.essence == "*/*" {
                        continue;
                    }
                    let own = mime.parameters.iter().find(|(name, _)| name == "charset");
                    match &chosen {
                        Some(last) if last.essence == mime.essence => {
                            if let (None, Some(carried)) = (own, &charset) {
                                mime.parameters.push((String::from("charset"), carried.clone()));
                            }
                        }
                        _ => charset = own.map(|(_, value)| value.clone()),
                    }
                    chosen = Some(mime);
                }
                _ => {}
            }
        }
        chosen.map_or_else(String::new, |mime| mime.serialize())
    }

    struct MimeType {
        essence: String,
        parameters: Vec<(String, String)>,
    }

    impl MimeType {
        fn serialize(&self) -> String {
            let mut out = self.essence.clone();
            for (name, value) in &self.parameters {
                out.push(';');
                out.push_str(name);
                out.push('=');
                if !value.is_empty() && token(value) {
                    out.push_str(value);
                } else {
                    out.push('"');
                    for c in value.chars() {
                        if c == '"' || c == '\\' {
                            out.push('\\');
                        }
                        out.push(c);
                    }
                    out.push('"');
                }
            }
            out
        }
    }

    fn token(text: &str) -> bool {
        !text.is_empty()
            && text
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(c))
    }

    /// The WHATWG "parse a MIME type" algorithm.
    fn parse_mime(input: &str) -> Option<MimeType> {
        let space = |c: char| matches!(c, '\t' | '\n' | '\r' | ' ');
        let input = input.trim_matches(space);
        let (kind, rest) = input.split_once('/')?;
        let end = rest.find(';').unwrap_or(rest.len());
        let (subtype, mut rest) = rest.split_at(end);
        let subtype = subtype.trim_end_matches(space);
        if !token(kind) || !token(subtype) {
            return None;
        }
        let essence = ::std::format!("{kind}/{subtype}").to_ascii_lowercase();
        let mut parameters: Vec<(String, String)> = Vec::new();
        while let Some(after) = rest.strip_prefix(';') {
            let after = after.trim_start_matches(space);
            let end = after.find([';', '=']).unwrap_or(after.len());
            let name = after[..end].to_ascii_lowercase();
            rest = &after[end..];
            let Some(mut value) = rest.strip_prefix('=') else {
                continue;
            };
            let value = if let Some(quoted) = value.strip_prefix('"') {
                let mut text = String::new();
                let mut chars = quoted.char_indices();
                let mut end = quoted.len();
                while let Some((at, c)) = chars.next() {
                    match c {
                        '"' => {
                            end = at + 1;
                            break;
                        }
                        '\\' => text.push(chars.next().map_or('\\', |(_, c)| c)),
                        c => text.push(c),
                    }
                }
                value = &quoted[end..];
                rest = &value[value.find(';').unwrap_or(value.len())..];
                text
            } else {
                let end = value.find(';').unwrap_or(value.len());
                rest = &value[end..];
                let text = value[..end].trim_end_matches(space);
                if text.is_empty() {
                    continue;
                }
                String::from(text)
            };
            let valid = value
                .chars()
                .all(|c| c == '\t' || (' '..='~').contains(&c) || ('\u{80}'..='\u{ff}').contains(&c));
            if token(&name) && valid && !parameters.iter().any(|(other, _)| *other == name) {
                parameters.push((name, value));
            }
        }
        Some(MimeType {
            essence,
            parameters,
        })
    }

    /// Fetch's "data: URL processor" over the serialized URL without its fragment: the MIME
    /// type and the body, `None` for a network error.
    #[cfg(not(target_arch = "wasm32"))]
    fn data_url(url: &str) -> Option<(String, Vec<u8>)> {
        let (_, rest) = url.split_once(':')?;
        let (media, data) = rest.split_once(',')?;
        let mut media = media.trim_matches(|c| matches!(c, '\t' | '\n' | '\x0c' | '\r' | ' '));
        let data = data.as_bytes();
        let mut body = Vec::with_capacity(data.len());
        let mut at = 0;
        while at < data.len() {
            let hex = |offset: usize| {
                data.get(at + offset)
                    .and_then(|byte| char::from(*byte).to_digit(16))
            };
            match (data[at], hex(1), hex(2)) {
                (b'%', Some(high), Some(low)) => {
                    body.push((high * 16 + low) as u8);
                    at += 3;
                }
                (byte, ..) => {
                    body.push(byte);
                    at += 1;
                }
            }
        }
        // `...;base64` (spaces allowed after the semicolon).
        let cut = media.len().checked_sub(6);
        if let Some(cut) = cut
            && media.is_char_boundary(cut)
            && media[cut..].eq_ignore_ascii_case("base64")
            && let Some(before) = media[..cut].trim_end_matches(' ').strip_suffix(';')
        {
            let text: Vec<u16> = body.iter().map(|byte| u16::from(*byte)).collect();
            body = super::__tsr_host_base64::atob(&text)
                .ok()?
                .into_iter()
                .map(|unit| unit as u8)
                .collect();
            media = before;
        }
        let media = if media.starts_with(';') {
            ::std::format!("text/plain{media}")
        } else {
            String::from(media)
        };
        let mime = parse_mime(&media).map_or_else(
            || String::from("text/plain;charset=US-ASCII"),
            |mime| mime.serialize(),
        );
        Some((mime, body))
    }

    /// A URL the program answers itself (`data:`), or a scheme Node.js refuses: the promise
    /// settles three microtasks later, as undici's does. An abort before the call returns
    /// rejects it; a later one leaves it and throws undici's uncaught `TypeError`, as Node.js
    /// 24 does.
    #[cfg(not(target_arch = "wasm32"))]
    fn local(request: Outgoing) -> Promise<Response> {
        let (promise, resolver) = Promise::with_resolvers();
        let started = Arc::new(Mutex::new(false));
        if let Some(signal) = request.signal.clone() {
            let (resolver, started) = (resolver.clone(), started.clone());
            super::__tsr_host_abort::on_abort(&signal, move |reason| {
                if !*lock(&started) {
                    return resolver.reject(reason);
                }
                super::__tsr_async::next_tick(|| {
                    Err(type_error(
                        "Cannot read properties of undefined (reading 'error')",
                    ))
                });
            });
        }
        let url = request.url.split('#').next().unwrap_or_default();
        let response = url
            .starts_with("data:")
            .then(|| data_url(url))
            .flatten()
            .map(|(mime, body)| {
                Response::received(
                    String::from("basic"),
                    200,
                    String::from("OK"),
                    String::from(url),
                    false,
                    ::std::vec![(String::from("content-type"), mime)],
                    (request.method != "HEAD").then_some(body),
                )
            });
        let settle = move || {
            match response {
                Some(response) => resolver.resolve(response),
                None => resolver.reject(failed()),
            }
            Ok(())
        };
        super::__tsr_async::queue_microtask(move || {
            *lock(&started) = true;
            super::__tsr_async::queue_microtask(move || {
                super::__tsr_async::queue_microtask(settle);
                Ok(())
            });
            Ok(())
        });
        promise
    }

    // The operations of the host table (native/src/emitter/host.rs): owned receivers first.

    pub fn headers_new() -> Headers {
        Headers::new()
    }

    pub fn headers_copy(headers: Headers) -> Headers {
        Headers::from_pairs(headers.pairs(), false)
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

    pub fn headers_delete(headers: Headers, name: &[u16]) -> Result<(), Error> {
        headers.delete(name)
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

    /// A key for the response while it is alive: the streams runtime keeps its `response.body`
    /// stream by it (and the response with it, so the key is not reused).
    pub fn response_id(response: Response) -> f64 {
        Arc::as_ptr(&response.0) as usize as f64
    }

    /// Whether a response has a body (the streams runtime's bodies the program made).
    pub fn response_has_body(response: Response) -> bool {
        lock(&response.0.body).is_some()
    }

    /// The bytes of a body the program made, as the host encoded them (unread: the streams
    /// runtime reads its own stream of them).
    pub fn response_body_bytes(response: Response) -> Vec<u8> {
        lock(&response.0.body)
            .as_ref()
            .map(|stream| lock(&stream.0).bytes.as_ref().clone())
            .unwrap_or_default()
    }

    /// The response's MIME type as `blob()` gives it.
    pub fn response_mime_type(response: Response) -> Vec<u16> {
        let media_type = response
            .headers()
            .get(&units("content-type"))
            .map(|value| mime_type(&text(&value)))
            .unwrap_or_default();
        units(&media_type)
    }

    /// `arrayBuffer()` of a body the streams runtime read, in a program without views (whose
    /// ArrayBuffer is its bytes).
    pub fn bytes_buffer(bytes: &[u8]) -> Vec<u8> {
        bytes.to_vec()
    }

    /// `blob()` of a body the streams runtime read: its bytes, typed with the MIME type.
    pub fn blob_of(bytes: &[u8], media_type: &[u16]) -> super::__tsr_host_blob::Blob {
        super::__tsr_host_blob::build(
            ::std::vec![super::__tsr_host_blob::from_bytes(bytes.to_vec())],
            media_type,
        )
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
        let (bytes, arrival) = response.take();
        later(
            arrival,
            bytes.and_then(|bytes| {
                let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
                super::__tsr_dyn::json_parse(&units(&String::from_utf8_lossy(bytes)))
            }),
        )
    }

    /// `request.json()`: the request body's text parsed as `JSON.parse` parses it.
    pub fn request_json(request: Request) -> Promise<super::__tsr_dyn::Value> {
        let (bytes, arrival) = request.0.take();
        later(
            arrival,
            bytes.and_then(|bytes| {
                let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
                super::__tsr_dyn::json_parse(&units(&String::from_utf8_lossy(bytes)))
            }),
        )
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

    /// The turns of the event loop reading a Blob body takes.
    pub fn blob_turns(blob: super::__tsr_host_blob::Blob) -> f64 {
        super::__tsr_host_blob::turns(&blob)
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
        /// The event loop turns reading a Blob body takes.
        turns: f64,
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
            turns: 0.0,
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
        body_used: Mutex<bool>,
        /// The tees of the body stream `clone` made, as a response's.
        tee: Mutex<Option<Branch>>,
        /// A Blob body's stream.
        source: Option<BlobSource>,
        signal: Option<super::__tsr_host_abort::AbortSignal>,
        options: Vec<(String, String)>,
    }

    impl Outgoing {
        /// Tees the body stream: the tee both this request and its clone then read through.
        fn tee_again(&self) -> Option<Branch> {
            self.body.as_ref()?;
            let mut tee = lock(&self.tee);
            let made = tee_over(tee.take());
            *tee = Some((made.clone(), false));
            Some((made, true))
        }

        fn option(&self, name: &str) -> Option<&str> {
            self.options
                .iter()
                .rev()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.as_str())
        }

        fn take(&self) -> (Result<Vec<u8>, Error>, Arrival) {
            let Some(bytes) = &self.body else {
                return (Ok(Vec::new()), Arrival::now());
            };
            let mut used = lock(&self.body_used);
            if *used {
                return (
                    Err(type_error("Body is unusable: Body has already been read")),
                    Arrival::now(),
                );
            }
            *used = true;
            let tee = lock(&self.tee).clone();
            let arrival = Arrival::blob(self.source.as_ref(), tee.as_ref())
                .unwrap_or_else(|| Arrival::of(tee, bytes.is_empty(), false));
            (Ok(bytes.clone()), arrival)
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
            (Some(headers), _) => headers_copy(headers),
            (None, Some(base)) => headers_copy(base.headers.clone()),
            (None, None) => Headers::new(),
        };
        let source = match (&init.body, &base) {
            (Some(_), _) => blob_source(init.turns),
            (None, base) => base.as_ref().and_then(|base| base.source.clone()),
        };
        let body = match (init.body, &base) {
            (Some((body, body_type)), _) => {
                if let Some(body_type) = body_type
                    && !headers
                        .pairs()
                        .iter()
                        .any(|(name, _)| name == "content-type")
                {
                    lock(&headers.list).push((String::from("content-type"), text(&body_type)));
                }
                Some(body)
            }
            (None, Some(base)) => {
                if base.body.is_some() {
                    let mut used = lock(&base.body_used);
                    if *used {
                        return Err(type_error("Body is unusable: Body has already been read"));
                    }
                    *used = true;
                }
                base.body.clone()
            }
            (None, None) => None,
        };
        if body.is_some() && (method == "GET" || method == "HEAD") {
            return Err(type_error("Request with GET/HEAD method cannot have body."));
        }
        let mut options = base
            .as_ref()
            .map(|base| base.options.clone())
            .unwrap_or_default();
        options.extend(init.options);
        Ok(Outgoing {
            method,
            url,
            headers,
            body,
            body_used: Mutex::new(false),
            tee: Mutex::new(None),
            source,
            signal: init
                .signal
                .or_else(|| base.and_then(|base| base.signal.clone())),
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

    pub fn request_body_used(request: Request) -> bool {
        *lock(&request.0.body_used)
    }

    /// A key for the request while it is alive (the streams runtime keeps its body by it).
    pub fn request_id(request: Request) -> f64 {
        Arc::as_ptr(&request.0) as usize as f64
    }

    pub fn request_has_body(request: Request) -> bool {
        request.0.body.is_some()
    }

    pub fn request_body_bytes(request: Request) -> Vec<u8> {
        request.0.body.clone().unwrap_or_default()
    }

    pub fn request_mime_type(request: Request) -> Vec<u16> {
        let media_type = request
            .0
            .headers
            .get(&units("content-type"))
            .map(|value| mime_type(&text(&value)))
            .unwrap_or_default();
        units(&media_type)
    }

    pub fn request_clone(request: Request) -> Result<Request, Error> {
        if *lock(&request.0.body_used) {
            return Err(type_error("unusable"));
        }
        Ok(Request(Arc::new(Outgoing {
            method: request.0.method.clone(),
            url: request.0.url.clone(),
            headers: headers_copy(request.0.headers.clone()),
            body: request.0.body.clone(),
            body_used: Mutex::new(false),
            tee: Mutex::new(request.0.tee_again()),
            source: request.0.source.clone(),
            signal: request.0.signal.clone(),
            options: request.0.options.clone(),
        })))
    }

    pub fn request_text(request: Request) -> Promise<Vec<u16>> {
        let (bytes, arrival) = request.0.take();
        later(
            arrival,
            bytes.map(|bytes| {
                let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
                units(&String::from_utf8_lossy(bytes))
            }),
        )
    }

    pub fn request_bytes(request: Request) -> Promise<Vec<u8>> {
        let (bytes, arrival) = request.0.take();
        later(arrival, bytes)
    }

    pub fn request_blob(request: Request) -> Promise<super::__tsr_host_blob::Blob> {
        let media_type = request
            .0
            .headers
            .get(&units("content-type"))
            .map(|value| mime_type(&text(&value)))
            .unwrap_or_default();
        let (bytes, arrival) = request.0.take();
        later(
            arrival,
            bytes.map(|bytes| {
                super::__tsr_host_blob::build(
                    ::std::vec![super::__tsr_host_blob::from_bytes(bytes)],
                    &units(&media_type),
                )
            }),
        )
    }

    /// `fetch(input, init?)`: a promise of the response. Undici rejects (it does not throw) when
    /// the request is invalid, and with the signal's reason when it has aborted or aborts before
    /// the response arrives (the response is then dropped).
    pub fn fetch(input: Input, init: Option<RequestInit>) -> Promise<Response> {
        let request = match outgoing(input, init) {
            Ok(request) => request,
            Err(error) => return refused(error),
        };
        let Some(signal) = request.signal.clone() else {
            return send(request);
        };
        if super::__tsr_host_abort::aborted(signal.clone()) {
            return refused(super::__tsr_host_abort::reason(signal));
        }
        #[cfg(not(target_arch = "wasm32"))]
        if !is_network(&request.url) {
            return local(request);
        }
        let (aborted, resolver) = Promise::with_resolvers();
        super::__tsr_host_abort::on_abort(&signal, move |reason| resolver.reject(reason));
        super::__tsr_async::race(::std::vec![send(request), aborted])
    }

    /// A request `fetch` cannot make: undici's promise rejects one microtask later.
    fn refused(error: Error) -> Promise<Response> {
        let (promise, resolver) = Promise::with_resolvers();
        super::__tsr_async::queue_microtask(move || {
            resolver.reject(error);
            Ok(())
        });
        promise
    }

    fn failed() -> Error {
        type_error("fetch failed").frameless()
    }

    /// Whether a serialized URL is one a request goes out for.
    #[cfg(not(target_arch = "wasm32"))]
    fn is_network(url: &str) -> bool {
        url.starts_with("http:") || url.starts_with("https:")
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn send(request: Outgoing) -> Promise<Response> {
        if !is_network(&request.url) {
            return local(request);
        }
        super::__tsr_async::host_thread(move || exchange(request))
    }

    /// The request over HTTP(S) with ureq, as undici sends it: its default headers unless the
    /// program set them, redirects followed (20 at most), any status a response.
    #[cfg(not(target_arch = "wasm32"))]
    fn exchange(request: Outgoing) -> Result<Response, Error> {
        use ::ureq::ResponseExt;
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
        let null_body =
            request.method == "HEAD" || [101, 103, 204, 205, 304].contains(&status.as_u16());
        Ok(Response::received(
            String::from("basic"),
            status.as_u16(),
            status_text,
            url,
            redirected,
            headers,
            (!null_body).then_some(body),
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
                    *self
                        .head
                        .lock()
                        .unwrap_or_else(::std::sync::PoisonError::into_inner) = consumed.to_vec();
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
                    target[..part]
                        .copy_from_slice(&self.buffers.buffers.output()[sent..sent + part]);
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
            let mut lines = head
                .split(|&byte| byte == b'\n')
                .map(|line| line.strip_suffix(b"\r").unwrap_or(line));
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
                let start = value
                    .iter()
                    .position(|&byte| byte != b' ' && byte != b'\t')
                    .unwrap_or(value.len());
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
                let kind = get(&response, "type").as_string().unwrap_or_default();
                let null_body = get(&response, "body").is_null();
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
                            kind,
                            status,
                            status_text,
                            url,
                            redirected,
                            headers,
                            (!null_body).then_some(body),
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
