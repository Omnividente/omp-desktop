// Pure canaries. Windows also executes the exact generated PowerShell against
// in-memory rows (no real process enumeration). Neither is native teardown evidence.
import assert from "node:assert/strict"
import {test} from "node:test"
import {ps} from "./next-steps-host.mjs"
import {captureWindowsActors,sampleWindowsActors,newWindowsCloseProof,observeWindowsActorExit,validateWindowsActorClose,validateWindowsActorRoster,ACCEPT_MS,DIAGNOSTIC_MS} from "./next-steps-win-close.mjs"
const exe=String.raw`D:\fixture\omp-desktop.exe`,browser=String.raw`D:\proof-runtime\msedgewebview2.exe`
const names=["helper.exe","msedgewebview2.exe"]
const root={pid:424242,parent:424240,start:"639340000000000000",category:"desktop",scope:"tree"}
const engine={pid:424244,parent:root.pid,start:"639340000000001000",category:"engine",scope:"tree"}
const child={pid:424246,parent:engine.pid,start:"639340000000002000",category:"engine",scope:"tree"}
const fresh={pid:424248,parent:0,start:"639340000000003000",category:"runtime-other",scope:"runtime"}
const roster={snapshot:true,ownershipChecked:true,actors:[root,engine,child],staleParentEdges:1}
const exit={pid:root.pid,start:root.start,exitCode:0,signalCode:null,observedAtMs:1798452000000}
const batch=(remaining=[],discovered=[],reused=[])=>({snapshot:true,ownershipChecked:true,remaining,discovered,reused})
const verifyScript=(s,timeout)=>{
 assert.equal((s.match(/Get-CimInstance Win32_Process/g)||[]).length,1)
 assert.match(s,/ProcessId,ParentProcessId,CreationDate,Name,ExecutablePath -ErrorAction Stop/)
 assert.match(s,/Where-Object ProcessId -eq \$PID/)
 assert.match(s,/Start-Ticks/)
 assert.doesNotMatch(s,/Stop-Process|\.Kill\(|taskkill|CloseMainWindow|CommandLine/)
 assert.ok(timeout>=1&&timeout<=12000)
}
test("single batch capture, verified current-parent creation age, exact private runtime category and strict shapes",()=>{
 let queries=0
 const r=captureWindowsActors(root.pid,exe,browser,names,(s,t)=>{
  queries++;verifyScript(s,t)
  assert.match(s,/\[long\]\(Start-Ticks \$p\) -lt \[long\]\(Start-Ticks \$parent\)/)
  assert.match(s,/\$root\.ExecutablePath -ine \$exe/)
  assert.match(s,/\$p\.ExecutablePath -ieq \$browser/)
  assert.match(s,/GetFullPath/)
  assert.match(s,/Assert-CandidatePaths \(\[long\]\(Start-Ticks \$root\)\)/)
  assert.match(s,/Assert-ClosedAncestry \$actors/)
  return JSON.stringify(roster)
 })
 assert.equal(queries,1);assert.deepEqual(r,roster)
 for(const alter of [
  x=>x.actors[0].pid++, x=>x.actors[1].start="639339999999999999",
  x=>x.actors[2].parent=777, x=>x.actors[1].parent=child.pid,
  x=>x.actors[2].pid=engine.pid,x=>{x.actors[1].category="other-owned";x.actors[2].category="other-owned"},
  x=>x.actors[2].category="desktop",x=>x.actors[1].scope="runtime",
  x=>x.actors[0].start="bad",x=>x.actors[1].start=639340000000001000,
  x=>x.actors[0].path="private",x=>x.snapshot=false,x=>delete x.ownershipChecked,x=>x.staleParentEdges=-1,
 ]){
  const c=structuredClone(roster);alter(c)
  // One tree engine must remain; make this particular scope mutation
  // invalidate the existing grandchild's tree parent as well.
  assert.throws(()=>validateWindowsActorRoster(c,root.pid),/owned-actor-evidence/)
 }
})
test("one poll query uses exact known roster once, reports only live or reused identities; ambiguous query never zero",()=>{
 const data=batch([engine],[],[{pid:root.pid,start:root.start}]);let queries=0
 assert.deepEqual(sampleWindowsActors(roster.actors,browser,names,(s,t)=>{
  verifyScript(s,t);queries++
  const encoded=s.match(/\$known=ConvertFrom-Json \(\[Text.Encoding\]::UTF8.GetString\(\[Convert\]::FromBase64String\('([A-Za-z0-9+/=]+)'\)\)\)/)?.[1]
  assert.deepEqual(JSON.parse(Buffer.from(encoded,"base64").toString("utf8")),roster.actors)
  assert.match(s,/\(Start-Ticks \$p\) -cne \$v\.start/)
  assert.match(s,/\$cat -cne \$v\.category/)
  assert.match(s,/\$knownKeys.ContainsKey\(\$k\)/)
  assert.match(s,/Assert-CandidatePaths \(\[long\]\$known\[0\]\.start\)/)
  assert.match(s,/Assert-ClosedAncestry \$remaining/)
  assert.match(s,/IsPathFullyQualified/)
  const encodedNames=s.match(/\$runtimeNames=ConvertFrom-Json \(\[Text.Encoding\]::UTF8.GetString\(\[Convert\]::FromBase64String\('([A-Za-z0-9+/=]+)'\)\)\)/)?.[1]
  assert.deepEqual(JSON.parse(Buffer.from(encodedNames,"base64").toString("utf8")),names)
  return JSON.stringify(data)
 },1234),data);assert.equal(queries,1)
 for(const invalid of ["","null","[]","{}",'{"snapshot":false,"remaining":[],"reused":[],"discovered":[]}',JSON.stringify(batch([fresh])),JSON.stringify(batch([engine,engine])),JSON.stringify(batch([engine],[],[{pid:engine.pid,start:engine.start}])),JSON.stringify(batch([], [fresh])),JSON.stringify(batch([{...engine,parent:777}])),JSON.stringify(batch([{...engine,start:child.start}])),JSON.stringify({error:"private path omitted"})]){
  assert.throws(()=>sampleWindowsActors(roster.actors,browser,names,()=>invalid,12000),/owned-actor-(?:query|evidence)/)
 }
 assert.throws(()=>sampleWindowsActors(roster.actors,browser,names,()=>{throw Error("untrusted path")},12000),/owned-actor-query/)
 assert.throws(()=>sampleWindowsActors(roster.actors,browser,names,()=>JSON.stringify({error:"owned-engine-path"}),12000),/owned-engine-path/)
 for(const code of ["owned-runtime-path-unknown","owned-new-descendant"]){
  assert.throws(()=>sampleWindowsActors(roster.actors,browser,names,()=>JSON.stringify({error:code}),12000),new RegExp(code))
 }
 for(const invalid of [[],["helper.exe"],["msedgewebview2.exe","msedgewebview2.exe"],["msedgewebview2.exe","foreign/path.exe"],["msedgewebview2.exe","D:relative.exe"],Array.from({length:129},(_,i)=>i+".exe")]){
  assert.throws(()=>sampleWindowsActors(roster.actors,browser,invalid,()=>{assert.fail("invalid names must not query")},12000),/owned-actor-input/)
 }
})
function observe(rows,queryMs=100){
 let t=0,queries=0,sleeps=0
 const proof=newWindowsCloseProof(roster,root.pid),clock={now:()=>t,sleep:async ms=>{assert.ok(ms>0&&ms<=500);t+=ms;sleeps++}}
 const run=observeWindowsActorExit(proof,exit,0,browser,names,(s,timeout)=>{
  verifyScript(s,timeout);const response=typeof rows==="function"?rows(queries,t):rows[queries]
  queries++;t+=Math.min(queryMs,timeout)
  return JSON.stringify(response)
 },()=>queries<2?1:3,clock)
 return {proof,run,stats:()=>({t,queries,sleeps})}
}
test("natural zero <=15s with transient actor and newly discovered exact runtime actor; independent receipt",async()=>{
 const x=observe([batch([engine,child]),batch([engine,fresh],[fresh]),batch([fresh]),batch()])
 assert.equal(await x.run,true);assert.equal(x.proof.outcome,"natural-zero")
 assert.equal(x.proof.samples.length,4);assert.deepEqual(x.proof.samples.at(-1).remaining,[])
 assert.deepEqual(x.proof.rootExit,exit);assert.deepEqual(x.stats(),{t:1900,queries:4,sleeps:3})
 assert.equal(validateWindowsActorClose(x.proof,root.pid),true)
 for(const alter of [
  p=>p.rootExit.exitCode=1, p=>p.rootExit.signalCode="SIGTERM",p=>p.rootExit.start="1",p=>p.rootExit.observedAtMs=0,
  p=>p.samples.shift(),p=>p.samples.length=0,p=>p.samples.at(-1).snapshot=false,p=>delete p.samples.at(-1).ownershipChecked,
  p=>p.samples.at(-1).elapsedMs=ACCEPT_MS+1,p=>p.samples[1].startedMs=0,
  p=>p.samples[0].socketState=4,p=>p.samples[2].remaining.push({...child}),
  p=>p.samples[1].discovered=[],p=>p.samples[1].remaining[1].scope="tree",
  p=>p.samples[2].remaining=[],p=>p.samples.at(-1).remaining=[fresh],
  p=>p.samples[1].remaining[0].start="1",p=>p.samples[0].path="private",
  p=>p.schema=1,p=>p.acceptMs=60000,p=>p.outcome="deadline-late-zero",p=>p.roster.actors[1].parent=999,
 ]){
  const p=structuredClone(x.proof);alter(p);assert.throws(()=>validateWindowsActorClose(p,root.pid),/owned-actor-evidence/)
 }
 // Old W7 ZH failure had no close proof; do not upgrade it retroactively.
 assert.throws(()=>validateWindowsActorClose(undefined,4676),/owned-actor-evidence/)
})
test("late natural zero is diagnostic only; persistent exact actor remains failure within finite budget",async()=>{
 const late=observe((n,t)=>t>=16000?batch():batch([engine]),1000)
 await assert.rejects(late.run,/owned-actors-gone/)
 assert.equal(late.proof.outcome,"deadline-late-zero");assert.ok(late.proof.samples.at(-1).elapsedMs>ACCEPT_MS);assert.deepEqual(late.proof.samples.at(-1).remaining,[])
 assert.throws(()=>validateWindowsActorClose(late.proof,root.pid),/owned-actor-evidence/)
 const hang=observe(()=>batch([engine]),100)
 await assert.rejects(hang.run,/owned-actors-gone/)
 assert.equal(hang.proof.outcome,"deadline-survivors");assert.ok(hang.stats().t<=DIAGNOSTIC_MS&&hang.stats().queries<=121)
 assert.deepEqual(hang.proof.samples.at(-1).remaining,[engine])
 assert.throws(()=>validateWindowsActorClose(hang.proof,root.pid),/owned-actor-evidence/)
})
test("snapshot failure and return of the same exited pid/start identity fail closed",async()=>{
 const missing=observe([batch([engine]),{snapshot:false,remaining:[],reused:[],discovered:[]}])
 await assert.rejects(missing.run,/owned-actor-evidence/);assert.equal(missing.proof.outcome,"query-or-evidence-failed");assert.equal(missing.proof.samples.length,1)
 const reappeared=observe([batch([engine]),batch([child])])
 await assert.rejects(reappeared.run,/owned-actor-evidence/);assert.equal(reappeared.proof.outcome,"query-or-evidence-failed")
 for(const code of ["owned-runtime-path-unknown","owned-new-descendant"]){
  const uncertain=observe([batch([engine]),{error:code}])
  await assert.rejects(uncertain.run,new RegExp(code));assert.equal(uncertain.proof.outcome,"query-or-evidence-failed");assert.equal(uncertain.proof.samples.length,1)
  assert.throws(()=>validateWindowsActorClose(uncertain.proof,root.pid),/owned-actor-evidence/)
 }
})

// On the hosted Windows job this uses the actual pwsh interpreter and the
// identical capture/poll scripts, shadowing only Get-CimInstance with static
// objects. Local Linux cannot claim that Windows parser/runtime execution.
const row=(v,path,name)=>({ProcessId:v.pid,ParentProcessId:v.parent,Start:v.start,Name:name,ExecutablePath:path})
const fakeShell=rows=>(script,timeout)=>{
 verifyScript(script,timeout)
 const json=Buffer.from(JSON.stringify(rows)).toString("base64")
 return ps(`
function Get-CimInstance {
 [CmdletBinding()]param([string]$ClassName,[string[]]$Property)
 if($ClassName -cne 'Win32_Process'){throw 'unexpected class'}
 $data=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${json}')))
 [pscustomobject]@{ProcessId=[uint32]$PID;ParentProcessId=[uint32]0;CreationDate=[datetime]::UtcNow;Name='pwsh.exe';ExecutablePath=$null}
 foreach($v in $data){
   [pscustomobject]@{ProcessId=[uint32]$v.ProcessId;ParentProcessId=[uint32]$v.ParentProcessId;CreationDate=$(if($null -eq $v.Start){$null}else{[datetime]::new([long]$v.Start,[DateTimeKind]::Utc)});Name=$v.Name;ExecutablePath=$v.ExecutablePath}
 }
}
${script}
`,timeout)
}
test("actual Windows PowerShell script on synthetic process rows: stale parent, exact path, reused pid, private discovery, empty poll",{skip:process.platform!=="win32"},()=>{
 const older={pid:424250,parent:root.pid,start:"639339999999999999"}
 const r=captureWindowsActors(root.pid,exe,browser,names,fakeShell([
  row(root,exe,"omp-desktop.exe"),row(engine,browser,"msedgewebview2.exe"),row(child,browser,"msedgewebview2.exe"),
  row(older,String.raw`D:\unrelated.exe`,"unrelated.exe")
 ]))
 assert.deepEqual(r,roster)
 const reused={...root,start:"639340000000100000"}
 const actual=sampleWindowsActors(r.actors,browser,names,fakeShell([
  row(reused,String.raw`D:\unrelated.exe`,"unrelated.exe"),
  row(engine,browser,"msedgewebview2.exe"),
  row(fresh,String.raw`D:\proof-runtime\helper.exe`,"helper.exe"),
  row(older,String.raw`D:\proof-runtime-similar\helper.exe`,"helper.exe")
 ]),12000)
 assert.deepEqual(actual,batch([engine,fresh],[fresh],[{pid:root.pid,start:root.start}]))
 assert.deepEqual(sampleWindowsActors([...r.actors,fresh],browser,names,fakeShell([row(older,String.raw`D:\unrelated.exe`,"unrelated.exe")]),12000),batch())
 const wrong=[row(root,exe,"omp-desktop.exe"),row(engine,String.raw`D:\unrelated\msedgewebview2.exe`,"msedgewebview2.exe")]
 assert.throws(()=>captureWindowsActors(root.pid,exe,browser,names,fakeShell(wrong)),/owned-engine-path/)
})

// Exact hosted PowerShell RED/GREEN ownership cases. Unknown image path with
// a copied runtime basename is rejected only for a not-proven-older process;
// a new child of a live exact parent must be discovered or refuse zero.
test("actual Windows PowerShell refuses unknown new runtime paths and untracked exact-parent children; older unrelated controls stay benign",{skip:process.platform!=="win32"},()=>{
 const older={pid:424250,parent:0,start:"639339999999999999"},newer={pid:424252,parent:0,start:root.start},newChild={pid:424254,parent:engine.pid,start:"639340000000004000"}
 const base=[row(root,exe,"omp-desktop.exe"),row(engine,browser,"msedgewebview2.exe"),row(child,browser,"msedgewebview2.exe")]
 const oldCandidate=row(older,null,"msedgewebview2.exe")
 const captured=captureWindowsActors(root.pid,exe,browser,names,fakeShell([...base,oldCandidate]))
 assert.deepEqual(captured,{...roster,staleParentEdges:0})
 for(const path of [null,"",String.raw`D:helper.exe`,String.raw`\helper.exe`]){
  const uncertain=row(newer,path,"helper.exe")
  assert.throws(()=>captureWindowsActors(root.pid,exe,browser,names,fakeShell([...base,uncertain])),/owned-runtime-path-unknown/)
  assert.throws(()=>sampleWindowsActors(captured.actors,browser,names,fakeShell([oldCandidate,uncertain]),12000),/owned-runtime-path-unknown/)
 }
 const ambiguousAge=row({...newer,start:null},null,"msedgewebview2.exe")
 assert.throws(()=>sampleWindowsActors(captured.actors,browser,names,fakeShell([oldCandidate,ambiguousAge]),12000),/owned-actor-start/)
 assert.deepEqual(sampleWindowsActors(captured.actors,browser,names,fakeShell([oldCandidate]),12000),batch())
 const unrelatedNew=row(newer,null,"not-copied.exe")
 assert.deepEqual(sampleWindowsActors(captured.actors,browser,names,fakeShell([oldCandidate,unrelatedNew]),12000),batch())
 const orphan={...fresh,parent:0}
 const orphanChild={...newChild,parent:orphan.pid}
 assert.throws(()=>captureWindowsActors(root.pid,exe,browser,names,fakeShell([...base,row(orphan,String.raw`D:\proof-runtime\helper.exe`,"helper.exe"),row(orphanChild,null,"worker.exe")])),/owned-new-descendant/)
 const liveParent=row(engine,browser,"msedgewebview2.exe")
 assert.throws(()=>sampleWindowsActors(captured.actors,browser,names,fakeShell([liveParent,row(newChild,String.raw`D:\outside\worker.exe`,"worker.exe")]),12000),/owned-new-descendant/)
 assert.throws(()=>sampleWindowsActors(captured.actors,browser,names,fakeShell([liveParent,row(newChild,null,"worker.exe")]),12000),/owned-new-descendant/)
 const provenRuntime={...fresh,parent:engine.pid}
 assert.deepEqual(sampleWindowsActors(captured.actors,browser,names,fakeShell([liveParent,row(provenRuntime,String.raw`D:\proof-runtime\helper.exe`,"helper.exe")]),12000),batch([engine,provenRuntime],[provenRuntime]))
 const oldChild={...newChild,start:older.start}
 assert.deepEqual(sampleWindowsActors(captured.actors,browser,names,fakeShell([liveParent,row(oldChild,null,"worker.exe")]),12000),batch([engine]))
 const reusedParent={...engine,start:"639340000000003000"}
 assert.deepEqual(sampleWindowsActors(captured.actors,browser,names,fakeShell([row(reusedParent,String.raw`D:\outside\parent.exe`,"parent.exe"),row(newChild,null,"worker.exe")]),12000),batch([],[],[{pid:engine.pid,start:engine.start}]))
})
