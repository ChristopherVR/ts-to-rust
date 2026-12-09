mod config;
mod resolve;
pub mod scalar;
mod syntax;

use config::Config;
use resolve::Resolver;
use serde::Serialize;
use std::collections::{BTreeSet, VecDeque};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use syntax::Kind;

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    schema_version: u8,
    mode: &'static str,
    status: &'static str,
    projects: Vec<Project>,
    sources: Vec<Source>,
    dependencies: Vec<Edge>,
    diagnostics: Vec<Diagnostic>,
}

impl Report {
    pub fn is_complete(&self) -> bool {
        self.status == "discovered"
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

pub fn discover(root: &Path, projects: Vec<PathBuf>) -> Result<Report> {
    if projects.is_empty() {
        return Err("at least one --project is required".into());
    }
    let root = fs::canonicalize(root).map_err(|error| format!("invalid --root: {error}"))?;
    let mut queue: BTreeSet<_> = projects
        .into_iter()
        .map(|p| if p.is_absolute() { p } else { root.join(p) })
        .collect();
    let mut visited = BTreeSet::new();
    let mut report = Report {
        schema_version: 1,
        mode: "native-discovery",
        status: "discovered",
        ..Report::default()
    };
    let mut parser = tree_sitter::Parser::new();
    let mut resolver = Resolver::new(&root);
    while let Some(project) = queue.pop_first() {
        if visited.len() >= 500 {
            return Err("project graph config limit exceeded".into());
        }
        let project = config::checked(&project, &root)?;
        if !visited.insert(project.clone()) {
            continue;
        }
        let name = relative(&root, &project)?;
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
        let mut parsed = BTreeSet::new();
        while let Some(path) = pending.pop_front() {
            if report.sources.len() >= 200_000 || report.dependencies.len() >= 500_000 {
                return Err("native module graph record limit exceeded".into());
            }
            if !parsed.insert(path.clone()) {
                continue;
            }
            let source_name = relative(&root, &path)?;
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
        report.projects.push(Project {
            path: name,
            roots: roots_report,
            references: references_report,
        });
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
