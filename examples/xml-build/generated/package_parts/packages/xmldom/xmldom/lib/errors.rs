// Converted from TypeScript by ts-to-rust, as part of package_parts.rs: packages/@xmldom/xmldom/lib/errors.

#[allow(unused_imports)]
use super::*;

#[derive(Clone, Debug, PartialEq)]
pub struct Record9 {
    pub error: Vec<u16>,
    pub index_size_error: Vec<u16>,
    pub domstring_size_error: Vec<u16>,
    pub hierarchy_request_error: Vec<u16>,
    pub wrong_document_error: Vec<u16>,
    pub invalid_character_error: Vec<u16>,
    pub no_data_allowed_error: Vec<u16>,
    pub no_modification_allowed_error: Vec<u16>,
    pub not_found_error: Vec<u16>,
    pub not_supported_error: Vec<u16>,
    pub in_use_attribute_error: Vec<u16>,
    pub invalid_state_error: Vec<u16>,
    pub syntax_error: Vec<u16>,
    pub invalid_modification_error: Vec<u16>,
    pub namespace_error: Vec<u16>,
    pub invalid_access_error: Vec<u16>,
    pub validation_error: Vec<u16>,
    pub type_mismatch_error: Vec<u16>,
    pub security_error: Vec<u16>,
    pub network_error: Vec<u16>,
    pub abort_error: Vec<u16>,
    pub url_mismatch_error: Vec<u16>,
    pub quota_exceeded_error: Vec<u16>,
    pub timeout_error: Vec<u16>,
    pub invalid_node_type_error: Vec<u16>,
    pub data_clone_error: Vec<u16>,
    pub encoding_error: Vec<u16>,
    pub not_readable_error: Vec<u16>,
    pub unknown_error: Vec<u16>,
    pub constraint_error: Vec<u16>,
    pub data_error: Vec<u16>,
    pub transaction_inactive_error: Vec<u16>,
    pub read_only_error: Vec<u16>,
    pub version_error: Vec<u16>,
    pub operation_error: Vec<u16>,
    pub not_allowed_error: Vec<u16>,
    pub opt_out_error: Vec<u16>,
}

pub(super) fn is_valid_dom_exception_code(value: Option<__tsr_union::NumberOrString>) -> bool {
    ((if value.is_none() {
        false
    } else {
        matches!(
            &value.as_ref().expect("value is not undefined"),
            __tsr_union::NumberOrString::Number(_)
        )
    }) && (match &value.as_ref().expect("value is not undefined") {
        __tsr_union::NumberOrString::Number(value) => *value,
        _ => ::core::panic!("value is not a number"),
    } >= 1.0))
        && (match &value.as_ref().expect("value is not undefined") {
            __tsr_union::NumberOrString::Number(value) => *value,
            _ => ::core::panic!("value is not a number"),
        } <= 25.0)
}

pub(super) fn ends_with_error(value: &Option<Vec<u16>>) -> bool {
    value.is_some()
        && ((__tsr_text_ops::substring(
            value.as_ref().expect("value is not undefined").as_slice(),
            (value
                .as_ref()
                .expect("value is not undefined")
                .as_slice()
                .len() as f64)
                - (DOM_EXCEPTION_NAME.error.as_slice().len() as f64),
            ::core::primitive::f64::INFINITY,
        ))
        .as_slice()
            == DOM_EXCEPTION_NAME.error.as_slice())
}

pub(super) fn dom_exception_new(
    message_or_code: Option<__tsr_union::NumberOrString>,
    name_or_message: &Option<Vec<u16>>,
) -> JsError {
    let mut field_name: Vec<u16>;
    let mut field_message: Vec<u16>;
    let mut field_tsru_ownu_message: bool;
    #[allow(unused_assignments)]
    let mut field_tsru_stack: Option<Vec<u16>> = None;
    #[allow(unused_assignments)]
    let mut field_tsru_cause: Option<Error> = None;
    field_name = js!("Error").to_vec();
    field_message = vec![];
    field_tsru_ownu_message = false;
    field_tsru_stack.take();
    field_tsru_cause.take();
    field_name = js!("DOMException").to_vec();
    // support old way of passing arguments: first argument is a valid number
    if is_valid_dom_exception_code(message_or_code.clone()) {
        field_name = __tsr_array_ops::at(
            DOM_EXCEPTION_NAMES.as_slice(),
            match &message_or_code.as_ref().expect("value is not undefined") {
                __tsr_union::NumberOrString::Number(value) => *value,
                _ => ::core::panic!("value is not a number"),
            },
        )
        .expect("value is not undefined");
        field_message = match name_or_message.clone() {
            Some(choice) if !choice.is_empty() => choice,
            _ => vec![],
        };
    } else {
        field_message = match &message_or_code.as_ref().expect("value is not undefined") {
            __tsr_union::NumberOrString::String(value) => value.clone(),
            _ => ::core::panic!("value is not a string"),
        };
        field_name = if ends_with_error(name_or_message) {
            name_or_message.clone().expect("value is not undefined")
        } else {
            DOM_EXCEPTION_NAME.error.clone()
        };
    }
    let this: JsError = Handle::new(JsErrorTsrObject::DOMException {
        name: field_name,
        message: field_message,
        tsr_own_message: field_tsru_ownu_message,
        tsr_stack: field_tsru_stack,
        tsr_cause: field_tsru_cause,
    });
    this
}

