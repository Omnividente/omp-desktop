use std::{
    env,
    fs::{self, OpenOptions},
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
};

const MARK: &str = "# isolated synthetic steering contract\n";
const DESC: &str="What Enter does while the agent works: steer sends the message to the agent; aside answers it right away in the agent's voice, from one side conversation per run, and steers the agent only with requests it must act on";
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
    let (def, other) = match v.as_str() {
        "19.8.11" => ("steer", "aside"),
        "19.8.12" => ("aside", "steer"),
        _ => return Err(io::Error::other("version")),
    };
    let bytes = fs::read_to_string(&p)?;
    let explicit = format!("{MARK}steeringTarget: {other}\n");
    let val = if bytes == MARK {
        def
    } else if bytes == explicit {
        other
    } else {
        return Err(io::Error::other("foreign data"));
    };
    let args: Vec<_> = env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["--version"] | ["-v"] => println!("{v}"),
        ["config", "path"] => println!("{}", agent.display()),
        ["config", "list", "--json"] => {
            audit(&root, &format!("list {val}"))?;
            println!(
                r#"{{"steeringTarget":{{"type":"enum","value":"{val}","description":"{DESC}"}}}}"#
            )
        }
        ["config", "list"] => {
            audit(&root, &format!("text {val}"))?;
            println!("  steeringTarget = {val} (steer|aside)")
        }
        ["config", "get", "steeringTarget", "--json"] => {
            audit(&root, &format!("get {val}"))?;
            println!(r#"{{"key":"steeringTarget","value":"{val}"}}"#)
        }
        ["config", "set", "steeringTarget", _, "--json"]
        | ["config", "reset", "steeringTarget", "--json"] => {
            let set = args[1] == "set";
            let op = if set { "set" } else { "reset" };
            let next = if set { other } else { def };
            // Each user Save has its own one-use authorization. The receiver never opens any pre-existing file for truncation.
            let permit = root.join("one-save");
            let want = format!("{v} {op} {val} {next}");
            if plain(&permit, false).is_err()
                || fs::read_to_string(&permit)? != want
                || !(if set {
                    val == def && args[3] == other
                } else {
                    val == other
                })
            {
                audit(&root, "unexpected")?;
                return Err(io::Error::other("unarmed or incorrect mutation"));
            }
            fs::remove_file(permit)?;
            let tmp = agent.join("witness-new.yml");
            let mut out = OpenOptions::new().create_new(true).write(true).open(&tmp)?;
            out.write_all(if set {
                explicit.as_bytes()
            } else {
                MARK.as_bytes()
            })?;
            out.sync_all()?;
            drop(out);
            fs::rename(tmp, p)?;
            audit(&root, &format!("{op} {next}"))?;
            println!(r#"{{"key":"steeringTarget","value":"{next}"}}"#)
        }
        ["models", "--json", "--kind", "all"]
        | ["models", "refresh", "--json", "--kind", "all"] => println!(r#"{{"models":[]}}"#),
        ["usage", "--json"] => println!(r#"{{"reports":[]}}"#),
        ["usage", "invalidate"] => println!("Fixture usage invalidated"),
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
