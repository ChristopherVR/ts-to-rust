/// The interop runtime: JavaScript packages kept as JavaScript run in an embedded QuickJS
/// engine (`rquickjs`) on a dedicated thread. Every call is a message to that thread; the
/// calling thread waits for the reply and meanwhile runs what JavaScript asks of it (the Rust
/// callbacks it calls, the promise jobs of the Rust event loop, timers to set), so Rust ->
/// JavaScript -> Rust -> JavaScript re-entrancy never deadlocks. Objects stay in the engine:
/// Rust holds `Object` handles (ids into a table on the JavaScript thread, released when the last
/// Rust copy is dropped). Values are converted at the boundary against the types the package
/// declares; a value that does not match is an error, never coerced.
///
/// While the program runs its event loop (`__tsr_async::run`), the loop shares one job queue
/// with the engine: Rust promise jobs are queued in QuickJS's job queue as tokens, so the jobs of
/// both run in one order, the one Node.js gives them. JavaScript timers, immediates and
/// `process.nextTick` callbacks run on the same loop.
pub mod __tsr_js {
    #![allow(dead_code, clippy::all)]

    use ::std::boxed::Box;
    use ::std::cell::{Cell, RefCell};
    use ::std::collections::HashMap;
    use ::std::rc::Rc;
    use ::std::string::String;
    use ::std::sync::atomic::{AtomicU64, Ordering};
    use ::std::sync::mpsc;
    use ::std::sync::{Arc, Mutex, OnceLock};
    use ::std::vec::Vec;

    use super::__tsr_async;
    use super::__tsr_dyn::{self as data, Value as Data};
    use super::__tsr_error::{Error, Primitive};
    use super::__tsr_symbol::Symbol;

