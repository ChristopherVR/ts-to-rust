//! The embedded promise runtime, compiled on its own: job order against traces Node.js prints
//! for the same programs.

mod __tsr_error {
    #[derive(Clone, Debug, PartialEq)]
    pub struct Error {
        pub name: Vec<u16>,
        pub message: Vec<u16>,
    }

    impl Error {
        pub fn new(name: &str, message: Vec<u16>) -> Self {
            Self {
                name: name.encode_utf16().collect(),
                message,
            }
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
#[should_panic(expected = "Uncaught (in promise) Error: lost")]
fn an_unhandled_rejection_ends_the_program() {
    let _ = run(|| {
        let _ = spawn::<()>(async { Err(error("lost")) });
        Promise::resolved(())
    });
}

#[test]
fn timers_run_in_due_order_on_a_virtual_clock() {
    let trace = Log::default();
    let t = trace.clone();
    run(move || {
        for (delay, name) in [(20.0, "c"), (0.0, "a"), (10.0, "b"), (1.0, "a2")] {
            let t = t.clone();
            set_timeout(delay, move || {
                log(&t, name);
                Ok(())
            });
        }
        Promise::resolved(())
    })
    .unwrap();
    assert_eq!(trace.lock().unwrap().join(" "), "a a2 b c");
}
