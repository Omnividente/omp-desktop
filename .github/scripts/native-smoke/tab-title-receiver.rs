// Offline simulator for the disposable native proof. Does not read credentials or call another program.
use std::{env,fs::{self,OpenOptions},io::{self,Read,Write,IsTerminal},path::{Path,PathBuf},thread,time::{Duration,Instant}};
fn marker(p:&Path,txt:&[u8])->io::Result<()> {let mut f=OpenOptions::new().create_new(true).write(true).open(p)?; f.write_all(txt)}
fn main()->io::Result<()> {
    let root=PathBuf::from(env::var_os("NATIVE_FIXTURE").ok_or(io::ErrorKind::PermissionDenied)?);
    let ctl=root.join("control"); let pid=std::process::id();
    let fail=||{let _=marker(&ctl.join(format!("denied-{pid}")),b"refused");std::process::exit(90)};
    let args:Vec<String>=env::args().skip(1).collect();let av:Vec<&str>=args.iter().map(String::as_str).collect();
    let Some(id)=env::var("TERM_SESSION_ID").ok() else {
        let (kind,out)=match av.as_slice() {
            ["--version"]|["-v"]=>("version","19.8.14"),
            ["config","list","--json"]=>("config","{}"),
            ["models","refresh","--json","--kind","all"]=>("model-refresh",r#"{"models":[]}"#),
            ["models","--json","--kind","all"]=>("models",r#"{"models":[]}"#),
            ["usage","--json"]=>("usage","{}"),
            ["update","--check"]=>("update","Already up to date (19.8.14)"),
            _=>{fail();unreachable!()},
        };
        // Aggregate only allowed call families, not arguments, data, or model values.
        OpenOptions::new().create(true).append(true).open(ctl.join("metadata"))?.write_all(format!("{kind}\n").as_bytes())?;
        println!("{out}");return Ok(())
    };
    if env::var("TERM_PROGRAM").as_deref()!=Ok("OMP Desktop") || !id.starts_with("terminal-") || !id[9..].bytes().all(|c|c.is_ascii_digit()||c==b'-') || !io::stdin().is_terminal() || !io::stdout().is_terminal() || !io::stderr().is_terminal(){fail()}
    let mut matched_cwd=false;let mut resume=None;let mut it=args.chunks_exact(2);
    for pair in &mut it {
        match pair[0].as_str(){
            "--cwd" if !matched_cwd=>{if PathBuf::from(&pair[1]).canonicalize()?!=root.join("workspace").canonicalize()?{fail()}matched_cwd=true},
            "--resume" if resume.is_none()=>{let rp=PathBuf::from(&pair[1]).canonicalize()?;if rp!=root.join("sessions/title-a.jsonl").canonicalize()?&&rp!=root.join("sessions/title-b.jsonl").canonicalize()?{fail()}resume=Some(rp)},
            _=>fail(),
        }
    }
    if !it.remainder().is_empty()||!matched_cwd||resume.is_none()||env::current_dir()?.canonicalize()?!=root.join("workspace").canonicalize()? {fail()}
    let ready=ctl.join(format!("ready-{id}"));let done=ctl.join(format!("done-{id}"));let release=ctl.join(format!("finish-{id}"));
    let deny_input=ctl.join(format!("denied-input-{id}"));
    thread::spawn(move||{let mut b=[0u8;1];if matches!(io::stdin().read(&mut b),Ok(1)){let _=marker(&deny_input,b"unexpected stdin");std::process::exit(91)}});
    let label=resume.unwrap();marker(&ready,label.file_name().unwrap().to_string_lossy().as_bytes())?;let end=Instant::now()+Duration::from_secs(110);
    while Instant::now()<end{if release.exists(){if fs::read(&release)?!=b"ok"{fail()}marker(&done,b"ok")?;return Ok(())}thread::sleep(Duration::from_millis(45))}
    fail();unreachable!()
}
