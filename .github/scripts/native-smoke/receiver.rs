use std::{
    env,
    fs::{self, OpenOptions},
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
};

const MARK: &str = "# isolated synthetic settings search contract\n";
fn ok(b: bool) -> io::Result<()> {
    if b {
        Ok(())
    } else {
        Err(io::Error::other("fixture boundary or contract"))
    }
}
fn path(k: &str) -> io::Result<PathBuf> {
    env::var_os(k)
        .map(PathBuf::from)
        .ok_or(io::Error::other("missing fixture"))
}
fn plain(p: &Path, dir: bool) -> io::Result<()> {
    let m = fs::symlink_metadata(p)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ok(m.file_attributes() & 0x400 == 0)?;
    }
    ok(if dir { m.is_dir() } else { m.is_file() })
}
fn audit(root: &Path, s: &str) -> io::Result<()> {
    let p = root.join("receipt.log");
    plain(&p, false)?;
    ok(fs::metadata(&p)?.len() < 65536)?;
    OpenOptions::new()
        .append(true)
        .open(p)?
        .write_all(format!("{s}\n").as_bytes())
}
fn main() -> io::Result<()> {
    let parent = path("NATIVE_FIXTURE_PARENT")?;
    let root = path("NATIVE_FIXTURE")?;
    let agent = path("PI_CODING_AGENT_DIR")?;
    ok(parent.is_absolute()
        && root.is_absolute()
        && agent == root.join("agent")
        && root.parent() == Some(parent.as_path())
        && root
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("native-") && n.len() == 13))?;
    for p in [&parent, &root, &agent] {
        plain(p, true)?
    }
    let r = root.canonicalize()?;
    ok(r.parent() == Some(parent.canonicalize()?.as_path())
        && agent.canonicalize()? == r.join("agent"))?;
    if env::var_os("TERM_SESSION_ID").is_some()
        || io::stdin().is_terminal()
        || io::stdout().is_terminal()
    {
        audit(&root, "unexpected")?;
        return Err(io::Error::other("PTY forbidden"));
    }
    let p = agent.join("config.yml");
    let v = root.join("fixture-version");
    plain(&v, false)?;
    plain(&p, false)?;
    let v = fs::read_to_string(v)?;
    ok(v == "19.8.12" && fs::read_to_string(&p)? == MARK)?;
    let args: Vec<_> = env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["--version"] | ["-v"] => println!("{v}"),
        ["config", "path"] => println!("{}", agent.display()),
        ["config", "list", "--json"] => {
            audit(&root, "list")?;
            print!(r#"{{"input.confirmInterrupt":{{"type":"boolean","value":true,"description":"Require confirmation before interruption"}},"retry.maxRetries":{{"type":"number","value":172933,"description":"Retry count"}},"retry.redactedProbe":{{"type":"boolean","redacted":true,"value":true,"description":"redactedProbeMarker"}},"retry.remoteEndpoint":{{"type":"string","value":"synthetic.invalid","description":"unsupportedStringMarker"}},"images.urls.credentials":{{"type":"record","value":{{"token":"syntheticCredentialMarker"}},"description":"recordCredentialMarker"}}"#);
            for i in 0..25 {
                print!(r#","retry.syntheticOption{i:02}":{{"type":"boolean","value":true,"description":"Related to retry.maxRetries"}}"#);
            }
            println!("}}");
        }
        ["config", "list"] => {
            audit(&root, "text")?;
            println!("input.confirmInterrupt = true
retry.maxRetries = 172933");
            for i in 0..25 { println!("retry.syntheticOption{i:02} = true"); }
        }
        ["models", "refresh", "--json", "--kind", "all"] => {
            audit(&root, "model-refresh")?;
            println!(r#"{{"models":[]}}"#);
        }
        ["models", "--json", "--kind", "all"] => {
            audit(&root, "model-list")?;
            println!(r#"{{"models":[]}}"#);
        }
        ["usage", "--json"] => println!(r#"{{"reports":[]}}"#),
        ["update", "--check"] => println!("Fixture updates disabled"),
        ["agents", "unpack", "--dir", d, "--json"] => {
            let a = Path::new(d);
            plain(a, true)?;
            ok(
                a.canonicalize()?.parent() == Some(root.join("tmp").canonicalize()?.as_path())
                    && a.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with("omp-desktop-agents-")),
            )?;
            println!("{{}}")
        }
        _ => {
            audit(&root, "unexpected")?;
            return Err(io::Error::other("unexpected synthetic command"));
        }
    }
    Ok(())
}
