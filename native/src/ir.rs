use serde::Deserialize;
use std::fmt;

/// A source file, and the items, records and classes made of it.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SourceFile {
    pub path: String,
    pub names: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Module {
    pub version: u32,
    /// The types whose objects dynamic values hold (src/instance-dynamic.mjs).
    #[serde(default)]
    pub hosts: Vec<Host>,
    #[serde(default)]
    pub records: Vec<Record>,
    #[serde(default)]
    pub regexes: Vec<RegexProgram>,
    /// Classes: objects with identity, shared through `Arc<RwLock<..>>` handles.
    #[serde(default)]
    pub classes: Vec<Class>,
    pub items: Vec<Item>,
    /// The source files of what is not made of the entry (see `Emitter::in_file`).
    #[serde(default)]
    pub files: Vec<SourceFile>,
    /// Each of them gets a file of its own.
    #[serde(default)]
    pub sourcefiles: bool,
    /// The comments of its declarations.
    #[serde(default)]
    pub docs: Vec<crate::comments::Docs>,
    /// The comments of its statements.
    #[serde(skip)]
    pub comments: crate::comments::Comments,
    /// Packages kept as JavaScript (interop mode).
    #[serde(default)]
    pub interop: Option<crate::emitter::interop::Interop>,
    /// The module only declares types: it compiles to an empty Rust module.
    #[serde(default)]
    pub typeonly: bool,
    /// The program's entry is a CommonJS module (`.cts`, or `module: commonjs`): Node.js runs
    /// its code as a task rather than in a promise job, which decides when `process.nextTick`
    /// callbacks run (see `__tsr_async::run`).
    #[serde(default)]
    pub commonjs: bool,
    /// Plain objects or arrays can reach a catch binding.
    #[serde(default)]
    pub datareasons: bool,
    /// The record shapes `JSON.stringify` writes, named by `JsonShape::Ref`.
    #[serde(default)]
    pub json: Vec<JsonShape>,
    /// The records and class hierarchies `util.inspect` shows, named by `InspectShape::Ref`.
    #[serde(default)]
    pub inspect: Vec<InspectShape>,
    /// The console shows dictionaries, and some have no prototype.
    #[serde(default)]
    pub baredicts: bool,
    /// Timers run on a virtual clock instead of the wall clock (`--virtual-clock`).
    #[serde(default)]
    pub virtualclock: bool,
    /// The program listens for `process`'s 'exit' or 'beforeExit': its exports run in the
    /// event loop, which emits them when it runs out of work.
    #[serde(default)]
    pub processevents: bool,
    /// Environment variables JavaScript packages read while loading, which were compiled as
    /// unset: the program checks them before its exported functions run.
    #[serde(default)]
    pub environment: Vec<EnvironmentAssumption>,
    /// The ICU4X data of the program's collators and segmenters (see `IcuData`).
    #[serde(default)]
    pub icu: IcuData,
    /// The formats of every locale for `Intl` calls whose locale is chosen at run time
    /// (src/intl-runtime.mjs).
    #[serde(default)]
    pub localetables: Vec<String>,
    /// The texts of compiled formats that differ between locales, and for each place that
    /// reads one, the number of each locale's format's text in `localestrings`.
    #[serde(default)]
    pub localestrings: Vec<String>,
    #[serde(default)]
    pub localecolumns: Vec<Vec<u32>>,
    /// The public `Namespace` enum and the entry-point functions that take or return it.
    #[serde(default)]
    pub namespaces: Option<EntryNamespaces>,
    /// The module code runs in the program, by the function of this public name (`init`): see
    /// `emitter/load.rs`.
    #[serde(default)]
    pub load: Option<String>,
    /// The function giving the string of an object of a class extending `Error`, where a class
    /// overrides `toString` (src/error-subclasses.mjs).
    #[serde(rename = "errorText", default)]
    pub error_text: Option<String>,
}

/// The code of a module an `import()` runs (`importRun` in `src/load-init.mjs`).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ImportRun {
    pub module: usize,
    /// The function holding it.
    pub run: String,
}

/// Module namespaces at the entry point: inside the program a namespace is its module's number;
/// Rust callers pass and receive a generated `Namespace` enum, which the public function
/// converts (see docs/generated-code.md).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct EntryNamespaces {
    /// The enum's variants: each module whose namespace the program uses as a value.
    pub variants: Vec<NamespaceVariant>,
    /// The exported functions whose parameters or result hold a namespace.
    pub exports: Vec<NamespaceExport>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NamespaceVariant {
    /// The module's number inside the program.
    pub id: u32,
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NamespaceExport {
    pub name: String,
    /// Per parameter: how it holds a namespace, if it does.
    pub params: Vec<Option<NamespaceParam>>,
    /// How the result holds a namespace, if it does.
    pub result: Option<NamespaceShape>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NamespaceParam {
    pub kind: NamespaceShape,
    /// The modules the parameter's type allows.
    pub modules: Vec<u32>,
    /// The parameter's TypeScript type, for the message when a caller passes another module.
    #[serde(rename = "type")]
    pub ty: String,
}

/// A namespace (`typeof lib`), an optional one, or an array of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum NamespaceShape {
    One,
    Optional,
    Array,
}

/// The collators and segmenters a program uses, resolved at conversion (src/icu-data.mjs), and
/// the data payloads they load (native/src/host/icu.rs).
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct IcuData {
    /// The payloads, by their index in native/src/host/icu_data.bin; specs name them by their
    /// position here.
    #[serde(default)]
    pub payloads: Vec<usize>,
    /// Collator specs (`locale|collation|caseFirst|sensitivity|numeric|requests`).
    #[serde(default)]
    pub collators: Vec<String>,
    /// Segmenter specs (`granularity|locale|requests`).
    #[serde(default)]
    pub segmenters: Vec<String>,
}

/// An environment variable a package module read while it loaded (`process.env.NAME`).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct EnvironmentAssumption {
    pub name: String,
    /// Where the module read it (`file:line:column`).
    pub origin: String,
}

/// A type whose objects dynamic values hold: the dynamic value holds the object itself.
#[derive(Debug, Deserialize)]
pub(crate) struct Host {
    #[serde(rename = "type")]
    pub ty: Scalar,
    pub kind: HostKind,
    /// The concrete classes of a class hierarchy.
    #[serde(default)]
    pub classes: Vec<HostClass>,
    /// The json table entry ordering the properties of a record whose fields change.
    #[serde(default)]
    pub record: Option<usize>,
    /// What `JSON.stringify` writes, where the program uses it.
    #[serde(default)]
    pub json: Option<JsonShape>,
    /// What `console.log` shows, where the program prints dynamic values.
    #[serde(default)]
    pub inspect: Option<InspectShape>,
    /// The function that calls a held function with an array of dynamic arguments, where the
    /// program calls dynamic values.
    #[serde(default)]
    pub call: Option<String>,
}

#[derive(Debug, Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub(crate) enum HostKind {
    Class,
    Record,
    Date,
    Map,
    Set,
    /// A function value of the program.
    Function,
    /// A typed array, as a view of its buffer.
    Typed,
}

#[derive(Debug, Deserialize)]
pub(crate) struct HostClass {
    pub class: String,
    pub label: String,
    /// The own string-keyed properties, in order.
    #[serde(default)]
    pub keys: Vec<HostKey>,
    /// The methods and accessors of the prototypes.
    #[serde(default)]
    pub inherited: Vec<String>,
    #[serde(default, rename = "toString")]
    pub to_string: Option<String>,
    #[serde(default, rename = "toJson")]
    pub to_json: Option<String>,
    /// The methods the program calls dynamic values by.
    #[serde(default)]
    pub methods: Vec<HostMethod>,
}

/// A method and the function calling it with the object and a dynamic array of arguments.
#[derive(Debug, Deserialize)]
pub(crate) struct HostMethod {
    pub key: String,
    pub call: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct HostKey {
    pub key: String,
    pub field: String,
}

/// How `JSON.stringify` writes an object of one concrete class: its own fields, or what its
/// `toJSON` method returns.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsonClass {
    pub class: String,
    /// The constructor's name, for the message of a circular structure.
    pub label: String,
    pub fields: Vec<JsonProperty>,
    #[serde(default)]
    pub to_json: Option<JsonMethod>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsonProperty {
    /// The field's name in the module.
    pub field: String,
    /// The property's name in JavaScript.
    pub key: String,
    pub v: JsonShape,
    /// A property read by calling this function (a getter) instead of reading `field`.
    #[serde(default)]
    pub getter: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsonMethod {
    pub function: String,
    pub v: Box<JsonShape>,
}

/// How `JSON.stringify` writes a value, from its checked type.
#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum JsonShape {
    Number,
    Bool,
    Text,
    /// A `Date`: its ISO string, or `null` for an invalid date (`toJSON`).
    Date,
    /// A bigint, as the replacer writes it: its digits with text around them as a string, or
    /// `Number(value)`.
    Bigint {
        before: Vec<u16>,
        after: Vec<u16>,
        number: bool,
    },
    /// A union of primitives, and possibly a module namespace: `namespace` names the generated
    /// function that writes a namespace's JSON from its module's number. A union holding
    /// objects has each member's own shape in `members`, in the union type's order.
    Union {
        #[serde(default)]
        namespace: Option<String>,
        #[serde(default)]
        members: Vec<JsonShape>,
    },
    /// A module namespace (its module's number), written by the generated function `helper`.
    Module {
        helper: String,
    },
    /// A `Map` or `Set`: no own enumerable properties, so `{}`.
    Empty,
    /// A value that can only be `null`.
    Null,
    /// The function member of a union: left out of an object, `null` in an array.
    Function,
    /// A typed array: an object of its indexes.
    Typed,
    /// An `Option`: `None` is `null`, or `undefined` (skipped as an object property, `null`
    /// in an array).
    Opt {
        null: bool,
        v: Box<JsonShape>,
    },
    Array {
        v: Box<JsonShape>,
    },
    /// A tuple record: its fields in order, as an array.
    Tuple {
        items: Vec<JsonField>,
    },
    /// A record: its fields in JavaScript property order.
    Record {
        name: String,
        fields: Vec<JsonField>,
        /// Whether an object of this record may hold itself.
        #[serde(default)]
        cyclic: bool,
    },
    Dict {
        v: Box<JsonShape>,
    },
    /// A collection held by a shared handle.
    Shared {
        v: Box<JsonShape>,
    },
    /// A class instance, of the concrete class the object has.
    Instance {
        root: String,
        classes: Vec<JsonClass>,
        /// Whether an object of the hierarchy may hold itself.
        #[serde(default)]
        cyclic: bool,
    },
    /// An object of one of the classes under `root`, each written by its own shape: the
    /// members of a union of object types held as objects.
    Variants {
        root: String,
        members: Vec<JsonVariant>,
    },
    /// The record shape at this index of the module's `json` table.
    Ref {
        id: usize,
    },
    /// A dynamically typed value (`dyn`), written by its runtime tag.
    Dyn,
    /// An object of a class extending `Error`, written by the generated function `helper`,
    /// which tests its concrete class.
    Viewed {
        helper: String,
    },
    /// A thrown or held `Error`: `helper` writes an object of a class extending `Error` (and
    /// gives nothing for any other reason, which the dynamic value runtime writes).
    Reason {
        #[serde(default)]
        helper: Option<String>,
    },
}

/// A member of a union of object types held as objects: its class and its shape.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsonVariant {
    pub class: String,
    pub v: JsonShape,
}

/// A member of a union of object types held as objects, as `util.inspect` shows it.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InspectVariant {
    pub class: String,
    pub v: InspectShape,
}

