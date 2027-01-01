// Converted from TypeScript by ts-to-rust.

// Renders the Mandelbrot set one row at a time. Rows are independent, so a host can render them
// on as many threads as it likes.

// Shapes the TypeScript had, which Rust's tools would remark on.
#![allow(
    clippy::duplicated_attributes,
    clippy::manual_div_ceil,
    clippy::manual_midpoint,
    clippy::only_used_in_recursion,
    clippy::ptr_arg,
    clippy::unnecessary_to_owned,
    clippy::useless_vec,
    clippy::while_immutable_condition,
    dead_code,
    unused_assignments,
    unused_imports,
    unused_mut,
    unused_variables
)]

/// The UTF-16 code units of a string literal, as JavaScript stores text.
macro_rules! js {
    ($text:literal) => {{
        const UNITS: &[u16] = &__tsr_utf16::<{ __tsr_utf16_len($text) }>($text);
        UNITS
    }};
}

const fn __tsr_utf16_len(text: &str) -> usize {
    let bytes = text.as_bytes();
    let (mut at, mut len) = (0, 0);
    while at < bytes.len() {
        // A character of four bytes takes two units; the later bytes of a character take none.
        len += if bytes[at] >= 0xF0 {
            2
        } else if bytes[at] & 0xC0 == 0x80 {
            0
        } else {
            1
        };
        at += 1;
    }
    len
}

const fn __tsr_utf16<const LEN: usize>(text: &str) -> [u16; LEN] {
    let bytes = text.as_bytes();
    let mut units = [0; LEN];
    let (mut at, mut len) = (0, 0);
    while at < bytes.len() {
        let first = bytes[at] as u32;
        let (size, mut code) = match first {
            0..=0x7F => (1, first),
            0x80..=0xDF => (2, first & 0x1F),
            0xE0..=0xEF => (3, first & 0x0F),
            _ => (4, first & 0x07),
        };
        let mut next = 1;
        while next < size {
            code = code << 6 | (bytes[at + next] & 0x3F) as u32;
            next += 1;
        }
        if code > 0xFFFF {
            units[len] = (0xD800 + ((code - 0x1_0000) >> 10)) as u16;
            units[len + 1] = (0xDC00 + ((code - 0x1_0000) & 0x3FF)) as u16;
            len += 2;
        } else {
            units[len] = code as u16;
            len += 1;
        }
        at += size;
    }
    units
}

#[derive(Clone, Debug, PartialEq)]
pub struct View {
    pub center_x: f64,
    pub center_y: f64,
    /// Width of the view in the complex plane.
    pub span: f64,
    pub width: f64,
    pub height: f64,
    pub max_iterations: f64,
}

/// Iterations before z = z² + c escapes the radius-2 disc, or maxIterations if it never does.
#[allow(
    clippy::self_assignment,
    clippy::assign_op_pattern,
    clippy::misrefactored_assign_op,
    clippy::manual_swap,
    clippy::almost_swapped,
    clippy::manual_range_contains
)]
pub fn escape_time(cx: f64, cy: f64, max_iterations: f64) -> f64 {
    let mut x: f64 = 0.0;
    let mut y: f64 = 0.0;
    let mut iteration: f64 = 0.0;
    while (iteration < max_iterations) && (((x * x) + (y * y)) <= 4.0) {
        let next_x: f64 = ((x * x) - (y * y)) + cx;
        y = ((2.0 * x) * y) + cy;
        x = next_x;
        iteration += 1.0;
    }
    iteration
}

pub use self::escape_time as escapeTime;

/// Escape times of one row, scaled to 0..255 (255 = inside the set).
pub fn render_row(view: &View, row: f64) -> Vec<u8> {
    let mut pixels: Vec<u8> = __tsr_typed_ops::zeroed_or_panic::<u8>(view.width, false);
    let step: f64 = view.span / view.width;
    let left: f64 = view.center_x - ((view.width / 2.0) * step);
    let cy: f64 = view.center_y + (((view.height / 2.0) - row) * step);
    {
        let mut column: f64 = 0.0;
        while column < view.width {
            let n: f64 = escape_time(left + (column * step), cy, view.max_iterations);
            {
                let index = column;
                let __tsr_value = if n == view.max_iterations {
                    255_f64
                } else {
                    ((n * 254_f64) / view.max_iterations).floor()
                };
                __tsr_typed_ops::set(&mut pixels[..], index, __tsr_typed_ops::to_u8(__tsr_value));
            }
            column += 1.0;
        }
    }
    pixels
}

pub use self::render_row as renderRow;

const SHADES: &[u16] = js!(" .:-=+*#%@");

/// A small text rendering, for checking the picture by eye.
#[allow(clippy::unnecessary_unwrap)]
#[allow(clippy::neg_cmp_op_on_partial_ord)]
pub fn ascii_art(view: &View) -> Vec<u16> {
    // A character cell is about twice as tall as it is wide: sample every other row of a view
    // twice as tall.
    let cells: View = {
        let property4 = view.center_x;
        {
            let property3 = view.center_y;
            {
                let property2 = view.span;
                {
                    let property1 = view.width;
                    {
                        let property0 = view.max_iterations;
                        View {
                            center_x: property4,
                            center_y: property3,
                            span: property2,
                            width: property1,
                            height: view.height * 2.0,
                            max_iterations: property0,
                        }
                    }
                }
            }
        }
    };
    let mut lines: Vec<Vec<u16>> = Vec::<Vec<u16>>::new();
    {
        let mut row: f64 = 0.0;
        while row < view.height {
            let mut line: Vec<u16> = vec![];
            for value in render_row(&cells, (row * 2.0) + 1_f64)
                .as_slice()
                .iter()
                .copied()
                .map(f64::from)
            {
                line.extend(
                    __tsr_text_ops::index_at(
                        SHADES,
                        ((value * ((SHADES.len() as f64) - 1.0)) / 255_f64).floor(),
                    )
                    .expect("value is not undefined"),
                );
            }
            lines.push(__tsr_text_ops::trim(line.as_slice(), false, true));
            row += 1.0;
        }
    }
    lines.as_slice().join(js!("\n"))
}

pub use self::ascii_art as asciiArt;
#[path = "mandelbrot/runtime/int_ops.rs"]
mod __tsr_int_ops;
#[path = "mandelbrot/runtime/text_ops.rs"]
mod __tsr_text_ops;
#[path = "mandelbrot/runtime/typed_ops.rs"]
mod __tsr_typed_ops;

#[path = "mandelbrot/runtime/uncaught.rs"]
pub mod __tsr_uncaught;
