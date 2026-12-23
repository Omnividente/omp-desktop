// An offline interactive program, not the OMP runtime. Only a genuine Desktop PTY
// can issue receipts. Distinct challenges also detect input routed to the wrong tab.
use std::env;
use std::fs::OpenOptions;
use std::io::{self, BufRead, IsTerminal, Write};
use std::path::PathBuf;

fn main() -> io::Result<()> {
    let search590 = matches!(env::var("NATIVE_SEARCH_590").as_deref(), Ok("1"));
    if search590 && (env::var_os("TERM_SESSION_ID").is_some() || io::stdin().is_terminal()) {
        let root = PathBuf::from(env::var_os("NATIVE_FIXTURE").unwrap());
        OpenOptions::new().create_new(true).write(true).open(root.join("unexpected-search-pty"))?;
        return Err(io::Error::other("terminal forbidden in read-only search witness"));
    }
    if matches!(env::args().nth(1).as_deref(), Some("--version" | "-v")) {
        println!("{}", if search590 { "19.8.6" } else { "19.7.0" }); // Synthetic metadata.
        return Ok(());
    }
    let Ok(id) = env::var("TERM_SESSION_ID") else {
        if search590 {
            return search_590_metadata();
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
fn search_590_metadata() -> io::Result<()> {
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
