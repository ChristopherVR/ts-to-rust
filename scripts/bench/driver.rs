//! Shared host for native and Wasm measurements. The input is already in memory.
#[allow(dead_code, unused_imports)]
mod generated;

use std::hint::black_box;
use std::sync::OnceLock;

struct Input {
    bytes: Vec<u8>,
    text: Vec<u16>,
    ascii: Vec<u8>,
    mixed: Vec<u8>,
    wide: Vec<u8>,
}

fn input() -> &'static Input {
    static INPUT: OnceLock<Input> = OnceLock::new();
    INPUT.get_or_init(|| {
        let len = env!("TSR_BENCH_SIZE").parse::<usize>().unwrap();
        let pattern: Vec<_> = "<w:p>Text &amp; more.</w:p>\n  <w:br/>\n"
            .encode_utf16()
            .collect();
        let text: Vec<_> = pattern.iter().copied().cycle().take(len).collect();
        Input {
            bytes: (0..len)
                .map(|i| ((i as u32).wrapping_mul(0x9e37_79b1) >> 24) as u8)
                .collect(),
            ascii: text.iter().map(|&unit| unit as u8).collect(),
            mixed: "A Ω中😀 ".bytes().cycle().take(len).collect(),
            wide: text.iter().copied().flat_map(u16::to_le_bytes).collect(),
            text,
        }
    })
}

fn digest(bytes: Vec<u8>) -> f64 {
    bytes.iter().fold(0u32, |hash, &b| {
        hash.wrapping_mul(31).wrapping_add(u32::from(b))
    }) as f64
}

fn sample(s: Vec<u16>, verify: bool) -> f64 {
    let s = black_box(s);
    if verify {
        return s.iter().fold(0u32, |hash, &unit| {
            hash.wrapping_mul(31).wrapping_add(u32::from(unit))
        }) as f64;
    }
    (s.len() + usize::from(s[s.len() - 2])) as f64
}

#[unsafe(no_mangle)]
pub extern "C" fn run(index: usize) -> f64 {
    use generated as g;
    let Input {
        bytes,
        text,
        ascii,
        mixed,
        wide,
    } = black_box(input());
    let verify = index >= 100;
    match index % 100 {
        0 => g::crc32(bytes),
        1 => g::adler32(bytes),
        2 => sample(g::base64(bytes), verify),
        3 => digest(g::sha1(bytes).unwrap()),
        4 => digest(g::sha256(bytes).unwrap()),
        5 => digest(g::sha512(bytes).unwrap()),
        6 => g::byteSum(bytes),
        7 => g::squareSum(bytes),
        8 => g::highBytes(bytes),
        9 => g::differences(bytes),
        10 => g::histogram(bytes),
        11 => g::hash(bytes),
        12 => g::rolling(bytes),
        13 => g::lineCount(text.clone()),
        14 => g::textHash(text.clone()),
        15 => g::lineStarts(text.clone()),
        16 => g::byteIteration(bytes),
        17 => g::pixels(bytes),
        18 => g::partialWords(bytes).unwrap(),
        19 => g::pipeline(bytes),
        20 => sample(g::latin1(bytes), verify),
        21 => g::trimmedLines(text.clone()),
        22 => g::words(text.clone()),
        23 => g::tags(text.clone()),
        24 => sample(g::escaped(text.clone()), verify),
        25 => g::frequencies(text.clone()),
        26 => sample(g::asciiXml(ascii), verify),
        27 => sample(g::mixedXml(mixed), verify),
        28 => sample(g::wideXml(wide), verify),
        29 => sample(g::entryName(ascii).unwrap(), verify),
        30 => g::findRecord(bytes),
        31 => sample(g::foldAscii(text.clone()), verify),
        _ => unreachable!(),
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    // Report each batch independently. Process startup, input creation and printing are untimed.
    use std::time::Instant;
    for arg in std::env::args().skip(1) {
        let index = arg.parse().unwrap();
        let value = run(index + 100);
        let mut n = 1;
        loop {
            let start = Instant::now();
            for _ in 0..n {
                black_box(run(black_box(index)));
            }
            let elapsed = start.elapsed();
            if elapsed.as_millis() >= 12 {
                println!(
                    "{index} {value} {}",
                    elapsed.as_secs_f64() * 1e6 / f64::from(n)
                );
                break;
            }
            n *= 2;
        }
    }
}
