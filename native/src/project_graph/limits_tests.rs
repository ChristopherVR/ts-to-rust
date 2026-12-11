use super::{Limits, discover_with_limits};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

static ID: AtomicUsize = AtomicUsize::new(0);

struct GraphInput(PathBuf);

impl GraphInput {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "tsr-limit-{}-{}",
            std::process::id(),
            ID.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        for (name, content) in [
            (
                "main.json",
                r#"{"files":["a.ts","b.ts"],"references":[{"path":"later.json"}]}"#,
            ),
            ("later.json", r#"{"files":["c.ts"]}"#),
            ("a.ts", "import './c.js';\nimport './d.js';"),
            ("b.ts", "export {};"),
            ("c.ts", "export {};"),
            ("d.ts", "export {};"),
        ] {
            fs::write(root.join(name), content).unwrap();
        }
        Self(root)
    }
}

impl Drop for GraphInput {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn a_truncated_graph_keeps_complete_rows_and_identifies_the_first_omission() {
    let input = GraphInput::new();
    for (limits, first_missing, kind, retained_sources, retained_edges, projects) in [
        (
            Limits {
                projects: 2,
                sources: 1,
                dependencies: 2,
            },
            "b.ts",
            "source count",
            1,
            2,
            1,
        ),
        (
            Limits {
                projects: 2,
                sources: 4,
                dependencies: 1,
            },
            "a.ts",
            "dependency count",
            0,
            0,
            1,
        ),
        (
            Limits {
                projects: 1,
                sources: 4,
                dependencies: 2,
            },
            "later.json",
            "project count",
            4,
            2,
            1,
        ),
    ] {
        let report = discover_with_limits(
            &input.0,
            vec!["main.json".into()],
            limits,
            Default::default(),
            None,
        )
        .unwrap();
        assert!(!report.is_complete());
        let report = serde_json::to_value(report).unwrap();
        assert_eq!(report["status"], "blocked");
        assert_eq!(report["truncated"], true);
        assert_eq!(report["projects"].as_array().unwrap().len(), projects);
        assert_eq!(
            report["sources"].as_array().unwrap().len(),
            retained_sources
        );
        assert_eq!(
            report["dependencies"].as_array().unwrap().len(),
            retained_edges
        );
        assert_eq!(report["diagnostics"][0]["path"], first_missing);
        assert!(
            report["diagnostics"][0]["message"]
                .as_str()
                .unwrap()
                .contains(kind)
        );
    }
}

#[test]
fn a_graph_that_fits_exactly_is_not_truncated() {
    let input = GraphInput::new();
    let limits = Limits {
        projects: 2,
        sources: 5,
        dependencies: 2,
    };
    let report = discover_with_limits(
        &input.0,
        vec!["main.json".into(), input.0.join(".").join("main.json")],
        limits,
        Default::default(),
        None,
    )
    .unwrap();
    assert!(report.is_complete());
    let report = serde_json::to_value(report).unwrap();
    assert_eq!(report["sources"].as_array().unwrap().len(), 5);
    assert_eq!(report["dependencies"].as_array().unwrap().len(), 2);
    assert!(report.get("truncated").is_none());
}
