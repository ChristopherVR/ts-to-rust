mod aliases;
mod collections;
mod decoders;
mod expressions;
mod presence;
mod records;
mod regex;

use super::config::{self, Config};
use super::resolve::Resolver;
use super::syntax::Kind;
use super::{Result, is_declaration, read};
use aliases::Aliases;
use serde_json::{Value, json};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use tree_sitter::{Node, Parser};

const INTERNAL: &str = "tsn_internal_";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Ty {
    Never,
    Number,
    Boolean,
    Bytes,
    OwnedBytes,
    DataView,
    Map(collections::MapValue),
    OptionalBoolean,
    OptionalNumber,
    OptionalRecord(records::Id),
    OptionalText,
    Record(records::Id),
    Text,
    TextArray,
}

impl Ty {
    fn name(self) -> Cow<'static, str> {
        Cow::Borrowed(match self {
            Self::Never => "never",
            Self::Number => "f64",
            Self::Boolean => "bool",
            Self::Bytes => "bytes",
            Self::OwnedBytes => "typed<u8>",
            Self::DataView => "dataview",
            Self::Map(value) => return value.name(),
            Self::OptionalBoolean => "optional<bool>",
            Self::OptionalNumber => "optionalnumber",
            Self::OptionalRecord(id) => return Cow::Owned(format!("optional<{}>", id.ty())),
            Self::OptionalText => "optionaltext",
            Self::Record(id) => return Cow::Owned(id.ty()),
            Self::Text => "text",
            Self::TextArray => "array:text",
        })
    }

    fn optional(self) -> Option<Self> {
        match self {
            Self::Boolean => Some(Self::OptionalBoolean),
            Self::Number => Some(Self::OptionalNumber),
            Self::Text => Some(Self::OptionalText),
            Self::Record(id) => Some(Self::OptionalRecord(id)),
            _ => None,
        }
    }

    fn optional_input(self) -> Option<Self> {
        match self {
            Self::OptionalBoolean => Some(Self::Boolean),
            Self::OptionalNumber => Some(Self::Number),
            Self::OptionalText => Some(Self::Text),
            Self::OptionalRecord(id) => Some(Self::Record(id)),
            _ => None,
        }
    }
}

#[derive(Clone)]
enum Shape {
    TypeOnly,
    Value(Option<Ty>),
    Defined(Ty),
    Decoder(decoders::Decoder),
    RegexTest(Value),
    FailureCallback(Vec<Ty>),
    Match(u32),
    Function {
        params: Vec<Parameter>,
        result: ReturnType,
    },
}

#[derive(Clone)]
struct Parameter {
    name: String,
    ty: Ty,
    callback: Option<Vec<Ty>>,
    default: Option<BooleanDefault>,
}

#[derive(Clone, Copy)]
enum BooleanDefault {
    Positional(bool),
    ObjectProperty(bool),
}

impl BooleanDefault {
    fn value(self) -> bool {
        match self {
            Self::Positional(value) | Self::ObjectProperty(value) => value,
        }
    }
}

impl Parameter {
    fn ir(&self, name: &str) -> Value {
        let ty = match &self.callback {
            Some(parameters) => {
                let suffix = parameters
                    .iter()
                    .map(|kind| format!(";{}", kind.name()))
                    .collect::<String>();
                format!("fn<never{suffix}>")
            }
            None => self.ty.name().into_owned(),
        };
        let mut ir = json!({"name":name,"type":ty});
        if self.callback.is_some() {
            ir["external_failure"] = json!(true);
        }
        ir
    }

    fn exported_ir(&self, name: &str) -> Value {
        if self.default.is_some() {
            json!({"name": name, "type":"optional<bool>"})
        } else {
            self.ir(name)
        }
    }
}

#[derive(Clone)]
struct ReturnType {
    ty: Ty,
    text_literals: Option<BTreeSet<Vec<u16>>>,
}

impl ReturnType {
    fn parse(node: Node<'_>, source: &str, aliases: &Aliases<'_>) -> Result<Self> {
        let inner = aliases.expand(single_child(node)?, source)?;
        if inner.kind() != "union_type" {
            return Ok(Self {
                ty: annotation(node, source, aliases)?,
                text_literals: None,
            });
        }
        if let Some(ty) = optional_annotation(inner, source, aliases)? {
            return Ok(Self {
                ty,
                text_literals: None,
            });
        }
        let mut literals = BTreeSet::new();
        let mut arms = vec![inner];
        let mut count = 0;
        while let Some(arm) = arms.pop() {
            count += 1;
            if count > 256 {
                return fail(node, "native scalar return union limit exceeded");
            }
            let arm = aliases.expand(arm, source)?;
            match arm.kind() {
                "union_type" => arms.extend(children(arm).into_iter().rev()),
                "literal_type" => {
                    let literal = single_child(arm)?;
                    if literal.kind() != "string" {
                        return fail(arm, "return union must have only string literal members");
                    }
                    literals.insert(string_units(literal, source)?);
                }
                _ => return fail(arm, "return union must have only string literal members"),
            }
        }
        Ok(Self {
            ty: Ty::Text,
            text_literals: Some(literals),
        })
    }

    fn check(&self, node: Node<'_>, actual: Ty, value: &Value) -> Result<()> {
        if actual != self.ty {
            return fail(
                node,
                "return expression does not match its scalar annotation",
            );
        }
        if let Some(literals) = &self.text_literals
            && !is_text_union_member(value, literals)
        {
            return fail(
                node,
                "return is not proven to be a member of its string literal union",
            );
        }
        Ok(())
    }
}

fn is_text_union_member(value: &Value, literals: &BTreeSet<Vec<u16>>) -> bool {
    match value["kind"].as_str() {
        Some("textliteral") => serde_json::from_value::<Vec<u16>>(value["units"].clone())
            .is_ok_and(|units| literals.contains(&units)),
        Some("conditional") => {
            is_text_union_member(&value["yes"], literals)
                && is_text_union_member(&value["no"], literals)
        }
        _ => false,
    }
}

#[derive(Clone)]
struct Symbol {
    ir_name: String,
    shape: Shape,
}

type Symbols = BTreeMap<String, Symbol>;

struct Declaration<'a> {
    name: String,
    public: bool,
    shape: Shape,
    node: Node<'a>,
}

#[derive(Clone)]
enum Constant {
    Primitive(Ty, String),
    Text(Vec<u16>),
}

impl Constant {
    fn ty(&self) -> Ty {
        match self {
            Self::Primitive(ty, _) => *ty,
            Self::Text(_) => Ty::Text,
        }
    }

    fn item(&self, name: &str, exported: bool) -> Value {
        let value = match self {
            Self::Primitive(ty, value) => literal(*ty, value.clone()).1,
            Self::Text(units) => text_literal(units),
        };
        json!({"kind": "constant", "name": name, "type": self.ty().name(), "value": value, "exported": exported})
    }
}

struct Frontend<'a> {
    root: &'a Path,
    config: Config,
    resolver: Resolver<'a>,
    parser: Parser,
    active: BTreeSet<PathBuf>,
    compiled: BTreeMap<PathBuf, Symbols>,
    items: Vec<Value>,
    records: BTreeMap<records::Id, records::Shape>,
    constants: BTreeMap<String, Constant>,
    module_count: usize,
}

pub fn compile(root: &Path, project: &Path, entry: &Path) -> Result<String> {
    let root = fs::canonicalize(root).map_err(|error| format!("invalid --root: {error}"))?;
    let config = Config::load(&root.join(project), &root)?;
    if !config.references.is_empty() {
        return Err(
            "native scalar compilation does not support project-reference semantics yet".into(),
        );
    }
    let path = config::checked(&root.join(entry), &root)?;
    let mut frontend = Frontend {
        root: &root,
        config,
        resolver: Resolver::new(&root, Default::default()),
        parser: Parser::new(),
        active: BTreeSet::new(),
        compiled: BTreeMap::new(),
        items: Vec::new(),
        records: BTreeMap::new(),
        constants: BTreeMap::new(),
        module_count: 0,
    };
    if frontend.module(&path, true)?.is_empty() {
        return Err("entry must export at least one supported scalar declaration".into());
    }
    // Validate every loaded declaration, not merely the public slice kept for emission.
    let initial = emit(&frontend.items, &frontend.records)?;
    let used = reachable_items(&frontend.items);
    if used.len() == frontend.items.len() {
        return Ok(initial);
    }
    let kept: Vec<_> = frontend
        .items
        .into_iter()
        .enumerate()
        .filter_map(|(index, item)| used.contains(&index).then_some(item))
        .collect();
    emit(&kept, &frontend.records)
}

