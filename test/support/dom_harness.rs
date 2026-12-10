// Conformance harness for native/src/dom.rs, driven by test/dom.test.mjs. The test
// prepends `include!("<path>/dom.rs");` and compiles this file with clippy-driver.
//
// Input (argv[1]): one case per line, `P|Q|T|W <source>` for parses, or a script block
// `S` / `<op> <args>...` / `E`. Strings are escaped as by `esc` (`~` is null, `""` empty).
// Output: `=== <case index>` followed by the case's result lines.
use __tsr_dom::*;

fn w(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn esc(s: &[u16]) -> String {
    if s.is_empty() {
        return "\"\"".to_string();
    }
    let mut out = String::new();
    for &u in s {
        if (0x21..=0x7e).contains(&u) && ![0x5c, 0x7e, 0x22, 0x40].contains(&u) {
            out.push(u as u8 as char);
        } else {
            out.push_str(&format!("\\u{u:04x}"));
        }
    }
    out
}

fn opt_esc(s: Option<Vec<u16>>) -> String {
    s.map_or_else(|| "~".to_string(), |s| esc(&s))
}

fn unesc(t: &str) -> Option<Vec<u16>> {
    if t == "~" {
        return None;
    }
    if t == "\"\"" {
        return Some(Vec::new());
    }
    let b = t.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\\' {
            out.push(u16::from_str_radix(&t[i + 2..i + 6], 16).expect("escape"));
            i += 6;
        } else {
            out.push(u16::from(b[i]));
            i += 1;
        }
    }
    Some(out)
}

fn desc(n: &Option<Node>) -> String {
    match n {
        None => "~".to_string(),
        Some(n) => format!("{}:{}", n.node_type(), esc(&n.node_name())),
    }
}

fn ex(e: &DomException) -> String {
    format!("EX {} {}", e.name, esc(&e.message))
}

fn dump(n: &Node, depth: usize, out: &mut Vec<String>) {
    let mut line = format!(
        "D {} {} {} {} {} {} {} {}",
        depth,
        n.node_type(),
        esc(&n.node_name()),
        opt_esc(n.namespace_uri()),
        opt_esc(n.prefix()),
        opt_esc(n.local_name()),
        opt_esc(n.node_value()),
        n.child_nodes_length()
    );
    match n.node_type() {
        1 => {
            let prefix = n.prefix().unwrap_or_default();
            line.push_str(&format!(
                " {} {}",
                opt_esc(n.lookup_namespace_uri(Some(&prefix))),
                opt_esc(n.lookup_prefix(n.namespace_uri().as_deref()))
            ));
        }
        10 => {
            line.push_str(&format!(
                " {} {}",
                opt_esc(n.public_id()),
                opt_esc(n.system_id())
            ));
        }
        _ => {}
    }
    out.push(line);
    if n.node_type() == 1 {
        for a in n.attributes().unwrap_or_default() {
            out.push(format!(
                "A {} {} {} {} {} {} {} {}",
                depth,
                esc(&a.node_name()),
                opt_esc(a.namespace_uri()),
                opt_esc(a.prefix()),
                opt_esc(a.local_name()),
                opt_esc(a.value()),
                opt_esc(a.node_value()),
                u8::from(a.owner_element().as_ref() == Some(n))
            ));
        }
    }
    let mut c = n.first_child();
    while let Some(child) = c {
        dump(&child, depth + 1, out);
        c = child.next_sibling();
    }
}

fn run_parse(kind: &str, src: &[u16], out: &mut Vec<String>) -> Option<Node> {
    let mut reports = Vec::new();
    let identity = |s: &[u16]| s.to_vec();
    let result = match kind {
        "P" => parse(src, None, &mut |l, m| {
            reports.push(format!("R {} {}", l.as_str(), esc(m)))
        }),
        "Q" => parse(src, Some(&identity), &mut |l, m| {
            reports.push(format!("R {} {}", l.as_str(), esc(m)))
        }),
        _ => {
            let throw_on = if kind == "T" {
                Level::Error
            } else {
                Level::Warning
            };
            parse_with_throwing_handler(src, None, &mut |l, m| {
                reports.push(format!("R {} {}", l.as_str(), esc(m)));
                if l == throw_on {
                    Err(w("stop"))
                } else {
                    Ok(())
                }
            })
        }
    };
    out.extend(reports);
    match result {
        Ok(doc) => {
            out.push(format!("S {}", esc(&serialize(&doc))));
            dump(&doc, 0, out);
            Some(doc)
        }
        Err(e) => {
            out.push(format!("F {}", esc(&e.message)));
            None
        }
    }
}

fn arg(t: &[&str], i: usize) -> Option<Vec<u16>> {
    unesc(t[i])
}

fn s(t: &[&str], i: usize) -> Vec<u16> {
    unesc(t[i]).unwrap_or_default()
}

fn num(t: &[&str], i: usize) -> usize {
    t[i].parse().expect("number")
}

fn bit(b: bool) -> String {
    format!("B {}", u8::from(b))
}

fn v(value: Option<Vec<u16>>) -> String {
    format!("V {}", opt_esc(value))
}

