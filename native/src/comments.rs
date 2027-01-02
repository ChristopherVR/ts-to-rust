//! The program's comments in the generated code. They come with the statements they stand before
//! (`{ "kind": "comment", "lines": [...], "of": statement }`), but are no statements: reading the
//! IR takes them out and remembers where they were, the emitter writes a mark there, and the last
//! step puts the comments in place of the marks. A mark the emitter has no place for is a comment
//! that is left out, never other code.

use std::cell::RefCell;
use std::collections::HashMap;

use serde::{Deserialize, Deserializer};

use crate::ir::Stmt;

/// No generated code holds this character: in text it is written as an escape.
const MARK: char = '\u{E000}';

/// Whether `line` is the mark of a comment.
pub(crate) fn is_mark(line: &str) -> bool {
    line.trim()
        .strip_prefix("/*")
        .is_some_and(|rest| rest.starts_with(MARK) && rest.find("*/") == Some(rest.len() - 2))
}

/// Comments by the address of the statement they stand before. (A module's statement lists stay
/// where they were read while it is compiled.)
#[derive(Debug, Default)]
pub(crate) struct Comments {
    at: HashMap<usize, usize>,
    lines: Vec<Vec<String>>,
}

/// The comments of a declaration, or of one of its fields.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Docs {
    pub name: String,
    #[serde(default)]
    pub field: Option<String>,
    /// The lines of its `/** */` comment.
    pub lines: Vec<String>,
    /// The other comments before it.
    pub notes: Vec<String>,
}

thread_local! {
    static READ: RefCell<Comments> = RefCell::default();
}

/// The comments of the module this thread read last.
pub(crate) fn take() -> Comments {
    READ.with(RefCell::take)
}

/// Reads a statement list, taking its comments out.
pub(crate) fn statements<'de, D: Deserializer<'de>>(source: D) -> Result<Vec<Stmt>, D::Error> {
    let mut found = Vec::new();
    let list: Vec<Stmt> = Vec::<Stmt>::deserialize(source)?
        .into_iter()
        .enumerate()
        .map(|(index, statement)| bare(statement, index, &mut found))
        .collect();
    READ.with_borrow_mut(|comments| {
        for (index, lines) in found {
            comments
                .at
                .insert(address(&list[index]), comments.lines.len());
            comments.lines.push(lines);
        }
    });
    Ok(list)
}

