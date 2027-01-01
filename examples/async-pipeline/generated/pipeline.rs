// Converted from TypeScript by ts-to-rust.
// Cargo dependency (wasm32): wasm-bindgen = "=0.2.130"

// An async fetch-and-process pipeline over simulated network calls. Every step is logged, so the
// order in which callbacks, continuations and timers run is visible.

// Shapes the TypeScript had, which Rust's tools would remark on.
#![allow(
    clippy::duplicated_attributes,
    clippy::only_used_in_recursion,
    clippy::ptr_arg,
    clippy::redundant_closure,
    clippy::redundant_closure_call,
    clippy::unnecessary_to_owned,
    clippy::useless_vec,
    dead_code,
    unused_assignments,
    unused_imports,
    unused_mut,
    unused_variables
)]

use self::__tsr_async::Promise;
use self::__tsr_error::Error;
use self::__tsr_object::Handle;

/// `value?` inside a `try` block: leaves the block (`label`) with the error.
macro_rules! __tsr_catch {
    ($value:expr, $label:lifetime) => {
        match $value {
            Ok(value) => value,
            Err(error) => {
                break $label Err(From::from(error))
            }
        }
    };
}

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

/// The parts of a template or a `+` of strings, joined from left to right.
macro_rules! join_text {
    ($first:expr $(, $part:expr)+ $(,)?) => {{
        // (Text of its own is added to where it is, borrowed text is copied first.)
        let mut text: Vec<u16> = Into::into($first);
        $(text.extend_from_slice(&$part);)+
        text
    }};
}

#[derive(Clone, Debug, PartialEq)]
pub struct Source {
    pub name: Vec<u16>,
    pub latency_ms: f64,
    pub body: Vec<u16>,
}

/// A shared handle to an instance of a class in the `EventLog` hierarchy.
pub type EventLog = Handle<EventLogTsrObject>;

/// Instances of the `EventLog` hierarchy: one variant per concrete class, holding the
/// fields of its chain from the root down.
#[allow(clippy::large_enum_variant, clippy::enum_variant_names)]
pub enum EventLogTsrObject {
    EventLog { events: Vec<Vec<u16>> },
}

#[allow(clippy::match_single_binding)]
impl EventLogTsrObject {
    pub fn ref_events(&self) -> &Vec<Vec<u16>> {
        match self {
            Self::EventLog { events, .. } => events,
        }
    }
    pub fn mut_events(&mut self) -> &mut Vec<Vec<u16>> {
        match self {
            Self::EventLog { events, .. } => events,
        }
    }
}

impl __tsr_object::Object for EventLogTsrObject {}

#[allow(clippy::needless_late_init)]
#[allow(
    clippy::self_assignment,
    clippy::assign_op_pattern,
    clippy::misrefactored_assign_op,
    clippy::manual_swap,
    clippy::almost_swapped,
    clippy::let_and_return
)]
fn event_log_new() -> EventLog {
    let mut field_events: Vec<Vec<u16>>;
    field_events = Vec::<Vec<u16>>::new();
    let this: EventLog = Handle::new(EventLogTsrObject::EventLog {
        events: field_events,
    });
    this
}

fn event_log_add(this: &EventLog, event: &Vec<u16>) {
    {
        let arg0 = event.clone();
        this.with_mut(|o| o.mut_events().push(arg0))
    };
}

#[allow(path_statements, clippy::no_effect, clippy::unnecessary_operation)]
fn event_log_format(this: &EventLog) -> Vec<u16> {
    {
        let mut out_1: Vec<Vec<u16>> = Vec::new();
        for (index_1, item_1) in this
            .with(|o| o.ref_events().clone())
            .as_slice()
            .iter()
            .enumerate()
        {
            let event = item_1;
            let index: f64 = index_1 as f64;
            let value_1: Vec<u16> = {
                join_text!(
                    (__tsr_text_ops::pad(
                        (__tsr_int_ops::number_text(index + 1_f64)).as_slice(),
                        2.0,
                        &[32],
                        true
                    ))
                    .as_slice(),
                    js!(". "),
                    event
                )
            };
            out_1.push(value_1);
        }
        out_1
    }
    .as_slice()
    .join(js!("\n"))
}

