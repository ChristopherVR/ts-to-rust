// Converted from TypeScript by ts-to-rust.

// Builds the two XML parts every Office Open XML package (.docx, .xlsx, .pptx) starts with,
// [Content_Types].xml and _rels/.rels, with @xmldom/xmldom's DOM and XMLSerializer.

// Shapes the TypeScript had, which Rust's tools would remark on.
#![allow(
    clippy::almost_swapped,
    clippy::assign_op_pattern,
    clippy::bad_bit_mask,
    clippy::collapsible_else_if,
    clippy::collapsible_if,
    clippy::collapsible_match,
    clippy::duplicated_attributes,
    clippy::enum_variant_names,
    clippy::ineffective_bit_mask,
    clippy::large_enum_variant,
    clippy::let_and_return,
    clippy::let_unit_value,
    clippy::manual_range_contains,
    clippy::manual_swap,
    clippy::match_bool,
    clippy::match_like_matches_macro,
    clippy::match_same_arms,
    clippy::match_single_binding,
    clippy::misrefactored_assign_op,
    clippy::needless_bool,
    clippy::needless_bool_assign,
    clippy::needless_late_init,
    clippy::needless_range_loop,
    clippy::neg_cmp_op_on_partial_ord,
    clippy::never_loop,
    clippy::no_effect,
    clippy::nonminimal_bool,
    clippy::only_used_in_recursion,
    clippy::overly_complex_bool_expr,
    clippy::ptr_arg,
    clippy::redundant_closure,
    clippy::redundant_closure_call,
    clippy::redundant_pattern_matching,
    clippy::same_item_push,
    clippy::self_assignment,
    clippy::single_match,
    clippy::single_match_else,
    clippy::type_complexity,
    clippy::unit_arg,
    clippy::unit_cmp,
    clippy::unnecessary_operation,
    clippy::unnecessary_to_owned,
    clippy::unnecessary_unwrap,
    clippy::useless_let_if_seq,
    clippy::useless_vec,
    clippy::while_immutable_condition,
    dead_code,
    path_statements,
    unreachable_patterns,
    unused_assignments,
    unused_imports,
    unused_mut,
    unused_variables
)]

use self::__tsr_dict::Dict;
use self::__tsr_error::Error;
use self::__tsr_object::Handle;
use self::__tsr_symbol::Symbol;

/// The UTF-16 code units of a string literal, as JavaScript stores text.
macro_rules! js {
    ($text:literal) => {{
        const UNITS: &[u16] = &__tsr_utf16::<{ __tsr_utf16_len($text) }>($text);
        UNITS
    }};
}

const fn __tsr_utf16_len(text: &str) -> usize {
    let bytes = text.as_bytes();
    let (mut at, mut len) = (0, 0);
    while at < bytes.len() {
        // A character of four bytes takes two units; the later bytes of a character take none.
        len += if bytes[at] >= 0xF0 {
            2
        } else if bytes[at] & 0xC0 == 0x80 {
            0
        } else {
            1
        };
        at += 1;
    }
    len
}

const fn __tsr_utf16<const LEN: usize>(text: &str) -> [u16; LEN] {
    let bytes = text.as_bytes();
    let mut units = [0; LEN];
    let (mut at, mut len) = (0, 0);
    while at < bytes.len() {
        let first = bytes[at] as u32;
        let (size, mut code) = match first {
            0..=0x7F => (1, first),
            0x80..=0xDF => (2, first & 0x1F),
            0xE0..=0xEF => (3, first & 0x0F),
            _ => (4, first & 0x07),
        };
        let mut next = 1;
        while next < size {
            code = code << 6 | (bytes[at + next] & 0x3F) as u32;
            next += 1;
        }
        if code > 0xFFFF {
            units[len] = (0xD800 + ((code - 0x1_0000) >> 10)) as u16;
            units[len + 1] = (0xDC00 + ((code - 0x1_0000) & 0x3FF)) as u16;
            len += 2;
        } else {
            units[len] = code as u16;
            len += 1;
        }
        at += size;
    }
    units
}

/// The parts of a template or a `+` of strings, joined from left to right.
macro_rules! join_text {
    ($first:expr $(, $part:expr)+ $(,)?) => {{
        // (Text of its own is added to where it is, borrowed text is copied first.)
        let mut text: Vec<u16> = Into::into($first);
        $(text.extend_from_slice(&$part);)+
        text
    }};
}

#[derive(Clone, Debug, PartialEq)]
pub struct Part {
    pub name: Vec<u16>,
    pub content_type: Vec<u16>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Tuple3 {
    pub _0: Option<Vec<u16>>,
    pub _1: Option<Option<Vec<u16>>>,
    pub _2: Option<Vec<u16>>,
}

/// A shared handle to an instance of a class in the `JsError` hierarchy.
pub type JsError = Handle<JsErrorTsrObject>;
pub type DOMException = JsError;

/// Instances of the `JsError` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum JsErrorTsrObject {
    DOMException {
        name: Vec<u16>,
        message: Vec<u16>,
        tsr_own_message: bool,
        tsr_stack: Option<Vec<u16>>,
        tsr_cause: Option<Error>,
    },
}

