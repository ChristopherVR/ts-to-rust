/// `node:path`: the POSIX and Windows variants and the platform's default, embedded in generated
/// code that uses them (see docs/language/host-apis.md).
///
/// A line-by-line port of Node.js 24's `lib/path.js` over strings of UTF-16 code units, so the
/// results are Node.js's for every input (including its handling of Windows device names and
/// lone surrogates). `variant` is 0 for `path.posix`, 1 for `path.win32` and 2 for the default,
/// which is Windows's on Windows. `resolve` reads the current directory (and on Windows the
/// per-drive `=C:` environment variables) as Node.js does. Std only.
pub mod __tsr_host_path {
    #![allow(dead_code)]

    use ::std::string::String;
    use ::std::vec::Vec;

    const SLASH: u16 = b'/' as u16;
    const BACKSLASH: u16 = b'\\' as u16;
    const DOT: u16 = b'.' as u16;
    const COLON: u16 = b':' as u16;
    const QUESTION: u16 = b'?' as u16;

    fn windows(variant: u32) -> bool {
        variant == 1 || (variant == 2 && cfg!(windows))
    }

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn concat(parts: &[&[u16]]) -> Vec<u16> {
        parts.concat()
    }

    /// `charCodeAt`: 0 past the end (NaN in JavaScript, which equals none of the characters
    /// compared with).
    fn at(path: &[u16], index: usize) -> u16 {
        path.get(index).copied().unwrap_or(0)
    }

    fn is_separator(code: u16) -> bool {
        code == SLASH || code == BACKSLASH
    }

    fn is_posix_separator(code: u16) -> bool {
        code == SLASH
    }

    fn is_device_root(code: u16) -> bool {
        (u16::from(b'A')..=u16::from(b'Z')).contains(&code)
            || (u16::from(b'a')..=u16::from(b'z')).contains(&code)
    }

    /// `indexOf(unit, from)`.
    fn index_of(path: &[u16], unit: u16, from: usize) -> Option<usize> {
        path.iter()
            .skip(from)
            .position(|&code| code == unit)
            .map(|index| index + from)
    }

    /// `slice(start, end)` with JavaScript's negative indices.
    fn slice(path: &[u16], start: isize, end: isize) -> &[u16] {
        let len = path.len() as isize;
        let clamp = |index: isize| {
            if index < 0 {
                (len + index).max(0)
            } else {
                index.min(len)
            }
        };
        let (start, end) = (clamp(start), clamp(end));
        if start >= end {
            &[]
        } else {
            &path[start as usize..end as usize]
        }
    }

    /// `toLowerCase` or `toUpperCase` of a string of code units: each run of well-formed text is
    /// mapped as a whole (as Unicode's final sigma rule needs) and lone surrogates are kept.
    fn change_case(text: &[u16], upper: bool) -> Vec<u16> {
        let mut out = Vec::with_capacity(text.len());
        let mut run = String::new();
        let flush = |run: &mut String, out: &mut Vec<u16>| {
            let mapped = if upper {
                run.to_uppercase()
            } else {
                run.to_lowercase()
            };
            out.extend(mapped.encode_utf16());
            run.clear();
        };
        for item in char::decode_utf16(text.iter().copied()) {
            match item {
                Ok(character) => run.push(character),
                Err(error) => {
                    flush(&mut run, &mut out);
                    out.push(error.unpaired_surrogate());
                }
            }
        }
        flush(&mut run, &mut out);
        out
    }

    fn lower(text: &[u16]) -> Vec<u16> {
        change_case(text, false)
    }

    const RESERVED_NAMES: &[&str] = &[
        "CON",
        "PRN",
        "AUX",
        "NUL",
        "COM1",
        "COM2",
        "COM3",
        "COM4",
        "COM5",
        "COM6",
        "COM7",
        "COM8",
        "COM9",
        "LPT1",
        "LPT2",
        "LPT3",
        "LPT4",
        "LPT5",
        "LPT6",
        "LPT7",
        "LPT8",
        "LPT9",
        "COM\u{b9}",
        "COM\u{b2}",
        "COM\u{b3}",
        "LPT\u{b9}",
        "LPT\u{b2}",
        "LPT\u{b3}",
    ];

    /// `isWindowsReservedName(path, colonIndex)` (-1 for no colon slices off the last unit, as
    /// Node.js's does).
    fn is_reserved_name(path: &[u16], colon_index: isize) -> bool {
        let device = change_case(slice(path, 0, colon_index), true);
        RESERVED_NAMES.iter().any(|name| units(name) == device)
    }

    fn colon_index(path: &[u16]) -> isize {
        index_of(path, COLON, 0).map_or(-1, |index| index as isize)
    }

