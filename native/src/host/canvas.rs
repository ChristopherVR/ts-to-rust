/// Canvas 2D: `document.createElement('canvas')` and `OffscreenCanvas` (with `--target browser`),
/// `CanvasRenderingContext2D`, `CanvasGradient`, `Path2D` and `ImageData`, embedded in generated
/// code that uses them (see docs/language/host-apis.md#canvas).
///
/// Natively a canvas is a tiny-skia pixmap (premultiplied RGBA, as browsers keep it) drawn as the
/// HTML canvas specification describes: path points are transformed when they are added, fills
/// and strokes use the state when they are drawn, `putImageData` and `getImageData` convert
/// between premultiplied and straight alpha, and `toDataURL` encodes a PNG. Text needs fonts
/// and is not drawn natively (`fillText`, `strokeText` and `measureText` throw). On `wasm32` the
/// same operations drive the JavaScript host's own canvas.
pub mod __tsr_host_canvas {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::string::String;
    use ::std::vec::Vec;

    fn text(units: &[u16]) -> String {
        String::from_utf16_lossy(units)
    }

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn dom_exception(name: &str, message: &str) -> Error {
        Error::dom_exception(name, units(message))
    }

    /// The `image/png` data URL of PNG bytes.
    fn data_url(png: &[u8]) -> Vec<u16> {
        const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::from("data:image/png;base64,");
        for chunk in png.chunks(3) {
            let bytes = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
            let n = (u32::from(bytes[0]) << 16) | (u32::from(bytes[1]) << 8) | u32::from(bytes[2]);
            for index in 0..4 {
                if index <= chunk.len() {
                    out.push(char::from(ALPHABET[((n >> (18 - 6 * index)) & 63) as usize]));
                } else {
                    out.push('=');
                }
            }
        }
        units(&out)
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub use self::native::*;

    #[cfg(target_arch = "wasm32")]
    pub use self::web::*;

    #[cfg(not(target_arch = "wasm32"))]
    mod native {
        use super::{Error, data_url, dom_exception, text, units};
        use ::std::string::{String, ToString};
        use ::std::sync::{Arc, Mutex, MutexGuard, PoisonError};
        use ::std::vec::Vec;
        use ::tiny_skia as skia;

        fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
            mutex.lock().unwrap_or_else(PoisonError::into_inner)
        }

        /// Whether every argument is finite: canvas methods do nothing otherwise.
        fn finite(values: &[f64]) -> bool {
            values.iter().all(|value| value.is_finite())
        }

        fn point(transform: skia::Transform, x: f64, y: f64) -> (f32, f32) {
            let mut points = [skia::Point::from_xy(x as f32, y as f32)];
            transform.map_points(&mut points);
            (points[0].x, points[0].y)
        }

        /// A CSS color, as canvas parses `fillStyle` and `addColorStop` colors.
        fn color(value: &[u16]) -> Option<skia::Color> {
            let value = text(value);
            let parsed: ::svgtypes::Color = value.trim().parse().ok()?;
            Some(skia::Color::from_rgba8(parsed.red, parsed.green, parsed.blue, parsed.alpha))
        }

        /// A color as canvas serializes it: `#rrggbb` when opaque, else `rgba(r, g, b, a)`.
        fn serialize(color: skia::Color) -> String {
            let c = color.to_color_u8();
            if c.alpha() == 255 {
                return ::std::format!("#{:02x}{:02x}{:02x}", c.red(), c.green(), c.blue());
            }
            let alpha = f64::from(c.alpha()) / 255.0;
            // The shortest decimal that reads back as the same byte, as browsers print it.
            let mut shown = String::new();
            for digits in 1..=3 {
                shown = ::std::format!("{alpha:.digits$}");
                if (shown.parse::<f64>().unwrap_or(0.0) * 255.0).round() as u8 == c.alpha() {
                    break;
                }
            }
            let shown = shown.trim_end_matches('0').trim_end_matches('.').to_string();
            let shown = if shown.is_empty() { String::from("0") } else { shown };
            ::std::format!("rgba({}, {}, {}, {shown})", c.red(), c.green(), c.blue())
        }

        /// The segments of a path, in the coordinates they were added in.
        #[derive(Clone, Debug, Default)]
        struct Shape {
            segments: Vec<Segment>,
            /// The start of the current subpath, once one exists.
            start: Option<(f32, f32)>,
        }

        #[derive(Clone, Copy, Debug)]
        enum Segment {
            Move(f32, f32),
            Line(f32, f32),
            Quad(f32, f32, f32, f32),
            Cubic(f32, f32, f32, f32, f32, f32),
            Close,
        }

        impl Shape {
            fn move_to(&mut self, (x, y): (f32, f32)) {
                self.segments.push(Segment::Move(x, y));
                self.start = Some((x, y));
            }

            /// Starts a subpath at `at` when there is none; whether one existed.
            fn ensure(&mut self, at: (f32, f32)) -> bool {
                if self.start.is_none() {
                    self.move_to(at);
                    return false;
                }
                true
            }

            fn line_to(&mut self, (x, y): (f32, f32)) {
                if self.ensure((x, y)) {
                    self.segments.push(Segment::Line(x, y));
                }
            }

            fn quad_to(&mut self, control: (f32, f32), (x, y): (f32, f32)) {
                self.ensure(control);
                self.segments.push(Segment::Quad(control.0, control.1, x, y));
            }

            fn cubic_to(&mut self, a: (f32, f32), b: (f32, f32), (x, y): (f32, f32)) {
                self.ensure(a);
                self.segments.push(Segment::Cubic(a.0, a.1, b.0, b.1, x, y));
            }

            fn close(&mut self) {
                if self.start.is_some() {
                    self.segments.push(Segment::Close);
                }
            }

            fn rect(&mut self, transform: skia::Transform, x: f64, y: f64, w: f64, h: f64) {
                self.move_to(point(transform, x, y));
                self.line_to(point(transform, x + w, y));
                self.line_to(point(transform, x + w, y + h));
                self.line_to(point(transform, x, y + h));
                self.close();
                self.move_to(point(transform, x, y));
            }

            /// `ellipse(...)` (and `arc`, a circle): a line to its start, then cubic curves of
            /// at most a quarter turn each.
            #[allow(clippy::too_many_arguments)]
            fn ellipse(
                &mut self,
                transform: skia::Transform,
                cx: f64,
                cy: f64,
                rx: f64,
                ry: f64,
                rotation: f64,
                start: f64,
                end: f64,
                counterclockwise: bool,
            ) {
                let tau = ::core::f64::consts::TAU;
                let sweep = if !counterclockwise && end - start >= tau {
                    tau
                } else if counterclockwise && start - end >= tau {
                    -tau
                } else {
                    let mut sweep = (end - start) % tau;
                    if !counterclockwise && sweep < 0.0 {
                        sweep += tau;
                    } else if counterclockwise && sweep > 0.0 {
                        sweep -= tau;
                    }
                    sweep
                };
                let (sin_r, cos_r) = rotation.sin_cos();
                let at = |angle: f64| {
                    let (sin, cos) = angle.sin_cos();
                    let (x, y) = (rx * cos, ry * sin);
                    (cx + x * cos_r - y * sin_r, cy + x * sin_r + y * cos_r)
                };
                // The derivative of `at`, for the control points.
                let tangent = |angle: f64| {
                    let (sin, cos) = angle.sin_cos();
                    let (x, y) = (-rx * sin, ry * cos);
                    (x * cos_r - y * sin_r, x * sin_r + y * cos_r)
                };
                let (x0, y0) = at(start);
                self.line_to(point(transform, x0, y0));
                if sweep == 0.0 {
                    return;
                }
                let pieces = ((sweep.abs() / (tau / 4.0)).ceil() as usize).max(1);
                let step = sweep / pieces as f64;
                let k = 4.0 / 3.0 * (step / 4.0).tan();
                let mut angle = start;
                for _ in 0..pieces {
                    let next = angle + step;
                    let (ax, ay) = at(angle);
                    let (bx, by) = at(next);
                    let (tax, tay) = tangent(angle);
                    let (tbx, tby) = tangent(next);
                    self.cubic_to(
                        point(transform, ax + k * tax, ay + k * tay),
                        point(transform, bx - k * tbx, by - k * tby),
                        point(transform, bx, by),
                    );
                    angle = next;
                }
            }

            fn path(&self) -> Option<skia::Path> {
                let mut builder = skia::PathBuilder::new();
                for segment in &self.segments {
                    match *segment {
                        Segment::Move(x, y) => builder.move_to(x, y),
                        Segment::Line(x, y) => builder.line_to(x, y),
                        Segment::Quad(a, b, x, y) => builder.quad_to(a, b, x, y),
                        Segment::Cubic(a, b, c, d, x, y) => builder.cubic_to(a, b, c, d, x, y),
                        Segment::Close => builder.close(),
                    }
                }
                builder.finish()
            }
        }

        /// A `CanvasGradient`: shared, as each style holding it sees later stops.
        #[derive(Clone, Debug)]
        pub struct Gradient(Arc<Mutex<GradientData>>);

        impl PartialEq for Gradient {
            fn eq(&self, other: &Self) -> bool {
                Arc::ptr_eq(&self.0, &other.0)
            }
        }

        #[derive(Debug)]
        struct GradientData {
            /// `[x0, y0, x1, y1]`, or `[x0, y0, r0, x1, y1, r1]` for a radial gradient.
            geometry: Vec<f32>,
            stops: Vec<(f32, skia::Color)>,
        }

        impl Gradient {
            /// The gradient's shader in user space (`None` draws nothing).
            fn shader(&self) -> Option<skia::Shader<'static>> {
                let data = lock(&self.0);
                let mut sorted = data.stops.clone();
                // A stable sort: stops at one offset keep their order (a hard edge).
                sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
                match sorted.as_slice() {
                    [] => return None,
                    [(_, color)] => return Some(skia::Shader::SolidColor(*color)),
                    _ => {}
                }
                let stops: Vec<skia::GradientStop> = sorted
                    .iter()
                    .map(|&(offset, color)| skia::GradientStop::new(offset, color))
                    .collect();
                let g = &data.geometry;
                if g.len() == 4 {
                    if g[0] == g[2] && g[1] == g[3] {
                        return None;
                    }
                    skia::LinearGradient::new(
                        skia::Point::from_xy(g[0], g[1]),
                        skia::Point::from_xy(g[2], g[3]),
                        stops,
                        skia::SpreadMode::Pad,
                        skia::Transform::identity(),
                    )
                } else {
                    skia::RadialGradient::new(
                        skia::Point::from_xy(g[0], g[1]),
                        g[2],
                        skia::Point::from_xy(g[3], g[4]),
                        g[5],
                        stops,
                        skia::SpreadMode::Pad,
                        skia::Transform::identity(),
                    )
                }
            }
        }

