// Offline simulator for the disposable native proof. Does not read credentials or call another program.
use std::{env,fs::{self,OpenOptions},io::{self,Read,Write,IsTerminal},path::{Path,PathBuf},thread,time::{Duration,Instant}};
fn marker(p:&Path,txt:&[u8])->io::Result<()> {
    // Publish receiver responses symmetrically: the driver must never see a
    // partial truthy grid/ready/denial file. Same owned directory, never replace.
    let name=p.file_name().and_then(|n|n.to_str()).ok_or(io::ErrorKind::InvalidInput)?;
    let tmp=p.with_file_name(format!(".pending-response-{name}"));
    let mut f=OpenOptions::new().create_new(true).write(true).open(&tmp)?;
    let result=(||{f.write_all(txt)?;f.flush()?;drop(f);fs::hard_link(&tmp,p)})();
    let cleanup=fs::remove_file(&tmp);
    result.and(cleanup)
}
#[derive(Clone,Copy)]
enum Denial{UnknownMetadata,ConfigPath,ConfigTextEnv,UnpackTarget,PtyEnv,PtyArgs,PtyTarget,PtyCwd,PtyTimeout,RawMode,ControlStage,Input}
impl Denial{fn label(self)->&'static str{match self{
    Self::UnknownMetadata=>"unknown-metadata",Self::ConfigPath=>"config-path",Self::ConfigTextEnv=>"config-text-env",Self::UnpackTarget=>"unpack-target",
    Self::PtyEnv=>"pty-env",Self::PtyArgs=>"pty-args",Self::PtyTarget=>"pty-target",Self::PtyCwd=>"pty-cwd",Self::PtyTimeout=>"pty-timeout",Self::RawMode=>"raw-mode",Self::ControlStage=>"control-stage",Self::Input=>"pty-input"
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
// Deliberate raw mode: a canonical readline would hide leaked Tab/ESC until Enter.
#[cfg(target_os="linux")]
fn raw_mode()->bool {
    std::process::Command::new("/usr/bin/stty").args(["raw","-echo","min","1","time","0"])
        .stdin(std::process::Stdio::inherit()).stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null()).status().is_ok_and(|s|s.success())
}
#[cfg(windows)]
mod win{
    use std::ffi::c_void;
    type Handle=*mut c_void;
    #[link(name="kernel32")]
    unsafe extern "system"{
        fn GetStdHandle(which:u32)->Handle;
        fn GetConsoleMode(h:Handle,m:*mut u32)->i32;
        fn SetConsoleMode(h:Handle,m:u32)->i32;
    }
    pub(super) fn raw_mode()->bool{unsafe{
        let input=GetStdHandle((-10i32) as u32);let output=GetStdHandle((-11i32) as u32);
        let(mut i,mut o)=(0u32,0u32);
        if GetConsoleMode(input,&mut i)==0||GetConsoleMode(output,&mut o)==0{return false}
        // No processed/line/echo/window/mouse/quick-edit input; VT input with extended flags.
        let im=(i & !(0x1|0x2|0x4|0x8|0x10|0x40))|0x80|0x200;
        let om=o|0x1|0x2|0x4;
        if SetConsoleMode(input,im)==0||SetConsoleMode(output,om)==0{return false}
        GetConsoleMode(input,&mut i)!=0&&GetConsoleMode(output,&mut o)!=0&&i&(0x1|0x2|0x4)==0&&i&0x200!=0&&o&0x4!=0
    }}
}
#[cfg(windows)] use win::raw_mode;
fn take_marker(path:&Path)->Result<(),&'static str>{
    let meta=fs::symlink_metadata(path).map_err(|e|if e.kind()==io::ErrorKind::NotFound{"missing"}else{"metadata"})?;
    if !meta.is_file()||meta.file_type().is_symlink(){return Err("nonregular")}
    #[cfg(windows)] { use std::os::windows::fs::MetadataExt;if meta.file_attributes()&0x400!=0{return Err("reparse")} }
    match meta.len(){0=>return Err("size-zero"),1=>return Err("size-one"),2=>{},_=>return Err("size-over")}
    // At most three bytes, exact two-byte marker, no raw contents in diagnostic.
    let mut value=Vec::new();fs::File::open(path).map_err(|_|"read")?.take(3).read_to_end(&mut value).map_err(|_|"read")?;
    if value!=b"ok"{return Err("bytes")}
    fs::remove_file(path).map_err(|_|"remove")
}
fn deny_marker(ctl:&Path,pid:u32,reason:Denial,stage:&str,problem:&str)->!{
    // Stage and problem originate only in fixed local enums above and below.
    let _=marker(&ctl.join(format!("denied-{pid}")),format!("{}:{stage}:{problem}",reason.label()).as_bytes());std::process::exit(90)
}
fn main()->io::Result<()> {
    let root=PathBuf::from(env::var_os("NATIVE_FIXTURE").ok_or(io::ErrorKind::PermissionDenied)?);
    let ctl=root.join("control");let pid=std::process::id();
    let fail=|reason| -> ! {deny(&ctl,pid,reason)};
    let args:Vec<String>=env::args().skip(1).collect();let av:Vec<&str>=args.iter().map(String::as_str).collect();
    let Some(id)=env::var("TERM_SESSION_ID").ok() else {
        let (kind,out)=match av.as_slice() {
            ["--version"]|["-v"]=>("version","omp/19.8.13".to_owned()),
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
            ["update","--check"]=>("update","Already up to date (19.8.13)".to_owned()),
            _=>fail(Denial::UnknownMetadata),
        };
        OpenOptions::new().create(true).append(true).open(ctl.join("metadata"))?.write_all(format!("{kind}\n").as_bytes())?;
        println!("{out}");return Ok(())
    };
    if env::var("TERM_PROGRAM").as_deref()!=Ok("OMP Desktop") || !id.starts_with("terminal-") || !id[9..].bytes().all(|c|c.is_ascii_digit()||c==b'-') || !io::stdin().is_terminal() || !io::stdout().is_terminal() || !io::stderr().is_terminal(){fail(Denial::PtyEnv)}
    let mut cwd=None;let mut resume=None;let mut it=args.chunks_exact(2);
    for pair in &mut it {
        match pair[0].as_str(){
            "--cwd" if cwd.is_none()=>{cwd=Some(PathBuf::from(&pair[1]).canonicalize().unwrap_or_else(|_|fail(Denial::PtyCwd)))},
            "--resume" if resume.is_none()=>{resume=Some(PathBuf::from(&pair[1]).canonicalize().unwrap_or_else(|_|fail(Denial::PtyTarget)))},
            _=>fail(Denial::PtyArgs),
        }
    }
    if !it.remainder().is_empty()||cwd.is_none()||resume.is_none(){fail(Denial::PtyArgs)}
    let cwd=cwd.unwrap();let resume=resume.unwrap();
    let expected=match resume.file_name().and_then(|v|v.to_str()){
        Some("a1.jsonl")=>root.join("workspace"),
        Some("b1.jsonl")=>root.join("workbench"),
        _=>fail(Denial::PtyTarget),
    };
    let name=resume.file_name().unwrap();
    if root.join("sessions").join(name).canonicalize().ok().as_ref()!=Some(&resume){fail(Denial::PtyTarget)}
    if expected.canonicalize().ok().as_ref()!=Some(&cwd)||env::current_dir()?.canonicalize()?!=cwd{fail(Denial::PtyCwd)}
    if !raw_mode(){fail(Denial::RawMode)}
    let ready=ctl.join(format!("ready-{id}"));let done=ctl.join(format!("done-{id}"));
    marker(&ready,format!("{}\n{pid}\n",name.to_string_lossy()).as_bytes())?;
    let ctl_input=ctl.clone();let id_input=id.clone();
    thread::spawn(move||{
        let mut input=io::stdin().lock();let mut b=[0u8;1];let mut stage=0;
        loop {
            match input.read(&mut b){
                Ok(1)=>{
                    let name=if stage==0&&b[0]==b'z'{"z"}else if stage==1&&matches!(b[0],b'\r'|b'\n'){"enter"}else{deny(&ctl_input,pid,Denial::Input)};
                    if let Err(problem)=take_marker(&ctl_input.join(format!("calibrate-{name}-{id_input}"))){deny_marker(&ctl_input,pid,Denial::Input,if name=="z"{"calibrate-z"}else{"calibrate-enter"},problem)}
                    if marker(&ctl_input.join(format!("calibrated-{name}-{id_input}")),b"1").is_err(){deny(&ctl_input,pid,Denial::Input)}
                    stage+=1;
                },
                Ok(0)=>deny(&ctl_input,pid,Denial::Input),
                Err(e) if e.kind()==io::ErrorKind::Interrupted=>continue,
                _=>deny(&ctl_input,pid,Denial::Input)
            }
        }
    });
    let end=Instant::now()+Duration::from_secs(420);
    let signal=ctl.join(format!("finish-{id}"));
    while !signal.exists(){
        if Instant::now()>=end{fail(Denial::PtyTimeout)}thread::sleep(Duration::from_millis(35));
    }
    if let Err(problem)=take_marker(&signal){deny_marker(&ctl,pid,Denial::ControlStage,"finish",problem)}
    // Both permitted calibration bytes must arrive before finishing. This is
    // an actual raw PTY receiver; no command interpreter, provider or shell.
    for stage in ["z","enter"]{
        if fs::read(ctl.join(format!("calibrated-{stage}-{id}"))).ok().as_deref()!=Some(b"1"){fail(Denial::Input)}
    }
    thread::sleep(Duration::from_millis(500));marker(&done,b"ok")?;Ok(())
}