    fn normalize_string(
        path: &[u16],
        allow_above_root: bool,
        separator: u16,
        is_separator: fn(u16) -> bool,
    ) -> Vec<u16> {
        let mut res: Vec<u16> = Vec::new();
        let mut last_segment_length = 0_usize;
        let mut last_slash: isize = -1;
        let mut dots = 0_i32;
        let mut code = 0_u16;
        let mut i = 0_usize;
        while i <= path.len() {
            if i < path.len() {
                code = path[i];
            } else if is_separator(code) {
                break;
            } else {
                code = SLASH;
            }
            if is_separator(code) {
                if last_slash == i as isize - 1 || dots == 1 {
                    // Nothing to do.
                } else if dots == 2 {
                    if res.len() < 2
                        || last_segment_length != 2
                        || res[res.len() - 1] != DOT
                        || res[res.len() - 2] != DOT
                    {
                        if res.len() > 2 {
                            let last_slash_index =
                                res.len() as isize - last_segment_length as isize - 1;
                            if last_slash_index == -1 {
                                res.clear();
                                last_segment_length = 0;
                            } else {
                                res.truncate(last_slash_index as usize);
                                let last = res.iter().rposition(|&unit| unit == separator);
                                last_segment_length = match last {
                                    Some(last) => res.len() - 1 - last,
                                    None => res.len(),
                                };
                            }
                            last_slash = i as isize;
                            dots = 0;
                            i += 1;
                            continue;
                        } else if !res.is_empty() {
                            res.clear();
                            last_segment_length = 0;
                            last_slash = i as isize;
                            dots = 0;
                            i += 1;
                            continue;
                        }
                    }
                    if allow_above_root {
                        if !res.is_empty() {
                            res.push(separator);
                        }
                        res.extend_from_slice(&[DOT, DOT]);
                        last_segment_length = 2;
                    }
                } else {
                    let segment = &path[(last_slash + 1) as usize..i];
                    if !res.is_empty() {
                        res.push(separator);
                    }
                    res.extend_from_slice(segment);
                    last_segment_length = (i as isize - last_slash - 1) as usize;
                }
                last_slash = i as isize;
                dots = 0;
            } else if code == DOT && dots != -1 {
                dots += 1;
            } else {
                dots = -1;
            }
            i += 1;
        }
        res
    }

    /// `process.cwd()` as a string of code units.
    fn cwd() -> Vec<u16> {
        let directory = match ::std::env::current_dir() {
            Ok(directory) => directory,
            Err(error) => ::std::panic!("process.cwd() failed: {error}"),
        };
        #[cfg(windows)]
        {
            use ::std::os::windows::ffi::OsStrExt;
            directory.as_os_str().encode_wide().collect()
        }
        #[cfg(not(windows))]
        {
            units(&directory.to_string_lossy())
        }
    }

    /// `process.env[name]` (undefined for an unset variable).
    fn env(name: &[u16]) -> Option<Vec<u16>> {
        let name = String::from_utf16_lossy(name);
        if name.is_empty() || name[1..].contains('=') || name.contains('\0') {
            return None;
        }
        let value = ::std::env::var_os(name)?;
        #[cfg(windows)]
        {
            use ::std::os::windows::ffi::OsStrExt;
            Some(value.encode_wide().collect())
        }
        #[cfg(not(windows))]
        {
            Some(units(&value.to_string_lossy()))
        }
    }

    fn posix_cwd() -> Vec<u16> {
        let cwd = cwd();
        if cfg!(windows) {
            let cwd: Vec<u16> = cwd
                .iter()
                .map(|&unit| if unit == BACKSLASH { SLASH } else { unit })
                .collect();
            let start = index_of(&cwd, SLASH, 0).map_or(-1, |index| index as isize);
            return slice(&cwd, start, cwd.len() as isize).to_vec();
        }
        cwd
    }

    /// The root of a UNC path's `\\server\share` part as `win32.resolve` and `parse` read it:
    /// the index after the share, if the path has one.
    fn unc_parts(path: &[u16]) -> Option<(usize, usize, usize)> {
        let len = path.len();
        let mut j = 2;
        let mut last = j;
        while j < len && !is_separator(path[j]) {
            j += 1;
        }
        if j < len && j != last {
            let first_end = j;
            last = j;
            while j < len && is_separator(path[j]) {
                j += 1;
            }
            if j < len && j != last {
                last = j;
                while j < len && !is_separator(path[j]) {
                    j += 1;
                }
                return Some((first_end, last, j));
            }
        }
        None
    }

