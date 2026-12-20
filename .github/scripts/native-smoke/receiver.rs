// An offline interactive program, not the OMP runtime. Only a genuine Desktop PTY
// can issue receipts. Distinct challenges also detect input routed to the wrong tab.
use std::env;
use std::fs::OpenOptions;
use std::io::{self, BufRead, IsTerminal, Write};
use std::path::PathBuf;

fn main() -> io::Result<()> {
    let focus = matches!(env::var("NATIVE_FOCUS_564").as_deref(), Ok("1"));
    if matches!(env::args().nth(1).as_deref(), Some("--version" | "-v")) {
        println!("{}", if focus { "19.8.6" } else { "19.7.0" }); // Synthetic metadata.
        return Ok(());
    }
    let Ok(id) = env::var("TERM_SESSION_ID") else {
        if focus {
            return focus_metadata();
        }
        println!("[]"); // Noninteractive metadata discovery has no models or accounts.
        return Ok(());
    };
    assert_eq!(env::var("TERM_PROGRAM").unwrap(), "OMP Desktop");
    assert!(io::stdin().is_terminal() && io::stdout().is_terminal() && io::stderr().is_terminal());
    let root = PathBuf::from(env::var_os("NATIVE_FIXTURE").unwrap());
    assert_eq!(env::current_dir()?.canonicalize()?, root.join("workspace").canonicalize()?);
    assert!(id.starts_with("terminal-") && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'));
    if let Some(path) = env::args_os().skip_while(|arg| arg != "--resume").nth(1) {
        let session = PathBuf::from(path).canonicalize()?;
        let sessions = if focus {
            PathBuf::from(env::var_os("PI_CODING_AGENT_DIR").unwrap()).join("sessions")
        } else {
            root.join("sessions")
        };
        assert_eq!(session.parent().unwrap(), sessions.canonicalize()?);
        let mut receipt = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(root.join(format!("resumed-{id}")))?;
        receipt.write_all(session.file_name().unwrap().to_str().unwrap().as_bytes())?;
    } else if focus {
        return Err(io::Error::other("expected saved fixture"));
    }
    if focus {
        return focus_raw(&root, &id);
    }
    let mut log = OpenOptions::new().create_new(true).write(true).open(root.join(&id))?;
    writeln!(log, "ready")?;
    for input in io::stdin().lock().lines() {
        let input = input?;
        match input.as_str() {
            "alpha" | "beta" => println!("Ответ {input} 世界"),
            "exit" => {
                writeln!(log, "exit")?;
                return Ok(());
            }
            _ => panic!("unexpected input"),
        }
        io::stdout().flush()?;
        writeln!(log, "{input}")?;
    }
    panic!("PTY closed before exit");
}

// No process spawn, sockets, real CLI, user files, or model requests in this fixture.
fn focus_metadata() -> io::Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["config", "path"] => println!("{}", PathBuf::from(env::var_os("PI_CODING_AGENT_DIR").unwrap()).display()),
        ["config", "list", "--json"] => println!(r#"{{"modelRoles":{{"default":"fixture/reason"}}}}"#),
        ["config", "list"] => println!("modelRoles = fixture/reason"),
        ["models", "refresh", "--json", "--kind", "all"] | ["models", "--json", "--kind", "all"] =>
            println!(r#"{{"models":[{{"provider":"fixture","id":"reason","kind":"chat","reasoning":true,"thinking":["medium","high"]}}]}}"#),
        ["usage", "--json"] => println!("{{}}"),
        ["update", "--check"] => println!("Fixture updates disabled"),
        _ => return Err(io::Error::other("unexpected synthetic metadata command")),
    }
    Ok(())
}

#[cfg(not(windows))]
fn focus_raw(_: &std::path::Path, _: &str) -> io::Result<()> {
    Err(io::Error::other("focus probe requires Windows ConPTY"))
}

#[cfg(windows)]
fn focus_raw(root: &std::path::Path, id: &str) -> io::Result<()> {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetStdHandle(kind: u32) -> *mut c_void;
        fn GetConsoleMode(handle: *mut c_void, mode: *mut u32) -> i32;
        fn SetConsoleMode(handle: *mut c_void, mode: u32) -> i32;
        fn ReadFile(handle: *mut c_void, bytes: *mut u8, size: u32, read: *mut u32,
            overlapped: *mut c_void) -> i32;
    }
    let input = unsafe { GetStdHandle((-10_i32) as u32) };
    let mut mode = 0;
    // No echo, cooked line buffering, or VT focus negotiation. Keep VT input for ConPTY.
    if unsafe { GetConsoleMode(input, &mut mode) } == 0 ||
        unsafe { SetConsoleMode(input, (mode & !7) | 0x0200) } == 0 ||
        unsafe { GetConsoleMode(input, &mut mode) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if mode & 0x0207 != 0x0200 { return Err(io::Error::other("not raw ConPTY input")); }
    let file = |suffix: &str| OpenOptions::new().create_new(true).write(true).open(root.join(suffix));
    let mut bytes = file(&format!("focus-bytes-{id}"))?;
    write!(file(&format!("focus-pid-{id}"))?, "{}", std::process::id())?;
    writeln!(file(id)?, "ready")?;
    loop {
        let mut buf = [0; 32];
        let mut n = 0;
        if unsafe { ReadFile(input, buf.as_mut_ptr(), buf.len() as u32, &mut n, std::ptr::null_mut()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if n == 0 { return Err(io::Error::other("ConPTY closed early")); }
        bytes.write_all(&buf[..n as usize])?;
        bytes.flush()?;
    }
}
