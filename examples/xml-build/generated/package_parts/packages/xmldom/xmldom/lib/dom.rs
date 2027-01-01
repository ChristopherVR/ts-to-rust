// Converted from TypeScript by ts-to-rust, as part of package_parts.rs: packages/@xmldom/xmldom/lib/dom.

#[allow(unused_imports)]
use super::*;

#[derive(Clone, Debug, PartialEq)]
pub struct Record {
    pub prefix: Option<Option<Vec<u16>>>,
    pub namespace: Option<Option<Vec<u16>>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Record2 {
    pub require_well_formed: Option<bool>,
    pub split_cdata_sections: Option<bool>,
    pub node_filter: Option<()>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Record3 {
    pub content_type: Option<Vec<u16>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Record4 {
    pub ns: SharedArray3,
    pub tag: Option<Vec<u16>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Record5 {
    pub require_well_formed: bool,
    pub split_cdata_sections: bool,
    pub node_filter: (),
}

// Each stack frame is {node, context, phase}:
//   walkDOM.ENTER — call enter, then push children
//   walkDOM.EXIT  — call exit
#[derive(Clone, Debug, PartialEq)]
pub struct Record10 {
    pub node: Node,
    pub context: Option<Record4>,
    pub phase: f64,
}

/// A shared handle to an instance of a class in the `SharedArray3` hierarchy.
pub type SharedArray3 = Handle<SharedArray3TsrObject>;

/// Instances of the `SharedArray3` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum SharedArray3TsrObject {
    SharedArray3 { items: Vec<Record> },
}

impl SharedArray3TsrObject {
    pub fn ref_items(&self) -> &Vec<Record> {
        match self {
            Self::SharedArray3 { items, .. } => items,
        }
    }
    pub fn mut_items(&mut self) -> &mut Vec<Record> {
        match self {
            Self::SharedArray3 { items, .. } => items,
        }
    }
}

impl __tsr_object::Object for SharedArray3TsrObject {}
/// A shared handle to an instance of a class in the `SharedArray1` hierarchy.
pub type SharedArray1 = Handle<SharedArray1TsrObject>;

/// Instances of the `SharedArray1` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum SharedArray1TsrObject {
    SharedArray1 {
        items: Vec<Option<Option<Vec<u16>>>>,
    },
}

impl SharedArray1TsrObject {
    pub fn ref_items(&self) -> &Vec<Option<Option<Vec<u16>>>> {
        match self {
            Self::SharedArray1 { items, .. } => items,
        }
    }
    pub fn mut_items(&mut self) -> &mut Vec<Option<Option<Vec<u16>>>> {
        match self {
            Self::SharedArray1 { items, .. } => items,
        }
    }
}

impl __tsr_object::Object for SharedArray1TsrObject {}
/// A shared handle to an instance of a class in the `SharedDict2` hierarchy.
pub type SharedDict2 = Handle<SharedDict2TsrObject>;

/// Instances of the `SharedDict2` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum SharedDict2TsrObject {
    SharedDict2 {
        items: Dict<Option<Option<Vec<u16>>>>,
    },
}

impl SharedDict2TsrObject {
    pub fn ref_items(&self) -> &Dict<Option<Option<Vec<u16>>>> {
        match self {
            Self::SharedDict2 { items, .. } => items,
        }
    }
    pub fn mut_items(&mut self) -> &mut Dict<Option<Option<Vec<u16>>>> {
        match self {
            Self::SharedDict2 { items, .. } => items,
        }
    }
}

impl __tsr_object::Object for SharedDict2TsrObject {}
/// A shared handle to an instance of a class in the `SharedDict1` hierarchy.
pub type SharedDict1 = Handle<SharedDict1TsrObject>;

/// Instances of the `SharedDict1` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum SharedDict1TsrObject {
    SharedDict1 { items: Dict<Option<Node>> },
}

impl SharedDict1TsrObject {
    pub fn ref_items(&self) -> &Dict<Option<Node>> {
        match self {
            Self::SharedDict1 { items, .. } => items,
        }
    }
    pub fn mut_items(&mut self) -> &mut Dict<Option<Node>> {
        match self {
            Self::SharedDict1 { items, .. } => items,
        }
    }
}

impl __tsr_object::Object for SharedDict1TsrObject {
    const CYCLIC: bool = true;

    #[allow(
        clippy::single_match,
        clippy::collapsible_match,
        clippy::collapsible_if
    )]
    fn trace(&self, tracer: &mut __tsr_object::Tracer) {
        match self {
            Self::SharedDict1 { items: f0, .. } => {
                for v0 in f0.each() {
                    if let Some(v1) = v0.as_ref() {
                        v1.trace(tracer);
                    }
                }
            }
        }
    }
}

/// A shared handle to an instance of a class in the `NodeList` hierarchy.
pub type NodeList = Handle<NodeListTsrObject>;

/// Instances of the `NodeList` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum NodeListTsrObject {
    NodeList {
        tsr_index: Dict<Option<Node>>,
        tsr_length: f64,
    },
}

impl NodeListTsrObject {
    pub fn ref_tsr_index(&self) -> &Dict<Option<Node>> {
        match self {
            Self::NodeList { tsr_index, .. } => tsr_index,
        }
    }
    pub fn mut_tsr_index(&mut self) -> &mut Dict<Option<Node>> {
        match self {
            Self::NodeList { tsr_index, .. } => tsr_index,
        }
    }
    pub fn ref_tsr_length(&self) -> &f64 {
        match self {
            Self::NodeList { tsr_length, .. } => tsr_length,
        }
    }
    pub fn mut_tsr_length(&mut self) -> &mut f64 {
        match self {
            Self::NodeList { tsr_length, .. } => tsr_length,
        }
    }
}

impl __tsr_object::Object for NodeListTsrObject {
    const CYCLIC: bool = true;

    #[allow(
        clippy::single_match,
        clippy::collapsible_match,
        clippy::collapsible_if
    )]
    fn trace(&self, tracer: &mut __tsr_object::Tracer) {
        match self {
            Self::NodeList { tsr_index: f0, .. } => {
                for v0 in f0.each() {
                    if let Some(v1) = v0.as_ref() {
                        v1.trace(tracer);
                    }
                }
            }
        }
    }
}

/// A shared handle to an instance of a class in the `NamedNodeMap` hierarchy.
pub type NamedNodeMap = Handle<NamedNodeMapTsrObject>;

/// Instances of the `NamedNodeMap` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum NamedNodeMapTsrObject {
    NamedNodeMap {
        tsr_index: Dict<Option<Node>>,
        ns_index: Dict<Option<SharedDict1>>,
        no_ns_index: SharedDict1,
        owner_element: Option<Node>,
        length: f64,
    },
}

impl NamedNodeMapTsrObject {
    pub fn ref_tsr_index(&self) -> &Dict<Option<Node>> {
        match self {
            Self::NamedNodeMap { tsr_index, .. } => tsr_index,
        }
    }
    pub fn mut_tsr_index(&mut self) -> &mut Dict<Option<Node>> {
        match self {
            Self::NamedNodeMap { tsr_index, .. } => tsr_index,
        }
    }
    pub fn ref_ns_index(&self) -> &Dict<Option<SharedDict1>> {
        match self {
            Self::NamedNodeMap { ns_index, .. } => ns_index,
        }
    }
    pub fn mut_ns_index(&mut self) -> &mut Dict<Option<SharedDict1>> {
        match self {
            Self::NamedNodeMap { ns_index, .. } => ns_index,
        }
    }
    pub fn ref_no_ns_index(&self) -> &SharedDict1 {
        match self {
            Self::NamedNodeMap { no_ns_index, .. } => no_ns_index,
        }
    }
    pub fn mut_no_ns_index(&mut self) -> &mut SharedDict1 {
        match self {
            Self::NamedNodeMap { no_ns_index, .. } => no_ns_index,
        }
    }
    pub fn ref_owner_element(&self) -> &Option<Node> {
        match self {
            Self::NamedNodeMap { owner_element, .. } => owner_element,
        }
    }
    pub fn mut_owner_element(&mut self) -> &mut Option<Node> {
        match self {
            Self::NamedNodeMap { owner_element, .. } => owner_element,
        }
    }
    pub fn ref_length(&self) -> &f64 {
        match self {
            Self::NamedNodeMap { length, .. } => length,
        }
    }
    pub fn mut_length(&mut self) -> &mut f64 {
        match self {
            Self::NamedNodeMap { length, .. } => length,
        }
    }
}

impl __tsr_object::Object for NamedNodeMapTsrObject {
    const CYCLIC: bool = true;

    #[allow(
        clippy::single_match,
        clippy::collapsible_match,
        clippy::collapsible_if
    )]
    fn trace(&self, tracer: &mut __tsr_object::Tracer) {
        match self {
            Self::NamedNodeMap {
                tsr_index: f0,
                ns_index: f1,
                no_ns_index: f2,
                owner_element: f3,
                ..
            } => {
                for v0 in f0.each() {
                    if let Some(v1) = v0.as_ref() {
                        v1.trace(tracer);
                    }
                }
                for v0 in f1.each() {
                    if let Some(v1) = v0.as_ref() {
                        v1.trace(tracer);
                    }
                }
                f2.trace(tracer);
                if let Some(v0) = f3.as_ref() {
                    v0.trace(tracer);
                }
            }
        }
    }
}

/// A shared handle to an instance of a class in the `DOMImplementation` hierarchy.
pub type DOMImplementation = Handle<DOMImplementationTsrObject>;

/// Instances of the `DOMImplementation` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum DOMImplementationTsrObject {
    DOMImplementation {},
}

impl __tsr_object::Object for DOMImplementationTsrObject {}
/// A shared handle to an instance of a class in the `Node` hierarchy.
pub type Node = Handle<NodeTsrObject>;
pub type Document = Node;
pub type Element = Node;
pub type Attr = Node;
pub type CharacterData = Node;
pub type Text = Node;
pub type Comment = Node;
pub type CDATASection = Node;
pub type DocumentType = Node;
pub type DocumentFragment = Node;
pub type ProcessingInstruction = Node;

/// Instances of the `Node` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum NodeTsrObject {
    Node {
        tsr_data: Option<Option<Vec<u16>>>,
        // set later
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        // set later
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        // set later
        name: Option<Vec<u16>>,
        // set later
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        // set later
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
    },
    Document {
        tsr_data: Option<Option<Vec<u16>>>,
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        name: Option<Vec<u16>>,
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
        content_type: Vec<u16>,
        implementation: Option<DOMImplementation>,
        doctype: Option<Node>,
    },
    Element {
        tsr_data: Option<Option<Vec<u16>>>,
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        name: Option<Vec<u16>>,
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
    },
    Attr {
        tsr_data: Option<Option<Vec<u16>>>,
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        name: Option<Vec<u16>>,
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
        specified: Option<bool>,
    },
    CharacterData {
        tsr_data: Option<Option<Vec<u16>>>,
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        name: Option<Vec<u16>>,
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
        data: Option<Option<Vec<u16>>>,
        length: Option<f64>,
    },
    Text {
        tsr_data: Option<Option<Vec<u16>>>,
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        name: Option<Vec<u16>>,
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
        data: Option<Option<Vec<u16>>>,
        length: Option<f64>,
    },
    Comment {
        tsr_data: Option<Option<Vec<u16>>>,
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        name: Option<Vec<u16>>,
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
        data: Option<Option<Vec<u16>>>,
        length: Option<f64>,
    },
    CDATASection {
        tsr_data: Option<Option<Vec<u16>>>,
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        name: Option<Vec<u16>>,
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
        data: Option<Option<Vec<u16>>>,
        length: Option<f64>,
    },
    DocumentType {
        tsr_data: Option<Option<Vec<u16>>>,
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        name: Option<Vec<u16>>,
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
    },
    DocumentFragment {
        tsr_data: Option<Option<Vec<u16>>>,
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        name: Option<Vec<u16>>,
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
    },
    ProcessingInstruction {
        tsr_data: Option<Option<Vec<u16>>>,
        value: Option<Option<Vec<u16>>>,
        node_type: Option<f64>,
        attributes: Option<Option<NamedNodeMap>>,
        node_name: Option<Vec<u16>>,
        inc: Option<f64>,
        ns_map: Option<SharedDict2>,
        name: Option<Vec<u16>>,
        field_type: Option<Vec<u16>>,
        document_element: Option<Option<Node>>,
        tag_name: Option<Vec<u16>>,
        public_id: Option<Vec<u16>>,
        system_id: Option<Vec<u16>>,
        internal_subset: Option<Vec<u16>>,
        target: Option<Vec<u16>>,
        owner_element: Option<Option<Node>>,
        first_child: Option<Node>,
        last_child: Option<Node>,
        previous_sibling: Option<Node>,
        next_sibling: Option<Node>,
        parent_node: Option<Node>,
        child_nodes: Option<NodeList>,
        owner_document: Option<Node>,
        tsr_node_value: Option<Vec<u16>>,
        namespace_uri: Option<Vec<u16>>,
        prefix: Option<Option<Vec<u16>>>,
        local_name: Option<Option<Vec<u16>>>,
        element_node: f64,
        text_node: f64,
        cdata_section_node: f64,
        processing_instruction_node: f64,
        comment_node: f64,
        document_node: f64,
        document_type_node: f64,
        document_fragment_node: f64,
        data: Option<Option<Vec<u16>>>,
        length: Option<f64>,
    },
}