        pub fn gradient_add_color_stop(gradient: Gradient, offset: f64, value: &[u16]) -> Result<(), Error> {
            if !(0.0..=1.0).contains(&offset) {
                return Err(dom_exception(
                    "IndexSizeError",
                    &::std::format!(
                        "Failed to execute 'addColorStop' on 'CanvasGradient': The provided value ({offset}) is outside the range (0.0, 1.0)."
                    ),
                ));
            }
            let Some(parsed) = color(value) else {
                return Err(dom_exception(
                    "SyntaxError",
                    &::std::format!(
                        "Failed to execute 'addColorStop' on 'CanvasGradient': The value provided ('{}') could not be parsed as a color.",
                        text(value)
                    ),
                ));
            };
            lock(&gradient.0).stops.push((offset as f32, parsed));
            Ok(())
        }

        #[derive(Clone, Debug)]
        enum Style {
            Color(skia::Color),
            Gradient(Gradient),
        }

        #[derive(Clone, Debug)]
        struct State {
            fill: Style,
            stroke: Style,
            line_width: f64,
            line_cap: skia::LineCap,
            line_join: skia::LineJoin,
            miter_limit: f64,
            dash: Vec<f64>,
            dash_offset: f64,
            alpha: f64,
            blend: skia::BlendMode,
            composite: String,
            transform: skia::Transform,
            clip: Option<skia::Mask>,
            font: String,
            text_align: String,
            text_baseline: String,
            smoothing: bool,
        }

        impl Default for State {
            fn default() -> Self {
                State {
                    fill: Style::Color(skia::Color::BLACK),
                    stroke: Style::Color(skia::Color::BLACK),
                    line_width: 1.0,
                    line_cap: skia::LineCap::Butt,
                    line_join: skia::LineJoin::Miter,
                    miter_limit: 10.0,
                    dash: Vec::new(),
                    dash_offset: 0.0,
                    alpha: 1.0,
                    blend: skia::BlendMode::SourceOver,
                    composite: String::from("source-over"),
                    transform: skia::Transform::identity(),
                    clip: None,
                    font: String::from("10px sans-serif"),
                    text_align: String::from("start"),
                    text_baseline: String::from("alphabetic"),
                    smoothing: true,
                }
            }
        }

        #[derive(Debug)]
        struct Surface {
            width: u32,
            height: u32,
            /// `None` while a side is 0.
            pixmap: Option<skia::Pixmap>,
            state: State,
            saved: Vec<State>,
            path: Shape,
        }

        impl Surface {
            fn new(width: u32, height: u32) -> Surface {
                Surface {
                    width,
                    height,
                    pixmap: skia::Pixmap::new(width, height),
                    state: State::default(),
                    saved: Vec::new(),
                    path: Shape::default(),
                }
            }
        }

        /// A canvas (an `HTMLCanvasElement` or an `OffscreenCanvas`): its bitmap and its one
        /// 2D context's state.
        #[derive(Clone, Debug)]
        pub struct Canvas(Arc<Mutex<Surface>>);

        impl PartialEq for Canvas {
            fn eq(&self, other: &Self) -> bool {
                Arc::ptr_eq(&self.0, &other.0)
            }
        }

        /// A canvas's 2D context: the canvas itself, so `getContext('2d')` returns one object.
        #[derive(Clone, Debug, PartialEq)]
        pub struct Context(Canvas);

        /// A `Path2D`, in its own coordinates.
        #[derive(Clone, Debug)]
        pub struct Path2D(Arc<Mutex<Shape>>);

        impl PartialEq for Path2D {
            fn eq(&self, other: &Self) -> bool {
                Arc::ptr_eq(&self.0, &other.0)
            }
        }

        /// An `ImageData`: straight-alpha RGBA rows.
        #[derive(Clone, Debug)]
        pub struct ImageData(Arc<Mutex<Pixels>>);

        impl PartialEq for ImageData {
            fn eq(&self, other: &Self) -> bool {
                Arc::ptr_eq(&self.0, &other.0)
            }
        }

        #[derive(Debug)]
        struct Pixels {
            width: u32,
            height: u32,
            data: Vec<u8>,
        }

        /// A canvas dimension as the `width` and `height` attributes take it (an unsigned long).
        fn dimension(value: f64) -> u32 {
            if value.is_finite() { (value.trunc() as i64).rem_euclid(1 << 32) as u32 } else { 0 }
        }

        /// `document.createElement('canvas')` (300 by 150) and `new OffscreenCanvas(width, height)`.
        pub fn canvas_new(width: f64, height: f64) -> Canvas {
            Canvas(Arc::new(Mutex::new(Surface::new(dimension(width), dimension(height)))))
        }

        pub fn canvas_width(canvas: Canvas) -> f64 {
            f64::from(lock(&canvas.0).width)
        }

        pub fn canvas_height(canvas: Canvas) -> f64 {
            f64::from(lock(&canvas.0).height)
        }

        /// Setting `width` (even to its value) clears the bitmap and resets the context.
        pub fn canvas_set_width(canvas: Canvas, width: f64) {
            let mut surface = lock(&canvas.0);
            let height = surface.height;
            *surface = Surface::new(dimension(width), height);
        }

        pub fn canvas_set_height(canvas: Canvas, height: f64) {
            let mut surface = lock(&canvas.0);
            let width = surface.width;
            *surface = Surface::new(width, dimension(height));
        }

        /// `canvas.getContext(kind)`: the 2D context for `'2d'`, `null` for other kinds.
        pub fn canvas_context(canvas: Canvas, kind: &[u16]) -> Option<Context> {
            (kind == units("2d").as_slice()).then_some(Context(canvas))
        }

        fn png(canvas: &Canvas) -> Option<Vec<u8>> {
            lock(&canvas.0).pixmap.as_ref().and_then(|pixmap| pixmap.encode_png().ok())
        }

        /// `canvas.toDataURL(type?)`: a PNG (the type every canvas supports), or `data:,` for a
        /// canvas with no pixels.
        pub fn canvas_data_url(canvas: Canvas, _media_type: Option<Vec<u16>>) -> Vec<u16> {
            match png(&canvas) {
                Some(bytes) => data_url(&bytes),
                None => units("data:,"),
            }
        }

        fn blob(canvas: &Canvas) -> Option<super::super::__tsr_host_blob::Blob> {
            png(canvas).map(|bytes| {
                super::super::__tsr_host_blob::build(
                    ::std::vec![super::super::__tsr_host_blob::from_bytes(bytes)],
                    &units("image/png"),
                )
            })
        }

        // @helper host_canvas_blob
        /// `canvas.toBlob(callback, type?)`: the callback gets the PNG (or `null` for a canvas
        /// with no pixels) after a host task.
        pub fn canvas_to_blob(
            canvas: Canvas,
            callback: super::super::__tsr_func::Func<
                dyn Fn(Option<super::super::__tsr_host_blob::Blob>) -> Result<(), Error> + Send + Sync,
            >,
            _media_type: Option<Vec<u16>>,
        ) {
            let encoded = blob(&canvas);
            super::super::__tsr_async::host_ready(Ok(encoded)).observe(move |outcome| {
                if let Ok(encoded) = outcome {
                    super::super::__tsr_async::queue_microtask(move || {
                        let callback = &callback;
                        (callback.0)(encoded)
                    });
                }
            });
        }

        /// `offscreen.convertToBlob(options?)`: a promise of the PNG.
        pub fn canvas_convert_to_blob(
            canvas: Canvas,
            _media_type: Option<Vec<u16>>,
        ) -> super::super::__tsr_async::Promise<super::super::__tsr_host_blob::Blob> {
            match blob(&canvas) {
                Some(encoded) => super::super::__tsr_async::host_ready(Ok(encoded)),
                None => super::super::__tsr_async::Promise::rejected(dom_exception(
                    "IndexSizeError",
                    "Failed to execute 'convertToBlob' on 'OffscreenCanvas': The canvas has no pixels.",
                )),
            }
        }
        // @end-helper

        pub fn context_canvas(context: Context) -> Canvas {
            context.0
        }

