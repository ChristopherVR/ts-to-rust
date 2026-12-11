use super::config::{self, Config, Mode};
use super::syntax::Kind;
use super::types_versions::{declaration_mapping, version_paths};
use super::workspace_sources::WorkspaceSources;
use super::{Result, read};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

fn directory_indexes(directory: &Path) -> impl Iterator<Item = PathBuf> + '_ {
    (!directory.join("package.json").is_file())
        .then_some(["index.ts", "index.tsx", "index.d.ts", "index.js"])
        .into_iter()
        .flatten()
        .map(|name| directory.join(name))
}

const NO_SOURCE_TARGET: &str = "module has no supported source target";
const DECLARATION_ONLY: &str =
    "runtime dependency resolves only to a declaration, not implementation";
type Package = (PathBuf, Value);

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum LegacyBrowserPolicy {
    #[default]
    Unspecified,
    Node,
}

pub struct Resolver<'a> {
    root: &'a Path,
    legacy_browser: LegacyBrowserPolicy,
    manifests: BTreeMap<PathBuf, Result<Value>>,
    workspace_sources: WorkspaceSources,
}

impl<'a> Resolver<'a> {
    pub fn new(root: &'a Path, legacy_browser: LegacyBrowserPolicy) -> Self {
        Self {
            root,
            legacy_browser,
            manifests: BTreeMap::new(),
            workspace_sources: WorkspaceSources::default(),
        }
    }

    pub fn with_workspace_sources(mut self, workspace_sources: WorkspaceSources) -> Self {
        self.workspace_sources = workspace_sources;
        self
    }

    pub fn resolve(
        &mut self,
        file: &Path,
        name: &str,
        kind: Kind,
        config: &Config,
    ) -> Result<PathBuf> {
        if name.is_empty() || name.contains(['\\', ':', '%', '\0']) || name.starts_with('/') {
            return Err("unsupported module specifier".into());
        }
        let directory = file.parent().ok_or("source has no directory")?;
        let kind_is_type = matches!(kind, Kind::Type | Kind::TypeRequire | Kind::TypeReference);
        if let Kind::Reference = kind {
            return self.probe(&directory.join(name), config.allow_js, true, false);
        }
        let explicit_require = matches!(kind, Kind::Require | Kind::TypeRequire);
        let file_extension = file.extension().and_then(|extension| extension.to_str());
        let commonjs_context = explicit_require
            || match file_extension {
                Some("cts" | "cjs") => true,
                Some("mts" | "mjs") => false,
                _ if config.mode == Mode::NodeModern => {
                    self.nearest_manifest(directory)?
                        .and_then(|(_, manifest)| {
                            manifest
                                .get("type")
                                .and_then(Value::as_str)
                                .map(str::to_owned)
                        })
                        .as_deref()
                        != Some("module")
                }
                _ => false,
            };
        let extensionless = config.mode != Mode::NodeModern || commonjs_context;
        if matches!(name, "." | "./" | ".." | "../") {
            if !extensionless {
                return Err(NO_SOURCE_TARGET.into());
            }
            let candidate = config::checked(&directory.join(name), self.root)?;
            return self.probe_candidates(
                directory_indexes(&candidate),
                config.allow_js,
                kind_is_type,
            );
        }
        if name.starts_with("./") || name.starts_with("../") {
            return self.probe(
                &directory.join(name),
                config.allow_js,
                kind_is_type,
                extensionless,
            );
        }
        if name.split('/').any(|part| matches!(part, "." | ".." | "")) {
            return Err("non-relative module contains an invalid segment".into());
        }
        if let Some((owner, aliases)) = &config.paths
            && let Some((entry, star)) = mapping(aliases, name)
        {
            let targets = entry
                .as_array()
                .ok_or("tsconfig paths target must be an array")?;
            for target in targets {
                let value = target
                    .as_str()
                    .ok_or("tsconfig paths target must be a string")?;
                let target = config
                    .base_url
                    .as_ref()
                    .unwrap_or(owner)
                    .join(value.replace('*', star));
                match self.probe(&target, config.allow_js, kind_is_type, true) {
                    Ok(path) => return Ok(path),
                    Err(error) if error == NO_SOURCE_TARGET => {
                        if !config.allow_js {
                            match self.probe(&target, true, kind_is_type, true) {
                                Ok(_) => return Err(
                                    "path alias JavaScript target exists but allowJs is disabled"
                                        .into(),
                                ),
                                Err(error) if error == NO_SOURCE_TARGET => {}
                                Err(error) => return Err(error),
                            }
                        }
                    }
                    Err(error) => return Err(error),
                }
            }
            // Missing substitutions do not prevent ordinary package resolution.
        }
        if let Some(base) = &config.base_url
            && !name.starts_with('#')
            && let Ok(path) = self.probe(&base.join(name), config.allow_js, kind_is_type, true)
        {
            return Ok(path);
        }
        let selection = Selection {
            // Declarations erase their syntax but must choose the corresponding
            // import or require condition before reading that branch's types.
            require: explicit_require
                || (matches!(kind, Kind::Type) && super::is_declaration(file) && commonjs_context),
            type_only: kind_is_type,
            custom: &config.custom_conditions,
            mode: config.mode,
        };
        if name.starts_with('#') {
            if config.mode == Mode::NodeLegacy || config.package_imports == Some(false) {
                return Err("package imports are disabled in this resolution mode".into());
            }
            let (scope, manifest) = self
                .nearest_manifest(directory)?
                .ok_or("package imports require a package scope")?;
            let imports = manifest
                .get("imports")
                .and_then(Value::as_object)
                .ok_or("package has no imports map")?;
            let (entry, star) =
                mapping(imports, name).ok_or("package imports subpath is not defined")?;
            return self.package_target(
                &scope,
                select(entry, &selection)?.ok_or("no matching package condition")?,
                star,
                &selection,
                config.allow_js,
                false,
            );
        }

        let (package_name, subpath) = split_package(name).ok_or("invalid package name")?;
        let package = self.find_package(directory, package_name)?;
        let result = if let Some(package) = &package {
            self.resolve_package(package, &subpath, &selection, config, extensionless)
        } else {
            Err(format!(
                "package is not installed inside --root: {package_name}"
            ))
        };
        // A declaration companion is not an implementation or an override of package policy.
        if kind_is_type
            && !package_name.starts_with("@types/")
            && (package.is_none()
                || result
                    .as_ref()
                    .is_err_and(|error| error == NO_SOURCE_TARGET))
        {
            let name = package_name.trim_start_matches('@').replace('/', "__");
            if let Some(package) = self.find_package(directory, &format!("@types/{name}"))? {
                return self.resolve_package(&package, &subpath, &selection, config, extensionless);
            }
        }
        result
    }

