// Converted from TypeScript by ts-to-rust, as part of package_parts.rs: packages/@xmldom/xmldom/lib/conventions.

#[allow(unused_imports)]
use super::*;

#[derive(Clone, Debug, PartialEq)]
pub struct Record6 {
    pub area: bool,
    pub base: bool,
    pub br: bool,
    pub col: bool,
    pub embed: bool,
    pub hr: bool,
    pub img: bool,
    pub input: bool,
    pub link: bool,
    pub meta: bool,
    pub param: bool,
    pub source: bool,
    pub track: bool,
    pub wbr: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Record7 {
    pub html: Vec<u16>,
    pub xml_application: Vec<u16>,
    pub xml_text: Vec<u16>,
    pub xml_xhtml_application: Vec<u16>,
    pub xml_svg_image: Vec<u16>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Record8 {
    pub html: Vec<u16>,
    pub svg: Vec<u16>,
    pub xml: Vec<u16>,
    pub xmlns: Vec<u16>,
}

pub(super) fn find(
    list: &NodeList,
    predicate: &mut dyn FnMut(Option<Node>) -> Option<bool>,
    _ac: (),
) -> Option<Node> {
    find_node_list_builtin0(list, predicate)
}

pub(super) fn has_own(object: &Record6, key: &Vec<u16>) -> bool {
    {
        let own38 = object.clone();
        {
            let own38_key = key.clone();
            (((((((((((((own38_key.as_slice() == js!("area"))
                || (own38_key.as_slice() == js!("base")))
                || (own38_key.as_slice() == js!("br")))
                || (own38_key.as_slice() == js!("col")))
                || (own38_key.as_slice() == js!("embed")))
                || (own38_key.as_slice() == js!("hr")))
                || (own38_key.as_slice() == js!("img")))
                || (own38_key.as_slice() == js!("input")))
                || (own38_key.as_slice() == js!("link")))
                || (own38_key.as_slice() == js!("meta")))
                || (own38_key.as_slice() == js!("param")))
                || (own38_key.as_slice() == js!("source")))
                || (own38_key.as_slice() == js!("track")))
                || (own38_key.as_slice() == js!("wbr"))
        }
    }
}

pub(super) fn has_own_2(object: &Dict<Option<bool>>, key: &Vec<u16>) -> bool {
    object.has(key.as_slice(), false)
}

pub(super) fn has_own_3(object: &SharedDict2, key: &Vec<u16>) -> bool {
    object.with(|o| o.ref_items().has(key.as_slice(), false))
}

pub(super) fn is_html_void_element(tag_name: &Option<Vec<u16>>) -> bool {
    has_own(
        &HTML_VOID_ELEMENTS,
        &(__tsr_text_ops::change_case(
            tag_name
                .as_ref()
                .expect("value is not undefined")
                .as_slice(),
            false,
        )),
    )
}

pub(super) fn is_html_raw_text_element(tag_name: &Option<Vec<u16>>) -> bool {
    let key: Vec<u16> = __tsr_text_ops::change_case(
        tag_name
            .as_ref()
            .expect("value is not undefined")
            .as_slice(),
        false,
    );
    has_own_2(&HTML_RAW_TEXT_ELEMENTS, &key)
        && (!((HTML_RAW_TEXT_ELEMENTS.get(key.as_slice()).flatten()) == Some(true)))
}

pub(super) fn is_html_mime_type(mime_type: &Vec<u16>) -> bool {
    mime_type.as_slice() == MIME_TYPE.html.as_slice()
}

pub(super) fn find_node_list_builtin0(
    list: &NodeList,
    predicate: &mut dyn FnMut(Option<Node>) -> Option<bool>,
) -> Option<Node> {
    let length: f64 = node_list_get_length(list);
    {
        let mut index: f64 = 0.0;
        while index < length {
            let value: Option<Node> = __tsr_object::operand(index, |__tsr_key| {
                list.with(|o| {
                    o.ref_tsr_index()
                        .get_number(__tsr_key, __tsr_int_ops::number_text)
                })
            })
            .flatten();
            if (predicate(value.clone())) == Some(true) {
                return value;
            }
            index += 1.0;
        }
    }
    None
}

pub(super) static NAMESPACE: ::std::sync::LazyLock<Record8> =
    ::std::sync::LazyLock::new(|| Record8 {
        html: js!("http://www.w3.org/1999/xhtml").to_vec(),
        svg: js!("http://www.w3.org/2000/svg").to_vec(),
        xml: js!("http://www.w3.org/XML/1998/namespace").to_vec(),
        xmlns: js!("http://www.w3.org/2000/xmlns/").to_vec(),
    });
pub(super) static MIME_TYPE: ::std::sync::LazyLock<Record7> =
    ::std::sync::LazyLock::new(|| Record7 {
        html: js!("text/html").to_vec(),
        xml_application: js!("application/xml").to_vec(),
        xml_text: js!("text/xml").to_vec(),
        xml_xhtml_application: js!("application/xhtml+xml").to_vec(),
        xml_svg_image: js!("image/svg+xml").to_vec(),
    });
pub(super) static HTML_VOID_ELEMENTS: ::std::sync::LazyLock<Record6> =
    ::std::sync::LazyLock::new(|| Record6 {
        area: true,
        base: true,
        br: true,
        col: true,
        embed: true,
        hr: true,
        img: true,
        input: true,
        link: true,
        meta: true,
        param: true,
        source: true,
        track: true,
        wbr: true,
    });
pub(super) static HTML_RAW_TEXT_ELEMENTS: ::std::sync::LazyLock<Dict<Option<bool>>> =
    ::std::sync::LazyLock::new(|| {
        Dict::<Option<bool>>::from_entries(vec![
            (vec![115, 99, 114, 105, 112, 116], Some(false)),
            (vec![115, 116, 121, 108, 101], Some(false)),
            (vec![116, 101, 120, 116, 97, 114, 101, 97], Some(true)),
            (vec![116, 105, 116, 108, 101], Some(true)),
        ])
    });
