//! Compiles the embedded xmldom runtime (dom.rs) under the crate's lints. Conformance with
//! @xmldom/xmldom itself is checked by test/dom.test.mjs.
#![cfg(test)]

include!("dom.rs");

use __tsr_dom::{Level, parse, serialize};

fn utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

#[test]
fn parses_and_serializes_namespaced_document() {
    let source =
        utf16("<?xml version=\"1.0\"?>\r\n<p:a xmlns:p=\"urn:p\" b='1'>x&amp;y<!--c--></p:a>");
    let mut reports = Vec::new();
    let doc = parse(&source, None, &mut |level, message| {
        reports.push((level, String::from_utf16_lossy(message)))
    })
    .expect("well-formed input");
    assert!(reports.is_empty());
    let root = doc.document_element().expect("root element");
    assert_eq!(root.namespace_uri(), Some(utf16("urn:p")));
    assert_eq!(root.get_attribute(&utf16("b")), Some(utf16("1")));
    assert_eq!(
        String::from_utf16_lossy(&serialize(&doc)),
        "<?xml version=\"1.0\"?>\n<p:a xmlns:p=\"urn:p\" b=\"1\">x&amp;y<!--c--></p:a>"
    );
}

#[test]
fn reports_missing_root_as_fatal() {
    let mut levels = Vec::new();
    let error = parse(&utf16("  "), None, &mut |level, _| levels.push(level)).unwrap_err();
    assert!(matches!(levels.as_slice(), [Level::FatalError]));
    assert_eq!(
        String::from_utf16_lossy(&error.message),
        "missing root element"
    );
}