/// The same for a list that may be absent.
pub(crate) fn optional<'de, D: Deserializer<'de>>(
    source: D,
) -> Result<Option<Vec<Stmt>>, D::Error> {
    #[derive(Deserialize)]
    #[serde(transparent)]
    struct List(#[serde(deserialize_with = "statements")] Vec<Stmt>);
    Ok(Option::<List>::deserialize(source)?.map(|list| list.0))
}

fn bare(statement: Stmt, index: usize, found: &mut Vec<(usize, Vec<String>)>) -> Stmt {
    match statement {
        Stmt::Comment { lines, of } => {
            found.push((index, lines));
            bare(*of, index, found)
        }
        statement => statement,
    }
}

fn address(statement: &Stmt) -> usize {
    std::ptr::from_ref(statement).addr()
}

/// `code` without its marks.
pub(crate) fn without_marks(code: &str) -> String {
    let mut rest = code;
    let mut bare = String::with_capacity(code.len());
    while let Some(start) = rest.find("/*\u{E000}") {
        bare.push_str(&rest[..start]);
        rest = rest[start..]
            .find("*/")
            .map_or("", |end| &rest[start + end + 2..]);
    }
    bare.push_str(rest);
    bare
}

impl Comments {
    /// The mark of the comments before `statement`.
    pub fn mark(&self, statement: &Stmt) -> Option<String> {
        self.at
            .get(&address(statement))
            .map(|id| format!("/*{MARK}{id}*/"))
    }

    /// `code` with the comments in place of their marks, and the declarations' own before them.
    /// `named` gives the name a function or constant has in the generated code.
    pub fn place<'a>(
        &self,
        code: &str,
        docs: &'a [Docs],
        named: impl Fn(&'a str) -> &'a str,
    ) -> String {
        let code = self.in_place(code);
        if docs.is_empty() {
            return code;
        }
        let mut items: HashMap<&str, &Docs> = HashMap::new();
        let mut fields: HashMap<(&str, String), &Docs> = HashMap::new();
        for doc in docs {
            match &doc.field {
                // (By the name the field has in Rust: `displayName` is `display_name`.)
                Some(field) => {
                    let named = match field.split_once('.') {
                        Some((variant, field)) => {
                            format!(
                                "{variant}.{}",
                                crate::emitter::standardized_name(field, false)
                            )
                        }
                        None if field.starts_with(|char: char| char.is_ascii_uppercase()) => {
                            field.clone()
                        }
                        None => crate::emitter::standardized_name(field, false),
                    };
                    fields.insert((doc.name.as_str(), named), doc)
                }
                None => items.insert(named(doc.name.as_str()), doc),
            };
        }
        let mut output = String::with_capacity(code.len() + code.len() / 8);
        // What opens the file comes after the first line and the crates it needs, set apart so that
        // none of it is read as one of those.
        let mut header = items.remove("").map(|doc| doc.text("", false));
        // The declaration whose fields the lines are, and where the attributes of the next one start.
        let mut owner: Option<&str> = None;
        // The variant of an enum they are, as a field is named in `docs` (`Circle.r`).
        let mut variant: Option<&str> = None;
        let mut head = None;
        for (index, line) in code.split_inclusive('\n').enumerate() {
            if index > 0
                && !line.starts_with("// Cargo dependency")
                && let Some(header) = header.take()
            {
                output.push('\n');
                output.push_str(&header);
                if line != "\n" {
                    output.push('\n');
                }
            }
            if line.starts_with("#[") || line.starts_with("///") {
                head.get_or_insert(output.len());
                output.push_str(line);
                continue;
            }
            let start = head.take().unwrap_or(output.len());
            if let Some((kind, name)) = declaration(line) {
                variant = None;
                owner = matches!(kind, "struct" | "enum")
                    .then(|| name.strip_suffix("TsrObject").unwrap_or(name));
                if let Some(doc) = items.remove(name) {
                    let generated = output[start..].starts_with("///");
                    output.insert_str(start, &doc.text("", generated));
                }
            } else if let Some(name) = owner
                && let Some((indent, member)) = opened_variant(line)
            {
                variant = line.trim_end().ends_with('{').then_some(member);
                if let Some(doc) = fields.remove(&(name, member.to_owned())) {
                    output.push_str(&doc.text(indent, false));
                }
            } else if let Some(name) = owner
                && let Some(variant) = variant
                && let Some((indent, field)) = field(line)
            {
                // (A class has its fields in the one variant of its object.)
                let doc = fields
                    .remove(&(name, format!("{variant}.{field}")))
                    .or_else(|| fields.remove(&(name, field.to_owned())));
                if let Some(doc) = doc {
                    output.push_str(&doc.text(indent, false));
                }
            } else if let Some(name) = owner
                && let Some((indent, field)) = field(line)
                && let Some(doc) = fields.remove(&(name, field.to_owned()))
            {
                output.push_str(&doc.text(indent, false));
            } else if line.starts_with('}') {
                owner = None;
            }
            output.push_str(line);
        }
        output
    }

    /// A line with marks in the middle of it.
    fn inline(&self, line: &str) -> String {
        let mut output = String::with_capacity(line.len());
        let mut rest = line;
        while let Some(start) = rest.find("/*\u{E000}") {
            output.push_str(&rest[..start]);
            let inner = &rest[start + "/*\u{E000}".len()..];
            let Some((id, after)) = inner.split_once("*/") else {
                break;
            };
            if let Some(lines) = id.parse::<usize>().ok().and_then(|id| self.lines.get(id)) {
                let text = clean(&lines.join(" "));
                if !text.contains("*/") && !text.contains("/*") {
                    output.push_str("/* ");
                    output.push_str(text.trim());
                    output.push_str(" */");
                }
            }
            rest = after;
        }
        output.push_str(rest);
        output
    }

    fn in_place(&self, code: &str) -> String {
        let mut output = String::with_capacity(code.len());
        for line in code.split_inclusive('\n') {
            if !line.contains(MARK) {
                output.push_str(line);
                continue;
            }
            let trimmed = line.trim();
            let alone = trimmed
                .strip_prefix("/*")
                .and_then(|rest| rest.strip_prefix(MARK))
                .and_then(|rest| rest.strip_suffix("*/"))
                .and_then(|id| id.parse::<usize>().ok());
            if let Some(lines) = alone.and_then(|id| self.lines.get(id)) {
                let indent = &line[..line.len() - line.trim_start().len()];
                output.push_str(&plain(lines, indent));
            } else {
                output.push_str(&self.inline(line));
            }
        }
        output
    }
}

/// `lines` as `//` comments.
fn plain(lines: &[String], indent: &str) -> String {
    lines
        .iter()
        .map(|line| format!("{indent}// {}", clean(line)).trim_end().to_owned() + "\n")
        .collect()
}

/// Text that stays on its line and cannot change how the line reads (rustc refuses characters
/// that reorder text).
fn clean(line: &str) -> String {
    line.chars()
        .filter(|char| !matches!(*char, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | MARK))
        .map(|char| if char.is_control() { ' ' } else { char })
        .collect()
}

impl Docs {
    /// The comments before the declaration; `generated` when documentation follows them.
    fn text(&self, indent: &str, generated: bool) -> String {
        let mut text = plain(&self.notes, indent);
        if self.lines.is_empty() {
            return text;
        }
        for line in documentation(&self.lines) {
            text.push_str(format!("{indent}/// {line}").trim_end());
            text.push('\n');
        }
        if generated {
            text.push_str(indent);
            text.push_str("///\n");
        }
        text
    }
}

/// The Markdown of a `/** */` comment for rustdoc: its tags as a list, and its code as text, which
/// rustdoc does not run.
fn documentation(lines: &[String]) -> Vec<String> {
    let mut output: Vec<String> = Vec::new();
    let mut fenced = false;
    // How far the text of the list item that is open is set in.
    let mut listed: Option<usize> = None;
    for line in lines {
        let line = clean(line);
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            fenced = !fenced;
            let language = trimmed.trim_start_matches('`');
            output.push(if fenced && matches!(language, "" | "rust") {
                "```text".to_owned()
            } else {
                trimmed.to_owned()
            });
            listed = None;
            continue;
        }
        if fenced {
            output.push(line);
            continue;
        }
        if trimmed.is_empty() {
            output.push(String::new());
            listed = None;
            continue;
        }
        let (mark, text) = if let Some(tag) = trimmed.strip_prefix('@') {
            ("-", tagged(tag))
        } else if let Some((mark, text)) = trimmed.split_once(' ').filter(|(mark, _)| {
            matches!(*mark, "-" | "*" | "+")
                || mark
                    .strip_suffix(['.', ')'])
                    .is_some_and(|number| number.len() < 4 && number.parse::<u16>().is_ok())
        }) {
            let bullet = if mark.len() == 1 { "-" } else { mark };
            (bullet, text.trim_start().to_owned())
        } else {
            ("", trimmed.to_owned())
        };
        let text = escaped(&text);
        if !mark.is_empty() {
            if listed.is_none() && output.last().is_some_and(|last| !last.is_empty()) {
                output.push(String::new());
            }
            output.push(format!("{mark} {text}"));
            listed = Some(mark.len() + 1);
        } else if let Some(indent) = listed {
            output.push(format!("{}{text}", " ".repeat(indent)));
        } else {
            output.push(text);
        }
    }
    if fenced {
        output.push("```".to_owned());
    }
    output
}