impl JsErrorTsrObject {
    pub fn ref_name(&self) -> &Vec<u16> {
        match self {
            Self::DOMException { name, .. } => name,
        }
    }
    pub fn mut_name(&mut self) -> &mut Vec<u16> {
        match self {
            Self::DOMException { name, .. } => name,
        }
    }
    pub fn ref_message(&self) -> &Vec<u16> {
        match self {
            Self::DOMException { message, .. } => message,
        }
    }
    pub fn mut_message(&mut self) -> &mut Vec<u16> {
        match self {
            Self::DOMException { message, .. } => message,
        }
    }
    pub fn ref_tsr_own_message(&self) -> &bool {
        match self {
            Self::DOMException {
                tsr_own_message, ..
            } => tsr_own_message,
        }
    }
    pub fn mut_tsr_own_message(&mut self) -> &mut bool {
        match self {
            Self::DOMException {
                tsr_own_message, ..
            } => tsr_own_message,
        }
    }
    pub fn ref_tsr_stack(&self) -> &Option<Vec<u16>> {
        match self {
            Self::DOMException { tsr_stack, .. } => tsr_stack,
        }
    }
    pub fn mut_tsr_stack(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::DOMException { tsr_stack, .. } => tsr_stack,
        }
    }
    pub fn ref_tsr_cause(&self) -> &Option<Error> {
        match self {
            Self::DOMException { tsr_cause, .. } => tsr_cause,
        }
    }
    pub fn mut_tsr_cause(&mut self) -> &mut Option<Error> {
        match self {
            Self::DOMException { tsr_cause, .. } => tsr_cause,
        }
    }
}

impl __tsr_object::Object for JsErrorTsrObject {}

const CONTENT_TYPES_NS: &[u16] =
    js!("http://schemas.openxmlformats.org/package/2006/content-types");

const RELATIONSHIPS_NS: &[u16] =
    js!("http://schemas.openxmlformats.org/package/2006/relationships");

const OFFICE_DOCUMENT: &[u16] =
    js!("http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument");

const CORE_PROPERTIES: &[u16] =
    js!("http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties");

const DECLARATION: &[u16] = js!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n");

pub fn content_types(parts: &[Part]) -> Result<Vec<u16>, Error> {
    let doc: Node = dom_implementation_create_document(
        &dom_implementation_new(),
        &(Some(CONTENT_TYPES_NS.to_vec())),
        &(Some(js!("Types").to_vec())),
        Some(None),
    )?;
    let types: Node = doc
        .with(|o| o.ref_document_element().clone())
        .expect("value is not undefined")
        .expect("value is not undefined");
    let defaults: Vec<Vec<Vec<u16>>> = vec![
        vec![
            js!("rels").to_vec(),
            js!("application/vnd.openxmlformats-package.relationships+xml").to_vec(),
        ],
        vec![js!("xml").to_vec(), js!("application/xml").to_vec()],
    ];
    for entry0 in defaults.as_slice().iter() {
        let extension: Vec<u16> =
            __tsr_array_ops::at(entry0, 0_f64).expect("value is not undefined");
        let content_type: Vec<u16> =
            __tsr_array_ops::at(entry0, 1_f64).expect("value is not undefined");
        let entry: Node = document_create_element_ns(
            &doc,
            &(Some(CONTENT_TYPES_NS.to_vec())),
            &(js!("Default").to_vec()),
        )?;
        element_set_attribute(&entry, js!("Extension").to_vec(), &extension)?;
        element_set_attribute(&entry, js!("ContentType").to_vec(), &content_type)?;
        node_append_child(&types, &entry)?;
    }
    for part in parts.iter() {
        let entry: Node = document_create_element_ns(
            &doc,
            &(Some(CONTENT_TYPES_NS.to_vec())),
            &(js!("Override").to_vec()),
        )?;
        element_set_attribute(&entry, js!("PartName").to_vec(), &part.name)?;
        element_set_attribute(&entry, js!("ContentType").to_vec(), &part.content_type)?;
        node_append_child(&types, &entry)?;
    }
    Ok(join_text!(
        DECLARATION.to_vec(),
        xml_serializer_serialize_to_string(&xml_serializer_new(), &doc, None)?
    ))
}

pub use self::content_types as contentTypes;

