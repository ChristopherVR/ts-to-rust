//! The embedded promise runtime, compiled on its own: job order against traces Node.js prints
//! for the same programs.

mod __tsr_error {
    #[derive(Clone, Debug, PartialEq)]
    pub struct Error {
        pub name: Vec<u16>,
        pub message: Vec<u16>,
        pub errors: Vec<Error>,
    }

    impl Error {
        pub fn new(name: &str, message: Vec<u16>) -> Self {
            Self {
                name: name.encode_utf16().collect(),
                message,
                errors: Vec::new(),
            }
        }

        pub fn aggregate(errors: Vec<Self>, message: Vec<u16>) -> Self {
            Self {
                errors,
                ..Self::new("AggregateError", message)
            }
        }

        /// These errors have no stack to leave out.
        pub fn frameless(self) -> Self {
            self
        }

        /// Every rejection here has an Error as its reason.
        pub fn rejection_line(&self) -> Option<String> {
            None
        }

        /// An Error prints its own line.
        pub fn uncaught_line(&self) -> String {
            self.to_string()
        }
    }

    impl std::fmt::Display for Error {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(
                f,
                "{}: {}",
                String::from_utf16_lossy(&self.name),
                String::from_utf16_lossy(&self.message)
            )
        }
    }
}

include!("../../src/async_runtime.rs");

use __tsr_async::{Promise, run, set_timeout, spawn, wait, wait_value};
use __tsr_error::Error;
use std::sync::{Arc, Mutex};

type Log = Arc<Mutex<Vec<String>>>;

fn log(trace: &Log, entry: &str) {
    trace.lock().unwrap().push(entry.to_owned());
}

fn error(message: &str) -> Error {
    Error::new("Error", message.encode_utf16().collect())
}

/// ```js
/// async function a() { log('a1'); await null; log('a2'); await b(); log('a3'); }
/// async function b() { log('b1'); }
/// a(); Promise.resolve().then(() => log('t1')).then(() => log('t2'));
/// queueMicrotask(() => log('q')); setTimeout(() => log('timer'), 0); log('sync');
/// ```
/// Node.js: a1 sync a2 b1 t1 q a3 t2 timer
#[test]
fn awaits_then_callbacks_microtasks_and_timers_interleave_as_in_node() {
    let trace = Log::default();
    let t = trace.clone();
    let outcome = run(move || {
        let b = |t: Log| {
            spawn(async move {
                log(&t, "b1");
                Ok(())
            })
        };
        let ta = t.clone();
        let a = spawn(async move {
            log(&ta, "a1");
            wait_value(()).await?;
            log(&ta, "a2");
            wait(b(ta.clone())).await?;
            log(&ta, "a3");
            Ok(())
        });
        let (t1, t2, tq, tt) = (t.clone(), t.clone(), t.clone(), t.clone());
        let _ = Promise::resolved(())
            .then(
                move |()| {
                    log(&t1, "t1");
                    Ok(())
                },
                Err,
            )
            .then(
                move |()| {
                    log(&t2, "t2");
                    Ok(())
                },
                Err,
            );
        __tsr_async::queue_microtask(move || {
            log(&tq, "q");
            Ok(())
        });
        set_timeout(0.0, move || {
            log(&tt, "timer");
            Ok(())
        });
        log(&t, "sync");
        a
    });
    assert_eq!(outcome, Ok(()));
    assert_eq!(
        trace.lock().unwrap().join(" "),
        "a1 sync a2 b1 t1 q a3 t2 timer"
    );
}

/// Returning a promise from an async function adopts it two jobs later than a value.
/// ```js
/// async function v() { return 1; }
/// async function p() { return Promise.resolve(1); }
/// p().then(() => log('p')); v().then(() => log('v'));
/// Promise.resolve().then(() => log(1)).then(() => log(2)).then(() => log(3));
/// ```
/// Node.js: v 1 2 p 3
#[test]
fn returned_promises_take_two_extra_jobs() {
    let trace = Log::default();
    let t = trace.clone();
    run(move || {
        let p = __tsr_async::spawn_promise(async move { Ok(Promise::resolved(1.0)) });
        let v = spawn(async move { Ok(1.0) });
        let (tp, tv) = (t.clone(), t.clone());
        let _ = p.then(
            move |_| {
                log(&tp, "p");
                Ok(())
            },
            Err,
        );
        let _ = v.then(
            move |_| {
                log(&tv, "v");
                Ok(())
            },
            Err,
        );
        let mut chain = Promise::resolved(());
        for step in ["1", "2", "3"] {
            let t = t.clone();
            chain = chain.then(
                move |()| {
                    log(&t, step);
                    Ok(())
                },
                Err,
            );
        }
        chain
    })
    .unwrap();
    assert_eq!(trace.lock().unwrap().join(" "), "v 1 2 p 3");
}