impl NodeTsrObject {
    pub fn ref_tsr_data(&self) -> &Option<Option<Vec<u16>>> {
        match self {
            Self::Node { tsr_data, .. }
            | Self::Document { tsr_data, .. }
            | Self::Element { tsr_data, .. }
            | Self::Attr { tsr_data, .. }
            | Self::CharacterData { tsr_data, .. }
            | Self::Text { tsr_data, .. }
            | Self::Comment { tsr_data, .. }
            | Self::CDATASection { tsr_data, .. }
            | Self::DocumentType { tsr_data, .. }
            | Self::DocumentFragment { tsr_data, .. }
            | Self::ProcessingInstruction { tsr_data, .. } => tsr_data,
        }
    }
    pub fn mut_tsr_data(&mut self) -> &mut Option<Option<Vec<u16>>> {
        match self {
            Self::Node { tsr_data, .. }
            | Self::Document { tsr_data, .. }
            | Self::Element { tsr_data, .. }
            | Self::Attr { tsr_data, .. }
            | Self::CharacterData { tsr_data, .. }
            | Self::Text { tsr_data, .. }
            | Self::Comment { tsr_data, .. }
            | Self::CDATASection { tsr_data, .. }
            | Self::DocumentType { tsr_data, .. }
            | Self::DocumentFragment { tsr_data, .. }
            | Self::ProcessingInstruction { tsr_data, .. } => tsr_data,
        }
    }
    pub fn ref_value(&self) -> &Option<Option<Vec<u16>>> {
        match self {
            Self::Node { value, .. }
            | Self::Document { value, .. }
            | Self::Element { value, .. }
            | Self::Attr { value, .. }
            | Self::CharacterData { value, .. }
            | Self::Text { value, .. }
            | Self::Comment { value, .. }
            | Self::CDATASection { value, .. }
            | Self::DocumentType { value, .. }
            | Self::DocumentFragment { value, .. }
            | Self::ProcessingInstruction { value, .. } => value,
        }
    }
    pub fn mut_value(&mut self) -> &mut Option<Option<Vec<u16>>> {
        match self {
            Self::Node { value, .. }
            | Self::Document { value, .. }
            | Self::Element { value, .. }
            | Self::Attr { value, .. }
            | Self::CharacterData { value, .. }
            | Self::Text { value, .. }
            | Self::Comment { value, .. }
            | Self::CDATASection { value, .. }
            | Self::DocumentType { value, .. }
            | Self::DocumentFragment { value, .. }
            | Self::ProcessingInstruction { value, .. } => value,
        }
    }
    pub fn ref_node_type(&self) -> &Option<f64> {
        match self {
            Self::Node { node_type, .. }
            | Self::Document { node_type, .. }
            | Self::Element { node_type, .. }
            | Self::Attr { node_type, .. }
            | Self::CharacterData { node_type, .. }
            | Self::Text { node_type, .. }
            | Self::Comment { node_type, .. }
            | Self::CDATASection { node_type, .. }
            | Self::DocumentType { node_type, .. }
            | Self::DocumentFragment { node_type, .. }
            | Self::ProcessingInstruction { node_type, .. } => node_type,
        }
    }
    pub fn mut_node_type(&mut self) -> &mut Option<f64> {
        match self {
            Self::Node { node_type, .. }
            | Self::Document { node_type, .. }
            | Self::Element { node_type, .. }
            | Self::Attr { node_type, .. }
            | Self::CharacterData { node_type, .. }
            | Self::Text { node_type, .. }
            | Self::Comment { node_type, .. }
            | Self::CDATASection { node_type, .. }
            | Self::DocumentType { node_type, .. }
            | Self::DocumentFragment { node_type, .. }
            | Self::ProcessingInstruction { node_type, .. } => node_type,
        }
    }
    pub fn ref_attributes(&self) -> &Option<Option<NamedNodeMap>> {
        match self {
            Self::Node { attributes, .. }
            | Self::Document { attributes, .. }
            | Self::Element { attributes, .. }
            | Self::Attr { attributes, .. }
            | Self::CharacterData { attributes, .. }
            | Self::Text { attributes, .. }
            | Self::Comment { attributes, .. }
            | Self::CDATASection { attributes, .. }
            | Self::DocumentType { attributes, .. }
            | Self::DocumentFragment { attributes, .. }
            | Self::ProcessingInstruction { attributes, .. } => attributes,
        }
    }
    pub fn mut_attributes(&mut self) -> &mut Option<Option<NamedNodeMap>> {
        match self {
            Self::Node { attributes, .. }
            | Self::Document { attributes, .. }
            | Self::Element { attributes, .. }
            | Self::Attr { attributes, .. }
            | Self::CharacterData { attributes, .. }
            | Self::Text { attributes, .. }
            | Self::Comment { attributes, .. }
            | Self::CDATASection { attributes, .. }
            | Self::DocumentType { attributes, .. }
            | Self::DocumentFragment { attributes, .. }
            | Self::ProcessingInstruction { attributes, .. } => attributes,
        }
    }
    pub fn ref_node_name(&self) -> &Option<Vec<u16>> {
        match self {
            Self::Node { node_name, .. }
            | Self::Document { node_name, .. }
            | Self::Element { node_name, .. }
            | Self::Attr { node_name, .. }
            | Self::CharacterData { node_name, .. }
            | Self::Text { node_name, .. }
            | Self::Comment { node_name, .. }
            | Self::CDATASection { node_name, .. }
            | Self::DocumentType { node_name, .. }
            | Self::DocumentFragment { node_name, .. }
            | Self::ProcessingInstruction { node_name, .. } => node_name,
        }
    }
    pub fn mut_node_name(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::Node { node_name, .. }
            | Self::Document { node_name, .. }
            | Self::Element { node_name, .. }
            | Self::Attr { node_name, .. }
            | Self::CharacterData { node_name, .. }
            | Self::Text { node_name, .. }
            | Self::Comment { node_name, .. }
            | Self::CDATASection { node_name, .. }
            | Self::DocumentType { node_name, .. }
            | Self::DocumentFragment { node_name, .. }
            | Self::ProcessingInstruction { node_name, .. } => node_name,
        }
    }
    pub fn ref_inc(&self) -> &Option<f64> {
        match self {
            Self::Node { inc, .. }
            | Self::Document { inc, .. }
            | Self::Element { inc, .. }
            | Self::Attr { inc, .. }
            | Self::CharacterData { inc, .. }
            | Self::Text { inc, .. }
            | Self::Comment { inc, .. }
            | Self::CDATASection { inc, .. }
            | Self::DocumentType { inc, .. }
            | Self::DocumentFragment { inc, .. }
            | Self::ProcessingInstruction { inc, .. } => inc,
        }
    }
    pub fn mut_inc(&mut self) -> &mut Option<f64> {
        match self {
            Self::Node { inc, .. }
            | Self::Document { inc, .. }
            | Self::Element { inc, .. }
            | Self::Attr { inc, .. }
            | Self::CharacterData { inc, .. }
            | Self::Text { inc, .. }
            | Self::Comment { inc, .. }
            | Self::CDATASection { inc, .. }
            | Self::DocumentType { inc, .. }
            | Self::DocumentFragment { inc, .. }
            | Self::ProcessingInstruction { inc, .. } => inc,
        }
    }
    pub fn ref_ns_map(&self) -> &Option<SharedDict2> {
        match self {
            Self::Node { ns_map, .. }
            | Self::Document { ns_map, .. }
            | Self::Element { ns_map, .. }
            | Self::Attr { ns_map, .. }
            | Self::CharacterData { ns_map, .. }
            | Self::Text { ns_map, .. }
            | Self::Comment { ns_map, .. }
            | Self::CDATASection { ns_map, .. }
            | Self::DocumentType { ns_map, .. }
            | Self::DocumentFragment { ns_map, .. }
            | Self::ProcessingInstruction { ns_map, .. } => ns_map,
        }
    }
    pub fn mut_ns_map(&mut self) -> &mut Option<SharedDict2> {
        match self {
            Self::Node { ns_map, .. }
            | Self::Document { ns_map, .. }
            | Self::Element { ns_map, .. }
            | Self::Attr { ns_map, .. }
            | Self::CharacterData { ns_map, .. }
            | Self::Text { ns_map, .. }
            | Self::Comment { ns_map, .. }
            | Self::CDATASection { ns_map, .. }
            | Self::DocumentType { ns_map, .. }
            | Self::DocumentFragment { ns_map, .. }
            | Self::ProcessingInstruction { ns_map, .. } => ns_map,
        }
    }
    pub fn ref_name(&self) -> &Option<Vec<u16>> {
        match self {
            Self::Node { name, .. }
            | Self::Document { name, .. }
            | Self::Element { name, .. }
            | Self::Attr { name, .. }
            | Self::CharacterData { name, .. }
            | Self::Text { name, .. }
            | Self::Comment { name, .. }
            | Self::CDATASection { name, .. }
            | Self::DocumentType { name, .. }
            | Self::DocumentFragment { name, .. }
            | Self::ProcessingInstruction { name, .. } => name,
        }
    }
    pub fn mut_name(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::Node { name, .. }
            | Self::Document { name, .. }
            | Self::Element { name, .. }
            | Self::Attr { name, .. }
            | Self::CharacterData { name, .. }
            | Self::Text { name, .. }
            | Self::Comment { name, .. }
            | Self::CDATASection { name, .. }
            | Self::DocumentType { name, .. }
            | Self::DocumentFragment { name, .. }
            | Self::ProcessingInstruction { name, .. } => name,
        }
    }
    pub fn ref_field_type(&self) -> &Option<Vec<u16>> {
        match self {
            Self::Node { field_type, .. }
            | Self::Document { field_type, .. }
            | Self::Element { field_type, .. }
            | Self::Attr { field_type, .. }
            | Self::CharacterData { field_type, .. }
            | Self::Text { field_type, .. }
            | Self::Comment { field_type, .. }
            | Self::CDATASection { field_type, .. }
            | Self::DocumentType { field_type, .. }
            | Self::DocumentFragment { field_type, .. }
            | Self::ProcessingInstruction { field_type, .. } => field_type,
        }
    }
    pub fn mut_field_type(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::Node { field_type, .. }
            | Self::Document { field_type, .. }
            | Self::Element { field_type, .. }
            | Self::Attr { field_type, .. }
            | Self::CharacterData { field_type, .. }
            | Self::Text { field_type, .. }
            | Self::Comment { field_type, .. }
            | Self::CDATASection { field_type, .. }
            | Self::DocumentType { field_type, .. }
            | Self::DocumentFragment { field_type, .. }
            | Self::ProcessingInstruction { field_type, .. } => field_type,
        }
    }
    pub fn ref_document_element(&self) -> &Option<Option<Node>> {
        match self {
            Self::Node {
                document_element, ..
            }
            | Self::Document {
                document_element, ..
            }
            | Self::Element {
                document_element, ..
            }
            | Self::Attr {
                document_element, ..
            }
            | Self::CharacterData {
                document_element, ..
            }
            | Self::Text {
                document_element, ..
            }
            | Self::Comment {
                document_element, ..
            }
            | Self::CDATASection {
                document_element, ..
            }
            | Self::DocumentType {
                document_element, ..
            }
            | Self::DocumentFragment {
                document_element, ..
            }
            | Self::ProcessingInstruction {
                document_element, ..
            } => document_element,
        }
    }
    pub fn mut_document_element(&mut self) -> &mut Option<Option<Node>> {
        match self {
            Self::Node {
                document_element, ..
            }
            | Self::Document {
                document_element, ..
            }
            | Self::Element {
                document_element, ..
            }
            | Self::Attr {
                document_element, ..
            }
            | Self::CharacterData {
                document_element, ..
            }
            | Self::Text {
                document_element, ..
            }
            | Self::Comment {
                document_element, ..
            }
            | Self::CDATASection {
                document_element, ..
            }
            | Self::DocumentType {
                document_element, ..
            }
            | Self::DocumentFragment {
                document_element, ..
            }
            | Self::ProcessingInstruction {
                document_element, ..
            } => document_element,
        }
    }
    pub fn ref_tag_name(&self) -> &Option<Vec<u16>> {
        match self {
            Self::Node { tag_name, .. }
            | Self::Document { tag_name, .. }
            | Self::Element { tag_name, .. }
            | Self::Attr { tag_name, .. }
            | Self::CharacterData { tag_name, .. }
            | Self::Text { tag_name, .. }
            | Self::Comment { tag_name, .. }
            | Self::CDATASection { tag_name, .. }
            | Self::DocumentType { tag_name, .. }
            | Self::DocumentFragment { tag_name, .. }
            | Self::ProcessingInstruction { tag_name, .. } => tag_name,
        }
    }
    pub fn mut_tag_name(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::Node { tag_name, .. }
            | Self::Document { tag_name, .. }
            | Self::Element { tag_name, .. }
            | Self::Attr { tag_name, .. }
            | Self::CharacterData { tag_name, .. }
            | Self::Text { tag_name, .. }
            | Self::Comment { tag_name, .. }
            | Self::CDATASection { tag_name, .. }
            | Self::DocumentType { tag_name, .. }
            | Self::DocumentFragment { tag_name, .. }
            | Self::ProcessingInstruction { tag_name, .. } => tag_name,
        }
    }
    pub fn ref_public_id(&self) -> &Option<Vec<u16>> {
        match self {
            Self::Node { public_id, .. }
            | Self::Document { public_id, .. }
            | Self::Element { public_id, .. }
            | Self::Attr { public_id, .. }
            | Self::CharacterData { public_id, .. }
            | Self::Text { public_id, .. }
            | Self::Comment { public_id, .. }
            | Self::CDATASection { public_id, .. }
            | Self::DocumentType { public_id, .. }
            | Self::DocumentFragment { public_id, .. }
            | Self::ProcessingInstruction { public_id, .. } => public_id,
        }
    }
    pub fn mut_public_id(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::Node { public_id, .. }
            | Self::Document { public_id, .. }
            | Self::Element { public_id, .. }
            | Self::Attr { public_id, .. }
            | Self::CharacterData { public_id, .. }
            | Self::Text { public_id, .. }
            | Self::Comment { public_id, .. }
            | Self::CDATASection { public_id, .. }
            | Self::DocumentType { public_id, .. }
            | Self::DocumentFragment { public_id, .. }
            | Self::ProcessingInstruction { public_id, .. } => public_id,
        }
    }
    pub fn ref_system_id(&self) -> &Option<Vec<u16>> {
        match self {
            Self::Node { system_id, .. }
            | Self::Document { system_id, .. }
            | Self::Element { system_id, .. }
            | Self::Attr { system_id, .. }
            | Self::CharacterData { system_id, .. }
            | Self::Text { system_id, .. }
            | Self::Comment { system_id, .. }
            | Self::CDATASection { system_id, .. }
            | Self::DocumentType { system_id, .. }
            | Self::DocumentFragment { system_id, .. }
            | Self::ProcessingInstruction { system_id, .. } => system_id,
        }
    }
    pub fn mut_system_id(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::Node { system_id, .. }
            | Self::Document { system_id, .. }
            | Self::Element { system_id, .. }
            | Self::Attr { system_id, .. }
            | Self::CharacterData { system_id, .. }
            | Self::Text { system_id, .. }
            | Self::Comment { system_id, .. }
            | Self::CDATASection { system_id, .. }
            | Self::DocumentType { system_id, .. }
            | Self::DocumentFragment { system_id, .. }
            | Self::ProcessingInstruction { system_id, .. } => system_id,
        }
    }
    pub fn ref_internal_subset(&self) -> &Option<Vec<u16>> {
        match self {
            Self::Node {
                internal_subset, ..
            }
            | Self::Document {
                internal_subset, ..
            }
            | Self::Element {
                internal_subset, ..
            }
            | Self::Attr {
                internal_subset, ..
            }
            | Self::CharacterData {
                internal_subset, ..
            }
            | Self::Text {
                internal_subset, ..
            }
            | Self::Comment {
                internal_subset, ..
            }
            | Self::CDATASection {
                internal_subset, ..
            }
            | Self::DocumentType {
                internal_subset, ..
            }
            | Self::DocumentFragment {
                internal_subset, ..
            }
            | Self::ProcessingInstruction {
                internal_subset, ..
            } => internal_subset,
        }
    }
    pub fn mut_internal_subset(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::Node {
                internal_subset, ..
            }
            | Self::Document {
                internal_subset, ..
            }
            | Self::Element {
                internal_subset, ..
            }
            | Self::Attr {
                internal_subset, ..
            }
            | Self::CharacterData {
                internal_subset, ..
            }
            | Self::Text {
                internal_subset, ..
            }
            | Self::Comment {
                internal_subset, ..
            }
            | Self::CDATASection {
                internal_subset, ..
            }
            | Self::DocumentType {
                internal_subset, ..
            }
            | Self::DocumentFragment {
                internal_subset, ..
            }
            | Self::ProcessingInstruction {
                internal_subset, ..
            } => internal_subset,
        }
    }
    pub fn ref_target(&self) -> &Option<Vec<u16>> {
        match self {
            Self::Node { target, .. }
            | Self::Document { target, .. }
            | Self::Element { target, .. }
            | Self::Attr { target, .. }
            | Self::CharacterData { target, .. }
            | Self::Text { target, .. }
            | Self::Comment { target, .. }
            | Self::CDATASection { target, .. }
            | Self::DocumentType { target, .. }
            | Self::DocumentFragment { target, .. }
            | Self::ProcessingInstruction { target, .. } => target,
        }
    }
    pub fn mut_target(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::Node { target, .. }
            | Self::Document { target, .. }
            | Self::Element { target, .. }
            | Self::Attr { target, .. }
            | Self::CharacterData { target, .. }
            | Self::Text { target, .. }
            | Self::Comment { target, .. }
            | Self::CDATASection { target, .. }
            | Self::DocumentType { target, .. }
            | Self::DocumentFragment { target, .. }
            | Self::ProcessingInstruction { target, .. } => target,
        }
    }
    pub fn ref_owner_element(&self) -> &Option<Option<Node>> {
        match self {
            Self::Node { owner_element, .. }
            | Self::Document { owner_element, .. }
            | Self::Element { owner_element, .. }
            | Self::Attr { owner_element, .. }
            | Self::CharacterData { owner_element, .. }
            | Self::Text { owner_element, .. }
            | Self::Comment { owner_element, .. }
            | Self::CDATASection { owner_element, .. }
            | Self::DocumentType { owner_element, .. }
            | Self::DocumentFragment { owner_element, .. }
            | Self::ProcessingInstruction { owner_element, .. } => owner_element,
        }
    }
    pub fn mut_owner_element(&mut self) -> &mut Option<Option<Node>> {
        match self {
            Self::Node { owner_element, .. }
            | Self::Document { owner_element, .. }
            | Self::Element { owner_element, .. }
            | Self::Attr { owner_element, .. }
            | Self::CharacterData { owner_element, .. }
            | Self::Text { owner_element, .. }
            | Self::Comment { owner_element, .. }
            | Self::CDATASection { owner_element, .. }
            | Self::DocumentType { owner_element, .. }
            | Self::DocumentFragment { owner_element, .. }
            | Self::ProcessingInstruction { owner_element, .. } => owner_element,
        }
    }
    pub fn ref_first_child(&self) -> &Option<Node> {
        match self {
            Self::Node { first_child, .. }
            | Self::Document { first_child, .. }
            | Self::Element { first_child, .. }
            | Self::Attr { first_child, .. }
            | Self::CharacterData { first_child, .. }
            | Self::Text { first_child, .. }
            | Self::Comment { first_child, .. }
            | Self::CDATASection { first_child, .. }
            | Self::DocumentType { first_child, .. }
            | Self::DocumentFragment { first_child, .. }
            | Self::ProcessingInstruction { first_child, .. } => first_child,
        }
    }
    pub fn mut_first_child(&mut self) -> &mut Option<Node> {
        match self {
            Self::Node { first_child, .. }
            | Self::Document { first_child, .. }
            | Self::Element { first_child, .. }
            | Self::Attr { first_child, .. }
            | Self::CharacterData { first_child, .. }
            | Self::Text { first_child, .. }
            | Self::Comment { first_child, .. }
            | Self::CDATASection { first_child, .. }
            | Self::DocumentType { first_child, .. }
            | Self::DocumentFragment { first_child, .. }
            | Self::ProcessingInstruction { first_child, .. } => first_child,
        }
    }
    pub fn ref_last_child(&self) -> &Option<Node> {
        match self {
            Self::Node { last_child, .. }
            | Self::Document { last_child, .. }
            | Self::Element { last_child, .. }
            | Self::Attr { last_child, .. }
            | Self::CharacterData { last_child, .. }
            | Self::Text { last_child, .. }
            | Self::Comment { last_child, .. }
            | Self::CDATASection { last_child, .. }
            | Self::DocumentType { last_child, .. }
            | Self::DocumentFragment { last_child, .. }
            | Self::ProcessingInstruction { last_child, .. } => last_child,
        }
    }
    pub fn mut_last_child(&mut self) -> &mut Option<Node> {
        match self {
            Self::Node { last_child, .. }
            | Self::Document { last_child, .. }
            | Self::Element { last_child, .. }
            | Self::Attr { last_child, .. }
            | Self::CharacterData { last_child, .. }
            | Self::Text { last_child, .. }
            | Self::Comment { last_child, .. }
            | Self::CDATASection { last_child, .. }
            | Self::DocumentType { last_child, .. }
            | Self::DocumentFragment { last_child, .. }
            | Self::ProcessingInstruction { last_child, .. } => last_child,
        }
    }
    pub fn ref_previous_sibling(&self) -> &Option<Node> {
        match self {
            Self::Node {
                previous_sibling, ..
            }
            | Self::Document {
                previous_sibling, ..
            }
            | Self::Element {
                previous_sibling, ..
            }
            | Self::Attr {
                previous_sibling, ..
            }
            | Self::CharacterData {
                previous_sibling, ..
            }
            | Self::Text {
                previous_sibling, ..
            }
            | Self::Comment {
                previous_sibling, ..
            }
            | Self::CDATASection {
                previous_sibling, ..
            }
            | Self::DocumentType {
                previous_sibling, ..
            }
            | Self::DocumentFragment {
                previous_sibling, ..
            }
            | Self::ProcessingInstruction {
                previous_sibling, ..
            } => previous_sibling,
        }
    }
    pub fn mut_previous_sibling(&mut self) -> &mut Option<Node> {
        match self {
            Self::Node {
                previous_sibling, ..
            }
            | Self::Document {
                previous_sibling, ..
            }
            | Self::Element {
                previous_sibling, ..
            }
            | Self::Attr {
                previous_sibling, ..
            }
            | Self::CharacterData {
                previous_sibling, ..
            }
            | Self::Text {
                previous_sibling, ..
            }
            | Self::Comment {
                previous_sibling, ..
            }
            | Self::CDATASection {
                previous_sibling, ..
            }
            | Self::DocumentType {
                previous_sibling, ..
            }
            | Self::DocumentFragment {
                previous_sibling, ..
            }
            | Self::ProcessingInstruction {
                previous_sibling, ..
            } => previous_sibling,
        }
    }
    pub fn ref_next_sibling(&self) -> &Option<Node> {
        match self {
            Self::Node { next_sibling, .. }
            | Self::Document { next_sibling, .. }
            | Self::Element { next_sibling, .. }
            | Self::Attr { next_sibling, .. }
            | Self::CharacterData { next_sibling, .. }
            | Self::Text { next_sibling, .. }
            | Self::Comment { next_sibling, .. }
            | Self::CDATASection { next_sibling, .. }
            | Self::DocumentType { next_sibling, .. }
            | Self::DocumentFragment { next_sibling, .. }
            | Self::ProcessingInstruction { next_sibling, .. } => next_sibling,
        }
    }
    pub fn mut_next_sibling(&mut self) -> &mut Option<Node> {
        match self {
            Self::Node { next_sibling, .. }
            | Self::Document { next_sibling, .. }
            | Self::Element { next_sibling, .. }
            | Self::Attr { next_sibling, .. }
            | Self::CharacterData { next_sibling, .. }
            | Self::Text { next_sibling, .. }
            | Self::Comment { next_sibling, .. }
            | Self::CDATASection { next_sibling, .. }
            | Self::DocumentType { next_sibling, .. }
            | Self::DocumentFragment { next_sibling, .. }
            | Self::ProcessingInstruction { next_sibling, .. } => next_sibling,
        }
    }
    pub fn ref_parent_node(&self) -> &Option<Node> {
        match self {
            Self::Node { parent_node, .. }
            | Self::Document { parent_node, .. }
            | Self::Element { parent_node, .. }
            | Self::Attr { parent_node, .. }
            | Self::CharacterData { parent_node, .. }
            | Self::Text { parent_node, .. }
            | Self::Comment { parent_node, .. }
            | Self::CDATASection { parent_node, .. }
            | Self::DocumentType { parent_node, .. }
            | Self::DocumentFragment { parent_node, .. }
            | Self::ProcessingInstruction { parent_node, .. } => parent_node,
        }
    }
    pub fn mut_parent_node(&mut self) -> &mut Option<Node> {
        match self {
            Self::Node { parent_node, .. }
            | Self::Document { parent_node, .. }
            | Self::Element { parent_node, .. }
            | Self::Attr { parent_node, .. }
            | Self::CharacterData { parent_node, .. }
            | Self::Text { parent_node, .. }
            | Self::Comment { parent_node, .. }
            | Self::CDATASection { parent_node, .. }
            | Self::DocumentType { parent_node, .. }
            | Self::DocumentFragment { parent_node, .. }
            | Self::ProcessingInstruction { parent_node, .. } => parent_node,
        }
    }
    pub fn ref_child_nodes(&self) -> &Option<NodeList> {
        match self {
            Self::Node { child_nodes, .. }
            | Self::Document { child_nodes, .. }
            | Self::Element { child_nodes, .. }
            | Self::Attr { child_nodes, .. }
            | Self::CharacterData { child_nodes, .. }
            | Self::Text { child_nodes, .. }
            | Self::Comment { child_nodes, .. }
            | Self::CDATASection { child_nodes, .. }
            | Self::DocumentType { child_nodes, .. }
            | Self::DocumentFragment { child_nodes, .. }
            | Self::ProcessingInstruction { child_nodes, .. } => child_nodes,
        }
    }
    pub fn mut_child_nodes(&mut self) -> &mut Option<NodeList> {
        match self {
            Self::Node { child_nodes, .. }
            | Self::Document { child_nodes, .. }
            | Self::Element { child_nodes, .. }
            | Self::Attr { child_nodes, .. }
            | Self::CharacterData { child_nodes, .. }
            | Self::Text { child_nodes, .. }
            | Self::Comment { child_nodes, .. }
            | Self::CDATASection { child_nodes, .. }
            | Self::DocumentType { child_nodes, .. }
            | Self::DocumentFragment { child_nodes, .. }
            | Self::ProcessingInstruction { child_nodes, .. } => child_nodes,
        }
    }
    pub fn ref_owner_document(&self) -> &Option<Node> {
        match self {
            Self::Node { owner_document, .. }
            | Self::Document { owner_document, .. }
            | Self::Element { owner_document, .. }
            | Self::Attr { owner_document, .. }
            | Self::CharacterData { owner_document, .. }
            | Self::Text { owner_document, .. }
            | Self::Comment { owner_document, .. }
            | Self::CDATASection { owner_document, .. }
            | Self::DocumentType { owner_document, .. }
            | Self::DocumentFragment { owner_document, .. }
            | Self::ProcessingInstruction { owner_document, .. } => owner_document,
        }
    }
    pub fn mut_owner_document(&mut self) -> &mut Option<Node> {
        match self {
            Self::Node { owner_document, .. }
            | Self::Document { owner_document, .. }
            | Self::Element { owner_document, .. }
            | Self::Attr { owner_document, .. }
            | Self::CharacterData { owner_document, .. }
            | Self::Text { owner_document, .. }
            | Self::Comment { owner_document, .. }
            | Self::CDATASection { owner_document, .. }
            | Self::DocumentType { owner_document, .. }
            | Self::DocumentFragment { owner_document, .. }
            | Self::ProcessingInstruction { owner_document, .. } => owner_document,
        }
    }
    pub fn ref_tsr_node_value(&self) -> &Option<Vec<u16>> {
        match self {
            Self::Node { tsr_node_value, .. }
            | Self::Document { tsr_node_value, .. }
            | Self::Element { tsr_node_value, .. }
            | Self::Attr { tsr_node_value, .. }
            | Self::CharacterData { tsr_node_value, .. }
            | Self::Text { tsr_node_value, .. }
            | Self::Comment { tsr_node_value, .. }
            | Self::CDATASection { tsr_node_value, .. }
            | Self::DocumentType { tsr_node_value, .. }
            | Self::DocumentFragment { tsr_node_value, .. }
            | Self::ProcessingInstruction { tsr_node_value, .. } => tsr_node_value,
        }
    }
    pub fn mut_tsr_node_value(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::Node { tsr_node_value, .. }
            | Self::Document { tsr_node_value, .. }
            | Self::Element { tsr_node_value, .. }
            | Self::Attr { tsr_node_value, .. }
            | Self::CharacterData { tsr_node_value, .. }
            | Self::Text { tsr_node_value, .. }
            | Self::Comment { tsr_node_value, .. }
            | Self::CDATASection { tsr_node_value, .. }
            | Self::DocumentType { tsr_node_value, .. }
            | Self::DocumentFragment { tsr_node_value, .. }
            | Self::ProcessingInstruction { tsr_node_value, .. } => tsr_node_value,
        }
    }
    pub fn ref_namespace_uri(&self) -> &Option<Vec<u16>> {
        match self {
            Self::Node { namespace_uri, .. }
            | Self::Document { namespace_uri, .. }
            | Self::Element { namespace_uri, .. }
            | Self::Attr { namespace_uri, .. }
            | Self::CharacterData { namespace_uri, .. }
            | Self::Text { namespace_uri, .. }
            | Self::Comment { namespace_uri, .. }
            | Self::CDATASection { namespace_uri, .. }
            | Self::DocumentType { namespace_uri, .. }
            | Self::DocumentFragment { namespace_uri, .. }
            | Self::ProcessingInstruction { namespace_uri, .. } => namespace_uri,
        }
    }
    pub fn mut_namespace_uri(&mut self) -> &mut Option<Vec<u16>> {
        match self {
            Self::Node { namespace_uri, .. }
            | Self::Document { namespace_uri, .. }
            | Self::Element { namespace_uri, .. }
            | Self::Attr { namespace_uri, .. }
            | Self::CharacterData { namespace_uri, .. }
            | Self::Text { namespace_uri, .. }
            | Self::Comment { namespace_uri, .. }
            | Self::CDATASection { namespace_uri, .. }
            | Self::DocumentType { namespace_uri, .. }
            | Self::DocumentFragment { namespace_uri, .. }
            | Self::ProcessingInstruction { namespace_uri, .. } => namespace_uri,
        }
    }
    pub fn ref_prefix(&self) -> &Option<Option<Vec<u16>>> {
        match self {
            Self::Node { prefix, .. }
            | Self::Document { prefix, .. }
            | Self::Element { prefix, .. }
            | Self::Attr { prefix, .. }
            | Self::CharacterData { prefix, .. }
            | Self::Text { prefix, .. }
            | Self::Comment { prefix, .. }
            | Self::CDATASection { prefix, .. }
            | Self::DocumentType { prefix, .. }
            | Self::DocumentFragment { prefix, .. }
            | Self::ProcessingInstruction { prefix, .. } => prefix,
        }
    }
    pub fn mut_prefix(&mut self) -> &mut Option<Option<Vec<u16>>> {
        match self {
            Self::Node { prefix, .. }
            | Self::Document { prefix, .. }
            | Self::Element { prefix, .. }
            | Self::Attr { prefix, .. }
            | Self::CharacterData { prefix, .. }
            | Self::Text { prefix, .. }
            | Self::Comment { prefix, .. }
            | Self::CDATASection { prefix, .. }
            | Self::DocumentType { prefix, .. }
            | Self::DocumentFragment { prefix, .. }
            | Self::ProcessingInstruction { prefix, .. } => prefix,
        }
    }
    pub fn ref_local_name(&self) -> &Option<Option<Vec<u16>>> {
        match self {
            Self::Node { local_name, .. }
            | Self::Document { local_name, .. }
            | Self::Element { local_name, .. }
            | Self::Attr { local_name, .. }
            | Self::CharacterData { local_name, .. }
            | Self::Text { local_name, .. }
            | Self::Comment { local_name, .. }
            | Self::CDATASection { local_name, .. }
            | Self::DocumentType { local_name, .. }
            | Self::DocumentFragment { local_name, .. }
            | Self::ProcessingInstruction { local_name, .. } => local_name,
        }
    }
    pub fn mut_local_name(&mut self) -> &mut Option<Option<Vec<u16>>> {
        match self {
            Self::Node { local_name, .. }
            | Self::Document { local_name, .. }
            | Self::Element { local_name, .. }
            | Self::Attr { local_name, .. }
            | Self::CharacterData { local_name, .. }
            | Self::Text { local_name, .. }
            | Self::Comment { local_name, .. }
            | Self::CDATASection { local_name, .. }
            | Self::DocumentType { local_name, .. }
            | Self::DocumentFragment { local_name, .. }
            | Self::ProcessingInstruction { local_name, .. } => local_name,
        }
    }
    pub fn ref_element_node(&self) -> &f64 {
        match self {
            Self::Node { element_node, .. }
            | Self::Document { element_node, .. }
            | Self::Element { element_node, .. }
            | Self::Attr { element_node, .. }
            | Self::CharacterData { element_node, .. }
            | Self::Text { element_node, .. }
            | Self::Comment { element_node, .. }
            | Self::CDATASection { element_node, .. }
            | Self::DocumentType { element_node, .. }
            | Self::DocumentFragment { element_node, .. }
            | Self::ProcessingInstruction { element_node, .. } => element_node,
        }
    }
    pub fn mut_element_node(&mut self) -> &mut f64 {
        match self {
            Self::Node { element_node, .. }
            | Self::Document { element_node, .. }
            | Self::Element { element_node, .. }
            | Self::Attr { element_node, .. }
            | Self::CharacterData { element_node, .. }
            | Self::Text { element_node, .. }
            | Self::Comment { element_node, .. }
            | Self::CDATASection { element_node, .. }
            | Self::DocumentType { element_node, .. }
            | Self::DocumentFragment { element_node, .. }
            | Self::ProcessingInstruction { element_node, .. } => element_node,
        }
    }
    pub fn ref_text_node(&self) -> &f64 {
        match self {
            Self::Node { text_node, .. }
            | Self::Document { text_node, .. }
            | Self::Element { text_node, .. }
            | Self::Attr { text_node, .. }
            | Self::CharacterData { text_node, .. }
            | Self::Text { text_node, .. }
            | Self::Comment { text_node, .. }
            | Self::CDATASection { text_node, .. }
            | Self::DocumentType { text_node, .. }
            | Self::DocumentFragment { text_node, .. }
            | Self::ProcessingInstruction { text_node, .. } => text_node,
        }
    }
    pub fn mut_text_node(&mut self) -> &mut f64 {
        match self {
            Self::Node { text_node, .. }
            | Self::Document { text_node, .. }
            | Self::Element { text_node, .. }
            | Self::Attr { text_node, .. }
            | Self::CharacterData { text_node, .. }
            | Self::Text { text_node, .. }
            | Self::Comment { text_node, .. }
            | Self::CDATASection { text_node, .. }
            | Self::DocumentType { text_node, .. }
            | Self::DocumentFragment { text_node, .. }
            | Self::ProcessingInstruction { text_node, .. } => text_node,
        }
    }
    pub fn ref_cdata_section_node(&self) -> &f64 {
        match self {
            Self::Node {
                cdata_section_node, ..
            }
            | Self::Document {
                cdata_section_node, ..
            }
            | Self::Element {
                cdata_section_node, ..
            }
            | Self::Attr {
                cdata_section_node, ..
            }
            | Self::CharacterData {
                cdata_section_node, ..
            }
            | Self::Text {
                cdata_section_node, ..
            }
            | Self::Comment {
                cdata_section_node, ..
            }
            | Self::CDATASection {
                cdata_section_node, ..
            }
            | Self::DocumentType {
                cdata_section_node, ..
            }
            | Self::DocumentFragment {
                cdata_section_node, ..
            }
            | Self::ProcessingInstruction {
                cdata_section_node, ..
            } => cdata_section_node,
        }
    }
    pub fn mut_cdata_section_node(&mut self) -> &mut f64 {
        match self {
            Self::Node {
                cdata_section_node, ..
            }
            | Self::Document {
                cdata_section_node, ..
            }
            | Self::Element {
                cdata_section_node, ..
            }
            | Self::Attr {
                cdata_section_node, ..
            }
            | Self::CharacterData {
                cdata_section_node, ..
            }
            | Self::Text {
                cdata_section_node, ..
            }
            | Self::Comment {
                cdata_section_node, ..
            }
            | Self::CDATASection {
                cdata_section_node, ..
            }
            | Self::DocumentType {
                cdata_section_node, ..
            }
            | Self::DocumentFragment {
                cdata_section_node, ..
            }
            | Self::ProcessingInstruction {
                cdata_section_node, ..
            } => cdata_section_node,
        }
    }
    pub fn ref_processing_instruction_node(&self) -> &f64 {
        match self {
            Self::Node {
                processing_instruction_node,
                ..
            }
            | Self::Document {
                processing_instruction_node,
                ..
            }
            | Self::Element {
                processing_instruction_node,
                ..
            }
            | Self::Attr {
                processing_instruction_node,
                ..
            }
            | Self::CharacterData {
                processing_instruction_node,
                ..
            }
            | Self::Text {
                processing_instruction_node,
                ..
            }
            | Self::Comment {
                processing_instruction_node,
                ..
            }
            | Self::CDATASection {
                processing_instruction_node,
                ..
            }
            | Self::DocumentType {
                processing_instruction_node,
                ..
            }
            | Self::DocumentFragment {
                processing_instruction_node,
                ..
            }
            | Self::ProcessingInstruction {
                processing_instruction_node,
                ..
            } => processing_instruction_node,
        }
    }
    pub fn mut_processing_instruction_node(&mut self) -> &mut f64 {
        match self {
            Self::Node {
                processing_instruction_node,
                ..
            }
            | Self::Document {
                processing_instruction_node,
                ..
            }
            | Self::Element {
                processing_instruction_node,
                ..
            }
            | Self::Attr {
                processing_instruction_node,
                ..
            }
            | Self::CharacterData {
                processing_instruction_node,
                ..
            }
            | Self::Text {
                processing_instruction_node,
                ..
            }
            | Self::Comment {
                processing_instruction_node,
                ..
            }
            | Self::CDATASection {
                processing_instruction_node,
                ..
            }
            | Self::DocumentType {
                processing_instruction_node,
                ..
            }
            | Self::DocumentFragment {
                processing_instruction_node,
                ..
            }
            | Self::ProcessingInstruction {
                processing_instruction_node,
                ..
            } => processing_instruction_node,
        }
    }
    pub fn ref_comment_node(&self) -> &f64 {
        match self {
            Self::Node { comment_node, .. }
            | Self::Document { comment_node, .. }
            | Self::Element { comment_node, .. }
            | Self::Attr { comment_node, .. }
            | Self::CharacterData { comment_node, .. }
            | Self::Text { comment_node, .. }
            | Self::Comment { comment_node, .. }
            | Self::CDATASection { comment_node, .. }
            | Self::DocumentType { comment_node, .. }
            | Self::DocumentFragment { comment_node, .. }
            | Self::ProcessingInstruction { comment_node, .. } => comment_node,
        }
    }
    pub fn mut_comment_node(&mut self) -> &mut f64 {
        match self {
            Self::Node { comment_node, .. }
            | Self::Document { comment_node, .. }
            | Self::Element { comment_node, .. }
            | Self::Attr { comment_node, .. }
            | Self::CharacterData { comment_node, .. }
            | Self::Text { comment_node, .. }
            | Self::Comment { comment_node, .. }
            | Self::CDATASection { comment_node, .. }
            | Self::DocumentType { comment_node, .. }
            | Self::DocumentFragment { comment_node, .. }
            | Self::ProcessingInstruction { comment_node, .. } => comment_node,
        }
    }
    pub fn ref_document_node(&self) -> &f64 {
        match self {
            Self::Node { document_node, .. }
            | Self::Document { document_node, .. }
            | Self::Element { document_node, .. }
            | Self::Attr { document_node, .. }
            | Self::CharacterData { document_node, .. }
            | Self::Text { document_node, .. }
            | Self::Comment { document_node, .. }
            | Self::CDATASection { document_node, .. }
            | Self::DocumentType { document_node, .. }
            | Self::DocumentFragment { document_node, .. }
            | Self::ProcessingInstruction { document_node, .. } => document_node,
        }
    }
    pub fn mut_document_node(&mut self) -> &mut f64 {
        match self {
            Self::Node { document_node, .. }
            | Self::Document { document_node, .. }
            | Self::Element { document_node, .. }
            | Self::Attr { document_node, .. }
            | Self::CharacterData { document_node, .. }
            | Self::Text { document_node, .. }
            | Self::Comment { document_node, .. }
            | Self::CDATASection { document_node, .. }
            | Self::DocumentType { document_node, .. }
            | Self::DocumentFragment { document_node, .. }
            | Self::ProcessingInstruction { document_node, .. } => document_node,
        }
    }
    pub fn ref_document_type_node(&self) -> &f64 {
        match self {
            Self::Node {
                document_type_node, ..
            }
            | Self::Document {
                document_type_node, ..
            }
            | Self::Element {
                document_type_node, ..
            }
            | Self::Attr {
                document_type_node, ..
            }
            | Self::CharacterData {
                document_type_node, ..
            }
            | Self::Text {
                document_type_node, ..
            }
            | Self::Comment {
                document_type_node, ..
            }
            | Self::CDATASection {
                document_type_node, ..
            }
            | Self::DocumentType {
                document_type_node, ..
            }
            | Self::DocumentFragment {
                document_type_node, ..
            }
            | Self::ProcessingInstruction {
                document_type_node, ..
            } => document_type_node,
        }
    }
    pub fn mut_document_type_node(&mut self) -> &mut f64 {
        match self {
            Self::Node {
                document_type_node, ..
            }
            | Self::Document {
                document_type_node, ..
            }
            | Self::Element {
                document_type_node, ..
            }
            | Self::Attr {
                document_type_node, ..
            }
            | Self::CharacterData {
                document_type_node, ..
            }
            | Self::Text {
                document_type_node, ..
            }
            | Self::Comment {
                document_type_node, ..
            }
            | Self::CDATASection {
                document_type_node, ..
            }
            | Self::DocumentType {
                document_type_node, ..
            }
            | Self::DocumentFragment {
                document_type_node, ..
            }
            | Self::ProcessingInstruction {
                document_type_node, ..
            } => document_type_node,
        }
    }
    pub fn ref_document_fragment_node(&self) -> &f64 {
        match self {
            Self::Node {
                document_fragment_node,
                ..
            }
            | Self::Document {
                document_fragment_node,
                ..
            }
            | Self::Element {
                document_fragment_node,
                ..
            }
            | Self::Attr {
                document_fragment_node,
                ..
            }
            | Self::CharacterData {
                document_fragment_node,
                ..
            }
            | Self::Text {
                document_fragment_node,
                ..
            }
            | Self::Comment {
                document_fragment_node,
                ..
            }
            | Self::CDATASection {
                document_fragment_node,
                ..
            }
            | Self::DocumentType {
                document_fragment_node,
                ..
            }
            | Self::DocumentFragment {
                document_fragment_node,
                ..
            }
            | Self::ProcessingInstruction {
                document_fragment_node,
                ..
            } => document_fragment_node,
        }
    }
    pub fn mut_document_fragment_node(&mut self) -> &mut f64 {
        match self {
            Self::Node {
                document_fragment_node,
                ..
            }
            | Self::Document {
                document_fragment_node,
                ..
            }
            | Self::Element {
                document_fragment_node,
                ..
            }
            | Self::Attr {
                document_fragment_node,
                ..
            }
            | Self::CharacterData {
                document_fragment_node,
                ..
            }
            | Self::Text {
                document_fragment_node,
                ..
            }
            | Self::Comment {
                document_fragment_node,
                ..
            }
            | Self::CDATASection {
                document_fragment_node,
                ..
            }
            | Self::DocumentType {
                document_fragment_node,
                ..
            }
            | Self::DocumentFragment {
                document_fragment_node,
                ..
            }
            | Self::ProcessingInstruction {
                document_fragment_node,
                ..
            } => document_fragment_node,
        }
    }
    pub fn ref_content_type(&self) -> &Vec<u16> {
        match self {
            Self::Document { content_type, .. } => content_type,
            _ => unreachable!("field contentType of another class"),
        }
    }
    pub fn mut_content_type(&mut self) -> &mut Vec<u16> {
        match self {
            Self::Document { content_type, .. } => content_type,
            _ => unreachable!("field contentType of another class"),
        }
    }
    pub fn ref_implementation(&self) -> &Option<DOMImplementation> {
        match self {
            Self::Document { implementation, .. } => implementation,
            _ => &None,
        }
    }
    pub fn mut_implementation(&mut self) -> &mut Option<DOMImplementation> {
        match self {
            Self::Document { implementation, .. } => implementation,
            _ => unreachable!("field implementation of another class"),
        }
    }
    pub fn ref_doctype(&self) -> &Option<Node> {
        match self {
            Self::Document { doctype, .. } => doctype,
            _ => &None,
        }
    }
    pub fn mut_doctype(&mut self) -> &mut Option<Node> {
        match self {
            Self::Document { doctype, .. } => doctype,
            _ => unreachable!("field doctype of another class"),
        }
    }
    pub fn ref_specified(&self) -> &Option<bool> {
        match self {
            Self::Attr { specified, .. } => specified,
            _ => &None,
        }
    }
    pub fn mut_specified(&mut self) -> &mut Option<bool> {
        match self {
            Self::Attr { specified, .. } => specified,
            _ => unreachable!("field specified of another class"),
        }
    }
    pub fn ref_data(&self) -> &Option<Option<Vec<u16>>> {
        match self {
            Self::CharacterData { data, .. }
            | Self::Text { data, .. }
            | Self::Comment { data, .. }
            | Self::CDATASection { data, .. }
            | Self::ProcessingInstruction { data, .. } => data,
            _ => &None,
        }
    }
    pub fn mut_data(&mut self) -> &mut Option<Option<Vec<u16>>> {
        match self {
            Self::CharacterData { data, .. }
            | Self::Text { data, .. }
            | Self::Comment { data, .. }
            | Self::CDATASection { data, .. }
            | Self::ProcessingInstruction { data, .. } => data,
            _ => unreachable!("field _data of another class"),
        }
    }
    pub fn ref_length(&self) -> &Option<f64> {
        match self {
            Self::CharacterData { length, .. }
            | Self::Text { length, .. }
            | Self::Comment { length, .. }
            | Self::CDATASection { length, .. }
            | Self::ProcessingInstruction { length, .. } => length,
            _ => &None,
        }
    }
    pub fn mut_length(&mut self) -> &mut Option<f64> {
        match self {
            Self::CharacterData { length, .. }
            | Self::Text { length, .. }
            | Self::Comment { length, .. }
            | Self::CDATASection { length, .. }
            | Self::ProcessingInstruction { length, .. } => length,
            _ => unreachable!("field length of another class"),
        }
    }
}

