use serde_json::{Map, Value};
use std::sync::OnceLock;

type Version = [u64; 3];

/// The checker version this compiler supports, embedded so graph resolution needs no Node runtime.
fn checker_version() -> Version {
    static VERSION: OnceLock<Version> = OnceLock::new();
    *VERSION.get_or_init(|| {
        let metadata: Value = serde_json::from_str(include_str!("../../../package.json"))
            .expect("compiler package metadata must be valid JSON");
        let pin = metadata["dependencies"]["typescript"]
            .as_str()
            .expect("TypeScript checker must be pinned");
        let (version, length) = version_prefix(pin).expect("invalid TypeScript checker pin");
        assert_eq!(length, 3, "TypeScript checker pin must be an exact version");
        version
    })
}

fn version_prefix(text: &str) -> Option<(Version, usize)> {
    let mut version = [0; 3];
    let mut count = 0;
    for piece in text.split('.') {
        if piece.is_empty() || count == 3 || !piece.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        version[count] = piece.parse().ok()?;
        count += 1;
    }
    Some((version, count))
}

fn prefix_end(mut version: Version, length: usize) -> Option<Version> {
    version[length - 1] = version[length - 1].checked_add(1)?;
    Some(version)
}

fn comparator(text: &str, actual: Version) -> Option<bool> {
    let (op, value) = [">=", "<=", ">", "<", "=", "^", "~"]
        .into_iter()
        .find_map(|op| text.strip_prefix(op).map(|value| (op, value)))
        .unwrap_or(("", text));
    let (lower, length) = range_operand(value)?;
    if length == 0 {
        return Some(!matches!(op, "<" | ">"));
    }
    Some(match op {
        ">=" => actual >= lower,
        "<" => actual < lower,
        ">" if length == 3 => actual > lower,
        ">" => actual >= prefix_end(lower, length)?,
        "<=" if length == 3 => actual <= lower,
        "<=" => actual < prefix_end(lower, length)?,
        "^" => {
            let boundary = lower
                .iter()
                .position(|&part| part != 0)
                .map_or(length, |i| i + 1);
            let mut upper = lower;
            upper[boundary..].fill(0);
            actual >= lower && actual < prefix_end(upper, boundary)?
        }
        "~" => {
            let boundary = length.min(2);
            let mut upper = lower;
            upper[boundary..].fill(0);
            actual >= lower && actual < prefix_end(upper, boundary)?
        }
        _ if length == 3 => actual == lower,
        _ => actual >= lower && actual < prefix_end(lower, length)?,
    })
}

fn range_operand(text: &str) -> Option<(Version, usize)> {
    let mut prefix = Vec::new();
    let mut wildcard = false;
    for (index, piece) in text.split('.').enumerate() {
        if index >= 3 || piece.is_empty() {
            return None;
        }
        if matches!(piece, "*" | "x" | "X") {
            wildcard = true;
        } else if !piece.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        } else if !wildcard {
            prefix.push(piece);
        }
    }
    if prefix.is_empty() {
        Some(([0; 3], 0))
    } else {
        version_prefix(&prefix.join("."))
    }
}

fn matches_range(range: &str, actual: Version) -> Option<bool> {
    if range.trim().is_empty() {
        return Some(true);
    }
    let mut matches = false;
    let range = range.trim();
    for branch in range.strip_suffix("||").unwrap_or(range).split("||") {
        if branch.trim().is_empty() {
            return None;
        }
        let mut words = branch.split_ascii_whitespace().peekable();
        let mut branch_matches = true;
        while let Some(expression) = words.next() {
            if words.next_if_eq(&"-").is_some() {
                let (lower, _) = range_operand(expression)?;
                let (upper, precision) = range_operand(words.next()?)?;
                branch_matches &= actual >= lower
                    && match precision {
                        0 => true,
                        3 => actual <= upper,
                        _ => actual < prefix_end(upper, precision)?,
                    };
            } else {
                branch_matches &= comparator(expression, actual)?;
            }
        }
        matches |= branch_matches;
    }
    Some(matches)
}

pub(super) fn version_paths(value: &Value) -> Result<Option<&Map<String, Value>>, String> {
    let versions = value.as_object().ok_or("typesVersions must be an object")?;
    for (range, paths) in versions {
        let matches = matches_range(range, checker_version())
            .ok_or_else(|| format!("unsupported typesVersions range: {range}"))?;
        if matches {
            return paths
                .as_object()
                .map(Some)
                .ok_or_else(|| "typesVersions paths must be an object".into());
        }
    }
    Ok(None)
}

/// TypeScript picks the first matching wildcard when the prefix lengths tie.
pub(super) fn declaration_mapping<'a, 'b>(
    paths: &'a Map<String, Value>,
    request: &'b str,
) -> Option<(&'a Value, &'b str)> {
    if let Some(exact) = paths.get(request) {
        return Some((exact, ""));
    }
    let mut best = None;
    for (key, target) in paths {
        let Some((prefix, suffix)) = key.split_once('*') else {
            continue;
        };
        if suffix.contains('*') || best.is_some_and(|(length, _, _)| length >= prefix.len()) {
            continue;
        }
        if let Some(capture) = request
            .strip_prefix(prefix)
            .and_then(|value| value.strip_suffix(suffix))
        {
            best = Some((prefix.len(), target, capture));
        }
    }
    best.map(|(_, target, capture)| (target, capture))
}

#[cfg(test)]
mod tests {
    use super::matches_range;

    #[test]
    fn npm_style_partial_comparators_and_ordered_alternatives() {
        for (range, expected) in [
            ("<=5.7", false),
            (">=4.1", true),
            ("<6", true),
            ("5.x", true),
            (">5.9", false),
            ("^5.2.0", true),
            ("~5.8", false),
            ("^0.9 || >=5.9 <6", true),
            ("5.9.3", true),
            ("5.8 - 5.9", true),
            ("5.x.x", true),
            (">*", false),
            (">= 5.9", false),
        ] {
            let observed = matches_range(range, [5, 9, 3]);
            assert_eq!(
                observed,
                if range == ">= 5.9" {
                    None
                } else {
                    Some(expected)
                },
                "{range}"
            );
        }
    }
}