/// Node-producing results are pushed into the registers.
enum Out {
    Line(String),
    Push(Result<Option<Node>, DomException>),
    Lines(Vec<String>),
}

#[allow(clippy::too_many_lines)]
fn exec(t: &[&str], regs: &mut Vec<Option<Node>>, out: &mut Vec<String>) {
    let op = t[0];
    // Register arguments (`@<index>`) must hold a node, otherwise the op is skipped.
    let mut nodes = Vec::new();
    for tok in &t[1..] {
        if let Some(i) = tok.strip_prefix('@') {
            match regs
                .get(i.parse::<usize>().expect("register"))
                .cloned()
                .flatten()
            {
                Some(n) => nodes.push(n),
                None => {
                    out.push("skip".to_string());
                    if PUSHING.contains(&op) {
                        regs.push(None);
                    }
                    return;
                }
            }
        }
    }
    let a = |i: usize| nodes[i].clone();
    let result = match op {
        "parse" => {
            let mut lines = Vec::new();
            let doc = run_parse("P", &s(t, 1), &mut lines);
            out.extend(
                lines
                    .into_iter()
                    .filter(|l| l.starts_with('R') || l.starts_with('F')),
            );
            Out::Push(Ok(doc))
        }
        "newdoc" => Out::Push(create_document(arg(t, 1).as_deref(), &s(t, 2)).map(Some)),
        "elem" => Out::Push(Ok(Some(a(0).create_element(&s(t, 2))))),
        "elemns" => Out::Push(
            a(0).create_element_ns(arg(t, 2).as_deref(), &s(t, 3))
                .map(Some),
        ),
        "attr" => Out::Push(a(0).create_attribute(&s(t, 2)).map(Some)),
        "attrns" => Out::Push(
            a(0).create_attribute_ns(arg(t, 2).as_deref(), &s(t, 3))
                .map(Some),
        ),
        "text" => Out::Push(Ok(Some(a(0).create_text_node(&s(t, 2))))),
        "comment" => Out::Push(Ok(Some(a(0).create_comment(&s(t, 2))))),
        "cdata" => Out::Push(a(0).create_cdata_section(&s(t, 2)).map(Some)),
        "pi" => Out::Push(Ok(Some(
            a(0).create_processing_instruction(&s(t, 2), &s(t, 3)),
        ))),
        "frag" => Out::Push(Ok(Some(a(0).create_document_fragment()))),
        "append" => Out::Line(match a(0).append_child(&a(1)) {
            Ok(n) => format!("= {}", desc(&Some(n))),
            Err(e) => ex(&e),
        }),
        "insert" => {
            let reference = if t[3] == "~" { None } else { Some(a(2)) };
            Out::Line(match a(0).insert_before(&a(1), reference.as_ref()) {
                Ok(n) => format!("= {}", desc(&Some(n))),
                Err(e) => ex(&e),
            })
        }
        "remove" => Out::Line(match a(0).remove_child(&a(1)) {
            Ok(n) => format!("= {}", desc(&Some(n))),
            Err(e) => ex(&e),
        }),
        "replace" => Out::Line(match a(0).replace_child(&a(1), &a(2)) {
            Ok(()) => "ok".to_string(),
            Err(e) => ex(&e),
        }),
        "setattr" => {
            a(0).set_attribute(&s(t, 2), &s(t, 3));
            Out::Line("ok".to_string())
        }
        "setattrns" => Out::Line(
            match a(0).set_attribute_ns(arg(t, 2).as_deref(), &s(t, 3), &s(t, 4)) {
                Ok(()) => "ok".to_string(),
                Err(e) => ex(&e),
            },
        ),
        "rmattr" => {
            a(0).remove_attribute(&s(t, 2));
            Out::Line("ok".to_string())
        }
        "rmattrns" => {
            a(0).remove_attribute_ns(arg(t, 2).as_deref(), &s(t, 3));
            Out::Line("ok".to_string())
        }
        "setattrnode" => Out::Line(match a(0).set_attribute_node(&a(1)) {
            Ok(n) => format!("= {}", desc(&n)),
            Err(e) => ex(&e),
        }),
        "rmattrnode" => Out::Line(match a(0).remove_attribute_node(&a(1)) {
            Ok(n) => format!("= {}", desc(&Some(n))),
            Err(e) => ex(&e),
        }),
        "settext" => {
            a(0).set_text_content(&s(t, 2));
            Out::Line("ok".to_string())
        }
        "setnv" => {
            a(0).set_node_value(&s(t, 2));
            Out::Line("ok".to_string())
        }
        "setval" => {
            a(0).set_value(&s(t, 2));
            Out::Line("ok".to_string())
        }
        "clone" => Out::Push(Ok(Some(a(0).clone_node(t[2] == "1")))),
        "import" => Out::Push(a(0).import_node(&a(1), t[3] == "1").map(Some)),
        "normalize" => {
            a(0).normalize();
            Out::Line("ok".to_string())
        }
        "first" => Out::Push(Ok(a(0).first_child())),
        "last" => Out::Push(Ok(a(0).last_child())),
        "next" => Out::Push(Ok(a(0).next_sibling())),
        "prev" => Out::Push(Ok(a(0).previous_sibling())),
        "parent" => Out::Push(Ok(a(0).parent_node())),
        "item" => Out::Push(Ok(a(0).child_nodes_item(num(t, 2)))),
        "child" => Out::Push(Ok(a(0).children_item(num(t, 2)))),
        "docel" => Out::Push(Ok(a(0).document_element())),
        "owner" => Out::Push(Ok(a(0).owner_document())),
        "ownerel" => Out::Push(Ok(a(0).owner_element())),
        "attrat" => Out::Push(Ok(a(0).attributes_item(num(t, 2)))),
        "bytag" => Out::Push(Ok(a(0).get_elements_by_tag_name(&s(t, 2)).item(num(t, 3)))),
        "bytagns" => Out::Push(Ok(a(0)
            .get_elements_by_tag_name_ns(arg(t, 2).as_deref(), &s(t, 3))
            .item(num(t, 4)))),
        "getattrnode" => Out::Push(Ok(a(0).get_attribute_node(&s(t, 2)))),
        "getattrnodens" => Out::Push(Ok(
            a(0).get_attribute_node_ns(arg(t, 2).as_deref(), &s(t, 3))
        )),
        "ser" => Out::Line(match try_serialize(&a(0)) {
            Ok(text) => format!("V {}", esc(&text)),
            Err(e) => format!("THROW {}", esc(&e)),
        }),
        "get" => Out::Line(v(a(0).get_attribute(&s(t, 2)))),
        "getns" => Out::Line(v(a(0).get_attribute_ns(arg(t, 2).as_deref(), &s(t, 3)))),
        "has" => Out::Line(bit(a(0).has_attribute(&s(t, 2)))),
        "hasns" => Out::Line(bit(a(0).has_attribute_ns(arg(t, 2).as_deref(), &s(t, 3)))),
        "tc" => Out::Line(v(a(0).text_content())),
        "nv" => Out::Line(v(a(0).node_value())),
        "data" => Out::Line(v(a(0).data())),
        "val" => Out::Line(v(a(0).value())),
        "lookupns" => Out::Line(v(a(0).lookup_namespace_uri(arg(t, 2).as_deref()))),
        "lookupprefix" => Out::Line(v(a(0).lookup_prefix(arg(t, 2).as_deref()))),
        "len" => Out::Line(format!("N {}", a(0).child_nodes_length())),
        "nattrs" => Out::Line(format!("N {}", a(0).attributes_length().unwrap_or(0))),
        "kids" => Out::Line(format!("N {}", a(0).children_length())),
        "count" => Out::Line(format!(
            "N {}",
            a(0).get_elements_by_tag_name(&s(t, 2)).length()
        )),
        "countns" => Out::Line(format!(
            "N {}",
            a(0).get_elements_by_tag_name_ns(arg(t, 2).as_deref(), &s(t, 3))
                .length()
        )),
        "contains" => Out::Line(bit(a(0).contains(Some(&a(1))))),
        "same" => Out::Line(bit(a(0) == a(1))),
        "hasch" => Out::Line(bit(a(0).has_child_nodes())),
        "dump" => {
            let mut lines = Vec::new();
            dump(&a(0), 0, &mut lines);
            Out::Lines(lines)
        }
        other => panic!("unknown op {other}"),
    };
    match result {
        Out::Line(l) => out.push(l),
        Out::Lines(ls) => out.extend(ls),
        Out::Push(Ok(n)) => {
            out.push(format!("= {}", desc(&n)));
            regs.push(n);
        }
        Out::Push(Err(e)) => {
            out.push(ex(&e));
            regs.push(None);
        }
    }
}

