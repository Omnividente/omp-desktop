// Receipt validator; bind the exact product SHA/tree before any activation.
import assert from "node:assert/strict"
import {readFile,readdir,stat} from "node:fs/promises"
import {createReadStream} from "node:fs"
import {createHash} from "node:crypto"
import {join} from "node:path"
const H="274fdcd137aa1e19ae8b9d4489ebef925cf09737",T="16156fd24c99b9cb1970fead3a2fbec74051b76b"
const e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
const r=JSON.parse(await readFile(join(dir,"effort-result.json"),"utf8"))
assert.match(H,/^[a-f0-9]{40}$/);assert.match(T,/^[a-f0-9]{40}$/)
assert.equal(r.status,"passed");assert.ok(!r.failure&&!r.cleanup);assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.os,e.RUNNER_OS);assert.equal(r.attempt,"1");assert.equal(r.run,e.GITHUB_RUN_ID)
assert.equal(r.engine,win?"WebView2":"WebKitGTK");assert.ok(typeof r.engineVersion==="string"&&r.engineVersion.length>0)
const sz=win?388811008:388647440,sha=win?"39960c219654fc6f524d97d54120c58e21710af6ce16b7c6066ef4edb5fa8872":"91383cac9bee60ff5c4c8434a4121766828c4b1e2639c5ef4e0a85637c6a725a"
const hash=async p=>{const h=createHash("sha256");for await(const b of createReadStream(p))h.update(b);return h.digest("hex")}
const runtime=join(e.RUNNER_TEMP,win?"omp.exe":"omp")
assert.equal(r.phase,"complete");assert.equal(r.runtimeExpectedVersion,"19.8.14");assert.equal(r.runtimeVersion,"19.8.14");
const vp=r.runtimeVersionProbe;assert.deepEqual(Object.keys(vp).sort(),["accepted","exitCode","lineEnding","outcome","stderrBytes","stdoutBytes","stdoutForm"].sort())
assert.equal(vp.accepted,true);assert.equal(vp.outcome,"exited");assert.equal(vp.exitCode,0);assert.equal(vp.stdoutForm,"omp/19.8.14");assert.ok(["LF","CRLF"].includes(vp.lineEnding));assert.equal(vp.stdoutBytes,vp.lineEnding==="LF"?12:13);assert.ok(Number.isSafeInteger(vp.stderrBytes)&&vp.stderrBytes>=0&&vp.stderrBytes<=256)
if(win){
 const k=r.windowsKnownFolders;assert.deepEqual(Object.keys(k).sort(),["compiler","resolver","folders","ordinaryProtectedPathsAbsent","accepted"].sort())
 const elapsed=n=>Number.isSafeInteger(n)&&n>=0&&n<=300000
 const size=n=>Number.isSafeInteger(n)&&n>=0&&n<=4096
 for(const child of [k.compiler,k.resolver]){
  assert.deepEqual(Object.keys(child).sort(),["outcome","exitCode","elapsedMs","stdoutBytes","stderrBytes"].sort())
  assert.equal(child.outcome,"exited");assert.equal(child.exitCode,0);assert.ok(elapsed(child.elapsedMs)&&child.elapsedMs<=60000&&size(child.stdoutBytes)&&size(child.stderrBytes))
 }
 assert.ok(k.resolver.stdoutBytes>0);assert.equal(k.resolver.stderrBytes,0);assert.equal(k.accepted,true);assert.equal(k.ordinaryProtectedPathsAbsent,true)
 assert.deepEqual(Object.keys(k.folders).sort(),["local","profile","roaming"])
 const expected={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false}
 for(const name of ["roaming","local"])assert.deepEqual(k.folders[name],{verified:expected,dontVerify:expected})
 const profile=k.folders.profile;assert.deepEqual(Object.keys(profile).sort(),["dontVerify","verified"])
 for(const row of [profile.verified,profile.dontVerify]){
  assert.deepEqual(Object.keys(row).sort(),["exists","hresult","pathClass","reparse"])
  assert.ok(Number.isInteger(row.hresult)&&row.hresult>=-2147483648&&row.hresult<=2147483647&&["unresolved","invalid","fixture-expected","ordinary-host","fixture-other","outside"].includes(row.pathClass)&&[true,false,null].includes(row.exists)&&[true,false,null].includes(row.reparse))
 }
 assert.equal(r.windowsOrdinaryProtectedPathsAbsent,true)
 assert.ok(elapsed(r.runtimeVersionProbeElapsedMs));assert.deepEqual(Object.keys(r.windowsStartupTimings).sort(),["attachMs","resizeMs","readyWaitMs"].sort());assert.ok(Object.values(r.windowsStartupTimings).every(elapsed))
 assert.equal(r.windowsStartupDiagnostic,undefined)
}else{
 for(const name of ["windowsKnownFolders","windowsOrdinaryProtectedPathsAbsent","runtimeVersionProbeElapsedMs","windowsStartupTimings","windowsStartupDiagnostic"])assert.equal(r[name],undefined)
}
assert.equal(r.releaseId,495641735);assert.equal(r.runtimeSha,sha);assert.equal(await hash(runtime),sha);assert.equal((await stat(runtime)).size,sz)
assert.equal(r.desktop,await hash(join("product","src-tauri","target","debug",win?"omp-desktop.exe":"omp-desktop")))
assert.deepEqual(r.stages,["launch","fresh","fresh-fixed-noop","fresh-two-writes","resume-A","resume-auto-fixed","resume-two-writes","handoff","handoff-new-effort","nonreasoning","final","shutdown","complete"])
assert.deepEqual(r.actions.map(a=>a.label),["fresh-fixed-noop","fresh-first","fresh-second","resume-auto-fixed","resume-first","resume-second","handoff-effect"])
assert.deepEqual(r.actions.map(a=>a.effortEvents),[0,1,1,1,1,1,1]);assert.ok(r.actions.every(a=>a.deliveredInputDelta===0&&a.pending===true&&a.trusted===true&&a.truthfulDisplay===true&&a.sameIdentity===true&&a.sameProcessLineage===true&&typeof a.from==="string"&&typeof a.target==="string"))
assert.deepEqual(r.actions.map(a=>a.draft),["fresh","fresh","fresh","resume","resume","resume","empty"])
assert.deepEqual(r.actions.map(a=>a.fileExists),[false,false,false,true,true,true,true])
assert.equal(r.actions[0].from,r.actions[0].target);assert.equal(r.actions[3].from,r.actions[3].target)
for(const i of [1,2,4,5,6])assert.notEqual(r.actions[i].from,r.actions[i].target)
assert.ok(r.actions.slice(0,6).every(a=>a.model==="fixture-local/gpt-5.3-codex"));assert.equal(r.actions[6].model,"fixture-local/fixture-second")
assert.deepEqual(r.runtimePids.length,3);assert.equal(new Set(r.runtimePids).size,3);assert.ok(r.runtimePids.every(x=>Number.isSafeInteger(x)&&x>0))
assert.equal(r.handoff.samePid,true);assert.notEqual(r.handoff.oldFile,r.handoff.newFile);assert.equal(r.handoff.activation,1);assert.match(r.handoff.activationId,/^[0-9a-f]{8}$/);assert.equal(r.handoff.complete,true);assert.equal(r.handoff.exactTitlePair,true)
assert.equal(r.providerConnections,0);assert.equal(r.providerRequests,0);for(const n of ["submitted","beforeTurns","turns","tools","providerResponses"])assert.equal(r[n],0);
assert.equal(r.preservedConfig,true);assert.equal(r.completeLogs,true);assert.equal(r.ordinaryHomeAbsent,true);assert.equal(r.observerShutdowns,3);assert.equal(r.observerInstances,3);assert.equal(r.desktopSuccessfulExitCount,3)
assert.deepEqual(r.runtimeProvenance,{executableAncestry:true,stablePids:true,windowsJobMembership:win?true:null})
assert.match(r.settingsBaseline,/^[a-f0-9]{64}$/);assert.match(r.settingsHandoff,/^[a-f0-9]{64}$/);assert.notEqual(r.settingsBaseline,r.settingsHandoff);assert.equal(r.settingsFinal,r.settingsHandoff)
const boundary=r.settingsChecks.findIndex(a=>a.stage==="handoff-exact-title-pair");assert.ok(boundary>0&&boundary<r.settingsChecks.length-1)
assert.ok(r.settingsChecks.every((a,i)=>a.digest===(i<boundary?r.settingsBaseline:r.settingsHandoff)))
assert.equal(r.settingsChecks[0].stage,"startup-normalized");assert.equal(r.settingsChecks.at(-1).stage,"complete")
for(const stage of ["fresh","fresh-fixed-noop","fresh-two-writes","resume-A","resume-auto-fixed","resume-two-writes","handoff","handoff-new-effort","nonreasoning","final","shutdown","complete"])assert.ok(r.settingsChecks.some(x=>x.stage===stage))
const [f,a,b,c]=r.finalStates;assert.deepEqual(r.finalStates.map(x=>x.label),["fresh-cleanup","A-before-explicit-switch","B-normal-exit","C-normal-exit"])
assert.deepEqual(r.finalStates.map(x=>x.pid),[r.runtimePids[0],r.runtimePids[1],r.runtimePids[1],r.runtimePids[2]])
assert.equal(new Set(r.finalStates.map(x=>x.id)).size,4);assert.ok(r.finalStates.every(x=>x.draft==="empty"&&x.homeMatch===true))
assert.deepEqual(r.finalStates.map(x=>x.fileExists),[false,true,true,true]);assert.deepEqual(r.finalStates.map(x=>x.reasoning),[true,true,true,false])
assert.deepEqual(r.finalStates.map(x=>x.model),["fixture-local/gpt-5.3-codex","fixture-local/gpt-5.3-codex","fixture-local/fixture-second","fixture-local/fixture-plain"])
assert.deepEqual([f.effective,a.effective,b.effective],[r.actions[2].target,r.actions[5].target,r.actions[6].target]);assert.equal(a.id,r.handoff.oldFile);assert.equal(b.id,r.handoff.newFile)
assert.deepEqual(r.finalJournalTails,{A:4,B:3,C:2})
assert.deepEqual(r.desktopExitedTabs,[f,b,c].map((x,i)=>({label:["F","B","C"][i],id:x.id,pid:x.pid,success:true,controlsUnavailable:true})))
assert.deepEqual(r.sessionTreeInitial,{journals:["A","B","C"],ordinaryEntries:true,allowedEmptyOrLaunchDirectories:0})
assert.deepEqual(r.sessionTreeFinal.journals,["A","B","C"]);assert.equal(r.sessionTreeFinal.ordinaryEntries,true)
assert.ok(Number.isSafeInteger(r.sessionTreeFinal.allowedEmptyOrLaunchDirectories)&&r.sessionTreeFinal.allowedEmptyOrLaunchDirectories>=1&&r.sessionTreeFinal.allowedEmptyOrLaunchDirectories<=5)
assert.equal(r.inputObservation,"official-decoded-key-paste-hook")