impl __tsr_object::Object for NodeTsrObject {
    const CYCLIC: bool = true;

    #[allow(
        clippy::single_match,
        clippy::collapsible_match,
        clippy::collapsible_if
    )]
    fn trace(&self, tracer: &mut __tsr_object::Tracer) {
        match self {
            Self::Node {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
            }
            Self::Document {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                doctype: f37,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f37.as_ref() {
                    v0.trace(tracer);
                }
            }
            Self::Element {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
            }
            Self::Attr {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
            }
            Self::CharacterData {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
            }
            Self::Text {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
            }
            Self::Comment {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
            }
            Self::CDATASection {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
            }
            Self::DocumentType {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
            }
            Self::DocumentFragment {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
            }
            Self::ProcessingInstruction {
                attributes: f3,
                document_element: f9,
                owner_element: f15,
                first_child: f16,
                last_child: f17,
                previous_sibling: f18,
                next_sibling: f19,
                parent_node: f20,
                child_nodes: f21,
                owner_document: f22,
                ..
            } => {
                if let Some(Some(v0)) = f3.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f9.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(Some(v0)) = f15.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f16.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f17.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f18.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f19.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f20.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f21.as_ref() {
                    v0.trace(tracer);
                }
                if let Some(v0) = f22.as_ref() {
                    v0.trace(tracer);
                }
            }
        }
    }
}

/// A shared handle to an instance of a class in the `XMLSerializer` hierarchy.
pub type XMLSerializer = Handle<XMLSerializerTsrObject>;

/// Instances of the `XMLSerializer` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
pub enum XMLSerializerTsrObject {
    XMLSerializer {},
}

impl __tsr_object::Object for XMLSerializerTsrObject {}
pub(super) fn shared_array3_new(items: &[Record]) -> SharedArray3 {
    let mut field_items: Vec<Record>;
    field_items = items.to_vec();
    let this: SharedArray3 =
        Handle::new(SharedArray3TsrObject::SharedArray3 { items: field_items });
    this
}

pub(super) fn shared_array1_new(items: &[Option<Option<Vec<u16>>>]) -> SharedArray1 {
    let mut field_items: Vec<Option<Option<Vec<u16>>>>;
    field_items = items.to_vec();
    let this: SharedArray1 =
        Handle::new(SharedArray1TsrObject::SharedArray1 { items: field_items });
    this
}

pub(super) fn shared_array1_to_string(this: &SharedArray1) -> Vec<u16> {
    this.with(|o| {
        o.ref_items()
            .iter()
            .map(|value| {
                value
                    .as_ref()
                    .and_then(|value| value.as_deref())
                    .unwrap_or(&[])
            })
            .collect::<Vec<&[u16]>>()
            .join(js!(","))
    })
}

pub(super) fn shared_dict2_new(items: &Dict<Option<Option<Vec<u16>>>>) -> SharedDict2 {
    let mut field_items: Dict<Option<Option<Vec<u16>>>>;
    field_items = items.clone();
    let this: SharedDict2 = Handle::new(SharedDict2TsrObject::SharedDict2 { items: field_items });
    this
}

pub(super) fn shared_dict1_new(items: &Dict<Option<Node>>) -> SharedDict1 {
    let mut field_items: Dict<Option<Node>>;
    field_items = items.clone();
    let this: SharedDict1 = Handle::new(SharedDict1TsrObject::SharedDict1 { items: field_items });
    this
}

pub(super) fn check_symbol(symbol: Option<Symbol>) -> Result<(), Error> {
    if symbol != Some(*PDC) {
        return Err(Error::new("TypeError", js!("Illegal constructor").to_vec()));
    }
    Ok(())
}

pub(super) fn validate_qualified_name(qualified_name: &Vec<u16>) -> Result<(), Error> {
    if !__tsr_regex::test(&__TSR_REGEX_0, qualified_name.as_slice()) {
        return Err(__tsr_error_of(dom_exception_new(
            Some(__tsr_union::NumberOrString::Number(
                DOM_EXCEPTION_INVALID_CHARACTER_ERR,
            )),
            &(Some(join_text!(
                js!("invalid character in qualified name \""),
                qualified_name,
                js!("\"")
            ))),
        )));
    }
    Ok(())
}

pub(super) fn validate_and_extract(
    in_namespace: Option<Vec<u16>>,
    qualified_name: &Vec<u16>,
) -> Result<Tuple3, Error> {
    let mut namespace: Option<Vec<u16>> = in_namespace;
    validate_qualified_name(qualified_name)?;
    namespace = match namespace.clone() {
        Some(choice) if !choice.is_empty() => Some(choice),
        _ => None,
    };
    // @type {string | null}
    let mut prefix: Option<Option<Vec<u16>>> = Some(None);
    let mut local_name: Option<Vec<u16>> = Some(qualified_name.clone());
    if __tsr_text_ops::index_of(qualified_name.as_slice(), js!(":"), 0.0_f64) >= 0.0 {
        let split_result: Vec<Vec<u16>> =
            __tsr_text_ops::split(qualified_name.as_slice(), js!(":"), None);
        prefix = __tsr_array_ops::at(split_result.as_slice(), 0_f64).map(Some);
        local_name = __tsr_array_ops::at(split_result.as_slice(), 1.0);
    }
    if (!matches!(prefix, Some(None))) && namespace.is_none() {
        return Err(__tsr_error_of(dom_exception_new(
            Some(__tsr_union::NumberOrString::Number(
                DOM_EXCEPTION_NAMESPACE_ERR,
            )),
            &(Some(js!("prefix is non-null and namespace is null").to_vec())),
        )));
    }
    if (prefix.as_ref().map(|value| value.as_deref()) == Some(Some(js!("xml"))))
        && (namespace.as_deref() != Some(NAMESPACE.xml.as_slice()))
    {
        return Err(__tsr_error_of(dom_exception_new(
            Some(__tsr_union::NumberOrString::Number(
                DOM_EXCEPTION_NAMESPACE_ERR,
            )),
            &(Some(js!("prefix is \"xml\" and namespace is not the XML namespace").to_vec())),
        )));
    }
    if ((prefix.as_ref().map(|value| value.as_deref()) == Some(Some(js!("xmlns"))))
        || (qualified_name.as_slice() == js!("xmlns")))
        && (namespace.as_deref() != Some(NAMESPACE.xmlns.as_slice()))
    {
        return Err(__tsr_error_of(dom_exception_new(Some(__tsr_union::NumberOrString::Number(DOM_EXCEPTION_NAMESPACE_ERR)), &(Some(js!("either qualifiedName or prefix is \"xmlns\" and namespace is not the XMLNS namespace").to_vec())))));
    }
    if ((namespace.as_deref() == Some(NAMESPACE.xmlns.as_slice()))
        && (prefix.as_ref().map(|value| value.as_deref()) != Some(Some(js!("xmlns")))))
        && (qualified_name.as_slice() != js!("xmlns"))
    {
        return Err(__tsr_error_of(dom_exception_new(Some(__tsr_union::NumberOrString::Number(DOM_EXCEPTION_NAMESPACE_ERR)), &(Some(js!("namespace is the XMLNS namespace and neither qualifiedName nor prefix is \"xmlns\"").to_vec())))));
    }
    Ok(Tuple3 {
        _0: namespace,
        _1: prefix,
        _2: local_name,
    })
}

pub(super) fn node_list_new() -> NodeList {
    let mut field_u_u_tsru_index: Dict<Option<Node>>;
    let mut field_u_u_tsru_length: i32;
    field_u_u_tsru_index = Dict::<Option<Node>>::from_entries(Vec::new());
    field_u_u_tsru_length = 0_i32;
    let this: NodeList = Handle::new(NodeListTsrObject::NodeList {
        tsr_index: field_u_u_tsru_index,
        tsr_length: f64::from(field_u_u_tsru_length),
    });
    this
}

pub(super) fn node_list_get_length(this: &NodeList) -> f64 {
    this.with(|o| *o.ref_tsr_length())
}

pub(super) fn node_list_set_length(this: &NodeList, value: f64) {
    this.with_mut(|o| *o.mut_tsr_length() = value);
}

pub(super) fn node_list_item(this: &NodeList, index: f64) -> Option<Option<Node>> {
    if (index >= 0.0) && (index < node_list_get_length(this)) {
        __tsr_object::operand(index, |__tsr_key| {
            this.with(|o| {
                o.ref_tsr_index()
                    .get_number(__tsr_key, __tsr_int_ops::number_text)
            })
        })
        .flatten()
        .map(Some)
    } else {
        Some(None)
    }
}

pub(super) fn node_list_filter(
    this: &NodeList,
    predicate: &mut dyn FnMut(Option<Node>) -> Option<bool>,
) -> Vec<Option<Node>> {
    filter_node_list_builtin1(this, predicate)
}

pub(super) fn node_list_index_of(this: &NodeList, item: Option<Node>) -> f64 {
    index_of_node_list_builtin2(this, item)
}

pub(super) fn named_node_map_new() -> NamedNodeMap {
    let mut field_u_u_tsru_index: Dict<Option<Node>>;
    let mut field_u_ns_index: Dict<Option<SharedDict1>>;
    let mut field_u_no_ns_index: SharedDict1;
    #[allow(unused_assignments)]
    let mut field_u_owner_element: Option<Node> = None;
    let mut field_length: i32;
    field_u_u_tsru_index = Dict::<Option<Node>>::from_entries(Vec::new());
    field_u_owner_element.take();
    field_length = 0_i32;
    // namespaceURI (non-empty string) -> (localName -> Attr)
    field_u_ns_index = Dict::<Option<SharedDict1>>::from_entries(Vec::new());
    // localName -> Attr, for the null / empty-string namespace
    field_u_no_ns_index = shared_dict1_new(&Dict::<Option<Node>>::from_entries(Vec::new()));
    let this: NamedNodeMap = Handle::new(NamedNodeMapTsrObject::NamedNodeMap {
        tsr_index: field_u_u_tsru_index,
        ns_index: field_u_ns_index,
        no_ns_index: field_u_no_ns_index,
        owner_element: field_u_owner_element,
        length: f64::from(field_length),
    });
    this
}