fn emit(items: &[Value], records: &BTreeMap<records::Id, records::Shape>) -> Result<String> {
    let mut module = json!({"version": ts_to_rust::IR_VERSION, "items": items});
    if !records.is_empty() {
        let named = referenced_records(items);
        module["records"] = json!(
            records
                .iter()
                .filter(|(id, _)| named.contains(id.name().as_str()))
                .map(|(id, shape)| shape.ir(*id))
                .collect::<Vec<_>>()
        );
    }
    let input = serde_json::to_string(&module).map_err(|error| error.to_string())?;
    ts_to_rust::emit(&input).map_err(|error| error.to_string())
}

fn referenced_records(items: &[Value]) -> BTreeSet<&str> {
    let mut named = BTreeSet::new();
    let mut pending: Vec<_> = items.iter().collect();
    while let Some(value) = pending.pop() {
        match value {
            Value::Array(items) => pending.extend(items),
            Value::Object(fields) => {
                for key in ["type", "result"] {
                    if let Some(ty) = fields.get(key).and_then(Value::as_str) {
                        for rest in ty.split("record<").skip(1) {
                            if let Some((name, _)) = rest.split_once('>') {
                                named.insert(name);
                            }
                        }
                    }
                }
                pending.extend(fields.values());
            }
            _ => {}
        }
    }
    named
}

fn references(items: &[Value]) -> BTreeSet<&str> {
    let mut found = BTreeSet::new();
    let mut pending: Vec<_> = items.iter().collect();
    while let Some(value) = pending.pop() {
        match value {
            Value::Array(items) => pending.extend(items),
            Value::Object(fields) => {
                if matches!(
                    fields.get("kind").and_then(Value::as_str),
                    Some("variable" | "call" | "mapchange")
                ) && let Some(name) = fields.get("name").and_then(Value::as_str)
                {
                    found.insert(name);
                }
                pending.extend(fields.values());
            }
            _ => {}
        }
    }
    found
}

fn reachable_items(items: &[Value]) -> BTreeSet<usize> {
    let by_name: BTreeMap<_, _> = items
        .iter()
        .enumerate()
        .filter_map(|(index, item)| {
            item.get("name")
                .and_then(Value::as_str)
                .map(|name| (name, index))
        })
        .collect();
    let mut pending: Vec<_> = items
        .iter()
        .enumerate()
        .filter_map(|(index, item)| {
            (item.get("exported").and_then(Value::as_bool) == Some(true)).then_some(index)
        })
        .collect();
    let mut used = BTreeSet::new();
    while let Some(index) = pending.pop() {
        if used.insert(index) {
            pending.extend(
                references(&items[index..=index])
                    .into_iter()
                    .filter_map(|name| by_name.get(name).copied()),
            );
        }
    }
    used
}

