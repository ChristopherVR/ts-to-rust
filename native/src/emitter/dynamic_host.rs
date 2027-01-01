//! Objects of the program held by dynamic values: class instances, records whose fields change,
//! `Date`s, `Map`s and `Set`s. A dynamic value holds the object itself (the same handle), so
//! identity and later changes are seen through it; each type a program puts there implements
//! `HostObject`, which says what the dynamic value can do with it.

use super::{Emitter, Global, Result, invalid};
use crate::ir::{Host, HostClass, HostKind, JsonShape, Scalar};

const DYN: &str = "self::__tsr_dyn";
const LOCAL: &str = "self::__tsr_host_localtime";

fn units(text: &str) -> String {
    format!("{:?}", text.encode_utf16().collect::<Vec<u16>>())
}

/// `"text".encode_utf16().collect()`, readable in the generated code.
fn text(text: &str) -> String {
    format!("::std::iter::Iterator::collect({text:?}.encode_utf16())")
}

fn name_test(names: &[String]) -> String {
    if names.is_empty() {
        return "{ let _ = key; false }".to_owned();
    }
    format!("{names:?}.iter().any(|name| name.encode_utf16().eq(key.iter().copied()))")
}

/// The body of `HostObject::inherits` and friends for one Rust type.
#[derive(Default)]
struct Parts {
    constructor: String,
    readable: Option<String>,
    keys: String,
    property: String,
    assign: Option<String>,
    inherits: String,
    json: String,
    to_json: Option<String>,
    text: String,
    number: Option<String>,
    shown: Option<String>,
    /// The bodies of `HostObject::takes` and `HostObject::invoke`.
    invoked: Option<(String, String)>,
}

/// The classes holding a timer handle that the program keeps as a value of no known type
/// (`src/timer-objects.mjs`).
const OPAQUE_CLASSES: [&str; 2] = ["__TsrTimeout", "__TsrImmediate"];
const OPAQUE_USE: &str = "::core::panic!(\"a timer object held by a value of no known type can only be kept, compared and cleared\")";

/// The properties every function has, of its own or of `Function.prototype` and `Object.prototype`.
const FUNCTION_MEMBERS: [&str; 21] = [
    "name",
    "length",
    "prototype",
    "arguments",
    "caller",
    "apply",
    "bind",
    "call",
    "constructor",
    "toString",
    "toLocaleString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "__proto__",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
    "@@hasInstance",
];

impl Parts {
    /// An object standing for one of Node.js's own, which is only kept, compared and handed back:
    /// showing anything else of it stops the program.
    fn opaque_object(&mut self) {
        self.constructor = "\"Timeout\"".to_owned();
        for part in [
            &mut self.keys,
            &mut self.property,
            &mut self.inherits,
            &mut self.json,
            &mut self.text,
        ] {
            *part = OPAQUE_USE.to_owned();
        }
        self.to_json = None;
        self.number = Some(OPAQUE_USE.to_owned());
    }
}

