/// `performance.now()` and `performance.timeOrigin`, and the user timing entries of
/// `performance.mark` and `performance.measure`, embedded in generated code that uses them (see
/// docs/language/host-apis.md).
///
/// Milliseconds since the program's first reading, from the monotonic clock, plus the virtual
/// time the event loop's timers have skipped (so a program that waits 100 ms on a timer sees
/// at least 100 ms pass, as it would in Node.js). Std only.
pub mod __tsr_host_time {
    #![allow(dead_code)]

    use ::std::sync::OnceLock;
    #[cfg(not(target_arch = "wasm32"))]
    use ::std::time::Instant;

    #[cfg(not(target_arch = "wasm32"))]
    static ORIGIN: OnceLock<Instant> = OnceLock::new();
    static TIME_ORIGIN: OnceLock<f64> = OnceLock::new();
    #[cfg(target_arch = "wasm32")]
    static ORIGIN: OnceLock<f64> = OnceLock::new();

    /// `performance.now()`.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn performance_now() -> f64 {
        let origin = *ORIGIN.get_or_init(Instant::now);
        origin.elapsed().as_secs_f64() * 1000.0 + super::__tsr_async::skipped_time()
    }

    /// `performance.timeOrigin`: milliseconds since the Unix epoch when the origin was set.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn performance_time_origin() -> f64 {
        *TIME_ORIGIN.get_or_init(|| {
            let _ = ORIGIN.get_or_init(Instant::now);
            ::std::time::SystemTime::now()
                .duration_since(::std::time::UNIX_EPOCH)
                .map_or(0.0, |d| d.as_secs_f64() * 1000.0)
        })
    }

    /// `performance.now()` on `wasm32`, from the host's clock (the program's first reading is
    /// its origin, as on other targets).
    #[cfg(target_arch = "wasm32")]
    pub fn performance_now() -> f64 {
        let origin = *ORIGIN.get_or_init(super::__tsr_js::monotonic_ms);
        super::__tsr_js::monotonic_ms() - origin + super::__tsr_async::skipped_time()
    }

    #[cfg(target_arch = "wasm32")]
    pub fn performance_time_origin() -> f64 {
        *TIME_ORIGIN.get_or_init(|| {
            let _ = ORIGIN.get_or_init(super::__tsr_js::monotonic_ms);
            super::__tsr_js::epoch_ms()
        })
    }

    // @helper host_performance_entries
    use ::std::sync::{Arc, Mutex, PoisonError};
    use ::std::vec::Vec;

    use super::__tsr_error::Error;

    /// A `PerformanceMark` or `PerformanceMeasure`: a shared, read-only object.
    #[derive(Clone)]
    pub struct PerformanceEntry(Arc<EntryData>);

    struct EntryData {
        name: Vec<u16>,
        measure: bool,
        start: f64,
        duration: f64,
        detail: super::__tsr_dyn::Value,
    }

    /// Node.js's performance timeline: the mark and measure buffers, in the order the entries
    /// were made, and the time of the latest mark of each name (`markTimings`).
    struct Timeline {
        marks: Vec<PerformanceEntry>,
        measures: Vec<PerformanceEntry>,
        timings: Vec<(Vec<u16>, f64)>,
    }

    static TIMELINE: Mutex<Timeline> = Mutex::new(Timeline {
        marks: Vec::new(),
        measures: Vec::new(),
        timings: Vec::new(),
    });

    fn timeline() -> ::std::sync::MutexGuard<'static, Timeline> {
        TIMELINE.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Node.js's own milestones (`performance.nodeTiming`), which a mark cannot be named.
    const MILESTONES: [&str; 6] = [
        "nodeStart",
        "v8Start",
        "environment",
        "loopStart",
        "loopExit",
        "bootstrapComplete",
    ];

    fn milestone(name: &[u16]) -> Option<&'static str> {
        MILESTONES
            .into_iter()
            .find(|milestone| milestone.encode_utf16().eq(name.iter().copied()))
    }

    fn type_error(message: &str) -> Error {
        Error::new("TypeError", message.encode_utf16().collect())
    }

    /// `ERR_INVALID_ARG_VALUE` for a mark named after a milestone.
    fn reserved(name: &[u16]) -> Error {
        let name = ::std::string::String::from_utf16_lossy(name);
        type_error(&::std::format!(
            "The argument 'name' is invalid. Received '{name}'"
        ))
    }

    /// A number as JavaScript's `String(number)` writes it.
    fn number_text(value: f64) -> ::std::string::String {
        if value.is_nan() {
            return "NaN".into();
        }
        if value.is_infinite() {
            return if value < 0.0 { "-Infinity" } else { "Infinity" }.into();
        }
        if value == 0.0 {
            return "0".into();
        }
        // The shortest round-trip digits and the decimal exponent, then ECMAScript's
        // Number::toString layout.
        let exponential = ::std::format!("{:e}", value.abs());
        let (mantissa, exponent) = exponential.split_once('e').expect("an exponent");
        let digits: ::std::string::String = mantissa.chars().filter(char::is_ascii_digit).collect();
        let k = digits.len() as i32;
        let n = exponent.parse::<i32>().expect("an exponent") + 1;
        let sign = if value < 0.0 { "-" } else { "" };
        let body = if k <= n && n <= 21 {
            ::std::format!("{digits}{}", "0".repeat((n - k) as usize))
        } else if 0 < n && n <= 21 {
            ::std::format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
        } else if -6 < n && n <= 0 {
            ::std::format!("0.{}{digits}", "0".repeat((-n) as usize))
        } else {
            let e = n - 1;
            let e = if e < 0 {
                ::std::format!("-{}", -e)
            } else {
                ::std::format!("+{e}")
            };
            if k == 1 {
                ::std::format!("{digits}e{e}")
            } else {
                ::std::format!("{}.{}e{e}", &digits[..1], &digits[1..])
            }
        };
        ::std::format!("{sign}{body}")
    }

    /// A time given as a number: `ERR_PERFORMANCE_INVALID_TIMESTAMP` when negative.
    fn timestamp(value: f64) -> Result<f64, Error> {
        if value < 0.0 {
            return Err(type_error(&::std::format!(
                "{} is not a valid timestamp",
                number_text(value)
            )));
        }
        Ok(value)
    }

    /// The time of a mark by name (Node.js's `getMark`); the milestones read as the start of
    /// the program's clock (`loopStart` and `loopExit` as -1, as before the event loop starts).
    fn mark_time(name: &[u16]) -> Result<f64, Error> {
        if let Some(milestone) = milestone(name) {
            return Ok(if milestone.starts_with("loop") {
                -1.0
            } else {
                0.0
            });
        }
        let time = timeline()
            .timings
            .iter()
            .find(|(other, _)| other.as_slice() == name)
            .map(|(_, time)| *time);
        time.ok_or_else(|| {
            Error::dom_exception(
                "SyntaxError",
                ::std::format!(
                    "The \"{}\" performance mark has not been set",
                    ::std::string::String::from_utf16_lossy(name)
                )
                .encode_utf16()
                .collect(),
            )
        })
    }

    /// A `detail` as Node.js keeps it: a clone, or `null` for `undefined` or `null`.
    fn detail_of(detail: super::__tsr_dyn::Value) -> super::__tsr_dyn::Value {
        match detail {
            super::__tsr_dyn::Value::Undefined => super::__tsr_dyn::Value::Null,
            detail => detail.structured_clone(&mut ::std::collections::HashMap::new()),
        }
    }

    /// `performance.mark(name, { startTime, detail })`.
    pub fn performance_mark(
        name: &[u16],
        start_time: Option<f64>,
        detail: super::__tsr_dyn::Value,
    ) -> Result<PerformanceEntry, Error> {
        if milestone(name).is_some() {
            return Err(reserved(name));
        }
        let start = timestamp(start_time.unwrap_or_else(performance_now))?;
        let entry = PerformanceEntry(Arc::new(EntryData {
            name: name.to_vec(),
            measure: false,
            start,
            duration: 0.0,
            detail: detail_of(detail),
        }));
        let mut timeline = timeline();
        match timeline
            .timings
            .iter_mut()
            .find(|(other, _)| other.as_slice() == name)
        {
            Some((_, time)) => *time = start,
            None => timeline.timings.push((name.to_vec(), start)),
        }
        timeline.marks.push(entry.clone());
        Ok(entry)
    }

    /// How `performance.measure` got its second argument: 0 for none (`undefined`), or a
    /// start mark's name, or an options object.
    const START_MARK: u32 = 1;
    const OPTIONS: u32 = 2;

    /// A start or end given by mark name or as a time.
    fn point(name: Option<&[u16]>, time: Option<f64>) -> Option<Result<f64, Error>> {
        match (name, time) {
            (Some(name), _) => Some(mark_time(name)),
            (None, Some(time)) => Some(timestamp(time)),
            (None, None) => None,
        }
    }

    /// `performance.measure(name, startOrOptions, endMark)`, as Node.js's
    /// `calculateStartDuration` computes it. With `OPTIONS`, `start_*` and `end_*` are the
    /// options' `start` and `end` (a mark name or a time) and `duration` theirs; with
    /// `START_MARK`, `start_name` is the start mark.
    #[allow(clippy::too_many_arguments)]
    pub fn performance_measure(
        name: &[u16],
        kind: u32,
        start_name: Option<Vec<u16>>,
        start_time: Option<f64>,
        end_name: Option<Vec<u16>>,
        end_time: Option<f64>,
        duration: Option<f64>,
        end_mark: Option<Vec<u16>>,
        detail: super::__tsr_dyn::Value,
    ) -> Result<PerformanceEntry, Error> {
        let has_start = start_name.is_some() || start_time.is_some();
        let has_end = end_name.is_some() || end_time.is_some();
        let valid = kind == OPTIONS && (has_start || has_end);
        if valid {
            if end_mark.is_some() {
                return Err(type_error("endMark must not be specified"));
            }
            if has_start && has_end && duration.is_some() {
                return Err(type_error(
                    "Must not have options.start, options.end, and options.duration specified",
                ));
            }
        }
        let start_point = || point(start_name.as_deref(), start_time);
        let end = if let Some(end_mark) = &end_mark {
            mark_time(end_mark)?
        } else if valid && has_end {
            point(end_name.as_deref(), end_time).expect("an end")?
        } else if let (true, true, Some(duration)) = (valid, has_start, duration) {
            start_point().expect("a start")? + timestamp(duration)?
        } else {
            performance_now()
        };
        let start = if let (START_MARK, Some(start_name)) = (kind, &start_name) {
            mark_time(start_name)?
        } else if valid && has_start {
            start_point().expect("a start")?
        } else if let (true, Some(duration)) = (valid, duration) {
            end - timestamp(duration)?
        } else {
            0.0
        };
        let entry = PerformanceEntry(Arc::new(EntryData {
            name: name.to_vec(),
            measure: true,
            start,
            duration: end - start,
            detail: detail_of(detail),
        }));
        timeline().measures.push(entry.clone());
        Ok(entry)
    }

    /// The entries of one type (`mark`, `measure`, or all for `None`) with one name (or all),
    /// sorted by start time as Node.js sorts them (`Array.prototype.sort`, so stable).
    fn entries(name: Option<&[u16]>, kind: Option<&[u16]>) -> Vec<PerformanceEntry> {
        let is = |text: &str, kind: &[u16]| text.encode_utf16().eq(kind.iter().copied());
        let list: Vec<PerformanceEntry> = {
            let timeline = timeline();
            match kind {
                None => timeline
                    .marks
                    .iter()
                    .chain(&timeline.measures)
                    .cloned()
                    .collect(),
                Some(kind) if is("mark", kind) => timeline.marks.clone(),
                Some(kind) if is("measure", kind) => timeline.measures.clone(),
                // `resource` entries come from `fetch`, which compiled code does not record.
                Some(_) => Vec::new(),
            }
        };
        let list: Vec<PerformanceEntry> = match name {
            Some(name) => list
                .into_iter()
                .filter(|entry| entry.0.name == name)
                .collect(),
            None => list,
        };
        let order = match super::__tsr_array_ops::timsort::<::core::convert::Infallible>(
            list.len(),
            &mut |x, y| Ok(list[x].0.start - list[y].0.start),
        ) {
            Ok(order) => order,
            Err(never) => match never {},
        };
        order.into_iter().map(|index| list[index].clone()).collect()
    }

    /// `performance.getEntries()`.
    pub fn performance_get_entries() -> Vec<PerformanceEntry> {
        entries(None, None)
    }

    /// `performance.getEntriesByName(name, type?)`.
    pub fn performance_get_entries_by_name(
        name: &[u16],
        kind: Option<Vec<u16>>,
    ) -> Vec<PerformanceEntry> {
        entries(Some(name), kind.as_deref())
    }

    /// `performance.getEntriesByType(type)`.
    pub fn performance_get_entries_by_type(kind: &[u16]) -> Vec<PerformanceEntry> {
        entries(None, Some(kind))
    }

    /// `performance.clearMarks(name?)`.
    pub fn performance_clear_marks(name: Option<Vec<u16>>) -> Result<(), Error> {
        let mut timeline = timeline();
        match name {
            Some(name) => {
                if milestone(&name).is_some() {
                    return Err(reserved(&name));
                }
                timeline.timings.retain(|(other, _)| *other != name);
                timeline.marks.retain(|entry| entry.0.name != name);
            }
            None => {
                timeline.timings.clear();
                timeline.marks.clear();
            }
        }
        Ok(())
    }

    /// `performance.clearMeasures(name?)`.
    pub fn performance_clear_measures(name: Option<Vec<u16>>) {
        let mut timeline = timeline();
        match name {
            Some(name) => timeline.measures.retain(|entry| entry.0.name != name),
            None => timeline.measures.clear(),
        }
    }

    pub fn entry_name(entry: PerformanceEntry) -> Vec<u16> {
        entry.0.name.clone()
    }

    pub fn entry_type(entry: PerformanceEntry) -> Vec<u16> {
        if entry.0.measure { "measure" } else { "mark" }
            .encode_utf16()
            .collect()
    }

    pub fn entry_start_time(entry: PerformanceEntry) -> f64 {
        entry.0.start
    }

    pub fn entry_duration(entry: PerformanceEntry) -> f64 {
        entry.0.duration
    }

    pub fn entry_detail(entry: PerformanceEntry) -> super::__tsr_dyn::Value {
        entry.0.detail.clone()
    }
    // @end-helper
}