    fn resolve_package(
        &self,
        (scope, manifest): &Package,
        subpath: &str,
        selection: &Selection<'_>,
        config: &Config,
        extensionless: bool,
    ) -> Result<PathBuf> {
        // The legacy browser field remaps implementations, not TypeScript declarations.
        if !selection.type_only
            && manifest.get("browser").is_some()
            && self.legacy_browser == LegacyBrowserPolicy::Unspecified
        {
            return Err("legacy browser package remapping is not supported".into());
        }
        if config.mode != Mode::NodeLegacy
            && config.package_exports != Some(false)
            && let Some(exports) = manifest.get("exports")
        {
            let (entry, star) = match exports {
                Value::Object(entries) if entries.keys().any(|key| key.starts_with('.')) => {
                    if entries.keys().any(|key| !key.starts_with('.')) {
                        return Err("mixed package export subpaths and conditions".into());
                    }
                    mapping(entries, subpath).ok_or("package exports subpath is not defined")?
                }
                _ if subpath == "." => (exports, ""),
                _ => return Err("package exports subpath is not defined".into()),
            };
            return self.package_target(
                scope,
                select(entry, selection)?.ok_or("no matching package condition")?,
                star,
                selection,
                config.allow_js,
                true,
            );
        }
        let declaration_entry = manifest
            .get("typings")
            .and_then(Value::as_str)
            .or_else(|| manifest.get("types").and_then(Value::as_str))
            .unwrap_or("index.d.ts");
        if selection.type_only
            && let Some(versions) = manifest.get("typesVersions")
            && let Some(paths) = version_paths(versions)?
        {
            let key = if subpath == "." {
                declaration_entry.trim_start_matches("./")
            } else {
                subpath.trim_start_matches("./")
            };
            if let Some((targets, star)) = declaration_mapping(paths, key) {
                for target in targets
                    .as_array()
                    .ok_or("typesVersions target must be an array")?
                {
                    let target = target
                        .as_str()
                        .ok_or("typesVersions target must be a string")?
                        .replace('*', star);
                    let relative = Path::new(target.trim_start_matches("./"));
                    if relative.as_os_str().is_empty()
                        || relative.components().any(
                            |part| !matches!(part, Component::Normal(segment) if segment != "node_modules"),
                        )
                        || target.contains(['\\', ':', '%', '*'])
                    {
                        return Err("invalid typesVersions target".into());
                    }
                    match self.probe(&scope.join(relative), config.allow_js, true, true) {
                        Ok(path) if path.starts_with(scope) => return Ok(path),
                        Ok(_) => return Err("typesVersions target escapes package scope".into()),
                        Err(error) if error == NO_SOURCE_TARGET => continue,
                        Err(error) => return Err(error),
                    }
                }
                return Err(NO_SOURCE_TARGET.into());
            }
        }
        let (candidate, extensionless) = if subpath == "." {
            let target = if selection.type_only {
                declaration_entry
            } else {
                manifest
                    .get("main")
                    .and_then(Value::as_str)
                    .unwrap_or("index")
            };
            (scope.join(target), true)
        } else {
            (scope.join(subpath.trim_start_matches("./")), extensionless)
        };
        let path = match self.probe(
            &candidate,
            config.allow_js,
            selection.type_only,
            extensionless,
        ) {
            Err(error) if error == NO_SOURCE_TARGET && !config.allow_js && !selection.type_only => {
                match self.probe(&candidate, true, false, extensionless) {
                    Ok(path) if path.starts_with(scope) => {
                        return Err(
                            "package JavaScript implementation exists but allowJs is disabled"
                                .into(),
                        );
                    }
                    Ok(_) => return Err("package target escapes package scope".into()),
                    Err(detail) if detail == NO_SOURCE_TARGET => return Err(error),
                    Err(detail) => return Err(detail),
                }
            }
            result => result?,
        };
        if !path.starts_with(scope) {
            return Err("package target escapes package scope".into());
        }
        Ok(path)
    }

