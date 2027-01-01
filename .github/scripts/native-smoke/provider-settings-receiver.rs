// An inert offline metadata fixture, not OMP. No subprocess, provider, or PTY route.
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
    if env::var("NATIVE_PROVIDER_SETTINGS").as_deref()!=Ok("1"){return Err(io::Error::other("not fixture"));}
    let root=fixture()?;
    fn audit(root:&Path, event:&str)->io::Result<()> {
        let log=root.join("audit.log");plain(&log,false)?;
        let mut f=OpenOptions::new().append(true).open(log)?;
        f.write_all(format!("{event}\n").as_bytes())
    }
    if env::var_os("TERM_SESSION_ID").is_some() || io::stdin().is_terminal() || io::stdout().is_terminal() || io::stderr().is_terminal() {
        audit(&root,"forbidden-pty")?;return Err(io::Error::other("no PTY"));
    }
    let args:Vec<_>=env::args().skip(1).collect();let args:Vec<_>=args.iter().map(String::as_str).collect();
    let read=|name:&str|->io::Result<String>{let p=root.join(name);plain(&p,false)?;if fs::metadata(&p)?.len()>8192{return Err(io::Error::other("fixture too large"));}fs::read_to_string(p)};
    match args.as_slice(){
        ["--version"] | ["-v"]=>{audit(&root,"version")?;println!("19.9.1");}
        ["config","path"]=>{audit(&root,"path")?;println!("{}",root.join("agent").display());}
        ["config","list","--json"]=>{audit(&root,"config-json")?;print!("{}",read("roles.json")?);}
        ["config","list"]=>{audit(&root,"config-text")?;println!("modelRoles = synthetic");}
        ["models","refresh","--json","--kind","all"]=>{audit(&root,"models-refresh")?;print!("{}",read("models.json")?);}
        ["models","--json","--kind","all"]=>{audit(&root,"models-list")?;print!("{}",read("models.json")?);}
        ["usage","--json"]=>{audit(&root,"usage")?;print!("{}",read("usage.json")?);}
        ["update","--check"]=>{audit(&root,"update-check")?;println!("Fixture updates disabled");}
        ["agents","unpack","--dir",target,"--json"]=>{
            // Desktop creates/removes its own temporary directory. Never export files.
            let p=PathBuf::from(target);let temp=root.join("tmp");
            if !p.is_absolute()||p.parent()!=Some(temp.as_path())||!p.file_name().and_then(|n|n.to_str()).is_some_and(|s|s.starts_with("omp-desktop-agents-")&&s.len()>19&&s[19..].bytes().all(|b|b.is_ascii_digit()||b==b'-')) {audit(&root,"forbidden-command")?;return Err(io::Error::other("export target"));}
            plain(&temp,true)?;plain(&p,true)?;
            if p.canonicalize()?.parent()!=Some(temp.canonicalize()?.as_path()){audit(&root,"forbidden-command")?;return Err(io::Error::other("export alias"));}
            if fs::read_dir(&p)?.next().is_some(){audit(&root,"forbidden-command")?;return Err(io::Error::other("nonempty export"));}
            audit(&root,"agents-empty")?;println!("[]");
        }
        _=>{audit(&root,"forbidden-command")?;return Err(io::Error::other("unexpected synthetic metadata command"));}
    };Ok(())
}
