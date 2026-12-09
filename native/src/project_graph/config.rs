use super::{Result, relative};
use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use serde::Deserialize;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawOptions {
    paths: Option<serde_json::Map<String, serde_json::Value>>,
    base_url: Option<PathBuf>,
    out_dir: Option<PathBuf>,
    declaration_dir: Option<PathBuf>,
    module_resolution: Option<String>,
    module: Option<String>,
    custom_conditions: Option<Vec<String>>,
    resolve_package_json_imports: Option<bool>,
    resolve_package_json_exports: Option<bool>,
    allow_js: Option<bool>,
    no_resolve: Option<bool>,
    module_suffixes: Option<Vec<String>>,
    root_dirs: Option<Vec<PathBuf>>,
}

#[derive(Deserialize)]
struct Reference {
    path: PathBuf,
}

#[derive(Deserialize)]
struct Raw {
    extends: Option<String>,
    files: Option<Vec<PathBuf>>,
    include: Option<Vec<String>>,
    exclude: Option<Vec<String>>,
    #[serde(default)]
    references: Vec<Reference>,
    #[serde(rename = "compilerOptions", default)]
    options: RawOptions,
}

#[derive(Clone, Copy, Default, Eq, PartialEq)]
pub enum Mode {
    #[default]
    Bundler,
    NodeModern,
    NodeLegacy,
}

#[derive(Clone, Default)]
pub struct Config {
    pub files: Option<Vec<PathBuf>>,
    pub include: Option<(PathBuf, Vec<String>)>,
    pub exclude: Option<(PathBuf, Vec<String>)>,
    pub references: Vec<PathBuf>,
    pub paths: Option<(PathBuf, serde_json::Map<String, serde_json::Value>)>,
    pub base_url: Option<PathBuf>,
    out_dir: Option<PathBuf>,
    declaration_dir: Option<PathBuf>,
    pub mode: Mode,
    pub custom_conditions: Vec<String>,
    pub package_imports: Option<bool>,
    pub package_exports: Option<bool>,
    pub allow_js: bool,
}

impl Config {
    pub fn load(path: &Path, root: &Path) -> Result<Self> {
        fn parse(path: &Path, root: &Path, seen: &mut BTreeSet<PathBuf>) -> Result<Config> {
            let path = checked(path, root)?;
            if seen.len() >= 64 || !seen.insert(path.clone()) {
                return Err("cyclic or excessively deep tsconfig extends".into());
            }
            let directory = path.parent().ok_or("tsconfig has no parent")?;
            let text = super::read(&path, 1024 * 1024)?;
            let raw: Raw = jsonc_parser::parse_to_serde_value(
                text.trim_start_matches('\u{feff}'),
                &Default::default(),
            )
            .map_err(|error| format!("invalid tsconfig: {error}"))?;
            let mut config = if let Some(base) = raw.extends {
                if !(base.starts_with("./") || base.starts_with("../")) {
                    return Err("only relative single tsconfig extends is supported".into());
                }
                let mut target = directory.join(base);
                if target.extension().is_none() {
                    target.set_extension("json");
                }
                parse(&target, root, seen)?
            } else {
                Config::default()
            };
            let options = raw.options;
            if options.no_resolve == Some(true)
                || options.module_suffixes.is_some()
                || options.root_dirs.is_some()
            {
                return Err(
                    "noResolve, moduleSuffixes and rootDirs resolution overrides are not supported"
                        .into(),
                );
            }
            if let Some(mode) = options.module_resolution.as_deref() {
                config.mode = match mode.to_ascii_lowercase().as_str() {
                    "bundler" => Mode::Bundler,
                    "node16" | "nodenext" => Mode::NodeModern,
                    "node" | "node10" => Mode::NodeLegacy,
                    _ => return Err(format!("unsupported moduleResolution: {mode}")),
                };
            } else if let Some(module) = options.module {
                match module.to_ascii_lowercase().as_str() {
                    "node16" | "node18" | "node20" | "nodenext" => config.mode = Mode::NodeModern,
                    "commonjs" => config.mode = Mode::NodeLegacy,
                    _ => {}
                }
            }
            if let Some(paths) = options.paths {
                for (key, targets) in &paths {
                    if key.is_empty()
                        || key.matches('*').count() > 1
                        || targets.as_array().is_none_or(|items| {
                            items.is_empty()
                                || items.iter().any(|value| {
                                    value.as_str().is_none_or(|text| {
                                        text.is_empty() || text.matches('*').count() > 1
                                    })
                                })
                        })
                    {
                        return Err(format!("invalid TypeScript paths alias: {key}"));
                    }
                }
                config.paths = Some((directory.to_path_buf(), paths));
            }
            if let Some(base) = options.base_url {
                config.base_url = Some(directory.join(base));
            }
            if let Some(out) = options.out_dir {
                config.out_dir = Some(directory.join(out));
            }
            if let Some(out) = options.declaration_dir {
                config.declaration_dir = Some(directory.join(out));
            }
            if let Some(value) = options.custom_conditions {
                config.custom_conditions = value;
            }
            config.package_imports = options
                .resolve_package_json_imports
                .or(config.package_imports);
            config.package_exports = options
                .resolve_package_json_exports
                .or(config.package_exports);
            config.allow_js = options.allow_js.unwrap_or(config.allow_js);
            if let Some(files) = raw.files {
                config.files = Some(files.into_iter().map(|file| directory.join(file)).collect());
            }
            if let Some(patterns) = raw.include {
                config.include = Some((directory.to_path_buf(), patterns));
            }
            if let Some(patterns) = raw.exclude {
                config.exclude = Some((directory.to_path_buf(), patterns));
            }
            config.references = raw
                .references
                .into_iter()
                .map(|reference| {
                    let target = directory.join(reference.path);
                    if target
                        .extension()
                        .is_some_and(|extension| extension == "json")
                    {
                        target
                    } else {
                        target.join("tsconfig.json")
                    }
                })
                .collect();
            Ok(config)
        }
        parse(path, root, &mut BTreeSet::new())
    }

