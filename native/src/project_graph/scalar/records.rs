use super::{
    Aliases, Result, Ty, checked_name, children, fail, field, has_token, located, presence,
    primitive_type, single_child, text,
};
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::Node;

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
    fn parse(body: Node<'_>, source: &str, aliases: &Aliases<'_>) -> Result<Self> {
        let members = children(body);
        if members.len() > 32 {
            return fail(body, "native record field limit exceeded");
        }
        let mut seen = BTreeSet::new();
        let mut found = Vec::with_capacity(members.len());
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
            let scalar = aliases.expand(single_child(annotated)?, source)?;
            let ty = primitive_type(scalar, source)?.ok_or_else(|| {
                located(
                    scalar,
                    "native record fields must be string, number or boolean",
                )
            })?;
            let stored = if has_token(item, "?") {
                ty.optional()
                    .ok_or_else(|| located(scalar, "unsupported optional record field"))?
            } else {
                ty
            };
            found.push((key.to_owned(), stored));
        }
        Ok(Self(found))
    }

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

pub(super) struct Records<'tree> {
    module: usize,
    interfaces: BTreeMap<String, Vec<Node<'tree>>>,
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
            used: RefCell::new(BTreeMap::new()),
        })
    }

    pub(super) fn defines(&self, name: &str) -> bool {
        self.interfaces.contains_key(name)
    }

    pub(super) fn resolve(
        &self,
        node: Node<'_>,
        source: &str,
        aliases: &Aliases<'_>,
    ) -> Result<Option<Id>> {
        let shape = match node.kind() {
            "object_type" => node,
            "type_identifier" => {
                let name = text(node, source)?;
                let Some(declarations) = self.interfaces.get(name) else {
                    return Ok(None);
                };
                let [interface] = declarations.as_slice() else {
                    return fail(node, "merged native record interfaces are not supported");
                };
                let body = field(*interface, "body")?;
                if children(*interface) != [field(*interface, "name")?, body] {
                    return fail(
                        node,
                        "native record interfaces cannot use generics or extends",
                    );
                }
                body
            }
            _ => return Ok(None),
        };
        let id = Id::new(self.module, shape);
        if !self.used.borrow().contains_key(&id) {
            let shape = Shape::parse(shape, source, aliases)?;
            self.used.borrow_mut().insert(id, shape);
        }
        Ok(Some(id))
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