pub fn package_relationships(main_part: Vec<u16>, title: Vec<u16>) -> Result<Vec<u16>, Error> {
    let doc: Node = dom_implementation_create_document(
        &dom_implementation_new(),
        &(Some(RELATIONSHIPS_NS.to_vec())),
        &(Some(js!("Relationships").to_vec())),
        Some(None),
    )?;
    let root: Node = doc
        .with(|o| o.ref_document_element().clone())
        .expect("value is not undefined")
        .expect("value is not undefined");
    node_append_child(
        &root,
        &document_create_comment(&doc, &(join_text!(js!(" "), title, js!(" "))))?,
    )?;
    let targets: Vec<Vec<Vec<u16>>> = vec![
        vec![OFFICE_DOCUMENT.to_vec(), main_part.clone()],
        vec![CORE_PROPERTIES.to_vec(), js!("/docProps/core.xml").to_vec()],
    ];
    for (index_0, item_0) in targets.as_slice().iter().enumerate() {
        let entry = item_0;
        let index: f64 = index_0 as f64;
        {
            let type_: Vec<u16> =
                __tsr_array_ops::at(entry, 0_f64).expect("value is not undefined");
            let target: Vec<u16> =
                __tsr_array_ops::at(entry, 1_f64).expect("value is not undefined");
            let relationship: Node = document_create_element_ns(
                &doc,
                &(Some(RELATIONSHIPS_NS.to_vec())),
                &(js!("Relationship").to_vec()),
            )?;
            element_set_attribute(
                &relationship,
                js!("Id").to_vec(),
                &(join_text!(js!("rId"), __tsr_int_ops::number_text(index + 1.0))),
            )?;
            element_set_attribute(&relationship, js!("Type").to_vec(), &type_)?;
            element_set_attribute(
                &relationship,
                js!("Target").to_vec(),
                &(__tsr_text_ops::slice(target.as_slice(), 1.0, ::core::primitive::f64::INFINITY)),
            )?;
            node_append_child(&root, &relationship)?;
        }
    }
    Ok(join_text!(
        DECLARATION.to_vec(),
        xml_serializer_serialize_to_string(&xml_serializer_new(), &doc, None)?
    ))
}

pub use self::package_relationships as packageRelationships;

pub fn word_package(title: Vec<u16>) -> Result<Vec<u16>, Error> {
    let parts: Vec<Part> = vec![
        Part {
            name: js!("/word/document.xml").to_vec(),
            content_type: js!(
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
            )
            .to_vec(),
        },
        Part {
            name: js!("/word/styles.xml").to_vec(),
            content_type: js!(
                "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"
            )
            .to_vec(),
        },
        Part {
            name: js!("/docProps/core.xml").to_vec(),
            content_type: js!("application/vnd.openxmlformats-package.core-properties+xml")
                .to_vec(),
        },
    ];
    Ok(join_text!(
        js!("[Content_Types].xml\n"),
        content_types(parts.as_slice())?,
        js!("\n\n_rels/.rels\n"),
        package_relationships(js!("/word/document.xml").to_vec(), title)?
    ))
}

pub use self::word_package as wordPackage;

const WORDPROCESSING_NS: &[u16] =
    js!("http://schemas.openxmlformats.org/wordprocessingml/2006/main");

// A word/document.xml-like part with `paragraphs` paragraphs of runs and text: the benchmark.
pub fn document_part(paragraphs: f64) -> Result<Vec<u16>, Error> {
    let doc: Node = dom_implementation_create_document(
        &dom_implementation_new(),
        &(Some(WORDPROCESSING_NS.to_vec())),
        &(Some(js!("w:document").to_vec())),
        Some(None),
    )?;
    let body: Node = document_create_element_ns(
        &doc,
        &(Some(WORDPROCESSING_NS.to_vec())),
        &(js!("w:body").to_vec()),
    )?;
    node_append_child(
        &doc.with(|o| o.ref_document_element().clone())
            .expect("value is not undefined")
            .expect("value is not undefined"),
        &body,
    )?;
    {
        let mut i: f64 = 0.0;
        while i < paragraphs {
            let paragraph: Node = document_create_element_ns(
                &doc,
                &(Some(WORDPROCESSING_NS.to_vec())),
                &(js!("w:p").to_vec()),
            )?;
            element_set_attribute(
                &paragraph,
                js!("w:rsidR").to_vec(),
                &(join_text!(
                    js!("00"),
                    __tsr_int_ops::number_text((i * 7919.0) % 1000000.0)
                )),
            )?;
            {
                let mut r: i32 = 0_i32;
                while i64::from(r) < 3_i64 {
                    let run: Node = document_create_element_ns(
                        &doc,
                        &(Some(WORDPROCESSING_NS.to_vec())),
                        &(js!("w:r").to_vec()),
                    )?;
                    let text: Node = document_create_element_ns(
                        &doc,
                        &(Some(WORDPROCESSING_NS.to_vec())),
                        &(js!("w:t").to_vec()),
                    )?;
                    if i64::from(r) == 1_i64 {
                        element_set_attribute(
                            &text,
                            js!("xml:space").to_vec(),
                            &(js!("preserve").to_vec()),
                        )?;
                    }
                    node_append_child(
                        &text,
                        &document_create_text_node(
                            &doc,
                            &(Some(join_text!(
                                js!("Paragraph "),
                                __tsr_int_ops::number_text(i),
                                js!(", run "),
                                __tsr_int_ops::number_text(f64::from(r)),
                                js!(": <tags> & \"quotes\" ")
                            ))),
                        )?,
                    )?;
                    node_append_child(&run, &text)?;
                    node_append_child(&paragraph, &run)?;
                    r += 1_i32;
                }
            }
            node_append_child(&body, &paragraph)?;
            i += 1.0;
        }
    }
    Ok(join_text!(
        DECLARATION.to_vec(),
        xml_serializer_serialize_to_string(&xml_serializer_new(), &doc, None)?
    ))
}

pub use self::document_part as documentPart;

fn node_insert_before_dyn(this: &Node, a0: &Node, a1: Option<Node>) -> Result<Node, Error> {
    if this.with(|o| matches!(o, NodeTsrObject::Document { .. })) {
        return document_insert_before(this, a0, a1);
    }
    node_insert_before(this, a0, a1)
}