/// A JSDoc tag as words: `param name - what` as `` `name`: what``.
fn tagged(tag: &str) -> String {
    let (name, rest) = tag.split_once(char::is_whitespace).unwrap_or((tag, ""));
    let mut rest = rest.trim();
    // (`{type}`, which the signature gives.)
    if matches!(name, "param" | "returns" | "return" | "throws" | "type")
        && rest.starts_with('{')
        && let Some(end) = rest.find('}')
    {
        rest = rest[end + 1..].trim_start();
    }
    match name {
        "param" | "typeParam" | "template" | "property" => {
            let (param, what) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
            let what = what.trim_start().trim_start_matches("- ");
            if param.is_empty() || what.is_empty() {
                format!("`{}`", if param.is_empty() { name } else { param })
            } else {
                format!("`{param}`: {what}")
            }
        }
        _ if rest.is_empty() => format!("`@{name}`"),
        "returns" | "return" => format!("Returns {rest}"),
        "throws" => format!("Throws {rest}"),
        _ => format!("`@{name}` {rest}"),
    }
}

/// `text` outside code spans, without what rustdoc would read as a tag or a link to a Rust item.
fn escaped(text: &str) -> String {
    let text = links(text);
    let mut output = String::with_capacity(text.len());
    let mut code = false;
    let spans = text.matches('`').count().is_multiple_of(2);
    let chars: Vec<char> = text.chars().collect();
    for (index, &char) in chars.iter().enumerate() {
        match char {
            '`' if spans => code = !code,
            '<' | '[' if !code => {
                let link = char == '['
                    && chars[index..]
                        .iter()
                        .position(|char| *char == ']')
                        .is_some_and(|end| chars.get(index + end + 1) == Some(&'('));
                if !link && (index == 0 || chars[index - 1] != '\\') {
                    output.push('\\');
                }
            }
            _ => {}
        }
        output.push(char);
    }
    output
}

