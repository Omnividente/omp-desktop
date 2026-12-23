// An offline interactive program, not the OMP runtime. Only a genuine Desktop PTY
// can issue receipts. Distinct challenges also detect input routed to the wrong tab.
use std::env;
use std::fs::OpenOptions;
use std::io::{self, BufRead, IsTerminal, Write};
use std::path::PathBuf;

fn main() -> io::Result<()> {
    let clock593 = matches!(env::var("NATIVE_CLOCK_593").as_deref(), Ok("1"));
    if clock593 && (env::var_os("TERM_SESSION_ID").is_some() || io::stdin().is_terminal()) {
        let root = PathBuf::from(env::var_os("NATIVE_FIXTURE").unwrap());
        OpenOptions::new().create_new(true).write(true).open(root.join("unexpected-clock-pty"))?;
        return Err(io::Error::other("terminal forbidden in read-only Settings witness"));
    }
    if matches!(env::args().nth(1).as_deref(), Some("--version" | "-v")) {
        println!("{}", if clock593 { "19.8.11" } else { "19.7.0" }); // Synthetic metadata.
        return Ok(());
    }
    let Ok(id) = env::var("TERM_SESSION_ID") else {
        if clock593 {
            return clock_593_metadata();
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
fn clock_593_metadata() -> io::Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    let root = PathBuf::from(env::var_os("NATIVE_FIXTURE").unwrap());
    match args.as_slice() {
        ["config", "path"] => println!(
            "{}",
            PathBuf::from(env::var_os("PI_CODING_AGENT_DIR").unwrap()).display()
        ),
        ["config", "list", "--json"] => println!(r#"{{"modelRoles":{{"default":"fixture/clock","smol":"fixture/needle","slow":"fixture/clock","plan":"fixture/needle"}}}}"#),
        ["config", "list"] => println!("modelRoles = fixture/clock"),
        ["models", "--json", "--kind", "all"] | ["models", "refresh", "--json", "--kind", "all"] => {
            let changed = args.get(1) == Some(&"refresh") && root.join("clock593-explicit").is_file();
            let name = if changed { "clock593-next.json" } else { "clock593-initial.json" };
            print!("{}", std::fs::read_to_string(root.join(name))?);
        }
        ["usage", "invalidate"] => println!("Fixture usage invalidated"),
        ["usage", "--json"] => print!("{}", std::fs::read_to_string(root.join("clock593-usage.json"))?),
        ["update", "--check"] => println!("Fixture updates disabled"),
        // As in R4, obsolete/optional bundled-agent export is not needed for this fixture.
        _ => return Err(io::Error::other("unexpected synthetic metadata command")),
    }
    Ok(())
}