    fn package_target(
        &self,
        scope: &Path,
        target: &str,
        star: &str,
        selection: &Selection<'_>,
        allow_js: bool,
        allow_projection: bool,
    ) -> Result<PathBuf> {
        let target = target
            .strip_prefix("./")
            .ok_or("only in-package relative exports/imports targets are supported")?
            .replace('*', star);
        let relative = Path::new(&target);
        if relative
            .components()
            .any(|part| !matches!(part, Component::Normal(segment) if segment != "node_modules"))
            || target.contains(['\\', ':', '%', '*'])
        {
            return Err("invalid package export/import target".into());
        }
        let candidate = scope.join(relative);
        let resolved = self.probe(&candidate, allow_js, selection.type_only, false);
        if allow_projection
            && !selection.type_only
            && resolved.as_ref().map_or_else(
                |error| matches!(error.as_str(), DECLARATION_ONLY | NO_SOURCE_TARGET),
                |path| !config::is_source(path, false),
            )
            && let Some(source) = self.workspace_sources.target(scope, &target)
        {
            if let Ok(path) = &resolved {
                if !path.starts_with(scope) {
                    return Err("package target escapes package scope".into());
                }
            } else if candidate.is_file() {
                let actual = config::checked(&candidate, self.root)?;
                if !actual.starts_with(scope) {
                    return Err("package target escapes package scope".into());
                }
            }
            return Ok(source);
        }
        // A declaration sidecar describes the selected artifact but is not its implementation.
        // Prefer an existing source substitution; otherwise use the exact export, not another branch.
        let path = if !selection.type_only
            && resolved
                .as_ref()
                .is_err_and(|error| matches!(error.as_str(), DECLARATION_ONLY | NO_SOURCE_TARGET))
            && candidate
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| matches!(ext, "js" | "jsx" | "mjs" | "cjs"))
            && candidate.is_file()
        {
            let actual = config::checked(&candidate, self.root)?;
            if !actual.starts_with(scope) {
                return Err("package target escapes package scope".into());
            }
            if !allow_js {
                return Err(
                    "package JavaScript implementation exists but allowJs is disabled".into(),
                );
            }
            actual
        } else {
            resolved?
        };
        if !path.starts_with(scope) {
            return Err("package target escapes package scope".into());
        }
        Ok(path)
    }

    fn probe(
        &self,
        base: &Path,
        allow_js: bool,
        type_only: bool,
        extensionless: bool,
    ) -> Result<PathBuf> {
        let extension = base.extension().and_then(|extension| extension.to_str());
        let substitutions: &[&str] = match extension {
            Some("js") => &["ts", "tsx", "d.ts", "js"],
            Some("mjs") => &["mts", "d.mts", "mjs"],
            Some("cjs") => &["cts", "d.cts", "cjs"],
            Some("jsx") => &["tsx", "d.ts", "jsx"],
            _ => &[],
        };
        let mut choices: Vec<_> = substitutions
            .iter()
            .map(|value| base.with_extension(value))
            .collect();
        if choices.is_empty() {
            if extensionless
                && !config::is_source(base, true)
                && let Some(name) = base.file_name().and_then(|name| name.to_str())
            {
                choices.extend(
                    ["ts", "tsx", "d.ts", "js", "jsx"]
                        .map(|suffix| base.with_file_name(format!("{name}.{suffix}"))),
                );
                choices.extend(directory_indexes(base));
            }
            choices.push(base.to_path_buf());
        }
        self.probe_candidates(choices, allow_js, type_only)
    }

    fn probe_candidates(
        &self,
        choices: impl IntoIterator<Item = PathBuf>,
        allow_js: bool,
        type_only: bool,
    ) -> Result<PathBuf> {
        for candidate in choices {
            if !candidate.is_file() || !config::is_source(&candidate, allow_js) {
                continue;
            }
            let path = config::checked(&candidate, self.root)?;
            if !type_only && super::is_declaration(&path) {
                return Err(DECLARATION_ONLY.into());
            }
            return Ok(path);
        }
        Err(NO_SOURCE_TARGET.into())
    }

    fn manifest(&mut self, directory: &Path) -> Result<Value> {
        let path = directory.join("package.json");
        self.manifests
            .entry(path.clone())
            .or_insert_with(|| {
                let checked = config::checked(&path, self.root)?;
                if !checked.starts_with(directory) {
                    return Err("package manifest escapes package scope".into());
                }
                let value: Value = serde_json::from_str(
                    read(&checked, 1024 * 1024)?.trim_start_matches('\u{feff}'),
                )
                .map_err(|error| format!("invalid package.json: {error}"))?;
                if !value.is_object() {
                    return Err("package manifest must be an object".into());
                }
                Ok(value)
            })
            .clone()
    }

    fn nearest_manifest(&mut self, directory: &Path) -> Result<Option<(PathBuf, Value)>> {
        for ancestor in directory
            .ancestors()
            .take_while(|path| path.starts_with(self.root))
        {
            if ancestor.join("package.json").is_file() {
                return Ok(Some((ancestor.to_path_buf(), self.manifest(ancestor)?)));
            }
        }
        Ok(None)
    }

    fn find_package(&mut self, directory: &Path, package: &str) -> Result<Option<Package>> {
        if let Some((scope, metadata)) = self.nearest_manifest(directory)?
            && metadata.get("name").and_then(Value::as_str) == Some(package)
            && metadata.get("exports").is_some()
        {
            return Ok(Some((scope, metadata)));
        }
        for ancestor in directory
            .ancestors()
            .take_while(|path| path.starts_with(self.root))
        {
            let candidate = ancestor.join("node_modules").join(package);
            if candidate.join("package.json").is_file() {
                let scope = config::checked(&candidate, self.root)?;
                let metadata = self.manifest(&scope)?;
                return Ok(Some((scope, metadata)));
            }
        }
        Ok(None)
    }
}

