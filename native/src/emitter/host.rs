//! The host platform layer: host APIs that are not ECMAScript (`atob`, `structuredClone`, Web
//! Crypto, ...), implemented by runtime modules under `native/src/host/` on vetted crates.
//!
//! The front end (`src/host.mjs`) lowers each use to an `Expr::Host` (or, for an operation that
//! changes a local typed array in place, a `Stmt::HostUpdate`) naming an operation of the table
//! below. A module that uses an operation embeds its runtime fragment, and the crates the
//! fragment needs are listed in the module header as `// Cargo dependency: ...` lines, which the
//! command line writes to `<output>.deps.toml`. Nothing is embedded or listed for unused APIs.

use super::{Emitter, Result, Scopes, invalid};
use crate::ir::Expr;
use crate::types::{Host, Scalar, Typed};

/// How an operation's argument is passed to its runtime function.
#[derive(Clone, Copy)]
enum Param {
    /// An owned value of the type (cloned from a place).
    Value(fn() -> Scalar),
    /// A string, borrowed as `&[u16]`.
    Text,
    /// Bytes, borrowed as `&[u8]`.
    Bytes,
    Number,
    Bool,
    /// A compile-time integer (a literal the front end computed), such as key usage bits.
    Bits,
}

/// What an operation returns.
#[derive(Clone, Copy)]
enum Returns {
    Type(fn() -> Scalar),
    /// The type of its argument at this index (`structuredClone`, `getRandomValues`).
    Argument(usize),
}

pub(crate) struct Op {
    name: &'static str,
    module: &'static str,
    /// The Rust function, or for an operation without arguments the value itself.
    function: &'static str,
    fragment: Option<&'static str>,
    params: &'static [Param],
    returns: Returns,
    /// The operation can throw (the call returns `Result`).
    pub(crate) throws: bool,
}

fn crypto() -> Scalar {
    Scalar::host(Host::Crypto)
}

fn subtle() -> Scalar {
    Scalar::host(Host::Subtle)
}

fn key() -> Scalar {
    Scalar::host(Host::CryptoKey)
}

fn text() -> Scalar {
    Scalar::Text
}

fn promised_bytes() -> Scalar {
    Scalar::promise(Scalar::typed_of(Typed::U8)).expect("a promise of bytes")
}

fn promised_key() -> Scalar {
    Scalar::promise(key()).expect("a promise of a key")
}

fn promised_bool() -> Scalar {
    Scalar::promise(Scalar::Bool).expect("a promise of a boolean")
}

fn bytes() -> Scalar {
    Scalar::typed_of(Typed::U8)
}

const BASE64: &str = "__tsr_host_base64";
const CRYPTO: &str = "__tsr_host_crypto";
const BUFFER: &str = "__tsr_host_buffer";

