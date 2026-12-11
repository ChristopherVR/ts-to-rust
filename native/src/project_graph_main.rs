mod project_graph;

use std::path::PathBuf;
use std::{env, fs, process::ExitCode};

fn run() -> Result<bool, String> {
    let mut arguments = env::args_os().skip(1);
    let mut root = None;
    let mut report = None;
    let mut projects = Vec::new();
    let mut entry = None;
    let mut output = None;
    let mut legacy_browser = None;
    let mut workspace_sources = None;
    while let Some(argument) = arguments.next() {
        let slot = match argument.to_str() {
            Some("--project") => {
                projects.push(PathBuf::from(
                    arguments.next().ok_or("missing --project path")?,
                ));
                continue;
            }
            Some("--legacy-browser-platform") => {
                if legacy_browser.is_some() {
                    return Err("duplicate --legacy-browser-platform".into());
                }
                match arguments
                    .next()
                    .as_deref()
                    .and_then(std::ffi::OsStr::to_str)
                {
                    Some("node") => legacy_browser = Some(project_graph::LegacyBrowserPolicy::Node),
                    _ => return Err("--legacy-browser-platform expects node".into()),
                }
                continue;
            }
            Some("--workspace-source-map") => &mut workspace_sources,
            Some("--root") => &mut root,
            Some("--report") => &mut report,
            Some("--entry") => &mut entry,
            Some("--output") => &mut output,
            Some("--help") => {
                println!(
                    "Usage: ts-to-rust-graph --root <dir> --project <tsconfig> [--project ...] [--report <new.json>] [--legacy-browser-platform node] [--workspace-source-map <json>]"
                );
                println!(
                    "       ts-to-rust-graph --root <dir> --project <tsconfig> --entry <file.ts|file.mts> [--output <new.rs>]"
                );
                return Ok(true);
            }
            _ => return Err(format!("unknown argument: {}", argument.to_string_lossy())),
        };
        if slot.is_some() {
            return Err(format!(
                "duplicate argument: {}",
                argument.to_string_lossy()
            ));
        }
        *slot = Some(PathBuf::from(
            arguments.next().ok_or("missing option path")?,
        ));
    }
    let root = root.ok_or("missing --root")?;
    if let Some(entry) = entry {
        if projects.len() != 1 || report.is_some() {
            return Err("scalar compilation needs one --project and does not use --report".into());
        }
        if legacy_browser.is_some() {
            return Err("--legacy-browser-platform only applies to graph discovery".into());
        }
        if workspace_sources.is_some() {
            return Err("--workspace-source-map only applies to graph discovery".into());
        }
        let rust = project_graph::scalar::compile(&root, &projects[0], &entry)?;
        write_output(output, rust.as_bytes())?;
        return Ok(true);
    }
    if output.is_some() {
        return Err("--output requires a scalar --entry".into());
    }
    let graph = project_graph::discover(
        &root,
        projects,
        legacy_browser.unwrap_or_default(),
        workspace_sources.as_deref(),
    )?;
    let mut data = serde_json::to_vec_pretty(&graph).map_err(|error| error.to_string())?;
    data.push(b'\n');
    write_output(report, &data)?;
    Ok(graph.is_complete())
}

fn write_output(path: Option<PathBuf>, data: &[u8]) -> Result<(), String> {
    use std::io::Write;
    if let Some(path) = path {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|error| error.to_string())?;
        if let Err(error) = file.write_all(data) {
            drop(file);
            let _ = fs::remove_file(path);
            return Err(error.to_string());
        }
        Ok(())
    } else {
        std::io::stdout()
            .lock()
            .write_all(data)
            .map_err(|error| error.to_string())
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(2)
        }
    }
}