fn node_remove_child_dyn(this: &Node, a0: &Node) -> Result<Node, Error> {
    if this.with(|o| matches!(o, NodeTsrObject::Document { .. })) {
        return document_remove_child(this, a0);
    }
    node_remove_child(this, a0)
}

fn node_set_node_value_dyn(this: &Node, a0: &Option<Vec<u16>>) {
    if this.with(|o| {
        matches!(
            o,
            NodeTsrObject::CharacterData { .. }
                | NodeTsrObject::Text { .. }
                | NodeTsrObject::Comment { .. }
                | NodeTsrObject::CDATASection { .. }
                | NodeTsrObject::ProcessingInstruction { .. }
        )
    }) {
        character_data_set_node_value(this, a0);
        return;
    }
    node_set_node_value(this, a0);
}

fn node_get_data_dyn(this: &Node) -> Option<Option<Vec<u16>>> {
    if this.with(|o| {
        matches!(
            o,
            NodeTsrObject::CharacterData { .. }
                | NodeTsrObject::Text { .. }
                | NodeTsrObject::Comment { .. }
                | NodeTsrObject::CDATASection { .. }
                | NodeTsrObject::ProcessingInstruction { .. }
        )
    }) {
        return Some(Some(character_data_get_data(this)));
    }
    node_get_data(this)
}

#[path = "package_parts/runtime/error.rs"]
pub mod __tsr_error;

