use serde::Deserialize;
use std::fmt;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Module {
    pub version: u32,
    pub items: Vec<Item>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Scalar {
    F64,
    Bool,
    Bytes,
    DataView,
    OptionalNumber,
    Text,
    #[serde(rename = "optionaltext")]
    OptionalText,
    /// `number[]` / `readonly number[]`: an owned `Vec` in locals and results, a borrowed
    /// slice in parameters.
    #[serde(rename = "array:f64")]
    NumberArray,
    #[serde(rename = "array:bool")]
    BoolArray,
    #[serde(rename = "array:text")]
    TextArray,
}

impl Scalar {
    /// The element type of an array.
    pub(crate) fn element(self) -> Option<Self> {
        match self {
            Self::NumberArray => Some(Self::F64),
            Self::BoolArray => Some(Self::Bool),
            Self::TextArray => Some(Self::Text),
            _ => None,
        }
    }

    /// What a JavaScript index read of this array produces under `noUncheckedIndexedAccess`.
    pub(crate) fn optional_element(self) -> Option<Self> {
        match self {
            Self::NumberArray => Some(Self::OptionalNumber),
            Self::TextArray => Some(Self::OptionalText),
            _ => None,
        }
    }

    /// The defined value of an optional.
    pub(crate) fn defined(self) -> Option<Self> {
        match self {
            Self::OptionalNumber => Some(Self::F64),
            Self::OptionalText => Some(Self::Text),
            _ => None,
        }
    }

    /// Values that Rust moves rather than copies.
    pub(crate) fn is_owned(self) -> bool {
        matches!(
            self,
            Self::Text | Self::OptionalText | Self::NumberArray | Self::BoolArray | Self::TextArray
        )
    }

    /// The borrowed slice type an array parameter uses.
    pub(crate) fn slice(self) -> Option<String> {
        self.element().map(|element| format!("&[{element}]"))
    }
}

impl fmt::Display for Scalar {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::F64 => "f64",
            Self::Bool => "bool",
            Self::Bytes | Self::DataView => "&[::core::primitive::u8]",
            Self::OptionalNumber => "::core::option::Option<f64>",
            Self::Text => "::std::vec::Vec<::core::primitive::u16>",
            Self::OptionalText => "::core::option::Option<::std::vec::Vec<::core::primitive::u16>>",
            Self::NumberArray => "::std::vec::Vec<f64>",
            Self::BoolArray => "::std::vec::Vec<bool>",
            Self::TextArray => "::std::vec::Vec<::std::vec::Vec<::core::primitive::u16>>",
        })
    }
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
    },
    Function {
        name: String,
        exported: bool,
        params: Vec<Parameter>,
        result: Scalar,
        body: Vec<Stmt>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Parameter {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: Scalar,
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
    TextFromCodes {
        args: Vec<Expr>,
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
    },
    ByteSubarray {
        input: Box<Expr>,
        args: Vec<Expr>,
    },
    ByteLength {
        input: Box<Expr>,
    },
    ByteAt {
        input: Box<Expr>,
        index: Box<Expr>,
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
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Stmt {
    Let {
        name: String,
        #[serde(rename = "type")]
        ty: Scalar,
        mutable: bool,
        value: Expr,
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
        yes: Vec<Stmt>,
        no: Option<Vec<Stmt>>,
    },
    While {
        test: Expr,
        body: Vec<Stmt>,
    },
    /// A C-style loop. `init` runs once in a new scope, `test` (when present) runs before each
    /// iteration, and `update` runs after the body and after every `continue`.
    For {
        init: Vec<Stmt>,
        test: Option<Expr>,
        update: Vec<Stmt>,
        body: Vec<Stmt>,
    },
    /// `items.push(value)` on an owned local array, as a statement.
    Push {
        name: String,
        value: Expr,
    },
    /// `for (const name of input)` over an array or byte view. The body cannot change `input`.
    ForOf {
        name: String,
        mutable: bool,
        input: Expr,
        body: Vec<Stmt>,
    },
    Break,
    Continue,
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
printable!(Math { Abs => "abs", Ceil => "ceil", Floor => "floor", Sqrt => "sqrt", Trunc => "trunc", Round => "round" });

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