impl Frontend<'_> {
    fn module(&mut self, path: &Path, entry: bool) -> Result<Symbols> {
        if let Some(exports) = self.compiled.get(path) {
            return Ok(exports.clone());
        }
        if self.module_count >= 128 || self.active.len() >= 48 {
            return Err("native scalar module limit exceeded".into());
        }
        if !path
            .extension()
            .is_some_and(|ext| ext == "ts" || ext == "mts")
            || is_declaration(path)
        {
            return Err("scalar compilation only supports TypeScript ESM implementation files (.ts or .mts)".into());
        }
        if !self.active.insert(path.to_path_buf()) {
            return Err("cyclic value module imports are not supported".into());
        }
        let id = self.module_count;
        self.module_count += 1;
        let source = read(path, 1024 * 1024)?;
        self.parser
            .set_language(&tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into())
            .map_err(|error| error.to_string())?;
        let tree = self
            .parser
            .parse(&source, None)
            .ok_or("native TypeScript parser did not return a tree")?;
        if tree.root_node().has_error() {
            return Err(format!(
                "{}: invalid or unsupported TypeScript syntax",
                super::relative(self.root, path)?
            ));
        }
        let result = self.lower_tree(path, tree.root_node(), &source, id, entry);
        let exports = result.map_err(|error| {
            format!(
                "{}: {error}",
                super::relative(self.root, path).unwrap_or_else(|_| "<module>".to_owned())
            )
        })?;
        self.active.remove(path);
        self.compiled.insert(path.to_path_buf(), exports.clone());
        Ok(exports)
    }

    fn lower_tree(
        &mut self,
        path: &Path,
        tree: Node<'_>,
        source: &str,
        module: usize,
        entry: bool,
    ) -> Result<Symbols> {
        let dependency_id = (!entry).then_some(module);
        let mut aliases = Aliases::collect(tree, source, module)?;
        let mut imported = Symbols::new();
        let mut exports = Symbols::new();
        let mut cursor = tree.walk();
        let mut pending_declarations = Vec::new();
        let mut export_bindings = Vec::new();
        let mut forwarded = Vec::new();
        let mut starred: BTreeMap<String, (Symbol, Node<'_>, bool)> = BTreeMap::new();
        for item in tree.named_children(&mut cursor) {
            match item.kind() {
                "comment" => {
                    if text(item, source)?.trim_start().starts_with("///")
                        && text(item, source)?.contains("<reference")
                    {
                        return fail(
                            item,
                            "triple-slash references are not supported by the scalar compiler",
                        );
                    }
                }
                "import_statement" => {
                    let name_node = field(item, "source")?;
                    let specifier = string_literal(name_node, source)?;
                    let [clause, parsed_source] = children(item).try_into().map_err(|_| {
                        located(item, "expected a scalar import with a clause and source")
                    })?;
                    if clause.kind() != "import_clause" || parsed_source != name_node {
                        return fail(item, "expected a scalar import with a clause and source");
                    }
                    if has_token(item, "type") {
                        let bindings = type_import_bindings(clause, source)?;
                        // Type-only links never load a value module.
                        let target = self
                            .resolver
                            .resolve(path, specifier, Kind::Type, &self.config)
                            .map_err(|error| {
                                located(item, &format!("cannot resolve {specifier}: {error}"))
                            })?;
                        for TypeBinding {
                            original,
                            local,
                            node,
                        } in bindings
                        {
                            register_type_import(node, local, &mut imported)?;
                            if let Some(original) = original {
                                aliases.records.import(local, original, node, &target);
                            } else {
                                aliases.records.reserve_import(local);
                            }
                        }
                        continue;
                    }
                    let clauses = children_of_import(clause)?;
                    if clauses.iter().all(|binding| has_token(*binding, "type")) {
                        return fail(
                            item,
                            "all-inline type imports need explicit import type for scalar lowering",
                        );
                    }
                    let public = self.runtime_exports(path, specifier, Kind::Import, item)?;
                    for spec in clauses {
                        let (original, alias, binding) = import_names(spec, source)?;
                        if has_token(spec, "type") {
                            register_type_import(binding, alias, &mut imported)?;
                            let target = self
                                .resolver
                                .resolve(path, specifier, Kind::Type, &self.config)
                                .map_err(|error| {
                                    located(
                                        item,
                                        &format!("cannot resolve type {specifier}: {error}"),
                                    )
                                })?;
                            aliases.records.import(alias, original, binding, &target);
                            continue;
                        }
                        let symbol = public.get(original).cloned().ok_or_else(|| {
                            located(spec, &format!("dependency does not export {original}"))
                        })?;
                        aliases.records.reserve_import(alias);
                        insert(&mut imported, alias, symbol, spec)?;
                    }
                }
                "export_statement" => {
                    if has_token(item, "default") {
                        return fail(
                            item,
                            "default exports are not supported in the scalar compiler",
                        );
                    }
                    if let Some(name_node) = item.child_by_field_name("source") {
                        let named = children(item);
                        if named.as_slice() == [name_node]
                            && has_token(item, "*")
                            && !has_token(item, "type")
                        {
                            let specifier = string_literal(name_node, source)?;
                            let external =
                                self.runtime_exports(path, specifier, Kind::Export, item)?;
                            for (name, symbol) in external {
                                let entry = starred.entry(name);
                                match entry {
                                    std::collections::btree_map::Entry::Vacant(entry) => {
                                        entry.insert((symbol, item, false));
                                    }
                                    std::collections::btree_map::Entry::Occupied(mut entry) => {
                                        let (first, _, ambiguous) = entry.get_mut();
                                        *ambiguous |= first.ir_name != symbol.ir_name;
                                    }
                                }
                            }
                        } else {
                            let [clause, parsed_name] = named.as_slice() else {
                                return fail(
                                    item,
                                    "only named scalar runtime re-exports are supported",
                                );
                            };
                            if clause.kind() != "export_clause"
                                || *parsed_name != name_node
                                || has_token(item, "type")
                            {
                                return fail(
                                    item,
                                    "only named scalar runtime re-exports are supported",
                                );
                            }
                            let specifier = string_literal(name_node, source)?;
                            let bindings = named_export_bindings(*clause, source)?;
                            // A source-bearing export forwards the original value without binding
                            // its local name or its alias in the current module.
                            let external =
                                self.runtime_exports(path, specifier, Kind::Export, item)?;
                            for (original, public, spec) in bindings {
                                let symbol = external.get(original).cloned().ok_or_else(|| {
                                    located(spec, &format!("dependency does not export {original}"))
                                })?;
                                forwarded.push((public.to_owned(), symbol, spec));
                            }
                        }
                    } else if let [clause] = children(item).as_slice()
                        && clause.kind() == "export_clause"
                        && !has_token(item, "type")
                    {
                        export_bindings.extend(named_export_bindings(*clause, source)?);
                    } else {
                        let declaration = field(item, "declaration")?;
                        if children(item) != [declaration] {
                            return fail(item, "unsupported export declaration modifier");
                        }
                        if matches!(
                            declaration.kind(),
                            "interface_declaration" | "type_alias_declaration"
                        ) {
                            register_type_declaration(declaration, source, &mut imported)?;
                        } else {
                            pending_declarations.push((declaration, true));
                        }
                    }
                }
                "interface_declaration" | "type_alias_declaration" => {
                    register_type_declaration(item, source, &mut imported)?
                }
                _ => pending_declarations.push((item, false)),
            }
            if pending_declarations.len()
                + imported.len()
                + export_bindings.len()
                + forwarded.len()
                + starred.len()
                > 256
            {
                return fail(item, "native scalar declaration limit exceeded");
            }
        }
        let mut declarations = Vec::new();
        for (node, public) in pending_declarations {
            parse_declaration(node, source, &aliases, public, &mut declarations)?;
            if declarations.len()
                + imported.len()
                + export_bindings.len()
                + forwarded.len()
                + starred.len()
                > 256
            {
                return fail(node, "native scalar declaration limit exceeded");
            }
        }
        let explicit: BTreeSet<_> = declarations
            .iter()
            .filter(|item| item.public)
            .map(|item| item.name.clone())
            .chain(
                export_bindings
                    .iter()
                    .map(|(_, public, _)| (*public).to_owned()),
            )
            .chain(forwarded.iter().map(|(public, _, _)| public.clone()))
            .collect();
        for (name, (symbol, node, ambiguous)) in starred {
            if explicit.contains(&name) {
                continue;
            }
            if ambiguous {
                return fail(node, &format!("ambiguous wildcard export {name}"));
            }
            forwarded.push((name, symbol, node));
        }
        let external_names: BTreeSet<_> = export_bindings
            .iter()
            .map(|(_, public, _)| *public)
            .chain(forwarded.iter().map(|(public, _, _)| public.as_str()))
            .collect();
        let ir_name = |name: &str, public: bool| match dependency_id {
            Some(id) => format!("{INTERNAL}{id}_{name}"),
            None if !public && external_names.contains(name) => format!("{INTERNAL}entry_{name}"),
            None => name.to_owned(),
        };
        if declarations
            .iter()
            .any(|item| matches!(item.shape, Shape::Decoder(_)))
            && (imported.contains_key("TextDecoder")
                || declarations.iter().any(|item| item.name == "TextDecoder"))
        {
            return Err("native TextDecoder initialization requires the unshadowed global".into());
        }
        // Only imported values and earlier module consts are initialized here.
        // Function bodies are checked later against the full lexical scope.
        for declaration in &mut declarations {
            if let Shape::Value(expected) = &mut declaration.shape {
                let initializer = field(declaration.node, "value")?;
                let value = constant(initializer, source, &imported, &self.constants, 0)?;
                let ty = value.ty();
                if expected.is_some_and(|expected| expected != ty) {
                    return fail(
                        declaration.node,
                        "constant annotation does not match its initializer",
                    );
                }
                *expected = Some(ty);
                let ir_name = ir_name(&declaration.name, declaration.public);
                let symbol = Symbol {
                    ir_name: ir_name.clone(),
                    shape: Shape::Value(Some(ty)),
                };
                insert(&mut imported, &declaration.name, symbol, declaration.node)?;
                self.constants.insert(ir_name, value);
            }
        }
        for declaration in &declarations {
            let ir_name = ir_name(&declaration.name, declaration.public);
            let symbol = Symbol {
                ir_name,
                shape: declaration.shape.clone(),
            };
            if matches!(
                declaration.shape,
                Shape::Function { .. } | Shape::Decoder(_) | Shape::RegexTest(_)
            ) {
                insert(
                    &mut imported,
                    &declaration.name,
                    symbol.clone(),
                    declaration.node,
                )?;
            }
            if declaration.public {
                exports.insert(declaration.name.clone(), symbol);
            }
        }
        for declaration in declarations {
            let symbol = imported
                .get(&declaration.name)
                .ok_or("missing registered declaration")?;
            let exported = declaration.public && dependency_id.is_none();
            let ir = match &symbol.shape {
                Shape::Decoder(_) | Shape::RegexTest(_) | Shape::TypeOnly => continue,
                Shape::FailureCallback(_) => {
                    return fail(declaration.node, "failure callbacks must be parameters");
                }
                Shape::Match(_) | Shape::Defined(_) => {
                    return fail(
                        declaration.node,
                        "flow-local bindings cannot escape their scope",
                    );
                }
                Shape::Value(_) => {
                    let value = self
                        .constants
                        .get(&symbol.ir_name)
                        .ok_or("missing checked constant value")?;
                    value.item(&symbol.ir_name, exported)
                }
                Shape::Function { params, result } => {
                    let mut locals = Symbols::new();
                    let mut ir_params = Vec::new();
                    for (index, parameter) in params.iter().enumerate() {
                        let ir_name = format!("{INTERNAL}arg_{index}");
                        insert(
                            &mut locals,
                            &parameter.name,
                            Symbol {
                                ir_name: ir_name.clone(),
                                shape: parameter
                                    .callback
                                    .as_ref()
                                    .map_or(Shape::Value(Some(parameter.ty)), |signature| {
                                        Shape::FailureCallback(signature.clone())
                                    }),
                            },
                            declaration.node,
                        )?;
                        let mut ir = parameter.ir(&ir_name);
                        if let Some(default) = parameter.default {
                            ir["default"] = literal(Ty::Boolean, default.value().to_string()).1;
                        }
                        ir_params.push(ir);
                    }
                    let block = field(declaration.node, "body")?;
                    let mut body = FunctionBody::new(source, &imported, &aliases, result)
                        .lower(block, &mut locals)?;
                    let referenced: BTreeSet<String> =
                        references(&body).into_iter().map(str::to_owned).collect();
                    for parameter in &mut ir_params {
                        if let Some(name) = parameter["name"].as_str()
                            && !referenced.contains(name)
                        {
                            parameter["name"] = json!(format!("_{name}"));
                        }
                    }
                    mark_unused_locals(&mut body, &referenced);
                    json!({"kind": "function", "name": symbol.ir_name, "params": ir_params, "result": result.ty.name(),
                        "body": body, "exported": exported})
                }
            };
            self.items.push(ir);
        }
        for (local, public, node) in export_bindings {
            let symbol = imported.get(local).ok_or_else(|| {
                located(node, &format!("no scalar binding named {local} to export"))
            })?;
            forwarded.push((public.to_owned(), symbol.clone(), node));
        }
        for (public, symbol, node) in forwarded {
            match symbol.shape {
                Shape::Decoder(_) => return fail(node, "decoder bindings cannot be exported"),
                Shape::RegexTest(_) => {
                    return fail(node, "regular expression bindings cannot be exported");
                }
                Shape::FailureCallback(_) => {
                    return fail(node, "failure callbacks cannot be exported as values");
                }
                Shape::TypeOnly => {
                    return fail(node, "type-only bindings cannot be exported as values");
                }
                _ => {}
            }
            insert(&mut exports, &public, symbol.clone(), node)?;
            if dependency_id.is_none() {
                self.items.push(self.export_item(&public, &symbol)?);
            }
        }
        self.records.extend(aliases.records.into_used());
        Ok(exports)
    }

    fn runtime_exports(
        &mut self,
        importer: &Path,
        specifier: &str,
        kind: Kind,
        node: Node<'_>,
    ) -> Result<Symbols> {
        let target = self
            .resolver
            .resolve(importer, specifier, kind, &self.config)
            .map_err(|error| located(node, &format!("cannot resolve {specifier}: {error}")))?;
        self.module(&target, false)
    }

    fn export_item(&self, name: &str, symbol: &Symbol) -> Result<Value> {
        Ok(match &symbol.shape {
            Shape::Value(_) => {
                let value = self
                    .constants
                    .get(&symbol.ir_name)
                    .ok_or("missing checked constant value for export")?;
                value.item(name, true)
            }
            Shape::Function { params, result } => {
                let params: Vec<_> = params
                    .iter()
                    .enumerate()
                    .map(|(i, parameter)| parameter.exported_ir(&format!("{INTERNAL}arg_{i}")))
                    .collect();
                let args: Vec<_> = params
                    .iter()
                    .map(|param| json!({"kind":"variable", "name":param["name"]}))
                    .collect();
                let call = json!({"kind":"call", "name":symbol.ir_name, "args":args});
                json!({"kind":"function", "name":name, "params":params, "result":result.ty.name(),
                    "body":[{"kind":"return","value":call}], "exported":true})
            }
            Shape::Decoder(_) => return Err("decoder bindings cannot be exported".into()),
            Shape::RegexTest(_) => {
                return Err("regular expression bindings cannot be exported".into());
            }
            Shape::FailureCallback(_) => {
                return Err("failure callbacks cannot be exported as values".into());
            }
            Shape::TypeOnly => return Err("type-only bindings cannot be exported as values".into()),
            Shape::Match(_) | Shape::Defined(_) => {
                return Err("flow-local bindings cannot escape their scope".into());
            }
        })
    }
}

