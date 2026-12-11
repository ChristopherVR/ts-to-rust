// Rust host: the module generated from ts/package-parts.ts contains @xmldom/xmldom's DOM and
// XMLSerializer, compiled from the package's own JavaScript source.
// Generated code: keep it as emitted, and allow the runtime helpers and TypeScript-named
// re-exports this host does not use.
#[rustfmt::skip]
#[allow(dead_code, unused_imports)]
#[path = "../../generated/package_parts.rs"]
mod package_parts;

use package_parts::{__tsr_error::Error, Part};
use std::time::Instant;

fn utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn part(name: &str, content_type: &str) -> Part {
    Part {
        name: utf16(name),
        content_type: utf16(content_type),
    }
}

fn main() -> Result<(), Error> {
    let word = package_parts::word_package(utf16("Quarterly report: Q3 & Q4"))?;
    println!("{}", String::from_utf16_lossy(&word));
    println!();
    println!("[Content_Types].xml of a workbook");
    let parts = [
        part(
            "/xl/workbook.xml",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
        ),
        part(
            "/xl/worksheets/sheet1.xml",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
        ),
    ];
    println!(
        "{}",
        String::from_utf16_lossy(&package_parts::content_types(&parts)?)
    );
    println!();
    println!("word/document.xml with two paragraphs");
    println!("{}", String::from_utf16_lossy(&package_parts::document_part(2.0)?));

    if std::env::args().any(|arg| arg == "--bench") {
        // 20,000 paragraphs (180,000 nodes) built and serialized; best of five.
        let mut fastest = f64::INFINITY;
        let mut xml = Vec::new();
        for _ in 0..5 {
            let start = Instant::now();
            xml = package_parts::document_part(20000.0)?;
            fastest = fastest.min(start.elapsed().as_secs_f64() * 1000.0);
        }
        let ending = String::from_utf16_lossy(&xml[xml.len() - 60..]);
        println!("{} characters, ending {ending}", xml.len());
        eprintln!("document.xml 20,000 paragraphs {fastest:>7.1} ms");
    }
    Ok(())
}

// The embedding program chooses the allocator: mimalloc by default (the `mimalloc` feature),
// the system allocator with `--no-default-features`.
#[cfg(feature = "mimalloc")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;