    fn win32_resolve(args: &[Vec<u16>]) -> Vec<u16> {
        let mut resolved_device: Vec<u16> = Vec::new();
        let mut resolved_tail: Vec<u16> = Vec::new();
        let mut resolved_absolute = false;
        let mut i = args.len() as isize - 1;
        while i >= -1 {
            let path: Vec<u16>;
            if i >= 0 {
                path = args[i as usize].clone();
                if path.is_empty() {
                    i -= 1;
                    continue;
                }
            } else if resolved_device.is_empty() {
                let cwd = cwd();
                if (args.is_empty()
                    || (args.len() == 1 && (args[0].is_empty() || args[0] == [DOT])))
                    && is_separator(at(&cwd, 0))
                {
                    if !cfg!(windows) {
                        return cwd
                            .iter()
                            .map(|&unit| if unit == SLASH { BACKSLASH } else { unit })
                            .collect();
                    }
                    return cwd;
                }
                path = cwd;
            } else {
                let mut name = units("=");
                name.extend_from_slice(&resolved_device);
                let mut candidate = match env(&name) {
                    Some(value) if !value.is_empty() => value,
                    _ => cwd(),
                };
                if lower(slice(&candidate, 0, 2)) != lower(&resolved_device)
                    && at(&candidate, 2) == BACKSLASH
                {
                    candidate = concat(&[&resolved_device, &[BACKSLASH]]);
                }
                path = candidate;
            }

            let len = path.len();
            let mut root_end = 0;
            let mut device: Vec<u16> = Vec::new();
            let mut is_absolute = false;
            let code = at(&path, 0);
            if len == 1 {
                if is_separator(code) {
                    root_end = 1;
                    is_absolute = true;
                }
            } else if is_separator(code) {
                is_absolute = true;
                if is_separator(at(&path, 1)) {
                    if let Some((first_end, last, j)) = unc_parts(&path)
                        && (j == len || j != last)
                    {
                        let first_part = &path[2..first_end];
                        if first_part != [DOT] && first_part != [QUESTION] {
                            device = concat(&[
                                &[BACKSLASH, BACKSLASH],
                                first_part,
                                &[BACKSLASH],
                                &path[last..j],
                            ]);
                            root_end = j;
                        } else {
                            device = concat(&[&[BACKSLASH, BACKSLASH], first_part]);
                            root_end = 4;
                        }
                    }
                } else {
                    root_end = 1;
                }
            } else if is_device_root(code) && at(&path, 1) == COLON {
                device = path[..2].to_vec();
                root_end = 2;
                if len > 2 && is_separator(at(&path, 2)) {
                    is_absolute = true;
                    root_end = 3;
                }
            }

            if !device.is_empty() {
                if !resolved_device.is_empty() {
                    if lower(&device) != lower(&resolved_device) {
                        i -= 1;
                        continue;
                    }
                } else {
                    resolved_device = device;
                }
            }

            if resolved_absolute {
                if !resolved_device.is_empty() {
                    break;
                }
            } else {
                let rest = slice(&path, root_end as isize, len as isize);
                resolved_tail = concat(&[rest, &[BACKSLASH], &resolved_tail]);
                resolved_absolute = is_absolute;
                if is_absolute && !resolved_device.is_empty() {
                    break;
                }
            }
            i -= 1;
        }

        let tail = normalize_string(&resolved_tail, !resolved_absolute, BACKSLASH, is_separator);
        if resolved_absolute {
            return concat(&[&resolved_device, &[BACKSLASH], &tail]);
        }
        let out = concat(&[&resolved_device, &tail]);
        if out.is_empty() { units(".") } else { out }
    }

    fn win32_normalize(path: &[u16]) -> Vec<u16> {
        let len = path.len();
        if len == 0 {
            return units(".");
        }
        let mut root_end = 0;
        let mut device: Option<Vec<u16>> = None;
        let mut is_absolute = false;
        let code = path[0];
        if len == 1 {
            return if is_posix_separator(code) {
                units("\\")
            } else {
                path.to_vec()
            };
        }
        if is_separator(code) {
            is_absolute = true;
            if is_separator(path[1]) {
                if let Some((first_end, last, j)) = unc_parts(path)
                    && (j == len || j != last)
                {
                    let first_part = &path[2..first_end];
                    if first_part == [DOT] || first_part == [QUESTION] {
                        device = Some(concat(&[&[BACKSLASH, BACKSLASH], first_part]));
                        root_end = 4;
                        let colon = colon_index(path);
                        let possible = slice(path, 4, colon + 1);
                        if is_reserved_name(possible, possible.len() as isize - 1) {
                            device = Some(concat(&[&units("\\\\?\\"), possible]));
                            root_end = 4 + possible.len();
                        }
                    } else if j == len {
                        return concat(&[
                            &[BACKSLASH, BACKSLASH],
                            first_part,
                            &[BACKSLASH],
                            &path[last..],
                            &[BACKSLASH],
                        ]);
                    } else {
                        device = Some(concat(&[
                            &[BACKSLASH, BACKSLASH],
                            first_part,
                            &[BACKSLASH],
                            &path[last..j],
                        ]));
                        root_end = j;
                    }
                }
            } else {
                root_end = 1;
            }
        } else {
            let colon = colon_index(path);
            if colon > 0 {
                if is_device_root(code) && colon == 1 {
                    device = Some(path[..2].to_vec());
                    root_end = 2;
                    if len > 2 && is_separator(path[2]) {
                        is_absolute = true;
                        root_end = 3;
                    }
                } else if is_reserved_name(path, colon) {
                    device = Some(path[..colon as usize + 1].to_vec());
                    root_end = colon as usize + 1;
                }
            }
        }

        let mut tail = if root_end < len {
            normalize_string(&path[root_end..], !is_absolute, BACKSLASH, is_separator)
        } else {
            Vec::new()
        };
        if tail.is_empty() && !is_absolute {
            tail = units(".");
        }
        if !tail.is_empty() && is_separator(path[len - 1]) {
            tail.push(BACKSLASH);
        }
        if !is_absolute && device.is_none() && path.contains(&COLON) {
            if tail.len() >= 2 && is_device_root(tail[0]) && tail[1] == COLON {
                return concat(&[&units(".\\"), &tail]);
            }
            let mut index = index_of(path, COLON, 0);
            while let Some(at_colon) = index {
                if at_colon == len - 1 || is_separator(path[at_colon + 1]) {
                    return concat(&[&units(".\\"), &tail]);
                }
                index = index_of(path, COLON, at_colon + 1);
            }
        }
        if is_reserved_name(path, colon_index(path)) {
            return concat(&[&units(".\\"), device.as_deref().unwrap_or(&[]), &tail]);
        }
        match device {
            None if is_absolute => concat(&[&[BACKSLASH], &tail]),
            None => tail,
            Some(device) if is_absolute => concat(&[&device, &[BACKSLASH], &tail]),
            Some(device) => concat(&[&device, &tail]),
        }
    }