fn sleep(ms: f64) -> Promise<()> {
    {
        let (promise, resolver) = Promise::<()>::with_resolvers();
        let resolve = resolver.clone();
        let executor: Result<(), Error> = (|| -> Result<(), Error> {
            __tsr_async::set_timeout(ms, {
                let resolve = resolve.clone();
                move || -> Result<(), Error> {
                    resolve.resolve(());
                    Ok(())
                }
            });
            Ok(())
        })();
        if let Err(__tsr_error) = executor {
            resolver.reject(__tsr_error);
        }
        promise
    }
}

#[allow(
    clippy::let_unit_value,
    clippy::unit_arg,
    clippy::unit_cmp,
    clippy::nonminimal_bool,
    clippy::overly_complex_bool_expr
)]
fn download(log: &EventLog, source: &Source) -> Promise<Vec<u16>> {
    {
        let own_log = log.to_owned();
        let own_source = source.to_owned();
        __tsr_async::spawn(async move {
            let log = &own_log;
            let source = &own_source;
            event_log_add(log, &(join_text!(js!("request "), source.name)));
            __tsr_async::wait(sleep(source.latency_ms)).await?;
            event_log_add(
                log,
                &(join_text!(
                    js!("response "),
                    source.name,
                    js!(" ("),
                    __tsr_int_ops::number_text(source.latency_ms),
                    js!(" ms)")
                )),
            );
            if source.body.as_slice() == [].as_slice() {
                return Err(Error::new(
                    "Error",
                    join_text!(js!("empty response from "), source.name),
                ));
            }
            Ok(source.body.clone())
        })
    }
}

fn count_words(log: &EventLog, name: Vec<u16>, text: Vec<u16>) -> Promise<f64> {
    {
        let own_log = log.to_owned();
        __tsr_async::spawn(async move {
            let log = &own_log;
            __tsr_async::wait(Promise::resolved(())).await?;
            let count: f64 = __tsr_text_ops::split(text.as_slice(), js!(" "), None)
                .as_slice()
                .len() as f64;
            event_log_add(
                log,
                &(join_text!(
                    js!("parsed "),
                    name,
                    js!(": "),
                    __tsr_int_ops::number_text(count),
                    js!(" words")
                )),
            );
            Ok(count)
        })
    }
}

fn process(log: &EventLog, source: &Source) -> Promise<f64> {
    {
        let own_log = log.to_owned();
        let own_source = source.to_owned();
        __tsr_async::spawn_promise(async move {
            let log = &own_log;
            let source = &own_source;
            let body: Vec<u16> = __tsr_async::wait(download(log, source)).await?;
            Ok(count_words(log, source.name.clone(), body.clone()))
        })
    }
}