static __TSR_REGEX_0: ::std::sync::LazyLock<__tsr_regex::Regex> =
    ::std::sync::LazyLock::new(|| __tsr_regex::Regex {
        source: ::std::borrow::Cow::Borrowed(&[
            94, 91, 95, 97, 45, 122, 65, 45, 90, 92, 120, 67, 48, 45, 92, 120, 68, 54, 92, 120, 68,
            56, 45, 92, 120, 70, 54, 92, 120, 70, 56, 45, 92, 117, 48, 50, 70, 70, 92, 117, 48, 51,
            55, 48, 45, 92, 117, 49, 70, 70, 70, 92, 117, 50, 48, 48, 67, 45, 92, 117, 50, 48, 48,
            68, 92, 117, 50, 48, 55, 48, 45, 92, 117, 50, 49, 56, 70, 92, 117, 50, 67, 48, 48, 45,
            92, 117, 50, 70, 69, 70, 92, 117, 51, 48, 48, 49, 45, 92, 117, 68, 55, 70, 70, 92, 117,
            70, 57, 48, 48, 45, 92, 117, 70, 68, 67, 70, 92, 117, 70, 68, 70, 48, 45, 92, 117, 70,
            70, 70, 68, 92, 117, 123, 49, 48, 48, 48, 48, 125, 45, 92, 117, 123, 49, 48, 70, 70,
            70, 70, 125, 93, 91, 95, 97, 45, 122, 65, 45, 90, 92, 120, 67, 48, 45, 92, 120, 68, 54,
            92, 120, 68, 56, 45, 92, 120, 70, 54, 92, 120, 70, 56, 45, 92, 117, 48, 50, 70, 70, 92,
            117, 48, 51, 55, 48, 45, 92, 117, 49, 70, 70, 70, 92, 117, 50, 48, 48, 67, 45, 92, 117,
            50, 48, 48, 68, 92, 117, 50, 48, 55, 48, 45, 92, 117, 50, 49, 56, 70, 92, 117, 50, 67,
            48, 48, 45, 92, 117, 50, 70, 69, 70, 92, 117, 51, 48, 48, 49, 45, 92, 117, 68, 55, 70,
            70, 92, 117, 70, 57, 48, 48, 45, 92, 117, 70, 68, 67, 70, 92, 117, 70, 68, 70, 48, 45,
            92, 117, 70, 70, 70, 68, 92, 117, 123, 49, 48, 48, 48, 48, 125, 45, 92, 117, 123, 49,
            48, 70, 70, 70, 70, 125, 45, 46, 48, 45, 57, 92, 120, 66, 55, 92, 117, 48, 51, 48, 48,
            45, 92, 117, 48, 51, 54, 70, 92, 117, 50, 48, 51, 70, 45, 92, 117, 50, 48, 52, 48, 93,
            42, 40, 63, 58, 58, 91, 95, 97, 45, 122, 65, 45, 90, 92, 120, 67, 48, 45, 92, 120, 68,
            54, 92, 120, 68, 56, 45, 92, 120, 70, 54, 92, 120, 70, 56, 45, 92, 117, 48, 50, 70, 70,
            92, 117, 48, 51, 55, 48, 45, 92, 117, 49, 70, 70, 70, 92, 117, 50, 48, 48, 67, 45, 92,
            117, 50, 48, 48, 68, 92, 117, 50, 48, 55, 48, 45, 92, 117, 50, 49, 56, 70, 92, 117, 50,
            67, 48, 48, 45, 92, 117, 50, 70, 69, 70, 92, 117, 51, 48, 48, 49, 45, 92, 117, 68, 55,
            70, 70, 92, 117, 70, 57, 48, 48, 45, 92, 117, 70, 68, 67, 70, 92, 117, 70, 68, 70, 48,
            45, 92, 117, 70, 70, 70, 68, 92, 117, 123, 49, 48, 48, 48, 48, 125, 45, 92, 117, 123,
            49, 48, 70, 70, 70, 70, 125, 93, 91, 95, 97, 45, 122, 65, 45, 90, 92, 120, 67, 48, 45,
            92, 120, 68, 54, 92, 120, 68, 56, 45, 92, 120, 70, 54, 92, 120, 70, 56, 45, 92, 117,
            48, 50, 70, 70, 92, 117, 48, 51, 55, 48, 45, 92, 117, 49, 70, 70, 70, 92, 117, 50, 48,
            48, 67, 45, 92, 117, 50, 48, 48, 68, 92, 117, 50, 48, 55, 48, 45, 92, 117, 50, 49, 56,
            70, 92, 117, 50, 67, 48, 48, 45, 92, 117, 50, 70, 69, 70, 92, 117, 51, 48, 48, 49, 45,
            92, 117, 68, 55, 70, 70, 92, 117, 70, 57, 48, 48, 45, 92, 117, 70, 68, 67, 70, 92, 117,
            70, 68, 70, 48, 45, 92, 117, 70, 70, 70, 68, 92, 117, 123, 49, 48, 48, 48, 48, 125, 45,
            92, 117, 123, 49, 48, 70, 70, 70, 70, 125, 45, 46, 48, 45, 57, 92, 120, 66, 55, 92,
            117, 48, 51, 48, 48, 45, 92, 117, 48, 51, 54, 70, 92, 117, 50, 48, 51, 70, 45, 92, 117,
            50, 48, 52, 48, 93, 42, 41, 63, 36,
        ]),
        flags: ::std::borrow::Cow::Borrowed("u"),
        global: false,
        sticky: false,
        unicode: true,
        groups: 0,
        names: ::std::sync::Arc::from(vec![]),
        node: __tsr_regex::Node::Seq(vec![
            __tsr_regex::Node::LineStart(false),
            __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                (65, 90),
                (95, 95),
                (97, 122),
                (192, 214),
                (216, 246),
                (248, 767),
                (880, 8191),
                (8204, 8205),
                (8304, 8591),
                (11264, 12271),
                (12289, 55295),
                (63744, 64975),
                (65008, 65533),
                (65536, 1114111),
            ])),
            __tsr_regex::Node::Repeat {
                min: 0,
                max: 4294967295,
                greedy: true,
                first: 1,
                count: 0,
                body: Box::new(__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                    (45, 46),
                    (48, 57),
                    (65, 90),
                    (95, 95),
                    (97, 122),
                    (183, 183),
                    (192, 214),
                    (216, 246),
                    (248, 8191),
                    (8204, 8205),
                    (8255, 8256),
                    (8304, 8591),
                    (11264, 12271),
                    (12289, 55295),
                    (63744, 64975),
                    (65008, 65533),
                    (65536, 1114111),
                ]))),
            },
            __tsr_regex::Node::Repeat {
                min: 0,
                max: 1,
                greedy: true,
                first: 1,
                count: 0,
                body: Box::new(__tsr_regex::Node::Seq(vec![
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(58, 58)])),
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                        (65, 90),
                        (95, 95),
                        (97, 122),
                        (192, 214),
                        (216, 246),
                        (248, 767),
                        (880, 8191),
                        (8204, 8205),
                        (8304, 8591),
                        (11264, 12271),
                        (12289, 55295),
                        (63744, 64975),
                        (65008, 65533),
                        (65536, 1114111),
                    ])),
                    __tsr_regex::Node::Repeat {
                        min: 0,
                        max: 4294967295,
                        greedy: true,
                        first: 1,
                        count: 0,
                        body: Box::new(__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                            (45, 46),
                            (48, 57),
                            (65, 90),
                            (95, 95),
                            (97, 122),
                            (183, 183),
                            (192, 214),
                            (216, 246),
                            (248, 8191),
                            (8204, 8205),
                            (8255, 8256),
                            (8304, 8591),
                            (11264, 12271),
                            (12289, 55295),
                            (63744, 64975),
                            (65008, 65533),
                            (65536, 1114111),
                        ]))),
                    },
                ])),
            },
            __tsr_regex::Node::LineEnd(false),
        ]),
    });

static __TSR_REGEX_1: ::std::sync::LazyLock<__tsr_regex::Regex> =
    ::std::sync::LazyLock::new(|| __tsr_regex::Regex {
        source: ::std::borrow::Cow::Borrowed(&[91, 60, 62, 38, 34, 92, 116, 92, 110, 92, 114, 93]),
        flags: ::std::borrow::Cow::Borrowed("g"),
        global: true,
        sticky: false,
        unicode: false,
        groups: 0,
        names: ::std::sync::Arc::from(vec![]),
        node: __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
            (9, 10),
            (13, 13),
            (34, 34),
            (38, 38),
            (60, 60),
            (62, 62),
        ])),
    });

