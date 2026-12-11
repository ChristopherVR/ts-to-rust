mod config;
mod resolve;
pub mod scalar;
mod syntax;
mod types_versions;
mod workspace_sources;

#[cfg(test)]
mod limits_tests;

use config::Config;
use resolve::Resolver;
use serde::Serialize;
use std::collections::{BTreeSet, VecDeque};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use syntax::Kind;

type Result<T> = std::result::Result<T, String>;

struct Limits {
    projects: usize,
    sources: usize,
    dependencies: usize,
}

const DEFAULT_LIMITS: Limits = Limits {
    projects: 500,
    sources: 200_000,
    dependencies: 500_000,
};

fn is_false(value: &bool) -> bool {
    !value
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    schema_version: u8,
    mode: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    legacy_browser_platform: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    workspace_sources: Option<Vec<workspace_sources::Entry>>,
    status: &'static str,
    #[serde(skip_serializing_if = "is_false")]
    truncated: bool,
    projects: Vec<Project>,
    sources: Vec<Source>,
    dependencies: Vec<Edge>,
    diagnostics: Vec<Diagnostic>,
}

impl Report {
    pub fn is_complete(&self) -> bool {
        self.status == "discovered"
    }

    fn record_limit(&mut self, project: String, path: String, kind: &str, limit: usize) {
        self.truncated = true;
        self.diagnostics.push(Diagnostic {
            project,
            path,
            message: format!(
                "native graph {kind} limit ({limit}) reached; coverage is partial ({} sources, {} dependency edges retained)",
                self.sources.len(),
                self.dependencies.len()
            ),
        });
    }
}

#[derive(Serialize)]
struct Project {
    path: String,
    roots: Vec<String>,
    references: Vec<String>,
}

#[derive(Serialize)]
struct Source {
    project: String,
    path: String,
    status: &'static str,
}

#[derive(Serialize)]
struct Diagnostic {
    project: String,
    path: String,
    message: String,
}

#[derive(Serialize)]
struct Edge {
    project: String,
    from: String,
    specifier: Option<String>,
    kind: Kind,
    line: usize,
    to: Option<String>,
    status: &'static str,
    diagnostic: Option<String>,
}

pub use resolve::LegacyBrowserPolicy;

pub fn discover(
    root: &Path,
    projects: Vec<PathBuf>,
    legacy_browser: LegacyBrowserPolicy,
    workspace_sources: Option<&Path>,
) -> Result<Report> {
    discover_with_limits(
        root,
        projects,
        DEFAULT_LIMITS,
        legacy_browser,
        workspace_sources,
    )
}