/// `Promise.any([Promise.reject(a), Promise.reject(b)])` rejects with both reasons, in order.
#[test]
fn any_lists_the_reasons() {
    let outcome = run(|| {
        __tsr_async::any(vec![
            Promise::<f64>::rejected(error("a")),
            Promise::rejected(error("b")),
        ])
    });
    assert_eq!(outcome.unwrap_err().errors, [error("a"), error("b")]);
}

#[test]
fn rejections_propagate_and_all_settles_on_the_first() {
    let outcome = run(|| {
        __tsr_async::all(vec![
            spawn(async { Ok(1.0) }),
            Promise::rejected(error("boom")),
            spawn(async { Ok(3.0) }),
        ])
    });
    assert_eq!(outcome, Err(error("boom")));
    let outcome = run(|| {
        __tsr_async::all(vec![
            spawn(async { Ok(1.0) }),
            Promise::resolved(2.0),
            spawn(async move { wait_value(3.0).await }),
        ])
    });
    assert_eq!(outcome, Ok(vec![1.0, 2.0, 3.0]));
    let outcome = run(|| __tsr_async::any(Vec::<Promise<f64>>::new()));
    assert_eq!(
        outcome.unwrap_err().to_string(),
        "AggregateError: All promises were rejected"
    );
}

#[test]
#[should_panic(expected = "Error: lost")]
fn an_unhandled_rejection_ends_the_program() {
    let _ = run(|| {
        let _ = spawn::<()>(async { Err(error("lost")) });
        Promise::resolved(())
    });
}

/// Node.js keeps timers in lists by whole-millisecond duration: a list runs every timer of it
/// that is due before the next list, and a fractional delay shares the list of its integer.
fn timer_lists(on_virtual_clock: bool) -> String {
    __tsr_async::use_virtual_clock(on_virtual_clock);
    let trace = Log::default();
    let t = trace.clone();
    let started = std::time::Instant::now();
    run(move || {
        for (delay, name) in [
            (20.0, "c"),
            (0.0, "a"),
            (10.0, "b"),
            (1.9, "a2"),
            (1.0, "a3"),
        ] {
            let t = t.clone();
            set_timeout(delay, move || {
                log(&t, name);
                Ok(())
            });
        }
        Promise::resolved(())
    })
    .unwrap();
    let waited = started.elapsed().as_millis();
    __tsr_async::use_virtual_clock(false);
    if on_virtual_clock {
        assert!(waited < 15, "the virtual clock does not wait ({waited} ms)");
    } else {
        assert!(
            waited >= 19,
            "the wall clock waits for the last timer ({waited} ms)"
        );
    }
    trace.lock().unwrap().join(" ")
}

#[test]
fn timers_run_in_nodes_order_on_the_wall_clock() {
    assert_eq!(timer_lists(false), "a a2 a3 b c");
}

#[test]
fn timers_run_in_nodes_order_on_a_virtual_clock() {
    assert_eq!(timer_lists(true), "a a2 a3 b c");
}

/// A list whose first timer is due runs its later timers that are due too, before a list
/// that came due between them (Node.js prints "X10 Z10 W9" for this program after a 30 ms
/// busy wait).
#[test]
fn a_late_loop_runs_each_list_through() {
    let trace = Log::default();
    let t = trace.clone();
    run(move || {
        let put = |t: &Log, name: &'static str, delay: f64| {
            let t = t.clone();
            set_timeout(delay, move || {
                log(&t, name);
                Ok(())
            });
        };
        put(&t, "X10", 10.0);
        let spin = std::time::Instant::now();
        while spin.elapsed().as_millis() < 3 {}
        put(&t, "W9", 9.0);
        put(&t, "Z10", 10.0);
        let spin = std::time::Instant::now();
        while spin.elapsed().as_millis() < 30 {}
        Promise::resolved(())
    })
    .unwrap();
    assert_eq!(trace.lock().unwrap().join(" "), "X10 Z10 W9");
}
