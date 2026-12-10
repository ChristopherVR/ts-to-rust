/// The interop runtime: JavaScript packages kept as JavaScript run in an embedded QuickJS
/// engine (`rquickjs`) on a dedicated thread. Every call is a message to that thread; the
/// calling thread waits for the reply and meanwhile runs the Rust callbacks the JavaScript code
/// calls, so Rust -> JavaScript -> Rust -> JavaScript re-entrancy never deadlocks. Objects stay
/// in the engine: Rust holds `Object` handles (ids into a table on the JavaScript thread, released
/// when the last Rust copy is dropped). Values are converted at the boundary against the types the
/// package declares; a value that does not match is an error, never coerced.
pub mod __tsr_js {
    #![allow(dead_code, clippy::all)]

    use ::std::cell::Cell;
    use ::std::rc::Rc;
    use ::std::string::String;
    use ::std::sync::mpsc;
    use ::std::sync::{Arc, OnceLock};
    use ::std::vec::Vec;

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
        /// A Node.js built-in module (not available: touching it throws), with the names an ES
        /// module imports from it.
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
    }

    /// A value in transit between Rust and JavaScript.
    pub enum Value {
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
    }

    /// A JavaScript error: its `name` and `message` (UTF-16).
    #[derive(Debug)]
    pub struct Thrown {
        pub name: Vec<u16>,
        pub message: Vec<u16>,
    }

    impl Thrown {
        pub fn new(name: &str, message: &str) -> Self {
            Self {
                name: name.encode_utf16().collect(),
                message: message.encode_utf16().collect(),
            }
        }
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
    }

    /// A JavaScript object held by Rust. Copies share it; equality is JavaScript identity.
    #[derive(Clone)]
    pub struct Object(Arc<Held>);

    struct Held(u64);

    impl Drop for Held {
        fn drop(&mut self) {
            if let Some(engine) = ENGINE.get() {
                let _ = engine.send(Msg::Release(self.0));
            }
        }
    }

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
    }

    enum Reply {
        Return(Result<Value, Thrown>),
        Callback {
            token: u64,
            index: usize,
            args: Vec<Value>,
        },
    }

    static ENGINE: OnceLock<mpsc::Sender<Msg>> = OnceLock::new();

    fn engine(bundle: &'static Bundle) -> &'static mpsc::Sender<Msg> {
        ENGINE.get_or_init(|| {
            let (sender, receiver) = mpsc::channel();
            ::std::thread::Builder::new()
                .name("tsr-js".into())
                .stack_size(64 * 1024 * 1024)
                .spawn(move || run(bundle, receiver))
                .expect("the JavaScript engine thread could not start");
            sender
        })
    }

    fn stopped() -> Thrown {
        Thrown::new("Error", "the JavaScript engine thread stopped")
    }

    /// Runs one operation on the JavaScript thread and waits for its result, running the
    /// callbacks JavaScript calls in the meantime on this thread.
    pub fn call(
        bundle: &'static Bundle,
        op: Op,
        args: Vec<Value>,
        callbacks: &mut [Callback<'_>],
    ) -> Result<Value, Thrown> {
        let engine = engine(bundle);
        let (reply, replies) = mpsc::channel();
        engine
            .send(Msg::Call { op, args, reply })
            .map_err(|_| stopped())?;
        loop {
            match replies.recv() {
                Ok(Reply::Return(result)) => return result,
                Ok(Reply::Callback { token, index, args }) => {
                    let Some(callback) = callbacks.get_mut(index) else {
                        let result = Err(Thrown::new("Error", "unknown interop callback"));
                        engine
                            .send(Msg::Done { token, result })
                            .map_err(|_| stopped())?;
                        continue;
                    };
                    // A panicking callback still releases the JavaScript thread (with an error)
                    // before the panic continues on this thread.
                    let outcome =
                        ::std::panic::catch_unwind(::std::panic::AssertUnwindSafe(|| {
                            callback(args)
                        }));
                    match outcome {
                        Ok(result) => engine
                            .send(Msg::Done { token, result })
                            .map_err(|_| stopped())?,
                        Err(panic) => {
                            let result = Err(Thrown::new("Error", "a Rust callback panicked"));
                            let _ = engine.send(Msg::Done { token, result });
                            ::std::panic::resume_unwind(panic);
                        }
                    }
                }
                Err(_) => return Err(stopped()),
            }
        }
    }

    /// A value of the wrong shape after the boundary checked it (an internal error).
    pub fn unexpected() -> Thrown {
        Thrown::new("TypeError", "interop value does not have its declared type")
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
  const unavailable = (name, what) => {
    throw new Error("Node.js built-in module '" + name + "' is not available in interop mode (" + what + ')');
  };
  function builtin(name) {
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
  function format(args) {
    return args.map(value => {
      if (typeof value === 'string') return value;
      if (Object.is(value, -0)) return '-0';
      if (value === null || ['number', 'boolean', 'undefined', 'bigint'].includes(typeof value)) {
        return String(value) + (typeof value === 'bigint' ? 'n' : '');
      }
      throw new TypeError('console output of ' + typeof value + ' values is not available in interop mode');
    }).join(' ');
  }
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
      if (id === undefined) {
        id = next++;
        ids.set(value, id);
        handles.set(id, { value, count: 0 });
      }
      handles.get(id).count++;
      return id;
    },
    release(id) {
      const held = handles.get(id);
      if (held && --held.count === 0) {
        handles.delete(id);
        ids.delete(held.value);
      }
    },
    get(id) {
      const held = handles.get(id);
      if (!held) throw new Error('interop object was released');
      return held.value;
    },
    invoke(kind, entry, path, member, receiver, args) {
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
    isPromise: value => value instanceof Promise,
    kindOf(value) {
      if (value === null) return 'null';
      if (Array.isArray(value)) return 'an array';
      if (value instanceof Promise) return 'a Promise (async results are not supported across the interop boundary yet)';
      if (typeof value === 'object') return 'an object';
      if (typeof value === 'function') return 'a function';
      return typeof value === 'undefined' ? 'undefined' : 'a ' + typeof value;
    },
    format,
  };
  return host;
})()"#;

    /// The state of the JavaScript thread, shared with the callbacks it creates.
    struct Engine<'js> {
        ctx: q::Ctx<'js>,
        host: q::Object<'js>,
        bundle: &'static Bundle,
        messages: mpsc::Receiver<Msg>,
        tokens: Cell<u64>,
    }

    fn run(bundle: &'static Bundle, messages: mpsc::Receiver<Msg>) {
        let runtime = q::Runtime::new().expect("the JavaScript runtime could not start");
        runtime.set_max_stack_size(48 * 1024 * 1024);
        runtime.set_loader(Modules(bundle), Modules(bundle));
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
            });
            engine.install().expect("the interop host could not start");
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

    impl<'js> Engine<'js> {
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
            // `console` for strings, numbers, booleans, `null` and `undefined`.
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
                        let format: q::Function = host.get("format")?;
                        let line: String = format.call((args.0,))?;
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

        fn handle(self: &Rc<Self>, message: Msg) {
            match message {
                Msg::Call { op, args, reply } => {
                    let result = self.serve(op, args, &reply);
                    let _ = reply.send(Reply::Return(result));
                }
                Msg::Release(id) => {
                    let _ = self.method::<()>("release", (id as f64,));
                }
                // A callback's result arrives while that callback waits for it.
                Msg::Done { .. } => {}
            }
        }

        /// The JavaScript error being thrown, as a Rust error.
        fn thrown(&self, error: q::Error) -> Thrown {
            if !matches!(error, q::Error::Exception) {
                return Thrown::new("Error", &::std::format!("{error}"));
            }
            let value = self.ctx.catch();
            match self.method::<Vec<String>>("describe", (value,)) {
                Ok(parts) if parts.len() == 2 => Thrown::new(&parts[0], &parts[1]),
                _ => Thrown::new("Error", "an error was thrown across the interop boundary"),
            }
        }

        fn mismatch(&self, ty: &Ty, value: &q::Value<'js>, label: &str, what: &str) -> Thrown {
            let got = self
                .method::<String>("kindOf", (value.clone(),))
                .unwrap_or_else(|_| "a value".into());
            Thrown::new(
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
                return Err(Thrown::new("Error", "unknown interop entry"));
            };
            let file = self
                .bundle
                .files
                .iter()
                .find(|file| file.id == module.file)
                .ok_or_else(|| Thrown::new("Error", "interop entry is not bundled"))?;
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
                    let value = self.to_js(arg, reply, &alive, op.label)?;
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
                let value: q::Value = self
                    .method(
                        "invoke",
                        (kind, op.entry as f64, path, op.member, receiver, values),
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

        /// A Rust value as a JavaScript value; callbacks become JavaScript functions that call
        /// back into the thread waiting for `reply`, while `alive` (the call has not returned).
        fn to_js(
            self: &Rc<Self>,
            value: Value,
            reply: &mpsc::Sender<Reply>,
            alive: &Rc<Cell<bool>>,
            label: &'static str,
        ) -> Result<q::Value<'js>, Thrown> {
            let ctx = self.ctx.clone();
            let converted = match value {
                Value::Undefined | Value::Absent => q::Value::new_undefined(ctx),
                Value::Null => q::Value::new_null(ctx),
                Value::Bool(value) => q::Value::new_bool(ctx, value),
                Value::Number(value) => q::Value::new_number(ctx, value),
                Value::String(units) => self.string(units).map_err(|e| self.thrown(e))?,
                Value::Array(items) => {
                    let array = q::Array::new(ctx).map_err(|e| self.thrown(e))?;
                    for (index, item) in items.into_iter().enumerate() {
                        let item = self.to_js(item, reply, alive, label)?;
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
                        let field = self.to_js(field, reply, alive, label)?;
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
            let fail = |thrown: Thrown| -> q::Error {
                let name = String::from_utf16_lossy(&thrown.name);
                let message = String::from_utf16_lossy(&thrown.message);
                match self.method::<q::Value>("error", (name, message)) {
                    Ok(error) => self.ctx.throw(error),
                    Err(error) => error,
                }
            };
            if !alive.get() {
                return Err(fail(Thrown::new(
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
                converted.push(self.from_js(param, arg, label, &what).map_err(fail)?);
            }
            let token = self.tokens.get() + 1;
            self.tokens.set(token);
            reply
                .send(Reply::Callback {
                    token,
                    index,
                    args: converted,
                })
                .map_err(|_| fail(Thrown::new("Error", "the Rust caller is gone")))?;
            // Serve calls (from the callback, or other threads) until its result arrives.
            let outcome = loop {
                match self.messages.recv() {
                    Ok(Msg::Done {
                        token: done,
                        result,
                    }) if done == token => break result,
                    Ok(Msg::Done { .. }) => {}
                    Ok(message) => self.handle(message),
                    Err(_) => break Err(stopped()),
                }
            };
            let value = outcome.map_err(fail)?;
            if matches!(result, Ty::Void) {
                return Ok(q::Value::new_undefined(self.ctx.clone()));
            }
            self.to_js(value, reply, alive, label).map_err(fail)
        }

        /// A JavaScript value checked against its declared type.
        fn from_js(
            &self,
            ty: &'static Ty,
            value: q::Value<'js>,
            label: &str,
            what: &str,
        ) -> Result<Value, Thrown> {
            let mismatch = || self.mismatch(ty, &value, label, what);
            Ok(match ty {
                Ty::Void => Value::Undefined,
                Ty::Number => Value::Number(value.as_number().ok_or_else(mismatch)?),
                Ty::Boolean => Value::Bool(value.as_bool().ok_or_else(mismatch)?),
                Ty::String => {
                    let text = value.as_string().ok_or_else(mismatch)?;
                    match text.to_string() {
                        Ok(text) => Value::String(text.encode_utf16().collect()),
                        Err(_) => {
                            let units: Vec<u16> = self
                                .method("units", (value.clone(),))
                                .map_err(|e| self.thrown(e))?;
                            Value::String(units)
                        }
                    }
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
                Ty::Record(fields) => {
                    let object = value
                        .as_object()
                        .filter(|_| !value.is_array() && !value.is_function())
                        .filter(|_| !value.is_promise())
                        .ok_or_else(mismatch)?;
                    let mut items = Vec::with_capacity(fields.len());
                    for (name, _, field) in *fields {
                        let item: q::Value = object.get(*name).map_err(|e| self.thrown(e))?;
                        let what = ::std::format!("field {name} of {what}");
                        items.push((*name, self.from_js(field, item, label, &what)?));
                    }
                    Value::Record(items)
                }
                Ty::Handle(class, _) => {
                    if !(value.is_object() || value.is_function()) || value.is_promise() {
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
                    let id: f64 = self.method("hold", (value,)).map_err(|e| self.thrown(e))?;
                    Value::Object(Object(Arc::new(Held(id as u64))))
                }
                Ty::Function(..) => return Err(mismatch()),
            })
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
            Ty::Record(_) => "an object".into(),
            Ty::Handle(_, name) => ::std::format!("an object ({name})"),
            Ty::Function(..) => "a function".into(),
        }
    }
}
