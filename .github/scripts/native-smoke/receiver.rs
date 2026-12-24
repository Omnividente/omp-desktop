// An offline interactive program, not the OMP runtime. Only a genuine Desktop PTY
// can issue receipts. Bound both allowed projects and paths before opening a receipt.
use std::env;
use std::fs::OpenOptions;
use std::io::{self, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::fs;

fn plain(p: &Path, dir: bool) -> io::Result<()> {
    let m = fs::symlink_metadata(p)?;
    #[cfg(windows)] {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 { return Err(io::Error::other("reparse fixture")); }
    }
    if if dir { !m.is_dir() } else { !m.is_file() } { return Err(io::Error::other("fixture type")); }
    Ok(())
}
fn fixture() -> io::Result<PathBuf> {
    let root = PathBuf::from(env::var_os("NATIVE_FIXTURE").ok_or(io::Error::other("no fixture"))?);
    let parent = PathBuf::from(env::var_os("NATIVE_FIXTURE_PARENT").ok_or(io::Error::other("no parent"))?);
    let agent = PathBuf::from(env::var_os("PI_CODING_AGENT_DIR").ok_or(io::Error::other("no agent"))?);
    if !root.is_absolute() || !parent.is_absolute() || root.parent() != Some(parent.as_path()) ||
       agent != root.join("agent") || !root.file_name().and_then(|n|n.to_str()).is_some_and(|n|n.starts_with("native-") && n.len()==13) {
        return Err(io::Error::other("fixture root"));
    }
    for path in [&parent,&root,&agent] { plain(path,true)?; }
    if root.canonicalize()?.parent()!=Some(parent.canonicalize()?.as_path()) || agent.canonicalize()?!=root.canonicalize()?.join("agent"){return Err(io::Error::other("fixture alias"));}
    Ok(root)
}
fn main() -> io::Result<()> {
    assert_eq!(env::var("NATIVE_REFRESH_592").as_deref(), Ok("1"));
    fixture()?;
    if let Ok(id) = env::var("TERM_SESSION_ID") { return refresh_592_receiver(&id); }
    refresh_592_metadata()
}
// Same inert metadata contract exercised by the reviewed #564 R4 receiver.
// No subprocess, sockets, user profile, or model-provider traffic.
fn refresh_592_metadata() -> io::Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["--version"] | ["-v"] => println!("19.8.14"),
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
    let root = fixture()?;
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
            ("workspace", "a1.jsonl", "a1"),
            ("workbench", "b1.jsonl", "b1"),
        ] {
            plain(&root.join(project), true)?; plain(&root.join("sessions"), true)?;
            plain(&root.join("sessions").join(name), false)?;
            if !Path::new(cwd).is_absolute() || !Path::new(file).is_absolute() { return Ok("rejected-path"); }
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