const PUSHING: [&str; 28] = [
    "parse",
    "newdoc",
    "elem",
    "elemns",
    "attr",
    "attrns",
    "text",
    "comment",
    "cdata",
    "pi",
    "frag",
    "clone",
    "import",
    "first",
    "last",
    "next",
    "prev",
    "parent",
    "item",
    "child",
    "docel",
    "owner",
    "ownerel",
    "attrat",
    "bytag",
    "bytagns",
    "getattrnode",
    "getattrnodens",
];

fn main() {
    let path = std::env::args().nth(1).expect("case file");
    let input = std::fs::read_to_string(path).expect("read cases");
    let mut lines = input.lines();
    let mut out: Vec<String> = Vec::new();
    let mut index = 0;
    while let Some(line) = lines.next() {
        if line.is_empty() {
            continue;
        }
        out.push(format!("=== {index}"));
        index += 1;
        let t: Vec<&str> = line.split(' ').collect();
        if t[0] == "S" {
            let mut regs: Vec<Option<Node>> = Vec::new();
            for op in lines.by_ref() {
                if op == "E" {
                    break;
                }
                let t: Vec<&str> = op.split(' ').collect();
                exec(&t, &mut regs, &mut out);
            }
        } else {
            run_parse(t[0], &unesc(t[1]).expect("source"), &mut out);
        }
    }
    let mut text = out.join("\n");
    text.push('\n');
    use std::io::Write;
    std::io::stdout().write_all(text.as_bytes()).expect("write");
}