impl Emitter<'_> {
    pub(super) fn host_objects(&self, hosts: &[Host]) -> Result<()> {
        let mut seen = std::collections::BTreeSet::new();
        for host in hosts {
            if !seen.insert(host.ty.to_string()) {
                continue;
            }
            let implementation = self.host_object(host)?;
            self.output.borrow_mut().push_str(&implementation);
        }
        Ok(())
    }

    fn host_object(&self, host: &Host) -> Result<String> {
        let ty = host.ty;
        let mut parts = match host.kind {
            HostKind::Class => self.host_class(host)?,
            HostKind::Record => self.host_record(host)?,
            HostKind::Date => self.host_date()?,
            HostKind::Map | HostKind::Set => self.host_collection(host)?,
            HostKind::Function => Self::host_function(),
            HostKind::Typed => Self::host_typed(),
        };
        if let Some(shape) = &host.json {
            let mut body = format!("let __tsr_json_0: &{} = self; ", Self::json_view(ty));
            self.json_write(shape, ty, "__tsr_json_0", 1, &mut body)?;
            // A dynamic value in the object that leads back to it would have the error
            // describe only part of the path.
            if self.json_dynamic(shape, &mut Vec::new())? {
                body.push_str(&format!(
                    "{DYN}::json_error().inspect_err(|error| ::core::assert!(!{DYN}::is_circular(error), \"JSON.stringify of a circular structure through this object held by a dynamic value is unsupported\"))?; "
                ));
            }
            if self.json_cyclic(shape, &mut Vec::new())? {
                body.push_str(&format!(
                    "if let ::core::option::Option::Some(message) = self::__tsr_object::json_failure() {{ return ::core::result::Result::Err({DYN}::type_error(message)); }} "
                ));
            }
            body.push_str("::core::result::Result::Ok(())");
            parts.json = body;
        }
        if let Some(shape) = &host.inspect {
            parts.shown = Some(self.inspect_build(shape, ty, "self", 0)?);
        }
        let opaque = host
            .classes
            .iter()
            .any(|class| OPAQUE_CLASSES.contains(&class.label.as_str()));
        if opaque {
            parts.opaque_object();
        }
        let address =
            if ty == Scalar::date() || matches!(host.kind, HostKind::Function | HostKind::Typed) {
                "self.identity()"
            } else {
                "self.address()"
            };
        let Parts {
            constructor,
            readable,
            keys,
            property,
            assign,
            inherits,
            json,
            to_json,
            text,
            number,
            shown,
            invoked,
        } = parts;
        let json = if json.is_empty() {
            "let _ = out; ::core::panic!(\"JSON.stringify of this object held by a dynamic value is unsupported\")".to_owned()
        } else {
            json
        };
        let mut methods = format!(
            "    fn address(&self) -> usize {{ {address} }}\n    fn constructor(&self) -> &'static str {{ {constructor} }}\n    fn keys(&self) -> ::std::vec::Vec<::std::vec::Vec<u16>> {{ {keys} }}\n    fn property(&self, key: &[u16]) -> ::core::option::Option<{DYN}::Value> {{ {property} }}\n    fn inherits(&self, key: &[u16]) -> bool {{ {inherits} }}\n    fn json(&self, out: &mut ::std::vec::Vec<u16>) -> ::core::result::Result<(), self::__tsr_error::Error> {{ {json} }}\n    fn text(&self) -> ::std::vec::Vec<u16> {{ {text} }}\n"
        );
        // As a key of a weak collection, which finds the object by the same address.
        if address == "self.address()" && self.output.borrow().contains("self::__tsr_weak::") {
            methods.push_str(&format!(
                "    fn watch(&self) -> ::core::option::Option<{DYN}::Watch> {{ let weak = self.downgrade(); ::core::option::Option::Some(::std::boxed::Box::new(move || weak.upgrade().map(|held| {DYN}::Value::Host(::std::sync::Arc::new(held))))) }}\n"
            ));
        }
        if let Some(body) = readable {
            methods.push_str(&format!("    fn readable(&self) -> bool {{ {body} }}\n"));
        }
        if let Some(body) = assign {
            methods.push_str(&format!(
                "    fn assign(&self, key: &[u16], item: &{DYN}::Value) -> bool {{ {body} }}\n"
            ));
        }
        if let Some(body) = to_json {
            methods.push_str(&format!(
                "    fn to_json(&self) -> ::core::option::Option<{DYN}::Value> {{ {body} }}\n"
            ));
        }
        if let Some(body) = number {
            methods.push_str(&format!("    fn number(&self) -> f64 {{ {body} }}\n"));
        }
        if let Some(function) = &host.call {
            let call = self.called_with_list(function, "::core::clone::Clone::clone(self)")?;
            methods.push_str(&format!(
                "    fn call(&self, arguments: &{DYN}::Value) -> ::core::option::Option<::core::result::Result<{DYN}::Value, self::__tsr_error::Error>> {{ ::core::option::Option::Some({call}) }}\n"
            ));
        }
        if let Some((takes, invoke)) = invoked {
            methods.push_str(&format!(
                "    fn takes(&self, key: &[u16]) -> bool {{ {takes} }}\n    fn invoke(&self, key: &[u16], arguments: &{DYN}::Value) -> ::core::option::Option<::core::result::Result<{DYN}::Value, self::__tsr_error::Error>> {{ {invoke} }}\n"
            ));
        }
        if opaque {
            methods.push_str(&format!(
                "    fn shown(&self, _path: &mut ::std::vec::Vec<usize>) -> ::core::option::Option<::std::boxed::Box<dyn ::core::any::Any>> {{ {OPAQUE_USE} }}\n"
            ));
        } else if let Some(body) = shown {
            methods.push_str(&format!(
                "    fn shown(&self, __tsr_path: &mut ::std::vec::Vec<usize>) -> ::core::option::Option<::std::boxed::Box<dyn ::core::any::Any>> {{ let __tsr_shown = {body}; ::core::option::Option::Some(::std::boxed::Box::new(__tsr_shown)) }}\n"
            ));
        }
        Ok(format!(
            "\n#[allow(unreachable_patterns, unused_variables, clippy::all)]\nimpl {DYN}::HostObject for {ty} {{\n{methods}}}\n"
        ))
    }

    /// The expression reading a property of type `ty` from `place` as a dynamic value, or
    /// `None` for a value a dynamic value could only hold a copy of.
    fn host_property(&self, place: &str, ty: Scalar) -> Result<Option<String>> {
        fn shareable(ty: Scalar) -> bool {
            if let Some(inner) = ty.defined() {
                return shareable(inner);
            }
            if let Some(members) = ty.union_members() {
                return members.into_iter().all(shareable);
            }
            matches!(ty, Scalar::F64 | Scalar::Bool | Scalar::Text)
                || ty == Scalar::unit()
                || ty == Scalar::dynamic()
                || ty == Scalar::date()
                || ty == Scalar::symbol()
                || ty.func_signature().is_some()
                || ty.view_name().is_some()
                || ty.class_name().is_some() && ty.record_name().is_none()
        }
        if !shareable(ty) {
            return Ok(None);
        }
        self.boxed(place, ty, false, 1, None).map(Some)
    }

    /// The dynamic value a field of type `ty` can take, as a pattern, and what the field then
    /// holds: a primitive of the field's type (one of another type has no place there).
    fn host_assigned(ty: Scalar) -> Option<(String, String)> {
        let (kind, stored) = match ty.defined().unwrap_or(ty) {
            Scalar::F64 => ("Number", "*held"),
            Scalar::Bool => ("Bool", "*held"),
            Scalar::Text => ("Text", "held.clone()"),
            inner if inner == Scalar::dynamic() && ty.defined().is_none() => {
                return Some(("held".to_owned(), "held.clone()".to_owned()));
            }
            _ => return None,
        };
        let stored = if ty.defined().is_some() {
            format!("::core::option::Option::Some({stored})")
        } else {
            stored.to_owned()
        };
        Some((format!("{DYN}::Value::{kind}(held)"), stored))
    }

    fn unreadable(key: &str) -> String {
        let message = format!(
            "reading the property {key} through a dynamic value is unsupported (it would be a copy)"
        );
        format!("::core::panic!(\"{{}}\", {message:?})")
    }

    /// An expression giving the position of the object's concrete class in `classes`.
    fn variant_index(&self, root: &str, classes: &[HostClass]) -> String {
        if classes.len() < 2 {
            return "0usize".to_owned();
        }
        let arms: Vec<String> = classes
            .iter()
            .enumerate()
            .map(|(index, class)| {
                format!("{root}TsrObject::{} {{ .. }} => {index}usize,", class.class)
            })
            .collect();
        format!(
            "self.with(|o| match o {{ {} _ => ::core::unreachable!() }})",
            arms.join(" ")
        )
    }

    /// One arm per concrete class, chosen at run time.
    fn by_class(&self, root: &str, classes: &[HostClass], arms: &[String]) -> String {
        match arms {
            [] => "::core::unreachable!()".to_owned(),
            [only] => only.clone(),
            _ if arms.iter().all(|arm| *arm == arms[0]) => arms[0].clone(),
            _ => {
                let mut chosen = format!("match {} {{ ", self.variant_index(root, classes));
                for (index, arm) in arms.iter().enumerate() {
                    chosen.push_str(&format!("{index} => {{ {arm} }} "));
                }
                chosen.push_str("_ => ::core::unreachable!() }");
                chosen
            }
        }
    }

    /// The call of a function taking the object and a dynamic array of its arguments.
    fn called_with_list(&self, function: &str, object: &str) -> Result<String> {
        let Some(emitted) = self.emitted_globals.get(function) else {
            return invalid(format!("missing function {function}"));
        };
        let call = format!("self::{emitted}({object}, arguments.clone())");
        Ok(if self.fallible.contains(function) {
            call
        } else {
            format!("::core::result::Result::Ok({call})")
        })
    }

    fn method(&self, function: &str) -> Result<(Scalar, String)> {
        let Some(Global::Function { result, .. }) = self.globals.get(function) else {
            return invalid(format!("missing method {function}"));
        };
        if self.fallible.contains(function) {
            return invalid(
                "a dynamic value cannot hold an object whose toString or toJSON can throw",
            );
        }
        let Some(emitted) = self.emitted_globals.get(function) else {
            return invalid(format!("missing method {function}"));
        };
        Ok((*result, format!("self::{emitted}(self)")))
    }

    fn host_class(&self, host: &Host) -> Result<Parts> {
        let Some(root) = host.ty.class_name() else {
            return invalid("a dynamic value's class instance must be a handle");
        };
        let classes = &host.classes;
        let constructors: Vec<String> = classes
            .iter()
            .map(|class| format!("{:?}", class.label))
            .collect();
        let mut keys = Vec::new();
        let mut property = Vec::new();
        let mut inherits = Vec::new();
        let mut texts = Vec::new();
        let mut to_json = Vec::new();
        let mut readable = Vec::new();
        let mut takes = Vec::new();
        let mut invokes = Vec::new();
        for class in classes {
            let mut all = true;
            let owned: Vec<String> = class.keys.iter().map(|field| text(&field.key)).collect();
            keys.push(format!("::std::vec![{}]", owned.join(", ")));
            let mut reads = Vec::new();
            for field in &class.keys {
                let (ty, rust, _) = self.class_field(&root, &field.field)?;
                let mut base = ty;
                while let Some(inner) = base.defined() {
                    base = inner;
                }
                let read = if matches!(base, Scalar::F64 | Scalar::Bool) || base == Scalar::unit() {
                    format!("self.with(|o| *o.ref_{rust}())")
                } else {
                    format!("self.with(|o| o.ref_{rust}().clone())")
                };
                let value = match self.host_property(&read, ty)? {
                    Some(value) => format!("return ::core::option::Option::Some({value})"),
                    None => {
                        all = false;
                        Self::unreadable(&field.key)
                    }
                };
                reads.push(format!(
                    "if key == {}.as_slice() {{ {value}; }} ",
                    units(&field.key)
                ));
            }
            property.push(format!("{}::core::option::Option::None", reads.concat()));
            inherits.push(name_test(&class.inherited));
            texts.push(match &class.to_string {
                Some(function) => {
                    let (result, call) = self.method(function)?;
                    if result != Scalar::Text {
                        return invalid("toString must return a string");
                    }
                    call
                }
                None => text("[object Object]"),
            });
            to_json.push(match &class.to_json {
                Some(function) => {
                    let (result, call) = self.method(function)?;
                    match self.host_property("__tsr_result", result)? {
                        Some(value) => format!(
                            "let __tsr_result = {call}; ::core::option::Option::Some({value})"
                        ),
                        None => {
                            all = false;
                            Self::unreadable("toJSON")
                        }
                    }
                }
                None => "::core::option::Option::None".to_owned(),
            });
            readable.push(all.to_string());
            takes.push(name_test(
                &class
                    .methods
                    .iter()
                    .map(|method| method.key.clone())
                    .collect::<Vec<_>>(),
            ));
            let mut calls = String::new();
            for method in &class.methods {
                calls.push_str(&format!(
                    "if key == {}.as_slice() {{ return ::core::option::Option::Some({}); }} ",
                    units(&method.key),
                    self.called_with_list(&method.call, "self")?
                ));
            }
            invokes.push(format!("{calls}::core::option::Option::None"));
        }
        let called = classes.iter().any(|class| !class.methods.is_empty());
        Ok(Parts {
            invoked: called.then(|| {
                (
                    self.by_class(&root, classes, &takes),
                    self.by_class(&root, classes, &invokes),
                )
            }),
            constructor: self.by_class(&root, classes, &constructors),
            readable: Some(self.by_class(&root, classes, &readable)),
            keys: self.by_class(&root, classes, &keys),
            property: self.by_class(&root, classes, &property),
            inherits: self.by_class(&root, classes, &inherits),
            text: self.by_class(&root, classes, &texts),
            to_json: classes
                .iter()
                .any(|class| class.to_json.is_some())
                .then(|| self.by_class(&root, classes, &to_json)),
            ..Parts::default()
        })
    }

    /// A record whose fields change: its properties, in the order its JSON entry holds (an
    /// unset optional property is missing, unless the program leaves it `undefined`).
    fn host_record(&self, host: &Host) -> Result<Parts> {
        let Some(root) = host.ty.class_name() else {
            return invalid("a record held by a dynamic value must be a handle");
        };
        let Some(JsonShape::Record {
            name,
            fields: order,
            ..
        }) = host.record.and_then(|id| self.json_shapes.get(id))
        else {
            return invalid(format!("missing record shape for {root}"));
        };
        if *name != root {
            return invalid(format!("record shape {name} over {root}"));
        }
        let ranked = order.iter().any(|item| item.rank.is_some());
        let mut readable = true;
        let mut keys = String::from("let mut keys = ::std::vec::Vec::new(); ");
        let mut property = String::new();
        let mut assign = String::new();
        for item in order {
            let ir = item.ir.as_deref().unwrap_or(&item.field);
            let (ty, rust, _) = self.class_field(&root, ir)?;
            // The test for the property being present.
            let present = if let Some(bit) = &item.presence {
                let (flag_ty, flag, _) = self.class_field(&root, bit)?;
                Some(match flag_ty {
                    Scalar::F64 => format!("self.with(|o| *o.ref_{flag}() >= 0.0)"),
                    Scalar::Bool => format!("self.with(|o| *o.ref_{flag}())"),
                    _ => return invalid(format!("invalid presence field {bit}")),
                })
            } else if matches!(item.v, JsonShape::Opt { null: false, .. }) && !item.present {
                Some(format!("self.with(|o| o.ref_{rust}().is_some())"))
            } else {
                None
            };
            let rank = match &item.rank {
                Some(bit) => {
                    let (_, rank, _) = self.class_field(&root, bit)?;
                    format!("self.with(|o| *o.ref_{rank}())")
                }
                None => "-2.0_f64".to_owned(),
            };
            let key = text(&item.field);
            let push = if ranked {
                format!("keys.push(({rank}, {key})); ")
            } else {
                format!("keys.push({key}); ")
            };
            match &present {
                Some(test) => keys.push_str(&format!("if {test} {{ {push}}} ")),
                None => keys.push_str(&push),
            }
            let mut base = ty;
            while let Some(inner) = base.defined() {
                base = inner;
            }
            let read = if matches!(base, Scalar::F64 | Scalar::Bool) || base == Scalar::unit() {
                format!("self.with(|o| *o.ref_{rust}())")
            } else {
                format!("self.with(|o| o.ref_{rust}().clone())")
            };
            let value = match self.host_property(&read, ty)? {
                Some(value) => format!("return ::core::option::Option::Some({value})"),
                None => {
                    readable = false;
                    Self::unreadable(&item.field)
                }
            };
            if let Some((pattern, stored)) = Self::host_assigned(ty) {
                assign.push_str(&format!(
                    "if key == {}.as_slice() && let {pattern} = item {{ let item = {stored}; self.with_mut(|o| *o.mut_{rust}() = item); return true; }} ",
                    units(&item.field)
                ));
            }
            let test = present.map_or_else(String::new, |test| format!(" && {test}"));
            property.push_str(&format!(
                "if key == {}.as_slice(){test} {{ {value}; }} ",
                units(&item.field)
            ));
        }
        if ranked {
            keys.push_str("keys.sort_by(|a, b| a.0.total_cmp(&b.0)); keys.into_iter().map(|(_, key)| key).collect()");
        } else {
            keys.push_str("keys");
        }
        property.push_str("::core::option::Option::None");
        Ok(Parts {
            assign: (!assign.is_empty()).then(|| format!("{assign}false")),
            constructor: "\"Object\"".to_owned(),
            readable: Some(readable.to_string()),
            keys,
            property,
            inherits: "false".to_owned(),
            text: text("[object Object]"),
            ..Parts::default()
        })
    }

    /// A function value of the program. Its `name`, `length` and source text are not kept: reading
    /// a property or converting it to a string stops the program.
    fn host_function() -> Parts {
        Parts {
            // (No class can be called this.)
            constructor: "\"function\"".to_owned(),
            keys: "::std::vec::Vec::new()".to_owned(),
            // (Anything else is no property of a function.)
            property: format!(
                "if {} {{ ::core::panic!(\"reading the property {{}} of a function held by a dynamic value is unsupported\", ::std::string::String::from_utf16_lossy(key)) }} ::core::option::Option::None",
                name_test(&FUNCTION_MEMBERS.map(str::to_owned))
            ),
            inherits: "let _ = key; false".to_owned(),
            text: "::core::panic!(\"converting a function held by a dynamic value to a string is unsupported\")".to_owned(),
            ..Parts::default()
        }
    }

    /// A typed array: a view, whose elements are its properties.
    fn host_typed() -> Parts {
        let views = "self::__tsr_host_views";
        Parts {
            constructor: "self.constructor_name()".to_owned(),
            readable: Some("true".to_owned()),
            keys: "self.keys()".to_owned(),
            property: format!("self.property(key).map({DYN}::Value::Number)"),
            assign: Some(format!(
                "let ::core::option::Option::Some(index) = {views}::property_index(key) else {{ return false; }}; {views}::set(self, index, item.to_number().expect(\"the value of a typed array element is a number\")); true"
            )),
            inherits: "self.inherits(key)".to_owned(),
            text: "self.text()".to_owned(),
            ..Parts::default()
        }
    }

    fn host_date(&self) -> Result<Parts> {
        self.require_helpers(&["host_date_text"]);
        let inherited = [
            "getTime",
            "valueOf",
            "getFullYear",
            "getMonth",
            "getDate",
            "getDay",
            "getHours",
            "getMinutes",
            "getSeconds",
            "getMilliseconds",
            "toISOString",
            "toJSON",
            "toString",
            "toDateString",
            "toTimeString",
            "toLocaleString",
            "toLocaleDateString",
            "toLocaleTimeString",
            "toUTCString",
            "getTimezoneOffset",
            "setTime",
        ]
        .map(str::to_owned);
        Ok(Parts {
            constructor: "\"Date\"".to_owned(),
            keys: "::std::vec::Vec::new()".to_owned(),
            property: "::core::option::Option::None".to_owned(),
            inherits: name_test(&inherited),
            to_json: Some(format!(
                "::core::option::Option::Some(self.to_json().map_or({DYN}::Value::Null, {DYN}::Value::Text))"
            )),
            text: format!("{LOCAL}::to_string(self.time())"),
            number: Some("self.time()".to_owned()),
            ..Parts::default()
        })
    }

    fn host_collection(&self, host: &Host) -> Result<Parts> {
        let Some(root) = host.ty.class_name() else {
            return invalid("a Map or Set held by a dynamic value must be shared");
        };
        let (_, rust, _) = self.class_field(&root, "items")?;
        let map = matches!(host.kind, HostKind::Map);
        let (constructor, members): (&str, &[&str]) = if map {
            (
                "Map",
                &[
                    "size", "get", "set", "has", "delete", "clear", "forEach", "keys", "values",
                    "entries",
                ],
            )
        } else {
            (
                "Set",
                &[
                    "size", "add", "has", "delete", "clear", "forEach", "keys", "values", "entries",
                ],
            )
        };
        let members: Vec<String> = members.iter().map(|name| (*name).to_owned()).collect();
        Ok(Parts {
            constructor: format!("{constructor:?}"),
            keys: "::std::vec::Vec::new()".to_owned(),
            property: format!(
                "if key == {}.as_slice() {{ return ::core::option::Option::Some({DYN}::Value::Number(self.with(|o| o.ref_{rust}().size()))); }} ::core::option::Option::None",
                units("size")
            ),
            inherits: name_test(&members),
            text: text(&format!("[object {constructor}]")),
            json: "out.extend_from_slice(&[123, 125]); ::core::result::Result::Ok(())".to_owned(),
            ..Parts::default()
        })
    }
}