    fn win32_is_absolute(path: &[u16]) -> bool {
        let len = path.len();
        if len == 0 {
            return false;
        }
        let code = path[0];
        is_separator(code)
            || (len > 2 && is_device_root(code) && path[1] == COLON && is_separator(path[2]))
    }

    fn win32_join(args: &[Vec<u16>]) -> Vec<u16> {
        let parts: Vec<&[u16]> = args
            .iter()
            .filter(|arg| !arg.is_empty())
            .map(Vec::as_slice)
            .collect();
        if parts.is_empty() {
            return units(".");
        }
        let first_part = parts[0];
        let mut joined = parts.join(&BACKSLASH);
        let mut needs_replace = true;
        let mut slash_count = 0;
        if is_separator(at(first_part, 0)) {
            slash_count += 1;
            let first_len = first_part.len();
            if first_len > 1 && is_separator(first_part[1]) {
                slash_count += 1;
                if first_len > 2 {
                    if is_separator(first_part[2]) {
                        slash_count += 1;
                    } else {
                        needs_replace = false;
                    }
                }
            }
        }
        if needs_replace {
            while slash_count < joined.len() && is_separator(joined[slash_count]) {
                slash_count += 1;
            }
            if slash_count >= 2 {
                joined = concat(&[&[BACKSLASH], &joined[slash_count..]]);
            }
        }
        // The parts between backslashes (empty ones skipped), checked for device names.
        let reserved = joined
            .split(|&unit| unit == BACKSLASH)
            .filter(|part| !part.is_empty())
            .any(|part| {
                index_of(part, COLON, 0).is_some_and(|colon| is_reserved_name(part, colon as isize))
            });
        if reserved {
            return joined
                .iter()
                .map(|&unit| if unit == SLASH { BACKSLASH } else { unit })
                .collect();
        }
        win32_normalize(&joined)
    }