#[allow(
    clippy::needless_return,
    clippy::collapsible_if,
    clippy::diverging_sub_expression
)]
fn __tsr_async_run_pipeline() -> Promise<Vec<u16>> {
    __tsr_async::spawn(async move {
        let log: EventLog = event_log_new();
        event_log_add(&log, &(js!("start").to_vec()));
        __tsr_async::set_timeout(0.0, {
            let log = log.clone();
            move || -> Result<(), Error> {
                event_log_add(&log, &(js!("timer(0) fires").to_vec()));
                Ok(())
            }
        });
        __tsr_async::queue_microtask({
            let log = log.clone();
            move || -> Result<(), Error> {
                event_log_add(&log, &(js!("microtask runs before any timer").to_vec()));
                Ok(())
            }
        });
        (Promise::resolved(())).then(
            {
                let log = log.clone();
                move |_: ()| -> Result<(), Error> {
                    event_log_add(&log, &(js!("then() callback").to_vec()));
                    Ok(())
                }
            },
            Err,
        );
        let counts: Vec<f64> = __tsr_async::wait(__tsr_async::all({
            let mut out_5: Vec<Promise<f64>> = Vec::new();
            for item_5 in SOURCES.as_slice().iter() {
                let source = item_5;
                let value_5: Promise<f64> = { process(&log, source) };
                out_5.push(value_5);
            }
            out_5
        }))
        .await?;
        event_log_add(
            &log,
            &(join_text!(
                js!("all sources done: "),
                counts
                    .as_slice()
                    .iter()
                    .map(|value| __tsr_int_ops::number_text(*value))
                    .collect::<Vec<_>>()
                    .join(js!(" + ")),
                js!(" = "),
                __tsr_int_ops::number_text({
                    let mut acc_7: f64 = 0.0;
                    for &item_7 in counts.as_slice().iter() {
                        let n = item_7;
                        let sum: f64 = acc_7;
                        let value_7: f64 = { sum + n };
                        acc_7 = value_7;
                    }
                    acc_7
                }),
                js!(" words")
            )),
        );
        let winner: Vec<u16> = __tsr_async::wait(__tsr_async::race(vec![
            sleep(30_f64).then(
                move |_: ()| -> Result<Vec<u16>, Error> { Ok(js!("slow mirror").to_vec()) },
                Err,
            ),
            sleep(5_f64).then(
                move |_: ()| -> Result<Vec<u16>, Error> { Ok(js!("fast mirror").to_vec()) },
                Err,
            ),
        ]))
        .await?;
        event_log_add(&log, &(join_text!(js!("race won by "), winner)));
        let outcome_0: Result<u8, Error> = 'try_0: {
            __tsr_catch!(__tsr_async::wait(download(&log, &Source { name: js!("broken").to_vec(), latency_ms: 1.0, body: vec![] })).await, 'try_0);
            Ok(0)
        };
        let outcome_0 = match outcome_0 {
            Err(error) => {
                event_log_add(
                    &log,
                    &(join_text!(js!("recovered from "), {
                        let reason = error.clone();
                        reason.to_text()
                    })),
                );
                Ok(0)
            }
            completion => completion,
        };
        {
            event_log_add(&log, &(js!("cleanup").to_vec()));
        }
        Ok(event_log_format(&log))
    })
}

/// Runs `runPipeline` to completion: every job and timer it leads to, as Node.js runs a
/// program before it exits.
#[cfg(not(target_arch = "wasm32"))]
pub fn run_pipeline() -> Result<Vec<u16>, Error> {
    __tsr_async::run_in(__tsr_async::Entry::PromiseJob, __tsr_async_run_pipeline)
}

/// Runs `runPipeline` to completion: every job and timer it leads to, as Node.js runs a
/// program before it exits. On `wasm32` the loop yields to the host while it waits, so
/// this is a future of the result, ready once the promise settles.
#[cfg(target_arch = "wasm32")]
pub fn run_pipeline() -> __tsr_async::Run<Vec<u16>> {
    __tsr_async::run_future_in(__tsr_async::Entry::PromiseJob, __tsr_async_run_pipeline)
}

pub use self::run_pipeline as runPipeline;

static SOURCES: ::std::sync::LazyLock<Vec<Source>> = ::std::sync::LazyLock::new(|| {
    vec![
        Source {
            name: js!("alpha").to_vec(),
            latency_ms: 40.0,
            body: js!("the quick brown fox").to_vec(),
        },
        Source {
            name: js!("beta").to_vec(),
            latency_ms: 10.0,
            body: js!("jumps over").to_vec(),
        },
        Source {
            name: js!("gamma").to_vec(),
            latency_ms: 25.0,
            body: js!("the lazy dog and keeps running").to_vec(),
        },
    ]
});

#[path = "pipeline/runtime/error.rs"]
pub mod __tsr_error;

#[path = "pipeline/runtime/object.rs"]
pub mod __tsr_object;

#[path = "pipeline/runtime/async.rs"]
pub mod __tsr_async;

/// Passes the handle a rejected promise's error holds (a thrown class instance) to a
/// collection (see `__tsr_async::trace_error`).
fn __tsr_thrown_trace(_: &(dyn ::core::any::Any + Send + Sync), _: &mut __tsr_object::Tracer) {}
#[path = "pipeline/runtime/int_ops.rs"]
mod __tsr_int_ops;
#[path = "pipeline/runtime/text_ops.rs"]
mod __tsr_text_ops;

#[path = "pipeline/runtime/uncaught.rs"]
pub mod __tsr_uncaught;

#[path = "pipeline/runtime/js.rs"]
pub mod __tsr_js;
