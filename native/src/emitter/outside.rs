//! The event loop's inbox of outside events (signals, standard input): added to the runtime
//! of a program whose host modules post them, so other programs keep the runtime as it is.

/// What each marker of `async_runtime.rs` stands for in such a program.
const PARTS: [(&str, &str); 7] = [
    (
        "    // @outside-inbox\n",
        include_str!("../async_outside.rs"),
    ),
    (
        "            // @outside-finished\n",
        r#"            #[cfg(not(target_arch = "wasm32"))]
            if LISTENING.load(Ordering::SeqCst) {
                // Taking the lock first: the loop is either waiting or yet to look.
                drop(lock(&OUTSIDE));
                ARRIVED.notify_all();
            }
"#,
    ),
    (
        "            // @outside-poll\n",
        r#"            // Signals and input that have arrived (libuv takes them in its poll phase too).
            while let Some(job) = next_outside() {
                job();
                run_microtasks();
                if yield_requested() {
                    break;
                }
            }
"#,
    ),
    (
        "                // @outside-idle\n",
        r#"                if expiry.is_none() && outside_awaited() {
                    return Step::Wait(None, None);
                }
"#,
    ),
    (
        "            // @outside-wait\n",
        r#"            if LISTENING.load(Ordering::SeqCst) {
                wait_outside(host.as_deref(), deadline);
                continue;
            }
"#,
    ),
    (
        "            // @outside-alive\n",
        "            || outside_awaited()\n",
    ),
    (
        "        // @outside-halt\n",
        "        halt_outside();\n",
    ),
];

pub(super) fn with_outside_events(runtime: String, used: bool) -> String {
    PARTS.iter().fold(runtime, |runtime, (marker, part)| {
        runtime.replacen(marker, if used { part } else { "" }, 1)
    })
}
