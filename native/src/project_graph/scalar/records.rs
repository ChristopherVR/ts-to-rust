use super::{
    Aliases, Result, Ty, checked_name, children, fail, field, has_token, located, presence,
    primitive_type, read, single_child, string_units, text,
};
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use tree_sitter::{Node, Parser};

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(super) struct Id {
    module: usize,
    offset: usize,
}

impl Id {
    fn new(module: usize, shape: Node<'_>) -> Self {
        Self {
            module,
            offset: shape.start_byte(),
        }
    }

    pub(super) fn name(self) -> String {
        format!("TsnRecord{}At{}", self.module, self.offset)
    }

    pub(super) fn ty(self) -> String {
        format!("record<{}>", self.name())
    }
}

#[derive(Clone)]
pub(super) struct Shape(Vec<(String, Ty)>);

impl Shape {
    pub(super) fn ir(&self, id: Id) -> Value {
        let fields: Vec<_> = self
            .0
            .iter()
            .map(|(name, ty)| json!({"name":name,"type":ty.name()}))
            .collect();
        json!({"name":id.name(),"fields":fields})
    }

    pub(super) fn property(&self, name: &str) -> Option<Ty> {
        self.0
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, ty)| *ty)
    }

    pub(super) fn literal<'a>(
        &self,
        node: Node<'a>,
        id: Id,
        source: &str,
        prop_value: impl Fn(Node<'a>, Option<&str>) -> Result<(Ty, Value)>,
    ) -> Result<Value> {
        let props = children(node);
        if props.len() > self.0.len() {
            return fail(
                node,
                "native record literal must provide every declared field once, with no extras",
            );
        }
        let properties = props
            .into_iter()
            .map(|prop| -> Result<_> {
                let (name, value, shorthand) = match prop.kind() {
                    "shorthand_property_identifier" => (prop, prop, true),
                    "pair" => (field(prop, "key")?, field(prop, "value")?, false),
                    _ => {
                        return fail(
                            prop,
                            "record literal properties must be direct names or shorthand",
                        );
                    }
                };
                let kind = if shorthand {
                    "shorthand_property_identifier"
                } else {
                    "property_identifier"
                };
                Ok((prop, checked_name(name, source, kind)?, value, shorthand))
            })
            .collect::<Result<Vec<_>>>()?;
        let mut properties = properties.into_iter().peekable();
        let mut fields = Vec::with_capacity(self.0.len());
        for (field_name, field_ty) in &self.0 {
            let defined = field_ty.optional_input();
            if !properties
                .peek()
                .is_some_and(|(_, name, _, _)| name == field_name)
            {
                if defined.is_some() {
                    fields.push(presence::missing(*field_ty));
                    continue;
                }
                return fail(
                    node,
                    "native record literal must provide required fields in declaration order",
                );
            }
            let (prop, name, value, shorthand) = properties
                .next()
                .ok_or_else(|| located(node, "expected the checked record field"))?;
            let (actual, value) = prop_value(value, shorthand.then_some(name))?;
            if actual != defined.unwrap_or(*field_ty) {
                return fail(
                    prop,
                    "native record literal property type differs from its declaration; present fields need a defined value",
                );
            }
            fields.push(if defined.is_some() {
                json!({"kind":"some","value":value})
            } else {
                value
            });
        }
        if let Some((prop, _, _, _)) = properties.next() {
            return fail(
                prop,
                "native record literal properties must follow their declaration order",
            );
        }
        Ok(json!({"kind":"recordliteral","type":id.ty(),"fields":fields}))
    }
}

#[derive(Clone)]
struct RawField {
    name: String,
    ty: Result<Ty>,
    optional: bool,
}

#[derive(Clone)]
struct RawShape(Vec<RawField>);

impl RawShape {
    fn parse(body: Node<'_>, source: &str, aliases: &Aliases<'_>) -> Result<Self> {
        let members = children(body);
        if members.len() > 32 {
            return fail(body, "native record field limit exceeded");
        }
        let mut seen = BTreeSet::new();
        let mut fields = Vec::with_capacity(members.len());
        for item in members {
            if item.kind() != "property_signature" {
                return fail(item, "native records need named scalar properties");
            }
            let name = field(item, "name")?;
            let annotated = field(item, "type")?;
            if children(item) != [name, annotated] {
                return fail(item, "native records need direct named properties");
            }
            let key = checked_name(name, source, "property_identifier")?;
            if !seen.insert(key) || key == "__proto__" {
                return fail(name, "native record has a duplicate or prototype property");
            }
            let ty = (|| {
                let scalar = aliases.expand(single_child(annotated)?, source)?;
                primitive_type(scalar, source)?.ok_or_else(|| {
                    located(
                        scalar,
                        "native record fields must be string, number or boolean",
                    )
                })
            })();
            fields.push(RawField {
                name: key.to_owned(),
                ty,
                optional: has_token(item, "?"),
            });
        }
        Ok(Self(fields))
    }

