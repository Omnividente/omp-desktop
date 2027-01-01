// An offline interactive program, not the OMP runtime. Only a genuine Desktop PTY
// can issue receipts. Distinct challenges also detect input routed to the wrong tab.
use std::env;
use std::fs::OpenOptions;
use std::io::{self, BufRead, IsTerminal, Write};
use std::path::PathBuf;

fn main() -> io::Result<()> {
    // Opt-in actor witness, before argument/cwd/TTY validation. Version and
    // catalog probes normally have neither a Desktop session ID nor a TTY.
    if matches!(env::var("NATIVE_COPY_WITNESS").as_deref(), Ok("1"))
        && (env::var_os("TERM_SESSION_ID").is_some()
            || io::stdin().is_terminal() || io::stdout().is_terminal() || io::stderr().is_terminal())
    {
        let root = PathBuf::from(env::var_os("NATIVE_FIXTURE").unwrap());
        OpenOptions::new()
            .append(true)
            .create(true)
            .open(root.join("copy-actor"))?
            .write_all(b"P")?;
    }
    if matches!(env::args().nth(1).as_deref(), Some("--version" | "-v")) {
        println!("19.7.0"); // CLI compatibility probe, not a measured runtime version.
        return Ok(());
    }
    let Ok(id) = env::var("TERM_SESSION_ID") else {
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
        assert_eq!(session.parent().unwrap(), root.join("sessions").canonicalize()?);
        let mut receipt = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(root.join(format!("resumed-{id}")))?;
        receipt.write_all(session.file_name().unwrap().to_str().unwrap().as_bytes())?;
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