pub(super) const DOM_EXCEPTION_HIERARCHY_REQUEST_ERR: f64 = 3.0;
pub(super) const DOM_EXCEPTION_INVALID_CHARACTER_ERR: f64 = 5.0;
pub(super) const DOM_EXCEPTION_NOT_FOUND_ERR: f64 = 8.0;
pub(super) const DOM_EXCEPTION_INUSE_ATTRIBUTE_ERR: f64 = 10.0;
pub(super) const DOM_EXCEPTION_NAMESPACE_ERR: f64 = 14.0;
pub(super) static DOM_EXCEPTION_NAME: ::std::sync::LazyLock<Record9> =
    ::std::sync::LazyLock::new(|| Record9 {
        error: js!("Error").to_vec(),
        index_size_error: js!("IndexSizeError").to_vec(),
        domstring_size_error: js!("DomstringSizeError").to_vec(),
        hierarchy_request_error: js!("HierarchyRequestError").to_vec(),
        wrong_document_error: js!("WrongDocumentError").to_vec(),
        invalid_character_error: js!("InvalidCharacterError").to_vec(),
        no_data_allowed_error: js!("NoDataAllowedError").to_vec(),
        no_modification_allowed_error: js!("NoModificationAllowedError").to_vec(),
        not_found_error: js!("NotFoundError").to_vec(),
        not_supported_error: js!("NotSupportedError").to_vec(),
        in_use_attribute_error: js!("InUseAttributeError").to_vec(),
        invalid_state_error: js!("InvalidStateError").to_vec(),
        syntax_error: js!("SyntaxError").to_vec(),
        invalid_modification_error: js!("InvalidModificationError").to_vec(),
        namespace_error: js!("NamespaceError").to_vec(),
        invalid_access_error: js!("InvalidAccessError").to_vec(),
        validation_error: js!("ValidationError").to_vec(),
        type_mismatch_error: js!("TypeMismatchError").to_vec(),
        security_error: js!("SecurityError").to_vec(),
        network_error: js!("NetworkError").to_vec(),
        abort_error: js!("AbortError").to_vec(),
        url_mismatch_error: js!("URLMismatchError").to_vec(),
        quota_exceeded_error: js!("QuotaExceededError").to_vec(),
        timeout_error: js!("TimeoutError").to_vec(),
        invalid_node_type_error: js!("InvalidNodeTypeError").to_vec(),
        data_clone_error: js!("DataCloneError").to_vec(),
        encoding_error: js!("EncodingError").to_vec(),
        not_readable_error: js!("NotReadableError").to_vec(),
        unknown_error: js!("UnknownError").to_vec(),
        constraint_error: js!("ConstraintError").to_vec(),
        data_error: js!("DataError").to_vec(),
        transaction_inactive_error: js!("TransactionInactiveError").to_vec(),
        read_only_error: js!("ReadOnlyError").to_vec(),
        version_error: js!("VersionError").to_vec(),
        operation_error: js!("OperationError").to_vec(),
        not_allowed_error: js!("NotAllowedError").to_vec(),
        opt_out_error: js!("OptOutError").to_vec(),
    });
pub(super) static DOM_EXCEPTION_NAMES: ::std::sync::LazyLock<Vec<Vec<u16>>> =
    ::std::sync::LazyLock::new(|| {
        vec![
            js!("Error").to_vec(),
            js!("IndexSizeError").to_vec(),
            js!("DomstringSizeError").to_vec(),
            js!("HierarchyRequestError").to_vec(),
            js!("WrongDocumentError").to_vec(),
            js!("InvalidCharacterError").to_vec(),
            js!("NoDataAllowedError").to_vec(),
            js!("NoModificationAllowedError").to_vec(),
            js!("NotFoundError").to_vec(),
            js!("NotSupportedError").to_vec(),
            js!("InUseAttributeError").to_vec(),
            js!("InvalidStateError").to_vec(),
            js!("SyntaxError").to_vec(),
            js!("InvalidModificationError").to_vec(),
            js!("NamespaceError").to_vec(),
            js!("InvalidAccessError").to_vec(),
            js!("ValidationError").to_vec(),
            js!("TypeMismatchError").to_vec(),
            js!("SecurityError").to_vec(),
            js!("NetworkError").to_vec(),
            js!("AbortError").to_vec(),
            js!("URLMismatchError").to_vec(),
            js!("QuotaExceededError").to_vec(),
            js!("TimeoutError").to_vec(),
            js!("InvalidNodeTypeError").to_vec(),
            js!("DataCloneError").to_vec(),
            js!("EncodingError").to_vec(),
            js!("NotReadableError").to_vec(),
            js!("UnknownError").to_vec(),
            js!("ConstraintError").to_vec(),
            js!("DataError").to_vec(),
            js!("TransactionInactiveError").to_vec(),
            js!("ReadOnlyError").to_vec(),
            js!("VersionError").to_vec(),
            js!("OperationError").to_vec(),
            js!("NotAllowedError").to_vec(),
            js!("OptOutError").to_vec(),
        ]
    });