    fn win32_relative(from: &[u16], to: &[u16]) -> Vec<u16> {
        if from == to {
            return Vec::new();
        }
        let from_orig = win32_resolve(&[from.to_vec()]);
        let to_orig = win32_resolve(&[to.to_vec()]);
        if from_orig == to_orig {
            return Vec::new();
        }
        let from = lower(&from_orig);
        let to = lower(&to_orig);
        if from == to {
            return Vec::new();
        }

        if from_orig.len() != from.len() || to_orig.len() != to.len() {
            let mut from_split: Vec<&[u16]> = from_orig.split(|&unit| unit == BACKSLASH).collect();
            let mut to_split: Vec<&[u16]> = to_orig.split(|&unit| unit == BACKSLASH).collect();
            if from_split.last().is_some_and(|last| last.is_empty()) {
                from_split.pop();
            }
            if to_split.last().is_some_and(|last| last.is_empty()) {
                to_split.pop();
            }
            let from_len = from_split.len();
            let to_len = to_split.len();
            let length = from_len.min(to_len);
            let mut i = 0;
            while i < length {
                if lower(from_split[i]) != lower(to_split[i]) {
                    break;
                }
                i += 1;
            }
            if i == 0 {
                return to_orig;
            }
            if i == length {
                if to_len > length {
                    return to_split[i..].join(&BACKSLASH);
                }
                if from_len > length {
                    let mut out = units("..\\").repeat(from_len - 1 - i);
                    out.extend(units(".."));
                    return out;
                }
                return Vec::new();
            }
            let mut out = units("..\\").repeat(from_len - i);
            out.extend(to_split[i..].join(&BACKSLASH));
            return out;
        }

        let mut from_start = 0;
        while from_start < from.len() && from[from_start] == BACKSLASH {
            from_start += 1;
        }
        let mut from_end = from.len();
        while from_end as isize - 1 > from_start as isize && from[from_end - 1] == BACKSLASH {
            from_end -= 1;
        }
        let from_len = from_end - from_start;
        let mut to_start = 0;
        while to_start < to.len() && to[to_start] == BACKSLASH {
            to_start += 1;
        }
        let mut to_end = to.len();
        while to_end as isize - 1 > to_start as isize && to[to_end - 1] == BACKSLASH {
            to_end -= 1;
        }
        let to_len = to_end - to_start;

        let length = from_len.min(to_len);
        let mut last_common_sep: isize = -1;
        let mut i = 0;
        while i < length {
            let from_code = from[from_start + i];
            if from_code != to[to_start + i] {
                break;
            } else if from_code == BACKSLASH {
                last_common_sep = i as isize;
            }
            i += 1;
        }
        if i != length {
            if last_common_sep == -1 {
                return to_orig;
            }
        } else {
            if to_len > length {
                if at(&to, to_start + i) == BACKSLASH {
                    return slice(
                        &to_orig,
                        (to_start + i + 1) as isize,
                        to_orig.len() as isize,
                    )
                    .to_vec();
                }
                if i == 2 {
                    return slice(&to_orig, (to_start + i) as isize, to_orig.len() as isize)
                        .to_vec();
                }
            }
            if from_len > length {
                if at(&from, from_start + i) == BACKSLASH {
                    last_common_sep = i as isize;
                } else if i == 2 {
                    last_common_sep = 3;
                }
            }
            if last_common_sep == -1 {
                last_common_sep = 0;
            }
        }

        let mut out: Vec<u16> = Vec::new();
        let mut index = from_start as isize + last_common_sep + 1;
        while index <= from_end as isize {
            if index == from_end as isize || from[index as usize] == BACKSLASH {
                if out.is_empty() {
                    out.extend(units(".."));
                } else {
                    out.extend(units("\\.."));
                }
            }
            index += 1;
        }
        let mut to_start = to_start as isize + last_common_sep;
        if !out.is_empty() {
            out.extend_from_slice(slice(&to_orig, to_start, to_end as isize));
            return out;
        }
        if to_start >= 0 && at(&to_orig, to_start as usize) == BACKSLASH {
            to_start += 1;
        }
        slice(&to_orig, to_start, to_end as isize).to_vec()
    }

    fn win32_to_namespaced_path(path: &[u16]) -> Vec<u16> {
        if path.is_empty() {
            return Vec::new();
        }
        let resolved = win32_resolve(&[path.to_vec()]);
        if resolved.len() <= 2 {
            return path.to_vec();
        }
        if resolved[0] == BACKSLASH {
            if resolved[1] == BACKSLASH {
                let code = resolved[2];
                if code != QUESTION && code != DOT {
                    return concat(&[&units("\\\\?\\UNC\\"), &resolved[2..]]);
                }
            }
        } else if is_device_root(resolved[0]) && resolved[1] == COLON && resolved[2] == BACKSLASH {
            return concat(&[&units("\\\\?\\"), &resolved]);
        }
        resolved
    }

    fn win32_dirname(path: &[u16]) -> Vec<u16> {
        let len = path.len();
        if len == 0 {
            return units(".");
        }
        let mut root_end: isize = -1;
        let mut offset = 0;
        let code = path[0];
        if len == 1 {
            return if is_separator(code) {
                path.to_vec()
            } else {
                units(".")
            };
        }
        if is_separator(code) {
            root_end = 1;
            offset = 1;
            if is_separator(path[1])
                && let Some((_, last, j)) = unc_parts(path)
            {
                if j == len {
                    return path.to_vec();
                }
                if j != last {
                    root_end = j as isize + 1;
                    offset = j + 1;
                }
            }
        } else if is_device_root(code) && path[1] == COLON {
            root_end = if len > 2 && is_separator(path[2]) {
                3
            } else {
                2
            };
            offset = root_end as usize;
        }

        let mut end: isize = -1;
        let mut matched_slash = true;
        let mut i = len as isize - 1;
        while i >= offset as isize {
            if is_separator(path[i as usize]) {
                if !matched_slash {
                    end = i;
                    break;
                }
            } else {
                matched_slash = false;
            }
            i -= 1;
        }
        if end == -1 {
            if root_end == -1 {
                return units(".");
            }
            end = root_end;
        }
        slice(path, 0, end).to_vec()
    }

