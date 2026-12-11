use super::{Result, config, is_declaration, read, relative};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Entry {
    package: String,
    artifact: String,
    source: String,
}

#[derive(Default)]
pub struct WorkspaceSources {
    targets: BTreeMap<PathBuf, BTreeMap<String, PathBuf>>,
    entries: Vec<Entry>,
}

impl WorkspaceSources {
    pub fn load(root: &Path, input: Option<&Path>) -> Result<Self> {
        let Some(input) = input else {
            return Ok(Self::default());
        };
        let path = config::checked(&root.join(input), root)?;
        let mut entries: Vec<Entry> = serde_json::from_str(&read(&path, 1024 * 1024)?)
            .map_err(|error| format!("invalid workspace source map: {error}"))?;
        entries.sort_by(|a, b| (&a.package, &a.artifact).cmp(&(&b.package, &b.artifact)));
        let mut targets: BTreeMap<PathBuf, BTreeMap<String, PathBuf>> = BTreeMap::new();
        for entry in &entries {
            let package = config::checked(&root.join(local_path(&entry.package)?), root)?;
            if relative(root, &package)? != entry.package || !package.join("package.json").is_file()
            {
                return Err(
                    "workspace source map package must be a canonical package directory".into(),
                );
            }
            let artifact = local_path(&entry.artifact)?;
            if !matches!(
                artifact.extension().and_then(|ext| ext.to_str()),
                Some("js" | "jsx" | "mjs" | "cjs")
            ) {
                return Err("workspace source map artifact must be a JavaScript path".into());
            }
            let source = config::checked(&package.join(local_path(&entry.source)?), root)?;
            if !source.is_file()
                || !config::is_source(&source, false)
                || is_declaration(&source)
                || relative(&package, &source)? != entry.source
            {
                return Err("workspace source map source must be a canonical in-package TypeScript implementation".into());
            }
            if targets
                .entry(package)
                .or_default()
                .insert(entry.artifact.clone(), source)
                .is_some()
            {
                return Err("duplicate workspace source map artifact".into());
            }
        }
        Ok(Self { targets, entries })
    }

    pub fn target(&self, package: &Path, artifact: &str) -> Option<PathBuf> {
        self.targets.get(package)?.get(artifact).cloned()
    }

    pub fn report(&self) -> Option<Vec<Entry>> {
        (!self.entries.is_empty()).then(|| self.entries.clone())
    }
}

fn local_path(value: &str) -> Result<&Path> {
    if value.contains(['\\', ':', '%', '*', '?', '\0'])
        || value.split('/').any(|part| {
            part.is_empty()
                || matches!(part, "." | "..")
                || part.eq_ignore_ascii_case("node_modules")
        })
    {
        return Err("invalid workspace source map path".into());
    }
    Ok(Path::new(value))
}
