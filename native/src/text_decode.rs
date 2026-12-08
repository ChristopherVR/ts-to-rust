fn __tsr_decode_text(bytes: &[u8], encoding: u8, keep_bom: bool) -> ::std::vec::Vec<u16> {
    let bom: &[u8] = match encoding {
        0 => &[0xef, 0xbb, 0xbf],
        1 => &[0xff, 0xfe],
        _ => &[0xfe, 0xff],
    };
    let bytes = if keep_bom {
        bytes
    } else {
        bytes.strip_prefix(bom).unwrap_or(bytes)
    };
    if encoding == 0 {
        return ::std::string::String::from_utf8_lossy(bytes)
            .encode_utf16()
            .collect();
    }

    let pairs = bytes.chunks_exact(2);
    let odd_byte = !pairs.remainder().is_empty();
    let mut output = ::std::vec::Vec::with_capacity(bytes.len().div_ceil(2));
    let mut pending_high = None;
    for pair in pairs {
        let [a, b] = [pair[0], pair[1]];
        let unit = if encoding == 1 {
            u16::from_le_bytes([a, b])
        } else {
            u16::from_be_bytes([a, b])
        };
        if let Some(high) = pending_high.take() {
            if (0xdc00..=0xdfff).contains(&unit) {
                output.extend_from_slice(&[high, unit]);
                continue;
            }
            output.push(0xfffd);
        }
        if (0xd800..=0xdbff).contains(&unit) {
            pending_high = Some(unit);
        } else if (0xdc00..=0xdfff).contains(&unit) {
            output.push(0xfffd);
        } else {
            output.push(unit);
        }
    }
    // WHATWG replacement consumes a pending high surrogate and a final odd byte together.
    if odd_byte || pending_high.is_some() {
        output.push(0xfffd);
    }
    output
}