static __TSR_REGEX_2: ::std::sync::LazyLock<__tsr_regex::Regex> =
    ::std::sync::LazyLock::new(|| __tsr_regex::Regex {
        source: ::std::borrow::Cow::Borrowed(&[
            94, 91, 58, 95, 97, 45, 122, 65, 45, 90, 92, 120, 67, 48, 45, 92, 120, 68, 54, 92, 120,
            68, 56, 45, 92, 120, 70, 54, 92, 120, 70, 56, 45, 92, 117, 48, 50, 70, 70, 92, 117, 48,
            51, 55, 48, 45, 92, 117, 49, 70, 70, 70, 92, 117, 50, 48, 48, 67, 45, 92, 117, 50, 48,
            48, 68, 92, 117, 50, 48, 55, 48, 45, 92, 117, 50, 49, 56, 70, 92, 117, 50, 67, 48, 48,
            45, 92, 117, 50, 70, 69, 70, 92, 117, 51, 48, 48, 49, 45, 92, 117, 68, 55, 70, 70, 92,
            117, 70, 57, 48, 48, 45, 92, 117, 70, 68, 67, 70, 92, 117, 70, 68, 70, 48, 45, 92, 117,
            70, 70, 70, 68, 92, 117, 123, 49, 48, 48, 48, 48, 125, 45, 92, 117, 123, 49, 48, 70,
            70, 70, 70, 125, 93, 91, 58, 95, 97, 45, 122, 65, 45, 90, 92, 120, 67, 48, 45, 92, 120,
            68, 54, 92, 120, 68, 56, 45, 92, 120, 70, 54, 92, 120, 70, 56, 45, 92, 117, 48, 50, 70,
            70, 92, 117, 48, 51, 55, 48, 45, 92, 117, 49, 70, 70, 70, 92, 117, 50, 48, 48, 67, 45,
            92, 117, 50, 48, 48, 68, 92, 117, 50, 48, 55, 48, 45, 92, 117, 50, 49, 56, 70, 92, 117,
            50, 67, 48, 48, 45, 92, 117, 50, 70, 69, 70, 92, 117, 51, 48, 48, 49, 45, 92, 117, 68,
            55, 70, 70, 92, 117, 70, 57, 48, 48, 45, 92, 117, 70, 68, 67, 70, 92, 117, 70, 68, 70,
            48, 45, 92, 117, 70, 70, 70, 68, 92, 117, 123, 49, 48, 48, 48, 48, 125, 45, 92, 117,
            123, 49, 48, 70, 70, 70, 70, 125, 45, 46, 48, 45, 57, 92, 120, 66, 55, 92, 117, 48, 51,
            48, 48, 45, 92, 117, 48, 51, 54, 70, 92, 117, 50, 48, 51, 70, 45, 92, 117, 50, 48, 52,
            48, 93, 42, 36,
        ]),
        flags: ::std::borrow::Cow::Borrowed("u"),
        global: false,
        sticky: false,
        unicode: true,
        groups: 0,
        names: ::std::sync::Arc::from(vec![]),
        node: __tsr_regex::Node::Seq(vec![
            __tsr_regex::Node::LineStart(false),
            __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                (58, 58),
                (65, 90),
                (95, 95),
                (97, 122),
                (192, 214),
                (216, 246),
                (248, 767),
                (880, 8191),
                (8204, 8205),
                (8304, 8591),
                (11264, 12271),
                (12289, 55295),
                (63744, 64975),
                (65008, 65533),
                (65536, 1114111),
            ])),
            __tsr_regex::Node::Repeat {
                min: 0,
                max: 4294967295,
                greedy: true,
                first: 1,
                count: 0,
                body: Box::new(__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                    (45, 46),
                    (48, 58),
                    (65, 90),
                    (95, 95),
                    (97, 122),
                    (183, 183),
                    (192, 214),
                    (216, 246),
                    (248, 8191),
                    (8204, 8205),
                    (8255, 8256),
                    (8304, 8591),
                    (11264, 12271),
                    (12289, 55295),
                    (63744, 64975),
                    (65008, 65533),
                    (65536, 1114111),
                ]))),
            },
            __tsr_regex::Node::LineEnd(false),
        ]),
    });