    fn finish(self, node: Node<'_>) -> Result<Shape> {
        self.0
            .into_iter()
            .map(|field| {
                let ty = field.ty?;
                let ty = if field.optional {
                    ty.optional()
                        .ok_or_else(|| located(node, "unsupported optional record field"))?
                } else {
                    ty
                };
                Ok((field.name, ty))
            })
            .collect::<Result<Vec<_>>>()
            .map(Shape)
    }

    fn pick(mut self, mut keys: BTreeSet<String>, node: Node<'_>) -> Result<Self> {
        self.0.retain(|field| keys.remove(&field.name));
        if let Some(key) = keys.first() {
            return fail(
                node,
                &format!("native Pick refers to an unknown record field: {key}"),
            );
        }
        Ok(self)
    }

    fn required(mut self) -> Self {
        for field in &mut self.0 {
            field.optional = false;
        }
        self
    }

    fn intersect(mut self, other: Self, node: Node<'_>) -> Result<Self> {
        if self.0.len() + other.0.len() > 32 {
            return fail(node, "native record intersection field limit exceeded");
        }
        for field in other.0 {
            if self.0.iter().any(|earlier| earlier.name == field.name) {
                return fail(
                    node,
                    "native record intersections require disjoint known fields",
                );
            }
            self.0.push(field);
        }
        Ok(self)
    }
}

fn pick_keys(root: Node<'_>, source: &str, aliases: &Aliases<'_>) -> Result<BTreeSet<String>> {
    let mut pending = vec![root];
    let mut seen = 0;
    let mut keys = BTreeSet::new();
    while let Some(arm) = pending.pop() {
        seen += 1;
        if seen > 64 {
            return fail(root, "native Pick literal key limit exceeded");
        }
        let arm = aliases.expand(arm, source)?;
        if arm.kind() == "union_type" {
            pending.extend(children(arm));
            continue;
        }
        if arm.kind() != "literal_type" {
            return fail(arm, "native Pick needs string literal keys");
        }
        let key = single_child(arm)?;
        if key.kind() != "string" {
            return fail(arm, "native Pick needs string literal keys");
        }
        let key = String::from_utf16(&string_units(key, source)?)
            .map_err(|_| located(arm, "native Pick needs ordinary record field names"))?;
        keys.insert(key);
    }
    Ok(keys)
}

fn interface_body(interface: Node<'_>) -> Result<Node<'_>> {
    let body = field(interface, "body")?;
    if children(interface) != [field(interface, "name")?, body] {
        return fail(
            interface,
            "native record interfaces cannot use generics or extends",
        );
    }
    Ok(body)
}

#[derive(Clone)]
struct Imported {
    id: Id,
    exported: String,
    path: PathBuf,
}

impl Imported {
    fn read(&self, use_at: Node<'_>) -> Result<RawShape> {
        if !self
            .path
            .extension()
            .is_some_and(|ext| ext == "ts" || ext == "mts" || ext == "cts")
        {
            return fail(
                use_at,
                "native record import must resolve to a TypeScript module",
            );
        }
        let source = read(&self.path, 1024 * 1024)?;
        let mut parser = Parser::new();
        parser
            .set_language(&tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into())
            .map_err(|error| error.to_string())?;
        let tree = parser
            .parse(&source, None)
            .ok_or_else(|| located(use_at, "native parser did not return an imported type tree"))?;
        let top = tree.root_node();
        if top.has_error() {
            return fail(use_at, "invalid or unsupported imported TypeScript syntax");
        }
        let mut declarations = Vec::new();
        for item in children(top) {
            let exported = item.kind() == "export_statement" && !has_token(item, "default");
            let decl = if item.kind() == "export_statement" {
                item.child_by_field_name("declaration")
            } else {
                Some(item)
            };
            let Some(decl) = decl else {
                continue;
            };
            let Some(name) = decl.child_by_field_name("name") else {
                continue;
            };
            if text(name, &source)? == self.exported {
                declarations.push((decl, exported));
            }
        }
        let [(decl, true)] = declarations.as_slice() else {
            return fail(
                use_at,
                "native record import needs exactly one directly exported declaration",
            );
        };
        let aliases = Aliases::collect(top, &source, 0)?;
        let body = match decl.kind() {
            "interface_declaration" => interface_body(*decl)?,
            "type_alias_declaration" if decl.child_by_field_name("type_parameters").is_none() => {
                let body = aliases.expand(field(*decl, "value")?, &source)?;
                if body.kind() != "object_type" {
                    return fail(
                        use_at,
                        "native imported type alias must directly describe a plain object",
                    );
                }
                body
            }
            _ => {
                return fail(
                    use_at,
                    "native record import needs a named interface or object type alias",
                );
            }
        };
        RawShape::parse(body, &source, &aliases)
    }
}

pub(super) struct Records<'tree> {
    module: usize,
    interfaces: BTreeMap<String, Vec<Node<'tree>>>,
    imports: BTreeMap<String, Imported>,
    imports_reserved: BTreeSet<String>,
    imported_shapes: RefCell<BTreeMap<Id, RawShape>>,
    used: RefCell<BTreeMap<Id, Shape>>,
}