fn discover_with_limits(
    root: &Path,
    projects: Vec<PathBuf>,
    limits: Limits,
    legacy_browser: LegacyBrowserPolicy,
    workspace_sources: Option<&Path>,
) -> Result<Report> {
    if projects.is_empty() {
        return Err("at least one --project is required".into());
    }
    let root = fs::canonicalize(root).map_err(|error| format!("invalid --root: {error}"))?;
    let workspace_sources = workspace_sources::WorkspaceSources::load(&root, workspace_sources)?;
    let mut queue: BTreeSet<_> = projects
        .into_iter()
        .map(|p| if p.is_absolute() { p } else { root.join(p) })
        .collect();
    let mut visited = BTreeSet::new();
    let mut report = Report {
        schema_version: 1,
        mode: "native-discovery",
        legacy_browser_platform: match legacy_browser {
            LegacyBrowserPolicy::Unspecified => None,
            LegacyBrowserPolicy::Node => Some("node"),
        },
        workspace_sources: workspace_sources.report(),
        status: "discovered",
        ..Report::default()
    };
    let mut parser = tree_sitter::Parser::new();
    let mut resolver =
        Resolver::new(&root, legacy_browser).with_workspace_sources(workspace_sources);
    'projects: while let Some(project) = queue.pop_first() {
        let project = config::checked(&project, &root)?;
        if visited.contains(&project) {
            continue;
        }
        let name = relative(&root, &project)?;
        if visited.len() == limits.projects {
            report.record_limit(name.clone(), name, "project count", limits.projects);
            break;
        }
        visited.insert(project.clone());
        let config = match Config::load(&project, &root) {
            Ok(config) => config,
            Err(message) => {
                report.diagnostics.push(Diagnostic {
                    project: name.clone(),
                    path: name,
                    message,
                });
                continue;
            }
        };
        let roots = match config.roots(
            project.parent().ok_or("project config has no parent")?,
            &root,
        ) {
            Ok(roots) => roots,
            Err(message) => {
                report.diagnostics.push(Diagnostic {
                    project: name.clone(),
                    path: name,
                    message,
                });
                continue;
            }
        };
        let mut roots_report = Vec::new();
        let mut references_report = Vec::new();
        for reference in &config.references {
            match config::checked(reference, &root)
                .and_then(|path| relative(&root, &path).map(|name| (path, name)))
            {
                Ok((reference, reference_name)) => {
                    queue.insert(reference);
                    references_report.push(reference_name);
                }
                Err(message) => report.diagnostics.push(Diagnostic {
                    project: name.clone(),
                    path: name.clone(),
                    message: format!("invalid project reference: {message}"),
                }),
            }
        }
        let mut pending = VecDeque::new();
        for seed in roots {
            match config::checked(&seed, &root)
                .and_then(|path| relative(&root, &path).map(|name| (path, name)))
            {
                Ok((seed, seed_name)) => {
                    pending.push_back(seed);
                    roots_report.push(seed_name);
                }
                Err(message) => report.diagnostics.push(Diagnostic {
                    project: name.clone(),
                    path: clean_name(&root, &seed),
                    message: format!("invalid project root source: {message}"),
                }),
            }
        }
        if pending.is_empty() && config.references.is_empty() {
            report.diagnostics.push(Diagnostic {
                project: name.clone(),
                path: name.clone(),
                message: "no project inputs".into(),
            });
        }
        roots_report.sort();
        roots_report.dedup();
        references_report.sort();
        references_report.dedup();
        report.projects.push(Project {
            path: name.clone(),
            roots: roots_report,
            references: references_report,
        });
        let mut parsed = BTreeSet::new();
        while let Some(path) = pending.pop_front() {
            if !parsed.insert(path.clone()) {
                continue;
            }
            let source_name = relative(&root, &path)?;
            if report.sources.len() == limits.sources {
                report.record_limit(name, source_name, "source count", limits.sources);
                break 'projects;
            }
            let text = if config::is_source(&path, config.allow_js) {
                read(&path, 8 * 1024 * 1024)
            } else {
                Err("not a supported TypeScript or configured JavaScript source".into())
            };
            let source_syntax = if is_declaration(&path) {
                syntax::SourceSyntax::Declaration
            } else if path
                .extension()
                .is_some_and(|extension| extension == "tsx" || extension == "jsx")
            {
                syntax::SourceSyntax::Jsx
            } else {
                syntax::SourceSyntax::Plain
            };
            match text.and_then(|source| syntax::discover(&mut parser, &source, source_syntax)) {
                Ok((requests, syntax_errors)) => {
                    // Do not report a source as scanned while silently dropping some of its edges.
                    if requests.len() > limits.dependencies - report.dependencies.len() {
                        report.record_limit(
                            name,
                            source_name,
                            "dependency count",
                            limits.dependencies,
                        );
                        break 'projects;
                    }
                    let status = if syntax_errors.is_some() {
                        "syntax-error"
                    } else if matches!(source_syntax, syntax::SourceSyntax::Declaration) {
                        "declaration"
                    } else {
                        "parsed"
                    };
                    report.sources.push(Source {
                        project: name.clone(),
                        path: source_name.clone(),
                        status,
                    });
                    if let Some(message) = syntax_errors {
                        report.diagnostics.push(Diagnostic {
                            project: name.clone(),
                            path: source_name.clone(),
                            message,
                        });
                    }
                    for request in requests {
                        let outcome = request
                            .name
                            .as_deref()
                            .ok_or("non-static or unsupported module specifier".to_owned())
                            .and_then(|specifier| {
                                resolver.resolve(&path, specifier, request.kind, &config)
                            });
                        let (to, diagnostic) = match outcome {
                            Ok(target) => {
                                let target_name = relative(&root, &target)?;
                                pending.push_back(target);
                                (Some(target_name), None)
                            }
                            Err(message) => (None, Some(message)),
                        };
                        let status = if to.is_some() {
                            "resolved"
                        } else if request.name.is_some() {
                            "unresolved"
                        } else {
                            "non-static"
                        };
                        report.dependencies.push(Edge {
                            project: name.clone(),
                            from: source_name.clone(),
                            specifier: request.name,
                            kind: request.kind,
                            line: request.line,
                            to,
                            status,
                            diagnostic,
                        });
                    }
                }
                Err(message) => {
                    report.sources.push(Source {
                        project: name.clone(),
                        path: source_name.clone(),
                        status: "unreadable",
                    });
                    report.diagnostics.push(Diagnostic {
                        project: name.clone(),
                        path: source_name,
                        message,
                    });
                }
            }
        }
    }
    if !report.diagnostics.is_empty()
        || report
            .dependencies
            .iter()
            .any(|edge| edge.status != "resolved")
    {
        report.status = "blocked";
    }
    report.projects.sort_by(|a, b| a.path.cmp(&b.path));
    report
        .sources
        .sort_by(|a, b| (&a.project, &a.path).cmp(&(&b.project, &b.path)));
    report.dependencies.sort_by(|a, b| {
        (&a.project, &a.from, a.line, &a.specifier).cmp(&(
            &b.project,
            &b.from,
            b.line,
            &b.specifier,
        ))
    });
    report
        .diagnostics
        .sort_by(|a, b| (&a.project, &a.path, &a.message).cmp(&(&b.project, &b.path, &b.message)));
    Ok(report)
}

fn relative(root: &Path, path: &Path) -> Result<String> {
    Ok(path
        .strip_prefix(root)
        .map_err(|_| "path is outside the declared root")?
        .to_string_lossy()
        .replace('\\', "/"))
}

fn clean_name(root: &Path, path: &Path) -> String {
    relative(root, path).unwrap_or_else(|_| "<outside-root>".into())
}

fn is_declaration(path: &Path) -> bool {
    path.file_name()
        .and_then(|part| part.to_str())
        .is_some_and(|name| {
            [".d.ts", ".d.mts", ".d.cts"]
                .iter()
                .any(|suffix| name.ends_with(suffix))
        })
}

fn read(path: &Path, limit: u64) -> Result<String> {
    let file = File::open(path).map_err(|error| error.to_string())?;
    if !file
        .metadata()
        .map_err(|error| error.to_string())?
        .is_file()
    {
        return Err("input must be a regular file".into());
    }
    let mut data = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|error| error.to_string())?;
    if data.len() as u64 > limit {
        return Err("configured input file size limit exceeded".into());
    }
    String::from_utf8(data).map_err(|_| "input is not UTF-8".into())
}