static __TSR_REGEX_3: ::std::sync::LazyLock<__tsr_regex::Regex> =
    ::std::sync::LazyLock::new(|| __tsr_regex::Regex {
        source: ::std::borrow::Cow::Borrowed(&[
            94, 91, 95, 97, 45, 122, 65, 45, 90, 92, 120, 67, 48, 45, 92, 120, 68, 54, 92, 120, 68,
            56, 45, 92, 120, 70, 54, 92, 120, 70, 56, 45, 92, 117, 48, 50, 70, 70, 92, 117, 48, 51,
            55, 48, 45, 92, 117, 49, 70, 70, 70, 92, 117, 50, 48, 48, 67, 45, 92, 117, 50, 48, 48,
            68, 92, 117, 50, 48, 55, 48, 45, 92, 117, 50, 49, 56, 70, 92, 117, 50, 67, 48, 48, 45,
            92, 117, 50, 70, 69, 70, 92, 117, 51, 48, 48, 49, 45, 92, 117, 68, 55, 70, 70, 92, 117,
            70, 57, 48, 48, 45, 92, 117, 70, 68, 67, 70, 92, 117, 70, 68, 70, 48, 45, 92, 117, 70,
            70, 70, 68, 92, 117, 123, 49, 48, 48, 48, 48, 125, 45, 92, 117, 123, 49, 48, 70, 70,
            70, 70, 125, 93, 91, 95, 97, 45, 122, 65, 45, 90, 92, 120, 67, 48, 45, 92, 120, 68, 54,
            92, 120, 68, 56, 45, 92, 120, 70, 54, 92, 120, 70, 56, 45, 92, 117, 48, 50, 70, 70, 92,
            117, 48, 51, 55, 48, 45, 92, 117, 49, 70, 70, 70, 92, 117, 50, 48, 48, 67, 45, 92, 117,
            50, 48, 48, 68, 92, 117, 50, 48, 55, 48, 45, 92, 117, 50, 49, 56, 70, 92, 117, 50, 67,
            48, 48, 45, 92, 117, 50, 70, 69, 70, 92, 117, 51, 48, 48, 49, 45, 92, 117, 68, 55, 70,
            70, 92, 117, 70, 57, 48, 48, 45, 92, 117, 70, 68, 67, 70, 92, 117, 70, 68, 70, 48, 45,
            92, 117, 70, 70, 70, 68, 92, 117, 123, 49, 48, 48, 48, 48, 125, 45, 92, 117, 123, 49,
            48, 70, 70, 70, 70, 125, 45, 46, 48, 45, 57, 92, 120, 66, 55, 92, 117, 48, 51, 48, 48,
            45, 92, 117, 48, 51, 54, 70, 92, 117, 50, 48, 51, 70, 45, 92, 117, 50, 48, 52, 48, 93,
            42, 36,
        ]),
        flags: ::std::borrow::Cow::Borrowed("u"),
        global: false,
        sticky: false,
        unicode: true,
        groups: 0,
        names: ::std::sync::Arc::from(vec![]),
        node: __tsr_regex::Node::Seq(vec![
            __tsr_regex::Node::LineStart(false),
            __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                (65, 90),
                (95, 95),
                (97, 122),
                (192, 214),
                (216, 246),
                (248, 767),
                (880, 8191),
                (8204, 8205),
                (8304, 8591),
                (11264, 12271),
                (12289, 55295),
                (63744, 64975),
                (65008, 65533),
                (65536, 1114111),
            ])),
            __tsr_regex::Node::Repeat {
                min: 0,
                max: 4294967295,
                greedy: true,
                first: 1,
                count: 0,
                body: Box::new(__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                    (45, 46),
                    (48, 57),
                    (65, 90),
                    (95, 95),
                    (97, 122),
                    (183, 183),
                    (192, 214),
                    (216, 246),
                    (248, 8191),
                    (8204, 8205),
                    (8255, 8256),
                    (8304, 8591),
                    (11264, 12271),
                    (12289, 55295),
                    (63744, 64975),
                    (65008, 65533),
                    (65536, 1114111),
                ]))),
            },
            __tsr_regex::Node::LineEnd(false),
        ]),
    });

static __TSR_REGEX_4: ::std::sync::LazyLock<__tsr_regex::Regex> =
    ::std::sync::LazyLock::new(|| __tsr_regex::Regex {
        source: ::std::borrow::Cow::Borrowed(&[
            91, 94, 45, 92, 120, 48, 57, 92, 120, 48, 65, 92, 120, 48, 68, 92, 120, 50, 48, 45, 92,
            120, 50, 67, 92, 120, 50, 69, 45, 92, 117, 68, 55, 70, 70, 92, 117, 69, 48, 48, 48, 45,
            92, 117, 70, 70, 70, 68, 92, 117, 123, 49, 48, 48, 48, 48, 125, 45, 92, 117, 123, 49,
            48, 70, 70, 70, 70, 125, 93,
        ]),
        flags: ::std::borrow::Cow::Borrowed("u"),
        global: false,
        sticky: false,
        unicode: true,
        groups: 0,
        names: ::std::sync::Arc::from(vec![]),
        node: __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
            (0, 8),
            (11, 12),
            (14, 31),
            (55296, 57343),
            (65534, 65535),
        ])),
    });

static __TSR_REGEX_5: ::std::sync::LazyLock<__tsr_regex::Regex> =
    ::std::sync::LazyLock::new(|| __tsr_regex::Regex {
        source: ::std::borrow::Cow::Borrowed(&[
            94, 40, 63, 58, 34, 91, 92, 120, 50, 48, 92, 120, 48, 68, 92, 120, 48, 65, 97, 45, 122,
            65, 45, 90, 48, 45, 57, 45, 39, 40, 41, 43, 44, 46, 47, 58, 61, 63, 59, 33, 42, 35, 64,
            36, 95, 37, 93, 42, 34, 124, 39, 91, 92, 120, 50, 48, 92, 120, 48, 68, 92, 120, 48, 65,
            97, 45, 122, 65, 45, 90, 48, 45, 57, 45, 40, 41, 43, 44, 46, 47, 58, 61, 63, 59, 33,
            42, 35, 64, 36, 95, 37, 93, 42, 39, 41, 36,
        ]),
        flags: ::std::borrow::Cow::Borrowed("u"),
        global: false,
        sticky: false,
        unicode: true,
        groups: 0,
        names: ::std::sync::Arc::from(vec![]),
        node: __tsr_regex::Node::Seq(vec![
            __tsr_regex::Node::LineStart(false),
            __tsr_regex::Node::Alt(vec![
                __tsr_regex::Node::Seq(vec![
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(34, 34)])),
                    __tsr_regex::Node::Repeat {
                        min: 0,
                        max: 4294967295,
                        greedy: true,
                        first: 1,
                        count: 0,
                        body: Box::new(__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                            (10, 10),
                            (13, 13),
                            (32, 33),
                            (35, 37),
                            (39, 59),
                            (61, 61),
                            (63, 90),
                            (95, 95),
                            (97, 122),
                        ]))),
                    },
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(34, 34)])),
                ]),
                __tsr_regex::Node::Seq(vec![
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(39, 39)])),
                    __tsr_regex::Node::Repeat {
                        min: 0,
                        max: 4294967295,
                        greedy: true,
                        first: 1,
                        count: 0,
                        body: Box::new(__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                            (10, 10),
                            (13, 13),
                            (32, 33),
                            (35, 37),
                            (40, 59),
                            (61, 61),
                            (63, 90),
                            (95, 95),
                            (97, 122),
                        ]))),
                    },
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(39, 39)])),
                ]),
            ]),
            __tsr_regex::Node::LineEnd(false),
        ]),
    });

