// An offline interactive program, not the OMP runtime. Only a genuine Desktop PTY
// can issue receipts. Distinct challenges also detect input routed to the wrong tab.
use std::env;
use std::fs::OpenOptions;
use std::io::{self, BufRead, IsTerminal, Write};
use std::path::PathBuf;

fn main() -> io::Result<()> {
    let refresh592 = matches!(env::var("NATIVE_REFRESH_592").as_deref(), Ok("1"));
    if matches!(env::args().nth(1).as_deref(), Some("--version" | "-v")) {
        println!("{}", if refresh592 { "19.8.6" } else { "19.7.0" }); // Synthetic metadata.
        return Ok(());
    }
    let Ok(id) = env::var("TERM_SESSION_ID") else {
        if refresh592 {
            return refresh_592_metadata();
        }
        println!("[]"); // Noninteractive metadata discovery has no models or accounts.
        return Ok(());
    };
    if refresh592 {
        return refresh_592_receiver(&id);
    }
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


// Same inert metadata contract exercised by the reviewed #564 R4 receiver.
// No subprocess, sockets, user profile, or model-provider traffic.
fn refresh_592_metadata() -> io::Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["config", "path"] => println!(
            "{}",
            PathBuf::from(env::var_os("PI_CODING_AGENT_DIR").unwrap()).display()
        ),
        ["config", "list", "--json"] => println!(r#"{{"modelRoles":{{"default":"fixture/ReasonCase:medium"}}}}"#),
        ["config", "list"] => println!("modelRoles = fixture/ReasonCase:medium"),
        ["models", "refresh", "--json", "--kind", "all"] | ["models", "--json", "--kind", "all"] =>
            println!(r#"{{"models":[{{"provider":"fixture","id":"ReasonCase","kind":"chat","reasoning":true,"thinking":["medium","high"]}}]}}"#),
        ["usage", "--json"] => println!("{{}}"),
        ["update", "--check"] => println!("Fixture updates disabled"),
        // As in R4, obsolete/optional bundled-agent export is not needed for this fixture.
        _ => return Err(io::Error::other("unexpected synthetic metadata command")),
    }
    Ok(())
}

fn refresh_592_receiver(id: &str) -> io::Result<()> {
    let root = PathBuf::from(env::var_os("NATIVE_FIXTURE").unwrap());
    assert!(matches!(id.split('-').collect::<Vec<_>>().as_slice(),
        ["terminal", pid, sequence] if !pid.is_empty() && !sequence.is_empty() &&
            pid.bytes().chain(sequence.bytes()).all(|byte| byte.is_ascii_digit())));
    let mut receipt = OpenOptions::new().create_new(true).write(true)
        .open(root.join(format!("refresh-592-{id}")))?;
    let args: Vec<_> = env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    let mode = (|| -> io::Result<&str> {
        if env::var("TERM_PROGRAM").as_deref() != Ok("OMP Desktop")
            || !(io::stdin().is_terminal() && io::stdout().is_terminal() && io::stderr().is_terminal())
        {
            return Ok("rejected-pty");
        }
        let ["--cwd", cwd, "--resume", file] = args.as_slice() else { return Ok("rejected-argv") };
        // Wholly synthetic path pairs; no provider, shell, input or history writes.
        for (project, name, key) in [
            ("workspace", "a1.jsonl", "a1"), ("workspace", "a2.jsonl", "a2"),
            ("workbench", "b1.jsonl", "b1"), ("workbench", "b2.jsonl", "b2"),
        ] {
            let expected = root.join(project).canonicalize()?;
            if PathBuf::from(cwd).canonicalize()? == expected && env::current_dir()?.canonicalize()? == expected
                && PathBuf::from(file).canonicalize()? == root.join("sessions").join(name).canonicalize()? {
                return Ok(key);
            }
        }
        Ok("rejected-path")
    })()?;
    receipt.write_all(format!("{} {mode}\n", std::process::id()).as_bytes())?;
    if mode.starts_with("rejected-") {
        return Err(io::Error::other("unexpected synthetic PTY launch"));
    }
    // A real, inert PTY process; deliberately no input read, VT negotiation, writes
    // to the session/config tree, or simulated runtime selection receipts.
    loop {
        std::thread::park();
    }
}
