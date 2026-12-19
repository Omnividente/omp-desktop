use std::{env,fs::{self,OpenOptions},io::{self,IsTerminal,Read,Write},path::{Path,PathBuf},process,thread,time::{Duration,Instant},sync::mpsc};
fn put(p:&Path,b:&[u8]) { let t=p.with_extension("part"); let mut f=OpenOptions::new().create_new(true).write(true).open(&t).unwrap(); f.write_all(b).unwrap(); drop(f); assert!(!p.exists()); fs::rename(t,p).unwrap(); }
#[cfg(unix)] fn console()->String {
    assert!(std::process::Command::new("/usr/bin/stty").args(["raw","-echo"]).status().unwrap().success());
    let t=fs::read_link("/proc/self/fd/0").unwrap(); let n=t.strip_prefix("/dev/pts").unwrap().to_str().unwrap(); assert!(!n.is_empty()&&n.bytes().all(|v|v.is_ascii_digit())); format!("pts-{n}")
}
#[cfg(windows)] fn console()->String {
    use std::ffi::c_void;
    #[link(name="kernel32")] extern "system" {fn GetStdHandle(n:u32)->*mut c_void;fn GetConsoleMode(h:*mut c_void,m:*mut u32)->i32;fn SetConsoleMode(h:*mut c_void,m:u32)->i32;}
    for i in [-10i32,-11,-12] { unsafe {let h=GetStdHandle(i as u32); let mut m=0;assert_ne!(GetConsoleMode(h,&mut m),0);if i == -10 {assert_ne!(SetConsoleMode(h,(m & !7)|0x200),0);} } }
    format!("apple-{}",env::var("TERM_SESSION_ID").unwrap())
}
fn main(){ if run().is_err(){process::exit(31)} }
fn run()->io::Result<()> {
    std::panic::set_hook(Box::new(|_|eprintln!("fixture-554-guard")));
    let root=PathBuf::from(env::var_os("OMP554_ROOT").unwrap()); let temp=PathBuf::from(env::var_os("OMP554_TEMP").unwrap()); assert_eq!(root.parent(),Some(temp.as_path()));
    let args:Vec<String>=env::args().skip(1).collect(); let a:Vec<&str>=args.iter().map(String::as_str).collect();
    let id=match env::var("TERM_SESSION_ID"){Ok(v)=>v,Err(_)=>{
        match &a[..]{["--version"]|["-v"]=>println!("omp/19.8.3"),["config","list","--json"]=>println!("{{\"modelRoles\":{{\"value\":{{\"default\":\"fixture-a/model-a\"}}}},\"defaultThinkingLevel\":{{\"value\":\"auto\"}}}}"),["config","list"]|["update","--check"]=>(),["models", ..] if a.len()<=5&&a.contains(&"--json")=>println!("{{\"models\":[{{\"provider\":\"fixture-a\",\"id\":\"model-a\",\"thinking\":[\"low\",\"medium\",\"high\"]}},{{\"provider\":\"fixture-b\",\"id\":\"model-b\",\"thinking\":[\"low\",\"medium\",\"high\"]}}]}}"),_=>process::exit(32)} return Ok(())}};
    let log=root.join("receiver"); let pid=process::id(); put(&log.join(format!("attempt-{pid}")),id.as_bytes());
    assert!(id.starts_with("terminal-") && id[9..].bytes().all(|b|b.is_ascii_digit()||b==b'-')); assert_eq!(env::var("TERM_PROGRAM").unwrap(),"OMP Desktop");
    let work=root.join("workspace"); let hist=root.join("sessions").join("2026-12-17T14-00-00-000Z_faced547-5417-4a2d-a64c-1ee9284a897a.jsonl");
    assert_eq!(env::current_dir()?.canonicalize()?,work.canonicalize()?);assert_eq!(a,["--cwd",&work.to_string_lossy().replace('\\',"/"),"--resume",&hist.to_string_lossy().replace('\\',"/")]);
    assert!(io::stdin().is_terminal()&&io::stdout().is_terminal()&&io::stderr().is_terminal()); let crumb=console();
    put(&root.join("agent/terminal-sessions").join(&crumb),format!("{}\n{}\n",work.display(),hist.display()).as_bytes());
    let mut ledger=OpenOptions::new().create_new(true).write(true).open(log.join("input.bin"))?;
    let (tx,rx)=mpsc::sync_channel(64);thread::spawn(move || {let mut h=io::stdin().lock();let mut b=[0u8;1];while h.read_exact(&mut b).is_ok() {if tx.send(b[0]).is_err(){break}}});
    let mut active="fixture-b/model-b";
    put(&log.join("ready"),format!("{pid}\n{id}\n{crumb}\n{active}").as_bytes());print!("SYNTHETIC-554> ");io::stdout().flush()?;
    let model=b"\x1bpfixture-a/model-a\r"; let all=[model.as_slice(),b"\x1b[Z"].concat(); let mut bytes=Vec::new();let mut phase=0;let mut fence=0;let mut quiet=Instant::now();let started=Instant::now();
    let append=|s:&str|->io::Result<()> {let data=fs::read(log.join(s))?;assert!(data.len()<1024&&data.ends_with(b"\n"));OpenOptions::new().append(true).open(&hist)?.write_all(&data)};
    while started.elapsed()<Duration::from_secs(125){
        match rx.recv_timeout(Duration::from_millis(12)){Ok(b)=>{bytes.push(b);ledger.write_all(&[b])?;ledger.flush()?;assert!(all.starts_with(&bytes));assert!((phase==1 && bytes.len()<=model.len())||(phase==3 && bytes.len()>model.len()));quiet=Instant::now();if bytes.len()==model.len(){assert_eq!(active,"fixture-b/model-b");active="fixture-a/model-a";append("model.rows")?;phase=2;}else if bytes==all {append("medium.rows")?;phase=4;}},Err(mpsc::RecvTimeoutError::Disconnected)=>return Err(io::ErrorKind::UnexpectedEof.into()),Err(mpsc::RecvTimeoutError::Timeout)=>{}}
        if phase==0 && log.join("unbound").exists(){append("unbound.rows")?;phase=1;}
        if phase==2 && log.join("bound").exists(){assert_eq!(active,"fixture-a/model-a");append("low.rows")?;phase=3;}
        let req=format!("fence-{}",fence+1);if log.join(&req).exists(){if !log.join(format!("seen-{}",fence+1)).exists(){put(&log.join(format!("seen-{}",fence+1)),b"1");quiet=Instant::now();}if quiet.elapsed()>=Duration::from_millis(200){fence+=1;put(&log.join(format!("ack-{fence}")),format!("{phase}:{}",bytes.len()).as_bytes());}}
        if log.join("stop").exists(){assert_eq!(phase,4);assert_eq!(bytes,all);assert_eq!(fence,5);put(&log.join("done"),b"ok");return Ok(());}
    }Err(io::ErrorKind::TimedOut.into())
}
