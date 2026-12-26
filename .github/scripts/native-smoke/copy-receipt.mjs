import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {createReadStream} from "node:fs"
import {readFile,readdir,stat} from "node:fs/promises"
import {join} from "node:path"
const H="b0d7fde5db40d97a1a6e6101cbb7bf1c9c6d6b42",T="1b89b76937b3c83f4c33e261abc67fbf2cb73c56",e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
const hash=async p=>{const h=createHash("sha256");for await(const b of createReadStream(p))h.update(b);return h.digest("hex")}
const sha=b=>createHash("sha256").update(b).digest("hex")
const r=JSON.parse(await readFile(join(dir,"terminal-copy.json"),"utf8"))
assert.match(H,/^[a-f0-9]{40}$/);assert.match(T,/^[a-f0-9]{40}$/)
assert.equal(r.status,"passed");assert.equal(r.phase,"complete");assert.ok(!r.failure&&!r.cleanup&&!r.denials)
assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.run,e.GITHUB_RUN_ID);assert.equal(r.os,e.RUNNER_OS);assert.equal(r.attempt,"1")
assert.equal(r.engine,win?"WebView2":"WebKitGTK");assert.ok(typeof r.engineVersion==="string"&&r.engineVersion.length>0)
assert.equal(r.desktop,await hash(join("product","src-tauri","target","debug",win?"omp-desktop.exe":"omp-desktop")))
assert.equal(r.receiver,await hash(join(e.RUNNER_TEMP,win?"receiver.exe":"receiver")))
assert.equal(r.terminalProgram,"synthetic-offline-pty-compat-19.8.13");assert.ok(Number.isSafeInteger(r.desktopPid)&&r.desktopPid>0&&Number.isSafeInteger(r.receiverPid)&&r.receiverPid>0&&r.receiverPid!==r.desktopPid);assert.match(r.terminalId,new RegExp("^terminal-"+r.desktopPid+"-\\d+$"))
assert.deepEqual(r.stages,["fixture","startup","resume","calibrate","positive-a","stale-concealed","source-focus","recovery-b","final","complete"])
assert.deepEqual(r.calibrated,["z","enter"]);assert.deepEqual(r.verifiedInput,{calibrated:2,unexpected:0})
assert.deepEqual(r.paint.map(x=>x.stage),["alpha","hidden","again","beta"]);assert.ok(r.paint.every(x=>Number.isSafeInteger(x.cols)&&x.cols>=60&&x.cols<=240&&Number.isSafeInteger(x.rows)&&x.rows>=15&&x.rows<=100))
assert.deepEqual(r.clipboard.map(x=>x.stage),["A","B"]);assert.deepEqual(r.preactivation,["A","stale","B"].map(stage=>({stage,hoverUnchanged:true,pressedUnchanged:true})))
const bodies=["  Привет 世界 λ\n\nline two\n","new body\nстрока β\n"]
for(let i=0;i<2;i++){const a=r.clipboard[i];assert.ok(a.format==="LF"||win&&a.format==="CRLF");assert.equal(a.digest,sha(a.format==="LF"?bodies[i]:bodies[i].replaceAll("\n","\r\n")))}
function expectedTraversal(win){
 const event=(type,key,code,target,prevented=false)=>({type,key,code,target,focused:true,trusted:true,shift:true,ctrl:false,alt:false,meta:false,repeat:false,composing:false,cancelable:true,prevented})
 return win?[event("keydown","Tab","Tab","mark"),event("keyup","Tab","Tab","copy")]:[
  event("keydown","Shift","ShiftLeft","mark"),event("keydown","Unidentified","Tab","mark",true),
  event("keyup","Unidentified","Tab","copy"),event("keyup","Shift","ShiftLeft","copy")]
}
function validateKeyboardTraversal(value,win){
 const events=expectedTraversal(win)
 assert.deepEqual(value,{route:win?"webview2-native-reverse":"webkitgtk-unidentified-reverse",count:events.length,events,retained:true})
}
validateKeyboardTraversal(r.keyboardTraversal,win)
assert.equal(r.staleOutputRefused,true);assert.equal(r.sourceFocus.handoff,true);assert.ok(Number.isSafeInteger(r.sourceFocus.repeats)&&r.sourceFocus.repeats>=1&&r.sourceFocus.repeats<=100)
assert.equal(r.ordinaryProtectedPathsAbsent,true)
if(win){
 const k=r.knownFolders;assert.deepEqual(Object.keys(k).sort(),["compiler","folders","resolver"])
 for(const p of [k.compiler,k.resolver]){assert.deepEqual(Object.keys(p).sort(),["exitCode","outcome","stderrBytes","stdoutBytes"]);assert.equal(p.outcome,"exited");assert.equal(p.exitCode,0);assert.equal(p.stderrBytes,0);assert.ok(Number.isSafeInteger(p.stdoutBytes)&&p.stdoutBytes>=0&&p.stdoutBytes<=4096)};assert.ok(k.resolver.stdoutBytes>0)
 const fixture={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false},ordinary={hresult:0,pathClass:"ordinary-host",exists:true,reparse:null}
 assert.deepEqual(Object.keys(k.folders).sort(),["local","profile","roaming"])
 for(const n of ["local","profile","roaming"]){const f=k.folders[n];assert.deepEqual(Object.keys(f).sort(),["dontVerify","verified"]);assert.deepEqual(f.verified,n==="profile"&&f.verified.pathClass==="ordinary-host"?ordinary:fixture);assert.deepEqual(f.dontVerify,f.verified)}
}else assert.equal(r.knownFolders,undefined)
function validateJournalChecks(checks,win,desktopPid){
 assert.ok(Array.isArray(checks)&&checks.length===5)
 assert.deepEqual(checks.map(x=>x.stage),["prelaunch","before-append","before-exit","native-exit","final-ledger"])
 for(let i=0;i<checks.length;i++){
  const c=checks[i],j=c.journal,l=c.lease
  assert.deepEqual(Object.keys(c).sort(),["entries","journal","lease","stage"])
  assert.deepEqual(c.entries,{count:i===0?1:2,journalPresent:true,leasePresent:i!==0,extra:0})
  assert.deepEqual(Object.keys(j).sort(),["actualBytes","actualDigest","expectedBytes","expectedDigest","firstDiffOffset"])
  assert.ok(Number.isSafeInteger(j.expectedBytes)&&j.expectedBytes>0&&j.expectedBytes<=65536)
  assert.equal(j.actualBytes,j.expectedBytes);assert.match(j.expectedDigest,/^[a-f0-9]{64}$/);assert.equal(j.actualDigest,j.expectedDigest);assert.equal(j.firstDiffOffset,null)
  if(i===0){assert.equal(l,null);continue}
  assert.deepEqual(Object.keys(l).sort(),["metadataRead","ownerPid","purpose","sameFile","sessionPathMatches","size","state"])
  assert.equal(l.sameFile,i===1?null:true)
  if(i<=2){
   assert.equal(l.state,"active");assert.ok(Number.isSafeInteger(l.size)&&l.size>0&&l.size<=65536)
   if(l.metadataRead==="verified"){assert.equal(l.ownerPid,desktopPid);assert.equal(l.sessionPathMatches,true);assert.equal(l.purpose,"resume")}
   else{assert.ok(win&&["sharing-violation","lock-violation"].includes(l.metadataRead));assert.equal(l.ownerPid,null);assert.equal(l.sessionPathMatches,null);assert.equal(l.purpose,null)}
  }else assert.deepEqual(l,{state:"released",size:0,sameFile:true,metadataRead:"empty",ownerPid:null,sessionPathMatches:null,purpose:null})
 }
 assert.equal(checks[0].journal.actualDigest,checks[1].journal.actualDigest);assert.equal(checks[0].journal.actualBytes,checks[1].journal.actualBytes)
 assert.equal(checks[1].lease.size,checks[2].lease.size)
 assert.notEqual(checks[0].journal.actualDigest,checks[2].journal.actualDigest);assert.ok(checks[2].journal.actualBytes>checks[0].journal.actualBytes)
 for(const i of [3,4]){assert.equal(checks[i].journal.actualDigest,checks[2].journal.actualDigest);assert.equal(checks[i].journal.actualBytes,checks[2].journal.actualBytes)}
}
assert.equal(r.journalFailure,undefined);validateJournalChecks(r.journalChecks,win,r.desktopPid)
assert.equal(r.successfulExit,true);assert.equal(r.journalExact,true);assert.equal(r.noUnrelatedSettings,true);assert.match(r.settingsBaseline,/^[a-f0-9]{64}$/);assert.equal(r.settingsFinal,r.settingsBaseline)
const allowed=["version","config","config-path","config-text","model-refresh","models","usage","update","agents-unpack"],req=["version","config","config-path","config-text","model-refresh","usage","agents-unpack"]
for(const m of [r.metadataStartup,r.metadataFinal]){assert.ok(Object.keys(m).every(k=>allowed.includes(k)));assert.ok(req.every(k=>Number.isSafeInteger(m[k])&&m[k]>=1));assert.ok(Object.values(m).every(n=>Number.isSafeInteger(n)&&n>=1&&n<=100))}
for(const k of Object.keys(r.metadataStartup))assert.ok(r.metadataFinal[k]>=r.metadataStartup[k])
assert.deepEqual(r.screenshots,["positive-a.png","concealed.png","source-focus.png","recovery-b.png"])
assert.deepEqual((await readdir(dir)).sort(),["terminal-copy.json",...r.screenshots].sort())
for(const n of r.screenshots){const path=join(dir,n),s=await stat(path);assert.ok(s.size>1024&&s.size<8*1024*1024);const b=await readFile(path);assert.equal(b.subarray(0,8).toString("hex"),"89504e470d0a1a0a")}
console.log("Verified native direct terminal block copy and exact isolated clipboard/PTy evidence for "+e.RUNNER_OS)