fn named_export_bindings<'a, 's>(
    clause: Node<'a>,
    source: &'s str,
) -> Result<Vec<(&'s str, &'s str, Node<'a>)>> {
    children(clause)
        .into_iter()
        .map(|node| {
            if node.kind() != "export_specifier" || has_token(node, "type") {
                return fail(node, "only named scalar runtime exports are supported");
            }
            let local = identifier(field(node, "name")?, source)?;
            let public = node
                .child_by_field_name("alias")
                .map(|alias| identifier(alias, source))
                .transpose()?
                .unwrap_or(local);
            if public == "default" {
                return fail(
                    node,
                    "default exports are outside the scalar compiler boundary",
                );
            }
            Ok((local, public, node))
        })
        .collect()
}

fn diverging_statement(value: Value) -> Value {
    json!({"kind":"expr","value":{"kind":"diverge","value":value,"type":"void"}})
}

fn returns_on_all_paths(body: &[Value]) -> bool {
    body.last().is_some_and(|last| match last["kind"].as_str() {
        Some("return") => true,
        Some("expr") => last["value"]["kind"] == "diverge",
        Some("try") => {
            last["body"]
                .as_array()
                .is_some_and(|items| returns_on_all_paths(items))
                && last["catch"]["body"]
                    .as_array()
                    .is_some_and(|items| returns_on_all_paths(items))
        }
        _ => false,
    })
}

fn mark_unused_locals(body: &mut [Value], referenced: &BTreeSet<String>) {
    for statement in body {
        match statement["kind"].as_str() {
            Some("let" | "assign") => {
                if let Some(name) = statement["name"].as_str()
                    && !referenced.contains(name)
                {
                    statement["name"] = json!(format!("_{name}"));
                }
            }
            Some("if" | "while" | "forof") => {
                let key = if statement["kind"] == "if" {
                    "yes"
                } else {
                    "body"
                };
                if let Some(branch) = statement[key].as_array_mut() {
                    mark_unused_locals(branch, referenced);
                }
            }
            Some("try") => {
                if let Some(branch) = statement["body"].as_array_mut() {
                    mark_unused_locals(branch, referenced);
                }
                if let Some(branch) = statement["catch"]["body"].as_array_mut() {
                    mark_unused_locals(branch, referenced);
                }
            }
            _ => {}
        }
    }
}
struct FunctionBody<'a, 'tree> {
    source: &'a str,
    globals: &'a Symbols,
    aliases: &'a Aliases<'tree>,
    result: &'a ReturnType,
    locals: usize,
    expression_depth: usize,
    counters: BTreeSet<String>,
    updated: BTreeSet<String>,
    mutated_maps: BTreeSet<String>,
}

impl<'a, 'tree> FunctionBody<'a, 'tree> {
    fn new(
        source: &'a str,
        globals: &'a Symbols,
        aliases: &'a Aliases<'tree>,
        result: &'a ReturnType,
    ) -> Self {
        Self {
            source,
            globals,
            aliases,
            result,
            locals: 0,
            expression_depth: 0,
            counters: BTreeSet::new(),
            updated: BTreeSet::new(),
            mutated_maps: BTreeSet::new(),
        }
    }

    fn lower(mut self, block: Node<'_>, locals: &mut Symbols) -> Result<Vec<Value>> {
        if block.kind() != "statement_block" {
            return Ok(vec![self.return_value(block, locals)?]);
        }
        let items = children(block);
        let mut body = self.statements(items, locals, 0, false)?;
        if !returns_on_all_paths(&body) {
            return fail(
                block,
                "scalar functions require a final return on every path",
            );
        }
        if self.counters != self.updated {
            return fail(
                block,
                "only scalar const declarations or updated numeric let counters and text accumulators are supported",
            );
        }
        mark_mutable_maps(&mut body, &self.mutated_maps);
        Ok(body)
    }

    fn expression(&self, node: Node<'_>, locals: &Symbols) -> Result<(Ty, Value)> {
        expressions::lower(
            node,
            self.source,
            locals,
            self.globals,
            self.aliases,
            self.expression_depth,
        )
    }

    fn contextual(&self, node: Node<'_>, locals: &Symbols, expected: Ty) -> Result<(Ty, Value)> {
        expressions::contextual(
            node,
            self.source,
            locals,
            self.globals,
            self.aliases,
            expected,
            self.expression_depth,
        )
    }

    fn return_value(&self, node: Node<'_>, locals: &Symbols) -> Result<Value> {
        let (actual, value) = self.contextual(node, locals, self.result.ty)?;
        if actual == Ty::Never {
            return Ok(diverging_statement(value));
        }
        self.result.check(node, actual, &value)?;
        Ok(json!({"kind": "return", "value": value}))
    }