const expectedIntent=["fresh-draft","resume-draft","clear-A","handoff-A-B","clear-F-after-proof"];assert.deepEqual(r.intentionalInput.map(x=>x.kind),expectedIntent)
assert.deepEqual(r.intentionalInput.map(x=>x.pid),[f.pid,a.pid,a.pid,a.pid,f.pid])
assert.ok(r.intentionalInput.every((x,i)=>Number.isSafeInteger(x.delta)&&x.delta>=1&&x.delta<=(i<2?64:1)))
const summed=new Map();for(const x of r.intentionalInput)summed.set(x.pid,(summed.get(x.pid)??0)+x.delta);
assert.equal(new Set(r.deliveredInputFinal.map(x=>x.pid)).size,r.deliveredInputFinal.length);assert.equal(r.deliveredInputFinal.length,summed.size);assert.ok(r.deliveredInputFinal.every(x=>x.count===summed.get(x.pid)))
const diagnosticKinds=["cursor-left-shaped","cursor-right-shaped","cursor-report-shaped","terminal-reply-shaped","focus-shaped","bracketed-paste-shaped","control-key-shaped","printable-key-shaped","other"]
const diagnosticLabels=["fresh-open-before-focus","fresh-terminal-before-pointer","fresh-terminal-after-pointer","fresh-draft-before-input","fresh-draft-after-input","fresh-select-before-pointer","fresh-select-before-escape","fresh-select-after-escape","fresh-fixed-noop-before-prepare","fresh-fixed-noop-before-key","fresh-fixed-noop-after-key","fresh-first-before-prepare","fresh-first-before-key","fresh-first-after-key","fresh-second-before-prepare","fresh-second-before-key","fresh-second-after-key","resume-A-ready","resume-terminal-before-pointer","resume-terminal-after-pointer","resume-draft-before-input","resume-draft-after-input","resume-select-before-pointer","resume-select-before-escape","resume-select-after-escape","resume-auto-fixed-before-prepare","resume-auto-fixed-before-key","resume-auto-fixed-after-key","resume-first-before-prepare","resume-first-before-key","resume-first-after-key","resume-second-before-prepare","resume-second-before-key","resume-second-after-key","handoff-terminal-before-pointer","handoff-terminal-after-pointer","clear-A-before-input","clear-A-after-input","handoff-A-B-before-input","handoff-A-B-after-input","handoff-select-before-pointer","handoff-select-before-escape","handoff-select-after-escape","handoff-effect-before-prepare","handoff-effect-before-key","handoff-effect-after-key","resume-C-ready","final-before-clear","final-terminal-before-pointer","final-terminal-after-pointer","clear-F-after-proof-before-input","clear-F-after-proof-after-input","shutdown-final-ledger"]
const diagnosticIntentKinds=["fresh-draft","resume-draft","clear-A","handoff-A-B","clear-F-after-proof"]
const diagnosticIntentPids=[f.pid,a.pid,a.pid,a.pid,f.pid]
const diagnosticCounts=new Map(),diagMax=64,diagPidMax=8
assert.ok(!r.inputObserverMismatch)
assert.ok(Array.isArray(r.inputDiagnostics)&&r.inputDiagnostics.length<=diagMax)
assert.deepEqual(r.inputDiagnostics.map(d=>d.label),diagnosticLabels)
for(const d of r.inputDiagnostics){
 const k=diagnosticIntentKinds.findIndex(n=>d.label===n+"-after-input")
 assert.deepEqual(Object.keys(d).sort(),[...["label","phase","ownerPid","groups","overflow"],...(k<0?[]:["window"])].sort())
 assert.ok(r.stages.includes(d.phase));assert.ok(d.ownerPid===null||r.runtimePids.includes(d.ownerPid))
 assert.deepEqual(d.overflow,{pids:0,observed:0,allowed:0});assert.ok(Array.isArray(d.groups)&&d.groups.length<=diagPidMax)
 const groups=new Map()
 for(const g of d.groups){
  assert.deepEqual(Object.keys(g).sort(),["pid","observed","allowed","categories"].sort())
  assert.ok(r.runtimePids.includes(g.pid)&&!groups.has(g.pid));groups.set(g.pid,g)
  assert.ok(Number.isSafeInteger(g.observed)&&g.observed>=0)
  assert.equal(g.allowed,diagnosticCounts.get(g.pid)??0)
  assert.ok(g.categories&&typeof g.categories==="object"&&!Array.isArray(g.categories))
  for(const [kind,count] of Object.entries(g.categories))assert.ok(diagnosticKinds.includes(kind)&&Number.isSafeInteger(count)&&count>0)
  assert.equal(Object.values(g.categories).reduce((a,b)=>a+b,0),g.observed)
  if(g.pid!==d.ownerPid||k<0)assert.equal(g.observed,g.allowed)
 }
 for(const pid of diagnosticCounts.keys())assert.ok(groups.has(pid))
 if(d.ownerPid!==null)assert.ok(groups.has(d.ownerPid))
 if(k>=0){
  assert.equal(d.ownerPid,diagnosticIntentPids[k])
  const g=groups.get(d.ownerPid),delta=g.observed-g.allowed
  assert.deepEqual(Object.keys(d.window).sort(),["min","max","delta"].sort())
  assert.equal(d.window.min,1);assert.ok(Number.isSafeInteger(d.window.max)&&d.window.max>=1)
  assert.equal(d.window.delta,delta);assert.equal(delta,r.intentionalInput[k].delta)
  diagnosticCounts.set(g.pid,g.observed)
 }
}
assert.deepEqual([...diagnosticCounts].sort((a,b)=>a[0]-b[0]),r.deliveredInputFinal.map(x=>[x.pid,x.count]).sort((a,b)=>a[0]-b[0]))
assert.deepEqual(r.screenshots,["fresh.png","resumed.png","handoff.png","unsupported.png"])
assert.deepEqual((await readdir(dir)).sort(),["effort-result.json",...r.screenshots].sort())
for(const n of r.screenshots){const p=join(dir,n),s=await stat(p);assert.ok(s.size>1024&&s.size<8*1024*1024);const b=await readFile(p);assert.equal(b.subarray(0,8).toString("hex"),"89504e470d0a1a0a")}
console.log("Verified exact native product, official runtime, physical live-effort stages, no provider and zero unrequested delivered key/paste events for "+e.RUNNER_OS)