    fn basename_with(
        path: &[u16],
        suffix: Option<&[u16]>,
        start: usize,
        is_separator: fn(u16) -> bool,
    ) -> Vec<u16> {
        let mut start = start as isize;
        let mut end: isize = -1;
        let mut matched_slash = true;
        if let Some(suffix) = suffix
            && !suffix.is_empty()
            && suffix.len() <= path.len()
        {
            if suffix == path {
                return Vec::new();
            }
            let mut ext_index = suffix.len() as isize - 1;
            let mut first_non_slash_end: isize = -1;
            let mut i = path.len() as isize - 1;
            while i >= start {
                let code = path[i as usize];
                if is_separator(code) {
                    if !matched_slash {
                        start = i + 1;
                        break;
                    }
                } else {
                    if first_non_slash_end == -1 {
                        matched_slash = false;
                        first_non_slash_end = i + 1;
                    }
                    if ext_index >= 0 {
                        if code == suffix[ext_index as usize] {
                            ext_index -= 1;
                            if ext_index == -1 {
                                end = i;
                            }
                        } else {
                            ext_index = -1;
                            end = first_non_slash_end;
                        }
                    }
                }
                i -= 1;
            }
            if start == end {
                end = first_non_slash_end;
            } else if end == -1 {
                end = path.len() as isize;
            }
            return slice(path, start, end).to_vec();
        }
        let mut i = path.len() as isize - 1;
        while i >= start {
            if is_separator(path[i as usize]) {
                if !matched_slash {
                    start = i + 1;
                    break;
                }
            } else if end == -1 {
                matched_slash = false;
                end = i + 1;
            }
            i -= 1;
        }
        if end == -1 {
            return Vec::new();
        }
        slice(path, start, end).to_vec()
    }

    /// The dot positions `extname` and `parse` find, scanning back to `start`: (startDot,
    /// startPart, end) or None for no extension.
    fn extension(
        path: &[u16],
        start: usize,
        is_separator: fn(u16) -> bool,
    ) -> (isize, isize, isize, i32) {
        let mut start_dot: isize = -1;
        let mut start_part = start as isize;
        let mut end: isize = -1;
        let mut matched_slash = true;
        let mut pre_dot_state = 0;
        let mut i = path.len() as isize - 1;
        while i >= start as isize {
            let code = path[i as usize];
            if is_separator(code) {
                if !matched_slash {
                    start_part = i + 1;
                    break;
                }
                i -= 1;
                continue;
            }
            if end == -1 {
                matched_slash = false;
                end = i + 1;
            }
            if code == DOT {
                if start_dot == -1 {
                    start_dot = i;
                } else if pre_dot_state != 1 {
                    pre_dot_state = 1;
                }
            } else if start_dot != -1 {
                pre_dot_state = -1;
            }
            i -= 1;
        }
        (start_dot, start_part, end, pre_dot_state)
    }

    fn no_extension(start_dot: isize, start_part: isize, end: isize, pre_dot_state: i32) -> bool {
        start_dot == -1
            || pre_dot_state == 0
            || (pre_dot_state == 1 && start_dot == end - 1 && start_dot == start_part + 1)
    }

    fn extname_with(path: &[u16], start: usize, is_separator: fn(u16) -> bool) -> Vec<u16> {
        let (start_dot, start_part, end, state) = extension(path, start, is_separator);
        if end == -1 || no_extension(start_dot, start_part, end, state) {
            return Vec::new();
        }
        slice(path, start_dot, end).to_vec()
    }

    fn drive_start(path: &[u16]) -> usize {
        if path.len() >= 2 && is_device_root(path[0]) && path[1] == COLON {
            2
        } else {
            0
        }
    }

    /// `parse`: root, dir, base, ext and name.
    type Parsed = [Vec<u16>; 5];

    fn win32_parse(path: &[u16]) -> Parsed {
        let mut ret: Parsed = Default::default();
        let [root, dir, base, ext, name] = &mut ret;
        if path.is_empty() {
            return ret;
        }
        let len = path.len();
        let mut root_end = 0;
        let code = path[0];
        if len == 1 {
            if is_separator(code) {
                *root = path.to_vec();
                *dir = path.to_vec();
            } else {
                *base = path.to_vec();
                *name = path.to_vec();
            }
            return ret;
        }
        if is_separator(code) {
            root_end = 1;
            if is_separator(path[1])
                && let Some((_, last, j)) = unc_parts(path)
            {
                if j == len {
                    root_end = j;
                } else if j != last {
                    root_end = j + 1;
                }
            }
        } else if is_device_root(code) && path[1] == COLON {
            if len <= 2 {
                *root = path.to_vec();
                *dir = path.to_vec();
                return ret;
            }
            root_end = 2;
            if is_separator(path[2]) {
                if len == 3 {
                    *root = path.to_vec();
                    *dir = path.to_vec();
                    return ret;
                }
                root_end = 3;
            }
        }
        if root_end > 0 {
            *root = path[..root_end].to_vec();
        }
        let (start_dot, start_part, end, state) = extension(path, root_end, is_separator);
        if end != -1 {
            if no_extension(start_dot, start_part, end, state) {
                *base = slice(path, start_part, end).to_vec();
                *name = base.clone();
            } else {
                *name = slice(path, start_part, start_dot).to_vec();
                *base = slice(path, start_part, end).to_vec();
                *ext = slice(path, start_dot, end).to_vec();
            }
        }
        if start_part > 0 && start_part != root_end as isize {
            *dir = slice(path, 0, start_part - 1).to_vec();
        } else {
            *dir = root.clone();
        }
        ret
    }