    /// One embedded JavaScript file: its module id (a path relative to the project), its source,
    /// how it loads (CommonJS, ES module or JSON data), and where each of its imports leads.
    pub struct File {
        pub id: &'static str,
        pub source: &'static str,
        pub format: Format,
        pub links: &'static [(&'static str, Link)],
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    pub enum Format {
        CommonJs,
        Module,
        Json,
    }

    #[derive(Clone, Copy)]
    pub enum Link {
        /// Another embedded file, by id.
        File(&'static str),
        /// A Node.js built-in module, with the names an ES module imports from it.
        Builtin(&'static str, &'static [&'static str]),
    }

    /// An imported package entry: the module a specifier of the program loads.
    pub struct Entry {
        pub specifier: &'static str,
        pub file: &'static str,
    }

    pub struct Bundle {
        pub files: &'static [File],
        pub entries: &'static [Entry],
    }

    /// The element type of a typed array crossing the boundary.
    #[derive(Clone, Copy, PartialEq, Eq)]
    pub enum Typed {
        U8,
        I8,
        U16,
        I16,
        U32,
        I32,
    }

    impl Typed {
        fn name(self) -> &'static str {
            match self {
                Typed::U8 => "Uint8Array",
                Typed::I8 => "Int8Array",
                Typed::U16 => "Uint16Array",
                Typed::I16 => "Int16Array",
                Typed::U32 => "Uint32Array",
                Typed::I32 => "Int32Array",
            }
        }
    }

    /// The declared type a value crossing the boundary must have.
    pub enum Ty {
        Number,
        String,
        Boolean,
        /// A function result declared `void`: whatever JavaScript returns is ignored.
        Void,
        /// `T | undefined` (`null: false`) or `T | null` (`null: true`).
        Optional(&'static Ty, bool),
        /// `T | null | undefined`.
        Nullish(&'static Ty),
        Array(&'static Ty),
        /// A plain data object, copied field by field: `(name, optional, type)`.
        Record(&'static [(&'static str, bool, &'static Ty)]),
        /// An object that stays in JavaScript. With a class (entry, export path), the value must
        /// be an instance of it.
        Handle(Option<(usize, &'static [&'static str])>, &'static str),
        /// A Rust function passed to JavaScript: parameter types and result.
        Function(&'static [&'static Ty], &'static Ty),
        /// A promise of a value of the type; `true`: declared `PromiseLike`, so any thenable is
        /// resolved as `await` resolves it.
        Promise(&'static Ty, bool),
        /// A `Date`, copied as its time value.
        Date,
        /// A `Map`, copied in insertion order: key and value types.
        Map(&'static Ty, &'static Ty),
        /// A `Set`, copied in insertion order.
        Set(&'static Ty),
        /// A symbol: the program's symbols and JavaScript's are paired by id.
        Symbol,
        /// A `RegExp` (only from a regular expression literal of the program to JavaScript).
        RegExp,
        /// A typed array, copied.
        Typed(Typed),
        BigInt,
        /// `any` or `unknown`: any value, held by Rust as a handle.
        Any,
        /// A program's dynamically typed value: undefined, null, a boolean, a number, a string,
        /// an array or a plain object of them, copied.
        Dynamic,
        /// A string-keyed object used as a dictionary (`Record<string, T>`), copied.
        Dict(&'static Ty),
        /// A tuple: an array of the element types, in order.
        Tuple(&'static [&'static Ty]),
        /// A union whose members JavaScript's types tell apart: the first member a value has
        /// the type of is its type.
        Union(&'static [&'static Ty]),
    }

    /// A value in transit between Rust and JavaScript.
    pub enum Value {
        Reason(::std::sync::Arc<Thrown>),
        Undefined,
        Null,
        Bool(bool),
        Number(f64),
        String(Vec<u16>),
        Array(Vec<Value>),
        /// Record fields in declaration order; `Absent` leaves an optional field out.
        Record(Vec<(&'static str, Value)>),
        Absent,
        Object(Object),
        /// The `index`-th callback of the current call, of the given function type.
        Callback(usize, &'static Ty),
        /// An owned Rust function (see `register`), of the given function type.
        Function(u64, &'static Ty),
        /// A promise: from JavaScript, the id its settlement arrives with (see `on_settle`); to
        /// JavaScript, the id of a promise `resolve` settles.
        Promise(u64),
        /// A `Uint8Array`'s bytes.
        Bytes(Vec<u8>),
        /// Another typed array's elements.
        Numbers(Typed, Vec<f64>),
        /// A bigint's decimal digits (UTF-16), `-` first when negative.
        BigInt(Vec<u16>),
        /// A `Date`'s time value.
        Date(f64),
        Map(Vec<(Value, Value)>),
        Set(Vec<Value>),
        Symbol(u64),
        /// A regular expression literal's text, `/source/flags`.
        RegExp(Vec<u16>),
        /// A dictionary's entries in property order.
        Dict(Vec<(Vec<u16>, Value)>),
        /// A union's value: the index of its member type, and the value.
        Variant(usize, Box<Value>),
    }

    /// Keep thrown values intact between threads. Only the JavaScript engine converts
    /// between this representation and a QuickJS value.
    pub type Thrown = Error;

    fn new_error(name: &str, message: &str) -> Thrown {
        Error::new(name, message.encode_utf16().collect())
    }

    /// What one call does with its target.
    #[derive(Clone, Copy)]
    pub enum Kind {
        /// Read the target itself (an exported constant).
        Value,
        /// Call the target function.
        Call,
        /// `new` the target class.
        New,
        /// Read the member of the receiver (or of the target).
        Get,
        /// Write the member of the receiver (or of the target) with the one argument.
        Set,
        /// Call the member of the receiver (or of the target) as a method.
        Method,
    }

    pub struct Op {
        pub entry: usize,
        pub kind: Kind,
        /// The export path from the entry module (`["default"]`, `["DOMParser"]`).
        pub path: &'static [&'static str],
        pub member: &'static str,
        pub receiver: Option<Object>,
        pub result: &'static Ty,
        /// How messages name the operation (`pkg.fn`).
        pub label: &'static str,
        /// The positions of the arguments that are spread (arrays for a rest parameter).
        pub spreads: &'static [usize],
    }

    /// A JavaScript value held by Rust. Copies share it; equality is JavaScript identity.
    #[derive(Clone)]
    pub struct Object(Arc<Held>);

    struct Held(u64);

    impl Drop for Held {
        fn drop(&mut self) {
            if let Some(engine) = ENGINE.get() {
                let _ = lock(engine).send(Msg::Release(self.0));
            }
        }
    }

    /// A value the package threw that is not plain data (an object with a custom prototype,
    /// accessors or symbol keys, or an `Error`), held by the error the program sees so that
    /// throwing or rejecting with that error gives the package the same value back.
    pub struct JsReason(Object);

    impl Object {
        pub fn id(&self) -> u64 {
            (self.0).0
        }
    }

    impl ::core::cmp::PartialEq for Object {
        fn eq(&self, other: &Self) -> bool {
            self.id() == other.id()
        }
    }

    impl ::core::fmt::Debug for Object {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            write!(f, "Object({})", self.id())
        }
    }

    pub type Callback<'a> = &'a mut dyn FnMut(Vec<Value>) -> Result<Value, Thrown>;

    /// An owned Rust function JavaScript can keep and call at any time.
    pub type Function = Arc<dyn Fn(Vec<Value>) -> Result<Value, Thrown> + Send + Sync>;

    fn functions() -> &'static Mutex<HashMap<u64, Function>> {
        static FUNCTIONS: OnceLock<Mutex<HashMap<u64, Function>>> = OnceLock::new();
        FUNCTIONS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    /// Gives an owned function an id for JavaScript; JavaScript releases it once its function
    /// is collected.
    pub fn register(function: Function) -> u64 {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        lock(functions()).insert(id, function);
        id
    }

    ::std::thread_local! {
        /// The loop time at which the package's timer run in progress started.
        static RUN_STARTED: ::std::cell::Cell<f64> = const { ::std::cell::Cell::new(0.0) };
    }

    /// What the waiting Rust thread does for JavaScript besides running callbacks.
    enum Request {
        /// Arm a timer running JavaScript task `task`; replies with the timer's id.
        Timer {
            task: u64,
            delay: f64,
            background: bool,
            /// The next run of an interval, counted from when its current run started.
            again: bool,
        },
        ClearTimer(u64),
        TimerRef(u64, bool),
        /// Queue an immediate running JavaScript task `task`; replies with its id.
        Immediate(u64),
        ClearImmediate(u64),
    }

    enum Msg {
        Call {
            op: Op,
            args: Vec<Value>,
            reply: mpsc::Sender<Reply>,
        },
        Release(u64),
        Done {
            token: u64,
            result: Result<Value, Thrown>,
        },
        /// Queue the Rust event loop's parked job `id` on the engine's job queue.
        Enqueue(u64),
        /// A microtask checkpoint: run next-tick callbacks and jobs until none is left.
        Drain {
            reply: mpsc::Sender<Reply>,
        },
        /// Emit `process` event `event` ('beforeExit' or 'exit'), then (for 'beforeExit')
        /// run a microtask checkpoint.
        Lifecycle {
            event: &'static str,
            reply: mpsc::Sender<Reply>,
        },
        /// Run JavaScript task `id` (a timer's or an immediate's callback).
        Task {
            id: u64,
            reply: mpsc::Sender<Reply>,
        },
        /// Settle JavaScript promise `id`, which stands for a Rust promise.
        Resolve {
            id: u64,
            result: Result<Value, Thrown>,
        },
        /// Read, write or list the properties of held value `id`, a value the package threw
        /// that stays in JavaScript (see `JsReason`).
        Foreign {
            id: u64,
            op: ForeignOp,
            reply: mpsc::Sender<Reply>,
        },
    }

    /// What `Msg::Foreign` does: a property's value and an assigned value travel as the data of
    /// an error (a primitive, plain data, or a further held value).
    enum ForeignOp {
        Get(Vec<u16>),
        Set(Vec<u16>, Thrown),
        Has(Vec<u16>, bool),
        Delete(Vec<u16>),
        Keys,
        Entries,
    }

    /// A caught value's property read, write or own enumerable entries, run in JavaScript when
    /// the package threw it and it is not plain data (getters and setters run there, as in
    /// Node.js); `None` for every other caught value.
    fn foreign(reason: &Thrown, op: ForeignOp) -> Option<Result<Data, Thrown>> {
        let JsReason(object) = reason.instance_object::<JsReason>()?;
        let id = object.id();
        Some(exchange(|reply| Msg::Foreign { id, op, reply }, &mut []).map(|value| match value {
            Value::Reason(thrown) => data::reason_value(&thrown),
            _ => Data::Undefined,
        }))
    }

    fn foreign_get(reason: &Thrown, key: &[u16]) -> Option<Result<Data, Thrown>> {
        foreign(reason, ForeignOp::Get(key.to_vec()))
    }

    fn foreign_set(reason: &Thrown, key: &[u16], item: &Data) -> Option<Result<(), Thrown>> {
        foreign(reason, ForeignOp::Set(key.to_vec(), data::into_reason(item.clone()))).map(|result| result.map(|_| ()))
    }

    fn foreign_has(reason: &Thrown, key: &[u16], own: bool) -> Option<Result<bool, Thrown>> {
        foreign(reason, ForeignOp::Has(key.to_vec(), own)).map(|result| result.map(|found| matches!(found, Data::Bool(true))))
    }

    fn foreign_delete(reason: &Thrown, key: &[u16]) -> Option<Result<bool, Thrown>> {
        foreign(reason, ForeignOp::Delete(key.to_vec())).map(|result| result.map(|done| matches!(done, Data::Bool(true))))
    }

    fn foreign_keys(reason: &Thrown) -> Option<Result<Vec<Vec<u16>>, Thrown>> {
        foreign(reason, ForeignOp::Keys).map(|result| Ok(result?.entries()?.into_iter().map(|(_, key)| key.as_text()).collect()))
    }

    fn foreign_entries(reason: &Thrown) -> Option<Result<Vec<(Vec<u16>, Data)>, Thrown>> {
        foreign(reason, ForeignOp::Entries).map(|result| {
            let flat: Vec<Data> = result?.entries()?.into_iter().map(|(_, item)| item).collect();
            Ok(flat.chunks_exact(2).map(|pair| (pair[0].as_text(), pair[1].clone())).collect())
        })
    }

    enum Reply {
        Return(Result<Value, Thrown>),
        Callback {
            token: u64,
            index: usize,
            args: Vec<Value>,
        },
        /// Run the parked job `id` of this thread's event loop.
        Job {
            token: u64,
            id: u64,
        },
        /// Call the owned function `id`.
        Invoke {
            token: u64,
            id: u64,
            args: Vec<Value>,
        },
        /// JavaScript promise `id` settled.
        Settle {
            token: u64,
            id: u64,
            result: Result<Value, Thrown>,
        },
        Host {
            token: u64,
            request: Request,
        },
    }

    static ENGINE: OnceLock<Mutex<mpsc::Sender<Msg>>> = OnceLock::new();

    fn lock<T>(mutex: &Mutex<T>) -> ::std::sync::MutexGuard<'_, T> {
        mutex
            .lock()
            .unwrap_or_else(::std::sync::PoisonError::into_inner)
    }

    fn send(message: Msg) -> Result<(), Thrown> {
        let engine = ENGINE.get().ok_or_else(stopped)?;
        lock(engine).send(message).map_err(|_| stopped())
    }

    /// Starts the JavaScript thread on first use.
    pub fn start(bundle: &'static Bundle) {
        let _ = data::FOREIGN.set(data::Foreign {
            get: foreign_get,
            set: foreign_set,
            entries: foreign_entries,
            keys: foreign_keys,
            has: foreign_has,
            delete: foreign_delete,
        });
        ENGINE.get_or_init(|| {
            let (sender, receiver) = mpsc::channel();
            ::std::thread::Builder::new()
                .name("tsr-js".into())
                .stack_size(64 * 1024 * 1024)
                .spawn(move || run(bundle, receiver))
                .expect("the JavaScript engine thread could not start");
            Mutex::new(sender)
        });
    }

    fn stopped() -> Thrown {
        new_error("Error", "the JavaScript engine thread stopped")
    }

    /// The job queue of the engine, shared with this thread's event loop.
    struct Shared;

    impl __tsr_async::External for Shared {
        fn enqueue(&self, id: u64) {
            let _ = send(Msg::Enqueue(id));
        }

        fn drain(&self) -> Result<(), Error> {
            exchange(|reply| Msg::Drain { reply }, &mut [])
                .map(|_| ())
        }

        fn before_exit(&self) -> Result<(), Error> {
            exchange(|reply| Msg::Lifecycle { event: "beforeExit", reply }, &mut [])
                .map(|_| ())
        }

        fn exit(&self) -> Result<(), Error> {
            exchange(|reply| Msg::Lifecycle { event: "exit", reply }, &mut [])
                .map(|_| ())
        }
    }

    fn share_jobs() {
        if __tsr_async::running() && !__tsr_async::attached() {
            __tsr_async::attach(Arc::new(Shared));
        }
    }

    /// Runs one operation on the JavaScript thread and waits for its result, running the
    /// callbacks JavaScript calls in the meantime on this thread.
    pub fn call(
        bundle: &'static Bundle,
        op: Op,
        args: Vec<Value>,
        callbacks: &mut [Callback<'_>],
    ) -> Result<Value, Thrown> {
        start(bundle);
        share_jobs();
        exchange(|reply| Msg::Call { op, args, reply }, callbacks)
    }

    /// Sends a message and serves the JavaScript thread until it returns.
    fn exchange(
        message: impl FnOnce(mpsc::Sender<Reply>) -> Msg,
        callbacks: &mut [Callback<'_>],
    ) -> Result<Value, Thrown> {
        let (reply, replies) = mpsc::channel();
        send(message(reply))?;
        loop {
            match replies.recv() {
                Ok(Reply::Return(result)) => return result,
                Ok(Reply::Callback { token, index, args }) => match callbacks.get_mut(index) {
                    Some(callback) => serve(token, || callback(args))?,
                    None => send(Msg::Done {
                        token,
                        result: Err(new_error("Error", "unknown interop callback")),
                    })?,
                },
                Ok(Reply::Job { token, id }) => serve(token, || {
                    __tsr_async::run_parked(id);
                    Ok(Value::Undefined)
                })?,
                Ok(Reply::Settle { token, id, result }) => serve(token, || {
                    settle(id, result);
                    Ok(Value::Undefined)
                })?,
                Ok(Reply::Host { token, request }) => serve(token, || host(request))?,
                Ok(Reply::Invoke { token, id, args }) => serve(token, || {
                    let function = lock(functions()).get(&id).cloned();
                    match function {
                        Some(function) => function(args),
                        None => Err(new_error("Error", "the Rust function was released")),
                    }
                })?,
                Err(_) => return Err(stopped()),
            }
        }
    }

    /// Runs what JavaScript asked for and sends the result back. A panic still releases the
    /// JavaScript thread (with an error) before it continues on this thread.
    fn serve(token: u64, work: impl FnOnce() -> Result<Value, Thrown>) -> Result<(), Thrown> {
        match ::std::panic::catch_unwind(::std::panic::AssertUnwindSafe(work)) {
            Ok(result) => send(Msg::Done { token, result }),
            Err(panic) => {
                let result = Err(new_error("Error", "Rust code called from JavaScript panicked"));
                let _ = send(Msg::Done { token, result });
                ::std::panic::resume_unwind(panic);
            }
        }
    }

    fn host(request: Request) -> Result<Value, Thrown> {
        if !__tsr_async::running() {
            return Err(new_error(
                "Error",
                "timers of an interop package need the program's event loop, which runs while an export of the program runs",
            ));
        }
        Ok(match request {
            Request::Timer {
                task,
                delay,
                background,
                again,
            } => {
                let job = Box::new(move || {
                    RUN_STARTED.with(|started| started.set(__tsr_async::loop_time()));
                    run_task(task)
                });
                let id = if again {
                    let since = RUN_STARTED.with(::std::cell::Cell::get);
                    __tsr_async::set_host_interval(delay, since, background, job)
                } else {
                    __tsr_async::set_host_timer(delay, background, job)
                };
                Value::Number(id as f64)
            }
            Request::ClearTimer(id) => {
                __tsr_async::clear_timer(id as f64);
                Value::Undefined
            }
            Request::TimerRef(id, keep) => {
                __tsr_async::set_timer_background(id, !keep);
                Value::Undefined
            }
            Request::Immediate(task) => {
                Value::Number(__tsr_async::set_immediate(Box::new(move || run_task(task))) as f64)
            }
            Request::ClearImmediate(id) => {
                __tsr_async::clear_immediate(id);
                Value::Undefined
            }
        })
    }

    /// A timer's or an immediate's JavaScript callback, as a task of the event loop. A throw
    /// ends the program, as an uncaught exception does in Node.js.
    fn run_task(id: u64) {
        if let Err(thrown) = exchange(|reply| Msg::Task { id, reply }, &mut []) {
            ::std::panic!("Uncaught {thrown}");
        }
    }

    type Settler = Box<dyn FnOnce(Result<Value, Thrown>) + Send>;

    enum Settling {
        Waiting(Settler),
        Early(Result<Value, Thrown>),
    }

    fn settlers() -> &'static Mutex<HashMap<u64, Settling>> {
        static SETTLERS: OnceLock<Mutex<HashMap<u64, Settling>>> = OnceLock::new();
        SETTLERS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    /// Calls `settler` when JavaScript promise `id` (a result converted to a Rust promise)
    /// settles, inside the job of that promise's reaction.
    pub fn on_settle(id: u64, settler: Settler) {
        let early = {
            let mut map = lock(settlers());
            match map.remove(&id) {
                Some(Settling::Early(result)) => Some(result),
                _ => {
                    map.insert(id, Settling::Waiting(settler));
                    return;
                }
            }
        };
        if let Some(result) = early {
            settler(result);
        }
    }

    fn settle(id: u64, result: Result<Value, Thrown>) {
        let waiting = {
            let mut map = lock(settlers());
            match map.remove(&id) {
                Some(Settling::Waiting(settler)) => Some((settler, result)),
                _ => {
                    map.insert(id, Settling::Early(result));
                    None
                }
            }
        };
        if let Some((settler, result)) = waiting {
            settler(result);
        }
    }

    /// The id of a new JavaScript promise that stands for a Rust promise.
    pub fn promise_id() -> u64 {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        NEXT.fetch_add(1, Ordering::Relaxed)
    }

    /// Settles JavaScript promise `id` (made for a Rust promise when it crossed).
    pub fn resolve(id: u64, result: Result<Value, Error>) {
        let _ = send(Msg::Resolve { id, result });
    }

    /// A value of the wrong shape after the boundary checked it (an internal error).
    pub fn unexpected() -> Thrown {
        new_error("TypeError", "interop value does not have its declared type")
    }

    use ::rquickjs as q;

    const HOST: &str = r#"(function () {
  'use strict';
  const handles = new Map();
  const ids = new Map();
  let next = 1;
  const files = new Map();
  const cache = new Map();
  const exportsOf = [];
  const entries = [];
  const builtins = new Map();
  const programReasons = new Map();
  const programKeys = new WeakMap();
  const unavailable = (name, what) => {
    throw new Error("Node.js built-in module '" + name + "' is not available in interop mode (" + what + ')');
  };
  function builtin(name) {
    const shim = host.nodeModule(name);
    if (shim !== undefined) return shim;
    if (builtins.has(name)) return builtins.get(name);
    const touch = what => () => unavailable(name, what);
    const proxy = new Proxy(function () {}, {
      get: (_, key) => unavailable(name, name + '.' + String(key)),
      set: (_, key) => unavailable(name, name + '.' + String(key)),
      has: (_, key) => unavailable(name, name + '.' + String(key)),
      apply: touch(name + '()'),
      construct: touch('new ' + name + '()'),
      ownKeys: touch('keys of ' + name),
      getPrototypeOf: touch(name),
      defineProperty: touch(name),
      deleteProperty: touch(name),
      getOwnPropertyDescriptor: touch(name),
    });
    builtins.set(name, proxy);
    return proxy;
  }
  function member(name, key) {
    const shim = host.nodeModule(name);
    if (shim !== undefined) return shim[key];
    return function () { unavailable(name, name + '.' + key + '()'); };
  }
  function load(id) {
    if (cache.has(id)) return cache.get(id).exports;
    const file = files.get(id);
    if (!file) throw new Error('interop module not bundled: ' + id);
    const module = { exports: {}, id, filename: id, loaded: false };
    cache.set(id, module);
    if (file.format === 2) {
      module.exports = JSON.parse(file.source);
    } else {
      const slash = id.lastIndexOf('/');
      const dirname = slash < 0 ? '.' : id.slice(0, slash);
      const require = specifier => {
        const link = file.links.get(specifier);
        if (link === undefined) throw new Error("Cannot find module '" + specifier + "' from " + id + ' (not bundled for interop)');
        return typeof link === 'string' ? load(link) : builtin(link.builtin);
      };
      const wrapper = (0, eval)('(function (exports, require, module, __filename, __dirname) {' + file.source + '\n})');
      wrapper.call(module.exports, module.exports, require, module, id, dirname);
    }
    module.loaded = true;
    return module.exports;
  }
  const isObject = value => value !== null && (typeof value === 'object' || typeof value === 'function');
  function resolve(entry, path) {
    let value = exportsOf[entry];
    if (value === undefined) throw new Error('interop entry not loaded');
    for (let index = 0; index < path.length; index++) {
      const key = path[index];
      if (index === 0 && key === 'default' && !entries[entry].module) {
        // A default import of CommonJS: `module.exports`, or its `default` when it was
        // compiled from an ES module.
        value = isObject(value) && value.__esModule ? value.default : value;
        continue;
      }
      if (!isObject(value)) throw new TypeError('Cannot read properties of ' + String(value) + " (reading '" + key + "')");
      value = value[key];
    }
    return value;
  }
  // Rust promises crossing into JavaScript, by id: their resolving functions, or how they
  // settled before JavaScript saw them.
  const waiting = new Map();
  const early = new Map();
  const rejections = new Map();
  const host = {
    addFile(id, source, format, links) {
      const map = new Map();
      for (const [specifier, target, builtin] of links) map.set(specifier, builtin ? { builtin: target } : target);
      files.set(id, { source, format, links: map });
    },
    loadCommonJs(entry, id) {
      entries[entry] = { module: false };
      exportsOf[entry] = load(id);
    },
    setModule(entry, namespace) {
      entries[entry] = { module: true };
      exportsOf[entry] = namespace;
    },
    loaded: entry => entries[entry] !== undefined,
    builtin,
    member,
    hold(value) {
      let id = ids.get(value);
      if (id === undefined || Number.isNaN(value)) {
        id = next++;
        if (!Number.isNaN(value)) ids.set(value, id);
        handles.set(id, { value, count: 0 });
      }
      handles.get(id).count++;
      return id;
    },
    release(id) {
      const held = handles.get(id);
      if (held && --held.count === 0) {
        handles.delete(id);
        if (ids.get(held.value) === id) ids.delete(held.value);
      }
    },
    get(id) {
      const held = handles.get(id);
      if (!held) throw new Error('interop object was released');
      return held.value;
    },
    invoke(kind, entry, path, member, receiver, args, spreads) {
      if (spreads.length) {
        args = args.flatMap((arg, index) => spreads.includes(index) ? arg : [arg]);
      }
      let target;
      switch (kind) {
        case 0: return resolve(entry, path);
        case 1:
          target = resolve(entry, path);
          if (typeof target !== 'function') throw new TypeError(path.join('.') + ' is not a function');
          return Reflect.apply(target, undefined, args);
        case 2:
          target = resolve(entry, path);
          if (typeof target !== 'function') throw new TypeError(path.join('.') + ' is not a constructor');
          return Reflect.construct(target, args);
      }
      const object = receiver === undefined ? resolve(entry, path) : receiver;
      if (!isObject(object)) throw new TypeError('Cannot read properties of ' + String(object) + " (reading '" + member + "')");
      if (kind === 3) return object[member];
      if (kind === 4) { object[member] = args[0]; return undefined; }
      const method = object[member];
      if (typeof method !== 'function') throw new TypeError(member + ' is not a function');
      return Reflect.apply(method, object, args);
    },
    instanceOf(value, entry, path) {
      const constructor = resolve(entry, path);
      return typeof constructor === 'function' && value instanceof constructor;
    },
    reasonText: value => String(value),
    // A class instance or function of the program thrown or rejected into the package: an opaque
    // object (a function for a function), the same one each time, that the package can hold,
    // compare, throw and reject with. Looking inside it is a TypeError: its class, fields and
    // prototype stay in Rust.
    programReason(key, callable) {
      let proxy = programReasons.get(key);
      if (proxy) return proxy;
      const what = callable ? 'a function of the program' : 'an object of a class of the program';
      const opaque = action => () => {
        throw new TypeError('interop boundary: ' + action + ' ' + what + ' thrown or rejected into the package is unsupported');
      };
      const read = (_, key) => opaque('reading ' + String(key) + ' of')();
      proxy = new Proxy(callable ? function () {} : {}, {
        get: read, set: read, has: read, deleteProperty: read, defineProperty: read,
        getOwnPropertyDescriptor: read, ownKeys: opaque('listing the keys of'),
        apply: opaque('calling'), construct: opaque('constructing'),
      });
      programReasons.set(key, proxy);
      programKeys.set(proxy, key);
      return proxy;
    },
    programReasonKey: value => programKeys.get(value),
    hasOwn: (object, key) => Object.prototype.hasOwnProperty.call(object, key),
    readKey: (object, key) => object[key],
    writeKey(object, key, value) { 'use strict'; object[key] = value; },
    hasKey: (object, key, own) => own ? Object.hasOwn(object, key) : key in object,
    deleteKey(object, key) { 'use strict'; return delete object[key]; },
    ownKeys: object => Object.keys(object),
    // Read descriptors, never getters. Each object gets one row even if it
    // occurs in several properties or points back to an ancestor.
    reasonGraph(roots, maxLength) {
      const rows = [], pending = new Set(roots);
      for (const object of pending) {
        const array = Array.isArray(object);
        if (Object.getPrototypeOf(object) !== (array ? Array.prototype : Object.prototype)) return [];
        if (array && object.length > maxLength) return [];
        const row = [object, array ? object.length : -1];
        for (const key of Reflect.ownKeys(object)) {
          if (array && key === 'length') continue;
          if (typeof key !== 'string') return [];
          const d = Object.getOwnPropertyDescriptor(object, key);
          if (!d.enumerable || !('value' in d) || typeof d.value === 'function') return [];
          if (d.value !== null && typeof d.value === 'object') pending.add(d.value);
          row.push(key, d.value);
        }
        rows.push(row);
      }
      return rows;
    },
    updateReason(object, length, entries) {
      const keys = new Set();
      for (let i = 0; i < entries.length; i += 2) keys.add(entries[i]);
      for (const key of Object.keys(object)) if (!keys.has(key)) delete object[key];
      if (length >= 0 && object.length !== length) object.length = length;
      for (let i = 0; i < entries.length; i += 2) {
        const key = entries[i], value = entries[i + 1];
        const old = Object.getOwnPropertyDescriptor(object, key);
        if (!old) Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
        else if (!Object.is(old.value, value)) Object.defineProperty(object, key, { value });
      }
    },
    describe(error) {
      if (isObject(error) && error instanceof Error) {
        return [String(error.name), String(error.message)];
      }
      if (isObject(error) && typeof error.name === 'string' && typeof error.message === 'string') {
        return [error.name, error.message];
      }
      return ['Error', 'a non-error value was thrown across the interop boundary: ' + String(error)];
    },
    error(name, message) {
      const constructors = { TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError };
      const error = new (constructors[name] ?? Error)(message);
      if (!(name in constructors) && name !== 'Error') error.name = name;
      return error;
    },
    units(text) {
      const units = new Array(text.length);
      for (let index = 0; index < text.length; index++) units[index] = text.charCodeAt(index);
      return units;
    },
    text: units => String.fromCharCode.apply(undefined, units),
    latin1(bytes) {
      let out = '';
      for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode.apply(undefined, bytes.subarray(i, i + 8192));
      return out;
    },
    numbers: typed => Array.from(typed),
    typed: (name, numbers) => new globalThis[name](numbers),
    isTyped: (value, name) => value instanceof globalThis[name],
    bigintText: value => value.toString(),
    bigint: text => BigInt(text),
    isThenable: value => isObject(value) && typeof value.then === 'function',
    resolveThenable: value => Promise.resolve(value),
    isDate: value => value instanceof Date,
    time: value => value.getTime(),
    date: time => new Date(time),
    isMap: value => value instanceof Map,
    mapEntries: value => [...value].flat(1),
    map(flat) {
      const map = new Map();
      for (let i = 0; i < flat.length; i += 2) map.set(flat[i], flat[i + 1]);
      return map;
    },
    isSet: value => value instanceof Set,
    setValues: value => [...value],
    set: values => new Set(values),
    // The program allocates ids for both engines, including registry entries.
    symbols: new Map(),
    symbolIds: new Map(),
    rememberSymbol(id, symbol) {
      host.symbolIds.set(symbol, id);
      host.symbols.set(id, symbol);
      return symbol;
    },
    wellKnown: new Map(Object.getOwnPropertyNames(Symbol)
      .filter(name => typeof Symbol[name] === 'symbol')
      .map(name => [Symbol[name], 'Symbol.' + name])),
    symbolInfo(symbol) {
      const id = host.symbolIds.get(symbol);
      if (id !== undefined) return [0, id];
      const key = Symbol.keyFor(symbol);
      if (key !== undefined) return [1, key];
      if (host.wellKnown.has(symbol)) return [2, host.wellKnown.get(symbol)];
      return [3, symbol.description];
    },
    symbolFor(id, kind, text) {
      const known = host.symbols.get(id);
      if (known !== undefined) return known;
      const symbol = kind === 1 ? Symbol.for(text)
        : kind === 2 ? Symbol[text.slice(7)] ?? Symbol(text) : Symbol(text);
      return host.rememberSymbol(id, symbol);
    },
    regexp(text) {
      const end = text.lastIndexOf('/');
      return new RegExp(text.slice(1, end), text.slice(end + 1));
    },
    isPlain: value => isObject(value) && typeof value !== 'function' && !Array.isArray(value) && !(value instanceof Promise),
    isData: value => {
      if (!isObject(value) || typeof value === 'function' || Array.isArray(value)) return false;
      const prototype = Object.getPrototypeOf(value);
      return prototype === Object.prototype || prototype === null;
    },
    entries(object) {
      const out = [];
      for (const key of Object.keys(object)) out.push(key, object[key]);
      return out;
    },
    dict(keys, values) {
      const object = {};
      for (let i = 0; i < keys.length; i++) {
        Object.defineProperty(object, keys[i], { value: values[i], writable: true, enumerable: true, configurable: true });
      }
      return object;
    },
    watch(promise, id, settle) {
      promise.then(value => settle(id, true, value), error => settle(id, false, error));
    },
    promiseFor(id) {
      let resolve;
      let reject;
      const promise = new Promise((fulfil, fail) => {
        resolve = fulfil;
        reject = fail;
      });
      const settled = early.get(id);
      if (settled) {
        early.delete(id);
        (settled.ok ? resolve : reject)(settled.value);
      } else {
        waiting.set(id, { resolve, reject });
      }
      return promise;
    },
    resolveRust(id, ok, value) {
      const found = waiting.get(id);
      if (found) {
        waiting.delete(id);
        (ok ? found.resolve : found.reject)(value);
      } else {
        early.set(id, { ok, value });
      }
    },
    enqueue(run, id) {
      queueMicrotask(() => run(id));
    },
    keep(fn, id, release) {
      host.registry ??= new FinalizationRegistry(release);
      host.registry.register(fn, id);
      return fn;
    },
    track(promise, reason, handled) {
      if (handled) rejections.delete(promise);
      else rejections.set(promise, reason);
    },
    unhandled() {
      for (const [promise, reason] of rejections) {
        rejections.delete(promise);
        // A process 'unhandledRejection' listener handles it, as in Node.js.
        if (host.unhandledRejection(reason, promise)) continue;
        return [reason];
      }
      return undefined;
    },
    kindOf(value) {
      if (value === null) return 'null';
      if (Array.isArray(value)) return 'an array';
      if (value instanceof Promise) return 'a Promise';
      if (typeof value === 'object') return 'an object';
      if (typeof value === 'function') return 'a function';
      return typeof value === 'undefined' ? 'undefined' : 'a ' + typeof value;
    },
  };
  return host;
})()"#;

    /// Node.js built-in modules and globals (`interop_node.js`).
    const NODE: &str = "__TSR_NODE_SHIMS__";

    /// The state of the JavaScript thread, shared with the functions it gives JavaScript.
    struct Engine<'js> {
        ctx: q::Ctx<'js>,
        host: q::Object<'js>,
        bundle: &'static Bundle,
        messages: mpsc::Receiver<Msg>,
        tokens: Cell<u64>,
        reasons: RefCell<HashMap<q::Value<'js>, WeakData>>,
        /// The class instances and functions of the program thrown into JavaScript, by the key of
        /// their opaque JavaScript object (`programReason`): an error passed back is the same one.
        program_reasons: RefCell<HashMap<String, Thrown>>,
        /// The threads waiting for the JavaScript thread, innermost last.
        waiting: RefCell<Vec<mpsc::Sender<Reply>>>,
        /// The JavaScript promises Rust waits for, by id: the type of their value and the
        /// operation that made them.
        promises: RefCell<HashMap<u64, (&'static Ty, &'static str)>>,
        next_promise: Cell<u64>,
        /// `settle(id, fulfilled, value)` and `job(id)`, given to JavaScript.
        settle: RefCell<Option<q::Function<'js>>>,
        job: RefCell<Option<q::Function<'js>>>,
    }

    fn run(bundle: &'static Bundle, messages: mpsc::Receiver<Msg>) {
        let runtime = q::Runtime::new().expect("the JavaScript runtime could not start");
        runtime.set_max_stack_size(48 * 1024 * 1024);
        runtime.set_loader(Modules(bundle), Modules(bundle));
        runtime.set_host_promise_rejection_tracker(Some(Box::new(
            |ctx: q::Ctx<'_>, promise: q::Value<'_>, reason: q::Value<'_>, handled: bool| {
                if let Ok(host) = ctx.globals().get::<_, q::Object>("__tsr_host")
                    && let Ok(track) = host.get::<_, q::Function>("track")
                {
                    let _ = track.call::<_, ()>((promise, reason, handled));
                }
            },
        )));
        let context = q::Context::full(&runtime).expect("the JavaScript context could not start");
        context.with(|ctx| {
            let host: q::Object = match ctx.eval(HOST) {
                Ok(host) => host,
                Err(_) => {
                    let error = ctx.catch();
                    ::core::panic!("the interop host could not start: {error:?}");
                }
            };
            let engine = Rc::new(Engine {
                ctx: ctx.clone(),
                host,
                bundle,
                messages,
                tokens: Cell::new(0),
                reasons: RefCell::new(HashMap::new()),
                program_reasons: RefCell::new(HashMap::new()),
                waiting: RefCell::new(Vec::new()),
                promises: RefCell::new(HashMap::new()),
                next_promise: Cell::new(1),
                settle: RefCell::new(None),
                job: RefCell::new(None),
            });
            if engine.install().is_err() {
                let error = ctx.catch();
                ::core::panic!("the interop host could not start: {error:?}");
            }
            while let Ok(message) = engine.messages.recv() {
                engine.handle(message);
            }
            // The engine lives as long as the process; its objects are never freed.
            ::core::mem::forget(engine);
        });
        ::core::mem::forget(context);
        ::core::mem::forget(runtime);
    }

    /// The module resolver and loader of ES module packages: modules are the bundled files.
    struct Modules(&'static Bundle);

    impl Modules {
        fn file(&self, id: &str) -> Option<&'static File> {
            self.0.files.iter().find(|file| file.id == id)
        }
    }

    impl q::loader::Resolver for Modules {
        fn resolve<'js>(
            &mut self,
            _ctx: &q::Ctx<'js>,
            base: &str,
            name: &str,
            _attributes: Option<q::loader::ImportAttributes<'js>>,
        ) -> q::Result<String> {
            if self.file(name).is_some() || name.starts_with("node:") && base.is_empty() {
                return Ok(name.into());
            }
            let link = self
                .file(base)
                .and_then(|file| file.links.iter().find(|(specifier, _)| *specifier == name));
            match link {
                Some((_, Link::File(id))) => Ok((*id).into()),
                Some((_, Link::Builtin(builtin, _))) => Ok(::std::format!("node:{builtin}")),
                None => Err(q::Error::new_resolving(base, name)),
            }
        }
    }

    impl q::loader::Loader for Modules {
        fn load<'js>(
            &mut self,
            ctx: &q::Ctx<'js>,
            name: &str,
            _attributes: Option<q::loader::ImportAttributes<'js>>,
        ) -> q::Result<q::Module<'js, q::module::Declared>> {
            if let Some(builtin) = name.strip_prefix("node:") {
                // The names ES modules of the bundle import from this built-in.
                let mut names: Vec<&str> = Vec::new();
                for file in self.0.files {
                    for (_, link) in file.links {
                        if let Link::Builtin(other, imported) = link
                            && *other == builtin
                        {
                            names.extend(imported.iter().copied());
                        }
                    }
                }
                names.sort_unstable();
                names.dedup();
                let quoted = |text: &str| {
                    let mut out = String::from("\"");
                    for c in text.chars() {
                        match c {
                            '"' | '\\' => {
                                out.push('\\');
                                out.push(c);
                            }
                            c if c.is_ascii_alphanumeric() || "_$-/.:".contains(c) => out.push(c),
                            c => out.push_str(&::std::format!("\\u{{{:x}}}", c as u32)),
                        }
                    }
                    out.push('"');
                    out
                };
                let mut source = ::std::format!(
                    "const host = globalThis.__tsr_host;\nexport default host.builtin({});\n",
                    quoted(builtin)
                );
                for (index, imported) in names.iter().enumerate() {
                    if *imported == "default" {
                        continue;
                    }
                    source.push_str(&::std::format!(
                        "const m{index} = host.member({}, {});\nexport {{ m{index} as {} }};\n",
                        quoted(builtin),
                        quoted(imported),
                        quoted(imported)
                    ));
                }
                return q::Module::declare(ctx.clone(), name, source);
            }
            let Some(file) = self.file(name) else {
                return Err(q::Error::new_loading(name));
            };
            match file.format {
                Format::Module => q::Module::declare(ctx.clone(), name, file.source),
                Format::Json => q::Module::declare(
                    ctx.clone(),
                    name,
                    ::std::format!("export default JSON.parse({});", json_string(file.source)),
                ),
                Format::CommonJs => Err(q::Error::new_loading_message(
                    name,
                    "an ES module cannot import CommonJS in interop mode",
                )),
            }
        }
    }

    fn json_string(text: &str) -> String {
        let mut out = String::from("\"");
        for c in text.chars() {
            match c {
                '"' => out.push_str("\\\""),
                '\\' => out.push_str("\\\\"),
                c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                    out.push_str(&::std::format!("\\u{:04x}", c as u32))
                }
                c => out.push(c),
            }
        }
        out.push('"');
        out
    }

    /// The Node.js names of this platform and architecture.
    fn node_platform() -> &'static str {
        match ::std::env::consts::OS {
            "windows" => "win32",
            "macos" => "darwin",
            other => other,
        }
    }

    fn node_arch() -> &'static str {
        match ::std::env::consts::ARCH {
            "x86_64" => "x64",
            "x86" => "ia32",
            "aarch64" => "arm64",
            "powerpc64" => "ppc64",
            other => other,
        }
    }

    // Keep the QuickJS original alive while compiled code can still observe it.
    // The engine must not itself keep a discarded Rust reason alive.
    enum WeakData {
        Array(::std::sync::Weak<data::Array>),
        Object(::std::sync::Weak<::std::sync::RwLock<data::Object>>),
    }

    impl WeakData {
        fn new(value: &Data) -> Self {
            match value {
                Data::Array(a) => Self::Array(Arc::downgrade(a)),
                Data::Object(o) => Self::Object(Arc::downgrade(o)),
                _ => unreachable!(),
            }
        }

        fn get(&self) -> Option<Data> {
            match self {
                Self::Array(a) => a.upgrade().map(Data::Array),
                Self::Object(o) => o.upgrade().map(Data::Object),
            }
        }
    }

    impl<'js> Engine<'js> {
        fn live_reasons(&self) -> Vec<(q::Value<'js>, Data)> {
            let mut live = Vec::new();
            self.reasons.borrow_mut().retain(|key, weak| {
                if let Some(value) = weak.get() {
                    live.push((key.clone(), value));
                    true
                } else {
                    false
                }
            });
            live
        }

        // Allocate all handles before filling fields so a repeated reference
        // resolves to the very same allocation, including in sparse arrays.
        fn read_data(&self, roots: Vec<q::Value<'js>>) -> Option<Data> {
            let root = roots.first()?.clone();
            let rows: Vec<Vec<q::Value>> = match self.method("reasonGraph", (roots, data::DENSE_LIMIT as f64)) {
                Ok(rows) => rows,
                Err(_) => { self.ctx.catch(); return None; }
            };
            let mut handles = HashMap::new();
            for row in &rows {
                let old = self.reasons.borrow().get(&row[0]).and_then(WeakData::get);
                let value = old.unwrap_or_else(|| {
                    if row[1].as_number().unwrap() >= 0.0 { Data::array(Vec::new()) }
                    else { Data::object(Vec::new()) }
                });
                self.reasons.borrow_mut().insert(row[0].clone(), WeakData::new(&value));
                handles.insert(row[0].clone(), value);
            }
            for row in &rows {
                let mut entries = Vec::new();
                for pair in row[2..].chunks_exact(2) {
                    let v = &pair[1];
                    let item = if v.is_object() { handles.get(v)?.clone() }
                        else if v.is_null() { Data::Null }
                        else if v.is_undefined() { Data::Undefined }
                        else if let Some(n) = v.as_number() { Data::Number(n) }
                        else if let Some(b) = v.as_bool() { Data::Bool(b) }
                        else if v.is_string() { Data::Text(self.units(v).ok()?) }
                        else { data::reason_value(&self.describe(v.clone())) };
                    entries.push((self.units(&pair[0]).ok()?, item));
                }
                handles[&row[0]].replace_entries(row[1].as_number()? as usize, entries);
            }
            handles.remove(&root)
        }

        fn pull_reasons(&self) -> Result<(), Thrown> {
            let live = self.live_reasons();
            if !live.is_empty() && self.read_data(live.iter().map(|(object, _)| object.clone()).collect()).is_none() {
                self.reasons.borrow_mut().clear();
                return Err(new_error("TypeError", "interop rejection reason no longer contains plain data"));
            }
            Ok(())
        }

        fn push_reasons(&self) -> q::Result<()> {
            if self.reasons.borrow().is_empty() { return Ok(()); }
            self.write_data(None).map(|_| ())
        }

        // One queue for all live roots. A child is registered before walking
        // its properties, so aliases and back edges never duplicate work.
        fn write_data(&self, root: Option<&Data>) -> q::Result<q::Value<'js>> {
            fn id(value: &Data) -> usize {
                match value {
                    Data::Object(o) => Arc::as_ptr(o) as usize,
                    Data::Array(a) => Arc::as_ptr(a) as usize,
                    _ => unreachable!(),
                }
            }
            let mut pending = self.live_reasons();
            let mut known: HashMap<_, _> = pending.iter().map(|(js, v)| (id(v), js.clone())).collect();
            let mut convert = |value: &Data, queue: &mut Vec<(q::Value<'js>, Data)>| {
                match value {
                    Data::Function(_) => return Err(q::Error::new_into_js("built-in function", "data")),
                    Data::Object(_) | Data::Array(_) => (),
                    _ => return self.thrown_value(data::into_reason(value.clone())),
                }
                if let Some(js) = known.get(&id(value)) { return Ok(js.clone()); }
                let js = if value.is_array() { q::Array::new(self.ctx.clone())?.into_value() }
                    else { q::Object::new(self.ctx.clone())?.into_value() };
                known.insert(id(value), js.clone());
                self.reasons.borrow_mut().insert(js.clone(), WeakData::new(value));
                queue.push((js.clone(), value.clone()));
                Ok(js)
            };
            let result = match root {
                Some(value) => convert(value, &mut pending)?,
                None => q::Value::new_undefined(self.ctx.clone()),
            };
            while let Some((object, value)) = pending.pop() {
                let length = match &value {
                    Data::Array(_) => value.walk_length() as f64,
                    _ => -1.0,
                };
                let mut fields = Vec::new();
                for (key, item) in value.entries().expect("data object") {
                    fields.push(self.string(key)?);
                    fields.push(convert(&item, &mut pending)?);
                }
                self.method::<()>("updateReason", (object, length, fields))?;
            }
            Ok(result)
        }

        fn install(self: &Rc<Self>) -> q::Result<()> {
            let globals = self.ctx.globals();
            globals.set("__tsr_host", self.host.clone())?;
            for file in self.bundle.files {
                let links = q::Array::new(self.ctx.clone())?;
                for (index, (specifier, link)) in file.links.iter().enumerate() {
                    let entry = q::Array::new(self.ctx.clone())?;
                    entry.set(0, *specifier)?;
                    match link {
                        Link::File(id) => {
                            entry.set(1, *id)?;
                            entry.set(2, false)?;
                        }
                        Link::Builtin(name, _) => {
                            entry.set(1, *name)?;
                            entry.set(2, true)?;
                        }
                    }
                    links.set(index, entry)?;
                }
                let format = match file.format {
                    Format::CommonJs => 0,
                    Format::Module => 1,
                    Format::Json => 2,
                };
                self.method::<()>("addFile", (file.id, file.source, format, links))?;
            }
            // The functions JavaScript calls to reach the waiting Rust thread.
            let engine = self.clone();
            let settle = q::Function::new(
                self.ctx.clone(),
                move |id: f64, fulfilled: bool, value: q::Value<'js>| -> q::Result<()> {
                    engine.settled(id as u64, fulfilled, value)
                },
            )?;
            *self.settle.borrow_mut() = Some(settle);
            let engine = self.clone();
            let job = q::Function::new(self.ctx.clone(), move |id: f64| -> q::Result<()> {
                engine.request(|token| Reply::Job { token, id: id as u64 }).map(|_| ())
            })?;
            *self.job.borrow_mut() = Some(job);
            let native = q::Object::new(self.ctx.clone())?;
            native.set("platform", node_platform())?;
            native.set("arch", node_arch())?;
            native.set("pid", f64::from(::std::process::id()))?;
            let ctx = self.ctx.clone();
            native.set(
                "env",
                q::Function::new(self.ctx.clone(), move || -> q::Result<q::Object<'js>> {
                    let env = q::Object::new(ctx.clone())?;
                    for (key, value) in ::std::env::vars_os() {
                        env.set(
                            key.to_string_lossy().into_owned(),
                            value.to_string_lossy().into_owned(),
                        )?;
                    }
                    Ok(env)
                })?,
            )?;
            native.set(
                "cwd",
                q::Function::new(self.ctx.clone(), || -> String {
                    ::std::env::current_dir()
                        .map(|path| path.to_string_lossy().into_owned())
                        .unwrap_or_default()
                })?,
            )?;
            native.set(
                "write",
                q::Function::new(self.ctx.clone(), |fd: i32, text: String| {
                    use ::std::io::Write as _;
                    if fd == 2 {
                        let _ = ::std::io::stderr().write_all(text.as_bytes());
                    } else {
                        let _ = ::std::io::stdout().write_all(text.as_bytes());
                    }
                })?,
            )?;
            let engine = self.clone();
            native.set(
                "timer",
                q::Function::new(
                    self.ctx.clone(),
                    move |task: f64, delay: f64, background: bool, again: bool| -> q::Result<f64> {
                        engine.host_request(Request::Timer {
                            task: task as u64,
                            delay,
                            background,
                            again,
                        })
                    },
                )?,
            )?;
            let engine = self.clone();
            native.set(
                "clearTimer",
                q::Function::new(self.ctx.clone(), move |id: q::Value<'js>| -> q::Result<()> {
                    match id.as_number() {
                        Some(id) => engine.host_request(Request::ClearTimer(id as u64)).map(|_| ()),
                        None => Ok(()),
                    }
                })?,
            )?;
            let engine = self.clone();
            native.set(
                "timerRef",
                q::Function::new(self.ctx.clone(), move |id: f64, keep: bool| -> q::Result<()> {
                    engine.host_request(Request::TimerRef(id as u64, keep)).map(|_| ())
                })?,
            )?;
            let engine = self.clone();
            native.set(
                "immediate",
                q::Function::new(self.ctx.clone(), move |task: f64| -> q::Result<f64> {
                    engine.host_request(Request::Immediate(task as u64))
                })?,
            )?;
            let engine = self.clone();
            native.set(
                "clearImmediate",
                q::Function::new(self.ctx.clone(), move |id: f64| -> q::Result<()> {
                    engine.host_request(Request::ClearImmediate(id as u64)).map(|_| ())
                })?,
            )?;
            // A proxy's target and handler (both null once revoked), for util.inspect.
            let ctx = self.ctx.clone();
            native.set(
                "proxy",
                q::Function::new(
                    self.ctx.clone(),
                    move |value: q::Value<'js>| -> q::Result<q::Value<'js>> {
                        let Some(proxy) = value.into_proxy() else {
                            return Ok(q::Value::new_undefined(ctx.clone()));
                        };
                        let pair = q::Array::new(ctx.clone())?;
                        match (proxy.target(), proxy.handler()) {
                            (Ok(target), Ok(handler)) => {
                                pair.set(0, target)?;
                                pair.set(1, handler)?;
                            }
                            _ => {
                                // A revoked proxy: the engine threw; that is the answer.
                                let _ = ctx.catch();
                                pair.set(0, q::Value::new_null(ctx.clone()))?;
                                pair.set(1, q::Value::new_null(ctx.clone()))?;
                            }
                        }
                        Ok(pair.into_value())
                    },
                )?,
            )?;
            let shims: q::Function = self.ctx.eval(NODE)?;
            shims.call::<_, ()>((self.host.clone(), native))?;
            // `console`: Node.js's formatting of strings, numbers, booleans, `null`, `undefined`
            // and bigints, with its format specifiers.
            let console = q::Object::new(self.ctx.clone())?;
            for (name, error) in [
                ("log", false),
                ("info", false),
                ("debug", false),
                ("warn", true),
                ("error", true),
            ] {
                let host = self.host.clone();
                let print = q::Function::new(
                    self.ctx.clone(),
                    move |args: q::function::Rest<q::Value<'js>>| -> q::Result<()> {
                        let format: q::Function = host.get("formatArgs")?;
                        let line: String = format.call((q::function::Rest(args.0),))?;
                        if error {
                            ::std::eprintln!("{line}");
                        } else {
                            ::std::println!("{line}");
                        }
                        Ok(())
                    },
                )?;
                console.set(name, print)?;
            }
            globals.set("console", console)?;
            Ok(())
        }

        fn method<T: q::FromJs<'js>>(
            &self,
            name: &str,
            args: impl q::function::IntoArgs<'js>,
        ) -> q::Result<T> {
            let function: q::Function = self.host.get(name)?;
            function.call(args)
        }

        /// A JavaScript exception for a Rust error.
        fn throw(&self, thrown: Thrown) -> q::Error {
            match self.thrown_value(thrown) {
                Ok(value) => self.ctx.throw(value),
                Err(error) => error,
            }
        }

        fn symbol_value(&self, id: u64) -> q::Result<q::Value<'js>> {
            let symbol = Symbol::from_id(id);
            let kind = if symbol.key().is_some() { 1 } else if symbol.is_well_known() { 2 } else { 3 };
            let text = match symbol.description() {
                Some(units) => self.string(units)?,
                None => q::Value::new_undefined(self.ctx.clone()),
            };
            self.method("symbolFor", (id as f64, kind, text))
        }

        fn read_symbol(&self, value: q::Value<'js>) -> Result<Symbol, Thrown> {
            let info: Vec<q::Value<'js>> = self.method("symbolInfo", (value.clone(),)).map_err(|e| self.thrown(e))?;
            let [kind, text] = info.as_slice() else { return Err(unexpected()) };
            let symbol = match kind.as_number().ok_or_else(unexpected)? as u8 {
                0 => return Ok(Symbol::from_id(text.as_number().ok_or_else(unexpected)? as u64)),
                1 => Symbol::registered(&self.units(text)?),
                2 => Symbol::well_known(&self.units(text)?),
                _ if text.is_undefined() => Symbol::fresh(),
                _ => Symbol::described(&self.units(text)?),
            };
            self.method::<q::Value>("rememberSymbol", (symbol.id() as f64, value)).map_err(|e| self.thrown(e))?;
            Ok(symbol)
        }

        fn thrown_value(&self, thrown: Thrown) -> q::Result<q::Value<'js>> {
            if let Some(JsReason(object)) = thrown.instance_object::<JsReason>() {
                return self.method("get", (object.id() as f64,));
            }
            if let Some(value) = data::data(&thrown) {
                return self.write_data(Some(value));
            }
            let ctx = self.ctx.clone();
            match thrown.reason() {
                Some(Primitive::Symbol(id)) => self.symbol_value(*id),
                Some(Primitive::BigInt) => self.method("bigint", (self.string(thrown.message)?,)),
                Some(Primitive::String) => self.string(thrown.message),
                Some(Primitive::Number(n)) => Ok(q::Value::new_number(ctx, *n)),
                Some(Primitive::Boolean(b)) => Ok(q::Value::new_bool(ctx, *b)),
                Some(Primitive::Null) => Ok(q::Value::new_null(ctx)),
                Some(Primitive::Undefined) => Ok(q::Value::new_undefined(ctx)),
                Some(Primitive::Object(identity) | Primitive::Function(identity)) => {
                    let callable = matches!(thrown.reason(), Some(Primitive::Function(_)));
                    let key = ::std::format!("{}{}", if callable { 'f' } else { 'o' }, *identity);
                    self.program_reasons.borrow_mut().entry(key.clone()).or_insert_with(|| thrown.clone());
                    self.method("programReason", (key, callable))
                }
                None => self.method("error", (self.string(thrown.name())?, self.string(thrown.message())?)),
            }
        }

        fn error_value(&self, thrown: Thrown) -> q::Value<'js> {
            self.thrown_value(thrown)
                .unwrap_or_else(|_| q::Value::new_undefined(self.ctx.clone()))
        }

        /// Asks the innermost waiting Rust thread to do something and waits for its answer,
        /// serving other messages meanwhile.
        fn request(self: &Rc<Self>, make: impl FnOnce(u64) -> Reply) -> q::Result<Value> {
            let token = self.tokens.get() + 1;
            self.tokens.set(token);
            let reply = self.waiting.borrow().last().cloned();
            let Some(reply) = reply else {
                return Err(self.throw(new_error("Error", "no Rust thread waits for JavaScript")));
            };
            self.pull_reasons().map_err(|error| self.throw(error))?;
            if reply.send(make(token)).is_err() {
                return Err(self.throw(new_error("Error", "the Rust caller is gone")));
            }
            let result = self.wait(token);
            self.push_reasons()?;
            result.map_err(|thrown| self.throw(thrown))
        }

        fn host_request(self: &Rc<Self>, request: Request) -> q::Result<f64> {
            match self.request(|token| Reply::Host { token, request })? {
                Value::Number(id) => Ok(id),
                _ => Ok(0.0),
            }
        }

        /// Serves calls (from the Rust thread, or other threads) until the result of `token`
        /// arrives.
        fn wait(self: &Rc<Self>, token: u64) -> Result<Value, Thrown> {
            loop {
                match self.messages.recv() {
                    Ok(Msg::Done {
                        token: done,
                        result,
                    }) if done == token => return result,
                    Ok(Msg::Done { .. }) => {}
                    Ok(message) => self.handle(message),
                    Err(_) => return Err(stopped()),
                }
            }
        }

        // Synchronize both ways even if the operation throws. Nested calls
        // use the same protocol while the outer thread waits for its reply.
        fn respond(&self, reply: &mpsc::Sender<Reply>, run: impl FnOnce() -> Result<Value, Thrown>) {
            self.waiting.borrow_mut().push(reply.clone());
            let result = self.push_reasons().map_err(|e| self.thrown(e)).and_then(|()| run());
            let result = self.pull_reasons().and(result);
            self.waiting.borrow_mut().pop();
            let _ = reply.send(Reply::Return(result));
        }

        fn handle(self: &Rc<Self>, message: Msg) {
            match message {
                Msg::Call { op, args, reply } => {
                    self.respond(&reply, || self.serve(op, args, &reply));
                }
                Msg::Release(id) => {
                    let _ = self.method::<()>("release", (id as f64,));
                }
                // A result arrives while its request waits for it.
                Msg::Done { .. } => {}
                Msg::Enqueue(id) => {
                    let job = self.job.borrow().clone();
                    if let Some(job) = job {
                        let _ = self.method::<()>("enqueue", (job, id as f64));
                    }
                }
                Msg::Drain { reply } => self.respond(&reply, || self.drain()),
                Msg::Lifecycle { event, reply } => self.respond(&reply, || {
                    self.method::<()>("lifecycle", (event,)).map_err(|e| self.thrown(e))?;
                    if event == "beforeExit" { self.drain() } else { Ok(Value::Undefined) }
                }),
                Msg::Foreign { id, op, reply } => self.respond(&reply, || self.foreign(id, op)),
                Msg::Task { id, reply } => self.respond(&reply, || {
                    self.method::<()>("runTask", (id as f64,))
                        .map(|()| Value::Undefined)
                        .map_err(|e| self.thrown(e))
                }),
                Msg::Resolve { id, result } => {
                    let result = self.push_reasons().map_err(|e| self.thrown(e)).and(result);
                    let (ok, value) = match result {
                        Ok(value) => (true, self.to_js(value, None, "a promise").unwrap_or_else(|thrown| {
                            self.error_value(thrown)
                        })),
                        Err(thrown) => (false, self.error_value(thrown)),
                    };
                    let _ = self.method::<()>("resolveRust", (id as f64, ok, value));
                }
            }
        }

        /// `Msg::Foreign` on the JavaScript thread.
        fn foreign(&self, id: u64, op: ForeignOp) -> Result<Value, Thrown> {
            let object: q::Value = self.method("get", (id as f64,)).map_err(|e| self.thrown(e))?;
            let carried = |value: Data| Value::Reason(Arc::new(data::into_reason(value)));
            match op {
                ForeignOp::Get(key) => {
                    let key = self.string(key).map_err(|e| self.thrown(e))?;
                    let value: q::Value = self.method("readKey", (object, key)).map_err(|e| self.thrown(e))?;
                    Ok(carried(data::reason_value(&self.describe(value))))
                }
                ForeignOp::Set(key, item) => {
                    let key = self.string(key).map_err(|e| self.thrown(e))?;
                    let item = self.write_data(Some(&data::reason_value(&item))).map_err(|e| self.thrown(e))?;
                    self.method::<()>("writeKey", (object, key, item)).map_err(|e| self.thrown(e))?;
                    Ok(Value::Undefined)
                }
                ForeignOp::Has(key, own) => {
                    let key = self.string(key).map_err(|e| self.thrown(e))?;
                    let found: bool = self.method("hasKey", (object, key, own)).map_err(|e| self.thrown(e))?;
                    Ok(carried(Data::Bool(found)))
                }
                ForeignOp::Delete(key) => {
                    let key = self.string(key).map_err(|e| self.thrown(e))?;
                    let done: bool = self.method("deleteKey", (object, key)).map_err(|e| self.thrown(e))?;
                    Ok(carried(Data::Bool(done)))
                }
                ForeignOp::Keys => {
                    let keys: Vec<q::Value> = self.method("ownKeys", (object,)).map_err(|e| self.thrown(e))?;
                    let keys = keys.iter().map(|key| self.units(key).map(Data::Text)).collect::<Result<Vec<_>, _>>()?;
                    Ok(carried(Data::array(keys)))
                }
                ForeignOp::Entries => {
                    let flat: Vec<q::Value> = self.method("entries", (object,)).map_err(|e| self.thrown(e))?;
                    let mut items = Vec::with_capacity(flat.len());
                    for pair in flat.chunks_exact(2) {
                        items.push(Data::Text(self.units(&pair[0])?));
                        items.push(data::reason_value(&self.describe(pair[1].clone())));
                    }
                    Ok(carried(Data::array(items)))
                }
            }
        }

        /// A microtask checkpoint, as Node.js's: next-tick callbacks, then promise jobs (of
        /// JavaScript and of Rust, in one queue) until neither is left; then an unhandled
        /// rejection is an uncaught error.
        fn drain(self: &Rc<Self>) -> Result<Value, Thrown> {
            loop {
                self.method::<()>("runTicks", ()).map_err(|e| self.thrown(e))?;
                if let Err(error) = self.ctx.drain_jobs() {
                    let value = error.into_value(&self.ctx).map_err(|e| self.thrown(e))?;
                    return Err(self.describe(value));
                }
                let more: bool = self.method("hasTicks", ()).map_err(|e| self.thrown(e))?;
                if !more {
                    break;
                }
            }
            let unhandled: Option<Vec<q::Value>> =
                self.method("unhandled", ()).map_err(|e| self.thrown(e))?;
            if let Some(reason) = unhandled.and_then(|mut reason| reason.pop()) {
                return Err(self.describe(reason));
            }
            Ok(Value::Undefined)
        }

        /// A JavaScript promise Rust waits for settled (in a job of its `then` reaction).
        fn settled(self: &Rc<Self>, id: u64, fulfilled: bool, value: q::Value<'js>) -> q::Result<()> {
            let Some((ty, label)) = self.promises.borrow_mut().remove(&id) else {
                return Ok(());
            };
            let result = if fulfilled {
                self.from_js(ty, value, label, "the value of the promise")
            } else {
                Err(self.describe(value))
            };
            self.request(|token| Reply::Settle { token, id, result })
                .map(|_| ())
        }

        fn describe(&self, value: q::Value<'js>) -> Thrown {
            if value.is_string() {
                return match self.units(&value) {
                    Ok(units) => Error::primitive(Primitive::String, units),
                    Err(error) => error,
                };
            }
            let primitive = if value.is_symbol() {
                return match self.read_symbol(value) {
                    Ok(symbol) => Error::primitive(Primitive::Symbol(symbol.id()), symbol.text()),
                    Err(error) => error,
                };
            } else if value.is_big_int() {
                Some(Primitive::BigInt)
            } else if value.is_undefined() {
                Some(Primitive::Undefined)
            } else if value.is_null() {
                Some(Primitive::Null)
            } else if let Some(b) = value.as_bool() {
                Some(Primitive::Boolean(b))
            } else {
                value.as_number().map(Primitive::Number)
            };
            if let Some(reason) = primitive {
                // Use JavaScript's number formatting, including exponents and negative zero.
                return match self.method::<String>("reasonText", (value,)) {
                    Ok(text) => Error::primitive(reason, text.encode_utf16().collect()),
                    Err(_) => new_error("Error", "could not stringify a primitive reason"),
                };
            }
            if value.is_object() || value.is_function() {
                if let Ok(Some(key)) = self.method::<Option<String>>("programReasonKey", (value.clone(),))
                    && let Some(thrown) = self.program_reasons.borrow().get(&key)
                {
                    return thrown.clone();
                }
            }
            if value.is_object() {
                if let Some(reason) = self.read_data(vec![value.clone()]) {
                    return data::into_reason(reason);
                }
            }
            let held = if value.is_object() || value.is_function() {
                match self.hold(value.clone()) {
                    Ok(Value::Object(object)) => Some(JsReason(object)),
                    _ => None,
                }
            } else {
                None
            };
            let mut error = match self.method::<Vec<String>>("describe", (value,)) {
                Ok(parts) if parts.len() == 2 => new_error(&parts[0], &parts[1]),
                _ => new_error("Error", "an error was thrown across the interop boundary"),
            };
            if let Some(held) = held {
                error.instance = Some(Arc::new(held));
            }
            error
        }

        /// The JavaScript error being thrown, as a Rust error.
        fn thrown(&self, error: q::Error) -> Thrown {
            if !matches!(error, q::Error::Exception) {
                return new_error("Error", &::std::format!("{error}"));
            }
            let value = self.ctx.catch();
            self.describe(value)
        }

        fn mismatch(&self, ty: &Ty, value: &q::Value<'js>, label: &str, what: &str) -> Thrown {
            let got = self
                .method::<String>("kindOf", (value.clone(),))
                .unwrap_or_else(|_| "a value".into());
            new_error(
                "TypeError",
                &::std::format!(
                    "interop boundary: {what} of {label} must be {}, got {got}",
                    describe(ty)
                ),
            )
        }

        fn ensure_loaded(&self, entry: usize) -> Result<(), Thrown> {
            let loaded: bool = self
                .method("loaded", (entry as f64,))
                .map_err(|e| self.thrown(e))?;
            if loaded {
                return Ok(());
            }
            let Some(module) = self.bundle.entries.get(entry) else {
                return Err(new_error("Error", "unknown interop entry"));
            };
            let file = self
                .bundle
                .files
                .iter()
                .find(|file| file.id == module.file)
                .ok_or_else(|| new_error("Error", "interop entry is not bundled"))?;
            if file.format == Format::CommonJs || file.format == Format::Json {
                self.method::<()>("loadCommonJs", (entry as f64, file.id))
                    .map_err(|e| self.thrown(e))?;
            } else {
                let namespace = q::Module::import(&self.ctx, file.id)
                    .and_then(|promise| promise.finish::<q::Object>())
                    .map_err(|e| self.thrown(e))?;
                self.method::<()>("setModule", (entry as f64, namespace))
                    .map_err(|e| self.thrown(e))?;
            }
            Ok(())
        }

        fn serve(
            self: &Rc<Self>,
            op: Op,
            args: Vec<Value>,
            reply: &mpsc::Sender<Reply>,
        ) -> Result<Value, Thrown> {
            self.ensure_loaded(op.entry)?;
            let alive = Rc::new(Cell::new(true));
            let result = (|| {
                let values = q::Array::new(self.ctx.clone()).map_err(|e| self.thrown(e))?;
                for (index, arg) in args.into_iter().enumerate() {
                    let value = self.to_js(arg, Some((reply, &alive)), op.label)?;
                    values.set(index, value).map_err(|e| self.thrown(e))?;
                }
                let path = q::Array::new(self.ctx.clone()).map_err(|e| self.thrown(e))?;
                for (index, key) in op.path.iter().enumerate() {
                    path.set(index, *key).map_err(|e| self.thrown(e))?;
                }
                let receiver = match &op.receiver {
                    Some(object) => self
                        .method::<q::Value>("get", (object.id() as f64,))
                        .map_err(|e| self.thrown(e))?,
                    None => q::Value::new_undefined(self.ctx.clone()),
                };
                let kind = op.kind as u8 as i32;
                let spread: Vec<f64> = op.spreads.iter().map(|&index| index as f64).collect();
                let value: q::Value = self
                    .method(
                        "invoke",
                        (kind, op.entry as f64, path, op.member, receiver, values, spread),
                    )
                    .map_err(|e| self.thrown(e))?;
                self.from_js(op.result, value, op.label, "the result")
            })();
            alive.set(false);
            result
        }

        fn string(&self, units: Vec<u16>) -> q::Result<q::Value<'js>> {
            match String::from_utf16(&units) {
                Ok(text) => Ok(q::String::from_str(self.ctx.clone(), &text)?.into_value()),
                Err(_) => {
                    let codes: Vec<f64> = units.into_iter().map(f64::from).collect();
                    self.method("text", (codes,))
                }
            }
        }

        fn units(&self, value: &q::Value<'js>) -> Result<Vec<u16>, Thrown> {
            let text = value.as_string().ok_or_else(unexpected)?;
            match text.to_string() {
                Ok(text) => Ok(text.encode_utf16().collect()),
                Err(_) => self
                    .method("units", (value.clone(),))
                    .map_err(|e| self.thrown(e)),
            }
        }

        /// A Rust value as a JavaScript value; callbacks become JavaScript functions that call
        /// back into the thread waiting for `reply`, while `alive` (the call has not returned).
        fn to_js(
            self: &Rc<Self>,
            value: Value,
            call: Option<(&mpsc::Sender<Reply>, &Rc<Cell<bool>>)>,
            label: &'static str,
        ) -> Result<q::Value<'js>, Thrown> {
            let ctx = self.ctx.clone();
            let converted = match value {
                Value::Reason(reason) => self.thrown_value((*reason).clone()).map_err(|e| self.thrown(e))?,
                Value::Undefined | Value::Absent => q::Value::new_undefined(ctx),
                Value::Null => q::Value::new_null(ctx),
                Value::Bool(value) => q::Value::new_bool(ctx, value),
                Value::Number(value) => q::Value::new_number(ctx, value),
                Value::String(units) => self.string(units).map_err(|e| self.thrown(e))?,
                Value::Array(items) => {
                    let array = q::Array::new(ctx).map_err(|e| self.thrown(e))?;
                    for (index, item) in items.into_iter().enumerate() {
                        let item = self.to_js(item, call, label)?;
                        array.set(index, item).map_err(|e| self.thrown(e))?;
                    }
                    array.into_value()
                }
                Value::Record(fields) => {
                    let object = q::Object::new(ctx).map_err(|e| self.thrown(e))?;
                    for (name, field) in fields {
                        if matches!(field, Value::Absent) {
                            continue;
                        }
                        let field = self.to_js(field, call, label)?;
                        object.set(name, field).map_err(|e| self.thrown(e))?;
                    }
                    object.into_value()
                }
                Value::Object(object) => self
                    .method::<q::Value>("get", (object.id() as f64,))
                    .map_err(|e| self.thrown(e))?,
                Value::Callback(index, ty) => {
                    let Ty::Function(params, result) = ty else {
                        return Err(unexpected());
                    };
                    let Some((reply, alive)) = call else {
                        return Err(unexpected());
                    };
                    let engine = self.clone();
                    let reply = reply.clone();
                    let alive = alive.clone();
                    let function = q::Function::new(
                        self.ctx.clone(),
                        move |args: q::function::Rest<q::Value<'js>>| -> q::Result<q::Value<'js>> {
                            engine.callback(&reply, &alive, index, params, result, args.0, label)
                        },
                    )
                    .map_err(|e| self.thrown(e))?;
                    function.into_value()
                }
                Value::Function(id, ty) => {
                    let Ty::Function(params, result) = ty else {
                        return Err(unexpected());
                    };
                    let engine = self.clone();
                    let function = q::Function::new(
                        self.ctx.clone(),
                        move |args: q::function::Rest<q::Value<'js>>| -> q::Result<q::Value<'js>> {
                            engine.invoke(id, params, result, args.0, label)
                        },
                    )
                    .map_err(|e| self.thrown(e))?;
                    let release = q::Function::new(self.ctx.clone(), |id: f64| {
                        lock(functions()).remove(&(id as u64));
                    })
                    .map_err(|e| self.thrown(e))?;
                    self.method::<q::Value>("keep", (function, id as f64, release))
                        .map_err(|e| self.thrown(e))?
                }
                Value::Promise(id) => self
                    .method::<q::Value>("promiseFor", (id as f64,))
                    .map_err(|e| self.thrown(e))?,
                Value::Bytes(bytes) => q::TypedArray::<u8>::new(ctx, bytes)
                    .map_err(|e| self.thrown(e))?
                    .into_value(),
                Value::Numbers(kind, numbers) => self
                    .method::<q::Value>("typed", (kind.name(), numbers))
                    .map_err(|e| self.thrown(e))?,
                Value::BigInt(digits) => self
                    .method::<q::Value>("bigint", (self.string(digits).map_err(|e| self.thrown(e))?,))
                    .map_err(|e| self.thrown(e))?,
                Value::Dict(entries) => {
                    let keys = q::Array::new(ctx.clone()).map_err(|e| self.thrown(e))?;
                    let values = q::Array::new(ctx).map_err(|e| self.thrown(e))?;
                    for (index, (key, value)) in entries.into_iter().enumerate() {
                        keys.set(index, self.string(key).map_err(|e| self.thrown(e))?)
                            .map_err(|e| self.thrown(e))?;
                        let value = self.to_js(value, call, label)?;
                        values.set(index, value).map_err(|e| self.thrown(e))?;
                    }
                    self.method::<q::Value>("dict", (keys, values))
                        .map_err(|e| self.thrown(e))?
                }
                Value::Variant(_, value) => self.to_js(*value, call, label)?,
                Value::Date(time) => self
                    .method::<q::Value>("date", (time,))
                    .map_err(|e| self.thrown(e))?,
                Value::Map(entries) => {
                    let flat = q::Array::new(ctx).map_err(|e| self.thrown(e))?;
                    let mut index = 0;
                    for (key, value) in entries {
                        let key = self.to_js(key, call, label)?;
                        let value = self.to_js(value, call, label)?;
                        flat.set(index, key).map_err(|e| self.thrown(e))?;
                        flat.set(index + 1, value).map_err(|e| self.thrown(e))?;
                        index += 2;
                    }
                    self.method::<q::Value>("map", (flat,))
                        .map_err(|e| self.thrown(e))?
                }
                Value::Set(items) => {
                    let array = q::Array::new(ctx).map_err(|e| self.thrown(e))?;
                    for (index, item) in items.into_iter().enumerate() {
                        let item = self.to_js(item, call, label)?;
                        array.set(index, item).map_err(|e| self.thrown(e))?;
                    }
                    self.method::<q::Value>("set", (array,))
                        .map_err(|e| self.thrown(e))?
                }
                Value::Symbol(id) => self.symbol_value(id)
                    .map_err(|e| self.thrown(e))?,
                Value::RegExp(text) => {
                    let text = self.string(text).map_err(|e| self.thrown(e))?;
                    self.method::<q::Value>("regexp", (text,))
                        .map_err(|e| self.thrown(e))?
                }
            };
            Ok(converted)
        }

        /// A Rust callback called from JavaScript: its arguments are checked against the
        /// parameter types, the waiting Rust thread runs it, and its result (or error) returns.
        #[allow(clippy::too_many_arguments)]
        fn callback(
            self: &Rc<Self>,
            reply: &mpsc::Sender<Reply>,
            alive: &Rc<Cell<bool>>,
            index: usize,
            params: &'static [&'static Ty],
            result: &'static Ty,
            args: Vec<q::Value<'js>>,
            label: &'static str,
        ) -> q::Result<q::Value<'js>> {
            if !alive.get() {
                return Err(self.throw(new_error(
                    "TypeError",
                    &::std::format!(
                        "a Rust callback passed to {label} was called after that call returned"
                    ),
                )));
            }
            let mut converted = Vec::with_capacity(params.len());
            let mut args = args.into_iter();
            for (position, param) in params.iter().enumerate() {
                let arg = args
                    .next()
                    .unwrap_or_else(|| q::Value::new_undefined(self.ctx.clone()));
                let what = ::std::format!("callback argument {}", position + 1);
                converted.push(
                    self.from_js(param, arg, label, &what)
                        .map_err(|thrown| self.throw(thrown))?,
                );
            }
            let token = self.tokens.get() + 1;
            self.tokens.set(token);
            reply
                .send(Reply::Callback {
                    token,
                    index,
                    args: converted,
                })
                .map_err(|_| self.throw(new_error("Error", "the Rust caller is gone")))?;
            let value = self.wait(token).map_err(|thrown| self.throw(thrown))?;
            if matches!(result, Ty::Void) {
                return Ok(q::Value::new_undefined(self.ctx.clone()));
            }
            self.to_js(value, Some((reply, alive)), label)
                .map_err(|thrown| self.throw(thrown))
        }

        /// An owned Rust function called from JavaScript: as a callback, but run by whichever
        /// Rust thread waits for JavaScript.
        fn invoke(
            self: &Rc<Self>,
            id: u64,
            params: &'static [&'static Ty],
            result: &'static Ty,
            args: Vec<q::Value<'js>>,
            label: &'static str,
        ) -> q::Result<q::Value<'js>> {
            let mut converted = Vec::with_capacity(params.len());
            let mut args = args.into_iter();
            for (position, param) in params.iter().enumerate() {
                let arg = args
                    .next()
                    .unwrap_or_else(|| q::Value::new_undefined(self.ctx.clone()));
                let what = ::std::format!("callback argument {}", position + 1);
                converted.push(
                    self.from_js(param, arg, label, &what)
                        .map_err(|thrown| self.throw(thrown))?,
                );
            }
            let value = self.request(|token| Reply::Invoke {
                token,
                id,
                args: converted,
            })?;
            if matches!(result, Ty::Void) {
                return Ok(q::Value::new_undefined(self.ctx.clone()));
            }
            self.to_js(value, None, label)
                .map_err(|thrown| self.throw(thrown))
        }

        /// Whether a value has the type at its top level (how a union picks its member).
        fn has_type(&self, ty: &Ty, value: &q::Value<'js>) -> bool {
            match ty {
                Ty::Void | Ty::Any => true,
                Ty::Dynamic => {
                    value.is_undefined()
                        || value.is_null()
                        || value.is_bool()
                        || value.is_number()
                        || value.is_string()
                        || value.is_array()
                        || self
                            .method::<bool>("isData", (value.clone(),))
                            .unwrap_or(false)
                }
                Ty::Number => value.is_number(),
                Ty::String => value.is_string(),
                Ty::Boolean => value.is_bool(),
                Ty::BigInt => value.is_big_int(),
                Ty::Optional(inner, null) => {
                    (if *null { value.is_null() } else { value.is_undefined() })
                        || self.has_type(inner, value)
                }
                Ty::Nullish(inner) => {
                    value.is_null() || value.is_undefined() || self.has_type(inner, value)
                }
                Ty::Array(_) | Ty::Tuple(_) => value.is_array(),
                Ty::Record(_) | Ty::Dict(_) => self
                    .method::<bool>("isPlain", (value.clone(),))
                    .unwrap_or(false),
                Ty::Handle(..) => (value.is_object() || value.is_function()) && !value.is_promise(),
                Ty::Function(..) => value.is_function(),
                Ty::Promise(_, false) => value.is_promise(),
                Ty::Promise(_, true) => self
                    .method::<bool>("isThenable", (value.clone(),))
                    .unwrap_or(false),
                Ty::Date => self.method::<bool>("isDate", (value.clone(),)).unwrap_or(false),
                Ty::Map(..) => self.method::<bool>("isMap", (value.clone(),)).unwrap_or(false),
                Ty::Set(_) => self.method::<bool>("isSet", (value.clone(),)).unwrap_or(false),
                Ty::Symbol => value.is_symbol(),
                Ty::RegExp => false,
                Ty::Typed(kind) => self
                    .method::<bool>("isTyped", (value.clone(), kind.name()))
                    .unwrap_or(false),
                Ty::Union(members) => members.iter().any(|member| self.has_type(member, value)),
            }
        }

        /// A JavaScript value checked against its declared type.
        fn from_js(
            &self,
            ty: &'static Ty,
            value: q::Value<'js>,
            label: &'static str,
            what: &str,
        ) -> Result<Value, Thrown> {
            let mismatch = || self.mismatch(ty, &value, label, what);
            Ok(match ty {
                Ty::Void => Value::Undefined,
                Ty::Number => Value::Number(value.as_number().ok_or_else(mismatch)?),
                Ty::Boolean => Value::Bool(value.as_bool().ok_or_else(mismatch)?),
                Ty::String => {
                    if !value.is_string() {
                        return Err(mismatch());
                    }
                    Value::String(self.units(&value)?)
                }
                Ty::Optional(inner, null) => {
                    if value.is_undefined() && !null {
                        Value::Undefined
                    } else if value.is_null() && *null {
                        Value::Null
                    } else if value.is_undefined() || value.is_null() {
                        return Err(mismatch());
                    } else {
                        self.from_js(inner, value, label, what)?
                    }
                }
                Ty::Nullish(inner) => {
                    if value.is_undefined() {
                        Value::Undefined
                    } else if value.is_null() {
                        Value::Null
                    } else {
                        self.from_js(inner, value, label, what)?
                    }
                }
                Ty::Array(element) => {
                    let array = value.as_array().ok_or_else(mismatch)?;
                    let mut items = Vec::with_capacity(array.len());
                    for index in 0..array.len() {
                        let item: q::Value = array.get(index).map_err(|e| self.thrown(e))?;
                        items.push(self.from_js(element, item, label, what)?);
                    }
                    Value::Array(items)
                }
                Ty::Tuple(elements) => {
                    let array = value.as_array().ok_or_else(mismatch)?;
                    let mut items = Vec::with_capacity(elements.len());
                    for (index, element) in elements.iter().enumerate() {
                        let item: q::Value = array.get(index).map_err(|e| self.thrown(e))?;
                        let what = ::std::format!("element {index} of {what}");
                        items.push(self.from_js(element, item, label, &what)?);
                    }
                    Value::Array(items)
                }
                Ty::Record(fields) => {
                    if !self.has_type(ty, &value) {
                        return Err(mismatch());
                    }
                    let object = value.as_object().ok_or_else(mismatch)?;
                    let mut items = Vec::with_capacity(fields.len());
                    for (name, optional, field) in *fields {
                        let item: q::Value = object.get(*name).map_err(|e| self.thrown(e))?;
                        if *optional && item.is_undefined()
                            && !self.method::<bool>("hasOwn", (object.clone(), *name)).map_err(|e| self.thrown(e))?
                        {
                            items.push((*name, Value::Absent));
                            continue;
                        }
                        let what = ::std::format!("field {name} of {what}");
                        items.push((*name, self.from_js(field, item, label, &what)?));
                    }
                    Value::Record(items)
                }
                Ty::Dict(inner) => {
                    if !self.has_type(ty, &value) {
                        return Err(mismatch());
                    }
                    let flat: Vec<q::Value> = self
                        .method("entries", (value.clone(),))
                        .map_err(|e| self.thrown(e))?;
                    let mut entries = Vec::with_capacity(flat.len() / 2);
                    let mut flat = flat.into_iter();
                    while let (Some(key), Some(item)) = (flat.next(), flat.next()) {
                        let key = self.units(&key)?;
                        let what = ::std::format!("a value of {what}");
                        entries.push((key, self.from_js(inner, item, label, &what)?));
                    }
                    Value::Dict(entries)
                }
                Ty::Handle(class, _) => {
                    if !self.has_type(ty, &value) {
                        return Err(mismatch());
                    }
                    if let Some((entry, path)) = class {
                        self.ensure_loaded(*entry)?;
                        let keys = q::Array::new(self.ctx.clone()).map_err(|e| self.thrown(e))?;
                        for (index, key) in path.iter().enumerate() {
                            keys.set(index, *key).map_err(|e| self.thrown(e))?;
                        }
                        let instance: bool = self
                            .method("instanceOf", (value.clone(), *entry as f64, keys))
                            .map_err(|e| self.thrown(e))?;
                        if !instance {
                            return Err(mismatch());
                        }
                    }
                    self.hold(value)?
                }
                Ty::Any => self.hold(value)?,
                Ty::Dynamic => {
                    if !self.has_type(ty, &value) {
                        return Err(mismatch());
                    }
                    if let Some(array) = value.as_array() {
                        let mut items = Vec::with_capacity(array.len());
                        for index in 0..array.len() {
                            let item: q::Value = array.get(index).map_err(|e| self.thrown(e))?;
                            items.push(self.from_js(ty, item, label, what)?);
                        }
                        Value::Array(items)
                    } else if value.is_object() {
                        let flat: Vec<q::Value> = self
                            .method("entries", (value.clone(),))
                            .map_err(|e| self.thrown(e))?;
                        let mut entries = Vec::with_capacity(flat.len() / 2);
                        let mut flat = flat.into_iter();
                        while let (Some(key), Some(item)) = (flat.next(), flat.next()) {
                            let key = self.units(&key)?;
                            entries.push((key, self.from_js(ty, item, label, what)?));
                        }
                        Value::Dict(entries)
                    } else if value.is_undefined() {
                        Value::Undefined
                    } else if value.is_null() {
                        Value::Null
                    } else if let Some(value) = value.as_bool() {
                        Value::Bool(value)
                    } else if let Some(value) = value.as_number() {
                        Value::Number(value)
                    } else {
                        Value::String(self.units(&value)?)
                    }
                }
                Ty::Function(..) => return Err(mismatch()),
                Ty::Date => {
                    if !self.has_type(ty, &value) {
                        return Err(mismatch());
                    }
                    Value::Date(self.method("time", (value,)).map_err(|e| self.thrown(e))?)
                }
                Ty::Map(key, item) => {
                    if !self.has_type(ty, &value) {
                        return Err(mismatch());
                    }
                    let flat: Vec<q::Value> = self
                        .method("mapEntries", (value,))
                        .map_err(|e| self.thrown(e))?;
                    let mut entries = Vec::with_capacity(flat.len() / 2);
                    let mut flat = flat.into_iter();
                    while let (Some(k), Some(v)) = (flat.next(), flat.next()) {
                        let what_key = ::std::format!("a key of {what}");
                        let what_value = ::std::format!("a value of {what}");
                        entries.push((
                            self.from_js(key, k, label, &what_key)?,
                            self.from_js(item, v, label, &what_value)?,
                        ));
                    }
                    Value::Map(entries)
                }
                Ty::Set(item) => {
                    if !self.has_type(ty, &value) {
                        return Err(mismatch());
                    }
                    let items: Vec<q::Value> = self
                        .method("setValues", (value,))
                        .map_err(|e| self.thrown(e))?;
                    let what = ::std::format!("a value of {what}");
                    let mut values = Vec::with_capacity(items.len());
                    for item_value in items {
                        values.push(self.from_js(item, item_value, label, &what)?);
                    }
                    Value::Set(values)
                }
                Ty::Symbol => {
                    if !value.is_symbol() {
                        return Err(mismatch());
                    }
                    Value::Symbol(self.read_symbol(value)?.id())
                }
                Ty::RegExp => {
                    return Err(new_error(
                        "TypeError",
                        &::std::format!(
                            "interop boundary: {what} of {label} is a RegExp, which the program cannot hold"
                        ),
                    ));
                }
                Ty::Promise(inner, thenable) => {
                    if !self.has_type(ty, &value) {
                        return Err(mismatch());
                    }
                    // A thenable is resolved as `await` resolves it (`Promise.resolve`).
                    let value = if *thenable {
                        self.method::<q::Value>("resolveThenable", (value,))
                            .map_err(|e| self.thrown(e))?
                    } else {
                        value
                    };
                    let id = self.next_promise.get();
                    self.next_promise.set(id + 1);
                    self.promises.borrow_mut().insert(id, (inner, label));
                    let settle = self.settle.borrow().clone();
                    self.method::<()>("watch", (value, id as f64, settle))
                        .map_err(|e| self.thrown(e))?;
                    Value::Promise(id)
                }
                Ty::Typed(kind) => {
                    if !self.has_type(ty, &value) {
                        return Err(mismatch());
                    }
                    if *kind == Typed::U8 {
                        let text: q::Value = self
                            .method("latin1", (value,))
                            .map_err(|e| self.thrown(e))?;
                        let text: String = text
                            .as_string()
                            .ok_or_else(unexpected)?
                            .to_string()
                            .map_err(|e| self.thrown(e))?;
                        Value::Bytes(text.chars().map(|c| c as u32 as u8).collect())
                    } else {
                        let numbers: Vec<f64> = self
                            .method("numbers", (value,))
                            .map_err(|e| self.thrown(e))?;
                        Value::Numbers(*kind, numbers)
                    }
                }
                Ty::BigInt => {
                    if !value.is_big_int() {
                        return Err(mismatch());
                    }
                    let text: q::Value = self
                        .method("bigintText", (value.clone(),))
                        .map_err(|e| self.thrown(e))?;
                    Value::BigInt(self.units(&text)?)
                }
                Ty::Union(members) => {
                    let Some(index) = members.iter().position(|member| self.has_type(member, &value))
                    else {
                        return Err(mismatch());
                    };
                    Value::Variant(index, Box::new(self.from_js(members[index], value, label, what)?))
                }
            })
        }

        fn hold(&self, value: q::Value<'js>) -> Result<Value, Thrown> {
            let id: f64 = self.method("hold", (value,)).map_err(|e| self.thrown(e))?;
            Ok(Value::Object(Object(Arc::new(Held(id as u64)))))
        }
    }

    /// How messages spell a declared type.
    fn describe(ty: &Ty) -> String {
        match ty {
            Ty::Number => "a number".into(),
            Ty::String => "a string".into(),
            Ty::Boolean => "a boolean".into(),
            Ty::Void => "nothing".into(),
            Ty::Optional(inner, true) => ::std::format!("{} or null", describe(inner)),
            Ty::Optional(inner, false) => ::std::format!("{} or undefined", describe(inner)),
            Ty::Nullish(inner) => ::std::format!("{}, null or undefined", describe(inner)),
            Ty::Array(_) => "an array".into(),
            Ty::Tuple(elements) => ::std::format!("an array of {} elements", elements.len()),
            Ty::Record(_) => "an object".into(),
            Ty::Dict(_) => "an object".into(),
            Ty::Handle(_, name) => ::std::format!("an object ({name})"),
            Ty::Function(..) => "a function".into(),
            Ty::Promise(_, false) => "a Promise".into(),
            Ty::Promise(_, true) => "a thenable".into(),
            Ty::Date => "a Date".into(),
            Ty::Map(..) => "a Map".into(),
            Ty::Set(_) => "a Set".into(),
            Ty::Symbol => "a symbol".into(),
            Ty::RegExp => "a RegExp".into(),
            Ty::Typed(kind) => ::std::format!("a {}", kind.name()),
            Ty::BigInt => "a bigint".into(),
            Ty::Any => "any value".into(),
            Ty::Dynamic => "a plain data value (a primitive, an array or a plain object)".into(),
            Ty::Union(members) => members
                .iter()
                .map(|member| describe(member))
                .collect::<Vec<_>>()
                .join(" or "),
        }
    }
}