static __TSR_REGEX_6: ::std::sync::LazyLock<__tsr_regex::Regex> =
    ::std::sync::LazyLock::new(|| __tsr_regex::Regex {
        source: ::std::borrow::Cow::Borrowed(&[
            94, 40, 63, 58, 34, 91, 94, 34, 93, 42, 34, 124, 39, 91, 94, 39, 93, 42, 39, 41, 36,
        ]),
        flags: ::std::borrow::Cow::Borrowed("u"),
        global: false,
        sticky: false,
        unicode: true,
        groups: 0,
        names: ::std::sync::Arc::from(vec![]),
        node: __tsr_regex::Node::Seq(vec![
            __tsr_regex::Node::LineStart(false),
            __tsr_regex::Node::Alt(vec![
                __tsr_regex::Node::Seq(vec![
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(34, 34)])),
                    __tsr_regex::Node::Repeat {
                        min: 0,
                        max: 4294967295,
                        greedy: true,
                        first: 1,
                        count: 0,
                        body: Box::new(__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                            (0, 33),
                            (35, 1114111),
                        ]))),
                    },
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(34, 34)])),
                ]),
                __tsr_regex::Node::Seq(vec![
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(39, 39)])),
                    __tsr_regex::Node::Repeat {
                        min: 0,
                        max: 4294967295,
                        greedy: true,
                        first: 1,
                        count: 0,
                        body: Box::new(__tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
                            (0, 38),
                            (40, 1114111),
                        ]))),
                    },
                    __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[(39, 39)])),
                ]),
            ]),
            __tsr_regex::Node::LineEnd(false),
        ]),
    });

static __TSR_REGEX_8: ::std::sync::LazyLock<__tsr_regex::Regex> =
    ::std::sync::LazyLock::new(|| __tsr_regex::Regex {
        source: ::std::borrow::Cow::Borrowed(&[91, 60, 38, 62, 93]),
        flags: ::std::borrow::Cow::Borrowed("g"),
        global: true,
        sticky: false,
        unicode: false,
        groups: 0,
        names: ::std::sync::Arc::from(vec![]),
        node: __tsr_regex::Node::Set(::std::borrow::Cow::Borrowed(&[
            (38, 38),
            (60, 60),
            (62, 62),
        ])),
    });

#[path = "package_parts/runtime/regex.rs"]
pub mod __tsr_regex;

#[path = "package_parts/runtime/symbol.rs"]
pub mod __tsr_symbol;

#[path = "package_parts/runtime/union.rs"]
pub mod __tsr_union;

/// What a `throw` of an instance of an error class throws: the error, holding the object.
fn __tsr_error_of(thrown: JsError) -> Error {
    let __tsr_cause = thrown.with(|o| o.ref_tsr_cause().clone());
    let error = Error::object(
        thrown.with(|o| o.ref_name().clone()),
        thrown.with(|o| o.ref_message().clone()),
        thrown,
    );
    match __tsr_cause {
        Some(cause) => error.with_cause(cause),
        None => error,
    }
}

#[path = "package_parts/runtime/array_ops.rs"]
mod __tsr_array_ops;
#[path = "package_parts/runtime/dict.rs"]
pub mod __tsr_dict;
#[path = "package_parts/runtime/int_ops.rs"]
mod __tsr_int_ops;
#[path = "package_parts/runtime/object.rs"]
pub mod __tsr_object;
#[path = "package_parts/runtime/text_ops.rs"]
mod __tsr_text_ops;

// The program's other source files.
#[path = "package_parts/packages/xmldom/xmldom/lib/dom.rs"]
mod packages_xmldom_xmldom_lib_dom;
#[allow(unused_imports)]
pub use self::packages_xmldom_xmldom_lib_dom::*;
#[path = "package_parts/packages/xmldom/xmldom/lib/conventions.rs"]
mod packages_xmldom_xmldom_lib_conventions;
#[allow(unused_imports)]
pub use self::packages_xmldom_xmldom_lib_conventions::*;
#[path = "package_parts/packages/xmldom/xmldom/lib/errors.rs"]
mod packages_xmldom_xmldom_lib_errors;
#[allow(unused_imports)]
pub use self::packages_xmldom_xmldom_lib_errors::*;
