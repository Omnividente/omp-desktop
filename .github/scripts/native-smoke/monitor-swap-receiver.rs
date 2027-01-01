// Manual TerminalMonitorSwap ONLY. The ordinary receiver and all scheduled routes stay unchanged.
use std::{env, fs::OpenOptions, io::{self, IsTerminal, Read, Write}, path::PathBuf};
mod ordinary {
    include!("receiver.rs");
    pub fn metadata() -> std::io::Result<()> { main() }
}

#[cfg(unix)]
mod console {
    use std::{io, process::Command};
    fn stty(args: &[&str]) -> io::Result<Vec<u8>> {
        let out = Command::new("/usr/bin/stty").args(args).stdin(std::process::Stdio::inherit()).output()?;
        if !out.status.success() { return Err(io::Error::other("stty")); }
        Ok(out.stdout)
    }
    pub struct Mode(String);
    impl Mode {
        pub fn enter() -> io::Result<Self> {
            let mode = Self(String::from_utf8(stty(&["-g"])?).map_err(io::Error::other)?);
            stty(&["raw", "-echo"])?;
            Ok(mode)
        }
        pub fn restore(&self) -> io::Result<()> { stty(&[self.0.trim()]).map(drop) }
    }
    impl Drop for Mode { fn drop(&mut self) { let _ = self.restore(); } }
}

#[cfg(windows)]
mod console {
    use std::{ffi::c_void, io};
    #[link(name = "kernel32")]
    extern "system" {
        fn GetStdHandle(which: u32) -> *mut c_void;
        fn GetConsoleMode(handle: *mut c_void, mode: *mut u32) -> i32;
        fn SetConsoleMode(handle: *mut c_void, mode: u32) -> i32;
    }
    pub struct Mode(*mut c_void, u32);
    impl Mode {
        pub fn enter() -> io::Result<Self> {
            let handle = unsafe { GetStdHandle((-10_i32) as u32) };
            let mut original = 0;
            if unsafe { GetConsoleMode(handle, &mut original) } == 0 { return Err(io::Error::last_os_error()); }
            let saved = Self(handle, original);
            // VT input, without ENABLE_PROCESSED_INPUT, ENABLE_LINE_INPUT or ENABLE_ECHO_INPUT.
            if unsafe { SetConsoleMode(handle, (original & !7) | 0x0200) } == 0 { return Err(io::Error::last_os_error()); }
            Ok(saved)
        }
        pub fn restore(&self) -> io::Result<()> {
            if unsafe { SetConsoleMode(self.0, self.1) } == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
        }
    }
    impl Drop for Mode { fn drop(&mut self) { let _ = self.restore(); } }
}

fn main() -> io::Result<()> {
    assert_eq!(env::var("NATIVE_MONITOR_SWAP").as_deref(), Ok("1"));
    let interactive = env::var_os("TERM_SESSION_ID").is_some() || io::stdin().is_terminal() ||
        io::stdout().is_terminal() || io::stderr().is_terminal();
    if !interactive { return ordinary::metadata(); }
    let root = PathBuf::from(env::var_os("NATIVE_FIXTURE").unwrap()).canonicalize()?;
    assert_eq!(root.parent(), Some(PathBuf::from(env::var_os("NATIVE_FIXTURE_PARENT").unwrap()).canonicalize()?.as_path()));
    OpenOptions::new().append(true).create(true).open(root.join("swap-actor"))?.write_all(b"P")?;
    let id = env::var("TERM_SESSION_ID").unwrap();
    assert!(id.starts_with("terminal-") && id.len() < 80 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'));
    assert_eq!(env::var("TERM_PROGRAM").as_deref(), Ok("OMP Desktop"));
    assert_eq!(env::current_dir()?.canonicalize()?, root.join("workspace").canonicalize()?);
    assert!(io::stdin().is_terminal() && io::stdout().is_terminal() && io::stderr().is_terminal());
    let new = |name| OpenOptions::new().create_new(true).write(true).open(root.join(name));
    let mode = console::Mode::enter()?;
    let mut wire = new(format!("wire-{id}"))?;
    writeln!(new(format!("pid-{id}"))?, "{}", std::process::id())?;
    new(id.clone())?.write_all(b"ready\n")?;
    // Only the fixed ASCII challenge alphabet is retained; unknown or excess input fails.
    // No receiver files, process IDs, raw console or workspace data are published.
    let mut tail = [0u8; 5];
    let mut input = io::stdin().lock();
    for _ in 0..96 {
        let mut b = [0u8];
        input.read_exact(&mut b)?;
        if !b"alphbetxi \r".contains(&b[0]) { return Err(io::Error::other("unexpected byte")); }
        wire.write_all(&b)?;
        tail.rotate_left(1); tail[4] = b[0];
        if &tail == b"exit\r" {
            mode.restore()?;
            new(format!("done-{id}"))?.write_all(b"ok")?;
            return Ok(());
        }
    }
    Err(io::Error::other("input limit"))
}