    fn posix_resolve(args: &[Vec<u16>]) -> Vec<u16> {
        if args.is_empty() || (args.len() == 1 && (args[0].is_empty() || args[0] == [DOT])) {
            let cwd = posix_cwd();
            if at(&cwd, 0) == SLASH {
                return cwd;
            }
        }
        let mut resolved: Vec<u16> = Vec::new();
        let mut resolved_absolute = false;
        for path in args.iter().rev() {
            if resolved_absolute {
                break;
            }
            if path.is_empty() {
                continue;
            }
            resolved = concat(&[path, &[SLASH], &resolved]);
            resolved_absolute = path[0] == SLASH;
        }
        if !resolved_absolute {
            let cwd = posix_cwd();
            resolved = concat(&[&cwd, &[SLASH], &resolved]);
            resolved_absolute = at(&cwd, 0) == SLASH;
        }
        let resolved = normalize_string(&resolved, !resolved_absolute, SLASH, is_posix_separator);
        if resolved_absolute {
            return concat(&[&[SLASH], &resolved]);
        }
        if resolved.is_empty() {
            units(".")
        } else {
            resolved
        }
    }

    fn posix_normalize(path: &[u16]) -> Vec<u16> {
        if path.is_empty() {
            return units(".");
        }
        let is_absolute = path[0] == SLASH;
        let trailing_separator = path[path.len() - 1] == SLASH;
        let mut path = normalize_string(path, !is_absolute, SLASH, is_posix_separator);
        if path.is_empty() {
            if is_absolute {
                return units("/");
            }
            return units(if trailing_separator { "./" } else { "." });
        }
        if trailing_separator {
            path.push(SLASH);
        }
        if is_absolute {
            concat(&[&[SLASH], &path])
        } else {
            path
        }
    }

    fn posix_join(args: &[Vec<u16>]) -> Vec<u16> {
        let parts: Vec<&[u16]> = args
            .iter()
            .filter(|arg| !arg.is_empty())
            .map(Vec::as_slice)
            .collect();
        if parts.is_empty() {
            return units(".");
        }
        posix_normalize(&parts.join(&SLASH))
    }

    fn posix_relative(from: &[u16], to: &[u16]) -> Vec<u16> {
        if from == to {
            return Vec::new();
        }
        let from = posix_resolve(&[from.to_vec()]);
        let to = posix_resolve(&[to.to_vec()]);
        if from == to {
            return Vec::new();
        }
        let from_start = 1;
        let from_end = from.len();
        let from_len = from_end - from_start;
        let to_start = 1;
        let to_len = to.len() - to_start;
        let length = from_len.min(to_len);
        let mut last_common_sep: isize = -1;
        let mut i = 0;
        while i < length {
            let from_code = from[from_start + i];
            if from_code != to[to_start + i] {
                break;
            } else if from_code == SLASH {
                last_common_sep = i as isize;
            }
            i += 1;
        }
        if i == length {
            if to_len > length {
                if to[to_start + i] == SLASH {
                    return to[to_start + i + 1..].to_vec();
                }
                if i == 0 {
                    return to[to_start + i..].to_vec();
                }
            } else if from_len > length {
                if from[from_start + i] == SLASH {
                    last_common_sep = i as isize;
                } else if i == 0 {
                    last_common_sep = 0;
                }
            }
        }
        let mut out: Vec<u16> = Vec::new();
        let mut index = from_start as isize + last_common_sep + 1;
        while index <= from_end as isize {
            if index == from_end as isize || from[index as usize] == SLASH {
                if out.is_empty() {
                    out.extend(units(".."));
                } else {
                    out.extend(units("/.."));
                }
            }
            index += 1;
        }
        out.extend_from_slice(slice(
            &to,
            to_start as isize + last_common_sep,
            to.len() as isize,
        ));
        out
    }

    fn posix_dirname(path: &[u16]) -> Vec<u16> {
        if path.is_empty() {
            return units(".");
        }
        let has_root = path[0] == SLASH;
        let mut end: isize = -1;
        let mut matched_slash = true;
        let mut i = path.len() as isize - 1;
        while i >= 1 {
            if path[i as usize] == SLASH {
                if !matched_slash {
                    end = i;
                    break;
                }
            } else {
                matched_slash = false;
            }
            i -= 1;
        }
        if end == -1 {
            return units(if has_root { "/" } else { "." });
        }
        if has_root && end == 1 {
            return units("//");
        }
        path[..end as usize].to_vec()
    }

