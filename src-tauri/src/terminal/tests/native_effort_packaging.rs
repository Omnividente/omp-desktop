//! Proof-only ignored test: real product bridge and terminal scopes, owned PTY.
use super::super::{effort_bridge::{Change, EffortBridge, EffortTarget, RuntimeEffort}, lock_processes, session_effort_blocking, SessionControl, SessionEffortQuery, TerminalState};
use super::terminal_process;
use portable_pty::{native_pty_system, Child, CommandBuilder, PtySize};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}, sync::{Arc, OnceLock, atomic::{AtomicUsize, Ordering}, mpsc}, thread, time::{Duration, Instant}};

type R<T> = Result<T, &'static str>;
static DEADLINE:OnceLock<Instant>=OnceLock::new();
fn bound(secs:u64)->Instant { (Instant::now()+Duration::from_secs(secs)).min(*DEADLINE.get().expect("witness deadline")) }
const TAB:&str="native-owned";const SCOPE:u64=7;const SELECTOR:u64=11;
const PROVIDER:&str="fixture-local";const FIRST:&str="gpt-5.3-codex";const SECOND:&str="fixture-second";
#[derive(Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct Fixture {root:PathBuf,cli:PathBuf,workspace:PathBuf,home:PathBuf,control:PathBuf,sessions:PathBuf,file:String,sibling:String,observer:PathBuf,id:String,version:String,expected_model:bool}
struct OwnedChild {child:Box<dyn Child+Send+Sync>,reaped:bool}
impl OwnedChild {
    fn alive(&mut self)->R<()> {need(self.child.try_wait().map_err(|_|"child-wait")?.is_none(),"child-exited")}
    fn finish(&mut self)->R<()> {let end=bound(12);loop{if let Some(s)=self.child.try_wait().map_err(|_|"child-wait")?{self.reaped=true;return need(s.success(),"child-status")}need(Instant::now()<end,"child-exit-timeout")?;thread::sleep(Duration::from_millis(25));}}
}
impl Drop for OwnedChild {fn drop(&mut self){if !self.reaped{let _=self.child.kill();let _=self.child.wait();}}}
fn need(x:bool,c:&'static str)->R<()> {if x{Ok(())}else{Err(c)}}
fn save(f:&Fixture,out:&Value)->R<()> {let dest=f.control.join("rust-result.json");let tmp=f.control.join("rust-result.new");fs::write(&tmp,serde_json::to_vec(out).map_err(|_|"receipt-encode")?).map_err(|_|"receipt-write")?;if dest.exists(){fs::remove_file(&dest).map_err(|_|"receipt-replace")?;}fs::rename(tmp,dest).map_err(|_|"receipt-rename")}
fn stage(f:&Fixture,out:&mut Value,name:&'static str)->R<()> {out["stage"]=json!(name);save(f,out)}
fn records(f:&Fixture)->R<Vec<Value>> {
    let t=match fs::read_to_string(f.control.join("observations.jsonl")){Ok(v)=>v,Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return Ok(vec![]),Err(_)=>return Err("observer-read")};need(t.len()<128*1024,"observer-cap")?;
    let mut rows=Vec::new();let mut pid=None;let mut lines=t.split('\n').collect::<Vec<_>>();lines.pop();
    for (i,l) in lines.into_iter().enumerate(){let r:Value=serde_json::from_str(l).map_err(|_|"observer-json")?;let p=r["pid"].as_u64().and_then(|v|u32::try_from(v).ok()).filter(|v|*v>0).ok_or("observer-pid")?;
        need(r["seq"].as_u64()==Some(i as u64+1)&&pid.is_none_or(|old|old==p),"observer-sequence-owner")?;
        if r["type"]=="error"{return Err(match r["code"].as_str(){Some("canonical-import")=>"host-import",Some("fallback-policy")=>"host-policy",Some("startup-identity")=>"host-identity",Some("owner-or-model")=>"observer-model",Some("unexpected-input")=>"unexpected-input",Some("unexpected-work")=>"unexpected-work",Some("shutdown-receipt")=>"shutdown-receipt",_=>"observer-error"})}pid=Some(p);rows.push(r);
    }need(rows.len()<80,"observer-row-cap")?;Ok(rows)
}
fn wait_row(f:&Fixture,ch:&mut OwnedChild,typ:&str,n:u64,code:&'static str,pred:impl Fn(&Value)->bool)->R<Value>{let end=bound(20);loop{let r=records(f)?;if let Some(v)=r.iter().rev().find(|r|r["type"]==typ&&r["n"]==n&&pred(r)){return Ok(v.clone())}ch.alive()?;need(Instant::now()<end,code)?;thread::sleep(Duration::from_millis(35));}}
fn q(scope:u64,generation:u64)->SessionEffortQuery{SessionEffortQuery{terminal_id:TAB.into(),expected_scope:scope,expected_generation:generation}}
fn request(st:&TerminalState,scope:u64,generation:u64,t:Option<EffortTarget>)->R<Option<RuntimeEffort>>{session_effort_blocking(st,q(scope,generation),t).map_err(|_|"rust-request").map(|r|r.map(|v|v.runtime))}
fn wait_state(f:&Fixture,ch:&mut OwnedChild,st:&TerminalState,code:&'static str,pred:impl Fn(&RuntimeEffort)->bool)->R<RuntimeEffort>{let end=bound(25);loop{ch.alive()?;records(f)?;if let Some(s)=request(st,SCOPE,SELECTOR,None)?{need(s.session_id==f.id&&super::super::effort_bridge::verified_path_matches(Some(&f.file),s.session_path.as_deref())&&s.provider==PROVIDER,"binding")?;if pred(&s){return Ok(s)}}need(Instant::now()<end,code)?;thread::sleep(Duration::from_millis(40));}}
fn target(s:&RuntimeEffort,change:Change)->EffortTarget{EffortTarget{runtime_generation:s.runtime_generation,session_id:s.session_id.clone(),session_path:s.session_path.clone(),provider:s.provider.clone(),model_id:s.model_id.clone(),change}}
fn effort(s:&RuntimeEffort,level:&str)->EffortTarget{target(s,Change::Effort{level:level.into()})}
fn model(s:&RuntimeEffort,id:&str)->EffortTarget{target(s,Change::Model{next_provider:PROVIDER.into(),next_model_id:id.into()})}
fn set(st:&TerminalState,t:EffortTarget)->R<Option<RuntimeEffort>>{request(st,SCOPE,SELECTOR,Some(t))}
fn stamp(b:&EffortBridge)->R<(u64,u32)>{b.native_packaging_stamp().1.ok_or("transport-stamp")}
fn pick(st:&TerminalState,s:&RuntimeEffort,level:&str)->R<RuntimeEffort>{let r=set(st,effort(s,level))?.ok_or("effort-refused")?;need(r.model_id==s.model_id&&r.runtime_generation==s.runtime_generation&&r.configured_level.as_deref()==Some(level)&&r.effective_level.as_deref()==Some(level),"effort-receipt")?;Ok(r)}
fn marker(f:&Fixture,pid:u32,name:&str,action:&str)->R<()> {let dest=f.control.join(name);need(!dest.exists(),"marker-exists")?;let tmp=f.control.join(format!("{name}.new"));let mut h=fs::OpenOptions::new().create_new(true).write(true).open(&tmp).map_err(|_|"marker-create")?;h.write_all(&serde_json::to_vec(&json!({"pid":pid,"id":f.id,"action":action})).map_err(|_|"marker-encode")?).map_err(|_|"marker-write")?;drop(h);fs::rename(tmp,dest).map_err(|_|"marker-rename")}
fn journal(f:&Fixture)->R<Vec<Value>> {let t=fs::read_to_string(&f.file).map_err(|_|"journal-read")?;need(t.len()<256*1024&&t.ends_with('\n'),"journal-cap")?;t.lines().filter(|l|!l.is_empty()).map(|l|serde_json::from_str(l).map_err(|_|"journal-json")).collect()}
fn typed(rows:&[Value],kind:&str)->Vec<Value>{rows.iter().filter(|r|r["type"]==kind).cloned().collect()}
fn xs<'a>(v:&'a Value,k:&str)->R<&'a Vec<Value>>{v[k].as_array().ok_or("observer-shape")}
fn matching(r:&Value,id:&str,level:&str)->bool{r["model"]==format!("{PROVIDER}/{id}")&&r["configured"]==level&&r["effective"]==level&&r["draft"]=="empty"}
fn type_bytes(w:&mut dyn Write,b:&[u8])->R<()> {w.write_all(b).and_then(|_|w.flush()).map_err(|_|"pty-write")}
fn run(f:&Fixture,out:&mut Value)->R<()> {
    let modern=f.version=="19.8.15";need(modern||f.version=="19.8.14","version")?;
    need(f.root.is_dir()&&f.control.starts_with(&f.root)&&f.home.starts_with(&f.root)&&f.workspace.starts_with(&f.root)&&f.sessions.starts_with(&f.home)&&Path::new(&f.file).starts_with(&f.sessions)&&Path::new(&f.sibling).starts_with(&f.sessions)&&f.file!=f.sibling&&f.observer.starts_with(&f.root),"fixture-scope")?;
    need(std::env::var_os("PI_CODING_AGENT_DIR").is_some_and(|x|PathBuf::from(x)==f.home.join(".omp").join("agent")),"fixture-env")?;
    let seed=journal(f)?;let sibling=fs::read(&f.sibling).map_err(|_|"sibling-read")?;stage(f,out,"rust-bootstrap")?;
    let mut cmd=CommandBuilder::new(&f.cli);cmd.cwd(&f.workspace);cmd.env_clear();
    for(k,v)in std::env::vars_os(){let key=k.to_string_lossy();if !key.starts_with("OMP_NATIVE_WITNESS_")&&!key.starts_with("GITHUB_")&&!key.starts_with("RUNNER_"){cmd.env(k,v);}}
    cmd.args(["--offline","--no-extensions","--no-skills","--no-rules","--no-lsp","--no-title","--session-dir"]);cmd.arg(f.sessions.as_os_str());cmd.arg("--session");cmd.arg(&f.file);
    // Actual production bootstrap with exact hardened embedded code files.
    #[allow(unused_mut)] let mut bridge=EffortBridge::create(&mut cmd).map_err(|_|"bridge-create")?;let private=bridge.native_packaging_stamp().0;
    need(private.starts_with(f.root.join("tmp")),"private-root")?;
    need(fs::read(private.join("session-effort.ts")).map_err(|_|"registrar-read")?.as_slice()==&include_bytes!("../../../resources/session-effort.ts")[..]&&fs::read(private.join("session-effort-core.mjs")).map_err(|_|"core-read")?.as_slice()==&include_bytes!("../../../resources/session-effort-core.mjs")[..],"packaged-bytes")?;
    cmd.arg("--extension");cmd.arg(&f.observer);let mut p=terminal_process(Some(f.file.clone()),None);p.cwd=f.workspace.to_string_lossy().into_owned();p.tool_approval_scope=SCOPE;p.selector_generation=SELECTOR;
    let pair=native_pty_system().openpty(PtySize{rows:36,cols:120,pixel_width:0,pixel_height:0}).map_err(|_|"pty-open")?;let mut reader=pair.master.try_clone_reader().map_err(|_|"pty-reader")?;let mut writer=pair.master.take_writer().map_err(|_|"pty-writer")?;
    let mut ch=OwnedChild{child:pair.slave.spawn_command(cmd).map_err(|_|"pty-spawn")?,reaped:false};drop(pair.slave);let root_pid=ch.child.process_id().ok_or("pty-pid")?;
    #[cfg(windows)] {p._containment.assign(ch.child.as_raw_handle().ok_or("job-handle")?).map_err(|_|"job-assign")?;need(bridge.bind_windows_owner(root_pid,&p._containment),"peer-authority")?;}
    let bridge=Arc::new(bridge);p.process_id=Some(root_pid);p.control=SessionControl::Direct(bridge.clone());let st=TerminalState::default();lock_processes(&st).insert(TAB.into(),p);
    let count=Arc::new(AtomicUsize::new(0));let bytes=count.clone();let(tx,rx)=mpsc::sync_channel(1);let drain=thread::spawn(move||{let mut b=[0u8;8192];loop{match reader.read(&mut b){Ok(0)|Err(_)=>break,Ok(n)=>{if bytes.fetch_add(n,Ordering::Relaxed)+n>16*1024*1024{let _=tx.send(false);return;}}}}let _=tx.send(true);});
    let mut inputs=0u32;stage(f,out,"initial-authenticated-state")?;
    let start=wait_row(f,&mut ch,"start",1,"host-start",|r|r["namespace"]==true&&r["owner"]==true&&(!modern||r["policy"]==true))?;
    let initial=wait_state(f,&mut ch,&st,"initial-state",|s|s.model_id==FIRST&&s.can_set&&s.can_set_model==f.expected_model&&!s.clear_pending&&s.configured_level.as_deref()==Some("high"))?;
    let initial_ob=wait_row(f,&mut ch,"state",1,"initial-observer",|r|matching(r,FIRST,"high")&&r["grantErased"]==true&&r["messageCount"]==2)?;
    let(seq,peer)=stamp(&bridge)?;need(start["pid"].as_u64()==Some(peer.into())&&initial_ob["pid"].as_u64()==Some(peer.into())&&seq>0,"observer-peer")?;
    let depth=if root_pid==peer{1}else{2};need(!cfg!(target_os="linux")||depth==1,"peer-depth")?;
    out["peerDepth"]=json!(depth);out["checks"]["packagedResourcesAndOriginalPeer"]=json!(true);out["checks"]["canonicalHost"]=json!(true);out["genInitial"]=json!(initial.runtime_generation);
    need(request(&st,SCOPE+1,SELECTOR,Some(effort(&initial,"low")))?.is_none()&&request(&st,SCOPE,SELECTOR+1,Some(effort(&initial,"low")))?.is_none(),"scope-refusal")?;
    let mut wrong=effort(&initial,"low");wrong.session_path=Some(f.sibling.clone());let mut wrong_id=effort(&initial,"low");wrong_id.session_id="wrong-synthetic-session".into();let mut wrong_provider=effort(&initial,"low");wrong_provider.provider="wrong-synthetic-provider".into();need(set(&st,wrong)?.is_none()&&set(&st,wrong_id)?.is_none()&&set(&st,wrong_provider)?.is_none()&&stamp(&bridge)?==(seq,peer),"wrong-binding-frame")?;out["checks"]["wrongScopeAndPathNoFrame"]=json!(true);
    stage(f,out,"live-model-effort")?;let mut selected=initial.clone();let chosen=if f.expected_model{
        selected=set(&st,model(&initial,SECOND))?.ok_or("model-refused")?;need(selected.model_id==SECOND&&selected.provider==PROVIDER&&selected.runtime_generation==initial.runtime_generation ,"model-receipt")?;
        let before=stamp(&bridge)?;need(set(&st,effort(&initial,"low"))?.is_none()&&stamp(&bridge)?==before,"old-model-frame")?;SECOND
    }else{let before=stamp(&bridge)?;need(set(&st,model(&initial,SECOND))?.is_none()&&stamp(&bridge)?==before,"disabled-model-frame")?;FIRST};
    out["checks"]["modelContract"]=json!(true);out["modelApplied"]=json!(f.expected_model);
    let stable=wait_state(f,&mut ch,&st,"model-settled",|r|r.runtime_generation==selected.runtime_generation&&r.model_id==chosen&&r.can_set&&r.can_set_model==f.expected_model&&r.configured_level.as_deref()==Some("high"))?;
    let a=xs(&initial_ob,"models")?;
    // Native model publication can precede its durable journal append. Do
    // not select an earlier B/high observer row with the old A-only journal.
    let model_journal=|r:&Value|r["models"].as_array().is_some_and(|b|b.starts_with(a)&&b.len()==a.len()+(if f.expected_model{1}else{0})&&(!f.expected_model||b.last().is_some_and(|r|r["model"]==format!("{PROVIDER}/{SECOND}")&&r["role"]=="temporary"&&(r["fallback"]==false||!modern&&r["fallback"].is_null()))));
    let model_ob=wait_row(f,&mut ch,"state",1,"model-observer",|r|matching(r,chosen,"high")&&model_journal(r))?;
    let b=xs(&model_ob,"models")?;need(model_journal(&model_ob),"model-journal")?;
    let medium=pick(&st,&stable,"medium")?;let medium_ob=wait_row(f,&mut ch,"state",1,"medium-observer",|r|matching(r,chosen,"medium"))?;
    let before_effort=xs(&model_ob,"effort")?;let after_effort=xs(&medium_ob,"effort")?;
    need(medium_ob["models"]==model_ob["models"]&&medium_ob["messages"]==initial_ob["messages"]&&after_effort.starts_with(before_effort)&&after_effort.len()==before_effort.len()+1&&after_effort.last().is_some_and(|r|r["level"]=="medium"&&r["configured"]=="medium"),"effort-journal")?;out["checks"]["liveEffort"]=json!(true);out["modelRowsBefore"]=json!(a.len());out["modelRowsAfter"]=json!(b.len());out["effortRowsBefore"]=json!(before_effort.len());out["effortRowsAfter"]=json!(after_effort.len());out["modelTemporary"]=json!(f.expected_model&&b.last().is_some_and(|r|r["role"]=="temporary"));out["modelNonFallback"]=json!(f.expected_model&&b.last().is_some_and(|r|r["fallback"]==false));
    let mut final_ob=medium_ob.clone();let mut final_state=medium.clone();
    if modern {
        stage(f,out,"retained-clear-reload")?;type_bytes(writer.as_mut(),b"/clear")?;inputs+=1;wait_row(f,&mut ch,"state",1,"clear-draft",|r|r["draft"]=="clear")?;type_bytes(writer.as_mut(),b"\r")?;inputs+=1;wait_row(f,&mut ch,"clear-consumed",1,"clear-consumed",|_|true)?;
        let pending=wait_state(f,&mut ch,&st,"clear-fence",|s|s.clear_pending&&s.can_set&&!s.can_set_model&&s.runtime_generation>medium.runtime_generation)?;let before=stamp(&bridge)?;need(before.1==peer,"reload-peer")?;
        type_bytes(writer.as_mut(),b"/reload")?;inputs+=1;wait_row(f,&mut ch,"state",1,"reload-draft",|r|r["draft"]=="reload")?;type_bytes(writer.as_mut(),b"\r")?;inputs+=1;wait_row(f,&mut ch,"reload-suspend",1,"reload-suspend",|_|true)?;
        let reload=wait_row(f,&mut ch,"state",2,"reload-ready",|r|matching(r,chosen,"medium")&&r["grantErased"]==true&&r["policy"]==true)?;
        need(reload["pid"].as_u64()==Some(peer.into())&&reload["models"]==medium_ob["models"]&&reload["effort"]==medium_ob["effort"]&&reload["messages"]==medium_ob["messages"],"reload-journal")?;
        // Rust still owns the genuine pre-reload receipt; it sends one stale
        // frame before any fresh GET, which the actual JS epoch must refuse.
        need(stamp(&bridge)?==before&&set(&st,effort(&pending,"high"))?.is_none()&&stamp(&bridge)?==(before.0+1,peer),"stale-reload-wire")?;
        let fresh=wait_state(f,&mut ch,&st,"fresh-reload",|s|s.clear_pending&&s.can_set&&!s.can_set_model&&s.runtime_generation>pending.runtime_generation&&s.model_id==chosen)?;let now=stamp(&bridge)?;need(now.1==peer&&now.0>before.0+1,"original-socket")?;
        need(set(&st,model(&fresh,FIRST))?.is_none()&&stamp(&bridge)?==now,"pending-model-frame")?;
        final_state=pick(&st,&fresh,"low")?;final_ob=wait_row(f,&mut ch,"state",2,"low-observer",|r|matching(r,chosen,"low"))?;
        let older=xs(&medium_ob,"effort")?;let newer=xs(&final_ob,"effort")?;need(newer.starts_with(older)&&newer.len()==older.len()+1&&final_ob["models"]==medium_ob["models"]&&final_ob["messages"]==medium_ob["messages"],"post-reload-journal")?;
        out["effortRowsFinal"]=json!(newer.len());out["genPending"]=json!(pending.runtime_generation);out["genReloaded"]=json!(fresh.runtime_generation);out["wireBeforeReload"]=json!(before.0);out["wireStaleRefusal"]=json!(before.0+1);out["wireAfterReload"]=json!(stamp(&bridge)?.0);
        for k in ["actualReloadOriginalWire","retainedPendingClear","staleReceiptSentAndRefused","freshEffortAfterReload"]{out["checks"][k]=json!(true)}
    }
    stage(f,out,"true-shutdown")?;marker(f,peer,"stop.json","stop")?;let reg=if modern{2}else{1};wait_row(f,&mut ch,"shutdown-enter",reg,"shutdown-enter",|_|true)?;ch.alive()?;
    need(bridge.request(root_pid,None,Some(&f.file)).is_err()&&bridge.native_packaging_stamp().1.is_none()&&bridge.request(root_pid,Some(&effort(&final_state,"high")),Some(&f.file)).is_err(),"true-channel-close")?;
    ch.alive()?;marker(f,peer,"finish.json","finish")?;wait_row(f,&mut ch,"shutdown-complete",reg,"shutdown-complete",|_|true)?;ch.finish()?;drop(writer);drop(pair.master);need(rx.recv_timeout(Duration::from_secs(8)).unwrap_or(false),"pty-drain")?;drain.join().map_err(|_|"pty-drain")?;let n=count.load(Ordering::Relaxed);need(n>0&&n<=16*1024*1024,"pty-bytes")?;
    let disk=journal(f)?;let models:Vec<_>=typed(&disk,"model_change").iter().map(|r|json!({"id":r["id"],"model":r["model"],"role":r["role"],"fallback":r["resolvedModelIsFallback"]})).collect();let levels:Vec<_>=typed(&disk,"thinking_level_change").iter().map(|r|json!({"id":r["id"],"level":r["thinkingLevel"],"configured":r["configured"]})).collect();
    need(&models==xs(&final_ob,"models")?&&&levels==xs(&final_ob,"effort")?&&typed(&seed,"message")==typed(&disk,"message")&&typed(&disk,"session").len()==1&&typed(&disk,"reset_boundary").is_empty()&&fs::read(&f.sibling).map_err(|_|"sibling-read")?==sibling,"persisted-scope")?;
    for k in ["trueSocketShutdownBeforeExit","persistedSelectorsAndMessages","siblingUnchanged"]{out["checks"][k]=json!(true)}out["inputWrites"]=json!(inputs);out["ptyBytes"]=json!(n);
    drop(st);drop(bridge);need(!private.exists(),"private-cleanup")?;out["checks"]["privateResourcesRemoved"]=json!(true);Ok(())
}
#[test]
#[ignore="one hosted synthetic native packaged-stock proof only"]
fn native_packaged_stock_ipc(){
    assert_eq!(std::env::var("GITHUB_ACTIONS").ok().as_deref(),Some("true"));assert_eq!(std::env::var("RUNNER_ENVIRONMENT").ok().as_deref(),Some("github-hosted"));
    let path=PathBuf::from(std::env::var_os("OMP_NATIVE_WITNESS_FIXTURE").expect("fixture missing"));let f:Fixture=serde_json::from_slice(&fs::read(&path).expect("fixture read")).expect("fixture shape");assert!(path.starts_with(&f.root)&&f.root.starts_with(PathBuf::from(std::env::var_os("RUNNER_TEMP").expect("host temp"))));
    DEADLINE.set(Instant::now()+Duration::from_secs(135)).expect("single witness");
    let mut out=json!({"version":f.version,"status":"running","stage":"verify","checks":{}});let r=run(&f,&mut out);out["status"]=json!(if r.is_ok(){"passed"}else{"failed"});out["failure"]=json!(r.err());save(&f,&out).expect("receipt write");assert_eq!(out["status"],"passed","native proof failed: {}",out["failure"]);
}