        fn surface(context: &Context) -> MutexGuard<'_, Surface> {
            lock(&context.0.0)
        }

        pub fn context_save(context: Context) {
            let mut surface = surface(&context);
            let state = surface.state.clone();
            surface.saved.push(state);
        }

        pub fn context_restore(context: Context) {
            let mut surface = surface(&context);
            if let Some(state) = surface.saved.pop() {
                surface.state = state;
            }
        }

        pub fn context_reset(context: Context) {
            let mut surface = surface(&context);
            let (width, height) = (surface.width, surface.height);
            *surface = Surface::new(width, height);
        }

        // Transforms.

        fn apply(context: &Context, values: &[f64], after: skia::Transform) {
            if finite(values) {
                let mut surface = surface(context);
                surface.state.transform = surface.state.transform.pre_concat(after);
            }
        }

        pub fn context_scale(context: Context, x: f64, y: f64) {
            apply(&context, &[x, y], skia::Transform::from_scale(x as f32, y as f32));
        }

        pub fn context_translate(context: Context, x: f64, y: f64) {
            apply(&context, &[x, y], skia::Transform::from_translate(x as f32, y as f32));
        }

        pub fn context_rotate(context: Context, angle: f64) {
            let (sin, cos) = angle.sin_cos();
            apply(
                &context,
                &[angle],
                skia::Transform::from_row(cos as f32, sin as f32, -sin as f32, cos as f32, 0.0, 0.0),
            );
        }

        #[allow(clippy::many_single_char_names)]
        pub fn context_transform(context: Context, a: f64, b: f64, c: f64, d: f64, e: f64, f: f64) {
            apply(
                &context,
                &[a, b, c, d, e, f],
                skia::Transform::from_row(a as f32, b as f32, c as f32, d as f32, e as f32, f as f32),
            );
        }

        #[allow(clippy::many_single_char_names)]
        pub fn context_set_transform(context: Context, a: f64, b: f64, c: f64, d: f64, e: f64, f: f64) {
            if finite(&[a, b, c, d, e, f]) {
                surface(&context).state.transform =
                    skia::Transform::from_row(a as f32, b as f32, c as f32, d as f32, e as f32, f as f32);
            }
        }

        pub fn context_reset_transform(context: Context) {
            surface(&context).state.transform = skia::Transform::identity();
        }

        // Styles and state.

        pub fn context_set_fill_color(context: Context, value: &[u16]) {
            if let Some(parsed) = color(value) {
                surface(&context).state.fill = Style::Color(parsed);
            }
        }

        pub fn context_set_stroke_color(context: Context, value: &[u16]) {
            if let Some(parsed) = color(value) {
                surface(&context).state.stroke = Style::Color(parsed);
            }
        }

        pub fn context_set_fill_gradient(context: Context, gradient: Gradient) {
            surface(&context).state.fill = Style::Gradient(gradient);
        }

        pub fn context_set_stroke_gradient(context: Context, gradient: Gradient) {
            surface(&context).state.stroke = Style::Gradient(gradient);
        }

        fn style_text(style: &Style) -> Vec<u16> {
            match style {
                Style::Color(color) => units(&serialize(*color)),
                Style::Gradient(_) => units("[object CanvasGradient]"),
            }
        }

        /// `fillStyle` read as a string: a color as canvas serializes it.
        pub fn context_fill_color(context: Context) -> Vec<u16> {
            style_text(&surface(&context).state.fill)
        }

        pub fn context_stroke_color(context: Context) -> Vec<u16> {
            style_text(&surface(&context).state.stroke)
        }

        pub fn context_line_width(context: Context) -> f64 {
            surface(&context).state.line_width
        }

        pub fn context_set_line_width(context: Context, width: f64) {
            if width.is_finite() && width > 0.0 {
                surface(&context).state.line_width = width;
            }
        }

        pub fn context_global_alpha(context: Context) -> f64 {
            surface(&context).state.alpha
        }

        pub fn context_set_global_alpha(context: Context, alpha: f64) {
            if (0.0..=1.0).contains(&alpha) {
                surface(&context).state.alpha = alpha;
            }
        }

        pub fn context_miter_limit(context: Context) -> f64 {
            surface(&context).state.miter_limit
        }

        pub fn context_set_miter_limit(context: Context, limit: f64) {
            if limit.is_finite() && limit > 0.0 {
                surface(&context).state.miter_limit = limit;
            }
        }

        pub fn context_line_cap(context: Context) -> Vec<u16> {
            units(match surface(&context).state.line_cap {
                skia::LineCap::Butt => "butt",
                skia::LineCap::Round => "round",
                skia::LineCap::Square => "square",
            })
        }

        pub fn context_set_line_cap(context: Context, value: &[u16]) {
            let cap = match text(value).as_str() {
                "butt" => skia::LineCap::Butt,
                "round" => skia::LineCap::Round,
                "square" => skia::LineCap::Square,
                _ => return,
            };
            surface(&context).state.line_cap = cap;
        }

        pub fn context_line_join(context: Context) -> Vec<u16> {
            units(match surface(&context).state.line_join {
                skia::LineJoin::Round => "round",
                skia::LineJoin::Bevel => "bevel",
                _ => "miter",
            })
        }

        pub fn context_set_line_join(context: Context, value: &[u16]) {
            let join = match text(value).as_str() {
                "miter" => skia::LineJoin::Miter,
                "round" => skia::LineJoin::Round,
                "bevel" => skia::LineJoin::Bevel,
                _ => return,
            };
            surface(&context).state.line_join = join;
        }

        pub fn context_set_line_dash(context: Context, segments: Vec<f64>) {
            if segments.iter().any(|value| !value.is_finite() || *value < 0.0) {
                return;
            }
            let mut segments = segments;
            if segments.len() % 2 == 1 {
                segments.extend_from_within(..);
            }
            surface(&context).state.dash = segments;
        }

        pub fn context_line_dash(context: Context) -> Vec<f64> {
            surface(&context).state.dash.clone()
        }

        pub fn context_line_dash_offset(context: Context) -> f64 {
            surface(&context).state.dash_offset
        }

        pub fn context_set_line_dash_offset(context: Context, offset: f64) {
            if offset.is_finite() {
                surface(&context).state.dash_offset = offset;
            }
        }

        pub fn context_composite(context: Context) -> Vec<u16> {
            units(&surface(&context).state.composite)
        }

        pub fn context_set_composite(context: Context, value: &[u16]) {
            use skia::BlendMode as B;
            let name = text(value);
            let mode = match name.as_str() {
                "source-over" => B::SourceOver,
                "source-in" => B::SourceIn,
                "source-out" => B::SourceOut,
                "source-atop" => B::SourceAtop,
                "destination-over" => B::DestinationOver,
                "destination-in" => B::DestinationIn,
                "destination-out" => B::DestinationOut,
                "destination-atop" => B::DestinationAtop,
                "lighter" => B::Plus,
                "copy" => B::Source,
                "xor" => B::Xor,
                "multiply" => B::Multiply,
                "screen" => B::Screen,
                "overlay" => B::Overlay,
                "darken" => B::Darken,
                "lighten" => B::Lighten,
                "color-dodge" => B::ColorDodge,
                "color-burn" => B::ColorBurn,
                "hard-light" => B::HardLight,
                "soft-light" => B::SoftLight,
                "difference" => B::Difference,
                "exclusion" => B::Exclusion,
                "hue" => B::Hue,
                "saturation" => B::Saturation,
                "color" => B::Color,
                "luminosity" => B::Luminosity,
                _ => return,
            };
            let mut surface = surface(&context);
            surface.state.blend = mode;
            surface.state.composite = name;
        }

        pub fn context_font(context: Context) -> Vec<u16> {
            units(&surface(&context).state.font)
        }

        pub fn context_set_font(context: Context, value: &[u16]) {
            surface(&context).state.font = text(value);
        }

        pub fn context_text_align(context: Context) -> Vec<u16> {
            units(&surface(&context).state.text_align)
        }

        pub fn context_set_text_align(context: Context, value: &[u16]) {
            let value = text(value);
            if ["start", "end", "left", "right", "center"].contains(&value.as_str()) {
                surface(&context).state.text_align = value;
            }
        }

        pub fn context_text_baseline(context: Context) -> Vec<u16> {
            units(&surface(&context).state.text_baseline)
        }

        pub fn context_set_text_baseline(context: Context, value: &[u16]) {
            let value = text(value);
            if ["top", "hanging", "middle", "alphabetic", "ideographic", "bottom"].contains(&value.as_str()) {
                surface(&context).state.text_baseline = value;
            }
        }

        pub fn context_image_smoothing(context: Context) -> bool {
            surface(&context).state.smoothing
        }

        pub fn context_set_image_smoothing(context: Context, on: bool) {
            surface(&context).state.smoothing = on;
        }

        // The current path.

        pub fn context_begin_path(context: Context) {
            surface(&context).path = Shape::default();
        }

        pub fn context_close_path(context: Context) {
            surface(&context).path.close();
        }

        pub fn context_move_to(context: Context, x: f64, y: f64) {
            if finite(&[x, y]) {
                let mut surface = surface(&context);
                let at = point(surface.state.transform, x, y);
                surface.path.move_to(at);
            }
        }

        pub fn context_line_to(context: Context, x: f64, y: f64) {
            if finite(&[x, y]) {
                let mut surface = surface(&context);
                let at = point(surface.state.transform, x, y);
                surface.path.line_to(at);
            }
        }

        pub fn context_quadratic_curve_to(context: Context, cx: f64, cy: f64, x: f64, y: f64) {
            if finite(&[cx, cy, x, y]) {
                let mut surface = surface(&context);
                let t = surface.state.transform;
                surface.path.quad_to(point(t, cx, cy), point(t, x, y));
            }
        }

        pub fn context_bezier_curve_to(context: Context, ax: f64, ay: f64, bx: f64, by: f64, x: f64, y: f64) {
            if finite(&[ax, ay, bx, by, x, y]) {
                let mut surface = surface(&context);
                let t = surface.state.transform;
                surface.path.cubic_to(point(t, ax, ay), point(t, bx, by), point(t, x, y));
            }
        }

        pub fn context_rect(context: Context, x: f64, y: f64, w: f64, h: f64) {
            if finite(&[x, y, w, h]) {
                let mut surface = surface(&context);
                let t = surface.state.transform;
                surface.path.rect(t, x, y, w, h);
            }
        }

        fn negative_radius(method: &str, owner: &str, radius: f64) -> Error {
            dom_exception(
                "IndexSizeError",
                &::std::format!("Failed to execute '{method}' on '{owner}': The radius provided ({radius}) is negative."),
            )
        }

        pub fn context_arc(
            context: Context,
            x: f64,
            y: f64,
            radius: f64,
            start: f64,
            end: f64,
            counterclockwise: bool,
        ) -> Result<(), Error> {
            if !finite(&[x, y, radius, start, end]) {
                return Ok(());
            }
            if radius < 0.0 {
                return Err(negative_radius("arc", "CanvasRenderingContext2D", radius));
            }
            let mut surface = surface(&context);
            let t = surface.state.transform;
            surface.path.ellipse(t, x, y, radius, radius, 0.0, start, end, counterclockwise);
            Ok(())
        }

        #[allow(clippy::too_many_arguments)]
        pub fn context_ellipse(
            context: Context,
            x: f64,
            y: f64,
            rx: f64,
            ry: f64,
            rotation: f64,
            start: f64,
            end: f64,
            counterclockwise: bool,
        ) -> Result<(), Error> {
            if !finite(&[x, y, rx, ry, rotation, start, end]) {
                return Ok(());
            }
            if rx < 0.0 || ry < 0.0 {
                return Err(dom_exception(
                    "IndexSizeError",
                    &::std::format!(
                        "Failed to execute 'ellipse' on 'CanvasRenderingContext2D': The {} provided ({}) is negative.",
                        if rx < 0.0 { "major-axis radius" } else { "minor-axis radius" },
                        if rx < 0.0 { rx } else { ry }
                    ),
                ));
            }
            let mut surface = surface(&context);
            let t = surface.state.transform;
            surface.path.ellipse(t, x, y, rx, ry, rotation, start, end, counterclockwise);
            Ok(())
        }

        // Drawing.

        fn fill_rule(rule: Option<Vec<u16>>) -> skia::FillRule {
            match rule {
                Some(rule) if rule == units("evenodd") => skia::FillRule::EvenOdd,
                _ => skia::FillRule::Winding,
            }
        }

        /// The paint of a style with the state's alpha and blend mode, its shader mapped by
        /// `shader_space` (from the path's coordinates to the user space of the state).
        fn paint(state: &State, style: &Style, shader_space: skia::Transform) -> Option<skia::Paint<'static>> {
            let mut paint = skia::Paint {
                anti_alias: true,
                blend_mode: state.blend,
                ..skia::Paint::default()
            };
            match style {
                Style::Color(color) => {
                    let mut color = *color;
                    color.apply_opacity(state.alpha as f32);
                    paint.set_color(color);
                }
                Style::Gradient(gradient) => {
                    let mut shader = gradient.shader()?;
                    shader.apply_opacity(state.alpha as f32);
                    shader.transform(shader_space);
                    paint.shader = shader;
                }
            }
            Some(paint)
        }

        fn stroke(state: &State) -> skia::Stroke {
            skia::Stroke {
                width: state.line_width as f32,
                miter_limit: state.miter_limit as f32,
                line_cap: state.line_cap,
                line_join: state.line_join,
                dash: if state.dash.is_empty() {
                    None
                } else {
                    skia::StrokeDash::new(state.dash.iter().map(|&v| v as f32).collect(), state.dash_offset as f32)
                },
            }
        }

        /// The map from a path's coordinates (drawn with `transform`) to the user space of the
        /// state, where styles are placed.
        fn shader_space(state: &State, transform: skia::Transform) -> skia::Transform {
            transform.invert().map_or(state.transform, |inverse| inverse.pre_concat(state.transform))
        }

        /// Fills `path`, whose coordinates `transform` maps to the device.
        fn fill_shape(surface: &mut Surface, path: &skia::Path, rule: skia::FillRule, transform: skia::Transform) {
            let state = surface.state.clone();
            let Some(paint) = paint(&state, &state.fill, shader_space(&state, transform)) else {
                return;
            };
            if let Some(pixmap) = surface.pixmap.as_mut() {
                pixmap.fill_path(path, &paint, rule, transform, state.clip.as_ref());
            }
        }

        /// Strokes `path` (in user space) with the state's line, mapped by `transform`.
        fn stroke_shape(surface: &mut Surface, path: &skia::Path, transform: skia::Transform) {
            let state = surface.state.clone();
            let Some(paint) = paint(&state, &state.stroke, shader_space(&state, transform)) else {
                return;
            };
            if let Some(pixmap) = surface.pixmap.as_mut() {
                pixmap.stroke_path(path, &paint, &stroke(&state), transform, state.clip.as_ref());
            }
        }

        pub fn context_fill(context: Context, rule: Option<Vec<u16>>) {
            let mut surface = surface(&context);
            if let Some(path) = surface.path.path() {
                fill_shape(&mut surface, &path, fill_rule(rule), skia::Transform::identity());
            }
        }

        pub fn context_fill_path(context: Context, path: Path2D, rule: Option<Vec<u16>>) {
            let shape = lock(&path.0).path();
            let mut surface = surface(&context);
            let transform = surface.state.transform;
            if let Some(shape) = shape {
                fill_shape(&mut surface, &shape, fill_rule(rule), transform);
            }
        }

        /// `stroke()`: the current path is in device space, so it is mapped back to user space,
        /// where the line width applies.
        pub fn context_stroke(context: Context) {
            let mut surface = surface(&context);
            let transform = surface.state.transform;
            let user = surface
                .path
                .path()
                .zip(transform.invert())
                .and_then(|(path, inverse)| path.transform(inverse));
            if let Some(user) = user {
                stroke_shape(&mut surface, &user, transform);
            }
        }

        pub fn context_stroke_path(context: Context, path: Path2D) {
            let shape = lock(&path.0).path();
            let mut surface = surface(&context);
            let transform = surface.state.transform;
            if let Some(shape) = shape {
                stroke_shape(&mut surface, &shape, transform);
            }
        }

        fn clip_with(surface: &mut Surface, path: &skia::Path, rule: skia::FillRule, transform: skia::Transform) {
            let (width, height) = (surface.width, surface.height);
            match surface.state.clip.as_mut() {
                Some(mask) => mask.intersect_path(path, rule, true, transform),
                None => {
                    if let Some(mut mask) = skia::Mask::new(width, height) {
                        mask.fill_path(path, rule, true, transform);
                        surface.state.clip = Some(mask);
                    }
                }
            }
        }

        pub fn context_clip(context: Context, rule: Option<Vec<u16>>) {
            let mut surface = surface(&context);
            match surface.path.path() {
                Some(path) => clip_with(&mut surface, &path, fill_rule(rule), skia::Transform::identity()),
                // An empty path clips everything away.
                None => {
                    let (width, height) = (surface.width, surface.height);
                    surface.state.clip = skia::Mask::new(width, height);
                }
            }
        }

        pub fn context_clip_path(context: Context, path: Path2D, rule: Option<Vec<u16>>) {
            let shape = lock(&path.0).path();
            let mut surface = surface(&context);
            let transform = surface.state.transform;
            if let Some(shape) = shape {
                clip_with(&mut surface, &shape, fill_rule(rule), transform);
            }
        }

        fn rect_path(x: f64, y: f64, w: f64, h: f64) -> Option<skia::Path> {
            let (x, w) = if w < 0.0 { (x + w, -w) } else { (x, w) };
            let (y, h) = if h < 0.0 { (y + h, -h) } else { (y, h) };
            skia::Rect::from_xywh(x as f32, y as f32, w as f32, h as f32).map(skia::PathBuilder::from_rect)
        }

        pub fn context_fill_rect(context: Context, x: f64, y: f64, w: f64, h: f64) {
            if !finite(&[x, y, w, h]) {
                return;
            }
            let mut surface = surface(&context);
            let transform = surface.state.transform;
            if let Some(path) = rect_path(x, y, w, h) {
                fill_shape(&mut surface, &path, skia::FillRule::Winding, transform);
            }
        }

        pub fn context_stroke_rect(context: Context, x: f64, y: f64, w: f64, h: f64) {
            if !finite(&[x, y, w, h]) {
                return;
            }
            let mut surface = surface(&context);
            let transform = surface.state.transform;
            let mut shape = Shape::default();
            shape.rect(skia::Transform::identity(), x, y, w, h);
            if let Some(path) = shape.path() {
                stroke_shape(&mut surface, &path, transform);
            }
        }

        pub fn context_clear_rect(context: Context, x: f64, y: f64, w: f64, h: f64) {
            if !finite(&[x, y, w, h]) {
                return;
            }
            let mut surface = surface(&context);
            let transform = surface.state.transform;
            let clip = surface.state.clip.clone();
            if let (Some(path), Some(pixmap)) = (rect_path(x, y, w, h), surface.pixmap.as_mut()) {
                let paint = skia::Paint {
                    blend_mode: skia::BlendMode::Clear,
                    anti_alias: false,
                    ..skia::Paint::default()
                };
                pixmap.fill_path(&path, &paint, skia::FillRule::Winding, transform, clip.as_ref());
            }
        }

        // Gradients.

        pub fn context_linear_gradient(_context: Context, x0: f64, y0: f64, x1: f64, y1: f64) -> Gradient {
            Gradient(Arc::new(Mutex::new(GradientData {
                geometry: [x0, y0, x1, y1].iter().map(|&v| v as f32).collect(),
                stops: Vec::new(),
            })))
        }

        pub fn context_radial_gradient(
            _context: Context,
            x0: f64,
            y0: f64,
            r0: f64,
            x1: f64,
            y1: f64,
            r1: f64,
        ) -> Result<Gradient, Error> {
            if r0 < 0.0 || r1 < 0.0 {
                return Err(negative_radius(
                    "createRadialGradient",
                    "CanvasRenderingContext2D",
                    if r0 < 0.0 { r0 } else { r1 },
                ));
            }
            Ok(Gradient(Arc::new(Mutex::new(GradientData {
                geometry: [x0, y0, r0, x1, y1, r1].iter().map(|&v| v as f32).collect(),
                stops: Vec::new(),
            }))))
        }

        // Pixels.

        fn image_size(width: f64, height: f64) -> Result<(u32, u32), Error> {
            let (w, h) = (width.trunc().abs(), height.trunc().abs());
            for (value, name) in [(w, "width"), (h, "height")] {
                if value == 0.0 || !value.is_finite() {
                    return Err(dom_exception(
                        "IndexSizeError",
                        &::std::format!("The source {name} is 0."),
                    ));
                }
            }
            if w * h * 4.0 > f64::from(u32::MAX) {
                return Err(Error::new("RangeError", units("Out of memory at ImageData creation")));
            }
            Ok((w as u32, h as u32))
        }

        pub fn image_data_new(width: f64, height: f64) -> Result<ImageData, Error> {
            let (width, height) = image_size(width, height)?;
            Ok(ImageData(Arc::new(Mutex::new(Pixels {
                width,
                height,
                data: ::std::vec![0; (width as usize) * (height as usize) * 4],
            }))))
        }

        pub fn context_create_image_data(_context: Context, width: f64, height: f64) -> Result<ImageData, Error> {
            image_data_new(width, height)
        }

        pub fn image_data_width(image: ImageData) -> f64 {
            f64::from(lock(&image.0).width)
        }

        pub fn image_data_height(image: ImageData) -> f64 {
            f64::from(lock(&image.0).height)
        }

        /// `imageData.data` read as bytes (a copy).
        pub fn image_data_bytes(image: ImageData) -> Vec<u8> {
            lock(&image.0).data.clone()
        }

        /// `imageData.data.set(source, offset?)`: a `RangeError` when it does not fit.
        pub fn image_data_set(image: ImageData, source: &[u8], offset: f64) -> Result<(), Error> {
            let mut pixels = lock(&image.0);
            let offset = offset.trunc();
            if offset < 0.0 || offset + source.len() as f64 > pixels.data.len() as f64 {
                return Err(Error::new("RangeError", units("offset is out of bounds")));
            }
            let offset = offset as usize;
            pixels.data[offset..offset + source.len()].copy_from_slice(source);
            Ok(())
        }

        /// `context.putImageData(image, dx, dy)`: the pixels replace the canvas's, with no
        /// transform, alpha, compositing or clip.
        pub fn context_put_image_data(context: Context, image: ImageData, dx: f64, dy: f64) {
            if !finite(&[dx, dy]) {
                return;
            }
            let pixels = lock(&image.0);
            let mut surface = surface(&context);
            let Some(pixmap) = surface.pixmap.as_mut() else {
                return;
            };
            let (width, height) = (i64::from(pixmap.width()), i64::from(pixmap.height()));
            let (dx, dy) = (dx.trunc() as i64, dy.trunc() as i64);
            let stride = i64::from(pixels.width);
            let target = pixmap.pixels_mut();
            for row in 0..i64::from(pixels.height) {
                for column in 0..stride {
                    let (x, y) = (dx + column, dy + row);
                    if !(0..width).contains(&x) || !(0..height).contains(&y) {
                        continue;
                    }
                    let at = ((row * stride + column) * 4) as usize;
                    let rgba = &pixels.data[at..at + 4];
                    target[(y * width + x) as usize] =
                        skia::ColorU8::from_rgba(rgba[0], rgba[1], rgba[2], rgba[3]).premultiply();
                }
            }
        }

        /// `context.getImageData(sx, sy, sw, sh)`: straight-alpha pixels, transparent outside the
        /// canvas.
        pub fn context_get_image_data(context: Context, sx: f64, sy: f64, sw: f64, sh: f64) -> Result<ImageData, Error> {
            let (x0, w) = if sw < 0.0 { (sx + sw, -sw) } else { (sx, sw) };
            let (y0, h) = if sh < 0.0 { (sy + sh, -sh) } else { (sy, sh) };
            let image = image_data_new(w, h)?;
            {
                let surface = surface(&context);
                let mut pixels = lock(&image.0);
                if let Some(pixmap) = surface.pixmap.as_ref() {
                    let (width, height) = (i64::from(pixmap.width()), i64::from(pixmap.height()));
                    let (x0, y0) = (x0.trunc() as i64, y0.trunc() as i64);
                    let stride = i64::from(pixels.width);
                    let source = pixmap.pixels();
                    for row in 0..i64::from(pixels.height) {
                        for column in 0..stride {
                            let (x, y) = (x0 + column, y0 + row);
                            if !(0..width).contains(&x) || !(0..height).contains(&y) {
                                continue;
                            }
                            let color = source[(y * width + x) as usize].demultiply();
                            let at = ((row * stride + column) * 4) as usize;
                            pixels.data[at..at + 4]
                                .copy_from_slice(&[color.red(), color.green(), color.blue(), color.alpha()]);
                        }
                    }
                }
            }
            Ok(image)
        }

        /// `context.drawImage(canvas, sx, sy, sw, sh, dx, dy, dw, dh)` (the shorter forms fill
        /// in the whole source and its size).
        #[allow(clippy::too_many_arguments)]
        pub fn context_draw_canvas(
            context: Context,
            source: Canvas,
            sx: f64,
            sy: f64,
            sw: f64,
            sh: f64,
            dx: f64,
            dy: f64,
            dw: f64,
            dh: f64,
        ) -> Result<(), Error> {
            if !finite(&[sx, sy, sw, sh, dx, dy, dw, dh]) || sw == 0.0 || sh == 0.0 || dw == 0.0 || dh == 0.0 {
                return Ok(());
            }
            // A copy, so a canvas can draw itself.
            let Some(image) = lock(&source.0).pixmap.clone() else {
                return Err(dom_exception(
                    "InvalidStateError",
                    "Failed to execute 'drawImage' on 'CanvasRenderingContext2D': The image argument is a canvas element with a width or height of 0.",
                ));
            };
            let mut surface = surface(&context);
            let state = surface.state.clone();
            let transform = state
                .transform
                .pre_concat(skia::Transform::from_translate(dx as f32, dy as f32))
                .pre_concat(skia::Transform::from_scale((dw / sw) as f32, (dh / sh) as f32))
                .pre_concat(skia::Transform::from_translate(-sx as f32, -sy as f32));
            let Some(bounds) = rect_path(sx, sy, sw, sh) else {
                return Ok(());
            };
            let quality = if state.smoothing { skia::FilterQuality::Bilinear } else { skia::FilterQuality::Nearest };
            let fill = skia::Paint {
                shader: skia::Pattern::new(
                    image.as_ref(),
                    skia::SpreadMode::Pad,
                    quality,
                    state.alpha as f32,
                    skia::Transform::identity(),
                ),
                blend_mode: state.blend,
                anti_alias: true,
                ..skia::Paint::default()
            };
            if let Some(pixmap) = surface.pixmap.as_mut() {
                pixmap.fill_path(&bounds, &fill, skia::FillRule::Winding, transform, state.clip.as_ref());
            }
            Ok(())
        }

        /// `drawImage(canvas, dx, dy)`: the whole canvas at its size.
        pub fn context_draw_canvas_at(context: Context, source: Canvas, dx: f64, dy: f64) -> Result<(), Error> {
            let (w, h) = (canvas_width(source.clone()), canvas_height(source.clone()));
            context_draw_canvas(context, source, 0.0, 0.0, w, h, dx, dy, w, h)
        }

        /// `drawImage(canvas, dx, dy, dw, dh)`: the whole canvas scaled to a rectangle.
        pub fn context_draw_canvas_sized(context: Context, source: Canvas, dx: f64, dy: f64, dw: f64, dh: f64) -> Result<(), Error> {
            let (w, h) = (canvas_width(source.clone()), canvas_height(source.clone()));
            context_draw_canvas(context, source, 0.0, 0.0, w, h, dx, dy, dw, dh)
        }

        // Text: not drawn natively.

        fn no_text(method: &str) -> Error {
            dom_exception(
                "NotSupportedError",
                &::std::format!("CanvasRenderingContext2D.{method} needs fonts, which compiled code has only in a browser"),
            )
        }

        pub fn context_fill_text(_context: Context, _text: &[u16], _x: f64, _y: f64, _max: Option<f64>) -> Result<(), Error> {
            Err(no_text("fillText"))
        }

        pub fn context_stroke_text(_context: Context, _text: &[u16], _x: f64, _y: f64, _max: Option<f64>) -> Result<(), Error> {
            Err(no_text("strokeText"))
        }

        pub fn context_measure_text(_context: Context, _text: &[u16]) -> Result<f64, Error> {
            Err(no_text("measureText"))
        }

        // Path2D.

        fn shape(path: &Path2D) -> MutexGuard<'_, Shape> {
            lock(&path.0)
        }

        pub fn path_new() -> Path2D {
            Path2D(Arc::new(Mutex::new(Shape::default())))
        }

        pub fn path_copy(path: Path2D) -> Path2D {
            Path2D(Arc::new(Mutex::new(shape(&path).clone())))
        }

        /// `new Path2D(svgPathData)`: SVG path data; an error stops at the last good segment.
        pub fn path_svg(data: &[u16]) -> Path2D {
            let data = text(data);
            let mut built = Shape::default();
            let id = skia::Transform::identity();
            for segment in ::svgtypes::SimplifyingPathParser::from(data.as_str()) {
                let Ok(segment) = segment else {
                    break;
                };
                match segment {
                    ::svgtypes::SimplePathSegment::MoveTo { x, y } => built.move_to(point(id, x, y)),
                    ::svgtypes::SimplePathSegment::LineTo { x, y } => built.line_to(point(id, x, y)),
                    ::svgtypes::SimplePathSegment::Quadratic { x1, y1, x, y } => {
                        built.quad_to(point(id, x1, y1), point(id, x, y));
                    }
                    ::svgtypes::SimplePathSegment::CurveTo { x1, y1, x2, y2, x, y } => {
                        built.cubic_to(point(id, x1, y1), point(id, x2, y2), point(id, x, y));
                    }
                    ::svgtypes::SimplePathSegment::ClosePath => built.close(),
                }
            }
            Path2D(Arc::new(Mutex::new(built)))
        }

        pub fn path_move_to(path: Path2D, x: f64, y: f64) {
            if finite(&[x, y]) {
                shape(&path).move_to(point(skia::Transform::identity(), x, y));
            }
        }

        pub fn path_line_to(path: Path2D, x: f64, y: f64) {
            if finite(&[x, y]) {
                shape(&path).line_to(point(skia::Transform::identity(), x, y));
            }
        }

        pub fn path_quadratic_curve_to(path: Path2D, cx: f64, cy: f64, x: f64, y: f64) {
            if finite(&[cx, cy, x, y]) {
                let id = skia::Transform::identity();
                shape(&path).quad_to(point(id, cx, cy), point(id, x, y));
            }
        }

        pub fn path_bezier_curve_to(path: Path2D, ax: f64, ay: f64, bx: f64, by: f64, x: f64, y: f64) {
            if finite(&[ax, ay, bx, by, x, y]) {
                let id = skia::Transform::identity();
                shape(&path).cubic_to(point(id, ax, ay), point(id, bx, by), point(id, x, y));
            }
        }

        pub fn path_rect(path: Path2D, x: f64, y: f64, w: f64, h: f64) {
            if finite(&[x, y, w, h]) {
                shape(&path).rect(skia::Transform::identity(), x, y, w, h);
            }
        }

        pub fn path_close(path: Path2D) {
            shape(&path).close();
        }

        pub fn path_arc(path: Path2D, x: f64, y: f64, radius: f64, start: f64, end: f64, counterclockwise: bool) -> Result<(), Error> {
            if !finite(&[x, y, radius, start, end]) {
                return Ok(());
            }
            if radius < 0.0 {
                return Err(negative_radius("arc", "Path2D", radius));
            }
            shape(&path).ellipse(skia::Transform::identity(), x, y, radius, radius, 0.0, start, end, counterclockwise);
            Ok(())
        }

        #[allow(clippy::too_many_arguments)]
        pub fn path_ellipse(
            path: Path2D,
            x: f64,
            y: f64,
            rx: f64,
            ry: f64,
            rotation: f64,
            start: f64,
            end: f64,
            counterclockwise: bool,
        ) -> Result<(), Error> {
            if !finite(&[x, y, rx, ry, rotation, start, end]) {
                return Ok(());
            }
            if rx < 0.0 || ry < 0.0 {
                return Err(negative_radius("ellipse", "Path2D", rx.min(ry)));
            }
            shape(&path).ellipse(skia::Transform::identity(), x, y, rx, ry, rotation, start, end, counterclockwise);
            Ok(())
        }

        pub fn path_add(path: Path2D, other: Path2D) {
            let added = shape(&other).clone();
            let mut target = shape(&path);
            target.segments.extend(added.segments);
            if added.start.is_some() {
                target.start = added.start;
            }
        }
    }

    #[cfg(target_arch = "wasm32")]
    mod web {
        //! The JavaScript host's canvas, through reflection: each canvas object is a handle in a
        //! table of this thread's JavaScript values (generated types must be `Send`, and a
        //! JavaScript value is not).
        use super::{Error, text, units};
        use ::std::string::String;
        use ::std::sync::Arc;
        use ::std::vec::Vec;
        use ::wasm_bindgen::{JsCast, JsValue};

        ::std::thread_local! {
            static VALUES: ::core::cell::RefCell<Vec<Option<JsValue>>> = const { ::core::cell::RefCell::new(Vec::new()) };
        }

        /// A JavaScript object, freed from the table when its last handle drops.
        #[derive(Debug)]
        struct Slot(usize);

        impl Drop for Slot {
            fn drop(&mut self) {
                VALUES.with(|values| {
                    if let Some(value) = values.borrow_mut().get_mut(self.0) {
                        *value = None;
                    }
                });
            }
        }

        #[derive(Clone, Debug)]
        struct Handle(Arc<Slot>);

        impl PartialEq for Handle {
            fn eq(&self, other: &Self) -> bool {
                self.value() == other.value()
            }
        }

        impl Handle {
            fn new(value: JsValue) -> Handle {
                VALUES.with(|values| {
                    let mut values = values.borrow_mut();
                    let index = values.iter().position(Option::is_none).unwrap_or_else(|| {
                        values.push(None);
                        values.len() - 1
                    });
                    values[index] = Some(value);
                    Handle(Arc::new(Slot(index)))
                })
            }

            fn value(&self) -> JsValue {
                VALUES.with(|values| values.borrow()[self.0.0].clone().unwrap_or(JsValue::UNDEFINED))
            }

            fn get(&self, name: &str) -> JsValue {
                ::js_sys::Reflect::get(&self.value(), &JsValue::from_str(name)).unwrap_or(JsValue::UNDEFINED)
            }

            fn set(&self, name: &str, value: &JsValue) {
                let _ = ::js_sys::Reflect::set(&self.value(), &JsValue::from_str(name), value);
            }

            /// Calls a method; a JavaScript exception becomes the compiled program's error.
            fn call(&self, name: &str, args: &[JsValue]) -> Result<JsValue, Error> {
                let target = self.value();
                let method: ::js_sys::Function = self
                    .get(name)
                    .dyn_into()
                    .map_err(|_| Error::new("TypeError", units(&::std::format!("{name} is not a function"))))?;
                let list: ::js_sys::Array = args.iter().collect();
                method.apply(&target, &list).map_err(thrown)
            }

            fn run(&self, name: &str, args: &[JsValue]) {
                let _ = self.call(name, args);
            }
        }

        /// A JavaScript exception as a compiled error: its name and message.
        fn thrown(error: JsValue) -> Error {
            let field = |key: &str| {
                ::js_sys::Reflect::get(&error, &JsValue::from_str(key))
                    .ok()
                    .and_then(|value| value.as_string())
            };
            let name = field("name").unwrap_or_else(|| String::from("Error"));
            let message = field("message").unwrap_or_default();
            if ["IndexSizeError", "SyntaxError", "InvalidStateError", "NotSupportedError", "SecurityError"]
                .contains(&name.as_str())
            {
                Error::dom_exception(&name, units(&message))
            } else {
                Error::new(&name, units(&message))
            }
        }

        fn global(name: &str) -> JsValue {
            ::js_sys::Reflect::get(&::js_sys::global(), &JsValue::from_str(name)).unwrap_or(JsValue::UNDEFINED)
        }

        fn construct(name: &str, args: &[JsValue]) -> Result<JsValue, Error> {
            let class: ::js_sys::Function = global(name)
                .dyn_into()
                .map_err(|_| Error::new("ReferenceError", units(&::std::format!("{name} is not defined"))))?;
            let list: ::js_sys::Array = args.iter().collect();
            ::js_sys::Reflect::construct(&class, &list).map_err(thrown)
        }

        fn string(value: &[u16]) -> JsValue {
            JsValue::from_str(&text(value))
        }

        fn number(value: f64) -> JsValue {
            JsValue::from_f64(value)
        }

        fn optional(value: Option<Vec<u16>>) -> JsValue {
            value.map_or(JsValue::UNDEFINED, |value| string(&value))
        }

        /// A property read as a string, as `String(value)` makes it (a gradient `fillStyle` is
        /// `[object CanvasGradient]`).
        fn read_text(value: JsValue) -> Vec<u16> {
            let text = value.as_string().unwrap_or_else(|| {
                global("String")
                    .dyn_into::<::js_sys::Function>()
                    .ok()
                    .and_then(|convert| convert.call1(&JsValue::UNDEFINED, &value).ok())
                    .and_then(|text| text.as_string())
                    .unwrap_or_default()
            });
            units(&text)
        }

        #[derive(Clone, Debug, PartialEq)]
        pub struct Canvas(Handle);

        #[derive(Clone, Debug, PartialEq)]
        pub struct Context(Handle);

        #[derive(Clone, Debug, PartialEq)]
        pub struct Gradient(Handle);

        #[derive(Clone, Debug, PartialEq)]
        pub struct Path2D(Handle);

        #[derive(Clone, Debug, PartialEq)]
        pub struct ImageData(Handle);

        /// A canvas: an `HTMLCanvasElement` where there is a document, else an `OffscreenCanvas`.
        pub fn canvas_new(width: f64, height: f64) -> Canvas {
            let document = global("document");
            let made = if document.is_object() {
                ::js_sys::Reflect::get(&document, &JsValue::from_str("createElement"))
                    .ok()
                    .and_then(|create| create.dyn_into::<::js_sys::Function>().ok())
                    .and_then(|create| create.call1(&document, &JsValue::from_str("canvas")).ok())
                    .unwrap_or(JsValue::UNDEFINED)
            } else {
                construct("OffscreenCanvas", &[number(width), number(height)]).unwrap_or(JsValue::UNDEFINED)
            };
            let canvas = Handle::new(made);
            canvas.set("width", &number(width));
            canvas.set("height", &number(height));
            Canvas(canvas)
        }

        pub fn canvas_width(canvas: Canvas) -> f64 {
            canvas.0.get("width").as_f64().unwrap_or(0.0)
        }

        pub fn canvas_height(canvas: Canvas) -> f64 {
            canvas.0.get("height").as_f64().unwrap_or(0.0)
        }

        pub fn canvas_set_width(canvas: Canvas, width: f64) {
            canvas.0.set("width", &number(width));
        }

        pub fn canvas_set_height(canvas: Canvas, height: f64) {
            canvas.0.set("height", &number(height));
        }

        pub fn canvas_context(canvas: Canvas, kind: &[u16]) -> Option<Context> {
            let context = canvas.0.call("getContext", &[string(kind)]).ok()?;
            (!context.is_null() && !context.is_undefined()).then(|| Context(Handle::new(context)))
        }

        pub fn canvas_data_url(canvas: Canvas, media_type: Option<Vec<u16>>) -> Vec<u16> {
            read_text(canvas.0.call("toDataURL", &[optional(media_type)]).unwrap_or(JsValue::UNDEFINED))
        }

        // @helper host_canvas_blob
        /// A JavaScript promise of a Blob as a compiled promise of a Blob of its bytes and type.
        fn blob_of(
            promise: ::js_sys::Promise,
        ) -> super::super::__tsr_async::Promise<super::super::__tsr_host_blob::Blob> {
            use ::wasm_bindgen::closure::Closure;
            let (result, done) = super::super::__tsr_async::host_pending();
            let done = ::std::rc::Rc::new(::core::cell::RefCell::new(Some(done)));
            let failed = {
                let done = done.clone();
                Closure::once(move |error: JsValue| {
                    if let Some(done) = done.borrow_mut().take() {
                        done.done(Err(thrown(error)));
                    }
                })
            };
            let loaded = Closure::once(move |blob: JsValue| {
                let media_type = ::js_sys::Reflect::get(&blob, &JsValue::from_str("type"))
                    .ok()
                    .and_then(|value| value.as_string())
                    .unwrap_or_default();
                let reading = ::js_sys::Reflect::get(&blob, &JsValue::from_str("arrayBuffer"))
                    .ok()
                    .and_then(|read| read.dyn_into::<::js_sys::Function>().ok())
                    .and_then(|read| read.call0(&blob).ok())
                    .and_then(|promise| promise.dyn_into::<::js_sys::Promise>().ok());
                let Some(reading) = reading else {
                    if let Some(done) = done.borrow_mut().take() {
                        done.done(Err(Error::new("TypeError", units("the canvas made no Blob"))));
                    }
                    return;
                };
                let bytes = Closure::once(move |buffer: JsValue| {
                    let bytes = ::js_sys::Uint8Array::new(&buffer).to_vec();
                    if let Some(done) = done.borrow_mut().take() {
                        done.done(Ok(super::super::__tsr_host_blob::build(
                            ::std::vec![super::super::__tsr_host_blob::from_bytes(bytes)],
                            &units(&media_type),
                        )));
                    }
                });
                let _ = reading.then(&bytes);
                bytes.forget();
            });
            let _ = promise.then2(&loaded, &failed);
            loaded.forget();
            failed.forget();
            result
        }

        pub fn canvas_to_blob(
            canvas: Canvas,
            callback: super::super::__tsr_func::Func<
                dyn Fn(Option<super::super::__tsr_host_blob::Blob>) -> Result<(), Error> + Send + Sync,
            >,
            media_type: Option<Vec<u16>>,
        ) {
            let target = canvas.0.clone();
            let promise = ::js_sys::Promise::new(&mut |resolve, _reject| {
                target.run("toBlob", &[resolve.into(), optional(media_type.clone())]);
            });
            blob_of(promise).observe(move |outcome| {
                let blob = outcome.ok();
                super::super::__tsr_async::queue_microtask(move || {
                    let callback = &callback;
                    (callback.0)(blob)
                });
            });
        }

        pub fn canvas_convert_to_blob(
            canvas: Canvas,
            media_type: Option<Vec<u16>>,
        ) -> super::super::__tsr_async::Promise<super::super::__tsr_host_blob::Blob> {
            let options = ::js_sys::Object::new();
            if let Some(media_type) = media_type {
                let _ = ::js_sys::Reflect::set(&options, &JsValue::from_str("type"), &string(&media_type));
            }
            match canvas.0.call("convertToBlob", &[options.into()]) {
                Ok(promise) => blob_of(promise.unchecked_into()),
                Err(error) => super::super::__tsr_async::Promise::rejected(error),
            }
        }
        // @end-helper

        pub fn context_canvas(context: Context) -> Canvas {
            Canvas(Handle::new(context.0.get("canvas")))
        }

        macro_rules! calls {
            ($($name:ident => $method:literal ($($arg:ident),*);)*) => {$(
                #[allow(clippy::too_many_arguments, clippy::many_single_char_names)]
                pub fn $name(context: Context, $($arg: f64),*) {
                    context.0.run($method, &[$(number($arg)),*]);
                }
            )*};
        }

        calls! {
            context_scale => "scale"(x, y);
            context_translate => "translate"(x, y);
            context_rotate => "rotate"(angle);
            context_move_to => "moveTo"(x, y);
            context_line_to => "lineTo"(x, y);
            context_quadratic_curve_to => "quadraticCurveTo"(cx, cy, x, y);
            context_bezier_curve_to => "bezierCurveTo"(ax, ay, bx, by, x, y);
            context_rect => "rect"(x, y, w, h);
            context_fill_rect => "fillRect"(x, y, w, h);
            context_stroke_rect => "strokeRect"(x, y, w, h);
            context_clear_rect => "clearRect"(x, y, w, h);
            context_transform => "transform"(a, b, c, d, e, f);
            context_set_transform => "setTransform"(a, b, c, d, e, f);
        }

        macro_rules! bare {
            ($($name:ident => $method:literal;)*) => {$(
                pub fn $name(context: Context) {
                    context.0.run($method, &[]);
                }
            )*};
        }

        bare! {
            context_save => "save";
            context_restore => "restore";
            context_reset => "reset";
            context_reset_transform => "resetTransform";
            context_begin_path => "beginPath";
            context_close_path => "closePath";
            context_stroke => "stroke";
        }

        macro_rules! number_properties {
            ($($get:ident, $set:ident => $name:literal;)*) => {$(
                pub fn $get(context: Context) -> f64 {
                    context.0.get($name).as_f64().unwrap_or(0.0)
                }
                pub fn $set(context: Context, value: f64) {
                    context.0.set($name, &number(value));
                }
            )*};
        }

        number_properties! {
            context_line_width, context_set_line_width => "lineWidth";
            context_global_alpha, context_set_global_alpha => "globalAlpha";
            context_miter_limit, context_set_miter_limit => "miterLimit";
            context_line_dash_offset, context_set_line_dash_offset => "lineDashOffset";
        }

        macro_rules! text_properties {
            ($($get:ident, $set:ident => $name:literal;)*) => {$(
                pub fn $get(context: Context) -> Vec<u16> {
                    read_text(context.0.get($name))
                }
                pub fn $set(context: Context, value: &[u16]) {
                    context.0.set($name, &string(value));
                }
            )*};
        }

        text_properties! {
            context_fill_color, context_set_fill_color => "fillStyle";
            context_stroke_color, context_set_stroke_color => "strokeStyle";
            context_line_cap, context_set_line_cap => "lineCap";
            context_line_join, context_set_line_join => "lineJoin";
            context_composite, context_set_composite => "globalCompositeOperation";
            context_font, context_set_font => "font";
            context_text_align, context_set_text_align => "textAlign";
            context_text_baseline, context_set_text_baseline => "textBaseline";
        }

        pub fn context_set_fill_gradient(context: Context, gradient: Gradient) {
            context.0.set("fillStyle", &gradient.0.value());
        }

        pub fn context_set_stroke_gradient(context: Context, gradient: Gradient) {
            context.0.set("strokeStyle", &gradient.0.value());
        }

        pub fn context_image_smoothing(context: Context) -> bool {
            context.0.get("imageSmoothingEnabled").as_bool().unwrap_or(true)
        }

        pub fn context_set_image_smoothing(context: Context, on: bool) {
            context.0.set("imageSmoothingEnabled", &JsValue::from_bool(on));
        }

        pub fn context_set_line_dash(context: Context, segments: Vec<f64>) {
            let list: ::js_sys::Array = segments.iter().map(|&value| number(value)).collect();
            context.0.run("setLineDash", &[list.into()]);
        }

        pub fn context_line_dash(context: Context) -> Vec<f64> {
            let list: ::js_sys::Array =
                context.0.call("getLineDash", &[]).map(JsCast::unchecked_into).unwrap_or_default();
            list.iter().map(|value| value.as_f64().unwrap_or(0.0)).collect()
        }

        fn rule(rule: Option<Vec<u16>>) -> Vec<JsValue> {
            rule.map(|rule| ::std::vec![string(&rule)]).unwrap_or_default()
        }

        pub fn context_fill(context: Context, fill_rule: Option<Vec<u16>>) {
            context.0.run("fill", &rule(fill_rule));
        }

        pub fn context_fill_path(context: Context, path: Path2D, fill_rule: Option<Vec<u16>>) {
            let mut args = ::std::vec![path.0.value()];
            args.extend(rule(fill_rule));
            context.0.run("fill", &args);
        }

        pub fn context_stroke_path(context: Context, path: Path2D) {
            context.0.run("stroke", &[path.0.value()]);
        }

        pub fn context_clip(context: Context, fill_rule: Option<Vec<u16>>) {
            context.0.run("clip", &rule(fill_rule));
        }

        pub fn context_clip_path(context: Context, path: Path2D, fill_rule: Option<Vec<u16>>) {
            let mut args = ::std::vec![path.0.value()];
            args.extend(rule(fill_rule));
            context.0.run("clip", &args);
        }

        fn arc_args(values: &[f64], counterclockwise: bool) -> Vec<JsValue> {
            let mut args: Vec<JsValue> = values.iter().map(|&value| number(value)).collect();
            args.push(JsValue::from_bool(counterclockwise));
            args
        }

        pub fn context_arc(context: Context, x: f64, y: f64, r: f64, start: f64, end: f64, ccw: bool) -> Result<(), Error> {
            context.0.call("arc", &arc_args(&[x, y, r, start, end], ccw)).map(|_| ())
        }

        #[allow(clippy::too_many_arguments)]
        pub fn context_ellipse(
            context: Context,
            x: f64,
            y: f64,
            rx: f64,
            ry: f64,
            rotation: f64,
            start: f64,
            end: f64,
            ccw: bool,
        ) -> Result<(), Error> {
            context.0.call("ellipse", &arc_args(&[x, y, rx, ry, rotation, start, end], ccw)).map(|_| ())
        }

        pub fn context_linear_gradient(context: Context, x0: f64, y0: f64, x1: f64, y1: f64) -> Gradient {
            Gradient(Handle::new(
                context.0.call("createLinearGradient", &[x0, y0, x1, y1].map(number)).unwrap_or(JsValue::UNDEFINED),
            ))
        }

        pub fn context_radial_gradient(
            context: Context,
            x0: f64,
            y0: f64,
            r0: f64,
            x1: f64,
            y1: f64,
            r1: f64,
        ) -> Result<Gradient, Error> {
            context
                .0
                .call("createRadialGradient", &[x0, y0, r0, x1, y1, r1].map(number))
                .map(|gradient| Gradient(Handle::new(gradient)))
        }

        pub fn gradient_add_color_stop(gradient: Gradient, offset: f64, color: &[u16]) -> Result<(), Error> {
            gradient.0.call("addColorStop", &[number(offset), string(color)]).map(|_| ())
        }

        pub fn image_data_new(width: f64, height: f64) -> Result<ImageData, Error> {
            construct("ImageData", &[number(width), number(height)]).map(|image| ImageData(Handle::new(image)))
        }

        pub fn context_create_image_data(context: Context, width: f64, height: f64) -> Result<ImageData, Error> {
            context
                .0
                .call("createImageData", &[number(width), number(height)])
                .map(|image| ImageData(Handle::new(image)))
        }

        pub fn image_data_width(image: ImageData) -> f64 {
            image.0.get("width").as_f64().unwrap_or(0.0)
        }

        pub fn image_data_height(image: ImageData) -> f64 {
            image.0.get("height").as_f64().unwrap_or(0.0)
        }

        pub fn image_data_bytes(image: ImageData) -> Vec<u8> {
            ::js_sys::Uint8ClampedArray::new(&image.0.get("data")).to_vec()
        }

        pub fn image_data_set(image: ImageData, source: &[u8], offset: f64) -> Result<(), Error> {
            let data = image.0.get("data");
            let set: ::js_sys::Function = ::js_sys::Reflect::get(&data, &JsValue::from_str("set"))
                .ok()
                .and_then(|set| set.dyn_into().ok())
                .ok_or_else(|| Error::new("TypeError", units("ImageData has no data")))?;
            set.call2(&data, &::js_sys::Uint8Array::from(source).into(), &number(offset))
                .map(|_| ())
                .map_err(thrown)
        }

        pub fn context_put_image_data(context: Context, image: ImageData, dx: f64, dy: f64) {
            context.0.run("putImageData", &[image.0.value(), number(dx), number(dy)]);
        }

        pub fn context_get_image_data(context: Context, sx: f64, sy: f64, sw: f64, sh: f64) -> Result<ImageData, Error> {
            context
                .0
                .call("getImageData", &[sx, sy, sw, sh].map(number))
                .map(|image| ImageData(Handle::new(image)))
        }

        #[allow(clippy::too_many_arguments)]
        pub fn context_draw_canvas(
            context: Context,
            source: Canvas,
            sx: f64,
            sy: f64,
            sw: f64,
            sh: f64,
            dx: f64,
            dy: f64,
            dw: f64,
            dh: f64,
        ) -> Result<(), Error> {
            let mut args = ::std::vec![source.0.value()];
            args.extend([sx, sy, sw, sh, dx, dy, dw, dh].map(number));
            context.0.call("drawImage", &args).map(|_| ())
        }

        pub fn context_draw_canvas_at(context: Context, source: Canvas, dx: f64, dy: f64) -> Result<(), Error> {
            context.0.call("drawImage", &[source.0.value(), number(dx), number(dy)]).map(|_| ())
        }

        pub fn context_draw_canvas_sized(context: Context, source: Canvas, dx: f64, dy: f64, dw: f64, dh: f64) -> Result<(), Error> {
            let mut args = ::std::vec![source.0.value()];
            args.extend([dx, dy, dw, dh].map(number));
            context.0.call("drawImage", &args).map(|_| ())
        }

        fn text_args(value: &[u16], x: f64, y: f64, max: Option<f64>) -> Vec<JsValue> {
            let mut args = ::std::vec![string(value), number(x), number(y)];
            if let Some(max) = max {
                args.push(number(max));
            }
            args
        }

        pub fn context_fill_text(context: Context, value: &[u16], x: f64, y: f64, max: Option<f64>) -> Result<(), Error> {
            context.0.call("fillText", &text_args(value, x, y, max)).map(|_| ())
        }

        pub fn context_stroke_text(context: Context, value: &[u16], x: f64, y: f64, max: Option<f64>) -> Result<(), Error> {
            context.0.call("strokeText", &text_args(value, x, y, max)).map(|_| ())
        }

        pub fn context_measure_text(context: Context, value: &[u16]) -> Result<f64, Error> {
            let metrics = context.0.call("measureText", &[string(value)])?;
            Ok(::js_sys::Reflect::get(&metrics, &JsValue::from_str("width"))
                .ok()
                .and_then(|width| width.as_f64())
                .unwrap_or(0.0))
        }

        pub fn path_new() -> Path2D {
            Path2D(Handle::new(construct("Path2D", &[]).unwrap_or(JsValue::UNDEFINED)))
        }

        pub fn path_copy(path: Path2D) -> Path2D {
            Path2D(Handle::new(construct("Path2D", &[path.0.value()]).unwrap_or(JsValue::UNDEFINED)))
        }

        pub fn path_svg(data: &[u16]) -> Path2D {
            Path2D(Handle::new(construct("Path2D", &[string(data)]).unwrap_or(JsValue::UNDEFINED)))
        }

        macro_rules! path_calls {
            ($($name:ident => $method:literal ($($arg:ident),*);)*) => {$(
                pub fn $name(path: Path2D, $($arg: f64),*) {
                    path.0.run($method, &[$(number($arg)),*]);
                }
            )*};
        }

        path_calls! {
            path_move_to => "moveTo"(x, y);
            path_line_to => "lineTo"(x, y);
            path_quadratic_curve_to => "quadraticCurveTo"(cx, cy, x, y);
            path_bezier_curve_to => "bezierCurveTo"(ax, ay, bx, by, x, y);
            path_rect => "rect"(x, y, w, h);
        }

        pub fn path_close(path: Path2D) {
            path.0.run("closePath", &[]);
        }

        pub fn path_arc(path: Path2D, x: f64, y: f64, r: f64, start: f64, end: f64, ccw: bool) -> Result<(), Error> {
            path.0.call("arc", &arc_args(&[x, y, r, start, end], ccw)).map(|_| ())
        }

        #[allow(clippy::too_many_arguments)]
        pub fn path_ellipse(
            path: Path2D,
            x: f64,
            y: f64,
            rx: f64,
            ry: f64,
            rotation: f64,
            start: f64,
            end: f64,
            ccw: bool,
        ) -> Result<(), Error> {
            path.0.call("ellipse", &arc_args(&[x, y, rx, ry, rotation, start, end], ccw)).map(|_| ())
        }

        pub fn path_add(path: Path2D, other: Path2D) {
            path.0.run("addPath", &[other.0.value()]);
        }
    }
}