impl<'tree> Records<'tree> {
    pub(super) fn collect(module: usize, tree: Node<'tree>, source: &str) -> Result<Self> {
        let mut interfaces: BTreeMap<String, Vec<Node<'_>>> = BTreeMap::new();
        for item in children(tree) {
            let declaration = if item.kind() == "export_statement" {
                item.child_by_field_name("declaration")
            } else {
                Some(item)
            };
            if let Some(item) = declaration.filter(|item| item.kind() == "interface_declaration") {
                let name = text(field(item, "name")?, source)?;
                interfaces.entry(name.to_owned()).or_default().push(item);
            }
        }
        Ok(Self {
            module,
            interfaces,
            imports: BTreeMap::new(),
            imports_reserved: BTreeSet::new(),
            imported_shapes: RefCell::new(BTreeMap::new()),
            used: RefCell::new(BTreeMap::new()),
        })
    }

    pub(super) fn defines(&self, name: &str) -> bool {
        self.interfaces.contains_key(name) || self.imports_reserved.contains(name)
    }

    pub(super) fn reserve_import(&mut self, local: &str) {
        self.imports_reserved.insert(local.to_owned());
    }

    pub(super) fn import(&mut self, local: &str, original: &str, node: Node<'_>, path: &Path) {
        self.reserve_import(local);
        self.imports.insert(
            local.to_owned(),
            Imported {
                id: Id::new(self.module, node),
                exported: original.to_owned(),
                path: path.to_path_buf(),
            },
        );
    }

    pub(super) fn resolve(
        &self,
        node: Node<'_>,
        source: &str,
        aliases: &Aliases<'_>,
    ) -> Result<Option<Id>> {
        let Some((id, raw)) = self.raw(node, source, aliases, 0)? else {
            return Ok(None);
        };
        if !self.used.borrow().contains_key(&id) {
            let shape = raw.finish(node)?;
            self.used.borrow_mut().insert(id, shape);
        }
        Ok(Some(id))
    }

    fn raw(
        &self,
        node: Node<'_>,
        source: &str,
        aliases: &Aliases<'_>,
        depth: usize,
    ) -> Result<Option<(Id, RawShape)>> {
        if depth >= 32 {
            return fail(node, "native mapped record nesting limit exceeded");
        }
        let node = aliases.expand(node, source)?;
        let id = Id::new(self.module, node);
        let operand = |input| {
            self.raw(input, source, aliases, depth + 1)?
                .map(|(_, fields)| fields)
                .ok_or_else(|| located(input, "native mapped type needs a known record shape"))
        };
        let raw = match node.kind() {
            "object_type" => RawShape::parse(node, source, aliases)?,
            "type_identifier" => {
                let name = text(node, source)?;
                if let Some(import) = self.imports.get(name) {
                    let cached = self.imported_shapes.borrow().get(&import.id).cloned();
                    let raw = if let Some(raw) = cached {
                        raw
                    } else {
                        let raw = import.read(node)?;
                        self.imported_shapes
                            .borrow_mut()
                            .insert(import.id, raw.clone());
                        raw
                    };
                    return Ok(Some((import.id, raw)));
                }
                let Some(declarations) = self.interfaces.get(name) else {
                    return Ok(None);
                };
                let [interface] = declarations.as_slice() else {
                    return fail(node, "merged native record interfaces are not supported");
                };
                let body = interface_body(*interface)?;
                return RawShape::parse(body, source, aliases)
                    .map(|raw| Some((Id::new(self.module, body), raw)));
            }
            "generic_type" => {
                let name = field(node, "name")?;
                let name = text(name, source)?;
                if !matches!(name, "Pick" | "Required") || aliases.defines(name) {
                    return Ok(None);
                }
                let args = field(node, "type_arguments")?;
                match (name, children(args).as_slice()) {
                    ("Pick", [base, keys]) => {
                        operand(*base)?.pick(pick_keys(*keys, source, aliases)?, *keys)?
                    }
                    ("Required", [base]) => operand(*base)?.required(),
                    _ => return fail(node, "incorrect type argument count for native mapped type"),
                }
            }
            "intersection_type" => {
                let [left, right] = children(node).try_into().map_err(|_| {
                    located(node, "expected two checked native record intersection arms")
                })?;
                operand(left)?.intersect(operand(right)?, node)?
            }
            _ => return Ok(None),
        };
        Ok(Some((id, raw)))
    }

    pub(super) fn shape(&self, id: Id, node: Node<'_>) -> Result<Shape> {
        self.used
            .borrow()
            .get(&id)
            .cloned()
            .ok_or_else(|| located(node, "native record shape is not visible in this module"))
    }

    pub(super) fn into_used(self) -> BTreeMap<Id, Shape> {
        self.used.into_inner()
    }
}