pub(super) fn named_node_map_item(this: &NamedNodeMap, index: f64) -> Option<Option<Node>> {
    if (index >= 0.0) && (index < this.with(|o| *o.ref_length())) {
        __tsr_object::operand(index, |__tsr_key| {
            this.with(|o| {
                o.ref_tsr_index()
                    .get_number(__tsr_key, __tsr_int_ops::number_text)
            })
        })
        .flatten()
        .map(Some)
    } else {
        Some(None)
    }
}

pub(super) fn named_node_map_get_named_item(
    this: &NamedNodeMap,
    in_local_name: Vec<u16>,
) -> Option<Option<Node>> {
    let mut local_name: Vec<u16> = in_local_name;
    if (this.with(|o| o.ref_owner_element().clone())).is_some()
        && element_u_is_in_html_document_and_namespace(
            &this
                .with(|o| o.ref_owner_element().clone())
                .expect("value is not undefined"),
        )
    {
        local_name = __tsr_text_ops::change_case(local_name.as_slice(), false);
    }
    let mut i: f64 = 0.0;
    while i < this.with(|o| *o.ref_length()) {
        let attr: Option<Node> = __tsr_object::operand(i, |__tsr_key| {
            this.with(|o| {
                o.ref_tsr_index()
                    .get_number(__tsr_key, __tsr_int_ops::number_text)
            })
        })
        .flatten();
        if attr
            .as_ref()
            .expect("value is not undefined")
            .with(|o| (*o.ref_node_name()).as_deref() == Some(local_name.as_slice()))
        {
            return attr.map(Some);
        }
        i += 1.0;
    }
    Some(None)
}

pub(super) fn named_node_map_set_named_item(
    this: &NamedNodeMap,
    attr: Option<Node>,
) -> Result<Option<Node>, Error> {
    let el: Option<Option<Node>> = attr
        .as_ref()
        .expect("value is not undefined")
        .with(|o| o.ref_owner_element().clone());
    if ((el.as_ref()).map(|chain0| chain0.is_some())).unwrap_or(false)
        && !::core::cmp::PartialEq::eq(
            &Some(
                el.clone()
                    .expect("value is not undefined")
                    .expect("value is not undefined"),
            )
            .as_ref(),
            &this.with(|o| o.ref_owner_element().clone()).as_ref(),
        )
    {
        return Err(__tsr_error_of(dom_exception_new(
            Some(__tsr_union::NumberOrString::Number(
                DOM_EXCEPTION_INUSE_ATTRIBUTE_ERR,
            )),
            &(None),
        )));
    }
    // Resolve any existing attribute with the same (namespace, localName)
    // through the O(1) membership index rather than an O(M) scan — this is the
    // parse-dedup hot path (`setAttributeNode` per attribute during parse).
    let old_attr: Option<Node> = u_nnm_index_find(
        this,
        &(attr
            .as_ref()
            .expect("value is not undefined")
            .with(|o| o.ref_namespace_uri().clone())),
        &(attr
            .as_ref()
            .expect("value is not undefined")
            .with(|o| o.ref_local_name().clone())),
    );
    if ::core::cmp::PartialEq::eq(
        &old_attr.as_ref(),
        &Some(attr.clone().expect("value is not undefined")).as_ref(),
    ) {
        return Ok(Some(attr.expect("value is not undefined")));
    }
    u_add_named_node(
        this.with(|o| o.ref_owner_element().clone()),
        this,
        attr.as_ref().expect("value is not undefined"),
        old_attr.clone(),
    );
    Ok(old_attr)
}

pub(super) fn u_find_node_index(list: &NamedNodeMap, node: &Node) -> Option<f64> {
    let mut i: f64 = 0.0;
    while i < list.with(|o| *o.ref_length()) {
        if ::core::cmp::PartialEq::eq(
            &__tsr_object::operand(i, |__tsr_key| {
                list.with(|o| {
                    o.ref_tsr_index()
                        .get_number(__tsr_key, __tsr_int_ops::number_text)
                })
            })
            .flatten()
            .as_ref(),
            &Some(node.clone()).as_ref(),
        ) {
            return Some(i);
        }
        i += 1.0;
    }
    None
}

pub(super) fn u_nnm_bucket(
    map: &NamedNodeMap,
    namespace_uri: &Option<Vec<u16>>,
    create: bool,
) -> Option<SharedDict1> {
    if !namespace_uri
        .as_deref()
        .is_some_and(|text| !text.is_empty())
    {
        return Some(map.with(|o| o.ref_no_ns_index().clone()));
    }
    let mut bucket: Option<SharedDict1> = __tsr_object::operand(
        namespace_uri
            .as_ref()
            .expect("value is not undefined")
            .as_slice(),
        |__tsr_key| map.with(|o| o.ref_ns_index().get(__tsr_key)),
    )
    .flatten();
    if (!bucket.is_some()) && create {
        {
            let arg0 = namespace_uri.clone().expect("value is not undefined");
            let arg1 = Some(shared_dict1_new(&Dict::<Option<Node>>::from_entries(
                Vec::new(),
            )));
            map.with_mut(|o| o.mut_ns_index().set(arg0, arg1))
        };
        bucket = Some(
            __tsr_object::operand(
                namespace_uri
                    .as_ref()
                    .expect("value is not undefined")
                    .as_slice(),
                |__tsr_key| map.with(|o| o.ref_ns_index().get(__tsr_key)),
            )
            .flatten()
            .expect("value is not undefined"),
        );
    }
    bucket
}

pub(super) fn u_nnm_index_find(
    map: &NamedNodeMap,
    namespace_uri: &Option<Vec<u16>>,
    local_name: &Option<Option<Vec<u16>>>,
) -> Option<Node> {
    let bucket: Option<SharedDict1> = u_nnm_bucket(map, namespace_uri, false);
    let found: Option<Node> = if bucket.is_some() {
        __tsr_object::operand(
            ({
                let byte_optional = (local_name.as_ref()).map(|chain1| {
                    let byte_optional = chain1.clone();
                    match byte_optional {
                        Some(byte_value) => byte_value,
                        None => js!("null").to_vec(),
                    }
                });
                match byte_optional {
                    Some(byte_value) => byte_value,
                    None => js!("undefined").to_vec(),
                }
            })
            .as_slice(),
            |__tsr_key| {
                bucket
                    .as_ref()
                    .expect("value is not undefined")
                    .with(|o| o.ref_items().get(__tsr_key))
            },
        )
        .flatten()
    } else {
        None
    };
    if found.is_some() {
        Some(found.clone().expect("value is not undefined"))
    } else {
        None
    }
}

pub(super) fn u_nnm_index_add(map: &NamedNodeMap, attr: &Node) {
    {
        let __tsr_object = u_nnm_bucket(map, &(attr.with(|o| o.ref_namespace_uri().clone())), true)
            .expect("value is not undefined");
        let arg0 = {
            let byte_optional = (attr.with(|o| o.ref_local_name().clone())).map(|chain2| {
                let byte_optional = chain2;
                match byte_optional {
                    Some(byte_value) => byte_value,
                    None => js!("null").to_vec(),
                }
            });
            match byte_optional {
                Some(byte_value) => byte_value,
                None => js!("undefined").to_vec(),
            }
        };
        let arg1 = Some(attr.clone());
        __tsr_object.with_mut(|o| o.mut_items().set(arg0, arg1))
    };
}

pub(super) fn u_add_named_node(
    el: Option<Node>,
    list: &NamedNodeMap,
    new_attr: &Node,
    old_attr: Option<Node>,
) {
    if old_attr.is_some() {
        {
            let arg0 = u_find_node_index(list, old_attr.as_ref().expect("value is not undefined"))
                .expect("value is not undefined");
            let arg1 = Some(new_attr.clone());
            list.with_mut(|o| {
                o.mut_tsr_index()
                    .set_number(arg0, arg1, __tsr_int_ops::number_text)
            })
        };
    } else {
        {
            let arg0 = list.with(|o| *o.ref_length());
            let arg1 = Some(new_attr.clone());
            list.with_mut(|o| {
                o.mut_tsr_index()
                    .set_number(arg0, arg1, __tsr_int_ops::number_text)
            })
        };
        list.with_mut(|o| {
            let __tsr_value = (*o.ref_length()) + 1_f64;
            *o.mut_length() = __tsr_value;
        });
    }
    // Keep the membership index in sync with the ordered list. On replacement
    // `oldAttr` shares `newAttr`'s (namespace, localName) key, so this overwrites
    // its entry; on append it adds a new one.
    u_nnm_index_add(list, new_attr);
    if el.is_some() {
        {
            let __tsr_value = Some(Some(el.clone().expect("value is not undefined")));
            new_attr.with_mut(|o| *o.mut_owner_element() = __tsr_value);
        }
        let doc: Option<Node> = el
            .as_ref()
            .expect("value is not undefined")
            .with(|o| o.ref_owner_document().clone());
        if doc.is_some() {
            if old_attr.is_some() {
                u_on_remove_attribute(
                    doc.as_ref().expect("value is not undefined"),
                    el.as_ref().expect("value is not undefined"),
                    old_attr.as_ref().expect("value is not undefined"),
                    (),
                );
            }
            u_on_add_attribute(
                doc.as_ref().expect("value is not undefined"),
                el.as_ref().expect("value is not undefined"),
                new_attr,
            );
        }
    }
}

pub(super) fn dom_implementation_new() -> DOMImplementation {
    let this: DOMImplementation = Handle::new(DOMImplementationTsrObject::DOMImplementation {});
    this
}

pub(super) fn dom_implementation_create_document(
    this: &DOMImplementation,
    namespace_uri: &Option<Vec<u16>>,
    qualified_name: &Option<Vec<u16>>,
    doctype: Option<Option<Node>>,
) -> Result<Node, Error> {
    let mut content_type: Vec<u16> = MIME_TYPE.xml_application.clone();
    if namespace_uri.as_deref() == Some(NAMESPACE.html.as_slice()) {
        content_type = MIME_TYPE.xml_xhtml_application.clone();
    } else {
        if namespace_uri.as_deref() == Some(NAMESPACE.svg.as_slice()) {
            content_type = MIME_TYPE.xml_svg_image.clone();
        }
    }
    let doc: Node = document_new(
        *PDC,
        Some(Record3 {
            content_type: Some(content_type.clone()),
        }),
    )?;
    {
        let __tsr_value = Some(this.clone());
        doc.with_mut(|o| *o.mut_implementation() = __tsr_value);
    }
    {
        let __tsr_value = Some(node_list_new());
        doc.with_mut(|o| *o.mut_child_nodes() = __tsr_value);
    }
    {
        let __tsr_value = if !matches!(doctype, Some(Some(_))) {
            None
        } else {
            Some(
                doctype
                    .clone()
                    .expect("value is not undefined")
                    .expect("value is not undefined"),
            )
        };
        doc.with_mut(|o| *o.mut_doctype() = __tsr_value);
    }
    if ((doctype.as_ref()).map(|chain4| chain4.is_some())).unwrap_or(false) {
        node_append_child(
            &doc,
            doctype
                .as_ref()
                .expect("value is not undefined")
                .as_ref()
                .expect("value is not undefined"),
        )?;
    }
    if qualified_name
        .as_deref()
        .is_some_and(|text| !text.is_empty())
    {
        let root: Node = document_create_element_ns(
            &doc,
            namespace_uri,
            qualified_name.as_ref().expect("value is not undefined"),
        )?;
        node_append_child(&doc, &root)?;
    }
    Ok(doc)
}

pub(super) fn node_new(symbol: Option<Symbol>, skip_body: Option<bool>) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body.is_none() {
        check_symbol(symbol)?;
    }
    let this: Node = Handle::new(NodeTsrObject::Node {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
    });
    Ok(this)
}

pub(super) fn node_get_data(this: &Node) -> Option<Option<Vec<u16>>> {
    this.with(|o| o.ref_tsr_data().clone())
}

pub(super) fn node_set_data(this: &Node, value: &Option<Option<Vec<u16>>>) {
    this.with_mut(|o| *o.mut_tsr_data() = value.clone());
}

pub(super) fn node_get_node_value(this: &Node) -> Option<Vec<u16>> {
    this.with(|o| o.ref_tsr_node_value().clone())
}

pub(super) fn node_set_node_value(this: &Node, value: &Option<Vec<u16>>) {
    this.with_mut(|o| *o.mut_tsr_node_value() = value.clone());
}

pub(super) fn node_insert_before(
    this: &Node,
    new_child: &Node,
    ref_child: Option<Node>,
) -> Result<Node, Error> {
    u_insert_before(this, new_child, ref_child, ())
}

pub(super) fn node_remove_child(this: &Node, old_child: &Node) -> Result<Node, Error> {
    u_remove_child(this, old_child)
}

pub(super) fn node_append_child(this: &Node, new_child: &Node) -> Result<Node, Error> {
    node_insert_before_dyn(this, new_child, None)
}

pub(super) fn node_lookup_prefix(
    this: &Node,
    namespace_uri: &Option<Vec<u16>>,
) -> Option<Vec<u16>> {
    let mut el: Option<Node> = Some(this.clone());
    while el.is_some() {
        let map: Option<SharedDict2> = el
            .as_ref()
            .expect("value is not undefined")
            .with(|o| o.ref_ns_map().clone());
        // console.dir(map)
        if map.is_some() {
            for n in map
                .as_ref()
                .expect("value is not undefined")
                .with(|o| o.ref_items().keys())
                .as_slice()
                .iter()
            {
                if (map
                    .as_ref()
                    .expect("value is not undefined")
                    .with(|o| o.ref_items().has(n.as_slice(), false)))
                    && (has_own_3(map.as_ref().expect("value is not undefined"), n)
                        && ((map
                            .as_ref()
                            .expect("value is not undefined")
                            .with(|o| o.ref_items().get(n.as_slice()))
                            .flatten())
                        .as_ref()
                        .map(|value| value.as_deref())
                            == Some(namespace_uri.as_deref())))
                {
                    return Some(n.clone());
                }
            }
        }
        el = if (el
            .as_ref()
            .expect("value is not undefined")
            .with(|o| *o.ref_node_type())
            == Some(2.0))
            && el
                .as_ref()
                .expect("value is not undefined")
                .with(|o| matches!(o, NodeTsrObject::Attr { .. }))
        {
            el.as_ref()
                .expect("value is not undefined")
                .with(|o| o.ref_owner_document().clone())
        } else {
            el.as_ref()
                .expect("value is not undefined")
                .with(|o| o.ref_parent_node().clone())
        };
    }
    None
}

pub(super) const NODE_ELEMENT_NODE: f64 = 1.0;
pub(super) const NODE_TEXT_NODE: f64 = 3.0;
pub(super) const NODE_CDATA_SECTION_NODE: f64 = 4.0;
pub(super) const NODE_PROCESSING_INSTRUCTION_NODE: f64 = 7.0;
pub(super) const NODE_COMMENT_NODE: f64 = 8.0;
pub(super) const NODE_DOCUMENT_NODE: f64 = 9.0;
pub(super) const NODE_DOCUMENT_TYPE_NODE: f64 = 10.0;
pub(super) const NODE_DOCUMENT_FRAGMENT_NODE: f64 = 11.0;
pub(super) fn u_xml_encoder(c: &Vec<u16>) -> Vec<u16> {
    if c.as_slice() == js!("<") {
        js!("&lt;").to_vec()
    } else {
        if c.as_slice() == js!(">") {
            js!("&gt;").to_vec()
        } else {
            if c.as_slice() == js!("&") {
                js!("&amp;").to_vec()
            } else {
                if c.as_slice() == js!("\"") {
                    js!("&quot;").to_vec()
                } else {
                    join_text!(
                        js!("&#"),
                        __tsr_int_ops::number_text(__tsr_text_ops::char_code_at(c.as_slice(), 0.0)),
                        js!(";")
                    )
                }
            }
        }
    }
}

#[allow(clippy::needless_continue)]
pub(super) fn walk_dom(
    node: &Node,
    context: &Record4,
    callbacks_enter: &mut dyn FnMut(&Node, Option<Record4>) -> Result<Option<Record4>, Error>,
    callbacks_exit: &mut dyn FnMut(&Node, Option<Record4>),
) -> Result<Option<Symbol>, Error> {
    // Each stack frame is {node, context, phase}:
    //   walkDOM.ENTER — call enter, then push children
    //   walkDOM.EXIT  — call exit
    let mut stack: Vec<Record10> = vec![Record10 {
        node: node.clone(),
        context: Some(context.clone()),
        phase: 0.0,
    }];
    while (stack.as_slice().len() as f64) > 0.0 {
        let frame: Option<Record10> = stack.pop();
        if frame.as_ref().expect("value is not undefined").phase == 0.0 {
            let child_context: Option<Record4> = callbacks_enter(
                &frame.as_ref().expect("value is not undefined").node,
                frame
                    .as_ref()
                    .expect("value is not undefined")
                    .context
                    .clone(),
            )?;
            // Push exit frame before children so it fires after all children are processed (Last In First Out)
            stack.push(Record10 {
                node: frame.as_ref().expect("value is not undefined").node.clone(),
                context: child_context.clone(),
                phase: 1.0,
            });
            if child_context.is_none() || false {
                // skip children
                continue;
            }
            // lastChild is read after enter returns, so enter may modify the child list.
            let mut child: Option<Node> = frame
                .as_ref()
                .expect("value is not undefined")
                .node
                .with(|o| o.ref_last_child().clone());
            // Traverse from lastChild backwards so that pushing onto the stack
            // naturally yields firstChild on top (processed first).
            while child.is_some() {
                stack.push(Record10 {
                    node: child.clone().expect("value is not undefined"),
                    context: Some(child_context.clone().expect("value is not undefined")),
                    phase: 0.0,
                });
                child = child
                    .as_ref()
                    .expect("value is not undefined")
                    .with(|o| o.ref_previous_sibling().clone());
            }
        } else {
            // frame.phase === walkDOM.EXIT
            callbacks_exit(
                &frame.as_ref().expect("value is not undefined").node,
                frame
                    .as_ref()
                    .expect("value is not undefined")
                    .context
                    .clone(),
            );
        }
    }
    Ok(None)
}

pub(super) fn document_new(symbol: Symbol, options: Option<Record3>) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    let mut field_content_type: Vec<u16>;
    #[allow(unused_assignments)]
    let mut field_implementation: Option<DOMImplementation> = None;
    #[allow(unused_assignments)]
    let mut field_doctype: Option<Node> = None;
    let symbol_1: Option<Symbol> = None;
    let skip_body_1: Option<bool> = Some(true);
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body_1.is_none() {
        check_symbol(symbol_1)?;
    }
    field_implementation.take();
    field_doctype.take();
    field_node_name = Some(js!("#document").to_vec());
    field_node_type = Some(9.0);
    field_document_element = Some(None);
    field_u_inc = Some(1.0);
    check_symbol(Some(symbol))?;
    let opt: Record3 = {
        let byte_optional = options.clone();
        match byte_optional {
            Some(byte_value) => byte_value,
            None => Record3 { content_type: None },
        }
    };
    field_content_type = vec![];
    let this: Node = Handle::new(NodeTsrObject::Document {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
        content_type: field_content_type,
        implementation: field_implementation,
        doctype: field_doctype,
    });
    this.with_mut(|o| {
        {
            let __tsr_value = Some(this.clone());
            *o.mut_owner_document() = __tsr_value;
        }
        {
            let __tsr_value = match opt.content_type.clone() {
                Some(choice) if !choice.is_empty() => choice,
                _ => MIME_TYPE.xml_application.clone(),
            };
            *o.mut_content_type() = __tsr_value;
        }
    });
    // The mime type of the document is determined at creation time and can not be modified.
    //
    // @type {string}
    // @see https://dom.spec.whatwg.org/#concept-document-content-type
    // @see {@link DOMImplementation}
    // @see {@link MIME_TYPE}
    // @readonly
    // @type {'html' | 'xml'}
    // @see https://dom.spec.whatwg.org/#concept-document-type
    // @see {@link DOMImplementation}
    // @readonly
    {
        let __tsr_value = Some(
            if is_html_mime_type(&(this.with(|o| o.ref_content_type().clone()))) {
                js!("html").to_vec()
            } else {
                js!("xml").to_vec()
            },
        );
        this.with_mut(|o| *o.mut_field_type() = __tsr_value);
    }
    Ok(this)
}

pub(super) fn document_insert_before(
    this: &Node,
    new_child: &Node,
    ref_child: Option<Node>,
) -> Result<Node, Error> {
    if !this.with(|o| matches!(o, NodeTsrObject::Document { .. })) {
        unreachable!("insertBefore of the class Document was used on an object of another class")
    }
    // raises
    if new_child.with(|o| {
        (*o.ref_node_type() == Some(11.0)) && matches!(o, NodeTsrObject::DocumentFragment { .. })
    }) {
        let mut child: Option<Node> = new_child.with(|o| o.ref_first_child().clone());
        while child.is_some() {
            let next: Option<Node> = child
                .as_ref()
                .expect("value is not undefined")
                .with(|o| o.ref_next_sibling().clone());
            document_insert_before(
                this,
                child.as_ref().expect("value is not undefined"),
                ref_child.clone(),
            )?;
            child = next.clone();
        }
        return Ok(new_child.clone());
    }
    u_insert_before(this, new_child, ref_child.clone(), ())?;
    {
        let __tsr_value = Some(this.clone());
        new_child.with_mut(|o| *o.mut_owner_document() = __tsr_value);
    }
    if this
        .with(|o| o.ref_document_element().clone())
        .expect("value is not undefined")
        .is_none()
        && new_child.with(|o| {
            (*o.ref_node_type() == Some(1.0)) && matches!(o, NodeTsrObject::Element { .. })
        })
    {
        {
            let __tsr_value = Some(Some(new_child.clone()));
            this.with_mut(|o| *o.mut_document_element() = __tsr_value);
        }
    }
    Ok(new_child.clone())
}

pub(super) fn document_remove_child(this: &Node, old_child: &Node) -> Result<Node, Error> {
    if !this.with(|o| matches!(o, NodeTsrObject::Document { .. })) {
        unreachable!("removeChild of the class Document was used on an object of another class")
    }
    let removed: Node = u_remove_child(this, old_child)?;
    if ::core::cmp::PartialEq::eq(
        &Some(removed.clone()).as_ref(),
        &this
            .with(|o| o.ref_document_element().clone())
            .expect("value is not undefined")
            .as_ref(),
    ) {
        {
            let __tsr_value = Some(None);
            this.with_mut(|o| *o.mut_document_element() = __tsr_value);
        }
    }
    Ok(removed)
}

pub(super) fn document_create_text_node(
    this: &Node,
    data: &Option<Vec<u16>>,
) -> Result<Node, Error> {
    if !this.with(|o| matches!(o, NodeTsrObject::Document { .. })) {
        unreachable!("createTextNode of the class Document was used on an object of another class")
    }
    let node: Node = text_new(Some(*PDC), None)?;
    {
        let __tsr_value = Some(this.clone());
        node.with_mut(|o| *o.mut_owner_document() = __tsr_value);
    }
    {
        let __tsr_value = Some(node_list_new());
        node.with_mut(|o| *o.mut_child_nodes() = __tsr_value);
    }
    character_data_append_data(&node, data.clone());
    Ok(node)
}

