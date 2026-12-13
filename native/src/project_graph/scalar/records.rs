use super::{
    Aliases, Result, Ty, checked_name, children, fail, field, has_token, located, single_child,
    text,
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
            if item.kind() != "property_signature" || has_token(item, "?") {
                return fail(item, "native records need required scalar properties");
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
            let ty = match (scalar.kind(), text(scalar, source)?) {
                ("predefined_type", "string") => Ty::Text,
                ("predefined_type", "number") => Ty::Number,
                ("predefined_type", "boolean") => Ty::Boolean,
                _ => {
                    return fail(
                        scalar,
                        "native record fields must be string, number or boolean",
                    );
                }
            };
            found.push((key.to_owned(), ty));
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
        if props.len() != self.0.len() {
            return fail(
                node,
                "native record literal must provide every declared field once",
            );
        }
        let mut fields = Vec::with_capacity(props.len());
        for (prop, (field_name, field_ty)) in props.into_iter().zip(&self.0) {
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
            let name = checked_name(name, source, kind)?;
            if field_name != name {
                return fail(
                    prop,
                    "native record literal properties must follow their declaration order",
                );
            }
            let (actual, value) = prop_value(value, shorthand.then_some(name))?;
            if actual != *field_ty {
                return fail(
                    prop,
                    "native record literal property type differs from its declaration",
                );
            }
            fields.push(value);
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