/// How `util.inspect` (and console output) shows a value, from its checked type: the
/// generated code builds the console runtime's `Value` tree from it.
#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum InspectShape {
    /// A dynamically typed value; `v` shows the errors it holds (an `Error` shape).
    Dyn {
        v: Box<InspectShape>,
    },
    Undefined,
    Null,
    Number,
    Bool,
    Text,
    Bigint,
    Symbol,
    Date,
    /// A union: of primitives (no `members`), or holding objects, each member (in the union
    /// type's order) shown by its own shape.
    Union {
        #[serde(default)]
        members: Vec<InspectShape>,
    },
    /// A typed array, by its constructor's name.
    Typed {
        name: String,
    },
    /// An `Option`: `None` is `null` or `undefined`.
    Opt {
        null: bool,
        v: Box<InspectShape>,
    },
    /// An iterator result: `{ value, done }`, `value` shown as `v` while not done and as `r`
    /// once done (`undefined` without `r`).
    Step {
        v: Box<InspectShape>,
        #[serde(default)]
        r: Option<Box<InspectShape>>,
    },
    /// An element of an array with holes (an `Option`): `None` is a hole.
    Hole {
        v: Box<InspectShape>,
    },
    Array {
        v: Box<InspectShape>,
    },
    /// A tuple record: its fields in order, as an array.
    Tuple {
        items: Vec<InspectEntry>,
    },
    /// A dictionary: a plain object of its keys.
    Dict {
        v: Box<InspectShape>,
    },
    Map {
        k: Box<InspectShape>,
        v: Box<InspectShape>,
    },
    Set {
        v: Box<InspectShape>,
    },
    /// A record: its own properties in JavaScript's order (in the `inspect` table only).
    Record {
        name: String,
        fields: Vec<InspectEntry>,
    },
    /// A class hierarchy: each concrete class (in the `inspect` table only).
    Class {
        root: String,
        classes: Vec<InspectObjectClass>,
    },
    /// A collection held by a shared handle; an array with `gaps` has plain properties and
    /// stored `undefined` elements beside it (see native/src/gap_extras.rs).
    Shared {
        v: Box<InspectShape>,
        #[serde(default)]
        gaps: bool,
    },
    /// An object of one of the classes under `root`, each shown by its own shape: the members
    /// of a union of object types held as objects.
    Variants {
        root: String,
        members: Vec<InspectVariant>,
    },
    /// The record or class hierarchy at this index of the module's `inspect` table.
    Ref {
        id: usize,
    },
    /// An Error (in the `inspect` table only): each class extending `Error`, and the thrown
    /// classes not extending it whose objects a caught value shown may be.
    Error {
        classes: Vec<InspectObjectClass>,
        #[serde(default)]
        instances: Vec<InspectInstance>,
    },
}

/// A thrown hierarchy a caught value may be: its root and its `inspect` table entry.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InspectInstance {
    pub root: String,
    pub id: usize,
}

/// An own property `util.inspect` shows: the IR field holding it, its key when that differs,
/// and how a missing value shows.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InspectEntry {
    pub field: String,
    /// The class member holding the field, for a record that is an object with identity.
    #[serde(default)]
    pub ir: Option<String>,
    #[serde(default)]
    pub key: Option<String>,
    pub v: InspectShape,
    /// An optional record field: unset, the property is missing (unless `present`).
    #[serde(default)]
    pub optional: bool,
    /// An unset optional field that is a property holding `undefined`.
    #[serde(default)]
    pub present: bool,
    /// Optional insertion position for records created in several key orders.
    #[serde(default)]
    pub rank: Option<String>,
    /// A property that is not data (an accessor or method of an object literal's class): what
    /// shows for it, instead of a field's value.
    #[serde(default)]
    pub text: Option<String>,
    /// Boolean or nonnegative insertion position tracking presence.
    #[serde(default)]
    pub presence: Option<String>,
    /// Show this field only when another text field of the record equals this text
    /// (for `Promise.allSettled` results, whose `status` distinguishes fulfilled from rejected).
    #[serde(default)]
    pub when: Option<(String, String)>,
}

/// A concrete class `util.inspect` shows: its name, own fields in order and the accessors
/// of its prototypes (name and kind: 1 getter, 2 setter, 3 both), nearest first.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InspectObjectClass {
    pub class: String,
    pub label: String,
    pub fields: Vec<InspectEntry>,
    /// For a class extending Date (src/date-subclasses.mjs): the field holding its Date.
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default)]
    pub accessors: Vec<(String, u8)>,
    /// An object standing for a class (a constructor value): shown as the class, `label`.
    #[serde(default)]
    pub text: bool,
    /// The class of an object literal, whose objects show as plain objects.
    #[serde(default)]
    pub literal: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct JsonField {
    pub field: String,
    pub v: JsonShape,
    /// The class member holding the field, for a record that is an object with identity.
    #[serde(default)]
    pub ir: Option<String>,
    /// An optional field that, unset, is an own property holding `undefined` when the record
    /// becomes a dynamic object (else it is missing). `JSON.stringify` skips it either way.
    #[serde(default)]
    pub present: bool,
    /// Optional insertion position for records created in multiple key orders.
    #[serde(default)]
    pub rank: Option<String>,
    /// Boolean or nonnegative insertion position tracking presence.
    #[serde(default)]
    pub presence: Option<String>,
}

/// A class. Every class of one hierarchy shares the handle type of its root (`class<Root>`);
/// each concrete (non-abstract) class is one variant of the root's object enum, holding the
/// fields of the whole chain from the root down.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Class {
    pub name: String,
    #[serde(default)]
    pub base: Option<String>,
    #[serde(rename = "abstract", default)]
    pub is_abstract: bool,
    /// The root of the `Error` hierarchy: its `name` and `message` fields describe a throw.
    #[serde(default)]
    pub error: bool,
    /// The built-in error type this abstract class below the `Error` root stands for
    /// (`TypeError`): its objects are instances of that type too.
    #[serde(default)]
    pub builtin: Option<String>,
    /// Its objects have members a dynamic value of a caught one does not give.
    #[serde(default)]
    pub members: bool,
    /// The fields this class declares (names are unique within the hierarchy).
    pub fields: Vec<Field>,
}

/// Where a field read, write or in-place change happens: a field of an object, or a static
/// class field (a module-level shared cell).
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Target {
    Field { object: Box<Expr>, field: String },
    Static { name: String },
}

/// An in-place change of a collection stored in an object field or a static field (a shared
/// collection handle keeps its collection in a field).
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mutation {
    /// A field assignment whose value is used by the enclosing expression.
    Assign,
    /// `array.push(value)`.
    Push,
    /// `map.set(key, value)`.
    Set,
    /// `set.add(value)`.
    Add,
    /// `collection.delete(key)`: whether the key was present.
    Delete,
    /// `collection.clear()`.
    Clear,
    /// `dict[key] = value`.
    DictSet,
    /// `delete dict[key]`, as a statement.
    DictDelete,
    /// `object.n++` (or `--`, prefix or postfix) of a number field as a value: the
    /// arguments are the literal change and whether the new value is the result.
    Increment,
    SetField,
    /// `typed[index] = value` of a typed array: converted to the element type; an index
    /// outside the array writes nothing.
    TypedSet,
    /// `array.push(values...)` as a value: the new length.
    PushLength,
    /// Spread arguments collected before changing the receiving array.
    PushSpread,
    UnshiftSpread,
    /// `array.pop()`: the last element, or `undefined` when empty.
    Pop,
    PopNullable,
    /// `array.shift()`: the first element, or `undefined` when empty.
    Shift,
    ShiftNullable,
    /// `array.unshift(values...)`: the new length.
    Unshift,
    /// `array.splice(start, deleteCount?, items...)` (the arguments are the start, whether a
    /// delete count is given, the delete count, then the items): the removed elements.
    Splice,
    /// Start, delete count and the evaluated array of insertion arguments.
    SpliceSpread,
    /// `array.fill(value, start, end)` (`start` and `end` as JavaScript defaults them).
    Fill,
    /// `array.copyWithin(target, start, end)` for ordinary and typed arrays.
    CopyWithin,
    /// `array[index] = value`: an index at the end appends; one beyond it, or one that is not
    /// an array index, panics (JavaScript would make a hole or a plain property). The front end
    /// emits only writes it shows stay inside or at the end (src/array-bounds.mjs).
    SetIndex,
    /// `array.length = n`: removes the elements from `n`; a greater length (holes) panics. The
    /// front end emits only lengths it shows do not grow the array.
    SetLength,
    /// `array[index] = value` of an array with holes (`Vec<Option<T>>`): a write past the end
    /// first fills the gap with holes. The front end emits only array indexes.
    HoleSet,
    /// `array.length = n` of an array with holes: truncates, or grows it with holes. The front
    /// end throws for a length that is not an array length first.
    HoleLength,
    /// `delete array[index]` of an array with holes: an index inside the array becomes a hole.
    HoleDelete,
    /// `typed.set(source, offset?)` of a typed array: the source is copied out first (it may
    /// be the same array), then written from the offset.
    TypedCopy,
    /// `typed.fill(value, start?, end?)` of a typed array.
    TypedFill,
    /// `crypto.getRandomValues(typed)` of a typed array held in a field or a shared handle: the
    /// argument is the crypto object.
    RandomFill,
    /// `sort`/`reverse` writing a reordered copy back: its elements replace the first
    /// positions, and elements a comparator appended beyond them stay (as V8 writes back).
    WriteBack,
}

/// A compiled regular expression literal (see src/regex.mjs and native/src/regex.rs).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct RegexProgram {
    /// `source` as V8 escapes it, in UTF-16 code units, and the flags in canonical order.
    pub source: Vec<u16>,
    pub flags: String,
    pub global: bool,
    pub sticky: bool,
    pub unicode: bool,
    pub multiline: bool,
    pub extra_word: bool,
    pub groups: usize,
    pub names: Vec<(String, usize)>,
    pub node: RegexNode,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum RegexNode {
    Set {
        ranges: Vec<(u32, u32)>,
    },
    Seq {
        items: Vec<RegexNode>,
    },
    Alt {
        items: Vec<RegexNode>,
    },
    Group {
        index: usize,
        body: Box<RegexNode>,
    },
    Repeat {
        min: u32,
        max: Option<u32>,
        greedy: bool,
        first: usize,
        count: usize,
        body: Box<RegexNode>,
    },
    Start,
    End,
    Wordb {
        negate: bool,
    },
    Look {
        ahead: bool,
        negate: bool,
        body: Box<RegexNode>,
    },
    /// A back reference; a name used by several groups (in different alternatives) refers to
    /// each of them: `index` and `others`.
    Backref {
        index: usize,
        #[serde(default)]
        others: Vec<usize>,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TextOp {
    Trim,
    TrimStart,
    TrimEnd,
    Upper,
    Lower,
    Substring,
    /// `substr(start, length)` (Annex B).
    Substr,
    PadStart,
    PadEnd,
    Repeat,
    LastIndexOf,
    Split,
    ParseInt,
    ParseFloat,
    /// `text[index]`: the code unit as a string, or `undefined`.
    Index,
    /// `text.at(index)`: the code unit at a relative index as a string, or `undefined`.
    At,
    /// `text.normalize(form)` for each normalization form.
    Nfc,
    Nfd,
    Nfkc,
    Nfkd,
    /// `text.normalize(form)` with a runtime form string.
    Normalize,
    /// `text.isWellFormed()`: whether `text` contains no lone surrogates.
    IsWellFormed,
    /// `text.toWellFormed()`: `text` with every lone surrogate replaced by U+FFFD.
    ToWellFormed,
    /// `RegExp.escape(text)`: ECMAScript 2025 pattern escaping.
    #[serde(rename = "regexpescape")]
    RegExpEscape,
    /// `text.replace(search, replacement)` with a runtime string search pattern.
    Replace,
    /// `text.replaceAll(search, replacement)` with a runtime string search pattern.
    ReplaceAll,
    /// `text.replace(search, fn)` with a runtime string search pattern.
    ReplaceWith,
    /// `text.replaceAll(search, fn)` with a runtime string search pattern.
    ReplaceAllWith,
    /// `Number(text)`: StringToNumber.
    ToNumber,
    /// The string's iteration (`for...of`, spread, `Array.from`): its code points, each a
    /// string; a lone surrogate is one element.
    CodePoints,
}

impl TextOp {
    /// One of the normalization forms of `normalize`.
    pub(crate) fn is_normalize(self) -> bool {
        matches!(
            self,
            Self::Nfc | Self::Nfd | Self::Nfkc | Self::Nfkd | Self::Normalize
        )
    }
}

/// Operations on a `T | null | undefined` value (`Option<Option<T>>`: `None` is
/// `undefined`, `Some(None)` is `null`).
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum NullishOp {
    /// A `T | undefined` optional as `T | null | undefined`.
    FromUndefined,
    /// `value === null`.
    IsNull,
    /// `value == null`: `null` or `undefined`.
    IsEmpty,
    /// The `T | undefined` that TypeScript narrowed a value to (`null` excluded).
    Flatten,
}

/// Operations on a primitive union (`number | string`, ...): a Rust enum with a variant per
/// member type.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum UnionOp {
    /// The length shared by strings, ordinary arrays and byte containers.
    Length,
    /// A member value (`type` is its member type's union) as the union `type`.
    Wrap,
    /// A module namespace value (its module's number) as the namespace member of the union
    /// `type` (a number would be its number member).
    WrapModule,
    /// The member value of type `type` that TypeScript narrowed the union to (or that a type
    /// assertion names); any other member panics.
    Get,
    /// Whether the union holds a value of the member type `type` (`typeof u === 'number'`).
    Is,
    /// ECMAScript ToString of the held value (`String(u)`, templates, concatenation).
    Text,
    /// ECMAScript ToBoolean of the held value.
    Truthy,
    /// ECMAScript ToNumber of the held value (of a union of `f64`, `bool` and `text`).
    Number,
}

/// Array methods that take a callback, lowered inline as loops.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CallbackOp {
    Map,
    /// `map` of a shared array its callback may change (`live`), whose result holds no holes: it
    /// stops the program where the callback made the array shorter than the index it is at.
    MapDense,
    FromIterator,
    DynMap,
    Filter,
    Some,
    Every,
    Find,
    FindNullable,
    FindIndex,
    FindLast,
    FindLastNullable,
    FindLastIndex,
    Reduce,
    ReduceRight,
    FlatMap,
    GroupByMap,
    GroupByDict,
    GroupByDictOpt,
}