fn split_package(name: &str) -> Option<(&str, String)> {
    let mut pieces = name.match_indices('/');
    let first = pieces.next();
    if name.starts_with('@') && first.is_none() {
        return None;
    }
    let boundary = if name.starts_with('@') {
        pieces.next()
    } else {
        first
    };
    Some(match boundary {
        Some((index, _)) => (&name[..index], format!("./{}", &name[index + 1..])),
        None => (name, ".".into()),
    })
}

fn mapping<'a, 'b>(map: &'a Map<String, Value>, name: &'b str) -> Option<(&'a Value, &'b str)> {
    if let Some(value) = map.get(name) {
        return Some((value, ""));
    }
    map.iter()
        .filter_map(|(key, value)| {
            let (head, tail) = key.split_once('*')?;
            if tail.contains('*') {
                return None;
            }
            let star = name.strip_prefix(head)?.strip_suffix(tail)?;
            Some((head.len(), tail.len(), value, star))
        })
        .max_by_key(|(head, tail, _, _)| (*head, *tail))
        .map(|(_, _, value, star)| (value, star))
}

struct Selection<'a> {
    require: bool,
    type_only: bool,
    custom: &'a [String],
    mode: Mode,
}

fn select<'a>(value: &'a Value, context: &Selection<'_>) -> Result<Option<&'a str>> {
    match value {
        Value::String(value) => Ok(Some(value)),
        Value::Null => Err("package subpath explicitly blocked by metadata".into()),
        Value::Object(entries) => {
            for (key, value) in entries {
                let active = key == "default"
                    || (context.type_only && key == "types")
                    || (key == "require" && context.require)
                    || (key == "import" && !context.require)
                    || (key == "node" && context.mode == Mode::NodeModern)
                    || (key != "types" && context.custom.contains(key));
                if active && let Some(selected) = select(value, context)? {
                    return Ok(Some(selected));
                }
            }
            Ok(None)
        }
        _ => Err("package condition arrays or non-string targets are not supported".into()),
    }
}