    pub fn roots(&self, directory: &Path, root: &Path) -> Result<Vec<PathBuf>> {
        let mut found: BTreeSet<_> = self.files.clone().unwrap_or_default().into_iter().collect();
        if let Some((include_dir, patterns)) = self.include.clone().or_else(|| {
            self.files
                .is_none()
                .then(|| (directory.to_path_buf(), vec!["**/*".into()]))
        }) {
            let (include, scan_roots) = globs(root, &include_dir, &patterns)?;
            let exclude = match &self.exclude {
                Some((dir, patterns)) => globs(root, dir, patterns)?.0,
                None => GlobSet::empty(),
            };
            let mut pending = Vec::new();
            for directory in scan_roots {
                if directory.is_dir() {
                    checked(&directory, root)?;
                    pending.push(directory);
                }
            }
            let mut directories = BTreeSet::new();
            let mut visited = 0usize;
            while let Some(current) = pending.pop() {
                if !directories.insert(current.clone()) {
                    continue;
                }
                let current_relative = relative(root, &current)?;
                if current_relative.split('/').any(|part| {
                    matches!(
                        part,
                        "node_modules" | ".git" | "bower_components" | "jspm_packages"
                    )
                }) || [self.out_dir.as_ref(), self.declaration_dir.as_ref()]
                    .into_iter()
                    .flatten()
                    .any(|out| current == *out || current.starts_with(out))
                    || exclude.is_match(&current_relative)
                {
                    continue;
                }
                for entry in fs::read_dir(&current).map_err(|error| error.to_string())? {
                    visited += 1;
                    if visited > 300_000 {
                        return Err("tsconfig file discovery limit exceeded".into());
                    }
                    let entry = entry.map_err(|error| error.to_string())?;
                    let kind = entry.file_type().map_err(|error| error.to_string())?;
                    let path = entry.path();
                    if kind.is_dir() {
                        pending.push(path);
                    } else if (kind.is_file() || kind.is_symlink())
                        && is_source(&path, self.allow_js)
                    {
                        let name = relative(root, &path)?;
                        if include.is_match(&name) && !exclude.is_match(&name) {
                            found.insert(path);
                        }
                    }
                }
            }
        }
        Ok(found.into_iter().collect())
    }
}

pub fn is_source(path: &Path, allow_js: bool) -> bool {
    match path.extension().and_then(|extension| extension.to_str()) {
        Some("ts" | "mts" | "cts" | "tsx") => true,
        Some("js" | "mjs" | "cjs" | "jsx") => allow_js,
        _ => false,
    }
}

pub fn checked(path: &Path, root: &Path) -> Result<PathBuf> {
    let actual = fs::canonicalize(path).map_err(|error| error.to_string())?;
    if !actual.starts_with(root) {
        return Err("source or configuration resolves outside --root".into());
    }
    Ok(actual)
}

fn globs(root: &Path, owner: &Path, patterns: &[String]) -> Result<(GlobSet, BTreeSet<PathBuf>)> {
    let owner = relative(root, owner)?;
    let mut matches = GlobSetBuilder::new();
    let mut directories = BTreeSet::new();
    for pattern in patterns {
        if pattern.starts_with('/') || pattern.contains(['\\', ':', '[', ']', '{', '}']) {
            return Err(format!("unsupported tsconfig glob: {pattern}"));
        }
        let mut parts: Vec<_> = owner.split('/').filter(|part| !part.is_empty()).collect();
        let mut literal_count = parts.len();
        for part in pattern.split('/') {
            match part {
                "" | "." => {}
                ".." if literal_count != parts.len() => {
                    return Err(format!("unsupported tsconfig glob: {pattern}"));
                }
                ".." => {
                    parts.pop().ok_or("tsconfig glob escapes --root")?;
                    literal_count -= 1;
                }
                part => {
                    if literal_count == parts.len() && !part.contains(['*', '?']) {
                        literal_count += 1;
                    }
                    parts.push(part);
                }
            }
        }
        let is_directory =
            literal_count == parts.len() && parts.last().is_none_or(|part| !part.contains('.'));
        let scan_depth = if literal_count == parts.len() && !is_directory {
            literal_count.saturating_sub(1)
        } else {
            literal_count
        };
        directories.insert(
            parts[..scan_depth]
                .iter()
                .fold(root.to_path_buf(), |p, segment| p.join(segment)),
        );
        let glob = parts[..literal_count]
            .iter()
            .map(|part| globset::escape(part))
            .chain(parts[literal_count..].iter().map(|part| (*part).to_owned()))
            .chain(is_directory.then_some("**".to_owned()))
            .collect::<Vec<_>>()
            .join("/");
        matches.add(
            GlobBuilder::new(&glob)
                .literal_separator(true)
                .build()
                .map_err(|error| error.to_string())?,
        );
    }
    Ok((
        matches.build().map_err(|error| error.to_string())?,
        directories,
    ))
}