/// An arrow function or function reference passed to an array method. `return` in its body
/// yields the callback's value for the current element.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Callback {
    /// The accumulator (reduce only), bound as a mutable owned local.
    #[serde(default)]
    pub accumulator: Option<String>,
    /// The element, bound as `for...of` binds it.
    #[serde(default)]
    pub element: Option<String>,
    /// The element's index, as a number.
    #[serde(default)]
    pub index: Option<String>,
    /// The second element in a sort comparator or the collection passed to its callback.
    #[serde(default)]
    pub other: Option<String>,
    /// A live find passes only elements the array still has, and stops the program where it
    /// would pass `undefined`.
    #[serde(default)]
    pub present: bool,
    #[serde(rename = "type")]
    pub result: Scalar,
    #[serde(deserialize_with = "crate::comments::statements")]
    pub body: Vec<Stmt>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
pub(crate) enum NonFinite {
    #[serde(rename = "nan")]
    Nan,
    #[serde(rename = "infinity")]
    Infinity,
    #[serde(rename = "-infinity")]
    NegativeInfinity,
}

/// Operations on dynamically typed values (`dyn`: `unknown`, `object`, `Record<string,
/// unknown>`, `JSON.parse` results; see native/src/dyn_value.rs). Arguments are `dyn` values
/// unless noted.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum DynOp {
    /// A static value as a `dyn` value; `null` says which empty value an optional's `None` is.
    Box,
    /// The static value (`type`) TypeScript proved a `dyn` value is; a value of another kind
    /// panics. `null`: an optional target's `None` is `null`.
    Unbox,
    /// A static value as the opaque `host<held>` a `never` parameter takes, and that value again
    /// (`type`, the same one: another panics).
    Hold,
    Release,
    /// `value instanceof` a `Date`, `Map`, `Set` (`name`) or a class hierarchy (`type`).
    IsHost,
    /// `undefined` and `null` as `dyn` values.
    Undefined,
    Null,
    /// `typeof value` (a string), and `typeof value === name` (a boolean).
    TypeOf,
    TypeIs,
    /// `Array.isArray(value)`.
    IsArray,
    /// `value == null`.
    IsNullish,
    /// ToBoolean.
    Truthy,
    /// `left === right`.
    Equals,
    /// `left == right`, including ToPrimitive on objects compared to primitives.
    LooseEquals,
    /// `value[key]` of a string key, and of a number key.
    Get,
    GetAt,
    /// `value[key] = item` (`[value, key, item]`).
    Set,
    SetAt,
    /// `delete value[key]`, `key in value`, `Object.hasOwn(value, key)` (`[value, key]`).
    Delete,
    Has,
    HasOwn,
    /// `Object.keys`, `Object.values`, `Object.entries` (`type`: the array of pair records).
    Keys,
    Values,
    Entries,
    /// `array.push(item)`.
    Push,
    /// `array.push(...items)` with all arguments evaluated before the first write.
    PushMany,
    /// `value.hasOwnProperty(key)`, `value.toString()`, and `value.constructor === name` (the
    /// name of a built-in constructor).
    HasOwnProperty,
    CallToString,
    ConstructorIs,
    /// `value.constructor.name` (a caught value's: Node.js's name of its built-in constructor).
    ConstructorName,
    /// `value[key]()` where the property is not a function (`[value, key]`, `name`: the
    /// callee as V8 prints it): the `TypeError` JavaScript throws.
    CallMissing,
    /// `value.name` about to be called (`[value, key]`), where the library has methods of that
    /// name too, which only a value of the program's own takes.
    Method,
    /// `value(...args)` (`[value, args]`, `name`: the callee as V8 prints it), calling the
    /// function of the program the value holds.
    Call,
    /// The receiver of a method call on an `any` value, tested for having the method (`name`:
    /// the method, then on a second line the callee as V8 prints it): an array, a string, a
    /// number, or an array or string.
    ExpectArray,
    /// `a + b`, `a < b` (`name`: the operator) and ToNumber of a dynamic value's arithmetic.
    Add,
    Compare,
    Numeric,
    ExpectText,
    ExpectNumber,
    ExpectSequence,
    /// The elements of a `dyn` array as an array of `dyn` values, for the array methods that
    /// read it.
    Snapshot,
    /// Array or string iteration for a spread, as an array of dynamic values.
    Iterate,
    /// The object an object pattern takes apart, not `undefined` or `null` (`name`: the first
    /// property it names and, on a second line, the source as V8 prints it, empty for an
    /// argument), and the elements an array pattern takes (`name`: the variable it reads).
    Destructure,
    Elements,
    /// What `sort` compares: the elements of an array, without its holes; and the array with
    /// them written back in order (`[array, items, length]`), its holes last.
    Present,
    Reorder,
    /// Array mutations. The variadic methods take an array of evaluated arguments.
    Pop,
    Shift,
    Unshift,
    Reverse,
    Fill,
    CopyWithin,
    Splice,
    /// Array methods of a `dyn` array: `[array, separator?]`, `[array, value, from?]`,
    /// `[array, start?, end?]`, `[array, index]`, `[array, ...items]`. A `dyn` `undefined`
    /// operand stands for an omitted argument.
    Join,
    IndexOf,
    LastIndexOf,
    Includes,
    Slice,
    At,
    Concat,
    Flat,
    /// `String(value)` and `Number(value)`.
    Text,
    Number,
    /// `Number.isFinite`, `Number.isInteger`, `Number.isSafeInteger`, `Number.isNaN`.
    IsFinite,
    IsInteger,
    IsSafeInteger,
    IsNan,
    /// An array literal of `dyn` items, holes and spreads.
    Array,
    /// An object literal: key/value pairs interleaved with spreads.
    Object,
    /// `Object.create(null)`: an empty object without a prototype.
    Bare,
    /// Literal entries only. A spread holds an array of dynamic elements or a dynamic object source.
    Hole,
    Spread,
    /// `JSON.parse(text)` of a string: throws its SyntaxError.
    Parse,
    /// `left ?? right`, `left || right`, `left && right`.
    Coalesce,
    Or,
    And,
    /// An optional `dyn` (an optional chain's result) with `None` as `undefined`.
    FromOptional,
    /// Whether a `for...of` over an array is done at an index (`[value, index]`), and the
    /// element there.
    Done,
    Item,
}

/// Symbol operations.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum SymbolOp {
    /// `Symbol(description)`: a new symbol with a description (a string).
    Described,
    /// `symbol.description`: the description, or `undefined`.
    Description,
    /// `symbol.toString()`, `String(symbol)`: `Symbol(description)`.
    Text,
    /// `Symbol.for(key)`: the registered symbol for the key, made on first use.
    For,
    /// A built-in symbol, identified by its standard description.
    WellKnown,
    /// `Symbol.keyFor(symbol)`: the key of a registered symbol, or `undefined`.
    KeyFor,
}

/// Operations of weak collections and references.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum WeakOp {
    /// Box an object handle or symbol without losing its identity.
    ToKey,
    /// The JavaScript type of an object-or-symbol key, possibly optional.
    KeyType,
    /// `new WeakMap()`, `new WeakSet()`.
    New,
    /// `new WeakSet(array)`, `new WeakMap(pairs)` of an array that is not a literal.
    NewFrom,
    /// `new WeakRef(target)`.
    NewRef,
    /// `new FinalizationRegistry(cleanup)`: the cleanup is an owned function value.
    NewRegistry,
    /// `map.get(key)`.
    Get,
    /// `map.has(key)`, `set.has(value)`.
    Has,
    /// `map.set(key, value)`, as a statement.
    Set,
    /// `set.add(value)`, as a statement.
    Add,
    /// `map.delete(key)`, `set.delete(value)`.
    Delete,
    /// `ref.deref()`.
    Deref,
    /// `registry.register(target, held, token?)`.
    Register,
    /// `registry.unregister(token)`.
    Unregister,
    /// What an array written at any index holds beside its elements, by its identity (see
    /// native/src/gap_extras.rs): sets, reads or removes a plain property, or lists their keys.
    GapPut,
    GapRead,
    GapDrop,
    GapKeys,
    /// Records an `undefined` element as stored, or as not, asks for one, or lists them.
    GapMark,
    GapUnmark,
    GapMarked,
    GapMarks,
    /// `structuredClone` of a value holding shared handles, with the extras of its arrays or not.
    GapClone,
    Clone,
    /// The same, where an object reached twice is copied twice.
    TreeClone,
}

