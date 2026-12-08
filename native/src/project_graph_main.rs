mod project_graph;

use std::path::PathBuf;
use std::{env, fs, process::ExitCode};

fn run() -> Result<bool, String> {
    let mut arguments = env::args_os().skip(1);
    let mut root = None;
    let mut report = None;
    let mut projects = Vec::new();
    while let Some(argument) = arguments.next() {
        let slot = match argument.to_str() {
            Some("--project") => {
                projects.push(PathBuf::from(
                    arguments.next().ok_or("missing --project path")?,
                ));
                continue;
            }
            Some("--root") => &mut root,
            Some("--report") => &mut report,
            Some("--help") => {
                println!(
                    "Usage: ts-to-rust-graph --root <dir> --project <tsconfig> [--project ...] [--report <new.json>]"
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
    let graph = project_graph::discover(&root.ok_or("missing --root")?, projects)?;
    let data = serde_json::to_vec_pretty(&graph).map_err(|error| error.to_string())?;
    if let Some(path) = report {
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(|error| error.to_string())?;
        file.write_all(&data)
            .and_then(|()| file.write_all(b"\n"))
            .map_err(|error| error.to_string())?;
    } else {
        println!(
            "{}",
            String::from_utf8(data).map_err(|error| error.to_string())?
        );
    }
    Ok(graph.is_complete())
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