pub(super) fn document_create_comment(this: &Node, data: &Vec<u16>) -> Result<Node, Error> {
    if !this.with(|o| matches!(o, NodeTsrObject::Document { .. })) {
        unreachable!("createComment of the class Document was used on an object of another class")
    }
    let node: Node = comment_new(*PDC)?;
    {
        let __tsr_value = Some(this.clone());
        node.with_mut(|o| *o.mut_owner_document() = __tsr_value);
    }
    {
        let __tsr_value = Some(node_list_new());
        node.with_mut(|o| *o.mut_child_nodes() = __tsr_value);
    }
    character_data_append_data(&node, Some(data.clone()));
    Ok(node)
}

pub(super) fn document_u_create_attribute(this: &Node, name: &Vec<u16>) -> Result<Node, Error> {
    if !this.with(|o| matches!(o, NodeTsrObject::Document { .. })) {
        unreachable!(
            "_createAttribute of the class Document was used on an object of another class"
        )
    }
    let node: Node = attr_new(*PDC)?;
    {
        let __tsr_value = Some(this.clone());
        node.with_mut(|o| *o.mut_owner_document() = __tsr_value);
    }
    {
        let __tsr_value = Some(node_list_new());
        node.with_mut(|o| *o.mut_child_nodes() = __tsr_value);
    }
    node.with_mut(|o| {
        {
            let __tsr_value = Some(name.clone());
            *o.mut_name() = __tsr_value;
        }
        {
            let __tsr_value = Some(name.clone());
            *o.mut_node_name() = __tsr_value;
        }
        {
            let __tsr_value = Some(Some(name.clone()));
            *o.mut_local_name() = __tsr_value;
        }
        {
            let __tsr_value = Some(true);
            *o.mut_specified() = __tsr_value;
        }
    });
    Ok(node)
}

pub(super) fn document_create_element_ns(
    this: &Node,
    namespace_uri: &Option<Vec<u16>>,
    qualified_name: &Vec<u16>,
) -> Result<Node, Error> {
    if !this.with(|o| matches!(o, NodeTsrObject::Document { .. })) {
        unreachable!("createElementNS of the class Document was used on an object of another class")
    }
    let validated: Tuple3 = validate_and_extract(namespace_uri.clone(), qualified_name)?;
    let node: Node = element_new(*PDC)?;
    let assigned_1: NamedNodeMap = named_node_map_new();
    {
        let __tsr_value = Some(Some(assigned_1.clone()));
        node.with_mut(|o| *o.mut_attributes() = __tsr_value);
    }
    let attrs: NamedNodeMap = assigned_1.clone();
    {
        let __tsr_value = Some(node_list_new());
        node.with_mut(|o| *o.mut_child_nodes() = __tsr_value);
    }
    node.with_mut(|o| {
        {
            let __tsr_value = Some(this.clone());
            *o.mut_owner_document() = __tsr_value;
        }
        {
            let __tsr_value = Some(qualified_name.clone());
            *o.mut_node_name() = __tsr_value;
        }
        {
            let __tsr_value = Some(qualified_name.clone());
            *o.mut_tag_name() = __tsr_value;
        }
        {
            let __tsr_value = validated._0.clone();
            *o.mut_namespace_uri() = __tsr_value;
        }
        {
            let __tsr_value = validated._1.clone();
            *o.mut_prefix() = __tsr_value;
        }
        {
            let __tsr_value = validated._2.clone().map(Some);
            *o.mut_local_name() = __tsr_value;
        }
    });
    {
        let __tsr_value = Some(node.clone());
        attrs.with_mut(|o| *o.mut_owner_element() = __tsr_value);
    }
    Ok(node)
}

pub(super) fn u_on_add_attribute(doc: &Node, el: &Node, new_attr: &Node) {
    doc.with_mut(|o| {
        let __tsr_value = Some((*o.ref_inc()).expect("value is not undefined") + 1_f64);
        *o.mut_inc() = __tsr_value;
    });
    let ns: Option<Vec<u16>> = new_attr.with(|o| o.ref_namespace_uri().clone());
    if ns.as_deref() == Some(NAMESPACE.xmlns.as_slice()) {
        // update namespace
        {
            let __tsr_object = el
                .with(|o| o.ref_ns_map().clone())
                .expect("value is not undefined");
            let arg0 = {
                let byte_optional = (if (new_attr.with(|o| {
                    (o.ref_prefix().as_ref())
                        .map(|chain5| chain5.as_deref().is_some_and(|text| !text.is_empty()))
                }))
                .unwrap_or(false)
                {
                    new_attr.with(|o| o.ref_local_name().clone())
                } else {
                    Some(Some(vec![]))
                })
                .map(|chain6| {
                    let byte_optional = chain6;
                    match byte_optional {
                        Some(byte_value) => byte_value,
                        None => js!("null").to_vec(),
                    }
                });
                match byte_optional {
                    Some(byte_value) => byte_value,
                    None => js!("undefined").to_vec(),
                }
            };
            let arg1 = new_attr.with(|o| o.ref_value().clone());
            __tsr_object.with_mut(|o| o.mut_items().set(arg0, arg1))
        };
    }
}

pub(super) fn u_on_remove_attribute(doc: &Node, el: &Node, new_attr: &Node, _remove: ()) {
    doc.with_mut(|o| {
        let __tsr_value = Some((*o.ref_inc()).expect("value is not undefined") + 1_f64);
        *o.mut_inc() = __tsr_value;
    });
    let ns: Option<Vec<u16>> = new_attr.with(|o| o.ref_namespace_uri().clone());
    if ns.as_deref() == Some(NAMESPACE.xmlns.as_slice()) {
        // update namespace
        {
            let __tsr_object = el
                .with(|o| o.ref_ns_map().clone())
                .expect("value is not undefined");
            let arg0 = {
                let byte_optional = (if (new_attr.with(|o| {
                    (o.ref_prefix().as_ref())
                        .map(|chain7| chain7.as_deref().is_some_and(|text| !text.is_empty()))
                }))
                .unwrap_or(false)
                {
                    new_attr.with(|o| o.ref_local_name().clone())
                } else {
                    Some(Some(vec![]))
                })
                .map(|chain8| {
                    let byte_optional = chain8;
                    match byte_optional {
                        Some(byte_value) => byte_value,
                        None => js!("null").to_vec(),
                    }
                });
                match byte_optional {
                    Some(byte_value) => byte_value,
                    None => js!("undefined").to_vec(),
                }
            };
            __tsr_object.with_mut(|o| o.mut_items().remove(arg0.as_slice()))
        };
    }
}

pub(super) fn u_on_update_child(doc: Option<Node>, parent: &Node, new_child: Option<Node>) {
    if doc.is_some()
        && (doc
            .as_ref()
            .expect("value is not undefined")
            .with(|o| *o.ref_inc()))
        .is_some_and(__tsr_int_ops::truthy)
    {
        {
            let __tsr_value = Some(
                doc.as_ref()
                    .expect("value is not undefined")
                    .with(|o| *o.ref_inc())
                    .expect("value is not undefined")
                    + 1_f64,
            );
            doc.as_ref()
                .expect("value is not undefined")
                .with_mut(|o| *o.mut_inc() = __tsr_value);
        }
        let child_nodes: Option<NodeList> = parent.with(|o| o.ref_child_nodes().clone());
        // assumes nextSibling and previousSibling were already configured upfront
        if new_child.is_some()
            && (!(new_child
                .as_ref()
                .expect("value is not undefined")
                .with(|o| o.ref_next_sibling().clone()))
            .is_some())
        {
            // if an item has been appended, we only need to update the last index and the length
            let assigned_2: f64 =
                node_list_get_length(child_nodes.as_ref().expect("value is not undefined"));
            node_list_set_length(
                child_nodes.as_ref().expect("value is not undefined"),
                assigned_2 + 1.0,
            );
            {
                let arg0 = assigned_2;
                let arg1 = Some(new_child.clone().expect("value is not undefined"));
                child_nodes
                    .as_ref()
                    .expect("value is not undefined")
                    .with_mut(|o| {
                        o.mut_tsr_index()
                            .set_number(arg0, arg1, __tsr_int_ops::number_text)
                    })
            };
        } else {
            // otherwise we need to reindex all items,
            // which can take a while when processing nodes with a lot of children
            let mut child: Option<Node> = parent.with(|o| o.ref_first_child().clone());
            let mut i: f64 = 0.0;
            while child.is_some() {
                {
                    let arg0 = __tsr_int_ops::increment(&mut i, 1.0_f64, false);
                    let arg1 = Some(child.clone().expect("value is not undefined"));
                    child_nodes
                        .as_ref()
                        .expect("value is not undefined")
                        .with_mut(|o| {
                            o.mut_tsr_index()
                                .set_number(arg0, arg1, __tsr_int_ops::number_text)
                        })
                };
                child = child
                    .as_ref()
                    .expect("value is not undefined")
                    .with(|o| o.ref_next_sibling().clone());
            }
            node_list_set_length(child_nodes.as_ref().expect("value is not undefined"), i);
            {
                let arg0 = __tsr_int_ops::number_text(node_list_get_length(
                    child_nodes.as_ref().expect("value is not undefined"),
                ));
                child_nodes
                    .as_ref()
                    .expect("value is not undefined")
                    .with_mut(|o| o.mut_tsr_index().remove(arg0.as_slice()))
            };
        }
    }
}

pub(super) fn u_remove_child(parent_node: &Node, child: &Node) -> Result<Node, Error> {
    if !::core::cmp::PartialEq::eq(
        &Some(parent_node.clone()).as_ref(),
        &child.with(|o| o.ref_parent_node().clone()).as_ref(),
    ) {
        return Err(__tsr_error_of(dom_exception_new(
            Some(__tsr_union::NumberOrString::Number(
                DOM_EXCEPTION_NOT_FOUND_ERR,
            )),
            &(Some(js!("child's parent is not parent").to_vec())),
        )));
    }
    let old_previous_sibling: Option<Node> = child.with(|o| o.ref_previous_sibling().clone());
    let old_next_sibling: Option<Node> = child.with(|o| o.ref_next_sibling().clone());
    if old_previous_sibling.is_some() {
        old_previous_sibling
            .as_ref()
            .expect("value is not undefined")
            .with_mut(|o| *o.mut_next_sibling() = old_next_sibling.clone());
    } else {
        parent_node.with_mut(|o| *o.mut_first_child() = old_next_sibling.clone());
    }
    if old_next_sibling.is_some() {
        old_next_sibling
            .as_ref()
            .expect("value is not undefined")
            .with_mut(|o| *o.mut_previous_sibling() = old_previous_sibling.clone());
    } else {
        parent_node.with_mut(|o| *o.mut_last_child() = old_previous_sibling.clone());
    }
    u_on_update_child(
        parent_node.with(|o| o.ref_owner_document().clone()),
        parent_node,
        None,
    );
    child.with_mut(|o| {
        *o.mut_parent_node() = None;
        *o.mut_previous_sibling() = None;
        *o.mut_next_sibling() = None;
    });
    Ok(child.clone())
}

pub(super) fn has_valid_parent_node_type(node: &Node) -> bool {
    node.with(|o| {
        (((*o.ref_node_type() == Some(NODE_DOCUMENT_NODE))
            && matches!(o, NodeTsrObject::Document { .. }))
            || ((*o.ref_node_type() == Some(NODE_DOCUMENT_FRAGMENT_NODE))
                && matches!(o, NodeTsrObject::DocumentFragment { .. })))
            || ((*o.ref_node_type() == Some(NODE_ELEMENT_NODE))
                && matches!(o, NodeTsrObject::Element { .. }))
    })
}

pub(super) fn has_insertable_node_type(node: &Node) -> bool {
    node.with(|o| {
        (((((((*o.ref_node_type() == Some(NODE_CDATA_SECTION_NODE))
            && matches!(o, NodeTsrObject::CDATASection { .. }))
            || ((*o.ref_node_type() == Some(NODE_COMMENT_NODE))
                && matches!(o, NodeTsrObject::Comment { .. })))
            || ((*o.ref_node_type() == Some(NODE_DOCUMENT_FRAGMENT_NODE))
                && matches!(o, NodeTsrObject::DocumentFragment { .. })))
            || ((*o.ref_node_type() == Some(NODE_DOCUMENT_TYPE_NODE))
                && matches!(o, NodeTsrObject::DocumentType { .. })))
            || ((*o.ref_node_type() == Some(NODE_ELEMENT_NODE))
                && matches!(o, NodeTsrObject::Element { .. })))
            || ((*o.ref_node_type() == Some(NODE_PROCESSING_INSTRUCTION_NODE))
                && matches!(o, NodeTsrObject::ProcessingInstruction { .. })))
            || ((*o.ref_node_type() == Some(NODE_TEXT_NODE))
                && matches!(
                    o,
                    NodeTsrObject::Text { .. } | NodeTsrObject::CDATASection { .. }
                ))
    })
}

pub(super) fn is_doc_type_node(node: Option<Node>) -> Option<bool> {
    if node.is_some() {
        Some(
            (node
                .as_ref()
                .expect("value is not undefined")
                .with(|o| *o.ref_node_type())
                == Some(NODE_DOCUMENT_TYPE_NODE))
                && node
                    .as_ref()
                    .expect("value is not undefined")
                    .with(|o| matches!(o, NodeTsrObject::DocumentType { .. })),
        )
    } else {
        None
    }
}

pub(super) fn is_doc_type_node_2(node: Option<Option<Node>>) -> Option<Option<bool>> {
    if ((node.as_ref()).map(|chain9| chain9.is_some())).unwrap_or(false) {
        Some(Some(
            (node
                .as_ref()
                .expect("value is not undefined")
                .as_ref()
                .expect("value is not undefined")
                .with(|o| *o.ref_node_type())
                == Some(NODE_DOCUMENT_TYPE_NODE))
                && node
                    .as_ref()
                    .expect("value is not undefined")
                    .as_ref()
                    .expect("value is not undefined")
                    .with(|o| matches!(o, NodeTsrObject::DocumentType { .. })),
        ))
    } else {
        if matches!(node, Some(None)) {
            Some(None)
        } else {
            None
        }
    }
}

pub(super) fn is_element_node(node: Option<Node>) -> Option<bool> {
    if node.is_some() {
        Some(
            (node
                .as_ref()
                .expect("value is not undefined")
                .with(|o| *o.ref_node_type())
                == Some(NODE_ELEMENT_NODE))
                && node
                    .as_ref()
                    .expect("value is not undefined")
                    .with(|o| matches!(o, NodeTsrObject::Element { .. })),
        )
    } else {
        None
    }
}

pub(super) fn is_element_node_2(node: &Node) -> bool {
    node.with(|o| {
        (*o.ref_node_type() == Some(NODE_ELEMENT_NODE))
            && matches!(o, NodeTsrObject::Element { .. })
    })
}

pub(super) fn is_text_node(node: Option<Node>) -> Option<bool> {
    if node.is_some() {
        Some(
            (node
                .as_ref()
                .expect("value is not undefined")
                .with(|o| *o.ref_node_type())
                == Some(NODE_TEXT_NODE))
                && node.as_ref().expect("value is not undefined").with(|o| {
                    matches!(
                        o,
                        NodeTsrObject::Text { .. } | NodeTsrObject::CDATASection { .. }
                    )
                }),
        )
    } else {
        None
    }
}

pub(super) fn is_element_insertion_possible(doc: &Node, child: Option<Option<Node>>) -> bool {
    let parent_child_nodes: NodeList = if (doc.with(|o| o.ref_child_nodes().clone())).is_some() {
        doc.with(|o| o.ref_child_nodes().clone())
            .expect("value is not undefined")
    } else {
        node_list_new()
    };
    if (find(&parent_child_nodes, &mut is_element_node, ())).is_some()
        || (((is_doc_type_node_2(child.clone())).map(|chain10| (chain10) == Some(true)))
            .unwrap_or(false)
            && (child.is_some()
                && (child.as_ref().expect("value is not undefined").is_some()
                    && child
                        .as_ref()
                        .expect("value is not undefined")
                        .as_ref()
                        .expect("value is not undefined")
                        .with(|o| matches!(o, NodeTsrObject::DocumentType { .. })))))
    {
        return false;
    }
    let doc_type_node: Option<Node> = find(&parent_child_nodes, &mut is_doc_type_node, ());
    !((((child.as_ref()).map(|chain13| chain13.is_some())).unwrap_or(false)
        && doc_type_node.is_some())
        && (node_list_index_of(
            &parent_child_nodes,
            Some(doc_type_node.clone().expect("value is not undefined")),
        ) > node_list_index_of(
            &parent_child_nodes,
            Some(
                child
                    .clone()
                    .expect("value is not undefined")
                    .expect("value is not undefined"),
            ),
        )))
}

pub(super) fn assert_pre_insertion_validity1to5(
    parent: &Node,
    node: &Node,
    child: Option<Node>,
) -> Result<(), Error> {
    // 1. If `parent` is not a Document, DocumentFragment, or Element node, then throw a "HierarchyRequestError" DOMException.
    if !has_valid_parent_node_type(parent) {
        return Err(__tsr_error_of(dom_exception_new(
            Some(__tsr_union::NumberOrString::Number(
                DOM_EXCEPTION_HIERARCHY_REQUEST_ERR,
            )),
            &(Some(join_text!(js!("Unexpected parent node type "), {
                let byte_optional =
                    (parent.with(|o| *o.ref_node_type())).map(__tsr_int_ops::number_text);
                match byte_optional {
                    Some(byte_value) => byte_value,
                    None => js!("undefined").to_vec(),
                }
            }))),
        )));
    }
    // 2. If `node` is a host-including inclusive ancestor of `parent`, then throw a "HierarchyRequestError" DOMException.
    // not implemented!
    // 3. If `child` is non-null and its parent is not `parent`, then throw a "NotFoundError" DOMException.
    if child.is_some()
        && !::core::cmp::PartialEq::eq(
            &child
                .as_ref()
                .expect("value is not undefined")
                .with(|o| o.ref_parent_node().clone())
                .as_ref(),
            &Some(parent.clone()).as_ref(),
        )
    {
        return Err(__tsr_error_of(dom_exception_new(
            Some(__tsr_union::NumberOrString::Number(
                DOM_EXCEPTION_NOT_FOUND_ERR,
            )),
            &(Some(js!("child not in parent").to_vec())),
        )));
    }
    // 4. If `node` is not a DocumentFragment, DocumentType, Element, or CharacterData node, then throw a "HierarchyRequestError" DOMException.
    // 5. If either `node` is a Text node and `parent` is a document,
    // the sax parser currently adds top level text nodes, this will be fixed in 0.9.0
    // || (node.nodeType === Node.TEXT_NODE && parent.nodeType === Node.DOCUMENT_NODE)
    // or `node` is a doctype and `parent` is not a document, then throw a "HierarchyRequestError" DOMException.
    if (!has_insertable_node_type(node))
        || ((((is_doc_type_node_2(Some(Some(node.clone()))))
            .map(|chain15| (chain15) == Some(true)))
        .unwrap_or(false)
            && node.with(|o| matches!(o, NodeTsrObject::DocumentType { .. })))
            && ((parent
                .with(|o| *o.ref_node_type())
                .expect("value is not undefined")
                != NODE_DOCUMENT_NODE)
                || (!parent.with(|o| matches!(o, NodeTsrObject::Document { .. })))))
    {
        return Err(__tsr_error_of(dom_exception_new(
            Some(__tsr_union::NumberOrString::Number(
                DOM_EXCEPTION_HIERARCHY_REQUEST_ERR,
            )),
            &(Some(join_text!(
                js!("Unexpected node type "),
                {
                    let byte_optional =
                        (node.with(|o| *o.ref_node_type())).map(__tsr_int_ops::number_text);
                    match byte_optional {
                        Some(byte_value) => byte_value,
                        None => js!("undefined").to_vec(),
                    }
                },
                js!(" for parent node type "),
                __tsr_int_ops::number_text(
                    parent
                        .with(|o| *o.ref_node_type())
                        .expect("value is not undefined")
                )
            ))),
        )));
    }
    Ok(())
}

pub(super) fn assert_pre_insertion_validity_in_document(
    parent: &Node,
    node: &Node,
    child: Option<Option<Node>>,
) -> Result<Option<Node>, Error> {
    let parent_child_nodes: NodeList = if (parent.with(|o| o.ref_child_nodes().clone())).is_some() {
        parent
            .with(|o| o.ref_child_nodes().clone())
            .expect("value is not undefined")
    } else {
        node_list_new()
    };
    let node_child_nodes: NodeList = if (node.with(|o| o.ref_child_nodes().clone())).is_some() {
        node.with(|o| o.ref_child_nodes().clone())
            .expect("value is not undefined")
    } else {
        node_list_new()
    };
    // DocumentFragment
    if node.with(|o| {
        (*o.ref_node_type() == Some(NODE_DOCUMENT_FRAGMENT_NODE))
            && matches!(o, NodeTsrObject::DocumentFragment { .. })
    }) {
        let node_child_elements: Vec<Option<Node>> =
            node_list_filter(&node_child_nodes, &mut is_element_node);
        // If node has more than one element child or has a Text node child.
        if ((node_child_elements.as_slice().len() as f64) > 1.0)
            || (find(&node_child_nodes, &mut is_text_node, ())).is_some()
        {
            return Err(__tsr_error_of(dom_exception_new(
                Some(__tsr_union::NumberOrString::Number(
                    DOM_EXCEPTION_HIERARCHY_REQUEST_ERR,
                )),
                &(Some(js!("More than one element or text in fragment").to_vec())),
            )));
        }
        // Otherwise, if `node` has one element child and either `parent` has an element child,
        // `child` is a doctype, or `child` is non-null and a doctype is following `child`.
        if ((node_child_elements.as_slice().len() as f64) == 1.0)
            && (!is_element_insertion_possible(parent, child.clone()))
        {
            return Err(__tsr_error_of(dom_exception_new(
                Some(__tsr_union::NumberOrString::Number(
                    DOM_EXCEPTION_HIERARCHY_REQUEST_ERR,
                )),
                &(Some(js!("Element in fragment can not be inserted before doctype").to_vec())),
            )));
        }
    }
    // Element
    if (is_element_node_2(node) && node.with(|o| matches!(o, NodeTsrObject::Element { .. })))
        && (!is_element_insertion_possible(parent, child.clone()))
    {
        return Err(__tsr_error_of(dom_exception_new(
            Some(__tsr_union::NumberOrString::Number(
                DOM_EXCEPTION_HIERARCHY_REQUEST_ERR,
            )),
            &(Some(js!("Only one element can be added and only after doctype").to_vec())),
        )));
    }
    // DocumentType
    if ((is_doc_type_node_2(Some(Some(node.clone())))).map(|chain17| (chain17) == Some(true)))
        .unwrap_or(false)
        && node.with(|o| matches!(o, NodeTsrObject::DocumentType { .. }))
    {
        // `parent` has a doctype child,
        if (find(&parent_child_nodes, &mut is_doc_type_node, ())).is_some() {
            return Err(__tsr_error_of(dom_exception_new(
                Some(__tsr_union::NumberOrString::Number(
                    DOM_EXCEPTION_HIERARCHY_REQUEST_ERR,
                )),
                &(Some(js!("Only one doctype is allowed").to_vec())),
            )));
        }
        let parent_element_child: Option<Node> =
            find(&parent_child_nodes, &mut is_element_node, ());
        // `child` is non-null and an element is preceding `child`,
        if ((child.as_ref()).map(|chain18| chain18.is_some())).unwrap_or(false)
            && (node_list_index_of(&parent_child_nodes, parent_element_child.clone())
                < node_list_index_of(
                    &parent_child_nodes,
                    Some(
                        child
                            .clone()
                            .expect("value is not undefined")
                            .expect("value is not undefined"),
                    ),
                ))
        {
            return Err(__tsr_error_of(dom_exception_new(
                Some(__tsr_union::NumberOrString::Number(
                    DOM_EXCEPTION_HIERARCHY_REQUEST_ERR,
                )),
                &(Some(js!("Doctype can only be inserted before an element").to_vec())),
            )));
        }
        // or `child` is null and `parent` has an element child.
        if (!((child.as_ref()).map(|chain19| chain19.is_some())).unwrap_or(false))
            && parent_element_child.is_some()
        {
            return Err(__tsr_error_of(dom_exception_new(
                Some(__tsr_union::NumberOrString::Number(
                    DOM_EXCEPTION_HIERARCHY_REQUEST_ERR,
                )),
                &(Some(js!("Doctype can not be appended since element is present").to_vec())),
            )));
        }
    }
    Ok(None)
}