/// `{@link Name}` and `{@link Name text}` as the name or text in backquotes.
fn links(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("{@link") {
        let Some(end) = rest[start..].find('}') else {
            break;
        };
        let inner = rest[start..start + end]
            .trim_start_matches("{@linkcode")
            .trim_start_matches("{@linkplain")
            .trim_start_matches("{@link")
            .trim();
        let name = inner
            .split_once(['|', ' '])
            .map_or(inner, |(_, text)| text.trim());
        output.push_str(&rest[..start]);
        output.push('`');
        output.push_str(name);
        output.push('`');
        rest = &rest[start + end + 1..];
    }
    output.push_str(rest);
    output
}

/// What a line at the left edge declares: its keyword and name.
fn declaration(line: &str) -> Option<(&str, &str)> {
    let rest = line
        .strip_prefix("pub(crate) ")
        .or_else(|| line.strip_prefix("pub "))
        .unwrap_or(line);
    let rest = rest.strip_prefix("async ").unwrap_or(rest);
    let (kind, rest) = rest.split_once(' ')?;
    if !matches!(kind, "fn" | "struct" | "enum" | "type" | "const" | "static") {
        return None;
    }
    let end = rest
        .find(|char: char| !char.is_alphanumeric() && char != '_')
        .unwrap_or(rest.len());
    (end > 0).then(|| (kind, &rest[..end]))
}

/// The indentation and name of an enum's variant that the line opens or is.
fn opened_variant(line: &str) -> Option<(&str, &str)> {
    let rest = line.strip_prefix("    ")?;
    let name = rest
        .trim_end()
        .strip_suffix(" {")
        .or_else(|| rest.trim_end().strip_suffix(','))?;
    (name.starts_with(|char: char| char.is_ascii_uppercase())
        && name.chars().all(char::is_alphanumeric))
    .then_some(("    ", name))
}

/// The indentation and name of a field's line.
fn field(line: &str) -> Option<(&str, &str)> {
    let rest = line.trim_start();
    let indent = &line[..line.len() - rest.len()];
    let (name, _) = rest.strip_prefix("pub ").unwrap_or(rest).split_once(": ")?;
    (!indent.is_empty()
        && name
            .chars()
            .all(|char| char.is_alphanumeric() || char == '_'))
    .then_some((indent, name))
}

#[cfg(test)]
mod tests {
    use super::{Comments, Docs, documentation};

    fn lines(text: &str) -> Vec<String> {
        text.lines().map(str::to_owned).collect()
    }

    #[test]
    fn marks_become_comments() {
        let comments = Comments {
            lines: vec![lines("first\n\nsecond")],
            ..Comments::default()
        };
        assert_eq!(
            comments.place("fn f() {\n    /*\u{E000}0*/\n    a();\n}\n", &[], |name| {
                name
            }),
            "fn f() {\n    // first\n    //\n    // second\n    a();\n}\n"
        );
        assert_eq!(
            comments.place("{ /*\u{E000}0*/ a(); }\n", &[], |name| name),
            "{ /* first  second */ a(); }\n"
        );
    }

    #[test]
    fn declarations_keep_their_documentation() {
        let docs = [
            Docs {
                name: "add".into(),
                field: None,
                lines: lines("Adds."),
                notes: lines("note"),
            },
            Docs {
                name: "Item".into(),
                field: Some("sku".into()),
                lines: lines("The code."),
                notes: vec![],
            },
        ];
        assert_eq!(
            Comments::default().place(
                "#[allow(x)]\npub fn add() {\n}\npub struct Item {\n    pub sku: f64,\n}\n",
                &docs,
                |name| name
            ),
            "// note\n/// Adds.\n#[allow(x)]\npub fn add() {\n}\npub struct Item {\n    /// The code.\n    pub sku: f64,\n}\n"
        );
    }

    #[test]
    fn documentation_is_markdown() {
        assert_eq!(
            documentation(&lines(
                "Reads {@link Box} of Array<T>.\n@param {string} name - what\n  more\n@returns it\n\n```\na <b>\n```"
            )),
            lines(
                "Reads `Box` of Array\\<T>.\n\n- `name`: what\n  more\n- Returns it\n\n```text\na <b>\n```"
            )
        );
    }
}
