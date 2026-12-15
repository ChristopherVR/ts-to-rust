//! Shared host for native and Wasm measurements. The input is already in memory.
#[allow(dead_code, unused_imports)]
mod generated;

use std::hint::black_box;
use std::sync::OnceLock;

struct Input {
    bytes: Vec<u8>,
    text: Vec<u16>,
}

fn input() -> &'static Input {
    static INPUT: OnceLock<Input> = OnceLock::new();
    INPUT.get_or_init(|| {
        let len = env!("TSR_BENCH_SIZE").parse::<usize>().unwrap();
        let pattern: Vec<_> = "<w:p>Text &amp; more.</w:p>\n  <w:br/>\n"
            .encode_utf16()
            .collect();
        Input {
            bytes: (0..len)
                .map(|i| ((i as u32).wrapping_mul(0x9e37_79b1) >> 24) as u8)
                .collect(),
            text: pattern.iter().copied().cycle().take(len).collect(),
        }
    })
}

fn digest(bytes: Vec<u8>) -> f64 {
    bytes.iter().fold(0u32, |hash, &b| {
        hash.wrapping_mul(31).wrapping_add(u32::from(b))
    }) as f64
}

fn sample(s: Vec<u16>) -> f64 {
    let s = black_box(s);
    (s.len() + usize::from(s[s.len() - 2])) as f64
}

#[unsafe(no_mangle)]
pub extern "C" fn run(index: usize) -> f64 {
    use generated as g;
    let Input { bytes, text } = black_box(input());
    match index {
        0 => g::crc32(bytes),
        1 => g::adler32(bytes),
        2 => sample(g::base64(bytes)),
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
        20 => sample(g::latin1(bytes)),
        21 => g::trimmedLines(text.clone()),
        22 => g::words(text.clone()),
        23 => g::tags(text.clone()),
        24 => sample(g::escaped(text.clone())),
        25 => g::frequencies(text.clone()),
        _ => unreachable!(),
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    // Report each batch independently. Process startup, input creation and printing are untimed.
    use std::time::Instant;
    for arg in std::env::args().skip(1) {
        let index = arg.parse().unwrap();
        let value = run(index);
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
