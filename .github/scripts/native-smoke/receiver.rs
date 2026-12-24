use std::{
    env,
    fs::{self, OpenOptions},
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
};

const MARK: &str = "# isolated synthetic usage age contract\n";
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
    ok(v == "19.8.13" && fs::read_to_string(&p)? == MARK)?;
    let args: Vec<_> = env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["--version"] | ["-v"] => println!("{v}"),
        ["config", "path"] => println!("{}", agent.display()),
        ["config", "list", "--json"] => {
            audit(&root, "list")?;
            println!(r#"{{"input.confirmInterrupt":{{"type":"boolean","value":true,"description":"Require confirmation before interruption"}}}}"#);
        }
        ["config", "list"] => {
            audit(&root, "text")?;
            println!("input.confirmInterrupt = true");
        }
        ["models", "refresh", "--json", "--kind", "all"] => {
            audit(&root, "model-refresh")?;
            println!(r#"{{"models":[]}}"#);
        }
        ["models", "--json", "--kind", "all"] => {
            audit(&root, "model-list")?;
            println!(r#"{{"models":[]}}"#);
        }
        ["usage", "invalidate"] => audit(&root, "invalidate")?,
        ["usage", "--json"] => {
            let f = root.join("fixture-usage");
            plain(&f, false)?;
            ok(fs::metadata(&f)?.len() == 30)?;
            let raw = fs::read_to_string(f)?;
            let parts: Vec<_> = raw.lines().collect();
            ok(parts.len() == 3 && parts[0].len() == 13 && parts[2].len() == 13)?;
            let parse = |v: &str| v.parse::<u64>().map_err(|_| io::Error::other("fixture time"));
            let base = parse(parts[0])?;
            let phase = parse(parts[1])?;
            let generated = parse(parts[2])?;
            ok(phase <= 2 && generated >= base && generated - base < 300_000 && base > 3_600_000)?;
            audit(&root, &format!("usage-{phase}"))?;
            print!(r#"{{"generatedAt":{generated},"reports":["#);
            for (i, id) in ["fresh", "old", "missing", "invalid", "future"].iter().enumerate() {
                if i != 0 { print!(","); }
                print!(r#"{{"provider":"openai-codex","accountId":"{id}","credentialType":"oauth","#);
                let fetched = match *id {
                    "fresh" => Some(base - 30_000),
                    "old" if phase < 2 => Some(base - 3_600_000),
                    "old" => Some(generated - 30_000),
                    "missing" => None,
                    "invalid" => Some(8_640_000_000_000_001),
                    "future" => Some(base + 3_600_000),
                    _ => return Err(io::Error::other("fixture account")),
                };
                if let Some(ts) = fetched { print!(r#""fetchedAt":{ts},"#); }
                print!(r#""limits":[{{"id":"openai-codex:chat:5h","label":"ChatGPT","status":"warning","amount":{{"usedFraction":0.82}},"window":{{"label":"5h"}}}}]}}"#);
            }
            println!(r#"],"accountsWithoutUsage":[{{"provider":"openai-codex","accountId":"unreported","credentialType":"oauth"}}]}}"#);
        }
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
