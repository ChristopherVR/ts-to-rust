use super::{
    Result, checked_name, children, fail, field, located, records::Records, single_child, text,
};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::Node;

pub(super) struct Aliases<'tree> {
    nodes: BTreeMap<String, Node<'tree>>,
    pub(super) records: Records<'tree>,
}

impl<'tree> Aliases<'tree> {
    pub(super) fn collect(tree: Node<'tree>, source: &str, module: usize) -> Result<Self> {
        let mut aliases = BTreeMap::new();
        let mut cursor = tree.walk();
        for item in tree.named_children(&mut cursor) {
            let declaration = if item.kind() == "export_statement" {
                item.child_by_field_name("declaration")
            } else {
                Some(item)
            };
            let Some(alias) = declaration.filter(|node| node.kind() == "type_alias_declaration")
            else {
                continue;
            };
            let name = field(alias, "name")?;
            let name = checked_name(name, source, "type_identifier")?;
            if aliases.len() >= 256 {
                return fail(alias, "native scalar type alias limit exceeded");
            }
            if aliases.insert(name.to_owned(), alias).is_some() {
                return fail(alias, &format!("duplicate scalar type alias: {name}"));
            }

            // A type alias with an inline import is also a module dependency.
            // Don't erase it here until scalar linking can check that edge.
            let mut pending = vec![field(alias, "value")?];
            let mut seen = 0;
            while let Some(value) = pending.pop() {
                seen += 1;
                if seen > 4096 {
                    return fail(alias, "native scalar type alias structure limit exceeded");
                }
                if value.kind() == "import" {
                    return fail(
                        value,
                        "inline type imports are outside the scalar compiler boundary",
                    );
                }
                pending.extend(children(value));
            }
        }
        Ok(Self {
            nodes: aliases,
            records: Records::collect(module, tree, source)?,
        })
    }

    pub(super) fn defines(&self, name: &str) -> bool {
        self.nodes.contains_key(name) || self.records.defines(name)
    }

    pub(super) fn expand(&self, mut node: Node<'tree>, source: &str) -> Result<Node<'tree>> {
        let mut seen = BTreeSet::new();
        for _ in 0..64 {
            match node.kind() {
                "parenthesized_type" => node = single_child(node)?,
                "type_identifier" => {
                    let name = text(node, source)?;
                    let Some(alias) = self.nodes.get(name).copied() else {
                        return Ok(node);
                    };
                    if !seen.insert(name) {
                        return fail(node, &format!("cyclic scalar type alias: {name}"));
                    }
                    if alias.child_by_field_name("type_parameters").is_some() {
                        return Err(located(
                            node,
                            &format!("generic scalar type aliases are unsupported: {name}"),
                        ));
                    }
                    node = field(alias, "value")?;
                }
                _ => return Ok(node),
            }
        }
        fail(node, "native scalar type alias expansion limit exceeded")
    }
}