    fn statements(
        &mut self,
        items: Vec<Node<'_>>,
        locals: &mut Symbols,
        depth: usize,
        in_loop: bool,
    ) -> Result<Vec<Value>> {
        let mut body = Vec::new();
        if depth >= 32 {
            return Err("native scalar statement nesting limit exceeded".into());
        }
        let statement_count = items.len();
        for (index, statement) in items.into_iter().enumerate() {
            if body.len() >= 32 {
                return fail(statement, "native scalar block statement limit exceeded");
            }
            match statement.kind() {
                "return_statement" => {
                    body.push(self.return_value(single_child(statement)?, locals)?)
                }
                "if_statement" | "while_statement" => {
                    let is_if = statement.kind() == "if_statement";
                    let condition = field(statement, "condition")?;
                    let (ty, test) = self.expression(condition, locals)?;
                    if ty != Ty::Boolean || statement.child_by_field_name("alternative").is_some() {
                        return fail(
                            statement,
                            "scalar control flow needs a boolean condition and no else",
                        );
                    }
                    let arm = field(statement, if is_if { "consequence" } else { "body" })?;
                    let flow = if arm.kind() == "statement_block" {
                        children(arm)
                    } else {
                        vec![arm]
                    };
                    let mut branch_scope = locals.clone();
                    let check_presence = is_if && presence::is_unshadowed(locals, self.globals);
                    if check_presence {
                        presence::narrow_for_outcome(
                            condition,
                            true,
                            self.source,
                            &mut branch_scope,
                            0,
                        )?;
                    }
                    let branch =
                        self.statements(flow, &mut branch_scope, depth + 1, in_loop || !is_if)?;
                    if check_presence && returns_on_all_paths(&branch) {
                        presence::narrow_for_outcome(condition, false, self.source, locals, 0)?;
                    }
                    body.push(if is_if {
                        json!({"kind": "if", "test": test, "yes": branch})
                    } else {
                        json!({"kind": "while", "test": test, "body": branch})
                    });
                }
                "for_in_statement" => {
                    body.push(self.match_loop(statement, locals, depth)?);
                }
                "try_statement" => {
                    let attempted = field(statement, "body")?;
                    let handler = field(statement, "handler")?;
                    let recovered = field(handler, "body")?;
                    if children(statement) != [attempted, handler]
                        || children(handler) != [recovered]
                        || attempted.kind() != "statement_block"
                        || recovered.kind() != "statement_block"
                    {
                        return fail(
                            statement,
                            "native try requires an unbound catch and no finally",
                        );
                    }
                    let attempted = self.statements(
                        children(attempted),
                        &mut locals.clone(),
                        depth + 1,
                        in_loop,
                    )?;
                    let recovered = self.statements(
                        children(recovered),
                        &mut locals.clone(),
                        depth + 1,
                        in_loop,
                    )?;
                    body.push(
                        json!({"kind": "try", "body": attempted, "catch": {"body": recovered}}),
                    );
                }
                "break_statement"
                    if in_loop
                        && children(statement).is_empty()
                        && index + 1 == statement_count =>
                {
                    body.push(json!({"kind": "break"}));
                }
                "expression_statement" => {
                    let item = single_child(statement)?;
                    if item.kind() == "call_expression" {
                        if let Some((binding, change)) =
                            collections::mutation(item, self.source, locals, |arg, expected| {
                                self.contextual(arg, locals, expected)
                            })?
                        {
                            self.mutated_maps.insert(binding.ir_name.clone());
                            body.push(change);
                            continue;
                        }
                        let (ty, value) = self.expression(item, locals)?;
                        if ty != Ty::Never {
                            return fail(
                                item,
                                "standalone calls must be checked failure callbacks",
                            );
                        }
                        body.push(diverging_statement(value));
                        continue;
                    }
                    if item.kind() == "augmented_assignment_expression" {
                        let left = field(item, "left")?;
                        let binding = locals
                            .get(identifier(left, self.source)?)
                            .filter(|binding| self.counters.contains(&binding.ir_name))
                            .ok_or_else(|| {
                                located(left, "compound assignment requires a mutable scalar local")
                            })?;
                        let op = text(field(item, "operator")?, self.source)?;
                        let (ty, rhs) = self.expression(field(item, "right")?, locals)?;
                        if !matches!(binding.shape, Shape::Value(Some(target)) if target == ty)
                            || !matches!((op, ty), ("+=" | "-=", Ty::Number) | ("+=", Ty::Text))
                        {
                            return fail(item, "unsupported scalar compound assignment");
                        }
                        self.updated.insert(binding.ir_name.clone());
                        body.push(json!({"kind": "assign", "name": binding.ir_name, "op": op, "value": rhs}));
                        continue;
                    }
                    if item.kind() != "update_expression" {
                        return fail(
                            item,
                            "only standalone numeric counter updates are supported",
                        );
                    }
                    let argument = field(item, "argument")?;
                    let name = identifier(argument, self.source)?;
                    let binding = locals
                        .get(name)
                        .filter(|binding| {
                            self.counters.contains(&binding.ir_name)
                                && matches!(binding.shape, Shape::Value(Some(Ty::Number)))
                        })
                        .ok_or_else(|| {
                            located(argument, "counter update requires a mutable numeric local")
                        })?;
                    let operator = match text(field(item, "operator")?, self.source)? {
                        "++" => "+=",
                        "--" => "-=",
                        _ => return fail(item, "expected a numeric increment or decrement"),
                    };
                    self.updated.insert(binding.ir_name.clone());
                    body.push(
                        json!({"kind": "assign", "name": binding.ir_name, "op": operator,
                        "value": literal(Ty::Number, "1".to_owned()).1}),
                    );
                }
                "lexical_declaration" => self.declare(statement, locals, &mut body)?,
                _ => return fail(statement, "unsupported native scalar statement"),
            }
        }
        Ok(body)
    }

    fn match_loop(&mut self, statement: Node<'_>, locals: &Symbols, depth: usize) -> Result<Value> {
        let left = field(statement, "left")?;
        let right = field(statement, "right")?;
        let block = field(statement, "body")?;
        if field(statement, "operator")?.kind() != "of"
            || statement
                .child_by_field_name("kind")
                .is_none_or(|kind| kind.kind() != "const")
            || !matches!(left.kind(), "array_pattern" | "identifier")
            || right.kind() != "call_expression"
            || block.kind() != "statement_block"
            || has_token(statement, "await")
            || statement.child_by_field_name("value").is_some()
        {
            return fail(
                statement,
                "native matchAll loops require for (const [captures] of …) with a block",
            );
        }
        let method = field(right, "function")?;
        let args = field(right, "arguments")?;
        let searched = field(method, "object")?;
        let property = field(method, "property")?;
        if method.kind() != "member_expression"
            || text(property, self.source)? != "matchAll"
            || args.kind() != "arguments"
            || children(right) != [method, args]
            || children(method) != [searched, property]
            || has_token(right, "?.")
            || has_token(method, "?.")
        {
            return fail(right, "expected a direct matchAll call");
        }
        let regex = single_child(args)?;
        if regex.kind() != "regex" {
            return fail(regex, "matchAll iteration requires a regex literal");
        }
        let (ty, input) = self.expression(searched, locals)?;
        if ty != Ty::Text {
            return fail(searched, "matchAll requires a typed string");
        }
        let (re, mandatory) = regex::iteration(regex, self.source)?;
        let matched = format!("{INTERNAL}match_{}_{}", self.expression_depth, self.locals);
        self.locals += 1;
        let mut scope = locals.clone();
        let mut body = Vec::new();
        if left.kind() == "identifier" {
            let name = identifier(left, self.source)?;
            if scope.contains_key(name) || self.globals.contains_key(name) {
                return fail(left, "native matchAll capture cannot shadow a binding");
            }
            insert(
                &mut scope,
                name,
                Symbol {
                    ir_name: matched.clone(),
                    shape: Shape::Match(mandatory),
                },
                left,
            )?;
        }
        let captures = if left.kind() == "array_pattern" {
            capture_binding_pattern(left)?
        } else {
            Vec::new()
        };
        for (index, name) in captures {
            if mandatory & (1 << index) == 0 {
                return fail(
                    name,
                    "capture is not guaranteed to participate in every match",
                );
            }
            let capture =
                json!({"kind":"matchget","input":{"kind":"variable","name":matched},"index":index});
            let value = json!({"kind":"unwrap","value":capture});
            self.bind_local(name, &mut scope, &mut body, (Ty::Text, value), false)?;
        }
        body.extend(self.statements(children(block), &mut scope, depth + 1, true)?);
        Ok(
            json!({"kind":"forof","name":matched,"mutable":false,"input":{
            "kind":"regexpcall","op":"matchall","args":[input,re]
        },"body":body}),
        )
    }

    fn declare(
        &mut self,
        statement: Node<'_>,
        locals: &mut Symbols,
        body: &mut Vec<Value>,
    ) -> Result<()> {
        let mutable = match text(field(statement, "kind")?, self.source)? {
            "const" => false,
            "let" => true,
            _ => return fail(statement, "expected scalar const or numeric let counter"),
        };
        let item = single_child(statement)?;
        if item.kind() != "variable_declarator" {
            return fail(item, "unsupported local scalar declaration");
        }
        let pattern = field(item, "name")?;
        let initializer = field(item, "value")?;
        let annotated = item
            .child_by_field_name("type")
            .map(|declared| annotation(declared, self.source, self.aliases))
            .transpose()?;
        let (ty, value) = if let Some(ty) = annotated {
            self.contextual(initializer, locals, ty)?
        } else {
            self.expression(initializer, locals)?
        };
        if ty == Ty::Never {
            return fail(
                initializer,
                "failure callback calls must directly terminate a branch",
            );
        }
        if matches!(ty, Ty::Map(_)) && value["kind"] != "mapliteral" {
            return fail(
                initializer,
                "native Map locals must be fresh owned maps, not aliases",
            );
        }
        if let Some(annotated) = annotated
            && annotated != ty
            && (annotated, ty) != (Ty::Bytes, Ty::OwnedBytes)
        {
            return fail(
                item,
                if mutable {
                    "local counter annotation does not match its initializer"
                } else {
                    "local const annotation does not match its initializer"
                },
            );
        }
        if mutable && (!matches!(ty, Ty::Number | Ty::Text) || pattern.kind() != "identifier") {
            return fail(
                item,
                "only simple numeric counters or text accumulators can be mutable",
            );
        }
        if pattern.kind() == "array_pattern" {
            if ty != Ty::Bytes || initializer.kind() != "identifier" {
                return fail(item, "byte destructuring requires a Uint8Array binding");
            }
            for (index, name) in byte_binding_pattern(pattern)?.into_iter().enumerate() {
                let index = literal(Ty::Number, index.to_string()).1;
                let read = json!({"kind": "byteat", "input": value, "index": index});
                self.bind_local(name, locals, body, (Ty::OptionalNumber, read), false)?;
            }
        } else {
            self.bind_local(pattern, locals, body, (ty, value), mutable)?;
        }
        Ok(())
    }