pub(super) fn u_insert_before(
    parent: &Node,
    node: &Node,
    child: Option<Node>,
    __in_document_assertion: (),
) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut new_first: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut new_last: Option<Node> = None;
    // To ensure pre-insertion validity of a node into a parent before a child, run these steps:
    assert_pre_insertion_validity1to5(parent, node, child.clone())?;
    // If parent is a document, and any of the statements below, switched on the interface node implements,
    // are true, then throw a "HierarchyRequestError" DOMException.
    if parent.with(|o| {
        (*o.ref_node_type() == Some(NODE_DOCUMENT_NODE))
            && matches!(o, NodeTsrObject::Document { .. })
    }) {
        assert_pre_insertion_validity_in_document(parent, node, Some(child.clone()))?;
    }
    let cp: Option<Node> = node.with(|o| o.ref_parent_node().clone());
    if cp.is_some() {
        // remove and update
        node_remove_child_dyn(cp.as_ref().expect("value is not undefined"), node)?;
    }
    if node.with(|o| {
        (*o.ref_node_type() == Some(11.0)) && matches!(o, NodeTsrObject::DocumentFragment { .. })
    }) {
        new_first = node.with(|o| o.ref_first_child().clone());
        if new_first.is_none() {
            return Ok(node.clone());
        }
        new_last = node.with(|o| o.ref_last_child().clone());
    } else {
        new_last = Some(node.clone());
        new_first = Some(new_last.clone().expect("value is not undefined"));
    }
    let pre: Option<Node> = if child.is_some() {
        child
            .as_ref()
            .expect("value is not undefined")
            .with(|o| o.ref_previous_sibling().clone())
    } else {
        parent.with(|o| o.ref_last_child().clone())
    };
    new_first
        .as_ref()
        .expect("value is not undefined")
        .with_mut(|o| *o.mut_previous_sibling() = pre.clone());
    new_last
        .as_ref()
        .expect("value is not undefined")
        .with_mut(|o| *o.mut_next_sibling() = child.clone());
    if pre.is_some() {
        {
            let __tsr_value = Some(new_first.clone().expect("value is not undefined"));
            pre.as_ref()
                .expect("value is not undefined")
                .with_mut(|o| *o.mut_next_sibling() = __tsr_value);
        }
    } else {
        {
            let __tsr_value = Some(new_first.clone().expect("value is not undefined"));
            parent.with_mut(|o| *o.mut_first_child() = __tsr_value);
        }
    }
    if child.is_none() {
        {
            let __tsr_value = Some(new_last.clone().expect("value is not undefined"));
            parent.with_mut(|o| *o.mut_last_child() = __tsr_value);
        }
    } else {
        {
            let __tsr_value = Some(new_last.clone().expect("value is not undefined"));
            child
                .as_ref()
                .expect("value is not undefined")
                .with_mut(|o| *o.mut_previous_sibling() = __tsr_value);
        }
    }
    {
        let mut again_3: bool = true;
        while again_3 {
            {
                let __tsr_value = Some(parent.clone());
                new_first
                    .as_ref()
                    .expect("value is not undefined")
                    .with_mut(|o| *o.mut_parent_node() = __tsr_value);
            }
            again_3 = !Handle::same(
                new_first.as_ref().expect("value is not undefined"),
                new_last.as_ref().expect("value is not undefined"),
            );
            if again_3 {
                new_first = new_first
                    .as_ref()
                    .expect("value is not undefined")
                    .with(|o| o.ref_next_sibling().clone());
                again_3 = new_first.is_some();
            }
        }
    }
    u_on_update_child(
        Some((parent.with(|o| o.ref_owner_document().clone())).unwrap_or(parent.clone())),
        parent,
        Some(node.clone()),
    );
    if node.with(|o| {
        (*o.ref_node_type() == Some(11.0)) && matches!(o, NodeTsrObject::DocumentFragment { .. })
    }) {
        node.with_mut(|o| {
            *o.mut_last_child() = None;
            *o.mut_first_child() = None;
        });
    }
    Ok(node.clone())
}

pub(super) fn element_new(symbol: Symbol) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    let symbol_2: Option<Symbol> = None;
    let skip_body_2: Option<bool> = Some(true);
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body_2.is_none() {
        check_symbol(symbol_2)?;
    }
    field_node_type = Some(1.0);
    field_attributes = Some(None);
    check_symbol(Some(symbol))?;
    field_u_ns_map = Some(shared_dict2_new(
        &Dict::<Option<Option<Vec<u16>>>>::from_entries(Vec::new()),
    ));
    let this: Node = Handle::new(NodeTsrObject::Element {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
    });
    Ok(this)
}

pub(super) fn element_u_is_in_html_document_and_namespace(this: &Node) -> bool {
    if !this.with(|o| matches!(o, NodeTsrObject::Element { .. })) {
        unreachable!(
            "_isInHTMLDocumentAndNamespace of the class Element was used on an object of another class"
        )
    }
    (({
        let __tsr_object = this
            .with(|o| o.ref_owner_document().clone())
            .expect("value is not undefined");
        __tsr_object.with(|o| o.ref_field_type().clone())
    }
    .expect("value is not undefined"))
    .as_slice()
        == js!("html"))
        && (this.with(|o| (*o.ref_namespace_uri()).as_deref() == Some(NAMESPACE.html.as_slice())))
}

pub(super) fn element_get_attribute_node(this: &Node, in_name: Vec<u16>) -> Option<Option<Node>> {
    if !this.with(|o| matches!(o, NodeTsrObject::Element { .. })) {
        unreachable!("getAttributeNode of the class Element was used on an object of another class")
    }
    let mut name: Vec<u16> = in_name;
    if element_u_is_in_html_document_and_namespace(this) {
        name = __tsr_text_ops::change_case(name.as_slice(), false);
    }
    named_node_map_get_named_item(
        &this
            .with(|o| o.ref_attributes().clone())
            .expect("value is not undefined")
            .expect("value is not undefined"),
        name,
    )
}

pub(super) fn element_set_attribute(
    this: &Node,
    in_name: Vec<u16>,
    value: &Vec<u16>,
) -> Result<(), Error> {
    if !this.with(|o| matches!(o, NodeTsrObject::Element { .. })) {
        unreachable!("setAttribute of the class Element was used on an object of another class")
    }
    let mut name: Vec<u16> = in_name;
    if element_u_is_in_html_document_and_namespace(this) {
        name = __tsr_text_ops::change_case(name.as_slice(), false);
    }
    let mut attr: Option<Option<Node>> = element_get_attribute_node(this, name.clone());
    if ((attr.as_ref()).map(|chain20| chain20.is_some())).unwrap_or(false) {
        let assigned_4: Vec<u16> = join_text!(vec![], value);
        node_set_node_value_dyn(
            attr.as_ref()
                .expect("value is not undefined")
                .as_ref()
                .expect("value is not undefined"),
            &(Some(assigned_4.clone())),
        );
        {
            let __tsr_value = Some(Some(assigned_4.clone()));
            attr.as_ref()
                .expect("value is not undefined")
                .as_ref()
                .expect("value is not undefined")
                .with_mut(|o| *o.mut_value() = __tsr_value);
        }
    } else {
        attr = Some(Some(document_u_create_attribute(
            &this
                .with(|o| o.ref_owner_document().clone())
                .expect("value is not undefined"),
            &name,
        )?));
        let assigned_5: Vec<u16> = join_text!(vec![], value);
        node_set_node_value_dyn(
            attr.as_ref()
                .expect("value is not undefined")
                .as_ref()
                .expect("value is not undefined"),
            &(Some(assigned_5.clone())),
        );
        {
            let __tsr_value = Some(Some(assigned_5.clone()));
            attr.as_ref()
                .expect("value is not undefined")
                .as_ref()
                .expect("value is not undefined")
                .with_mut(|o| *o.mut_value() = __tsr_value);
        }
        element_set_attribute_node(
            this,
            Some(
                attr.clone()
                    .expect("value is not undefined")
                    .expect("value is not undefined"),
            ),
        )?;
    }
    Ok(())
}

pub(super) fn element_set_attribute_node(
    this: &Node,
    new_attr: Option<Node>,
) -> Result<Option<Node>, Error> {
    if !this.with(|o| matches!(o, NodeTsrObject::Element { .. })) {
        unreachable!("setAttributeNode of the class Element was used on an object of another class")
    }
    named_node_map_set_named_item(
        &this
            .with(|o| o.ref_attributes().clone())
            .expect("value is not undefined")
            .expect("value is not undefined"),
        new_attr,
    )
}

pub(super) fn attr_new(symbol: Symbol) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    #[allow(unused_assignments)]
    let mut field_specified: Option<bool> = None;
    let symbol_3: Option<Symbol> = None;
    let skip_body_3: Option<bool> = Some(true);
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body_3.is_none() {
        check_symbol(symbol_3)?;
    }
    field_specified.take();
    field_node_type = Some(2.0);
    check_symbol(Some(symbol))?;
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_owner_element = Some(None);
    let this: Node = Handle::new(NodeTsrObject::Attr {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
        specified: field_specified,
    });
    Ok(this)
}

pub(super) fn character_data_new(
    symbol: Option<Symbol>,
    skip_body: Option<bool>,
) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    #[allow(unused_assignments)]
    let mut field_u_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_length: Option<f64> = None;
    let symbol_4: Option<Symbol> = None;
    let skip_body_4: Option<bool> = Some(true);
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body_4.is_none() {
        check_symbol(symbol_4)?;
    }
    field_u_data.take();
    field_length = None;
    if skip_body.is_none() {
        check_symbol(symbol)?;
    }
    let this: Node = Handle::new(NodeTsrObject::CharacterData {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
        data: field_u_data,
        length: field_length,
    });
    Ok(this)
}

pub(super) fn character_data_get_data(this: &Node) -> Vec<u16> {
    if !this.with(|o| {
        matches!(
            o,
            NodeTsrObject::CharacterData { .. }
                | NodeTsrObject::Text { .. }
                | NodeTsrObject::Comment { .. }
                | NodeTsrObject::CDATASection { .. }
                | NodeTsrObject::ProcessingInstruction { .. }
        )
    }) {
        unreachable!("data of the class CharacterData was used on an object of another class")
    }
    if !!matches!(this.with(|o| o.ref_data().clone()), Some(Some(_))) {
        this.with(|o| o.ref_data().clone())
            .expect("value is not undefined")
            .expect("value is not undefined")
    } else {
        vec![]
    }
}

pub(super) fn character_data_set_data(this: &Node, v: &Option<Option<Vec<u16>>>) {
    if !this.with(|o| {
        matches!(
            o,
            NodeTsrObject::CharacterData { .. }
                | NodeTsrObject::Text { .. }
                | NodeTsrObject::Comment { .. }
                | NodeTsrObject::CDATASection { .. }
                | NodeTsrObject::ProcessingInstruction { .. }
        )
    }) {
        unreachable!("data of the class CharacterData was used on an object of another class")
    }
    this.with_mut(|o| *o.mut_data() = v.clone());
    {
        let __tsr_value = Some(
            if ((v.as_ref()).map(|chain21| chain21.is_some())).unwrap_or(false) {
                v.as_ref()
                    .expect("value is not undefined")
                    .as_ref()
                    .expect("value is not undefined")
                    .as_slice()
                    .len() as f64
            } else {
                0_f64
            },
        );
        this.with_mut(|o| *o.mut_length() = __tsr_value);
    }
}

pub(super) fn character_data_append_data(this: &Node, in_text: Option<Vec<u16>>) {
    if !this.with(|o| {
        matches!(
            o,
            NodeTsrObject::CharacterData { .. }
                | NodeTsrObject::Text { .. }
                | NodeTsrObject::Comment { .. }
                | NodeTsrObject::CDATASection { .. }
                | NodeTsrObject::ProcessingInstruction { .. }
        )
    }) {
        unreachable!("appendData of the class CharacterData was used on an object of another class")
    }
    let mut text: Option<Vec<u16>> = in_text;
    text = Some(join_text!(
        character_data_get_data(this),
        text.as_deref().unwrap_or(js!("null"))
    ));
    let assigned_6: Vec<u16> = text.clone().expect("value is not undefined");
    character_data_set_data(this, &(Some(Some(assigned_6.clone()))));
    character_data_set_node_value(this, &(Some(assigned_6.clone())));
    {
        let __tsr_value = Some(
            text.as_ref()
                .expect("value is not undefined")
                .as_slice()
                .len() as f64,
        );
        this.with_mut(|o| *o.mut_length() = __tsr_value);
    }
}

pub(super) fn character_data_get_node_value(this: &Node) -> Option<Vec<u16>> {
    if !this.with(|o| {
        matches!(
            o,
            NodeTsrObject::CharacterData { .. }
                | NodeTsrObject::Text { .. }
                | NodeTsrObject::Comment { .. }
                | NodeTsrObject::CDATASection { .. }
                | NodeTsrObject::ProcessingInstruction { .. }
        )
    }) {
        unreachable!("nodeValue of the class CharacterData was used on an object of another class")
    }
    Some(character_data_get_data(this))
}

pub(super) fn character_data_set_node_value(this: &Node, v: &Option<Vec<u16>>) {
    if !this.with(|o| {
        matches!(
            o,
            NodeTsrObject::CharacterData { .. }
                | NodeTsrObject::Text { .. }
                | NodeTsrObject::Comment { .. }
                | NodeTsrObject::CDATASection { .. }
                | NodeTsrObject::ProcessingInstruction { .. }
        )
    }) {
        unreachable!("nodeValue of the class CharacterData was used on an object of another class")
    }
    character_data_set_data(this, &(Some(v.clone())));
}

pub(super) fn text_new(symbol: Option<Symbol>, skip_body: Option<bool>) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    #[allow(unused_assignments)]
    let mut field_u_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_length: Option<f64> = None;
    let symbol_5: Option<Symbol> = None;
    let skip_body_5: Option<bool> = Some(true);
    let symbol_6: Option<Symbol> = None;
    let skip_body_6: Option<bool> = Some(true);
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body_6.is_none() {
        check_symbol(symbol_6)?;
    }
    field_u_data.take();
    field_length = None;
    if skip_body_5.is_none() {
        check_symbol(symbol_5)?;
    }
    field_node_name = Some(js!("#text").to_vec());
    field_node_type = Some(3.0);
    if skip_body.is_none() {
        check_symbol(symbol)?;
    }
    let this: Node = Handle::new(NodeTsrObject::Text {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
        data: field_u_data,
        length: field_length,
    });
    Ok(this)
}

pub(super) fn comment_new(symbol: Symbol) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    #[allow(unused_assignments)]
    let mut field_u_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_length: Option<f64> = None;
    let symbol_7: Option<Symbol> = None;
    let skip_body_7: Option<bool> = Some(true);
    let symbol_8: Option<Symbol> = None;
    let skip_body_8: Option<bool> = Some(true);
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body_8.is_none() {
        check_symbol(symbol_8)?;
    }
    field_u_data.take();
    field_length = None;
    if skip_body_7.is_none() {
        check_symbol(symbol_7)?;
    }
    field_node_name = Some(js!("#comment").to_vec());
    field_node_type = Some(8.0);
    check_symbol(Some(symbol))?;
    let this: Node = Handle::new(NodeTsrObject::Comment {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
        data: field_u_data,
        length: field_length,
    });
    Ok(this)
}

pub(super) fn cdata_section_new(symbol: Symbol) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    #[allow(unused_assignments)]
    let mut field_u_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_length: Option<f64> = None;
    let symbol_9: Option<Symbol> = None;
    let skip_body_9: Option<bool> = Some(true);
    let symbol_10: Option<Symbol> = None;
    let skip_body_10: Option<bool> = Some(true);
    let symbol_11: Option<Symbol> = None;
    let skip_body_11: Option<bool> = Some(true);
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body_11.is_none() {
        check_symbol(symbol_11)?;
    }
    field_u_data.take();
    field_length = None;
    if skip_body_10.is_none() {
        check_symbol(symbol_10)?;
    }
    field_node_name = Some(js!("#text").to_vec());
    field_node_type = Some(3.0);
    if skip_body_9.is_none() {
        check_symbol(symbol_9)?;
    }
    field_node_name = Some(js!("#cdata-section").to_vec());
    field_node_type = Some(4.0);
    check_symbol(Some(symbol))?;
    let this: Node = Handle::new(NodeTsrObject::CDATASection {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
        data: field_u_data,
        length: field_length,
    });
    Ok(this)
}

pub(super) fn document_type_new(symbol: Symbol) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    let symbol_12: Option<Symbol> = None;
    let skip_body_12: Option<bool> = Some(true);
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body_12.is_none() {
        check_symbol(symbol_12)?;
    }
    field_node_type = Some(10.0);
    check_symbol(Some(symbol))?;
    let this: Node = Handle::new(NodeTsrObject::DocumentType {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
    });
    Ok(this)
}

pub(super) fn document_fragment_new(symbol: Symbol) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    let symbol_13: Option<Symbol> = None;
    let skip_body_13: Option<bool> = Some(true);
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body_13.is_none() {
        check_symbol(symbol_13)?;
    }
    field_node_name = Some(js!("#document-fragment").to_vec());
    field_node_type = Some(11.0);
    check_symbol(Some(symbol))?;
    let this: Node = Handle::new(NodeTsrObject::DocumentFragment {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
    });
    Ok(this)
}

pub(super) fn processing_instruction_new(symbol: Symbol) -> Result<Node, Error> {
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_value: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_node_type: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_attributes: Option<Option<NamedNodeMap>> = None;
    #[allow(unused_assignments)]
    let mut field_node_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_u_inc: Option<f64> = None;
    #[allow(unused_assignments)]
    let mut field_u_ns_map: Option<SharedDict2> = None;
    #[allow(unused_assignments)]
    let mut field_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_fieldu_type: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_document_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_tag_name: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_public_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_system_id: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_internal_subset: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_target: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_owner_element: Option<Option<Node>> = None;
    #[allow(unused_assignments)]
    let mut field_first_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_last_child: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_previous_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_next_sibling: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_parent_node: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_child_nodes: Option<NodeList> = None;
    #[allow(unused_assignments)]
    let mut field_owner_document: Option<Node> = None;
    #[allow(unused_assignments)]
    let mut field_u_u_tsru_node_value: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_namespace_uri: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_local_name: Option<Option<Vec<u16>>> = None;
    let mut field_elemen_tu_node: i32;
    let mut field_tex_tu_node: i32;
    let mut field_cdat_au_sectio_nu_node: i32;
    let mut field_processin_gu_instructio_nu_node: i32;
    let mut field_commen_tu_node: i32;
    let mut field_documen_tu_node: i32;
    let mut field_documen_tu_typ_eu_node: i32;
    let mut field_documen_tu_fragmen_tu_node: i32;
    #[allow(unused_assignments)]
    let mut field_u_data: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut field_length: Option<f64> = None;
    let symbol_14: Option<Symbol> = None;
    let skip_body_14: Option<bool> = Some(true);
    let symbol_15: Option<Symbol> = None;
    let skip_body_15: Option<bool> = Some(true);
    field_u_u_tsru_data.take();
    field_value.take();
    field_node_type.take();
    field_attributes.take();
    field_node_name.take();
    field_u_inc.take();
    field_u_ns_map.take();
    field_name.take();
    field_fieldu_type.take();
    field_document_element.take();
    field_tag_name.take();
    field_public_id.take();
    field_system_id.take();
    field_internal_subset.take();
    field_target.take();
    field_owner_element.take();
    field_first_child.take();
    field_last_child.take();
    field_previous_sibling.take();
    field_next_sibling.take();
    field_parent_node.take();
    field_child_nodes.take();
    field_owner_document.take();
    field_u_u_tsru_node_value.take();
    field_namespace_uri.take();
    field_prefix = Some(None);
    field_local_name = Some(None);
    field_elemen_tu_node = 1_i32;
    field_tex_tu_node = 3_i32;
    field_cdat_au_sectio_nu_node = 4_i32;
    field_processin_gu_instructio_nu_node = 7_i32;
    field_commen_tu_node = 8_i32;
    field_documen_tu_node = 9_i32;
    field_documen_tu_typ_eu_node = 10_i32;
    field_documen_tu_fragmen_tu_node = 11_i32;
    if skip_body_15.is_none() {
        check_symbol(symbol_15)?;
    }
    field_u_data.take();
    field_length = None;
    if skip_body_14.is_none() {
        check_symbol(symbol_14)?;
    }
    field_node_type = Some(7.0);
    check_symbol(Some(symbol))?;
    let this: Node = Handle::new(NodeTsrObject::ProcessingInstruction {
        tsr_data: field_u_u_tsru_data,
        value: field_value,
        node_type: field_node_type,
        attributes: field_attributes,
        node_name: field_node_name,
        inc: field_u_inc,
        ns_map: field_u_ns_map,
        name: field_name,
        field_type: field_fieldu_type,
        document_element: field_document_element,
        tag_name: field_tag_name,
        public_id: field_public_id,
        system_id: field_system_id,
        internal_subset: field_internal_subset,
        target: field_target,
        owner_element: field_owner_element,
        first_child: field_first_child,
        last_child: field_last_child,
        previous_sibling: field_previous_sibling,
        next_sibling: field_next_sibling,
        parent_node: field_parent_node,
        child_nodes: field_child_nodes,
        owner_document: field_owner_document,
        tsr_node_value: field_u_u_tsru_node_value,
        namespace_uri: field_namespace_uri,
        prefix: field_prefix,
        local_name: field_local_name,
        element_node: f64::from(field_elemen_tu_node),
        text_node: f64::from(field_tex_tu_node),
        cdata_section_node: f64::from(field_cdat_au_sectio_nu_node),
        processing_instruction_node: f64::from(field_processin_gu_instructio_nu_node),
        comment_node: f64::from(field_commen_tu_node),
        document_node: f64::from(field_documen_tu_node),
        document_type_node: f64::from(field_documen_tu_typ_eu_node),
        document_fragment_node: f64::from(field_documen_tu_fragmen_tu_node),
        data: field_u_data,
        length: field_length,
    });
    Ok(this)
}

pub(super) fn xml_serializer_new() -> XMLSerializer {
    let this: XMLSerializer = Handle::new(XMLSerializerTsrObject::XMLSerializer {});
    this
}

pub(super) fn xml_serializer_serialize_to_string(
    _this: &XMLSerializer,
    node: &Node,
    options: Option<Record2>,
) -> Result<Vec<u16>, Error> {
    node_serialize_to_string(node, options)
}