    fn posix_parse(path: &[u16]) -> Parsed {
        let mut ret: Parsed = Default::default();
        let [root, dir, base, ext, name] = &mut ret;
        if path.is_empty() {
            return ret;
        }
        let is_absolute = path[0] == SLASH;
        let start = if is_absolute {
            *root = units("/");
            1
        } else {
            0
        };
        let (start_dot, mut start_part, end, state) = extension(path, start, is_posix_separator);
        if start_part == start as isize && start == 1 {
            // The scan reached the root: the part starts at 0 in Node.js's bookkeeping.
            start_part = 0;
        }
        if end != -1 {
            let start = if start_part == 0 && is_absolute {
                1
            } else {
                start_part
            };
            if no_extension(start_dot, start_part, end, state) {
                *base = slice(path, start, end).to_vec();
                *name = base.clone();
            } else {
                *name = slice(path, start, start_dot).to_vec();
                *base = slice(path, start, end).to_vec();
                *ext = slice(path, start_dot, end).to_vec();
            }
        }
        if start_part > 0 {
            *dir = slice(path, 0, start_part - 1).to_vec();
        } else if is_absolute {
            *dir = units("/");
        }
        ret
    }

    /// `path.join(...paths)`.
    pub fn join(variant: u32, paths: Vec<Vec<u16>>) -> Vec<u16> {
        if windows(variant) {
            win32_join(&paths)
        } else {
            posix_join(&paths)
        }
    }

    /// `path.resolve(...paths)`.
    pub fn resolve(variant: u32, paths: Vec<Vec<u16>>) -> Vec<u16> {
        if windows(variant) {
            win32_resolve(&paths)
        } else {
            posix_resolve(&paths)
        }
    }

    pub fn normalize(variant: u32, path: &[u16]) -> Vec<u16> {
        if windows(variant) {
            win32_normalize(path)
        } else {
            posix_normalize(path)
        }
    }

    pub fn is_absolute(variant: u32, path: &[u16]) -> bool {
        if windows(variant) {
            win32_is_absolute(path)
        } else {
            path.first() == Some(&SLASH)
        }
    }

    pub fn relative(variant: u32, from: &[u16], to: &[u16]) -> Vec<u16> {
        if windows(variant) {
            win32_relative(from, to)
        } else {
            posix_relative(from, to)
        }
    }

    pub fn dirname(variant: u32, path: &[u16]) -> Vec<u16> {
        if windows(variant) {
            win32_dirname(path)
        } else {
            posix_dirname(path)
        }
    }

    pub fn basename(variant: u32, path: &[u16]) -> Vec<u16> {
        basename_suffix(variant, path, None)
    }

    pub fn basename_suffix(variant: u32, path: &[u16], suffix: Option<Vec<u16>>) -> Vec<u16> {
        if windows(variant) {
            basename_with(path, suffix.as_deref(), drive_start(path), is_separator)
        } else {
            basename_with(path, suffix.as_deref(), 0, is_posix_separator)
        }
    }

    pub fn extname(variant: u32, path: &[u16]) -> Vec<u16> {
        if windows(variant) {
            extname_with(path, drive_start(path), is_separator)
        } else {
            extname_with(path, 0, is_posix_separator)
        }
    }

    pub fn to_namespaced_path(variant: u32, path: &[u16]) -> Vec<u16> {
        if windows(variant) {
            win32_to_namespaced_path(path)
        } else {
            path.to_vec()
        }
    }

    /// One part of `path.parse(path)`: 0 root, 1 dir, 2 base, 3 ext, 4 name.
    pub fn parse_part(variant: u32, part: u32, path: &[u16]) -> Vec<u16> {
        let parsed = if windows(variant) {
            win32_parse(path)
        } else {
            posix_parse(path)
        };
        let [root, dir, base, ext, name] = parsed;
        match part {
            0 => root,
            1 => dir,
            2 => base,
            3 => ext,
            _ => name,
        }
    }

    /// `path.format({ root, dir, base, ext, name })`.
    pub fn format(
        variant: u32,
        root: Option<Vec<u16>>,
        dir: Option<Vec<u16>>,
        base: Option<Vec<u16>>,
        ext: Option<Vec<u16>>,
        name: Option<Vec<u16>>,
    ) -> Vec<u16> {
        let truthy =
            |value: &Option<Vec<u16>>| value.as_ref().filter(|text| !text.is_empty()).cloned();
        let dir = truthy(&dir).or_else(|| truthy(&root));
        let base = truthy(&base).unwrap_or_else(|| {
            let mut out = name.clone().unwrap_or_default();
            if let Some(ext) = truthy(&ext) {
                if ext[0] != DOT {
                    out.push(DOT);
                }
                out.extend_from_slice(&ext);
            }
            out
        });
        let Some(dir) = dir else {
            return base;
        };
        if Some(&dir) == root.as_ref() {
            return concat(&[&dir, &base]);
        }
        concat(&[
            &dir,
            &units(if windows(variant) { "\\" } else { "/" }),
            &base,
        ])
    }

    /// `path.sep`.
    pub fn sep(variant: u32) -> Vec<u16> {
        units(if windows(variant) { "\\" } else { "/" })
    }

    /// `path.delimiter`.
    pub fn delimiter(variant: u32) -> Vec<u16> {
        units(if windows(variant) { ";" } else { ":" })
    }
}
