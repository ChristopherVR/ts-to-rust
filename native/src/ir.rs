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
}

impl fmt::Display for Scalar {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::F64 => "f64",
            Self::Bool => "bool",
            Self::Bytes | Self::DataView => "&[::core::primitive::u8]",
            Self::OptionalNumber => "::core::option::Option<f64>",
            Self::Text => "::std::vec::Vec<::core::primitive::u16>",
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

printable!(Unary { Neg => "-", Positive => "+", Not => "!" });
printable!(Binary {
    Add => "+", Sub => "-", Mul => "*", Div => "/", Rem => "%",
    Lt => "<", Le => "<=", Gt => ">", Ge => ">=",
    Eq => "===" as "==", Ne => "!==" as "!=", RustEq => "==", RustNe => "!=",
    And => "&&", Or => "||",
});
printable!(Assign { Set => "=", Add => "+=", Sub => "-=", Mul => "*=", Div => "/=", Rem => "%=" });
printable!(Math { Abs => "abs", Ceil => "ceil", Floor => "floor", Sqrt => "sqrt", Trunc => "trunc", Round => "round" });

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