/// The crates a runtime fragment needs (`None` for the parts outside fragments).
type FragmentCrates = (Option<&'static str>, &'static [&'static str]);

/// The runtime modules: name, source and the crates of their fragments.
const MODULES: &[(&str, &str, &[FragmentCrates])] = &[
    (BASE64, include_str!("../host/base64.rs"), &[]),
    (BUFFER, include_str!("../host/buffer.rs"), &[]),
    (
        CRYPTO,
        include_str!("../host/crypto.rs"),
        &[
            (Some("host_random"), &[r#"getrandom = "=0.3.4""#]),
            (
                Some("host_subtle"),
                &[
                    r#"aes = "=0.8.4""#,
                    r#"cbc = { version = "=0.1.2", features = ["alloc"] }"#,
                    r#"hmac = "=0.12.1""#,
                    r#"sha1 = "=0.10.7""#,
                    r#"sha2 = "=0.10.9""#,
                ],
            ),
        ],
    ),
];

macro_rules! op {
    ($name:literal, $module:expr, $function:literal, $fragment:expr, [$($param:expr),*], $returns:expr, $throws:literal) => {
        Op {
            name: $name,
            module: $module,
            function: $function,
            fragment: $fragment,
            params: &[$($param),*],
            returns: $returns,
            throws: $throws,
        }
    };
}

use Param::{Bits, Bool, Bytes, Number, Text, Value};

const OPS: &[Op] = &[
    op!(
        "atob",
        BASE64,
        "atob",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "btoa",
        BASE64,
        "btoa",
        None,
        [Text],
        Returns::Type(text),
        true
    ),
    op!(
        "bufferFrom",
        BUFFER,
        "slice_from",
        None,
        [Value(bytes), Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "bufferRange",
        BUFFER,
        "slice_range",
        None,
        [Value(bytes), Number, Number],
        Returns::Type(bytes),
        false
    ),
    op!(
        "bufferAll",
        BUFFER,
        "all",
        None,
        [Value(bytes)],
        Returns::Type(bytes),
        false
    ),
    op!(
        "crypto",
        CRYPTO,
        "Crypto",
        None,
        [],
        Returns::Type(crypto),
        false
    ),
    op!(
        "subtle",
        CRYPTO,
        "subtle",
        None,
        [Value(crypto)],
        Returns::Type(subtle),
        false
    ),
    op!(
        "getRandomValues",
        CRYPTO,
        "random_array",
        Some("host_random"),
        [Value(crypto), Value(bytes)],
        Returns::Argument(1),
        true
    ),
    op!(
        "randomUUID",
        CRYPTO,
        "random_uuid",
        Some("host_random"),
        [Value(crypto)],
        Returns::Type(text),
        false
    ),
    op!(
        "digest",
        CRYPTO,
        "digest",
        Some("host_subtle"),
        [Value(subtle), Text, Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "importAesCbc",
        CRYPTO,
        "import_aes_cbc",
        Some("host_subtle"),
        [Value(subtle), Bytes, Bool, Bits],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "importHmac",
        CRYPTO,
        "import_hmac",
        Some("host_subtle"),
        [Value(subtle), Bytes, Text, Bool, Bits],
        Returns::Type(promised_key),
        false
    ),
    op!(
        "encryptAesCbc",
        CRYPTO,
        "encrypt_aes_cbc",
        Some("host_subtle"),
        [Value(subtle), Bytes, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "decryptAesCbc",
        CRYPTO,
        "decrypt_aes_cbc",
        Some("host_subtle"),
        [Value(subtle), Bytes, Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "signHmac",
        CRYPTO,
        "sign_hmac",
        Some("host_subtle"),
        [Value(subtle), Value(key), Bytes],
        Returns::Type(promised_bytes),
        false
    ),
    op!(
        "verifyHmac",
        CRYPTO,
        "verify_hmac",
        Some("host_subtle"),
        [Value(subtle), Value(key), Bytes, Bytes],
        Returns::Type(promised_bool),
        false
    ),
];

/// The host operation named `name`.
pub(crate) fn op(name: &str) -> Option<&'static Op> {
    OPS.iter().find(|op| op.name == name)
}

/// The in-place operations of `Stmt::HostUpdate`: the operation, its runtime and fragment, and
/// the Rust function taking the other arguments and then the typed array as a mutable slice.
const UPDATES: &[(&str, &str, &str, &[Param])] = &[(
    "getRandomValues",
    CRYPTO,
    "get_random_values",
    &[Value(crypto)],
)];

/// Whether a host operation (or in-place host operation) can throw.
pub(crate) fn throws(name: &str, update: bool) -> bool {
    if update {
        return true;
    }
    op(name).is_some_and(|op| op.throws)
}

/// Whether a type can be copied by `structuredClone` with an exact result: primitives, strings,
/// and arrays, records, dictionaries, `Map`s, `Set`s and typed arrays of them. Functions, class
/// instances (which lose their prototype), promises and host objects cannot.
fn clonable(ty: Scalar, records: &dyn Fn(&str) -> Option<Vec<Scalar>>, depth: usize) -> bool {
    if depth > 64 {
        return false;
    }
    if matches!(ty, Scalar::F64 | Scalar::Bool | Scalar::Text) || ty.typed().is_some() {
        return true;
    }
    if ty == Scalar::bigint() {
        return true;
    }
    if let Some(inner) = ty.defined() {
        return clonable(inner, records, depth + 1);
    }
    if let Some(element) = ty.element() {
        return clonable(element, records, depth + 1);
    }
    if let Some(value) = ty.dict_value() {
        return clonable(value, records, depth + 1);
    }
    if let Some(key) = ty.map_key() {
        return ty
            .map_value()
            .is_none_or(|value| clonable(value, records, depth + 1))
            && clonable(key, records, depth + 1);
    }
    if let Some(members) = ty.union_members() {
        return members
            .iter()
            .all(|member| clonable(*member, records, depth + 1));
    }
    if let Some(name) = ty.record_name() {
        return records(&name).is_some_and(|fields| {
            fields
                .iter()
                .all(|field| clonable(*field, records, depth + 1))
        });
    }
    false
}

impl Emitter<'_> {
    fn host_module(&self, module: &str) -> Result<()> {
        if self.uses_global_name(module) {
            return invalid(format!(
                "module binding conflicts with the host runtime {module}"
            ));
        }
        Ok(())
    }

    fn host_argument(&self, param: Param, arg: &Expr, scope: &Scopes) -> Result<String> {
        match param {
            Param::Value(ty) => {
                // A local array is copied (a parameter is borrowed).
                if let Expr::Variable { name } = arg
                    && let Some(local) = scope.get(name)
                    && local.ty.is_collection()
                {
                    if local.ty != ty() {
                        return invalid(format!(
                            "host argument requires {}, got {}",
                            ty(),
                            local.ty
                        ));
                    }
                    let emitted = self.emitted_name(name, scope);
                    return Ok(if local.borrowed {
                        format!("{emitted}.to_vec()")
                    } else {
                        format!("{emitted}.clone()")
                    });
                }
                self.owned_value(arg, scope)?.expect(ty(), "host argument")
            }
            Param::Text => self.text_view(arg, scope),
            Param::Bytes => self
                .expression(arg, scope)?
                .expect(Scalar::Bytes, "host byte argument"),
            Param::Number => self
                .expression(arg, scope)?
                .expect(Scalar::F64, "host number argument"),
            Param::Bool => self
                .expression(arg, scope)?
                .expect(Scalar::Bool, "host boolean argument"),
            Param::Bits => match arg {
                Expr::Literal { value, .. } if value.parse::<u32>().is_ok() => {
                    Ok(format!("{value}_u32"))
                }
                _ => invalid("host operation requires an integer literal"),
            },
        }
    }

    /// `Expr::Host`: a call of the operation's runtime function.
    pub(super) fn host_expression(
        &self,
        name: &str,
        args: &[Expr],
        scope: &Scopes,
        propagate: bool,
    ) -> Result<(Scalar, String)> {
        if name == "structuredClone" {
            return self.structured_clone(args, scope);
        }
        let Some(op) = op(name) else {
            return invalid(format!("unknown host operation {name}"));
        };
        if op.params.len() != args.len() {
            return invalid(format!(
                "host operation {name} takes {} arguments",
                op.params.len()
            ));
        }
        self.host_module(op.module)?;
        if let Some(fragment) = op.fragment {
            self.require_helpers(&[fragment]);
        }
        let result = match op.returns {
            Returns::Type(ty) => ty(),
            Returns::Argument(index) => {
                let ty = self.expression_type(&args[index], scope)?;
                if name == "getRandomValues"
                    && !matches!(ty.typed(), Some(Typed::U8 | Typed::U32 | Typed::I32))
                {
                    return invalid("getRandomValues fills an integer typed array");
                }
                ty
            }
        };
        let mut rendered = Vec::new();
        for (index, (param, arg)) in op.params.iter().zip(args).enumerate() {
            let param = match (op.returns, param) {
                // The typed array `getRandomValues` fills: whichever integer kind it is.
                (Returns::Argument(at), Param::Value(_)) if at == index => {
                    rendered.push(
                        self.owned_value(arg, scope)?
                            .expect(result, "host argument")?,
                    );
                    continue;
                }
                _ => *param,
            };
            rendered.push(self.host_argument(param, arg, scope)?);
        }
        let path = format!("self::{}::{}", op.module, op.function);
        let call = if op.params.is_empty() {
            path
        } else {
            format!("{path}({})", rendered.join(", "))
        };
        Ok((
            result,
            if op.throws && propagate {
                self.must_propagate(&call)?
            } else {
                call
            },
        ))
    }

    /// `structuredClone(value)` of a clonable value: an owned copy (values never share).
    fn structured_clone(&self, args: &[Expr], scope: &Scopes) -> Result<(Scalar, String)> {
        let [value] = args else {
            return invalid("structuredClone takes one value");
        };
        let records = |name: &str| {
            self.records
                .get(name)
                .map(|fields| fields.iter().map(|(field, _)| field.ty).collect())
        };
        let ty = self.expression_type(value, scope)?;
        if !clonable(ty, &records, 0) {
            return invalid(format!("structuredClone cannot copy {ty}"));
        }
        if let Some((place, ty)) = self.place(value, scope)? {
            // A borrowed parameter is already a reference.
            let borrowed = matches!(value, Expr::Variable { name } if scope.get(name).is_some_and(|local| local.borrowed));
            let reference = if borrowed { place } else { format!("&{place}") };
            return Ok((ty, format!("::std::borrow::ToOwned::to_owned({reference})")));
        }
        let value = self.expression(value, scope)?;
        Ok((value.ty, value.rust))
    }

    /// `Stmt::HostUpdate`: an operation changing the typed array in the local `name`.
    pub(super) fn host_update(
        &self,
        name: &str,
        op: &str,
        args: &[Expr],
        scope: &Scopes,
    ) -> Result<String> {
        let Some((_, module, function, params)) = UPDATES.iter().find(|(known, ..)| *known == op)
        else {
            return invalid(format!("unknown in-place host operation {op}"));
        };
        if params.len() != args.len() {
            return invalid(format!(
                "host operation {op} takes {} arguments",
                params.len()
            ));
        }
        self.host_module(module)?;
        self.require_helpers(&["host_random"]);
        let (emitted, ty) = self.mutable_sequence(name, scope, op)?;
        if !matches!(ty.typed(), Some(Typed::U8 | Typed::U32 | Typed::I32)) {
            return invalid("getRandomValues fills an integer typed array");
        }
        let mut rendered = Vec::new();
        for (param, arg) in params.iter().zip(args) {
            rendered.push(self.host_argument(*param, arg, scope)?);
        }
        rendered.push(format!("{emitted}.as_mut_slice()"));
        let call = format!("self::{module}::{function}({})", rendered.join(", "));
        Ok(format!("{};", self.must_propagate(&call)?))
    }

    /// The runtime modules the output uses, and the crates they need (sorted `Cargo.toml`
    /// dependency lines).
    pub(super) fn host_runtimes(&self) -> (String, Vec<&'static str>) {
        let enabled = self.helper_fragments.borrow();
        let mut out = String::new();
        let mut crates = Vec::new();
        for (module, source, fragments) in MODULES {
            if !self.output.borrow().contains(&format!("self::{module}::")) {
                continue;
            }
            out.push('\n');
            super::emit_helper(&mut out, source, &enabled, module, module);
            for (fragment, needs) in *fragments {
                if fragment.is_none_or(|fragment| enabled.contains(fragment)) {
                    crates.extend_from_slice(needs);
                }
            }
        }
        crates.sort_unstable();
        crates.dedup();
        (out, crates)
    }
}