    fn bind_local(
        &mut self,
        node: Node<'_>,
        locals: &mut Symbols,
        body: &mut Vec<Value>,
        (ty, value): (Ty, Value),
        mutable: bool,
    ) -> Result<()> {
        let name = identifier(node, self.source)?;
        if matches!(name, "Math" | "undefined")
            || expressions::is_uri_intrinsic(name)
            || self.globals.contains_key(name)
            || locals.contains_key(name)
        {
            return fail(
                node,
                "shadowing bindings with local declarations is not supported",
            );
        }
        let ir_name = if self.expression_depth == 0 {
            format!("{INTERNAL}local_{}", self.locals)
        } else {
            format!(
                "{INTERNAL}closure_{}_local_{}",
                self.expression_depth, self.locals
            )
        };
        self.locals += 1;
        if mutable {
            self.counters.insert(ir_name.clone());
        }
        body.push(json!({"kind": "let", "name": ir_name, "type": ty.name(), "mutable": mutable, "value": value}));
        insert(
            locals,
            name,
            Symbol {
                ir_name,
                shape: Shape::Value(Some(ty)),
            },
            node,
        )
    }
}
fn mark_mutable_maps(statements: &mut [Value], mutated: &BTreeSet<String>) {
    for statement in statements {
        if statement["kind"] == "let"
            && statement["name"]
                .as_str()
                .is_some_and(|name| mutated.contains(name))
        {
            statement["mutable"] = json!(true);
        }
        for key in ["body", "yes", "no"] {
            if let Some(nested) = statement.get_mut(key).and_then(Value::as_array_mut) {
                mark_mutable_maps(nested, mutated);
            }
        }
        if let Some(nested) = statement
            .get_mut("catch")
            .and_then(|catch| catch.get_mut("body"))
            .and_then(Value::as_array_mut)
        {
            mark_mutable_maps(nested, mutated);
        }
    }
}

fn capture_binding_pattern(pattern: Node<'_>) -> Result<Vec<(usize, Node<'_>)>> {
    let mut cursor = pattern.walk();
    let mut result = Vec::new();
    let mut index = 0;
    let mut occupied = false;
    for child in pattern.children(&mut cursor) {
        match child.kind() {
            "[" | "]" | "comment" => {}
            "," => {
                index += 1;
                occupied = false;
            }
            "identifier" if !occupied && index < u32::BITS as usize => {
                result.push((index, child));
                occupied = true;
            }
            _ => {
                return fail(
                    child,
                    "matchAll requires simple capture bindings in the first 32 slots",
                );
            }
        }
    }
    if result.is_empty() {
        return fail(pattern, "matchAll requires at least one named capture");
    }
    Ok(result)
}

fn byte_binding_pattern(pattern: Node<'_>) -> Result<Vec<Node<'_>>> {
    let mut cursor = pattern.walk();
    let mut result = Vec::new();
    let mut expect_binding = true;
    for child in pattern.children(&mut cursor) {
        match child.kind() {
            "[" | "]" | "comment" => {}
            "identifier" if expect_binding => {
                result.push(child);
                expect_binding = false;
            }
            "," if !expect_binding => expect_binding = true,
            _ => {
                return fail(
                    child,
                    "byte destructuring requires consecutive simple bindings",
                );
            }
        }
    }
    if result.is_empty() || result.len() > 32 {
        return fail(pattern, "byte destructuring requires 1 to 32 bindings");
    }
    Ok(result)
}

fn parse_declaration<'a>(
    node: Node<'a>,
    source: &str,
    aliases: &Aliases<'_>,
    public: bool,
    output: &mut Vec<Declaration<'a>>,
) -> Result<()> {
    match node.kind() {
        "function_declaration" => {
            let name = identifier(field(node, "name")?, source)?.to_owned();
            output.push(function_declaration(node, source, aliases, name, public)?);
        }
        "lexical_declaration" if text(field(node, "kind")?, source)? == "const" => {
            for item in children(node) {
                if item.kind() != "variable_declarator" {
                    return fail(item, "unsupported const declaration");
                }
                let name = identifier(field(item, "name")?, source)?.to_owned();
                let value = field(item, "value")?;
                if value.kind() == "arrow_function" {
                    if item.child_by_field_name("type").is_some() {
                        return fail(
                            item,
                            "use an explicit return annotation on the scalar arrow",
                        );
                    }
                    output.push(function_declaration(value, source, aliases, name, public)?);
                } else {
                    let ty = item
                        .child_by_field_name("type")
                        .map(|declared| annotation(declared, source, aliases))
                        .transpose()?;
                    output.push(Declaration {
                        name,
                        public,
                        shape: if value.kind() == "new_expression" {
                            if public || ty.is_some() {
                                return fail(
                                    value,
                                    "decoder bindings must be private and inferred",
                                );
                            }
                            Shape::Decoder(decoders::parse(value, source)?)
                        } else if value.kind() == "regex" {
                            if public || ty.is_some() {
                                return fail(
                                    value,
                                    "regular expression bindings must be private and inferred",
                                );
                            }
                            Shape::RegexTest(regex::private_test_literal(value, source)?)
                        } else {
                            Shape::Value(ty)
                        },
                        node: item,
                    });
                }
            }
        }
        _ => {
            return fail(
                node,
                "only explicit scalar const and function declarations are supported at module scope",
            );
        }
    }
    Ok(())
}