/// The numeric fields in a resolved Gregorian Date format.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum DateField {
    Year,
    Month,
    Day,
    H11,
    H12,
    H23,
    H24,
    Minute,
    Second,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CyclicField {
    Year,
    Month,
    Day,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum DatePart {
    Literal {
        value: String,
    },
    Number {
        field: DateField,
        two: bool,
    },
    Fraction {
        digits: u8,
    },
    Month {
        names: Vec<String>,
    },
    Weekday {
        names: Box<[String; 7]>,
    },
    Era {
        names: [String; 2],
    },
    /// A Chinese or Dangi calendar field by its names: the year of the cycle (60 names), the
    /// month (12, then the 12 leap months) or the day (30).
    Cyclic {
        field: CyclicField,
        names: Vec<String>,
    },
    Period {
        names: [String; 2],
    },
    Flexible {
        names: Box<[[String; 4]; 24]>,
    },
    ZoneName {
        labels: Vec<String>,
        /// The label in effect from each instant (ms), up to `until`.
        starts: Vec<(i64, usize)>,
        /// The label of each offset (seconds) from `until` on.
        offsets: Vec<(i64, usize)>,
        until: i64,
    },
    Offset {
        labels: [String; 3],
        long: bool,
        punctuation: Option<Box<[[String; 3]; 2]>>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum DateZone {
    Local,
    Fixed {
        minutes: i16,
    },
    Named {
        id: String,
    },
    /// The zone the last argument numbers (`__tsr_host_localtime::in_intl_zone`).
    Runtime,
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum CalendarKind {
    #[default]
    Hybrid,
    IslamicCivil,
    IslamicTbla,
    IslamicUmalqura,
    IslamicAstronomical,
    Chinese,
    Dangi,
    Alexandrian,
    Indian,
    Persian,
    Hebrew,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DateCalendar {
    #[serde(default)]
    pub kind: CalendarKind,
    /// Inclusive local epoch day, year origin, reverse count and localized label.
    pub eras: Vec<(i32, i32, bool, String)>,
    pub negative: String,
    pub first: String,
    #[serde(default)]
    pub overflow: String,
    #[serde(default)]
    pub gematria: bool,
    /// The locale's first day of the week (1 for Sunday) and minimal days in the first week.
    #[serde(default)]
    pub week: [u8; 2],
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DateFormat {
    pub zone: DateZone,
    pub parts: Vec<DatePart>,
    pub digits: Option<[char; 10]>,
    pub calendar: Option<DateCalendar>,
    /// `formatToParts`: the type of each part.
    #[serde(default)]
    pub types: Vec<String>,
    /// `formatRange`: the formats a range's fields come from and the range's parts for each
    /// largest differing field.
    #[serde(default)]
    pub ranges: Option<DateRanges>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DateRanges {
    pub formats: Vec<DateRangeFormat>,
    pub templates: Vec<Vec<DateRangePart>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DateRangeFormat {
    pub parts: Vec<DatePart>,
    pub types: Vec<String>,
}

/// A part of a range: literal text, or a field of one of the formats; from the start (1), the
/// end (2) or both (0).
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum DateRangePart {
    Literal {
        value: String,
        source: u8,
    },
    Field {
        format: usize,
        part: usize,
        source: u8,
    },
}

/// `Date` operations; the local-time ones read the host time zone
/// (`native/src/host/localtime.rs`).
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum DateOp {
    /// `Date.now()`.
    Now,
    /// `Date.UTC(...)` of up to seven numbers.
    Utc,
    /// `Date.parse(text)`.
    Parse,
    /// `new Date()`.
    New,
    /// `new Date(number)`.
    NewTime,
    /// `new Date(date)`.
    NewCopy,
    NewCopyInitial,
    /// `new Date(text)`.
    NewParse,
    /// `getTime()` and `valueOf()`.
    GetTime,
    GetUtcFullYear,
    GetUtcMonth,
    GetUtcDate,
    GetUtcDay,
    GetUtcHours,
    GetUtcMinutes,
    GetUtcSeconds,
    GetUtcMilliseconds,
    SetTime,
    SetUtcFullYear,
    SetUtcMonth,
    SetUtcDate,
    SetUtcHours,
    SetUtcMinutes,
    SetUtcSeconds,
    SetUtcMilliseconds,
    ToIsoString,
    ToUtcString,
    ToJson,
    /// Receiver with a resolved time zone and format parts.
    ToLocaleString,
    ToLocaleDateString,
    ToLocaleTimeString,
    /// `Intl.DateTimeFormat.prototype.formatToParts` of a valid Date: its parts as strings.
    FormatToParts,
    /// `new Intl.DateTimeFormat(...)` held as a value: a formatter of the format's parts.
    NewFormatter,
    /// `Intl.DateTimeFormat.prototype.formatRange` of two valid Dates.
    FormatRange,
    /// `formatRangeToParts` of two valid Dates: their parts as strings.
    FormatRangeToParts,
    /// `new Date(year, month, ...)` in local time.
    NewLocal,
    GetYear,
    SetYear,
    GetFullYear,
    GetMonth,
    GetDate,
    GetDay,
    GetHours,
    GetMinutes,
    GetSeconds,
    GetMilliseconds,
    GetTimezoneOffset,
    SetFullYear,
    SetMonth,
    SetDate,
    SetHours,
    SetMinutes,
    SetSeconds,
    SetMilliseconds,
    ToDateString,
    ToTimeString,
    ToString,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum NumberFormat {
    Fixed,
    Exponential,
    Precision,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum NumberTest {
    Finite,
    Integer,
    Nan,
    SafeInteger,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum RegexOp {
    Test,
    Search,
    Replace,
    /// `replace` with a replacement function: the argument is its closure.
    ReplaceWith,
    Split,
    MatchGlobal,
    Exec,
    MatchAll,
}

/// Operations on `RegExp` values (see `Expr::RegExpCall`).
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum RegExpOp {
    /// `re.test(s)`.
    Test,
    /// `re.exec(s)`.
    Exec,
    /// `re.lastIndex`.
    LastIndex,
    /// `re.lastIndex = value`: the value.
    SetLastIndex,
    Source,
    Flags,
    Global,
    IgnoreCase,
    Multiline,
    DotAll,
    Unicode,
    UnicodeSets,
    Sticky,
    HasIndices,
    /// `re.toString()`.
    ToString,
    /// `s.match(re)`.
    Match,
    /// `s.matchAll(re)`, collected.
    MatchAll,
    /// `s.search(re)`.
    Search,
    /// `s.replace(re, replacement)`.
    Replace,
    /// `s.replaceAll(re, replacement)`.
    ReplaceAll,
    /// `s.replace(re, fn)`: the third operand is the replacement closure.
    ReplaceWith,
    /// `s.replaceAll(re, fn)`.
    ReplaceAllWith,
    /// `s.split(re, limit?)`.
    Split,
}

impl RegExpOp {
    /// Whether the operation throws for some operands (a TypeError for a regex that is not
    /// global).
    pub(crate) fn throws(self) -> bool {
        matches!(
            self,
            Self::MatchAll | Self::ReplaceAll | Self::ReplaceAllWith
        )
    }
}

pub(crate) use crate::types::Scalar;

/// A TypeScript object type lowered to a Rust struct. Records are values: reading one
/// copies it, so the compiler never lets JavaScript object identity become observable.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Record {
    pub name: String,
    pub fields: Vec<Field>,
    /// Of a union of object types a string tells apart: it is a Rust enum.
    #[serde(default)]
    pub variants: Option<Variants>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Variants {
    /// The field holding the string, or the boolean (`true` and `false` as the variants' values).
    pub tag: String,
    #[serde(default)]
    pub boolean: bool,
    pub members: Vec<Variant>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Variant {
    pub name: String,
    pub value: Vec<u16>,
    pub fields: Vec<String>,
    /// The fields of them it always has, which the record holds as optional ones.
    pub required: Vec<String>,
}

/// How `util.inspect` shows an object of a concrete class: its name and own fields in order.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InspectClass {
    pub class: String,
    pub label: String,
    /// Its `[Symbol.toStringTag]` (a getter returning a constant string).
    #[serde(default)]
    pub tag: Option<String>,
    pub fields: Vec<InspectField>,
}

/// An own field `util.inspect` shows: its property key and the IR field holding it.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InspectField {
    pub key: String,
    pub field: String,
    /// An optional field whose empty value is `null` (not `undefined`).
    #[serde(default)]
    pub null: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Field {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: Scalar,
    /// A synthetic class's insertion rank, updated under the field's lock.
    #[serde(default)]
    pub presence: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Item {
    Constant {
        name: String,
        #[serde(rename = "type")]
        ty: Scalar,
        exported: bool,
        value: Expr,
        /// The load assigns it (`value` is not used).
        #[serde(default)]
        deferred: bool,
    },
    Function {
        name: String,
        exported: bool,
        params: Vec<Parameter>,
        result: Scalar,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
    },
    /// A static class field: a lazily initialized, shared cell.
    Static {
        name: String,
        #[serde(rename = "type")]
        ty: Scalar,
        exported: bool,
        value: Expr,
        #[serde(default)]
        deferred: bool,
    },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DictEntry {
    pub key: Vec<u16>,
    pub value: Expr,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MapEntry {
    pub key: Expr,
    pub value: Expr,
}

/// A change to an owned (or `&mut` parameter) `Map` or `Set`.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum MapChange {
    /// `map.set(key, value)`, as a statement.
    Set,
    /// `set.add(value)`, as a statement.
    Add,
    /// `collection.delete(key)`: whether the key was present.
    Delete,
    /// `collection.clear()`, as a statement.
    Clear,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Parameter {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: Scalar,
    /// An externally supplied callback that reports a throw and cannot return a value.
    #[serde(default)]
    pub external_failure: bool,
    /// A JavaScript default: the parameter is optional to callers, and `undefined` (None)
    /// takes this value before the body runs.
    #[serde(default)]
    pub default: Option<Expr>,
    /// The function changes this array or dictionary in place: it is passed as `&mut`.
    #[serde(default)]
    pub mutable: bool,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Expr {
    Literal {
        #[serde(rename = "type")]
        ty: Scalar,
        value: String,
    },
    Variable {
        name: String,
    },
    /// The JavaScript globals `NaN` and `Infinity`, and `-Infinity` (module constants).
    NonFinite {
        value: NonFinite,
    },
    Group {
        value: Box<Expr>,
    },
    Unary {
        op: Unary,
        value: Box<Expr>,
    },
    Binary {
        op: Binary,
        left: Box<Expr>,
        right: Box<Expr>,
    },
    Conditional {
        test: Box<Expr>,
        yes: Box<Expr>,
        no: Box<Expr>,
    },
    Call {
        name: String,
        args: Vec<Expr>,
    },
    Math {
        name: Math,
        value: Box<Expr>,
    },
    TextLiteral {
        units: Vec<u16>,
    },
    TextLength {
        input: Box<Expr>,
    },
    TextCharCodeAt {
        input: Box<Expr>,
        args: Vec<Expr>,
    },
    TextCharAt {
        input: Box<Expr>,
        args: Vec<Expr>,
    },
    /// `text.codePointAt(i)`: the code point at a code unit index, undefined out of range.
    TextCodePointAt {
        input: Box<Expr>,
        args: Vec<Expr>,
    },
    TextSlice {
        input: Box<Expr>,
        args: Vec<Expr>,
    },
    TextSearch {
        op: TextSearch,
        input: Box<Expr>,
        needle: Box<Expr>,
        position: Option<Box<Expr>>,
    },
    TextRejoin {
        input: Box<Expr>,
        separator: Box<Expr>,
        replacement: Option<Box<Expr>>,
    },
    /// `String.fromCharCode(...)`, or `String.fromCodePoint(...)` when `points` (a RangeError
    /// panic for a value that is not an integer code point).
    TextFromCodes {
        args: Vec<Expr>,
        #[serde(default)]
        points: bool,
    },
    /// `String.fromCharCode(...codes)` (or `fromCodePoint`, when `points`) of an array of
    /// numbers or a typed array.
    TextFromList {
        input: Box<Expr>,
        #[serde(default)]
        points: bool,
    },
    /// ECMAScript ToString of a number (`String(n)`, template substitutions, `'' + n`).
    NumberText {
        value: Box<Expr>,
    },
    TextConcat {
        left: Box<Expr>,
        right: Box<Expr>,
    },
    DecodeText {
        encoding: Encoding,
        keep_bom: bool,
        #[serde(default)]
        fatal: bool,
        input: Box<Expr>,
    },
    DataView {
        input: Box<Expr>,
    },
    DataViewRead {
        input: Box<Expr>,
        index: Box<Expr>,
        little: Box<Expr>,
        width: usize,
        signed: bool,
        #[serde(default)]
        bigint: bool,
        /// `getFloat32` / `getFloat64`.
        #[serde(default)]
        float: bool,
    },
    ByteSubarray {
        input: Box<Expr>,
        args: Vec<Expr>,
    },
    /// `o.subarray(a, b)` of the owned typed array local `name` held by a `let` that writes
    /// through it: a mutable window borrowing `o` (the compiler proves `o` unused while the
    /// window lives). Only a `let` initializer.
    TypedWindow {
        name: String,
        args: Vec<Expr>,
        /// A view that shares `o` while `o` stays in use: each use of the local borrows the
        /// window of `o` afresh (its bounds are fixed when the view is made), so writes through
        /// either show through the other, as in JavaScript.
        #[serde(default)]
        live: bool,
    },
    /// The bytes a `DataView` with an offset (and length) covers within a Uint8Array's
    /// bytes; `whole` when they are the whole buffer (owned bytes), so a window outside them
    /// is JavaScript's RangeError.
    ByteWindow {
        input: Box<Expr>,
        offset: Box<Expr>,
        #[serde(default)]
        length: Option<Box<Expr>>,
        #[serde(default)]
        whole: bool,
    },
    ByteLength {
        input: Box<Expr>,
    },
    ByteAt {
        input: Box<Expr>,
        index: Box<Expr>,
        #[serde(default)]
        relative: bool,
    },
    ByteFallback {
        left: Box<Expr>,
        right: Box<Expr>,
    },
    ByteCompare {
        op: Binary,
        left: Box<Expr>,
        right: Box<Expr>,
    },
    Extremum {
        op: Extremum,
        args: Vec<Expr>,
    },
    /// `Math.atan2(y, x)` and `Math.hypot(...values)`, computed as V8 does.
    MathCall {
        name: MathCall,
        args: Vec<Expr>,
    },
    /// `left || right` (or `left && right` when `and`) of two numbers or two strings, as a
    /// value: the left side when it is truthy (falsy for `&&`), else the right side.
    Choose {
        and: bool,
        left: Box<Expr>,
        right: Box<Expr>,
    },
    /// `new Map(pairs)` of an array of `[key, value]` tuples (records `_0`/`_1`, or arrays
    /// of two elements of one type).
    MapFromPairs {
        #[serde(rename = "type")]
        ty: Scalar,
        input: Box<Expr>,
    },
    /// `Object.fromEntries(pairs)` of an array of `[key, value]` tuples.
    DictFromPairs {
        #[serde(rename = "type")]
        ty: Scalar,
        input: Box<Expr>,
    },
    /// `left ** right` and `Math.pow(left, right)`: IEEE `pow` with ECMAScript's NaN cases.
    Pow {
        left: Box<Expr>,
        right: Box<Expr>,
    },
    /// `Object.is(left, right)` of numbers: SameValue (NaN is itself, +0 is not -0).
    SameValue {
        left: Box<Expr>,
        right: Box<Expr>,
    },
    /// ECMAScript ToBoolean of a number, string or optional byte, used only where the
    /// source tests the value as a condition.
    Truthy {
        value: Box<Expr>,
    },
    /// A fresh array. Its element type comes from the checked TypeScript type, so `[]` is typed.
    ArrayLiteral {
        #[serde(rename = "type")]
        ty: Scalar,
        items: Vec<Expr>,
    },
    ArrayLength {
        input: Box<Expr>,
    },
    /// `items[index]`: `undefined` (None) unless the index is an integer within bounds.
    ArrayAt {
        input: Box<Expr>,
        index: Box<Expr>,
        #[serde(default)]
        nullable: bool,
        /// `items.at(index)`: an integer index (truncated, NaN is 0), negative from the end.
        #[serde(default)]
        relative: bool,
    },
    /// `value === undefined` (or `!==` when `negate`).
    IsUndefined {
        value: Box<Expr>,
        negate: bool,
    },
    /// The defined value of an optional that TypeScript narrowed, or a non-null assertion.
    Unwrap {
        value: Box<Expr>,
    },
    /// The defined value of an optional, else a throw of the given error (`x!.f`
    /// inside a `try` block with a `catch` clause: JavaScript's TypeError reading `f`).
    Expect {
        value: Box<Expr>,
        error: Box<Expr>,
    },
    /// Where the program stops with `message` instead of giving a value of `type`: an assertion
    /// (`x as Line`) of an object of another member of its union.
    Stopped {
        #[serde(rename = "type")]
        ty: Scalar,
        message: String,
    },
    /// `undefined` where an optional of `type` is expected; `annotated` names the type in
    /// the Rust code, for a value whose use does not fix it.
    Undefined {
        #[serde(rename = "type")]
        ty: Scalar,
        #[serde(default)]
        annotated: bool,
    },
    /// A defined value flowing into an optional.
    Some {
        value: Box<Expr>,
    },
    /// An operation on a `T | null | undefined` value.
    Nullish {
        op: NullishOp,
        value: Box<Expr>,
    },
    /// An operation on a primitive union; `type` is the union for `wrap`, the member for `get`
    /// and `is`, and unused (`text` / `bool`) for `text` and `truthy`.
    Union {
        op: UnionOp,
        value: Box<Expr>,
        /// A member type (`module` is the namespace member) or, to wrap, the union.
        #[serde(rename = "type", deserialize_with = "union_member")]
        ty: Scalar,
    },
    /// An object literal of a record type: every field, in declaration order.
    RecordLiteral {
        #[serde(rename = "type")]
        ty: Scalar,
        fields: Vec<Expr>,
    },
    /// A new `RegExp` object for one of the module's static programs (a literal).
    RegExpLiteral {
        regex: usize,
    },
    /// `new RegExp(pattern, flags)`: a string pattern is compiled at run time (a SyntaxError
    /// when invalid, unless `checked`: Node accepted it at compile time); a `RegExp` pattern
    /// is copied, or compiled again with the new flags.
    RegExpNew {
        pattern: Box<Expr>,
        #[serde(default)]
        flags: Option<Box<Expr>>,
        #[serde(default)]
        checked: bool,
    },
    /// An operation on a `RegExp` value; the operands in JavaScript's order of evaluation
    /// (`re.test(s)`: the regex, then the string; `s.replace(re, r)`: the string first).
    RegExpCall {
        op: RegExpOp,
        args: Vec<Expr>,
    },
    /// A regular expression operation on a string: `regex` indexes the module's programs.
    RegexCall {
        op: RegexOp,
        regex: usize,
        input: Box<Expr>,
        #[serde(default)]
        args: Vec<Expr>,
    },
    /// A string method or global string function; arguments as the method takes them.
    TextOp {
        op: TextOp,
        input: Box<Expr>,
        #[serde(default)]
        args: Vec<Expr>,
    },
    /// `value.toString(radix)` for a literal radix other than 10.
    NumberRadix {
        value: Box<Expr>,
        radix: u32,
    },
    /// `value.toString(radix)` for a radix computed at run time (10 is the decimal form).
    NumberRadixValue {
        value: Box<Expr>,
        radix: Box<Expr>,
    },
    /// `value.toFixed(digits)`, `toExponential(digits)`, `toPrecision(digits)`; `digits` is
    /// absent when the argument is omitted.
    NumberFormat {
        op: NumberFormat,
        value: Box<Expr>,
        #[serde(default)]
        digits: Option<Box<Expr>>,
    },
    /// A console or `util.inspect` argument that is an object: the value shown as `shape`
    /// says (only as an argument of the console host operations).
    Inspect {
        value: Box<Expr>,
        shape: InspectShape,
    },
    /// `JSON.stringify(value, undefined, space?)` of a value written as `shape` says.
    JsonStringify {
        value: Box<Expr>,
        shape: JsonShape,
        #[serde(default)]
        space: Option<Box<Expr>>,
        /// The space is a string (else a number).
        #[serde(default)]
        spacetext: bool,
        /// A `dyn` value that may be `undefined`: the result is an optional string.
        #[serde(default)]
        optional: bool,
        /// The value holds a dynamic value, which can throw (a circular structure, a
        /// replacer): the result is fallible.
        #[serde(default)]
        dynamic: bool,
        /// A replacer closure (`fn<dyn;dyn;text;dyn>`) taking the holder, key and value.
        #[serde(default)]
        replacer: Option<Box<Expr>>,
        /// An array replacer (a `dyn` array of property names) of a dynamic value.
        #[serde(default)]
        keys: Option<Box<Expr>>,
    },
    /// `Number.isFinite`, `Number.isInteger`, `Number.isNaN`, `Number.isSafeInteger`.
    NumberTest {
        op: NumberTest,
        value: Box<Expr>,
    },
    /// `i++`, `i--`, `++i`, `--i` used as a value, on a mutable number local.
    Increment {
        name: String,
        delta: f64,
        prefix: bool,
    },
    /// `name = value` used as a value: the assigned value (a copy of a collection, read in
    /// place). With `cell`, the local is a cell shared with closures.
    AssignValue {
        name: String,
        value: Box<Expr>,
        #[serde(default)]
        cell: bool,
    },
    /// `items.slice(start, end)`: a fresh array.
    ArraySlice {
        input: Box<Expr>,
        start: Box<Expr>,
        end: Option<Box<Expr>>,
    },
    /// `items.flat()` (one level): flattens `Vec<Vec<T>>` into `Vec<T>`.
    ArrayFlat {
        input: Box<Expr>,
    },
    /// `items.join(separator)` on a string or number array.
    ArrayJoin {
        input: Box<Expr>,
        separator: Box<Expr>,
    },
    /// `match[index]`: a capture, `undefined` when it did not take part.
    MatchGet {
        input: Box<Expr>,
        index: usize,
    },
    /// The strings of a global `match` (an array, or an optional one) as a match.
    MatchList {
        input: Box<Expr>,
        #[serde(default)]
        optional: bool,
    },
    /// The captures of a regex `match` as a string (or optional string) array.
    MatchArray {
        input: Box<Expr>,
        #[serde(default)]
        optional: bool,
    },
    /// `match[index]` for a computed index.
    MatchAt {
        input: Box<Expr>,
        index: Box<Expr>,
    },
    /// `match.groups` as a dictionary (`undefined` without named groups).
    MatchGroups {
        input: Box<Expr>,
    },
    /// `match.indices[index]` (with `index`), `match.indices.groups.name` (with `name`) or
    /// `match.indices.length` (neither). `match.indices` is `undefined` without the `d`
    /// flag: `optional` reads it with `?.` (giving `undefined`), otherwise it is asserted.
    MatchRange {
        input: Box<Expr>,
        #[serde(default)]
        index: Option<Box<Expr>>,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        optional: bool,
    },
    /// `match.index`; `optional` for the `index` of a `RegExpMatchArray`, which is
    /// `undefined` for the list of a global match.
    MatchIndex {
        input: Box<Expr>,
        #[serde(default)]
        optional: bool,
    },
    /// `match.length`.
    MatchLength {
        input: Box<Expr>,
    },
    /// `match.groups.name`.
    MatchGroup {
        input: Box<Expr>,
        name: String,
    },
    /// An object literal used as a string-keyed dictionary.
    DictLiteral {
        #[serde(rename = "type")]
        ty: Scalar,
        entries: Vec<DictEntry>,
        /// `Object.create(null)`.
        #[serde(default)]
        bare: bool,
    },
    /// Ordered parts of a dictionary spread literal (`{ a: 1, ...other }`).
    DictMerge {
        #[serde(rename = "type")]
        ty: Scalar,
        parts: Vec<Expr>,
    },
    /// `dict[key]` / `dict.key`: the value, or `undefined` (None) for a missing key.
    DictGet {
        input: Box<Expr>,
        key: Box<Expr>,
        #[serde(default)]
        nullable: bool,
    },
    /// `Object.keys(dict)`.
    DictKeys {
        input: Box<Expr>,
    },
    /// `Object.values(dict)`.
    DictValues {
        input: Box<Expr>,
    },
    /// `Object.entries(dict)`: `type` is the array of `[key, value]` tuple records.
    DictEntries {
        input: Box<Expr>,
        #[serde(rename = "type")]
        ty: Scalar,
    },
    /// `new Map()` or `new Map([[key, value], ...])`: later duplicates replace in place.
    MapLiteral {
        #[serde(rename = "type")]
        ty: Scalar,
        entries: Vec<MapEntry>,
    },
    /// `new Set()` or `new Set(values)`, where `values` is an array.
    SetFrom {
        #[serde(rename = "type")]
        ty: Scalar,
        #[serde(default)]
        input: Option<Box<Expr>>,
    },
    /// Ordered snapshots of symbol properties in a record spread.
    MapMerge {
        #[serde(rename = "type")]
        ty: Scalar,
        parts: Vec<Expr>,
    },
    /// `new Map(map)` / `new Set(set)`: a copy.
    MapCopy {
        input: Box<Expr>,
    },
    /// `map.get(key)`: the value, or `undefined` (None) for a missing key.
    MapGet {
        input: Box<Expr>,
        key: Box<Expr>,
        #[serde(default)]
        nullable: bool,
    },
    /// `map.has(key)` / `set.has(value)`.
    MapHas {
        input: Box<Expr>,
        key: Box<Expr>,
    },
    /// ES2025 Set operations (`union`, `intersection`, `difference`, `symmetricDifference`,
    /// `isSubsetOf`, `isSupersetOf`, `isDisjointFrom`).
    SetOp {
        op: String,
        input: Box<Expr>,
        other: Box<Expr>,
    },
    /// `map.size` / `set.size`.
    MapSize {
        input: Box<Expr>,
    },
    /// `[...map.keys()]` or `[...set]`: a fresh array.
    MapKeys {
        input: Box<Expr>,
    },
    /// `[...map.values()]`: a fresh array.
    MapValues {
        input: Box<Expr>,
    },
    /// A call of a function that never returns, used where a value of type `type` (or, as a
    /// statement, nothing) is expected: Rust's `match call {}` of the `Infallible` result.
    Diverge {
        value: Box<Expr>,
        #[serde(rename = "type")]
        ty: Scalar,
    },
    /// `items.includes(x)` (SameValueZero), `items.indexOf(x)` or `items.lastIndexOf(x)`
    /// (strict equality) over an array of numbers, strings or booleans.
    ArraySearch {
        op: String,
        input: Box<Expr>,
        needle: Box<Expr>,
        #[serde(default)]
        start: Option<Box<Expr>>,
    },
    /// `[...bytes]` or `Array.from(bytes)` of a typed array: a fresh number array.
    TypedToArray {
        input: Box<Expr>,
    },
    /// A change to the local (or changing parameter) `name`.
    MapChange {
        op: MapChange,
        name: String,
        #[serde(default)]
        args: Vec<Expr>,
    },
    /// `[a, ...b, c]`: the parts (each an array) concatenated into a fresh array.
    ArrayConcat {
        #[serde(rename = "type")]
        ty: Scalar,
        parts: Vec<Expr>,
        /// Stable insertion ranks for enumeration of mutable records.
        #[serde(default)]
        order: Vec<Expr>,
    },
    /// `input?.rest`: when `input` is defined, `then` with `name` bound to its value.
    OptionalChain {
        input: Box<Expr>,
        name: String,
        then: Box<Expr>,
    },
    /// `then` with `value`, evaluated once, bound to the local `name`; `effects` run in order
    /// before `then` (`xs.sort()` as a value changes the array a handle holds, then is it).
    Bind {
        name: String,
        value: Box<Expr>,
        #[serde(default)]
        effects: Vec<Expr>,
        then: Box<Expr>,
    },
    /// The missing value of `return;` in a function returning nothing.
    Void,
    /// `Symbol()`: a new symbol, unequal to every other.
    SymbolNew,
    /// A symbol operation (see `SymbolOp`).
    SymbolCall {
        op: SymbolOp,
        args: Vec<Expr>,
    },
    /// A `Date` operation (see `DateOp`); a method's receiver is the first argument.
    DateCall {
        op: DateOp,
        args: Vec<Expr>,
        #[serde(default)]
        format: Option<Box<DateFormat>>,
    },
    /// An operation on dynamically typed values (see `DynOp`).
    Dyn {
        op: DynOp,
        #[serde(default)]
        args: Vec<Expr>,
        #[serde(default)]
        null: bool,
        #[serde(default, rename = "type")]
        ty: Option<Scalar>,
        #[serde(default)]
        name: Option<String>,
        /// `box` of a record: the record's fields in property order (as `JSON.stringify`
        /// writes them).
        #[serde(default)]
        shape: Option<JsonShape>,
        /// `unbox` of objects of a class hierarchy: the classes one of them may be of.
        #[serde(default)]
        classes: Vec<String>,
    },
    /// A `WeakMap`, `WeakSet`, `WeakRef` or `FinalizationRegistry` operation (see `WeakOp`); a
    /// method's receiver is the first argument, and a constructor names the type it makes.
    WeakCall {
        op: WeakOp,
        args: Vec<Expr>,
        /// An insertion or reference construction that can reject a registered symbol.
        #[serde(default)]
        symbolcheck: bool,
        #[serde(rename = "type", default)]
        ty: Option<Scalar>,
        /// The classes that stand for plain arrays and objects (`Clone`).
        #[serde(default)]
        classes: Vec<String>,
    },
    /// `items.map(callback)` and the other callback methods; `initial` is reduce's start value.
    ArrayCallback {
        op: CallbackOp,
        input: Box<Expr>,
        callback: Box<Callback>,
        #[serde(default)]
        initial: Option<Box<Expr>>,
        /// `input` is the array of a shared handle the callback may change: the length is
        /// read once and each element when its turn comes, skipping indices past the end.
        #[serde(default)]
        live: bool,
        /// The shared handle each group of `groupBy` is in.
        #[serde(default)]
        group: Option<Scalar>,
    },
    /// `items.sort(compare?)` (or `items.reverse()` when `reverse`) of an array the
    /// expression owns: a stable sort, returning it.
    ArraySort {
        input: Box<Expr>,
        #[serde(default)]
        callback: Option<Box<Callback>>,
        #[serde(default)]
        reverse: bool,
        /// Every optional element is defined (the elements of an array with holes, without
        /// them): the comparator sees each one.
        #[serde(default)]
        defined: bool,
        /// The elements of a typed array: V8 merge-sorts them, calling the comparator in
        /// another order than for an Array.
        #[serde(default)]
        typed: bool,
    },
    /// The arguments of `items.push(...)` are collected before inserting them.
    ArrayPush {
        name: String,
        items: Box<Expr>,
    },
    /// `items.pop()` on an owned local or a parameter the function changes.
    ArrayPop {
        name: String,
        #[serde(default)]
        nullable: bool,
    },
    /// `items.splice(start?, count?, ...items)` on an owned local or a parameter the function
    /// changes: the removed elements.
    ArraySplice {
        name: String,
        #[serde(default)]
        start: Option<Box<Expr>>,
        #[serde(default)]
        count: Option<Box<Expr>>,
        #[serde(default)]
        items: Vec<Expr>,
        #[serde(default)]
        spread: Option<Box<Expr>>,
    },
    /// `items.toSpliced(start?, deleteCount?, ...items)`: returns a modified copy.
    ArrayToSpliced {
        input: Box<Expr>,
        #[serde(default)]
        start: Option<Box<Expr>>,
        #[serde(default)]
        count: Option<Box<Expr>>,
        #[serde(default)]
        items: Vec<Expr>,
        #[serde(default)]
        spread: Option<Box<Expr>>,
    },
    /// `items.with(index, value)`: returns a copy with the element at relative `index` replaced.
    ArrayWith {
        input: Box<Expr>,
        index: Box<Expr>,
        value: Box<Expr>,
    },
    /// `typed.toReversed()` / `typed.toSorted()`: returns a reversed or sorted copy of a typed array.
    TypedReorderCopy {
        input: Box<Expr>,
        #[serde(default)]
        sort: bool,
    },
    /// `Object.hasOwn(dict, key)`, or `key in dict` (`inherited`: Object.prototype names too).
    DictHas {
        input: Box<Expr>,
        key: Box<Expr>,
        inherited: bool,
    },
    /// A copy of a borrowed array or dictionary parameter (callers pass fresh values).
    Copy {
        name: String,
    },
    /// The last use of an owned local array, moved into a value such as a record field.
    Move {
        name: String,
    },
    /// A field moved out of an owned record local that nothing reads again (the hidden
    /// temporary of `const { value } = await reader.read()`), so the value is not shared.
    MoveField {
        name: String,
        field: String,
    },
    /// An owned local's value, leaving it empty (`structuredClone(x, { transfer: [x.buffer] })`
    /// detaches `x`, which then reads as an empty typed array).
    Take {
        name: String,
    },
    /// `input.name` on a record.
    Field {
        input: Box<Expr>,
        name: String,
    },
    /// An arrow or function expression of the function type `type`: passed as an argument, bound
    /// to a local, or (when it captures nothing) stored in a value as a Rust `fn` pointer.
    Closure {
        #[serde(rename = "type")]
        ty: Scalar,
        params: Vec<ClosureParam>,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
    },
    /// A module function used as a value.
    FnRef {
        name: String,
    },
    /// A call of a function value: a function-typed parameter or local, or a function read out
    /// of module data.
    Invoke {
        callee: Box<Expr>,
        args: Vec<Expr>,
    },
    /// A new object of the concrete class `class`: its fields' values, root fields first.
    ObjNew {
        class: String,
        fields: Vec<Expr>,
    },
    /// A read of an object field or a static field (a copy of its value; handles are shared).
    Load {
        target: Target,
    },
    /// `value instanceof class`.
    InstanceOf {
        value: Box<Expr>,
        class: String,
        /// The only other class the object may be of: one of neither stops the program.
        #[serde(default)]
        or: Option<String>,
    },
    /// An in-place change of a collection held in a field.
    Mutate {
        target: Target,
        op: Mutation,
        #[serde(default)]
        args: Vec<Expr>,
    },
    /// `error.message`, `error.name` or `String(error)` of the catch binding `name`.
    Caught {
        name: String,
        part: CaughtPart,
    },
    ErrorPart {
        value: Box<Expr>,
        part: CaughtPart,
    },
    /// `error.name = value` or `error.message = value` of an Error.
    ErrorSet {
        error: Box<Expr>,
        field: String,
        value: Box<Expr>,
    },
    /// `error instanceof X` of the catch binding `name`: a class extending `Error`, or a
    /// built-in error constructor other than `Error` itself.
    CaughtIs {
        name: String,
        #[serde(default)]
        class: Option<String>,
        #[serde(default)]
        builtin: Option<String>,
    },
    /// The catch binding `name`, which TypeScript narrowed (with `instanceof`) to an object of
    /// a class extending `Error`.
    CaughtObject {
        name: String,
        #[serde(rename = "type")]
        ty: Scalar,
    },
    /// `new Array(length).fill(value)` of a primitive value.
    ArrayFill {
        #[serde(rename = "type")]
        ty: Scalar,
        length: Box<Expr>,
        value: Box<Expr>,
    },
    /// The indexes `0..length` of `Array.from({ length })`, as numbers.
    ArrayRange {
        length: Box<Expr>,
    },
    /// `new Uint32Array(bytes.buffer, bytes.byteOffset, count)`: read-only 32-bit words from bytes.
    BytesWords {
        input: Box<Expr>,
        count: Box<Expr>,
    },
    /// `new Uint8Array(length)`, or a typed array converted from an array or another typed
    /// array (`new Uint32Array(values)`).
    TypedNew {
        #[serde(rename = "type")]
        ty: Scalar,
        #[serde(default)]
        length: Option<Box<Expr>>,
        #[serde(default)]
        source: Option<Box<Expr>>,
        /// `new ArrayBuffer(length)`: the bytes of a buffer (its RangeError differs).
        #[serde(default)]
        buffer: bool,
        /// `new T(length).fill(value)`: every element set to the value, converted to the
        /// element type, after the array is made.
        #[serde(default)]
        fill: Option<Box<Expr>>,
    },
    /// A typed array index read: a number, or `undefined` outside the array.
    TypedAt {
        input: Box<Expr>,
        index: Box<Expr>,
        /// A floating-point typed array: its elements are not integers of a range.
        #[serde(default)]
        float: bool,
    },
    /// The bytes of an owned `Uint8Array` (or a `DataView`'s buffer) as a borrowed view.
    ByteView {
        input: Box<Expr>,
    },
    /// An owned `Uint8Array` returned as the `DataView` over its whole buffer.
    BufferView {
        input: Box<Expr>,
    },
    /// `new TextEncoder().encode(text)`: UTF-8, lone surrogates as U+FFFD.
    TextEncode {
        input: Box<Expr>,
    },
    /// `BigInt(number)`: a RangeError (panic) unless the number is an integer.
    BigIntFrom {
        value: Box<Expr>,
    },
    /// `Number(bigint)`, rounded to the nearest number.
    BigIntNumber {
        value: Box<Expr>,
    },
    /// A `bigint` operation of the embedded runtime (`native/src/bigint.rs`) that can throw
    /// a RangeError or SyntaxError: `toString(radix)`, `asUintN`/`asIntN`, `/`, `%`, `**`,
    /// shifts and `BigInt` of a number or string.
    BigIntCall {
        op: BigIntOp,
        args: Vec<Expr>,
    },
    // Promises and async functions (see native/src/emitter/promises.rs).
    /// An async function's body: runs at once up to its first `await`; a `promise<result>`.
    /// With `adopt`, its returns are promises (a value is a `PromiseValue`); with `owns`, it is
    /// a whole function's body and takes over the function's parameters.
    Async {
        result: Scalar,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
        #[serde(default)]
        adopt: bool,
        #[serde(default)]
        owns: bool,
    },
    /// `await value`: a promise's value, or the value itself one job later. `fresh` when the
    /// promise has no other consumer, so its value is not shared.
    Await {
        value: Box<Expr>,
        #[serde(default)]
        fresh: bool,
    },
    /// A value where a promise to adopt may also be returned: resolves at once.
    PromiseValue {
        value: Box<Expr>,
    },
    /// What a function returning a value or a promise of it returned, held as a promise: whether
    /// that was the value itself (see `PromiseValue`), or with `take`, the value.
    PromiseDirect {
        value: Box<Expr>,
        #[serde(default)]
        take: bool,
    },
    /// `import(specifier)` of the program's module `module`: a promise of `value` (an export the
    /// program reads, or nothing), settled with Node.js 24's timing (see `__tsr_async::import`).
    DynamicImport {
        module: usize,
        /// The modules it loads that an `import()` of their own may load too.
        #[serde(default)]
        graph: Vec<usize>,
        loaded: bool,
        height: usize,
        /// The modules whose code runs when this loads them, in order, and the functions running it.
        #[serde(default)]
        runs: Vec<ImportRun>,
        #[serde(default)]
        value: Option<Box<Expr>>,
    },
    /// `import(specifier)` of a relative path that names no file: a promise of `type` that
    /// rejects with Node's `ERR_MODULE_NOT_FOUND` error (`message`, `url`) with its timing.
    ImportMissing {
        #[serde(rename = "type")]
        ty: Scalar,
        message: String,
        url: String,
    },
    /// The shared resolving functions of a Promise.withResolvers capability.
    ResolverOf {
        value: Box<Expr>,
    },
    /// `Promise.resolve(value)`.
    PromiseOf {
        value: Box<Expr>,
    },
    /// `Promise.reject(error)`.
    PromiseReject {
        #[serde(rename = "type")]
        ty: Scalar,
        error: Box<Expr>,
    },
    /// `new Error(message)` (or another built-in error) as a value.
    NewError {
        name: String,
        message: Box<Expr>,
        #[serde(default)]
        dom_name: Option<Box<Expr>>,
        #[serde(default)]
        cause: Option<Box<Expr>>,
        #[serde(default)]
        errors: Option<Box<Expr>>,
        /// No message was given, so the error has no own `message` property.
        #[serde(default)]
        omitted: bool,
    },
    /// A catch binding (or a rejection callback's parameter) as an error value.
    CaughtError {
        name: String,
    },
    /// An instance of a class extending `Error` as an error value, or a thrown object of another
    /// class (with how an uncaught error prints it) or function (with its printed label).
    ErrorObject {
        value: Box<Expr>,
        #[serde(default)]
        inspect: Option<Vec<InspectClass>>,
        #[serde(default)]
        label: Option<String>,
    },
    /// A primitive rejection reason. A void value is undefined, or null with `null`.
    PrimitiveReason {
        value: Box<Expr>,
        #[serde(default)]
        null: bool,
    },
    /// `new Promise((resolve, reject) => { body })`: the body runs at once.
    PromiseNew {
        #[serde(rename = "type")]
        ty: Scalar,
        #[serde(default)]
        thenable: Option<bool>,
        /// The first let evaluates a then getter before the invocation job.
        #[serde(default)]
        getter: bool,
        /// The receiver, converted to the result type when then is absent.
        #[serde(default)]
        plain: Option<Box<Expr>>,
        #[serde(default)]
        resolve: Option<String>,
        #[serde(default)]
        reject: Option<String>,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
    },
    /// `resolve(value)` or `reject(error)` of a `PromiseNew`'s resolving functions.
    Settle {
        name: String,
        reject: bool,
        #[serde(default)]
        value: Option<Box<Expr>>,
    },
    /// Promise.try invokes the callback before returning its promise.
    PromiseTry {
        callback: Box<Expr>,
        args: Vec<Expr>,
    },
    /// `promise.then(fulfilled, rejected)` (and `.catch(rejected)`), with `Detached` callbacks.
    PromiseThen {
        #[serde(rename = "type")]
        ty: Scalar,
        input: Box<Expr>,
        #[serde(default)]
        fulfilled: Option<Box<Expr>>,
        #[serde(default)]
        rejected: Option<Box<Expr>>,
        /// `input` seen as a promise of `ty`, for a handler's returned promise: only
        /// `fulfilled` (the conversion of its value), rendered as `Promise::adopting`.
        #[serde(default)]
        view: bool,
        /// A view usable as any promise (`Promise::seen_as`): `input` itself, its value
        /// converted by `fulfilled` for each reaction.
        #[serde(default)]
        seen: bool,
        /// The view converts the fulfilled value once, keeping it for later reactions.
        #[serde(default)]
        once: bool,
    },
    /// `promise.finally(callback)`.
    PromiseFinally {
        input: Box<Expr>,
        callback: Box<Expr>,
    },
    /// `Promise.all`, `Promise.race` or `Promise.any` of an array of promises.
    PromiseCombine {
        op: Combinator,
        #[serde(rename = "type")]
        ty: Scalar,
        input: Box<Expr>,
        /// For `all` and `allSettled` whose array result is a shared collection handle: the
        /// handle's class, which the gathered array is put in when the last value arrives.
        #[serde(default)]
        handle: Option<String>,
    },
    /// `Promise.all([a, b])` of promises of different types: a tuple.
    PromiseAllTuple {
        #[serde(default)]
        settled: bool,
        #[serde(rename = "type")]
        ty: Scalar,
        items: Vec<Expr>,
    },
    /// A callback that runs later, from a job: it owns copies of what it captures.
    Detached {
        params: Vec<DetachedParam>,
        result: Scalar,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
    },
    /// `queueMicrotask(callback)`, or with `tick` `process.nextTick(callback, ...args)`.
    QueueMicrotask {
        callback: Box<Expr>,
        #[serde(default)]
        args: Vec<Expr>,
        #[serde(default)]
        tick: bool,
    },
    /// `setTimeout(callback, delay, ...args)`, or with `repeat` `setInterval(callback, delay, ...args)`: the
    /// timer's id.
    SetTimeout {
        #[serde(default)]
        refreshable: bool,
        callback: Box<Expr>,
        delay: Box<Expr>,
        #[serde(default)]
        args: Vec<Expr>,
        #[serde(default)]
        repeat: bool,
        /// `setImmediate(callback, ...args)` (no delay): the loop's check phase.
        #[serde(default)]
        immediate: bool,
    },
    // Generators and iteration (see native/src/emitter/generators.rs).
    /// A generator function's body: a generator object of `type` (`gen<..>`) that runs it
    /// lazily, one `yield` per `next()`. With `owns`, it is a whole function's body and takes
    /// over the function's parameters. `bind` is evaluated at once and moved into the body
    /// under its name (an object a hand-written iterator's adapter calls).
    Generator {
        #[serde(rename = "type")]
        ty: Scalar,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
        #[serde(default)]
        owns: bool,
        #[serde(default)]
        bind: Option<Box<Bound>>,
    },
    /// `yield value` whose value (what `next(value)` sends) is used.
    Yield {
        value: Box<Expr>,
    },
    /// `yield* input` whose value (what the inner iterator returns) is used.
    YieldFrom {
        input: Box<Expr>,
    },
    /// `iterator.next(value)`, `iterator.return(value)` or `iterator.throw(error)`: the
    /// iterator result, of `type` (`step<T;R>`, or `optional<T>`: the value, `undefined` once
    /// done).
    GenResume {
        input: Box<Expr>,
        method: String,
        #[serde(default)]
        value: Option<Box<Expr>>,
        #[serde(rename = "type")]
        ty: Scalar,
    },
    /// `result.done` of an iterator result (`step<T;R>`).
    StepDone {
        input: Box<Expr>,
    },
    /// `result.value` of an iterator result: `yield` once narrowed to `done: false`, `return`
    /// once narrowed to `done: true`, `value` when both have one type, `option` (the value or
    /// `undefined`) for a generator returning nothing.
    StepValue {
        input: Box<Expr>,
        part: String,
    },
    /// An iterator result of `type` (`step<T;R>`): `{ value, done }`, with a literal `done`
    /// (no value: `undefined`).
    StepNew {
        #[serde(rename = "type")]
        ty: Scalar,
        done: bool,
        #[serde(default)]
        value: Option<Box<Expr>>,
    },
    /// An iterable that is not an iterator (an array or an object with a
    /// `[Symbol.iterator]()` method where an `Iterable` is expected): `value`, bound to
    /// `name`, from which `make` makes each iteration's iterator.
    GenIterable {
        name: String,
        #[serde(rename = "type")]
        ty: Scalar,
        value: Box<Expr>,
        make: Box<Expr>,
    },
    /// The iterator a loop or a delegation reads: `[Symbol.iterator]()` of the input.
    GenIterate {
        input: Box<Expr>,
    },
    /// What `for await` iterates, as an async iterator (`agen<T>`): an async iterator itself,
    /// or an async-from-sync iterator over an array or a sync iterator of values or promises.
    GenAsyncFrom {
        input: Box<Expr>,
    },
    /// A generator object as an iterator returning and sent nothing (`gen<T>`): an adapter
    /// that forwards `next()`, `return()` and `throw()` to it.
    GenErase {
        input: Box<Expr>,
    },
    /// `iterator.next()`: the next value (`optional<T>`), `undefined` once done.
    GenNext {
        input: Box<Expr>,
    },
    /// `iterator.return()` as a statement: completes the generator (running its `finally`
    /// blocks).
    GenReturn {
        input: Box<Expr>,
    },
    /// The first `count` values of an iterator, as an array (`const [a, b] = iterator`), then
    /// `return()` unless it was done before them.
    GenTake {
        input: Box<Expr>,
        count: usize,
    },
    /// Every value an iterator has left, as an array (spread, `Array.from`).
    GenDrain {
        input: Box<Expr>,
    },
    /// An array's (copied) elements as an iterator (an array where an `Iterable` is expected).
    GenFromArray {
        input: Box<Expr>,
    },
    /// An iterator literal's owned methods, each taking at most one argument.
    GenMethods {
        #[serde(rename = "type")]
        ty: Scalar,
        next: Box<Expr>,
        #[serde(rename = "return")]
        ret: Option<Box<Expr>>,
        throw: Option<Box<Expr>>,
    },
    /// Copied entries of an array, Map or Set, or a live URLSearchParams
    /// iterator (optionally projecting just the keys or values).
    GenEntries {
        input: Box<Expr>,
        entry: Scalar,
        part: Option<String>,
    },
    /// An owned function value (`func<..>`) made from a closure (which owns copies of what it
    /// captures; locals it shares with its function are cells) or a module function.
    Func {
        #[serde(rename = "type")]
        ty: Scalar,
        value: Box<Expr>,
        /// A signature adapter captures this owned function and keeps its identity.
        #[serde(default)]
        identity: Option<String>,
        /// The closure refers to itself (`const f = () => { ... f ... }`): its body reads the
        /// function value with `funcself`, through a weak reference that does not keep it alive.
        #[serde(default)]
        recursive: bool,
    },
    /// The owned function value whose closure body this is (see `Func::recursive`).
    FuncSelf {
        #[serde(rename = "type")]
        ty: Scalar,
    },
    /// A call of an owned function value. It can fail like any JavaScript function.
    CallFunc {
        callee: Box<Expr>,
        args: Vec<Expr>,
        /// Optional dictionary lookup. Evaluate the arguments before raising
        /// a TypeError if the lookup did not yield a callable.
        #[serde(default)]
        missing: Option<String>,
    },
    /// An owned function value lent to a function-typed parameter for one call.
    Lend {
        value: Box<Expr>,
    },
    /// A new shared cell holding `value` (a local captured by closures that change it).
    CellNew {
        value: Box<Expr>,
    },
    /// A copy of the value a shared cell holds.
    CellGet {
        cell: Box<Expr>,
    },
    /// Replaces the value a shared cell holds (a statement).
    CellSet {
        cell: Box<Expr>,
        value: Box<Expr>,
    },
    /// `x++` / `--x` of a number cell: its value before (postfix) or after (prefix) the change.
    CellIncrement {
        cell: Box<Expr>,
        delta: f64,
        prefix: bool,
    },
    /// An operation of the host platform layer (`crypto.subtle.digest`, `atob`, ...; see
    /// native/src/emitter/host.rs for the operations and their arguments).
    Host {
        op: String,
        args: Vec<Expr>,
    },
    /// An operation on a package kept as JavaScript, by its interop wrapper.
    Js {
        function: String,
        #[serde(default)]
        receiver: Option<Box<Expr>>,
        args: Vec<Expr>,
    },
}

/// A promise combinator.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Combinator {
    All,
    #[serde(rename = "allSettled")]
    AllSettled,
    Race,
    Any,
}

/// A value a generator body is given at once (see `Expr::Generator`).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Bound {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: Scalar,
    pub value: Expr,
}

/// A parameter of a `Detached` callback (`error` for a rejection's error).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DetachedParam {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: Scalar,
}

/// What is read from a caught error.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CaughtPart {
    DomCode,
    /// `error.stack`; `MaybeStack` and `SafeStack` where a primitive may reach.
    Stack,
    MaybeStack,
    SafeStack,
    Cause,
    Errors,
    /// `error` of a `SuppressedError`.
    Error,
    /// `suppressed` of a `SuppressedError`.
    Suppressed,
    Data,
    DataText,
    ImplicitText,
    Bigint,
    Symbol,
    Message,
    Name,
    MaybeMessage,
    MaybeName,
    SafeMessage,
    SafeName,
    Typeof,
    IsError,
    Number,
    Boolean,
    /// `String(error)`.
    Text,
    /// `Error.prototype.toString`, whatever the object's class declares.
    Header,
}

/// The `catch` clause of a `try` statement, binding the caught error to `name` when given.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Catch {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(deserialize_with = "crate::comments::statements")]
    pub body: Vec<Stmt>,
}

/// A closure parameter, typed by its function type.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ClosureParam {
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Stmt {
    /// The program's comments before a statement: reading the list takes them out.
    Comment {
        lines: Vec<String>,
        of: Box<Stmt>,
    },
    /// A call whose result is unused, such as a function returning nothing.
    Expr {
        value: Expr,
    },
    /// `items.forEach(callback)`.
    ForEach {
        input: Expr,
        callback: Callback,
        /// As `ArrayCallback`'s `live`.
        #[serde(default)]
        live: bool,
    },
    Let {
        name: String,
        #[serde(rename = "type")]
        ty: Scalar,
        mutable: bool,
        value: Expr,
        /// The value is a placeholder no read observes (`let x!: T`): an assignment always
        /// replaces it first.
        #[serde(default)]
        placeholder: bool,
    },
    Assign {
        name: String,
        op: Assign,
        value: Expr,
    },
    Return {
        value: Expr,
    },
    If {
        test: Expr,
        #[serde(deserialize_with = "crate::comments::statements")]
        yes: Vec<Stmt>,
        #[serde(default, deserialize_with = "crate::comments::optional")]
        no: Option<Vec<Stmt>>,
    },
    While {
        test: Expr,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
        /// The labels naming the loop (`outer: while (..)`), for `break outer` / `continue outer`.
        #[serde(default)]
        labels: Vec<String>,
    },
    /// A C-style loop. `init` runs once in a new scope, `test` (when present) runs before each
    /// iteration, and `update` runs after the body and after every `continue`.
    For {
        #[serde(deserialize_with = "crate::comments::statements")]
        init: Vec<Stmt>,
        test: Option<Expr>,
        #[serde(deserialize_with = "crate::comments::statements")]
        update: Vec<Stmt>,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
        #[serde(default)]
        labels: Vec<String>,
    },
    /// `dict[key] = value` on an owned local dictionary, as a statement.
    DictSet {
        name: String,
        key: Expr,
        value: Expr,
    },
    /// `delete dict[key]` on an owned local dictionary, as a statement.
    DictDelete {
        name: String,
        key: Expr,
    },
    /// `items.push(value)` on an owned local array, as a statement.
    Push {
        name: String,
        value: Expr,
    },
    /// `for (const [key, value] of map)`, `for (const key of map.keys())`,
    /// `for (const value of map.values())` and `for (const value of set)`.
    /// URLSearchParams uses the same key/value bindings with a live cursor.
    ForOfMap {
        #[serde(default)]
        key: Option<String>,
        #[serde(default)]
        value: Option<String>,
        input: Expr,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
        #[serde(default)]
        labels: Vec<String>,
        /// `input` is the collection of a shared handle the body may change: each step reads
        /// the next entry through a cursor under the lock, as JavaScript's iterator does.
        #[serde(default)]
        live: bool,
    },
    /// `for (const name of input)` over an array or byte view. The body cannot change `input`.
    ForOf {
        name: String,
        mutable: bool,
        input: Expr,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
        #[serde(default)]
        labels: Vec<String>,
    },
    Break,
    Continue,
    /// `break label`: leaves the labelled loop or statement `label`.
    BreakTo {
        label: String,
    },
    /// `continue label`: the next iteration of the labelled loop `label`.
    ContinueTo {
        label: String,
    },
    /// A labelled statement that is not a loop (`label: { .. }`): `break label` leaves it.
    Labeled {
        label: String,
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
    },
    /// `yield value` in a generator body, as a statement. Resumed by `return()`, the body
    /// returns from here.
    Yield {
        value: Expr,
    },
    /// `yield* input` of an iterator (forwarding `return()` to it) or of an array.
    YieldFrom {
        input: Expr,
    },
    /// The next value of the iterator local `iter`, bound to `name`, or `break` out of the
    /// enclosing loop when it is done (the step of a `for...of` over an iterator).
    GenStep {
        iter: String,
        name: String,
        mutable: bool,
    },
    /// Thrown values use the same representation as promise rejection reasons.
    Throw {
        value: Expr,
    },
    /// `target = value` for an object field or a static field.
    Store {
        target: Target,
        value: Expr,
    },
    /// A local declared without a value, assigned before it is read (a field being constructed).
    Declare {
        name: String,
        #[serde(rename = "type")]
        ty: Scalar,
    },
    /// A point no execution reaches (an abstract method no concrete class inherits), or one that
    /// only a value outside its static type reaches (no case of an exhaustive switch over a
    /// numeric enum), which panics with `message`.
    Unreachable {
        #[serde(default)]
        message: Option<String>,
    },
    /// `try { body } catch (name) { .. } finally { .. }`, with a catch clause, a finally block
    /// or both.
    Try {
        #[serde(deserialize_with = "crate::comments::statements")]
        body: Vec<Stmt>,
        /// A using declaration combines two abrupt error completions.
        #[serde(default)]
        disposal: bool,
        #[serde(rename = "catch", default)]
        handler: Option<Catch>,
        #[serde(default, deserialize_with = "crate::comments::optional")]
        finally: Option<Vec<Stmt>>,
    },
    /// `throw error` of the catch binding `name`: the caught error, unchanged.
    Rethrow {
        name: String,
    },
    /// `items[index] = value` (or a compound assignment) on a typed array local: the value
    /// is converted to the element type; an index outside the array writes nothing.
    TypedSet {
        name: String,
        index: Expr,
        op: Assign,
        value: Expr,
    },
    /// `items[index] = value` (or a compound assignment) on an array local: an index at the
    /// end appends; one beyond it, or one that is not an array index, panics (JavaScript would
    /// make a hole or a plain property).
    ArraySet {
        name: String,
        index: Expr,
        op: Assign,
        value: Expr,
    },
    /// `target.set(source, offset?)`: a RangeError (panic) when the source does not fit.
    TypedCopy {
        name: String,
        source: Expr,
        #[serde(default)]
        offset: Option<Expr>,
    },
    /// A host operation that changes the typed array in the local `name` in place
    /// (`crypto.getRandomValues(bytes)`); `args` are the operation's other arguments.
    HostUpdate {
        op: String,
        name: String,
        args: Vec<Expr>,
    },
    /// `target.reverse()` or `target.sort()` (numeric order) of a typed array, as a statement.
    TypedReorder {
        name: String,
        sort: bool,
    },
    /// `items.copyWithin(target, start, end)` with defaulted bounds.
    TypedCopyWithin {
        name: String,
        positions: [Expr; 3],
    },
    /// `target.fill(value, start?, end?)`.
    TypedFill {
        name: String,
        value: Expr,
        #[serde(default)]
        start: Option<Expr>,
        #[serde(default)]
        end: Option<Expr>,
    },
    /// A `DataView` write into the owned bytes of a local (`view.setUint32(offset, value)`).
    DataViewWrite {
        name: String,
        index: Expr,
        value: Expr,
        little: Expr,
        width: usize,
        #[serde(default)]
        bigint: bool,
        /// `setFloat32` / `setFloat64`.
        #[serde(default)]
        float: bool,
    },
}

macro_rules! printable {
    ($enum_name:ident { $($variant:ident => $encoded:literal $(as $spelling:literal)?),+ $(,)? }) => {
        #[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
        pub(crate) enum $enum_name {
            $(#[serde(rename = $encoded)] $variant),+
        }

        impl fmt::Display for $enum_name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(match self {
                    $(Self::$variant => printable!(@selected $encoded $(, $spelling)?)),+
                })
            }
        }
    };
    (@selected $encoded:literal, $spelling:literal) => { $spelling };
    (@selected $encoded:literal) => { $encoded };
}

printable!(Unary { Neg => "-", Positive => "+", Not => "!", BitNot => "~" });
printable!(Binary {
    Add => "+", Sub => "-", Mul => "*", Div => "/", Rem => "%",
    Lt => "<", Le => "<=", Gt => ">", Ge => ">=",
    Eq => "===" as "==", Ne => "!==" as "!=", RustEq => "==", RustNe => "!=",
    And => "&&", Or => "||",
    BitAnd => "&", BitOr => "|", BitXor => "^", Shl => "<<", Shr => ">>", UShr => ">>>",
});
printable!(Assign {
    Set => "=", Add => "+=", Sub => "-=", Mul => "*=", Div => "/=", Rem => "%=",
    BitAnd => "&=", BitOr => "|=", BitXor => "^=", Shl => "<<=", Shr => ">>=", UShr => ">>>=",
});
printable!(Math {
    Abs => "abs", Ceil => "ceil", Floor => "floor", Sqrt => "sqrt", Trunc => "trunc", Round => "round", Sign => "sign",
    Sin => "sin", Cos => "cos", Tan => "tan", Asin => "asin", Acos => "acos", Atan => "atan",
    Sinh => "sinh", Cosh => "cosh", Tanh => "tanh", Asinh => "asinh", Acosh => "acosh", Atanh => "atanh",
    Exp => "exp", Expm1 => "expm1", Log => "log", Log1p => "log1p", Log2 => "log2", Log10 => "log10",
    Cbrt => "cbrt", Clz32 => "clz32", Fround => "fround", F16round => "f16round",
});
printable!(MathCall {
    Atan2 => "atan2", Hypot => "hypot", HypotSpread => "hypotSpread" as "hypot", Random => "random", Imul => "imul",
});
printable!(BigIntOp {
    Text => "text", AsUintN => "asuintn", AsIntN => "asintn", Div => "div", Rem => "rem", Pow => "pow",
    Shl => "shl", Shr => "shr", UnsignedShr => "ushr", FromNumber => "fromnumber", FromText => "fromtext",
});

impl Math {
    /// The helper fragments (`native/src/math_ops.rs`) of a function computed as V8 does, or
    /// `None` when Rust's own method is exact.
    pub(crate) fn fragments(self) -> Option<&'static [&'static str]> {
        Some(match self {
            Self::Abs
            | Self::Ceil
            | Self::Floor
            | Self::Sqrt
            | Self::Trunc
            | Self::Round
            | Self::Sign => return None,
            Self::Sin | Self::Cos => &["math_words", "math_rem_pio2", "math_sin_cos"],
            Self::Tan => &["math_words", "math_rem_pio2", "math_k_tan", "math_tan"],
            Self::Asin => &["math_words", "math_asin_acos", "math_asin"],
            Self::Acos => &["math_words", "math_asin_acos", "math_acos"],
            Self::Atan => &["math_words", "math_atan"],
            Self::Sinh => &["math_words", "math_exp", "math_expm1", "math_sinh"],
            Self::Cosh => &["math_words", "math_exp", "math_expm1", "math_cosh"],
            Self::Tanh => &["math_words", "math_expm1", "math_tanh"],
            Self::Asinh => &["math_words", "math_log", "math_log1p", "math_asinh"],
            Self::Acosh => &["math_words", "math_log", "math_log1p", "math_acosh"],
            Self::Atanh => &["math_words", "math_log1p", "math_atanh"],
            Self::Exp => &["math_words", "math_exp"],
            Self::Expm1 => &["math_words", "math_expm1"],
            Self::Log => &["math_words", "math_log"],
            Self::Log1p => &["math_words", "math_log1p"],
            Self::Log2 => &["math_words", "math_log2"],
            Self::Log10 => &["math_words", "math_log", "math_log10"],
            Self::Cbrt => &["math_words", "math_cbrt"],
            Self::Clz32 => &["math_uint32", "math_clz32"],
            Self::Fround => &["math_fround"],
            Self::F16round => &["math_f16round"],
        })
    }
}

impl MathCall {
    pub(crate) fn fragments(self) -> &'static [&'static str] {
        match self {
            Self::Atan2 => &["math_words", "math_atan", "math_atan2"],
            Self::Hypot | Self::HypotSpread => &["math_hypot"],
            Self::Random => &["math_random"],
            Self::Imul => &["math_uint32", "math_imul"],
        }
    }
}

impl Binary {
    /// JavaScript integer operators: both operands go through ToInt32 (ToUint32 for the left
    /// side of `>>>`) and the result is a number.
    pub(crate) fn is_bitwise(self) -> bool {
        matches!(
            self,
            Self::BitAnd | Self::BitOr | Self::BitXor | Self::Shl | Self::Shr | Self::UShr
        )
    }
}

impl Assign {
    /// The binary operator a compound assignment applies, if any.
    pub(crate) fn binary(self) -> Option<Binary> {
        Some(match self {
            Self::Set => return None,
            Self::Add => Binary::Add,
            Self::Sub => Binary::Sub,
            Self::Mul => Binary::Mul,
            Self::Div => Binary::Div,
            Self::Rem => Binary::Rem,
            Self::BitAnd => Binary::BitAnd,
            Self::BitOr => Binary::BitOr,
            Self::BitXor => Binary::BitXor,
            Self::Shl => Binary::Shl,
            Self::Shr => Binary::Shr,
            Self::UShr => Binary::UShr,
        })
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Extremum {
    Min,
    Max,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Encoding {
    Utf8,
    Utf16Le,
    Utf16Be,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TextSearch {
    StartsWith,
    EndsWith,
    Includes,
    IndexOf,
}

/// A union operation's type: `module` names the namespace member (see `Scalar::parse_member`).
fn union_member<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Scalar, D::Error> {
    let text = String::deserialize(deserializer)?;
    Scalar::parse_member(&text)
        .ok_or_else(|| serde::de::Error::custom(format!("unknown compiler type {text:?}")))
}
