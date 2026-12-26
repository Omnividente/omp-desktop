// Offline simulator for the disposable native proof. Does not read credentials or call another program.
use std::{env,fs::{self,OpenOptions},io::{self,Read,Write,IsTerminal},path::{Path,PathBuf},thread,time::{Duration,Instant}};
fn marker(p:&Path,txt:&[u8])->io::Result<()> {let mut f=OpenOptions::new().create_new(true).write(true).open(p)?;f.write_all(txt)}
#[derive(Clone,Copy)]
enum Denial{UnknownMetadata,ConfigPath,ConfigTextEnv,UnpackTarget,PtyEnv,PtyArgs,PtyTarget,PtyCwd,FinishSignal,PtyTimeout}
impl Denial{fn label(self)->&'static str{match self{
    Self::UnknownMetadata=>"unknown-metadata",Self::ConfigPath=>"config-path",Self::ConfigTextEnv=>"config-text-env",Self::UnpackTarget=>"unpack-target",
    Self::PtyEnv=>"pty-env",Self::PtyArgs=>"pty-args",Self::PtyTarget=>"pty-target",Self::PtyCwd=>"pty-cwd",Self::FinishSignal=>"finish-signal",Self::PtyTimeout=>"pty-timeout"
}}}
fn deny(ctl:&Path,pid:u32,reason:Denial)->!{let _=marker(&ctl.join(format!("denied-{pid}")),reason.label().as_bytes());std::process::exit(90)}
fn plain_directory(path:&Path)->bool{
    let Ok(meta)=fs::symlink_metadata(path)else{return false};
    if !meta.is_dir()||meta.file_type().is_symlink(){return false}
    #[cfg(windows)] {
        use std::os::windows::fs::MetadataExt;
        // Directory junctions and other reparse points are not owned plain directories.
        if meta.file_attributes()&0x400!=0{return false}
    }
    true
}
fn owned_child(parent:&Path,path:&Path)->bool{
    let Some(name)=path.file_name()else{return false};
    if path.as_os_str()!=parent.join(name).as_os_str()||!plain_directory(parent)||!plain_directory(path){return false}
    parent.canonicalize().ok().zip(path.canonicalize().ok()).is_some_and(|(p,c)|p.join(name)==c)
}
fn config_path(root:&Path)->Option<PathBuf>{
    let agent=root.join("agent");
    let configured=PathBuf::from(env::var_os("PI_CODING_AGENT_DIR")?);
    (owned_child(root,&agent)&&configured.as_os_str()==agent.as_os_str()&&agent.to_str().is_some()).then_some(agent)
}
fn unpack_target(root:&Path,raw:&str)->bool{
    let path=Path::new(raw);
    let Some(stem)=path.file_name().and_then(|n|n.to_str()).and_then(|n|n.strip_prefix("omp-desktop-agents-"))else{return false};
    let Some((pid,nonce))=stem.split_once('-')else{return false};
    let valid_number=|s:&str|!s.is_empty()&&s.bytes().all(|c|c.is_ascii_digit())&&(s=="0"||!s.starts_with('0'));
    if !valid_number(pid)||!valid_number(nonce)||!pid.parse::<u32>().is_ok_and(|n|n>0)||nonce.parse::<u64>().is_err(){return false}
    owned_child(&root.join("tmp"),path)&&fs::read_dir(path).is_ok_and(|mut entries|entries.next().is_none())
}
fn main()->io::Result<()> {
    let root=PathBuf::from(env::var_os("NATIVE_FIXTURE").ok_or(io::ErrorKind::PermissionDenied)?);
    let ctl=root.join("control");let pid=std::process::id();
    let fail=|reason| -> ! {deny(&ctl,pid,reason)};
    let args:Vec<String>=env::args().skip(1).collect();let av:Vec<&str>=args.iter().map(String::as_str).collect();
    let Some(id)=env::var("TERM_SESSION_ID").ok() else {
        let (kind,out)=match av.as_slice() {
            ["--version"]|["-v"]=>("version","19.8.14".to_owned()),
            ["config","list","--json"]=>("config","{}".to_owned()),
            ["config","path"]=>("config-path",config_path(&root).unwrap_or_else(||fail(Denial::ConfigPath)).to_str().unwrap().to_owned()),
            ["config","list"]=>{
                if env::var("NO_COLOR").as_deref()!=Ok("1")||env::var("FORCE_COLOR").as_deref()!=Ok("0"){fail(Denial::ConfigTextEnv)}
                ("config-text",String::new())
            },
            ["agents","unpack","--dir",target,"--json"]=>{
                if !unpack_target(&root,target){fail(Denial::UnpackTarget)}
                // The native consumer created an empty, owned export directory. An
                // empty catalog needs no file writes; Rust will enumerate and remove it.
                ("agents-unpack","{}".to_owned())
            },
            ["models","refresh","--json","--kind","all"]=>("model-refresh",r#"{"models":[]}"#.to_owned()),
            ["models","--json","--kind","all"]=>("models",r#"{"models":[]}"#.to_owned()),
            ["usage","--json"]=>("usage","{}".to_owned()),
            ["update","--check"]=>("update","Already up to date (19.8.14)".to_owned()),
            _=>fail(Denial::UnknownMetadata),
        };
        OpenOptions::new().create(true).append(true).open(ctl.join("metadata"))?.write_all(format!("{kind}\n").as_bytes())?;
        println!("{out}");return Ok(())
    };
    if env::var("TERM_PROGRAM").as_deref()!=Ok("OMP Desktop") || !id.starts_with("terminal-") || !id[9..].bytes().all(|c|c.is_ascii_digit()||c==b'-') || !io::stdin().is_terminal() || !io::stdout().is_terminal() || !io::stderr().is_terminal(){fail(Denial::PtyEnv)}
    let mut matched_cwd=false;let mut resume=None;let mut it=args.chunks_exact(2);
    for pair in &mut it {
        match pair[0].as_str(){
            "--cwd" if !matched_cwd=>{let Ok(cwd_arg)=PathBuf::from(&pair[1]).canonicalize()else{fail(Denial::PtyCwd)};if root.join("workspace").canonicalize().ok().as_ref()!=Some(&cwd_arg){fail(Denial::PtyCwd)}matched_cwd=true},
            "--resume" if resume.is_none()=>{let Ok(rp)=PathBuf::from(&pair[1]).canonicalize()else{fail(Denial::PtyTarget)};if root.join("sessions/title-a.jsonl").canonicalize().ok().as_ref()!=Some(&rp)&&root.join("sessions/title-b.jsonl").canonicalize().ok().as_ref()!=Some(&rp){fail(Denial::PtyTarget)}resume=Some(rp)},
            _=>fail(Denial::PtyArgs),
        }
    }
    if !it.remainder().is_empty()||!matched_cwd||resume.is_none(){fail(Denial::PtyArgs)}
    if env::current_dir()?.canonicalize()?!=root.join("workspace").canonicalize()?{fail(Denial::PtyCwd)}
    let ready=ctl.join(format!("ready-{id}"));let done=ctl.join(format!("done-{id}"));let release=ctl.join(format!("finish-{id}"));
    let deny_input=ctl.join(format!("denied-input-{id}"));
    thread::spawn(move||{let mut b=[0u8;1];if matches!(io::stdin().read(&mut b),Ok(1)){let _=marker(&deny_input,b"pty-input");std::process::exit(91)}});
    let label=resume.unwrap();marker(&ready,label.file_name().unwrap().to_string_lossy().as_bytes())?;let end=Instant::now()+Duration::from_secs(110);
    while Instant::now()<end{if release.exists(){if fs::read(&release)?!=b"ok"{fail(Denial::FinishSignal)}marker(&done,b"ok")?;return Ok(())}thread::sleep(Duration::from_millis(45))}
    fail(Denial::PtyTimeout)
}
