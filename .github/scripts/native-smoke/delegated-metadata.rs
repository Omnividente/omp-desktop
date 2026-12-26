// Strict synthetic offline metadata only. Every terminal or unknown call is denied.
use std::{env,fs::{self,OpenOptions},io::{self,Write},path::{Path,PathBuf}};
fn marker(p:&Path,txt:&[u8])->io::Result<()> {let mut f=OpenOptions::new().create_new(true).write(true).open(p)?;f.write_all(txt)}
#[derive(Clone,Copy)] enum Denial{UnknownMetadata,ConfigPath,ConfigTextEnv,UnpackTarget,PtyForbidden}
impl Denial{fn label(self)->&'static str{match self{Self::UnknownMetadata=>"unknown-metadata",Self::ConfigPath=>"config-path",Self::ConfigTextEnv=>"config-text-env",Self::UnpackTarget=>"unpack-target",Self::PtyForbidden=>"pty-forbidden"}}}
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
    if !owned_child(&root,&ctl){return Err(io::ErrorKind::PermissionDenied.into())}
    let fail=|reason| -> ! {deny(&ctl,pid,reason)};
    if env::var_os("TERM_SESSION_ID").is_some(){fail(Denial::PtyForbidden)}
    let args:Vec<String>=env::args().skip(1).collect();let av:Vec<&str>=args.iter().map(String::as_str).collect();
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

}