fn function_declaration<'a>(
    node: Node<'a>,
    source: &str,
    aliases: &Aliases<'_>,
    name: String,
    public: bool,
) -> Result<Declaration<'a>> {
    if has_token(node, "async") || node.child_by_field_name("type_parameters").is_some() {
        return fail(
            node,
            "async and generic functions are outside the native scalar boundary",
        );
    }
    let result = ReturnType::parse(field(node, "return_type")?, source, aliases)?;
    if matches!(result.ty, Ty::Bytes | Ty::DataView) {
        return fail(
            node,
            "returning byte views needs explicit ownership semantics",
        );
    }
    let parameters = children(field(node, "parameters")?);
    let params = parameters
        .iter()
        .enumerate()
        .map(|(index, &parameter)| {
            if parameter.kind() != "required_parameter"
                || parameter.child_by_field_name("decorator").is_some()
            {
                return fail(
                    parameter,
                    "only required named scalar parameters are supported",
                );
            }
            let binding = parameter
                .child_by_field_name("pattern")
                .or_else(|| parameter.child_by_field_name("name"))
                .ok_or_else(|| located(parameter, "missing required scalar parameter name"))?;
            let annotated = parameter.child_by_field_name("type");
            if let Some(default) = parameter.child_by_field_name("value") {
                if index + 1 != parameters.len() {
                    return fail(
                        parameter,
                        "defaulted options must be the final scalar parameter",
                    );
                }
                let expected: Vec<_> = [Some(binding), annotated, Some(default)]
                    .into_iter()
                    .flatten()
                    .collect();
                if children(parameter) != expected {
                    return fail(parameter, "unsupported scalar parameter modifier");
                }
                if binding.kind() == "identifier" {
                    if let Some(annotated) = annotated
                        && annotation(annotated, source, aliases)? != Ty::Boolean
                    {
                        return fail(
                            annotated,
                            "a positional boolean default requires boolean type",
                        );
                    }
                    let value = match default.kind() {
                        "true" => true,
                        "false" => false,
                        _ => return fail(default, "expected a literal boolean positional default"),
                    };
                    return Ok(Parameter {
                        name: identifier(binding, source)?.to_owned(),
                        ty: Ty::Boolean,
                        callback: None,
                        default: Some(BooleanDefault::Positional(value)),
                    });
                }
                return defaulted_boolean_parameter(
                    binding,
                    field(parameter, "type")?,
                    default,
                    source,
                    aliases,
                );
            }
            let annotated = field(parameter, "type")?;
            if children(parameter) != [binding, annotated] {
                return fail(parameter, "unsupported scalar parameter modifier");
            }
            let type_node = aliases.expand(single_child(annotated)?, source)?;
            let callback = (type_node.kind() == "function_type")
                .then(|| failure_signature(type_node, source, aliases))
                .transpose()?;
            let ty = if callback.is_some() {
                Ty::Never
            } else {
                annotation(annotated, source, aliases)?
            };
            if matches!(ty, Ty::Map(_)) {
                return fail(
                    annotated,
                    "native Map parameters require shared identity support",
                );
            }
            Ok(Parameter {
                name: identifier(binding, source)?.to_owned(),
                ty,
                callback,
                default: None,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(Declaration {
        name,
        public,
        shape: Shape::Function { params, result },
        node,
    })
}

fn failure_signature(node: Node<'_>, source: &str, aliases: &Aliases<'_>) -> Result<Vec<Ty>> {
    let result = aliases.expand(field(node, "return_type")?, source)?;
    let parameters = field(node, "parameters")?;
    if node.child_by_field_name("type_parameters").is_some()
        || children(node) != [parameters, field(node, "return_type")?]
        || result.kind() != "predefined_type"
        || text(result, source)? != "never"
    {
        return fail(
            node,
            "native failure callback signatures must be nongeneric and return never",
        );
    }
    let params = children(parameters);
    if params.len() > 4 {
        return fail(
            parameters,
            "native failure callbacks accept at most four scalar arguments",
        );
    }
    let mut names = BTreeSet::new();
    params
        .into_iter()
        .map(|param| {
            let binding = field(param, "pattern")?;
            let annotated = field(param, "type")?;
            if param.kind() != "required_parameter" || children(param) != [binding, annotated] {
                return fail(
                    param,
                    "failure callback arguments must be required typed names",
                );
            }
            let name = identifier(binding, source)?;
            if name == "this" || !names.insert(name) {
                return fail(
                    binding,
                    "failure callback arguments must be distinct non-receiver names",
                );
            }
            let ty = annotation(annotated, source, aliases)?;
            if !matches!(ty, Ty::Number | Ty::Boolean | Ty::Text) {
                return fail(
                    annotated,
                    "failure callback arguments require scalar text, number or boolean types",
                );
            }
            Ok(ty)
        })
        .collect()
}

fn defaulted_boolean_parameter(
    binding: Node<'_>,
    annotated: Node<'_>,
    default: Node<'_>,
    source: &str,
    aliases: &Aliases<'_>,
) -> Result<Parameter> {
    let context = "expected one optional boolean property and an empty object default";
    let object_type = aliases.expand(single_child(annotated)?, source)?;
    if binding.kind() != "object_pattern"
        || object_type.kind() != "object_type"
        || default.kind() != "object"
        || !children(default).is_empty()
    {
        return fail(binding, context);
    }
    let bindings = children(binding);
    let properties = children(object_type);
    let ([assignment], [property]) = (bindings.as_slice(), properties.as_slice()) else {
        return fail(binding, context);
    };
    let (assignment, property) = (*assignment, *property);
    if assignment.kind() != "object_assignment_pattern" || property.kind() != "property_signature" {
        return fail(binding, context);
    }
    let key = field(assignment, "left")?;
    let name = checked_name(key, source, "shorthand_property_identifier_pattern")?;
    let property_name = field(property, "name")?;
    let property_type = field(property, "type")?;
    if checked_name(property_name, source, "property_identifier")? != name
        || !has_token(property, "?")
        || children(property) != [property_name, property_type]
        || annotation(property_type, source, aliases)? != Ty::Boolean
    {
        return fail(property, context);
    }
    let value = field(assignment, "right")?;
    let default = match value.kind() {
        "true" => true,
        "false" => false,
        _ => return fail(value, "expected a literal boolean property default"),
    };
    Ok(Parameter {
        name: name.to_owned(),
        ty: Ty::Boolean,
        callback: None,
        default: Some(BooleanDefault::ObjectProperty(default)),
    })
}

fn register_type_declaration(node: Node<'_>, source: &str, bindings: &mut Symbols) -> Result<()> {
    let name = field(node, "name")?;
    let spelling = checked_name(name, source, "type_identifier")?;
    if matches!(spelling, "Uint8Array" | "DataView") {
        return fail(name, "type declaration shadows a native scalar type");
    }
    // Keep a marker for value and collision checks; these declarations have no runtime.
    insert(
        bindings,
        spelling,
        Symbol {
            ir_name: spelling.to_owned(),
            shape: Shape::TypeOnly,
        },
        name,
    )
}

fn register_type_import(binding: Node<'_>, local: &str, imported: &mut Symbols) -> Result<()> {
    if matches!(local, "Uint8Array" | "DataView") {
        return fail(binding, "type-only import shadows a native scalar type");
    }
    insert(
        imported,
        local,
        Symbol {
            ir_name: local.to_owned(),
            shape: Shape::TypeOnly,
        },
        binding,
    )
}

fn import_names<'tree, 's>(
    spec: Node<'tree>,
    source: &'s str,
) -> Result<(&'s str, &'s str, Node<'tree>)> {
    if spec.kind() != "import_specifier" {
        return fail(spec, "expected a named import binding");
    }
    let original = field(spec, "name")?;
    let alias = spec.child_by_field_name("alias").unwrap_or(original);
    Ok((
        identifier(original, source)?,
        identifier(alias, source)?,
        alias,
    ))
}

struct TypeBinding<'tree, 's> {
    original: Option<&'s str>,
    local: &'s str,
    node: Node<'tree>,
}

fn type_import_bindings<'tree, 's>(
    clause: Node<'tree>,
    source: &'s str,
) -> Result<Vec<TypeBinding<'tree, 's>>> {
    let binding = single_child(clause)?;
    let one = |node| {
        Ok(vec![TypeBinding {
            original: None,
            local: identifier(node, source)?,
            node,
        }])
    };
    match binding.kind() {
        "identifier" => one(binding),
        "namespace_import" => one(single_child(binding)?),
        "named_imports" => children(binding)
            .into_iter()
            .map(|spec| {
                if spec.kind() != "import_specifier" || has_token(spec, "type") {
                    return fail(
                        spec,
                        "expected a named binding without a redundant type modifier",
                    );
                }
                let (original, local, node) = import_names(spec, source)?;
                Ok(TypeBinding {
                    original: Some(original),
                    local,
                    node,
                })
            })
            .collect(),
        _ => fail(
            binding,
            "expected a default, named or namespace type-only import",
        ),
    }
}

fn children_of_import(node: Node<'_>) -> Result<Vec<Node<'_>>> {
    let group = single_child(node)?;
    if group.kind() != "named_imports" {
        return fail(group, "only named imports are supported");
    }
    let bindings = children(group);
    if bindings.is_empty() {
        return fail(
            group,
            "empty imports are outside the scalar compiler boundary",
        );
    }
    Ok(bindings)
}

fn constant(
    node: Node<'_>,
    source: &str,
    scope: &Symbols,
    values: &BTreeMap<String, Constant>,
    depth: usize,
) -> Result<Constant> {
    if depth >= 96 {
        return fail(node, "native scalar constant nesting limit exceeded");
    }
    let visit = |child| constant(child, source, scope, values, depth + 1);
    let numeric = |child| -> Result<f64> {
        let Constant::Primitive(Ty::Number, value) = visit(child)? else {
            return fail(child, "module arithmetic requires numeric operands");
        };
        value
            .parse()
            .map_err(|_| located(child, "invalid checked numeric value"))
    };
    let value = match node.kind() {
        "number" => return Ok(Constant::Primitive(Ty::Number, number(node, source)?)),
        "true" | "false" => {
            return Ok(Constant::Primitive(
                Ty::Boolean,
                text(node, source)?.to_owned(),
            ));
        }
        "string" => return Ok(Constant::Text(string_units(node, source)?)),
        "parenthesized_expression" => return visit(single_child(node)?),
        "identifier" => {
            let name = identifier(node, source)?;
            return scope
                .get(name)
                .and_then(|symbol| values.get(&symbol.ir_name))
                .cloned()
                .ok_or_else(|| {
                    located(
                        node,
                        &format!("module constant binding is not initialized: {name}"),
                    )
                });
        }
        "unary_expression" => {
            let operand = field(node, "argument")?;
            match text(field(node, "operator")?, source)? {
                "-" => -numeric(operand)?,
                "+" => numeric(operand)?,
                _ => return fail(node, "unsupported module arithmetic operator"),
            }
        }
        "binary_expression" => {
            let lhs = numeric(field(node, "left")?)?;
            let rhs = numeric(field(node, "right")?)?;
            match text(field(node, "operator")?, source)? {
                "+" => lhs + rhs,
                "-" => lhs - rhs,
                "*" => lhs * rhs,
                "/" => lhs / rhs,
                "%" => lhs % rhs,
                _ => return fail(node, "unsupported module arithmetic operator"),
            }
        }
        _ => {
            return fail(
                node,
                "module constants require initialized scalar values and pure arithmetic",
            );
        }
    };
    if !value.is_finite() {
        return fail(node, "module constant arithmetic must remain finite");
    }
    Ok(Constant::Primitive(Ty::Number, format!("{value:e}")))
}

fn number(node: Node<'_>, source: &str) -> Result<String> {
    let spelling = text(node, source)?;
    let radix = match spelling.as_bytes().get(..2) {
        Some(b"0x" | b"0X") => Some(16),
        Some(b"0o" | b"0O") => Some(8),
        Some(b"0b" | b"0B") => Some(2),
        _ => None,
    };
    if let Some(radix) = radix {
        let digits = &spelling[2..];
        if digits.starts_with('_') || digits.ends_with('_') || digits.contains("__") {
            return fail(node, "invalid numeric separator");
        }
        let value = u64::from_str_radix(&digits.replace('_', ""), radix)
            .map_err(|_| located(node, "invalid or excessive radix literal"))?;
        if value > (1 << 53) {
            return fail(node, "radix literal exceeds the exact integer range");
        }
        return Ok(format!("{:e}", value as f64));
    }
    let raw = spelling.replace('_', "");
    let integer = raw.split(['.', 'e', 'E']).next().unwrap_or_default();
    if integer.len() > 1 && integer.starts_with('0') {
        return fail(
            node,
            "legacy leading-zero numeric syntax is not valid in ESM",
        );
    }
    let value: f64 = raw
        .parse()
        .map_err(|_| located(node, "only decimal numeric literals are supported"))?;
    if !value.is_finite() {
        return fail(node, "numeric literal must be finite");
    }
    Ok(format!("{value:e}"))
}

fn literal(ty: Ty, value: String) -> (Ty, Value) {
    (
        ty,
        json!({"kind": "literal", "type": ty.name(), "value": value}),
    )
}

fn insert(symbols: &mut Symbols, name: &str, symbol: Symbol, node: Node<'_>) -> Result<()> {
    if symbols.insert(name.to_owned(), symbol).is_some() {
        return fail(node, &format!("duplicate scalar binding: {name}"));
    }
    Ok(())
}

fn annotation(node: Node<'_>, source: &str, aliases: &Aliases<'_>) -> Result<Ty> {
    let inner = aliases.expand(single_child(node)?, source)?;
    if inner.kind() == "generic_type"
        && text(field(inner, "name")?, source)? == "Map"
        && !aliases.defines("Map")
    {
        return collections::map_value(field(inner, "type_arguments")?, source, aliases)
            .map(Ty::Map);
    }
    if let Some(id) = aliases.records.resolve(inner, source, aliases)? {
        return Ok(Ty::Record(id));
    }
    if let Some(ty) = primitive_type(inner, source)? {
        return Ok(ty);
    }
    if let Some(ty) = optional_annotation(inner, source, aliases)? {
        return Ok(ty);
    }
    match (inner.kind(), text(inner, source)?) {
        ("array_type", _)
            if text(aliases.expand(single_child(inner)?, source)?, source)? == "string" =>
        {
            Ok(Ty::TextArray)
        }
        ("type_identifier", "Uint8Array") => Ok(Ty::Bytes),
        ("type_identifier", "DataView") => Ok(Ty::DataView),
        _ => fail(
            node,
            "expected an explicit number, boolean, string, string[], Uint8Array or DataView annotation",
        ),
    }
}

fn primitive_type(node: Node<'_>, source: &str) -> Result<Option<Ty>> {
    Ok(match (node.kind(), text(node, source)?) {
        ("predefined_type", "number") => Some(Ty::Number),
        ("predefined_type", "boolean") => Some(Ty::Boolean),
        ("predefined_type", "string") => Some(Ty::Text),
        _ => None,
    })
}

fn optional_annotation(inner: Node<'_>, source: &str, aliases: &Aliases<'_>) -> Result<Option<Ty>> {
    if inner.kind() != "union_type" {
        return Ok(None);
    }
    let [left, right] = children(inner)
        .try_into()
        .map_err(|_| located(inner, "expected two union arms"))?;
    let left = aliases.expand(left, source)?;
    let right = aliases.expand(right, source)?;
    let absence = |node: Node<'_>| {
        node.kind() == "literal_type" && text(node, source).is_ok_and(|word| word == "undefined")
    };
    let arm = match (absence(left), absence(right)) {
        (true, false) => right,
        (false, true) => left,
        _ => return Ok(None),
    };
    if let Some(primitive) = primitive_type(arm, source)? {
        return Ok(primitive.optional());
    }
    Ok(aliases
        .records
        .resolve(arm, source, aliases)?
        .map(Ty::OptionalRecord))
}

fn identifier<'a>(node: Node<'_>, source: &'a str) -> Result<&'a str> {
    checked_name(node, source, "identifier")
}

fn checked_name<'a>(node: Node<'_>, source: &'a str, kind: &str) -> Result<&'a str> {
    let name = text(node, source)?;
    if node.kind() != kind
        || name.starts_with(INTERNAL)
        || name.len() > 128
        || !name.bytes().enumerate().all(|(index, character)| {
            character == b'_'
                || character.is_ascii_alphabetic()
                || (index > 0 && character.is_ascii_digit())
        })
    {
        return fail(node, "unsupported identifier spelling");
    }
    Ok(name)
}

fn text_literal(units: &[u16]) -> Value {
    json!({"kind": "textliteral", "units": units})
}

fn string_units(node: Node<'_>, source: &str) -> Result<Vec<u16>> {
    let raw = text(node, source)?;
    let body = raw
        .get(1..raw.len().saturating_sub(1))
        .ok_or_else(|| located(node, "malformed string literal"))?;
    let mut chars = body.chars();
    let mut units = Vec::new();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if chars.next() != Some('u') {
                return fail(
                    node,
                    "only fixed-width Unicode string escapes are supported",
                );
            }
            let mut unit = 0u16;
            for _ in 0..4 {
                let digit = chars
                    .next()
                    .and_then(|value| value.to_digit(16))
                    .ok_or_else(|| located(node, "expected four hex digits in Unicode escape"))?;
                unit = (unit << 4) | digit as u16;
            }
            units.push(unit);
        } else {
            units.extend_from_slice(c.encode_utf16(&mut [0; 2]));
        }
    }
    Ok(units)
}

fn string_literal<'a>(node: Node<'_>, source: &'a str) -> Result<&'a str> {
    let raw = text(node, source)?;
    if node.kind() != "string" || raw.contains('\\') {
        return fail(node, "expected an unescaped static module specifier");
    }
    raw.get(1..raw.len().saturating_sub(1))
        .ok_or_else(|| located(node, "malformed string literal"))
}

fn located(node: Node<'_>, error: &str) -> String {
    let point = node.start_position();
    format!("{}:{}: {error}", point.row + 1, point.column + 1)
}

fn fail<T>(node: Node<'_>, error: &str) -> Result<T> {
    Err(located(node, error))
}

fn text<'a>(node: Node<'_>, source: &'a str) -> Result<&'a str> {
    node.utf8_text(source.as_bytes())
        .map_err(|error| error.to_string())
}

fn field<'a>(node: Node<'a>, name: &str) -> Result<Node<'a>> {
    node.child_by_field_name(name)
        .ok_or_else(|| located(node, &format!("missing supported {name} syntax")))
}

fn children(node: Node<'_>) -> Vec<Node<'_>> {
    let mut cursor = node.walk();
    node.named_children(&mut cursor)
        .filter(|child| child.kind() != "comment")
        .collect()
}

fn single_child(node: Node<'_>) -> Result<Node<'_>> {
    let children = children(node);
    if let [only] = children.as_slice() {
        Ok(*only)
    } else {
        fail(node, "expected a single supported syntax item")
    }
}

fn has_token(node: Node<'_>, token: &str) -> bool {
    let mut cursor = node.walk();
    node.children(&mut cursor)
        .any(|child| child.kind() == token)
}
