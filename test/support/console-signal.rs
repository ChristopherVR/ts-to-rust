// Windows only (test/support/interact.mjs builds it with rustc): control events reach only the
// processes of a console, so a program under test runs on one of its own.
//
//   console-signal run <program>        runs the program on this console, ignoring its events
//   console-signal send <pid> <event>   sends Ctrl+C (0) or Ctrl+Break (1) to <pid>'s console
use std::process::{Command, ExitCode};

#[link(name = "kernel32")]
unsafe extern "system" {
    safe fn FreeConsole() -> i32;
    safe fn AttachConsole(process: u32) -> i32;
    fn SetConsoleCtrlHandler(handler: Option<extern "system" fn(u32) -> i32>, add: i32) -> i32;
    safe fn GenerateConsoleCtrlEvent(event: u32, group: u32) -> i32;
    fn GetConsoleProcessList(list: *mut u32, count: u32) -> u32;
}

extern "system" fn handled(_: u32) -> i32 {
    1
}

/// Sets whether this process ignores Ctrl+C (what the processes it starts inherit).
fn ignore_interrupt(ignore: bool) {
    // SAFETY: no handler is passed.
    unsafe { SetConsoleCtrlHandler(None, i32::from(ignore)) };
}

fn handle_events() {
    // SAFETY: `handled` lives as long as the process.
    unsafe { SetConsoleCtrlHandler(Some(handled), 1) };
}

/// How many processes share this process's console.
fn console_processes() -> u32 {
    let mut list = [0u32; 8];
    // SAFETY: the list has the length given.
    unsafe { GetConsoleProcessList(list.as_mut_ptr(), 8) }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["run", program, ref rest @ ..] => {
            // A test runner may have been started with Ctrl+C ignored.
            ignore_interrupt(false);
            let mut child = Command::new(program).args(rest).spawn().expect("the program starts");
            handle_events();
            let status = child.wait().expect("the program ends");
            std::process::exit(status.code().unwrap_or(1));
        }
        ["send", process, event] => {
            FreeConsole();
            if AttachConsole(process.parse().expect("a process id")) == 0 {
                return ExitCode::from(2);
            }
            handle_events();
            // The launcher, its program and this one: never an event on a console shared with
            // a test runner.
            if console_processes() > 3 {
                return ExitCode::from(3);
            }
            let sent = GenerateConsoleCtrlEvent(event.parse().expect("an event"), 0);
            ExitCode::from(u8::from(sent == 0))
        }
        _ => ExitCode::from(64),
    }
}