pub(super) fn node_serialize_to_string(
    __this: &Node,
    options: Option<Record2>,
) -> Result<Vec<u16>, Error> {
    #[allow(unused_assignments)]
    let mut prefix: Option<Option<Vec<u16>>> = None;
    #[allow(unused_assignments)]
    let mut visible_namespaces: Option<SharedArray3> = None;
    // Normalize the user-supplied options into a single internal opts object so that the
    // internal serializer always works with a consistent shape rather than positional flags.
    #[allow(unused_assignments)]
    let mut opts: Option<Record5> = None;
    if options.is_some() {
        opts = Some(Record5 {
            require_well_formed: !(!((options
                .as_ref()
                .expect("value is not undefined")
                .require_well_formed)
                == Some(true))),
            split_cdata_sections: options
                .as_ref()
                .expect("value is not undefined")
                .split_cdata_sections
                != Some(false),
            node_filter: (),
        });
    } else {
        opts = Some(Record5 {
            require_well_formed: false,
            split_cdata_sections: true,
            node_filter: (),
        });
    }
    let buf: SharedArray1 = shared_array1_new(Vec::<Option<Option<Vec<u16>>>>::new().as_slice());
    let ref_node: Node = if __this.with(|o| *o.ref_node_type()) == Some(9.0) {
        if (__this.with(|o| (o.ref_document_element().as_ref()).map(|chain22| chain22.is_some())))
            .unwrap_or(false)
        {
            __this
                .with(|o| o.ref_document_element().clone())
                .expect("value is not undefined")
                .expect("value is not undefined")
        } else {
            __this.clone()
        }
    } else {
        __this.clone()
    };
    prefix = ref_node.with(|o| o.ref_prefix().clone());
    let uri: Option<Vec<u16>> = ref_node.with(|o| o.ref_namespace_uri().clone());
    if uri.as_deref().is_some_and(|text| !text.is_empty()) && !matches!(prefix, Some(Some(_))) {
        prefix = Some(node_lookup_prefix(
            &ref_node,
            &(Some(uri.clone().expect("value is not undefined"))),
        ));
        if prefix.as_ref().expect("value is not undefined").is_none() {
            // {namespace:uri,prefix:''}
            visible_namespaces = Some(shared_array3_new(
                vec![{
                    let property23 = Some(Some(uri.clone().expect("value is not undefined")));
                    Record {
                        prefix: Some(None),
                        namespace: property23,
                    }
                }]
                .as_slice(),
            ));
        }
    }
    serialize_to_string(
        Some(__this.clone()),
        &buf,
        visible_namespaces.clone().map(Some),
        Some(opts.clone().expect("value is not undefined")),
    )?;
    Ok(buf.with(|o| {
        o.ref_items()
            .iter()
            .map(|value| {
                value
                    .as_ref()
                    .and_then(|value| value.as_deref())
                    .unwrap_or(&[])
            })
            .collect::<Vec<&[u16]>>()
            .join([].as_slice())
    }))
}

pub(super) fn need_namespace_define(
    node: Option<Option<Node>>,
    _is_html: bool,
    visible_namespaces: &SharedArray3,
) -> bool {
    let prefix: Vec<u16> = if (node
        .as_ref()
        .expect("value is not undefined")
        .as_ref()
        .expect("value is not undefined")
        .with(|o| {
            (o.ref_prefix().as_ref())
                .map(|chain24| chain24.as_deref().is_some_and(|text| !text.is_empty()))
        }))
    .unwrap_or(false)
    {
        node.as_ref()
            .expect("value is not undefined")
            .as_ref()
            .expect("value is not undefined")
            .with(|o| o.ref_prefix().clone())
            .expect("value is not undefined")
            .expect("value is not undefined")
    } else {
        vec![]
    };
    let uri: Option<Vec<u16>> = node
        .as_ref()
        .expect("value is not undefined")
        .as_ref()
        .expect("value is not undefined")
        .with(|o| o.ref_namespace_uri().clone());
    // According to [Namespaces in XML 1.0](https://www.w3.org/TR/REC-xml-names/#ns-using) ,
    // and more specifically https://www.w3.org/TR/REC-xml-names/#nsc-NoPrefixUndecl :
    // > In a namespace declaration for a prefix [...], the attribute value MUST NOT be empty.
    // in a similar manner [Namespaces in XML 1.1](https://www.w3.org/TR/xml-names11/#ns-using)
    // and more specifically https://www.w3.org/TR/xml-names11/#nsc-NSDeclared :
    // > [...] Furthermore, the attribute value [...] must not be an empty string.
    // so serializing empty namespace value like xmlns:ds="" would produce an invalid XML document.
    if !uri.as_deref().is_some_and(|text| !text.is_empty()) {
        return false;
    }
    if ((prefix.as_slice() == js!("xml"))
        && (uri.as_ref().expect("value is not undefined").as_slice() == NAMESPACE.xml.as_slice()))
        || (uri.as_ref().expect("value is not undefined").as_slice() == NAMESPACE.xmlns.as_slice())
    {
        return false;
    }
    let mut i: f64 = visible_namespaces.with(|o| o.ref_items().len() as f64);
    while __tsr_int_ops::truthy(__tsr_int_ops::increment(&mut i, -1.0_f64, false)) {
        let at_ns: f64 = i;
        // get namespace prefix
        if visible_namespaces.with(|o| {
            __tsr_array_ops::at_ref((o.ref_items()).as_slice(), at_ns)
                .expect("value is not undefined")
                .prefix
                .as_ref()
                .map(|value| value.as_deref())
                == Some(Some(prefix.as_slice()))
        }) {
            return visible_namespaces.with(|o| {
                __tsr_array_ops::at_ref((o.ref_items()).as_slice(), at_ns)
                    .expect("value is not undefined")
                    .namespace
                    .as_ref()
                    .map(|value| value.as_deref())
                    != Some(Some(
                        uri.as_ref().expect("value is not undefined").as_slice(),
                    ))
            });
        }
    }
    true
}

pub(super) fn add_serialized_attribute(
    buf: &SharedArray1,
    qualified_name: &Option<Vec<u16>>,
    value: &Option<Option<Vec<u16>>>,
    require_well_formed: bool,
) -> Result<(), Error> {
    if require_well_formed
        && (!__tsr_regex::test(
            &__TSR_REGEX_0,
            qualified_name.as_deref().unwrap_or(js!("undefined")),
        ))
    {
        return Err(__tsr_error_of(dom_exception_new(
            Some(__tsr_union::NumberOrString::String(join_text!(
                js!("The attribute name \""),
                qualified_name.as_deref().unwrap_or(js!("undefined")),
                js!("\" is not a valid XML QName")
            ))),
            &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())),
        )));
    }
    {
        let arg0 = Some(Some(js!(" ").to_vec()));
        let arg1 = qualified_name.clone().map(Some);
        let arg2 = Some(Some(js!("=\"").to_vec()));
        let arg3 = Some(Some({
            let __tsr_text: Vec<u16> = value
                .as_ref()
                .expect("value is not undefined")
                .as_ref()
                .expect("value is not undefined")
                .as_slice()
                .to_vec();
            let mut replace = |replace_arg0: Vec<u16>| -> Vec<u16> { u_xml_encoder(&replace_arg0) };
            let mut output: Vec<u16> = Vec::with_capacity(__tsr_text.len());
            let mut copied = 0usize;
            for caps in __tsr_regex::found(&__TSR_REGEX_1, &__tsr_text) {
                let range = caps[0].expect("a match has a range");
                let piece = replace(__tsr_text[range.0..range.1].to_vec());
                if range.0 >= copied {
                    output.extend_from_slice(&__tsr_text[copied..range.0]);
                    output.extend(piece);
                    copied = range.1;
                }
            }
            output.extend_from_slice(&__tsr_text[copied.min(__tsr_text.len())..]);
            output
        }));
        let arg4 = Some(Some(js!("\"").to_vec()));
        buf.with_mut(|o| o.mut_items().extend([arg0, arg1, arg2, arg3, arg4]))
    };
    Ok(())
}

pub(super) fn serialize_to_string(
    node: Option<Node>,
    buf: &SharedArray1,
    in_visible_namespaces: Option<Option<SharedArray3>>,
    opts: Option<Record5>,
) -> Result<(), Error> {
    let mut visible_namespaces: Option<Option<SharedArray3>> = in_visible_namespaces;
    if !((visible_namespaces.as_ref()).map(|chain25| chain25.is_some())).unwrap_or(false) {
        visible_namespaces = Some(Some(shared_array3_new(Vec::<Record>::new().as_slice())));
    }
    let _: () = opts.as_ref().expect("value is not undefined").node_filter;
    let require_well_formed: bool = opts
        .as_ref()
        .expect("value is not undefined")
        .require_well_formed;
    let split_cdata_sections: bool = opts
        .as_ref()
        .expect("value is not undefined")
        .split_cdata_sections;
    let doc: Option<Node> = if (node
        .as_ref()
        .expect("value is not undefined")
        .with(|o| *o.ref_node_type())
        == Some(9.0))
        && (node.is_some()
            && node
                .as_ref()
                .expect("value is not undefined")
                .with(|o| matches!(o, NodeTsrObject::Document { .. })))
    {
        Some(node.clone().expect("value is not undefined"))
    } else {
        node.as_ref()
            .expect("value is not undefined")
            .with(|o| o.ref_owner_document().clone())
    };
    let is_html: bool = (doc
        .as_ref()
        .expect("value is not undefined")
        .with(|o| o.ref_field_type().clone())
        .expect("value is not undefined"))
    .as_slice()
        == js!("html");
    walk_dom(
        node.as_ref().expect("value is not undefined"),
        &Record4 {
            ns: visible_namespaces
                .clone()
                .expect("value is not undefined")
                .expect("value is not undefined"),
            tag: None,
        },
        &mut |n: &Node, ctx: Option<Record4>| -> Result<Option<Record4>, Error> {
            let namespaces: SharedArray3 = ctx.as_ref().expect("value is not undefined").ns.clone();
            // case ENTITY_NODE:
            // case NOTATION_NODE:
            let switch26: Option<f64> = n.with(|o| *o.ref_node_type());
            if switch26 == Some(1.0) {
                let attrs: Option<Option<NamedNodeMap>> = n.with(|o| o.ref_attributes().clone());
                let len: f64 = attrs
                    .as_ref()
                    .expect("value is not undefined")
                    .as_ref()
                    .expect("value is not undefined")
                    .with(|o| *o.ref_length());
                let node_name: Option<Vec<u16>> = n.with(|o| o.ref_tag_name().clone());
                let mut prefixed_node_name: Option<Vec<u16>> = node_name.clone();
                if ((!is_html)
                    && (!(n.with(|o| {
                        (o.ref_prefix().as_ref())
                            .map(|chain31| chain31.as_deref().is_some_and(|text| !text.is_empty()))
                    }))
                    .unwrap_or(false)))
                    && n.with(|o| {
                        (*o.ref_namespace_uri())
                            .as_deref()
                            .is_some_and(|text| !text.is_empty())
                    })
                {
                    #[allow(unused_assignments)]
                    let mut default_ns: Option<Option<Vec<u16>>> = None;
                    // lookup current default ns from `xmlns` attribute
                    {
                        let mut ai: f64 = 0.0;
                        while ai
                            < attrs
                                .as_ref()
                                .expect("value is not undefined")
                                .as_ref()
                                .expect("value is not undefined")
                                .with(|o| *o.ref_length())
                        {
                            if ({
                                let __tsr_object = named_node_map_item(
                                    attrs
                                        .as_ref()
                                        .expect("value is not undefined")
                                        .as_ref()
                                        .expect("value is not undefined"),
                                    ai,
                                )
                                .expect("value is not undefined")
                                .expect("value is not undefined");
                                __tsr_object.with(|o| o.ref_name().clone())
                            })
                            .as_deref()
                                == Some(js!("xmlns"))
                            {
                                default_ns = {
                                    let __tsr_object = named_node_map_item(
                                        attrs
                                            .as_ref()
                                            .expect("value is not undefined")
                                            .as_ref()
                                            .expect("value is not undefined"),
                                        ai,
                                    )
                                    .expect("value is not undefined")
                                    .expect("value is not undefined");
                                    __tsr_object.with(|o| o.ref_value().clone())
                                };
                                break;
                            }
                            ai += 1.0;
                        }
                    }
                    if !((default_ns.as_ref())
                        .map(|chain32| chain32.as_deref().is_some_and(|text| !text.is_empty())))
                    .unwrap_or(false)
                    {
                        // lookup current default ns in visibleNamespaces
                        {
                            let mut nsi: i64 =
                                namespaces.with(|o| o.ref_items().len() as i64) - 1_i64;
                            while nsi >= 0_i64 {
                                let at_ns_entry: f64 = nsi as f64;
                                if (namespaces.with(|o| {
                                    __tsr_array_ops::at_ref((o.ref_items()).as_slice(), at_ns_entry)
                                        .expect("value is not undefined")
                                        .prefix
                                        .as_ref()
                                        .map(|value| value.as_deref())
                                        == Some(Some([].as_slice()))
                                })) && ((namespaces.with(|o| {
                                    __tsr_array_ops::at_ref((o.ref_items()).as_slice(), at_ns_entry)
                                        .expect("value is not undefined")
                                        .namespace
                                        .clone()
                                }))
                                .as_ref()
                                .map(|value| value.as_deref())
                                    == Some((n.with(|o| o.ref_namespace_uri().clone())).as_deref()))
                                {
                                    default_ns = Some(Some(
                                        namespaces
                                            .with(|o| {
                                                __tsr_array_ops::at_ref(
                                                    (o.ref_items()).as_slice(),
                                                    at_ns_entry,
                                                )
                                                .expect("value is not undefined")
                                                .namespace
                                                .clone()
                                            })
                                            .expect("value is not undefined")
                                            .expect("value is not undefined"),
                                    ));
                                    break;
                                }
                                nsi -= 1_i64;
                            }
                        }
                    }
                    if n.with(|o| {
                        default_ns.as_ref().map(|value| value.as_deref())
                            != Some((*o.ref_namespace_uri()).as_deref())
                    }) {
                        {
                            let mut nsi: i64 =
                                namespaces.with(|o| o.ref_items().len() as i64) - 1_i64;
                            while nsi >= 0_i64 {
                                let ns_entry: Option<Record> = {
                                    let __tsr_index = nsi as f64;
                                    namespaces.with(|o| {
                                        __tsr_array_ops::at(o.ref_items().as_slice(), __tsr_index)
                                    })
                                };
                                if n.with(|o| {
                                    ns_entry
                                        .as_ref()
                                        .expect("value is not undefined")
                                        .namespace
                                        .as_ref()
                                        .map(|value| value.as_deref())
                                        == Some((*o.ref_namespace_uri()).as_deref())
                                }) {
                                    if ((ns_entry
                                        .as_ref()
                                        .expect("value is not undefined")
                                        .prefix
                                        .as_ref())
                                    .map(|chain33| {
                                        chain33.as_deref().is_some_and(|text| !text.is_empty())
                                    }))
                                    .unwrap_or(false)
                                    {
                                        prefixed_node_name = Some(join_text!(
                                            ns_entry
                                                .as_ref()
                                                .expect("value is not undefined")
                                                .prefix
                                                .clone()
                                                .expect("value is not undefined")
                                                .expect("value is not undefined"),
                                            js!(":"),
                                            node_name.as_deref().unwrap_or(js!("undefined"))
                                        ));
                                    }
                                    break;
                                }
                                nsi -= 1_i64;
                            }
                        }
                    }
                }
                if require_well_formed
                    && (!__tsr_regex::test(
                        &__TSR_REGEX_0,
                        prefixed_node_name.as_deref().unwrap_or(js!("undefined")),
                    ))
                {
                    return Err(__tsr_error_of(dom_exception_new(
                        Some(__tsr_union::NumberOrString::String(join_text!(
                            js!("The element name \""),
                            prefixed_node_name.as_deref().unwrap_or(js!("undefined")),
                            js!("\" is not a valid XML QName")
                        ))),
                        &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())),
                    )));
                }
                {
                    let arg0 = Some(Some(js!("<").to_vec()));
                    let arg1 = prefixed_node_name.clone().map(Some);
                    buf.with_mut(|o| o.mut_items().extend([arg0, arg1]))
                };
                // Build a fresh namespace snapshot for this element's children.
                // The slice prevents sibling elements from inheriting each other's declarations.
                let child_namespaces: SharedArray3 = shared_array3_new(
                    __tsr_object::operand(
                        (0.0, ::core::primitive::f64::INFINITY),
                        |(start, end)| {
                            namespaces.with(|o| {
                                __tsr_array_ops::slice(o.ref_items().as_slice(), start, end)
                            })
                        },
                    )
                    .as_slice(),
                );
                {
                    let mut i: f64 = 0.0;
                    while i < len {
                        // add namespaces for attributes
                        let attr: Option<Option<Node>> = named_node_map_item(
                            attrs
                                .as_ref()
                                .expect("value is not undefined")
                                .as_ref()
                                .expect("value is not undefined"),
                            i,
                        );
                        if attr
                            .as_ref()
                            .expect("value is not undefined")
                            .as_ref()
                            .expect("value is not undefined")
                            .with(|o| {
                                (*o.ref_prefix()).as_ref().map(|value| value.as_deref())
                                    == Some(Some(js!("xmlns")))
                            })
                        {
                            {
                                let arg0 = Record {
                                    prefix: attr
                                        .as_ref()
                                        .expect("value is not undefined")
                                        .as_ref()
                                        .expect("value is not undefined")
                                        .with(|o| o.ref_local_name().clone()),
                                    namespace: attr
                                        .as_ref()
                                        .expect("value is not undefined")
                                        .as_ref()
                                        .expect("value is not undefined")
                                        .with(|o| o.ref_value().clone()),
                                };
                                child_namespaces.with_mut(|o| o.mut_items().push(arg0))
                            };
                        } else {
                            if attr
                                .as_ref()
                                .expect("value is not undefined")
                                .as_ref()
                                .expect("value is not undefined")
                                .with(|o| (*o.ref_node_name()).as_deref() == Some(js!("xmlns")))
                            {
                                {
                                    let arg0 = Record {
                                        prefix: Some(Some(vec![])),
                                        namespace: attr
                                            .as_ref()
                                            .expect("value is not undefined")
                                            .as_ref()
                                            .expect("value is not undefined")
                                            .with(|o| o.ref_value().clone()),
                                    };
                                    child_namespaces.with_mut(|o| o.mut_items().push(arg0))
                                };
                            }
                        }
                        i += 1.0;
                    }
                }
                {
                    let mut i: f64 = 0.0;
                    while i < len {
                        let attr: Option<Option<Node>> = named_node_map_item(
                            attrs
                                .as_ref()
                                .expect("value is not undefined")
                                .as_ref()
                                .expect("value is not undefined"),
                            i,
                        );
                        if need_namespace_define(attr.clone(), is_html, &child_namespaces) {
                            let attr_prefix: Vec<u16> = if (attr
                                .as_ref()
                                .expect("value is not undefined")
                                .as_ref()
                                .expect("value is not undefined")
                                .with(|o| {
                                    (o.ref_prefix().as_ref()).map(|chain34| {
                                        chain34.as_deref().is_some_and(|text| !text.is_empty())
                                    })
                                }))
                            .unwrap_or(false)
                            {
                                attr.as_ref()
                                    .expect("value is not undefined")
                                    .as_ref()
                                    .expect("value is not undefined")
                                    .with(|o| o.ref_prefix().clone())
                                    .expect("value is not undefined")
                                    .expect("value is not undefined")
                            } else {
                                vec![]
                            };
                            let uri: Option<Vec<u16>> = attr
                                .as_ref()
                                .expect("value is not undefined")
                                .as_ref()
                                .expect("value is not undefined")
                                .with(|o| o.ref_namespace_uri().clone());
                            add_serialized_attribute(
                                buf,
                                &(Some(if !attr_prefix.as_slice().is_empty() {
                                    join_text!(js!("xmlns:"), attr_prefix)
                                } else {
                                    js!("xmlns").to_vec()
                                })),
                                &(Some(uri.clone())),
                                require_well_formed,
                            )?;
                            {
                                let arg0 = Record {
                                    prefix: Some(Some(attr_prefix.clone())),
                                    namespace: Some(uri.clone()),
                                };
                                child_namespaces.with_mut(|o| o.mut_items().push(arg0))
                            };
                        }
                        // Apply nodeFilter and serialize the attribute.
                        let filtered_attr: Option<Option<Node>> = attr.clone();
                        if ((filtered_attr.as_ref()).map(|chain35| chain35.is_some()))
                            .unwrap_or(false)
                        {
                            add_serialized_attribute(
                                buf,
                                &(filtered_attr
                                    .as_ref()
                                    .expect("value is not undefined")
                                    .as_ref()
                                    .expect("value is not undefined")
                                    .with(|o| o.ref_name().clone())),
                                &(filtered_attr
                                    .as_ref()
                                    .expect("value is not undefined")
                                    .as_ref()
                                    .expect("value is not undefined")
                                    .with(|o| o.ref_value().clone())),
                                require_well_formed,
                            )?;
                        }
                        i += 1.0;
                    }
                }
                // add namespace for current node
                if (node_name.as_deref() == prefixed_node_name.as_deref())
                    && need_namespace_define(Some(Some(n.clone())), is_html, &child_namespaces)
                {
                    let node_prefix: Vec<u16> = if (n.with(|o| {
                        (o.ref_prefix().as_ref())
                            .map(|chain36| chain36.as_deref().is_some_and(|text| !text.is_empty()))
                    }))
                    .unwrap_or(false)
                    {
                        n.with(|o| o.ref_prefix().clone())
                            .expect("value is not undefined")
                            .expect("value is not undefined")
                    } else {
                        vec![]
                    };
                    let uri: Option<Vec<u16>> = n.with(|o| o.ref_namespace_uri().clone());
                    add_serialized_attribute(
                        buf,
                        &(Some(if !node_prefix.as_slice().is_empty() {
                            join_text!(js!("xmlns:"), node_prefix)
                        } else {
                            js!("xmlns").to_vec()
                        })),
                        &(Some(uri.clone())),
                        require_well_formed,
                    )?;
                    {
                        let arg0 = Record {
                            prefix: Some(Some(node_prefix.clone())),
                            namespace: Some(uri.clone()),
                        };
                        child_namespaces.with_mut(|o| o.mut_items().push(arg0))
                    };
                }
                // in XML elements can be closed when they have no children
                let mut can_close_tag: bool = !(n.with(|o| o.ref_first_child().clone())).is_some();
                if can_close_tag
                    && (is_html
                        || (n.with(|o| {
                            (*o.ref_namespace_uri()).as_deref() == Some(NAMESPACE.html.as_slice())
                        })))
                {
                    // in HTML (doc or ns) only void elements can be closed right away
                    can_close_tag = is_html_void_element(&node_name);
                }
                if can_close_tag {
                    {
                        let arg0 = Some(Some(js!("/>").to_vec()));
                        buf.with_mut(|o| o.mut_items().push(arg0))
                    };
                    // Self-closing: no children and no closing tag needed from exit.
                    return Ok(None);
                }
                {
                    let arg0 = Some(Some(js!(">").to_vec()));
                    buf.with_mut(|o| o.mut_items().push(arg0))
                };
                // HTML raw text elements: serialize children as raw data without further descent.
                if is_html && is_html_raw_text_element(&node_name) {
                    let mut child: Option<Node> = n.with(|o| o.ref_first_child().clone());
                    while child.is_some() {
                        if ((node_get_data_dyn(child.as_ref().expect("value is not undefined")))
                            .map(|chain37| chain37.as_deref().is_some_and(|text| !text.is_empty())))
                        .unwrap_or(false)
                        {
                            {
                                let arg0 = node_get_data_dyn(
                                    child.as_ref().expect("value is not undefined"),
                                );
                                buf.with_mut(|o| o.mut_items().push(arg0))
                            };
                        } else {
                            serialize_to_string(
                                Some(child.clone().expect("value is not undefined")),
                                buf,
                                Some(Some(shared_array3_new(
                                    __tsr_object::operand(
                                        (0.0, ::core::primitive::f64::INFINITY),
                                        |(start, end)| {
                                            child_namespaces.with(|o| {
                                                __tsr_array_ops::slice(
                                                    o.ref_items().as_slice(),
                                                    start,
                                                    end,
                                                )
                                            })
                                        },
                                    )
                                    .as_slice(),
                                ))),
                                opts.clone(),
                            )?;
                        }
                        child = child
                            .as_ref()
                            .expect("value is not undefined")
                            .with(|o| o.ref_next_sibling().clone());
                    }
                    {
                        let arg0 = Some(Some(js!("</").to_vec()));
                        let arg1 = prefixed_node_name.clone().map(Some);
                        let arg2 = Some(Some(js!(">").to_vec()));
                        buf.with_mut(|o| o.mut_items().extend([arg0, arg1, arg2]))
                    };
                    // Children handled manually above; prevent walkDOM from also traversing them.
                    return Ok(None);
                }
                // Return child context so walkDOM descends; exit will emit the closing tag.
                Ok(Some(Record4 {
                    ns: child_namespaces.clone(),
                    tag: prefixed_node_name.clone(),
                }))
            } else {
                if (switch26 == Some(9.0)) || (switch26 == Some(11.0)) {
                    if (require_well_formed
                        && ((n
                            .with(|o| *o.ref_node_type())
                            .expect("value is not undefined")
                            == 9.0)
                            && n.with(|o| matches!(o, NodeTsrObject::Document { .. }))))
                        && n.with(|o| o.ref_document_element().clone())
                            .expect("value is not undefined")
                            .is_none()
                    {
                        return Err(__tsr_error_of(dom_exception_new(
                            Some(__tsr_union::NumberOrString::String(
                                js!("The Document has no documentElement").to_vec(),
                            )),
                            &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())),
                        )));
                    }
                    // Pass namespaces through; each child element will slice independently.
                    Ok(Some(Record4 {
                        ns: namespaces.clone(),
                        tag: None,
                    }))
                } else {
                    if switch26 == Some(2.0) {
                        add_serialized_attribute(
                            buf,
                            &(n.with(|o| o.ref_name().clone())),
                            &(n.with(|o| o.ref_value().clone())),
                            require_well_formed,
                        )?;
                        Ok(None)
                    } else {
                        if switch26 == Some(3.0) {
                            // The ampersand character (&) and the left angle bracket (<) must not appear in their literal form,
                            // except when used as markup delimiters, or within a comment, a processing instruction,
                            // or a CDATA section.
                            // If they are needed elsewhere, they must be escaped using either numeric character
                            // references or the strings `&amp;` and `&lt;` respectively.
                            // The right angle bracket (>) may be represented using the string " &gt; ",
                            // and must, for compatibility, be escaped using either `&gt;`,
                            // or a character reference when it appears in the string `]]>` in content,
                            // when that string is not marking the end of a CDATA section.
                            //
                            // In the content of elements, character data is any string of characters which does not
                            // contain the start-delimiter of any markup and does not include the CDATA-section-close
                            // delimiter, `]]>`.
                            //
                            // @see https://www.w3.org/TR/xml/#NT-CharData
                            // @see https://w3c.github.io/DOM-Parsing/#xml-serializing-a-text-node
                            if require_well_formed
                                && __tsr_regex::test(
                                    &__TSR_REGEX_4,
                                    ({
                                        let byte_optional = (node_get_data_dyn(n)).map(|chain30| {
                                            let byte_optional = chain30;
                                            match byte_optional {
                                                Some(byte_value) => byte_value,
                                                None => js!("null").to_vec(),
                                            }
                                        });
                                        match byte_optional {
                                            Some(byte_value) => byte_value,
                                            None => js!("undefined").to_vec(),
                                        }
                                    })
                                    .as_slice(),
                                )
                            {
                                return Err(__tsr_error_of(dom_exception_new(Some(__tsr_union::NumberOrString::String(js!("The Text node data contains characters outside the XML Char production").to_vec())), &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())))));
                            }
                            {
                                let arg0 = Some(Some({
                                    let __tsr_text: Vec<u16> = (node_get_data_dyn(n)
                                        .expect("value is not undefined")
                                        .expect("value is not undefined"))
                                    .as_slice()
                                    .to_vec();
                                    let mut replace = |replace_arg0: Vec<u16>| -> Vec<u16> {
                                        u_xml_encoder(&replace_arg0)
                                    };
                                    let mut output: Vec<u16> = Vec::with_capacity(__tsr_text.len());
                                    let mut copied = 0usize;
                                    for caps in __tsr_regex::found(&__TSR_REGEX_8, &__tsr_text) {
                                        let range = caps[0].expect("a match has a range");
                                        let piece = replace(__tsr_text[range.0..range.1].to_vec());
                                        if range.0 >= copied {
                                            output.extend_from_slice(&__tsr_text[copied..range.0]);
                                            output.extend(piece);
                                            copied = range.1;
                                        }
                                    }
                                    output.extend_from_slice(
                                        &__tsr_text[copied.min(__tsr_text.len())..],
                                    );
                                    output
                                }));
                                buf.with_mut(|o| o.mut_items().push(arg0))
                            };
                            Ok(None)
                        } else {
                            if switch26 == Some(4.0) {
                                if require_well_formed
                                    && (__tsr_text_ops::index_of(
                                        (node_get_data_dyn(n)
                                            .expect("value is not undefined")
                                            .expect("value is not undefined"))
                                        .as_slice(),
                                        js!("]]>"),
                                        0.0_f64,
                                    ) != (-1.0))
                                {
                                    return Err(__tsr_error_of(dom_exception_new(
                                        Some(__tsr_union::NumberOrString::String(
                                            js!("The CDATASection data contains \"]]>\"").to_vec(),
                                        )),
                                        &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())),
                                    )));
                                }
                                if split_cdata_sections {
                                    {
                                        let arg0 = Some(Some(js!("<![CDATA[").to_vec()));
                                        let arg1 = Some(Some(__tsr_text_ops::rejoin(
                                            (node_get_data_dyn(n)
                                                .expect("value is not undefined")
                                                .expect("value is not undefined"))
                                            .as_slice(),
                                            &[93, 93, 62],
                                            js!("]]]]><![CDATA[>"),
                                        )));
                                        let arg2 = Some(Some(js!("]]>").to_vec()));
                                        buf.with_mut(|o| o.mut_items().extend([arg0, arg1, arg2]))
                                    };
                                } else {
                                    {
                                        let arg0 = Some(Some(js!("<![CDATA[").to_vec()));
                                        let arg1 = node_get_data_dyn(n);
                                        let arg2 = Some(Some(js!("]]>").to_vec()));
                                        buf.with_mut(|o| o.mut_items().extend([arg0, arg1, arg2]))
                                    };
                                }
                                Ok(None)
                            } else {
                                if switch26 == Some(8.0) {
                                    if require_well_formed {
                                        if __tsr_regex::test(
                                            &__TSR_REGEX_4,
                                            ({
                                                let byte_optional =
                                                    (node_get_data_dyn(n)).map(|chain29| {
                                                        let byte_optional = chain29;
                                                        match byte_optional {
                                                            Some(byte_value) => byte_value,
                                                            None => js!("null").to_vec(),
                                                        }
                                                    });
                                                match byte_optional {
                                                    Some(byte_value) => byte_value,
                                                    None => js!("undefined").to_vec(),
                                                }
                                            })
                                            .as_slice(),
                                        ) {
                                            return Err(__tsr_error_of(dom_exception_new(Some(__tsr_union::NumberOrString::String(js!("The comment node data contains characters outside the XML Char production").to_vec())), &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())))));
                                        }
                                        if (__tsr_text_ops::index_of(
                                            (node_get_data_dyn(n)
                                                .expect("value is not undefined")
                                                .expect("value is not undefined"))
                                            .as_slice(),
                                            js!("--"),
                                            0.0_f64,
                                        ) != (-1.0))
                                            || ((__tsr_text_ops::index_at(
                                                (node_get_data_dyn(n)
                                                    .expect("value is not undefined")
                                                    .expect("value is not undefined"))
                                                .as_slice(),
                                                ((node_get_data_dyn(n)
                                                    .expect("value is not undefined")
                                                    .expect("value is not undefined"))
                                                .as_slice()
                                                .len()
                                                    as f64)
                                                    - 1_f64,
                                            ))
                                            .as_deref()
                                                == Some(js!("-")))
                                        {
                                            return Err(__tsr_error_of(dom_exception_new(Some(__tsr_union::NumberOrString::String(js!("The comment node data contains \"--\" or ends with \"-\"").to_vec())), &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())))));
                                        }
                                    }
                                    {
                                        let arg0 = Some(Some(js!("<!--").to_vec()));
                                        let arg1 = node_get_data_dyn(n);
                                        let arg2 = Some(Some(js!("-->").to_vec()));
                                        buf.with_mut(|o| o.mut_items().extend([arg0, arg1, arg2]))
                                    };
                                    Ok(None)
                                } else {
                                    if switch26 == Some(10.0) {
                                        let pubid: Option<Vec<u16>> =
                                            n.with(|o| o.ref_public_id().clone());
                                        let sysid: Option<Vec<u16>> =
                                            n.with(|o| o.ref_system_id().clone());
                                        if require_well_formed {
                                            if !__tsr_regex::test(
                                                &__TSR_REGEX_2,
                                                ({
                                                    let byte_optional =
                                                        n.with(|o| o.ref_name().clone());
                                                    match byte_optional {
                                                        Some(byte_value) => byte_value,
                                                        None => js!("undefined").to_vec(),
                                                    }
                                                })
                                                .as_slice(),
                                            ) {
                                                return Err(__tsr_error_of(dom_exception_new(
                                                    Some(__tsr_union::NumberOrString::String(
                                                        join_text!(
                                                            js!("The doctype name \""),
                                                            {
                                                                let byte_optional = n
                                                                    .with(|o| o.ref_name().clone());
                                                                match byte_optional {
                                                                    Some(byte_value) => byte_value,
                                                                    None => {
                                                                        js!("undefined").to_vec()
                                                                    }
                                                                }
                                                            },
                                                            js!("\" is not a valid XML Name")
                                                        ),
                                                    )),
                                                    &(Some(
                                                        DOM_EXCEPTION_NAME
                                                            .invalid_state_error
                                                            .clone(),
                                                    )),
                                                )));
                                            }
                                            if pubid.as_deref().is_some_and(|text| !text.is_empty())
                                                && (!__tsr_regex::test(
                                                    &__TSR_REGEX_5,
                                                    pubid
                                                        .as_ref()
                                                        .expect("value is not undefined")
                                                        .as_slice(),
                                                ))
                                            {
                                                return Err(__tsr_error_of(dom_exception_new(Some(__tsr_union::NumberOrString::String(js!("DocumentType publicId is not a valid PubidLiteral").to_vec())), &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())))));
                                            }
                                            if (sysid
                                                .as_deref()
                                                .is_some_and(|text| !text.is_empty())
                                                && (sysid
                                                    .as_ref()
                                                    .expect("value is not undefined")
                                                    .as_slice()
                                                    != js!(".")))
                                                && (!__tsr_regex::test(
                                                    &__TSR_REGEX_6,
                                                    sysid
                                                        .as_ref()
                                                        .expect("value is not undefined")
                                                        .as_slice(),
                                                ))
                                            {
                                                return Err(__tsr_error_of(dom_exception_new(Some(__tsr_union::NumberOrString::String(js!("DocumentType systemId is not a valid SystemLiteral").to_vec())), &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())))));
                                            }
                                            if n.with(|o| {
                                                (*o.ref_internal_subset())
                                                    .as_deref()
                                                    .is_some_and(|text| !text.is_empty())
                                            }) && (__tsr_text_ops::index_of(
                                                (n.with(|o| o.ref_internal_subset().clone())
                                                    .expect("value is not undefined"))
                                                .as_slice(),
                                                js!("]>"),
                                                0.0_f64,
                                            ) != (-1.0))
                                            {
                                                return Err(__tsr_error_of(dom_exception_new(Some(__tsr_union::NumberOrString::String(js!("DocumentType internalSubset contains \"]>\"").to_vec())), &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())))));
                                            }
                                        }
                                        {
                                            let arg0 = Some(Some(js!("<!DOCTYPE").to_vec()));
                                            let arg1 = Some(Some(js!(" ").to_vec()));
                                            let arg2 = n.with(|o| o.ref_name().clone()).map(Some);
                                            buf.with_mut(|o| {
                                                o.mut_items().extend([arg0, arg1, arg2])
                                            })
                                        };
                                        if pubid.as_deref().is_some_and(|text| !text.is_empty()) {
                                            {
                                                let arg0 = Some(Some(js!(" ").to_vec()));
                                                let arg1 = Some(Some(js!("PUBLIC").to_vec()));
                                                let arg2 = Some(Some(js!(" ").to_vec()));
                                                let arg3 = Some(Some(
                                                    pubid.clone().expect("value is not undefined"),
                                                ));
                                                buf.with_mut(|o| {
                                                    o.mut_items().extend([arg0, arg1, arg2, arg3])
                                                })
                                            };
                                            if sysid.as_deref().is_some_and(|text| !text.is_empty())
                                                && (sysid
                                                    .as_ref()
                                                    .expect("value is not undefined")
                                                    .as_slice()
                                                    != js!("."))
                                            {
                                                {
                                                    let arg0 = Some(Some(js!(" ").to_vec()));
                                                    let arg1 = Some(Some(
                                                        sysid
                                                            .clone()
                                                            .expect("value is not undefined"),
                                                    ));
                                                    buf.with_mut(|o| {
                                                        o.mut_items().extend([arg0, arg1])
                                                    })
                                                };
                                            }
                                        } else {
                                            if sysid.as_deref().is_some_and(|text| !text.is_empty())
                                                && (sysid
                                                    .as_ref()
                                                    .expect("value is not undefined")
                                                    .as_slice()
                                                    != js!("."))
                                            {
                                                {
                                                    let arg0 = Some(Some(js!(" ").to_vec()));
                                                    let arg1 = Some(Some(js!("SYSTEM").to_vec()));
                                                    let arg2 = Some(Some(js!(" ").to_vec()));
                                                    let arg3 = Some(Some(
                                                        sysid
                                                            .clone()
                                                            .expect("value is not undefined"),
                                                    ));
                                                    buf.with_mut(|o| {
                                                        o.mut_items()
                                                            .extend([arg0, arg1, arg2, arg3])
                                                    })
                                                };
                                            }
                                        }
                                        if n.with(|o| {
                                            (*o.ref_internal_subset())
                                                .as_deref()
                                                .is_some_and(|text| !text.is_empty())
                                        }) {
                                            {
                                                let arg0 = Some(Some(js!(" [").to_vec()));
                                                let arg1 = Some(Some(
                                                    n.with(|o| o.ref_internal_subset().clone())
                                                        .expect("value is not undefined"),
                                                ));
                                                let arg2 = Some(Some(js!("]").to_vec()));
                                                buf.with_mut(|o| {
                                                    o.mut_items().extend([arg0, arg1, arg2])
                                                })
                                            };
                                        }
                                        {
                                            let arg0 = Some(Some(js!(">").to_vec()));
                                            buf.with_mut(|o| o.mut_items().push(arg0))
                                        };
                                        Ok(None)
                                    } else {
                                        if switch26 == Some(7.0) {
                                            if require_well_formed {
                                                if (!__tsr_regex::test(
                                                    &__TSR_REGEX_3,
                                                    ({
                                                        let byte_optional =
                                                            n.with(|o| o.ref_target().clone());
                                                        match byte_optional {
                                                            Some(byte_value) => byte_value,
                                                            None => js!("undefined").to_vec(),
                                                        }
                                                    })
                                                    .as_slice(),
                                                )) || ((__tsr_text_ops::change_case(
                                                    (n.with(|o| o.ref_target().clone())
                                                        .expect("value is not undefined"))
                                                    .as_slice(),
                                                    false,
                                                ))
                                                .as_slice()
                                                    == js!("xml"))
                                                {
                                                    return Err(__tsr_error_of(dom_exception_new(
                                                        Some(__tsr_union::NumberOrString::String(
                                                            join_text!(
                                                                js!(
                                                                    "The processing instruction target \""
                                                                ),
                                                                {
                                                                    let byte_optional =
                                                                        n.with(|o| {
                                                                            o.ref_target().clone()
                                                                        });
                                                                    match byte_optional {
                                                                        Some(byte_value) => {
                                                                            byte_value
                                                                        }
                                                                        None => js!("undefined")
                                                                            .to_vec(),
                                                                    }
                                                                },
                                                                js!(
                                                                    "\" is not a valid XML NCName or is reserved"
                                                                )
                                                            ),
                                                        )),
                                                        &(Some(
                                                            DOM_EXCEPTION_NAME
                                                                .invalid_state_error
                                                                .clone(),
                                                        )),
                                                    )));
                                                }
                                                if __tsr_regex::test(
                                                    &__TSR_REGEX_4,
                                                    ({
                                                        let byte_optional = (node_get_data_dyn(n))
                                                            .map(|chain28| {
                                                                let byte_optional = chain28;
                                                                match byte_optional {
                                                                    Some(byte_value) => byte_value,
                                                                    None => js!("null").to_vec(),
                                                                }
                                                            });
                                                        match byte_optional {
                                                            Some(byte_value) => byte_value,
                                                            None => js!("undefined").to_vec(),
                                                        }
                                                    })
                                                    .as_slice(),
                                                ) {
                                                    return Err(__tsr_error_of(dom_exception_new(Some(__tsr_union::NumberOrString::String(js!("The ProcessingInstruction data contains characters outside the XML Char production").to_vec())), &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())))));
                                                }
                                                if __tsr_text_ops::index_of(
                                                    (node_get_data_dyn(n)
                                                        .expect("value is not undefined")
                                                        .expect("value is not undefined"))
                                                    .as_slice(),
                                                    js!("?>"),
                                                    0.0_f64,
                                                ) != (-1.0)
                                                {
                                                    return Err(__tsr_error_of(dom_exception_new(Some(__tsr_union::NumberOrString::String(js!("The ProcessingInstruction data contains \"?>\"").to_vec())), &(Some(DOM_EXCEPTION_NAME.invalid_state_error.clone())))));
                                                }
                                            }
                                            {
                                                let arg0 = Some(Some(js!("<?").to_vec()));
                                                let arg1 =
                                                    n.with(|o| o.ref_target().clone()).map(Some);
                                                let arg2 = Some(Some(js!(" ").to_vec()));
                                                let arg3 = node_get_data_dyn(n);
                                                let arg4 = Some(Some(js!("?>").to_vec()));
                                                buf.with_mut(|o| {
                                                    o.mut_items()
                                                        .extend([arg0, arg1, arg2, arg3, arg4])
                                                })
                                            };
                                            Ok(None)
                                        } else {
                                            if switch26 == Some(5.0) {
                                                if require_well_formed
                                                    && (!__tsr_regex::test(
                                                        &__TSR_REGEX_2,
                                                        ({
                                                            let byte_optional = n.with(|o| {
                                                                o.ref_node_name().clone()
                                                            });
                                                            match byte_optional {
                                                                Some(byte_value) => byte_value,
                                                                None => js!("undefined").to_vec(),
                                                            }
                                                        })
                                                        .as_slice(),
                                                    ))
                                                {
                                                    return Err(__tsr_error_of(dom_exception_new(
                                                        Some(__tsr_union::NumberOrString::String(
                                                            join_text!(
                                                                js!("The entity reference name \""),
                                                                {
                                                                    let byte_optional =
                                                                        n.with(|o| {
                                                                            o.ref_node_name()
                                                                                .clone()
                                                                        });
                                                                    match byte_optional {
                                                                        Some(byte_value) => {
                                                                            byte_value
                                                                        }
                                                                        None => js!("undefined")
                                                                            .to_vec(),
                                                                    }
                                                                },
                                                                js!("\" is not a valid XML Name")
                                                            ),
                                                        )),
                                                        &(Some(
                                                            DOM_EXCEPTION_NAME
                                                                .invalid_state_error
                                                                .clone(),
                                                        )),
                                                    )));
                                                }
                                                {
                                                    let arg0 = Some(Some(js!("&").to_vec()));
                                                    let arg1 = n
                                                        .with(|o| o.ref_node_name().clone())
                                                        .map(Some);
                                                    let arg2 = Some(Some(js!(";").to_vec()));
                                                    buf.with_mut(|o| {
                                                        o.mut_items().extend([arg0, arg1, arg2])
                                                    })
                                                };
                                                Ok(None)
                                            } else {
                                                {
                                                    let arg0 = Some(Some(js!("??").to_vec()));
                                                    let arg1 = n
                                                        .with(|o| o.ref_node_name().clone())
                                                        .map(Some);
                                                    buf.with_mut(|o| {
                                                        o.mut_items().extend([arg0, arg1])
                                                    })
                                                };
                                                Ok(None)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },
        &mut |_n: &Node, child_ctx: Option<Record4>| {
            // Emit the closing tag for elements that were opened (not self-closed, not raw text).
            if child_ctx.is_some()
                && child_ctx
                    .as_ref()
                    .expect("value is not undefined")
                    .tag
                    .as_deref()
                    .is_some_and(|text| !text.is_empty())
            {
                {
                    let arg0 = Some(Some(js!("</").to_vec()));
                    let arg1 = Some(Some(
                        child_ctx
                            .as_ref()
                            .expect("value is not undefined")
                            .tag
                            .clone()
                            .expect("value is not undefined"),
                    ));
                    let arg2 = Some(Some(js!(">").to_vec()));
                    buf.with_mut(|o| o.mut_items().extend([arg0, arg1, arg2]))
                };
            }
        },
    )?;
    Ok(())
}

pub(super) fn filter_node_list_builtin1(
    list: &NodeList,
    predicate: &mut dyn FnMut(Option<Node>) -> Option<bool>,
) -> Vec<Option<Node>> {
    let mut found: Vec<Option<Node>> = Vec::<Option<Node>>::new();
    let length: f64 = node_list_get_length(list);
    {
        let mut index: f64 = 0.0;
        while index < length {
            if __tsr_object::operand(
                (__tsr_int_ops::number_text(index)).as_slice(),
                |__tsr_key| list.with(|o| o.ref_tsr_index().has(__tsr_key, false)),
            ) {
                let value: Option<Node> = __tsr_object::operand(index, |__tsr_key| {
                    list.with(|o| {
                        o.ref_tsr_index()
                            .get_number(__tsr_key, __tsr_int_ops::number_text)
                    })
                })
                .flatten();
                if (predicate(value.clone())) == Some(true) {
                    found.push(value.clone());
                }
            }
            index += 1.0;
        }
    }
    found
}

pub(super) fn index_of_node_list_builtin2(list: &NodeList, item: Option<Node>) -> f64 {
    let length: f64 = node_list_get_length(list);
    {
        let mut index: f64 = 0.0;
        while index < length {
            if __tsr_object::operand(
                (__tsr_int_ops::number_text(index)).as_slice(),
                |__tsr_key| list.with(|o| o.ref_tsr_index().has(__tsr_key, false)),
            ) && ::core::cmp::PartialEq::eq(
                &__tsr_object::operand(index, |__tsr_key| {
                    list.with(|o| {
                        o.ref_tsr_index()
                            .get_number(__tsr_key, __tsr_int_ops::number_text)
                    })
                })
                .flatten()
                .as_ref(),
                &item.as_ref(),
            ) {
                return index;
            }
            index += 1.0;
        }
    }
    -1.0
}

pub(super) static PDC: ::std::sync::LazyLock<Symbol> = ::std::sync::LazyLock::new(Symbol::fresh);
